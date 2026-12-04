package gateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"erp-platform/gateway/internal/contracts"
)

// Push delivery is a Gateway connection capability, separate from the ERP's
// opaque notification history/read-state/summary business responses.
func (s *Server) notificationDeviceCapabilities(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := s.authorize(w, r); !ok {
		return
	}
	if r.URL.RawQuery != "" {
		fail(w, 400, "INVALID_REQUEST", "คำขอไม่ถูกต้อง")
		return
	}
	writeData(w, map[string]bool{
		"push_enabled":                    s.config.NotificationSender != nil,
		"attendance_supported":            true,
		"central_announcements_supported": true,
	})
}

func (s *Server) notificationHTTP(w http.ResponseWriter, r *http.Request) {
	h, token, ok := s.authorize(w, r)
	if !ok {
		return
	}
	if r.URL.Path == "/api/notification-devices/register" || r.URL.Path == "/api/notification-devices/remove" {
		if r.Method != http.MethodPost || r.URL.RawQuery != "" {
			fail(w, 400, "INVALID_REQUEST", "คำขอไม่ถูกต้อง")
			return
		}
		var in contracts.NotificationDeviceInput
		if !decodeNotificationInput(w, r, &in) {
			return
		}
		if !contracts.ValidInstallationID(in.InstallationID) {
			fail(w, 400, "INVALID_REQUEST", "รหัสอุปกรณ์ไม่ถูกต้อง")
			return
		}
		if _, valid := contracts.NormalizeNotificationServices(in.Services); !valid {
			fail(w, 400, "INVALID_REQUEST", "บริการแจ้งเตือนที่อุปกรณ์รองรับไม่ถูกต้อง")
			return
		}
		centralToken := bearerPattern.FindStringSubmatch(r.Header.Get("Authorization"))[1]
		if !s.limit(w, r, "notify-device:"+tokenHash(centralToken), 30, time.Minute) {
			return
		}
		if strings.HasSuffix(r.URL.Path, "/remove") {
			if e := s.config.Store.removeNotificationDevice(r.Context(), centralToken, in.InstallationID); e != nil {
				unavailable(w)
				return
			}
			writeData(w, map[string]bool{"removed": true})
			return
		}
		if s.config.NotificationSender == nil {
			fail(w, 503, "PUSH_UNAVAILABLE", "ส่วนกลางยังไม่เปิด Push notifications")
			return
		}
		if len(in.FID) != 22 || !contracts.ValidInstallationID(in.FID) || (in.Platform != "ios" && in.Platform != "android") {
			fail(w, 400, "INVALID_REQUEST", "ข้อมูลอุปกรณ์ไม่ถูกต้อง")
			return
		}
		// Resolve the current Local identity as well as the central session.
		resp, e := s.upstream(r.Context(), h, http.MethodGet, "/api/profile", token, nil)
		if e != nil {
			upstreamUnavailable(w)
			return
		}
		if resp.StatusCode != 200 {
			s.relayError(w, resp, false)
			return
		}
		// Only authenticated identity is needed by the Gateway device protocol;
		// do not couple FCM registration to the ERP business profile schema.
		var profile struct {
			ID       json.RawMessage `json:"id"`
			Employee json.RawMessage `json:"employee"`
		}
		if readEnvelope(resp, &profile) != nil {
			upstreamUnavailable(w)
			return
		}
		session, e := s.config.Store.session(r.Context(), centralToken)
		if e != nil || identity(profile.ID) != identity(json.RawMessage(session.userID)) {
			expired(w)
			return
		}
		if !s.stillActive(w, r, h) {
			return
		}
		var employee struct {
			Name string `json:"fullname"`
		}
		if contracts.NotificationServicesInclude(in.Services, contracts.CentralAnnouncementService) && json.Unmarshal(profile.Employee, &employee) == nil {
			in.ProfileName = strings.TrimSpace(employee.Name)
			if len(in.ProfileName) > 500 || !validCentralText(in.ProfileName, false) {
				in.ProfileName = ""
			}
		}
		if e = s.config.Store.registerNotificationDevice(r.Context(), h, centralToken, in); e != nil {
			unavailable(w)
			return
		}
		writeData(w, map[string]bool{"registered": true})
		return
	}
	fail(w, http.StatusNotFound, "NOT_FOUND", "ไม่พบรายการที่ร้องขอ")
}

func (s *Server) adminNotificationSummary(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.adminAuth(w, r, false); !ok {
		return
	}
	if r.URL.RawQuery != "" {
		fail(w, 400, "INVALID_REQUEST", "ตัวเลือกไม่ถูกต้อง")
		return
	}
	rows, e := s.config.Store.db.QueryContext(r.Context(), "SELECT status,COUNT(*),MIN(created_at) FROM notify_jobs GROUP BY status")
	if e != nil {
		unavailable(w)
		return
	}
	counts := map[string]int{}
	oldest := int64(0)
	for rows.Next() {
		var status string
		var n int
		var created int64
		if e = rows.Scan(&status, &n, &created); e != nil {
			break
		}
		counts[status] = n
		if status == "pending" {
			oldest = created
		}
	}
	if e == nil {
		e = rows.Err()
	}
	rows.Close()
	if e != nil {
		unavailable(w)
		return
	}
	age := int64(0)
	if oldest > 0 {
		age = max(int64(0), time.Now().Unix()-oldest)
	}
	writeData(w, map[string]any{"provider_configured": s.config.NotificationSender != nil, "jobs": counts, "oldest_pending_seconds": age})
}
func decodeNotificationInput(w http.ResponseWriter, r *http.Request, v any) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		fail(w, 415, "JSON_REQUIRED", "กรุณาส่ง JSON")
		return false
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil || d.Decode(new(any)) != io.EOF {
		fail(w, 400, "INVALID_REQUEST", "ข้อมูลไม่ถูกต้อง")
		return false
	}
	return true
}

// Attendance receipts still confirm each recorded action after the inbox is read.
func suppressReadNotificationPush(n contracts.Notification) bool {
	return n.IsRead && n.Target.Service != contracts.AttendanceNotificationService
}

// RunNotificationWorker is called once per central Gateway process. The
// existing SQLite deployment supports one writer instance, not replicas.
func (s *Server) RunNotificationWorker(ctx context.Context) {
	if s.config.NotificationSender == nil {
		return
	}
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	after := ""
	for {
		hospitals, e := s.config.Store.notificationHospitals(ctx, after)
		if e == nil {
			if len(hospitals) < 5 {
				after = ""
			}
			for _, h := range hospitals {
				after = h.ID
				work, cancel := context.WithTimeout(ctx, 8*time.Second)
				e = s.transferNotifications(work, h)
				cancel()
				if e != nil && ctx.Err() == nil {
					log.Printf("notification transfer pending for hospital %s", h.Code)
				}
			}
			if len(hospitals) < 5 {
				after = ""
			}
		}
		jobs, e := s.config.Store.nextNotificationJobs(ctx)
		if e == nil {
			var workers sync.WaitGroup
			slots := make(chan struct{}, 4)
			for _, j := range jobs {
				if ctx.Err() != nil {
					break
				}
				slots <- struct{}{}
				workers.Add(1)
				go func(j notificationJob) {
					defer workers.Done()
					defer func() { <-slots }()
					s.deliverNotification(ctx, j)
				}(j)
			}
			workers.Wait()
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (s *Server) transferNotifications(ctx context.Context, h Hospital) error {
	resp, e := s.upstream(ctx, h, http.MethodGet, "/api/notification-outbox", "", nil)
	if e != nil {
		return e
	}
	var batch contracts.NotificationPushBatch
	if resp.StatusCode != 200 {
		resp.Body.Close()
		return nil
	}
	if e = readEnvelope(resp, &batch); e != nil {
		return e
	}
	if !validPushBatch(batch) {
		return io.ErrUnexpectedEOF
	}
	if len(batch.Items) == 0 {
		return nil
	}
	current, e := s.config.Store.hospital(ctx, "id", h.ID)
	if e != nil || !active(current) {
		return e
	}
	if e = s.config.Store.ingestNotificationBatch(ctx, h, batch); e != nil {
		return e
	}
	ack := contracts.NotificationAck{IDs: []string{}}
	for _, item := range batch.Items {
		ack.IDs = append(ack.IDs, item.ID)
	}
	raw, _ := json.Marshal(ack)
	resp, e = s.upstream(ctx, h, http.MethodPost, "/api/notification-outbox/ack", "", raw)
	if e != nil {
		return e
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return io.ErrUnexpectedEOF
	}
	return nil
}
func (s *Server) deliverNotification(ctx context.Context, j notificationJob) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	store := s.config.Store
	finish := func(status string, delay time.Duration) {
		finishCtx, finishCancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer finishCancel()
		if e := store.finishNotificationJob(finishCtx, j, status, delay); e != nil && ctx.Err() == nil {
			log.Print("notification queue update unavailable")
		}
	}
	h, e := store.hospital(ctx, "id", j.hospital)
	if e != nil {
		finish("pending", time.Minute)
		return
	}
	if !active(h) || time.Now().Unix()-j.created > 24*3600 {
		finish("cancelled", 0)
		return
	}
	ok, e := store.notificationJobToken(ctx, &j)
	if e != nil {
		finish("pending", time.Minute)
		return
	}
	if !ok {
		finish("cancelled", 0)
		return
	}
	if strings.HasPrefix(j.event, centralAnnouncementJobPrefix) {
		expires, err := store.centralAnnouncementDeliveryExpiry(ctx, j)
		if errors.Is(err, sql.ErrNoRows) {
			finish("cancelled", 0)
			return
		}
		if err != nil {
			finish("pending", time.Minute)
			return
		}
		j.payload.ExpiresAt = expires
		s.sendNotification(ctx, h.Code, j, finish)
		return
	}
	// Check the current Local recipient, target and read state before sending.
	deliveryPath := "/api/notification-outbox/" + j.event
	// Legacy ERP versions reject delivery query parameters. Their default scope
	// is unchanged, while newer installations explicitly negotiate new services.
	erpServices := removeNotificationService(j.services, contracts.CentralAnnouncementService)
	if erpServices != contracts.LegacyNotificationServices {
		deliveryPath += "?services=" + url.QueryEscape(erpServices)
	}
	resp, e := s.upstream(ctx, h, http.MethodGet, deliveryPath, j.localToken, nil)
	if e != nil {
		finish("pending", time.Minute)
		return
	}
	if resp.StatusCode == 404 || resp.StatusCode == 401 || resp.StatusCode == 403 {
		resp.Body.Close()
		finish("cancelled", 0)
		return
	}
	if resp.StatusCode != 200 {
		resp.Body.Close()
		finish("pending", time.Minute)
		return
	}
	var current contracts.NotificationPushItem
	if readEnvelope(resp, &current) != nil || current.UserID != j.payload.UserID || current.ID != j.event || current.Notification.ID != current.ID || !contracts.ValidNotification(current.Notification) || current.UnreadCount < 0 {
		finish("pending", time.Minute)
		return
	}
	if !contracts.NotificationServicesInclude(erpServices, current.Notification.Target.Service) {
		finish("cancelled", 0)
		return
	}
	if suppressReadNotificationPush(current.Notification) {
		finish("cancelled", 0)
		return
	}
	// ERP revalidation can take time. An installation may have changed account
	// or supported services while that request was in flight; never send using
	// the old binding or badge scope after it returns.
	latest := j
	latest.payload = current
	ok, e = store.notificationJobToken(ctx, &latest)
	if e != nil {
		finish("pending", time.Minute)
		return
	}
	if !ok {
		finish("cancelled", 0)
		return
	}
	if latest.services != j.services {
		finish("pending", 0)
		return
	}
	s.sendNotification(ctx, h.Code, latest, finish)
}

func removeNotificationService(services, omit string) string {
	items := strings.Split(services, ",")
	return strings.Join(slices.DeleteFunc(items, func(service string) bool { return service == omit }), ",")
}

func (s *Server) sendNotification(ctx context.Context, hospital string, j notificationJob, finish func(string, time.Duration)) {
	e := s.config.NotificationSender.Send(ctx, j.token, hospital, j.payload, notificationJobKey(j))
	if e == nil {
		finish("accepted", 0)
		return
	}
	if errors.Is(e, errCentralDeliveryExpired) {
		finish("cancelled", 0)
		return
	}
	if p, ok := e.(*PushError); ok {
		log.Printf("notification_push_failed hospital=%s code=%s attempt=%d", hospital, p.Code, j.attempts+1)
		if p.InvalidToken {
			_, _ = s.config.Store.db.ExecContext(ctx, "UPDATE notify_devices SET enabled=0 WHERE installation=? AND token_hash=? AND session_hash=? AND hospital_id=? AND user_id=?", j.installation, j.tokenHash, j.sessionHash, j.hospital, j.payload.UserID)
			finish("invalid_token", 0)
			return
		}
		if p.Permanent {
			finish("failed", 0)
			return
		}
	}
	if j.attempts >= 9 {
		finish("failed", 0)
		return
	}
	delay := time.Minute*time.Duration(1<<min(j.attempts, 6)) + time.Duration(j.id%17)*time.Second
	if p, ok := e.(*PushError); ok && p.RetryAfter > delay {
		delay = p.RetryAfter
	}
	finish("pending", delay)
}
