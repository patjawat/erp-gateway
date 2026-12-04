package gateway

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"erp-platform/gateway/internal/contracts"
)

const attendanceClientServices = "leave,documents,repairs,meetings,vehicles,announcements,attendance"

func TestAttendanceDeviceCapabilityAndRegistration(t *testing.T) {
	r := relayRig(t, func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodGet || req.URL.Path != "/api/profile" {
			t.Fatalf("unexpected identity lookup: %s %s", req.Method, req.URL)
		}
		writeData(w, map[string]int{"id": 7})
	})
	const capabilityPath = "/api/notification-devices/capabilities"
	anonymous := httptest.NewRecorder()
	r.handler.ServeHTTP(anonymous, httptest.NewRequest(http.MethodGet, capabilityPath, nil))
	if anonymous.Code != http.StatusUnauthorized {
		t.Fatalf("capabilities accepted an anonymous request: %d", anonymous.Code)
	}
	response := relayRequest(r, http.MethodGet, capabilityPath, "", nil)
	var capabilities map[string]bool
	if response.Code != http.StatusOK || readEnvelope(response.Result(), &capabilities) != nil || !capabilities["attendance_supported"] || capabilities["push_enabled"] {
		t.Fatalf("unexpected capabilities without provider: %d %s", response.Code, response.Body)
	}

	r.app.config.NotificationSender = &fixturePushSender{}
	response = relayRequest(r, http.MethodPost, "/api/notification-devices/register",
		`{"installation_id":"attendance_install_001","fid":"abcdefghijklmnopqrstuv","platform":"ios","services":"attendance,announcements,vehicles,meetings,repairs,documents,leave"}`,
		http.Header{"Content-Type": {"application/json"}})
	if response.Code != http.StatusOK {
		t.Fatalf("full attendance capability rejected: %d %s", response.Code, response.Body)
	}
	var scope, hospital, user string
	if err := r.store.db.QueryRow("SELECT services,hospital_id,user_id FROM notify_devices WHERE installation=?", "attendance_install_001").Scan(&scope, &hospital, &user); err != nil {
		t.Fatal(err)
	}
	if scope != attendanceClientServices || hospital != r.sites["12448"].ID || user != "7" {
		t.Fatalf("registration changed service or identity scope: %q %q %q", scope, hospital, user)
	}
}

func TestAttendanceOutboxHeaderIsLimitedToMachineFetch(t *testing.T) {
	r := newDirectoryDiscoveryRig(t)
	prior := r.app.client.Transport
	for _, tc := range []struct {
		method, path, header string
	}{
		{http.MethodGet, "/api/notification-outbox", "attendance"},
		{http.MethodGet, "/api/notification-outbox?limit=1", ""},
		{http.MethodGet, "/api/notification-outbox/1", ""},
		{http.MethodPost, "/api/notification-outbox", ""},
		{http.MethodPost, "/api/notification-outbox/ack", ""},
		{http.MethodGet, "/api/profile", ""},
	} {
		r.app.client.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
			if req.URL.Path == "/api/status" {
				if req.Header.Get("X-ERP-Notification-Services") != "" {
					t.Error("attendance header leaked into backend discovery")
				}
				return prior.RoundTrip(req)
			}
			if got := req.Header.Get("X-ERP-Notification-Services"); got != tc.header {
				t.Errorf("%s %s sent attendance header %q; want %q", req.Method, req.URL, got, tc.header)
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{}`))}, nil
		})
		resp, err := r.app.upstream(context.Background(), r.sites["12448"], tc.method, tc.path, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
	}
}

func TestAttendanceDeliveryIncludesReadEventsAndKeepsRecipientScope(t *testing.T) {
	store, hospitals, sessions := notifyGatewayFixture(t)
	ctx := context.Background()
	otherAccount, err := store.createSession(ctx, hospitals[0], contracts.Token{UserID: json.RawMessage(`43`), AccessToken: "other-account-token", ExpiresAt: time.Now().Add(time.Hour).Unix()})
	if err != nil {
		t.Fatal(err)
	}
	for _, fixture := range []struct {
		hospital                   Hospital
		session, installation, fid string
		services                   string
	}{
		{hospitals[0], sessions[0], "attendance_install_001", "abcdefghijklmnopqrstuv", attendanceClientServices},
		{hospitals[0], sessions[0], "legacy_attendance_001", "bcdefghijklmnopqrstuvw", ""},
		{hospitals[0], otherAccount, "other_account_install", "cdefghijklmnopqrstuvwx", attendanceClientServices},
		{hospitals[1], sessions[1], "other_hospital_install", "defghijklmnopqrstuvwxy", attendanceClientServices},
	} {
		in := contracts.NotificationDeviceInput{InstallationID: fixture.installation, FID: fixture.fid, Platform: "ios", Services: fixture.services}
		if err := store.registerNotificationDevice(ctx, fixture.hospital, fixture.session, in); err != nil {
			t.Fatal(err)
		}
	}
	readLeave := notifyPushFixture()
	readLeave.Notification.IsRead = true
	checkIn := notifyPushFixture()
	checkIn.ID, checkIn.Notification.ID = "7", "7"
	checkIn.Notification.Kind = "attendance_check_in"
	checkIn.Notification.Target = contracts.NotificationTarget{Service: "attendance", ID: "71", Action: "detail"}
	checkIn.Notification.IsRead = true
	checkOut := checkIn
	checkOut.ID, checkOut.Notification.ID = "8", "8"
	checkOut.Notification.Kind = "attendance_check_out"
	checkOut.Notification.Target.ID = "72"
	checkOut.Notification.IsRead = false
	batch := contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{readLeave, checkIn, checkOut}}
	if !validPushBatch(batch) {
		t.Error("mixed attendance and legacy batch rejected")
	}
	for range 2 {
		if err := store.ingestNotificationBatch(ctx, hospitals[0], batch); err != nil {
			t.Fatal(err)
		}
	}
	jobs, err := store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 2 {
		t.Fatalf("want one scoped job per attendance event and none for the read leave: %+v %v", jobs, err)
	}
	sender := &fixturePushSender{}
	h := hospitals[0]
	app, err := New(Config{Store: store, AdminUsername: "fixtures", AdminPassword: "fixture password", NotificationSender: sender, ApprovedUpstreams: []string{h.Code + "=" + h.APIURL}, Client: &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		if req.URL.Path == "/api/status" {
			writeData(w, contracts.Status{HospitalCode: h.Code, APIVersion: contracts.Version, ERPReachable: true, Backend: "erp_api_module"})
			return w.Result(), nil
		}
		if req.Method != http.MethodGet || req.URL.Query().Get("services") != attendanceClientServices || req.Header.Get("Authorization") != "Bearer local-test-token" {
			t.Fatalf("invalid attendance delivery authorization: %s %s", req.Method, req.URL)
		}
		current := checkIn
		switch req.URL.Path {
		case "/api/notification-outbox/7":
		case "/api/notification-outbox/8":
			current = checkOut
		default:
			t.Fatalf("unexpected attendance lookup: %s", req.URL)
		}
		current.Notification.IsRead = true
		writeData(w, current)
		return w.Result(), nil
	})}})
	if err != nil {
		t.Fatal(err)
	}
	for i, job := range jobs {
		if job.hospital != h.ID || job.installation != "attendance_install_001" || job.payload.UserID != "42" {
			t.Fatalf("attendance job escaped its hospital or recipient: %+v", job)
		}
		app.deliverNotification(ctx, job)
		if sender.calls != i+1 || sender.item.ID != job.event || !sender.item.Notification.IsRead {
			t.Fatalf("read attendance event was not sent after revalidation: %+v", sender)
		}
	}
}
