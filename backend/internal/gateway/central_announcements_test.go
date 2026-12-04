package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"erp-platform/gateway/internal/contracts"
	"golang.org/x/oauth2"
)

const centralAdminPath = "/admin/api/central-announcements"
const centralMobilePath = "/api/central-announcements/"

func centralTestDevice(installation, fid string) contracts.NotificationDeviceInput {
	return contracts.NotificationDeviceInput{InstallationID: installation, FID: fid, Platform: "ios",
		Services: contracts.LegacyNotificationServices + "," + contracts.CentralAnnouncementService}
}

func readCentralTestData[T any](t *testing.T, response *httptest.ResponseRecorder) T {
	t.Helper()
	var data T
	if response.Code != http.StatusOK {
		t.Fatalf("HTTP %d: %s", response.Code, response.Body)
	}
	if err := readEnvelope(response.Result(), &data); err != nil {
		t.Fatal(err)
	}
	return data
}

func TestCentralAnnouncementPublishSearchAndTenantIsolation(t *testing.T) {
	r := rig(t)
	store := r.app.config.Store
	sender := &fixturePushSender{}
	r.app.config.NotificationSender = sender
	ctx := context.Background()
	a, b := r.add(t, "11447"), r.add(t, "12448")
	r.enable(t, a)
	r.enable(t, b)
	a, _ = store.hospital(ctx, "id", a.ID)
	b, _ = store.hospital(ctx, "id", b.ID)
	aToken, bToken := r.login(t, a.Code), r.login(t, b.Code)
	aDevice := centralTestDevice("central_installation_a", "abcdefghijklmnopqrstuv")
	readCentralTestData[map[string]bool](t, r.request(t, http.MethodPost, "/api/notification-devices/register", aDevice, aToken, false))
	readCentralTestData[map[string]bool](t, r.request(t, http.MethodPost, "/api/notification-devices/register", centralTestDevice("central_installation_b", "bcdefghijklmnopqrstuvw"), bToken, false))
	if err := store.registerNotificationDevice(ctx, a, aToken, centralTestDevice("central_installation_2", "cdefghijklmnopqrstuvwx")); err != nil {
		t.Fatal(err)
	}

	otherAccount, err := store.createSession(ctx, a, contracts.Token{UserID: json.RawMessage(`8`), AccessToken: "other-user", ExpiresAt: time.Now().Add(time.Hour).Unix()})
	if err != nil {
		t.Fatal(err)
	}
	legacyDevice := centralTestDevice("central_legacy_install", "defghijklmnopqrstuvwxy")
	legacyDevice.Services = contracts.LegacyNotificationServices
	if err = store.registerNotificationDevice(ctx, a, otherAccount, legacyDevice); err != nil {
		t.Fatal(err)
	}

	if w := r.request(t, http.MethodGet, centralAdminPath+"/recipients", nil, aToken, false); w.Code != http.StatusUnauthorized {
		t.Fatal("Mobile bearer granted recipient search", w.Code)
	}
	type recipientPage struct {
		Items   []centralRecipient `json:"items"`
		HasMore bool               `json:"has_more"`
		Next    *string            `json:"next_cursor"`
		Push    bool               `json:"push_enabled"`
	}
	path := centralAdminPath + "/recipients?limit=1"
	first := readCentralTestData[recipientPage](t, r.request(t, http.MethodGet, path, nil, "", true))
	if !first.Push || !first.HasMore || first.Next == nil || len(first.Items) != 1 || first.Items[0].HospitalID != a.ID || first.Items[0].DisplayName != "Staff 11447" || first.Items[0].DeviceCount != 2 {
		t.Fatalf("invalid first recipient page: %+v", first)
	}
	second := readCentralTestData[recipientPage](t, r.request(t, http.MethodGet, path+"&cursor="+url.QueryEscape(*first.Next), nil, "", true))
	if second.HasMore || second.Next != nil || len(second.Items) != 1 || second.Items[0].HospitalID != b.ID || second.Items[0].UserID != first.Items[0].UserID {
		t.Fatalf("recipient pages merged different hospitals or included a legacy installation: %+v", second)
	}
	if w := r.request(t, http.MethodGet, path+"&q=staff&cursor="+url.QueryEscape(*first.Next), nil, "", true); w.Code != http.StatusBadRequest {
		t.Fatal("filter accepted another scope's cursor", w.Code)
	}
	filtered := readCentralTestData[recipientPage](t, r.request(t, http.MethodGet, path+"&q="+url.QueryEscape("Staff 12448"), nil, "", true))
	if len(filtered.Items) != 1 || filtered.Items[0].HospitalID != b.ID || filtered.HasMore {
		t.Fatalf("verified display name search failed: %+v", filtered)
	}

	input := centralAnnouncementInput{RequestID: "central_private_request_001", Title: "ข้อความเฉพาะบุคคล", Message: "เปิดอ่านหลังเข้าสู่ระบบ", Audience: "user", HospitalID: a.ID, UserID: "7"}
	// A valid admin cookie without CSRF must not queue any jobs.
	adminCSRF := r.csrf
	r.csrf = ""
	if w := r.request(t, http.MethodPost, centralAdminPath, input, "", true); w.Code != http.StatusForbidden {
		t.Fatal("publish accepted missing CSRF", w.Code)
	}
	r.csrf = adminCSRF
	private := readCentralTestData[centralAnnouncement](t, r.request(t, http.MethodPost, centralAdminPath, input, "", true))
	if private.RecipientCount != 1 || private.DeviceCount != 2 || private.Title != input.Title || !contracts.ValidNotificationID(private.ID) {
		t.Fatalf("wrong private audience or counts: %+v", private)
	}
	replay := readCentralTestData[centralAnnouncement](t, r.request(t, http.MethodPost, centralAdminPath, input, "", true))
	if replay.ID != private.ID || replay.DeviceCount != private.DeviceCount || replay.CreatedAt != private.CreatedAt {
		t.Fatalf("replay changed the announcement: %+v", replay)
	}
	input.Message = "changed"
	if w := r.request(t, http.MethodPost, centralAdminPath, input, "", true); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "REQUEST_CONFLICT") {
		t.Fatal("reusing ID with changed contents did not conflict", w.Code, w.Body)
	}
	for _, token := range []string{bToken, otherAccount} {
		if w := r.request(t, http.MethodGet, centralMobilePath+private.ID, nil, token, false); w.Code != http.StatusNotFound {
			t.Fatal("private detail escaped its hospital or account", w.Code, w.Body)
		}
	}
	detail := readCentralTestData[map[string]string](t, r.request(t, http.MethodGet, centralMobilePath+private.ID, nil, aToken, false))
	if detail["body"] != private.Message || detail["published_at"] != private.CreatedAt {
		t.Fatalf("detail lost the stored text or date: %+v", detail)
	}
	broadcast := readCentralTestData[centralAnnouncement](t, r.request(t, http.MethodPost, centralAdminPath,
		centralAnnouncementInput{RequestID: "central_public_request_001", Title: "แจ้งปิดปรับปรุง", Message: "21:00–22:00", Audience: "all"}, "", true))
	if broadcast.RecipientCount != 2 || broadcast.DeviceCount != 3 {
		t.Fatalf("broadcast used ineligible audience or counted duplicate users: %+v", broadcast)
	}
	readCentralTestData[map[string]string](t, r.request(t, http.MethodGet, centralMobilePath+broadcast.ID, nil, bToken, false))

	jobs, err := store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 5 {
		t.Fatalf("want two private and three broadcast device jobs: %+v %v", jobs, err)
	}
	newToken := r.login(t, a.Code)
	readCentralTestData[map[string]bool](t, r.request(t, http.MethodPost, "/api/notification-devices/register", aDevice, newToken, false))
	// Rebinding the same FID to a new session must not deliver older pending work.
	// The addressed account can still read when it has a current registration.
	readCentralTestData[map[string]string](t, r.request(t, http.MethodGet, centralMobilePath+private.ID, nil, newToken, false))
	for _, j := range jobs {
		if j.payload.Notification.Message == private.Message || j.payload.Notification.Title == private.Title {
			t.Fatal("private full message leaked into the provider queue")
		}
	}
	r.app.client.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
		t.Errorf("central detail or delivery unexpectedly used ERP: %s", req.URL)
		return nil, errors.New("unexpected ERP request")
	})
	for _, job := range jobs {
		r.app.deliverNotification(ctx, job)
	}
	if sender.calls != 1 || sender.item.ID != broadcast.ID || sender.item.ExpiresAt <= time.Now().Unix() {
		t.Fatalf("central push did not preserve the original session binding: %+v", sender)
	}
	readCentralTestData[map[string]string](t, r.request(t, http.MethodGet, centralMobilePath+broadcast.ID, nil, bToken, false))
	type historyPage struct {
		Items []centralAnnouncement `json:"items"`
		Next  *string               `json:"next_cursor"`
	}
	history := readCentralTestData[historyPage](t, r.request(t, http.MethodGet, centralAdminPath+"?limit=1", nil, "", true))
	if len(history.Items) != 1 || history.Next == nil || history.Items[0].ID != broadcast.ID || history.Items[0].Delivery["accepted"] != 1 || history.Items[0].Delivery["cancelled"] != 2 {
		t.Fatalf("wrong announcement history or delivery counts: %+v", history)
	}
	history = readCentralTestData[historyPage](t, r.request(t, http.MethodGet, centralAdminPath+"?limit=1&cursor="+url.QueryEscape(*history.Next), nil, "", true))
	if len(history.Items) != 1 || history.Next != nil || history.Items[0].ID != private.ID || history.Items[0].Delivery["cancelled"] != 2 {
		t.Fatalf("wrong second announcement history page: %+v", history)
	}
}

func TestCentralAnnouncementRejectsEmptyAudienceAndERPEvents(t *testing.T) {
	r := rig(t)
	in := centralAnnouncementInput{RequestID: "central_no_recipient_001", Title: "Title", Message: "Body", Audience: "all"}
	if w := r.request(t, http.MethodPost, centralAdminPath, in, "", true); w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "PUSH_UNAVAILABLE") {
		t.Fatal(w.Code, w.Body)
	}
	r.app.config.NotificationSender = &fixturePushSender{}
	if w := r.request(t, http.MethodPost, centralAdminPath, in, "", true); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "NO_RECIPIENTS") {
		t.Fatal(w.Code, w.Body)
	}
	in.Audience, in.HospitalID, in.UserID = "user", "missing_hospital_123", "7"
	if w := r.request(t, http.MethodPost, centralAdminPath, in, "", true); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "RECIPIENT_UNAVAILABLE") {
		t.Fatal(w.Code, w.Body)
	}
	in.UserID = "not a user ID"
	if w := r.request(t, http.MethodPost, centralAdminPath, in, "", true); w.Code != http.StatusBadRequest {
		t.Fatal(w.Code, w.Body)
	}
	var rows int
	if err := r.app.config.Store.db.QueryRow("SELECT COUNT(*) FROM central_announcements").Scan(&rows); err != nil || rows != 0 {
		t.Fatal("failed publish left partial data", rows, err)
	}
	item := notifyPushFixture()
	item.Notification.Kind = "central_announcement"
	item.Notification.Target = contracts.NotificationTarget{Service: contracts.CentralAnnouncementService, ID: item.ID, Action: "detail"}
	if validPushBatch(contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{item}}) {
		t.Fatal("ERP outbox was allowed to author central announcements")
	}
}

func TestCentralAnnouncementPinsEachInstallationToItsOriginalSession(t *testing.T) {
	ctx := context.Background()
	store, hospitals, sessions := notifyGatewayFixture(t)
	h := hospitals[0]
	// Existing session rows may have either JSON representation of the same user ID.
	secondSession, err := store.createSession(ctx, h, contracts.Token{
		UserID: json.RawMessage(`"42"`), AccessToken: "another-session", ExpiresAt: time.Now().Add(time.Hour).Unix(),
	})
	if err != nil {
		t.Fatal(err)
	}
	first := centralTestDevice("central_original_device_1", "abcdefghijklmnopqrstuv")
	second := centralTestDevice("central_original_device_2", "bcdefghijklmnopqrstuvw")
	if err := store.registerNotificationDevice(ctx, h, sessions[0], first); err != nil {
		t.Fatal(err)
	}
	if err := store.registerNotificationDevice(ctx, h, secondSession, second); err != nil {
		t.Fatal(err)
	}
	result, err := store.publishCentralAnnouncement(ctx, centralAnnouncementInput{
		RequestID: "central_session_pin_request", Title: "ประกาศ", Message: "เนื้อหา", Audience: "all",
	}, true)
	if err != nil || result.DeviceCount != 2 || result.RecipientCount != 1 {
		t.Fatalf("could not queue to both eligible installations: %+v %v", result, err)
	}
	if err := store.registerNotificationDevice(ctx, h, secondSession, first); err != nil {
		t.Fatal(err)
	}
	sender := &fixturePushSender{}
	app, err := New(Config{Store: store, AdminUsername: "fixtures", AdminPassword: "fixture password", NotificationSender: sender, ApprovedUpstreams: []string{h.Code + "=" + h.APIURL}})
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 2 {
		t.Fatal("missing central device jobs", err)
	}
	for _, job := range jobs {
		app.deliverNotification(ctx, job)
		var status string
		if err = store.db.QueryRowContext(ctx, "SELECT status FROM notify_jobs WHERE id=?", job.id).Scan(&status); err != nil {
			t.Fatal(err)
		}
		want := "accepted"
		if job.installation == first.InstallationID {
			want = "cancelled"
		}
		if status != want {
			t.Fatalf("device %s has delivery status %s, want %s", job.installation, status, want)
		}
	}
	if sender.calls != 1 {
		t.Fatal("more than the one unchanged installation reached the sender", sender.calls)
	}
}

func TestCentralRegistrationKeepsCentralCapabilityOutOfERPDelivery(t *testing.T) {
	ctx := context.Background()
	store, hospitals, sessions := notifyGatewayFixture(t)
	hospital := hospitals[0]
	device := centralTestDevice("central_installation_erp", "abcdefghijklmnopqrstuv")
	if err := store.registerNotificationDevice(ctx, hospital, sessions[0], device); err != nil {
		t.Fatal(err)
	}
	item := notifyPushFixture()
	if err := store.ingestNotificationBatch(ctx, hospital, contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{item}}); err != nil {
		t.Fatal(err)
	}
	sender := &fixturePushSender{}
	app, err := New(Config{Store: store, AdminUsername: "fixtures", AdminPassword: "fixture password", NotificationSender: sender, ApprovedUpstreams: []string{hospital.Code + "=" + hospital.APIURL}, Client: &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		switch req.URL.Path {
		case "/api/status":
			writeData(w, contracts.Status{HospitalCode: hospital.Code, APIVersion: contracts.Version, ERPReachable: true, Backend: "erp_api_module"})
		case "/api/notification-outbox/1":
			if req.URL.RawQuery != "" || req.Header.Get("Authorization") != "Bearer local-test-token" {
				t.Errorf("central service changed the legacy ERP lookup: %s", req.URL)
			}
			writeData(w, item)
		default:
			t.Fatalf("unexpected ERP request: %s", req.URL)
		}
		return w.Result(), nil
	})}})
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 1 {
		t.Fatal("missing ERP notification job", err)
	}
	app.deliverNotification(ctx, jobs[0])
	if sender.calls != 1 || sender.item.Notification.Target.Service != "leave" {
		t.Fatalf("legacy ERP job no longer delivered: %+v", sender)
	}
}

func TestCentralAnnouncementFCMUsesItsOwnChannelAndSessionExpiry(t *testing.T) {
	var payload map[string]any
	sender := &FCMSender{project: "test-project", tokens: oauth2.StaticTokenSource(&oauth2.Token{AccessToken: "fixture"}), client: &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
		if err := json.NewDecoder(req.Body).Decode(&payload); err != nil {
			t.Fatal(err)
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{}`))}, nil
	})}}
	item := notifyPushFixture()
	item.Notification.Target = contracts.NotificationTarget{Service: contracts.CentralAnnouncementService, ID: item.ID, Action: "detail"}
	item.ExpiresAt = time.Now().Add(time.Minute).Unix()
	if err := sender.Send(context.Background(), "abcdefghijklmnopqrstuv", "11447", item, "fixture"); err != nil {
		t.Fatal(err)
	}
	msg := payload["message"].(map[string]any)
	android := msg["android"].(map[string]any)
	alert := android["notification"].(map[string]any)
	aps := msg["apns"].(map[string]any)["payload"].(map[string]any)["aps"].(map[string]any)
	if alert["channel_id"] != "hospital_erp_central_announcements" || alert["tag"] != "hospital_erp_central_1" || alert["notification_count"] != nil || aps["badge"] != nil || android["ttl"] == "86400s" {
		t.Fatalf("central FCM message mutated the ERP badge or outlived its session: %+v", msg)
	}
	item.ExpiresAt = time.Now().Add(-time.Second).Unix()
	if err := sender.Send(context.Background(), "abcdefghijklmnopqrstuv", "11447", item, "fixture"); !errors.Is(err, errCentralDeliveryExpired) {
		t.Fatal("expired session still used the FCM endpoint", err)
	}
}
