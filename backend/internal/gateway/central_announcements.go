package gateway

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"

	"erp-platform/gateway/internal/contracts"
)

type centralAnnouncementInput struct {
	RequestID  string `json:"request_id"`
	Title      string `json:"title"`
	Message    string `json:"message"`
	Audience   string `json:"audience"`
	HospitalID string `json:"hospital_id"`
	UserID     string `json:"user_id"`
}

type centralAnnouncement struct {
	ID             string         `json:"id"`
	Title          string         `json:"title"`
	Message        string         `json:"message"`
	Audience       string         `json:"audience"`
	HospitalID     string         `json:"hospital_id,omitempty"`
	UserID         string         `json:"user_id,omitempty"`
	CreatedAt      string         `json:"created_at"`
	RecipientCount int64          `json:"recipient_count"`
	DeviceCount    int64          `json:"device_count"`
	Delivery       map[string]int `json:"delivery,omitempty"`
}

type centralRecipient struct {
	HospitalID   string `json:"hospital_id"`
	HospitalCode string `json:"hospital_code"`
	HospitalName string `json:"hospital_name"`
	UserID       string `json:"user_id"`
	DisplayName  string `json:"display_name"`
	DeviceCount  int64  `json:"device_count"`
}

func validCentralText(value string, multiline bool) bool {
	return !strings.ContainsFunc(value, func(r rune) bool {
		return unicode.IsControl(r) && !(multiline && (r == '\n' || r == '\r' || r == '\t'))
	})
}

func (in *centralAnnouncementInput) normalize() bool {
	in.Title = strings.TrimSpace(in.Title)
	in.Message = strings.TrimSpace(in.Message)
	if !contracts.ValidInstallationID(in.RequestID) || in.Title == "" || len(in.Title) > 299 || in.Message == "" || len(in.Message) > 6000 ||
		!validCentralText(in.Title, false) || !validCentralText(in.Message, true) {
		return false
	}
	switch in.Audience {
	case "all":
		return in.HospitalID == "" && in.UserID == ""
	case "user":
		return contracts.ValidInstallationID(in.HospitalID) && in.UserID != "" && identity([]byte(strconv.Quote(in.UserID))) == in.UserID
	default:
		return false
	}
}

func (s *Server) adminPublishCentralAnnouncement(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.adminAuth(w, r, true); !ok {
		return
	}
	var input centralAnnouncementInput
	if !decode(w, r, &input) {
		return
	}
	if r.URL.RawQuery != "" || !input.normalize() {
		fail(w, http.StatusBadRequest, "INVALID_REQUEST", "ตรวจสอบหัวข้อ ข้อความ และผู้รับประกาศ")
		return
	}
	if !s.beginManagement(w) {
		return
	}
	defer s.management.mu.Unlock()
	announcement, err := s.config.Store.publishCentralAnnouncement(r.Context(), input, s.config.NotificationSender != nil)
	switch {
	case err == nil:
		writeData(w, announcement)
	case errors.Is(err, errCentralReplayConflict):
		fail(w, http.StatusConflict, "REQUEST_CONFLICT", "รหัสส่งประกาศนี้ถูกใช้กับข้อมูลอื่นแล้ว")
	case errors.Is(err, errCentralNoRecipients) && input.Audience == "user":
		fail(w, http.StatusConflict, "RECIPIENT_UNAVAILABLE", "ผู้ใช้ที่เลือกไม่มีอุปกรณ์พร้อมรับประกาศในขณะนี้")
	case errors.Is(err, errCentralNoRecipients):
		fail(w, http.StatusConflict, "NO_RECIPIENTS", "ยังไม่มีผู้ใช้ที่พร้อมรับประกาศในขณะนี้")
	case errors.Is(err, errCentralPushUnavailable):
		fail(w, http.StatusServiceUnavailable, "PUSH_UNAVAILABLE", "ส่วนกลางยังไม่เปิด Push notifications")
	default:
		unavailable(w)
	}
}

func (s *Server) adminCentralAnnouncements(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.adminAuth(w, r, false); !ok {
		return
	}
	limit, cursor, ok := pageRequest(w, r, pageScope("central-announcements"))
	if !ok {
		return
	}
	if cursor.Key != "" && !contracts.ValidNotificationID(cursor.Key) {
		fail(w, http.StatusBadRequest, "INVALID_CURSOR", "กรุณาโหลดรายการใหม่")
		return
	}
	items, err := s.config.Store.centralAnnouncements(r.Context(), cursor.Key, limit+1)
	if err != nil {
		unavailable(w)
		return
	}
	var next *string
	if len(items) > limit {
		items = items[:limit]
		next = nextAdminCursor(adminPageCursor{Scope: cursor.Scope, Key: items[len(items)-1].ID})
	}
	writeData(w, map[string]any{"items": items, "has_more": next != nil, "next_cursor": next, "push_enabled": s.config.NotificationSender != nil})
}

func (s *Server) adminCentralAnnouncementRecipients(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.adminAuth(w, r, false); !ok {
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 200 || !validCentralText(q, false) {
		fail(w, http.StatusBadRequest, "INVALID_FILTER", "คำค้นหาไม่ถูกต้องหรือยาวเกิน 200 ไบต์")
		return
	}
	limit, cursor, ok := pageRequest(w, r, pageScope("central-announcement-recipients", q))
	if !ok {
		return
	}
	items, err := s.config.Store.centralAnnouncementRecipients(r.Context(), q, cursor, limit+1)
	if err != nil {
		unavailable(w)
		return
	}
	var next *string
	if len(items) > limit {
		items = items[:limit]
		last := items[len(items)-1]
		next = nextAdminCursor(adminPageCursor{Scope: cursor.Scope, Key: last.HospitalCode, ID: last.UserID})
	}
	writeData(w, map[string]any{"items": items, "has_more": next != nil, "next_cursor": next, "push_enabled": s.config.NotificationSender != nil})
}

func (s *Server) centralAnnouncementDetail(w http.ResponseWriter, r *http.Request) {
	hospital, _, ok := s.authorize(w, r)
	if !ok {
		return
	}
	centralToken := bearerPattern.FindStringSubmatch(r.Header.Get("Authorization"))[1]
	sessionHash := tokenHash(centralToken)
	if !s.limit(w, r, "central-announcement:"+sessionHash, 120, time.Minute) {
		return
	}
	id := r.PathValue("id")
	if !contracts.ValidNotificationID(id) || r.URL.RawQuery != "" {
		fail(w, http.StatusNotFound, "NOT_FOUND", "ไม่พบประกาศที่ร้องขอ")
		return
	}
	title, body, publishedAt, err := s.config.Store.centralAnnouncementDetail(r.Context(), id, hospital.ID, sessionHash)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, http.StatusNotFound, "NOT_FOUND", "ไม่พบประกาศที่ร้องขอ")
		return
	}
	if err != nil {
		unavailable(w)
		return
	}
	writeData(w, map[string]string{"id": id, "title": title, "body": body, "published_at": publishedAt})
}
