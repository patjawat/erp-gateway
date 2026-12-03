package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"erp-platform/gateway/internal/contracts"
	"golang.org/x/oauth2"
)

const announcementClientServices = "leave,documents,repairs,meetings,vehicles,announcements"

func announcementPushFixture() contracts.NotificationPushItem {
	item := notifyPushFixture()
	item.ID, item.Notification.ID = "8", "8"
	item.Notification.Kind = "announcement_published"
	item.Notification.Title = "ข่าวประชาสัมพันธ์ใหม่"
	item.Notification.Message = "ชวนบุคลากรร่วมกิจกรรมสร้างสุข"
	item.Notification.Target = contracts.NotificationTarget{Service: "announcements", ID: "71", Action: "detail"}
	return item
}

func TestAnnouncementRegistrationPreservesExplicitServicesAndAuthenticatedIdentity(t *testing.T) {
	r := relayRig(t, func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodGet || req.URL.Path != "/api/profile" {
			t.Fatalf("unexpected identity lookup: %s %s", req.Method, req.URL)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":{"id":7}}`)
	})
	r.app.config.NotificationSender = &fixturePushSender{}
	response := relayRequest(r, http.MethodPost, "/api/notification-devices/register",
		`{"installation_id":"announcement_install_001","fid":"abcdefghijklmnopqrstuv","platform":"ios","services":"announcements,vehicles,meetings,repairs,documents,leave"}`,
		http.Header{"Content-Type": {"application/json"}})
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"registered":true`) {
		t.Fatalf("announcement capability rejected: %d %s", response.Code, response.Body.String())
	}
	var services, hospital, user string
	if err := r.store.db.QueryRow("SELECT services,hospital_id,user_id FROM notify_devices WHERE installation=?", "announcement_install_001").Scan(&services, &hospital, &user); err != nil {
		t.Fatal(err)
	}
	if services != announcementClientServices || hospital != r.sites["12448"].ID || user != "7" {
		t.Fatalf("registration lost capability or authenticated binding: %s %s %s", services, hospital, user)
	}
}

func TestAnnouncementBatchRequiresPublicationAndKeepsExistingServices(t *testing.T) {
	item := announcementPushFixture()
	batch := contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{notifyPushFixture(), repairPushFixture(), item}}
	if !validPushBatch(batch) {
		t.Fatal("mixed legacy and published announcement batch rejected")
	}
	item.Notification.Kind = "announcement_updated"
	if validPushBatch(contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{item}}) {
		t.Fatal("non-publication announcement batch accepted")
	}
}

func TestAnnouncementFanoutIsCapabilityRecipientHospitalScopedAndIdempotent(t *testing.T) {
	store, hospitals, sessions := notifyGatewayFixture(t)
	ctx := context.Background()
	for i, in := range []contracts.NotificationDeviceInput{
		{InstallationID: "legacy_announcement_001", FID: "abcdefghijklmnopqrstuv", Platform: "android"},
		{InstallationID: "previous_five_001", FID: "bcdefghijklmnopqrstuvw", Platform: "ios", Services: "leave,documents,repairs,meetings,vehicles"},
		{InstallationID: "announcement_install_001", FID: "cdefghijklmnopqrstuvwx", Platform: "ios", Services: announcementClientServices},
		{InstallationID: "foreign_announcement_001", FID: "defghijklmnopqrstuvwxy", Platform: "android", Services: "announcements"},
	} {
		hospital := 0
		if i == 3 {
			hospital = 1
		}
		if err := store.registerNotificationDevice(ctx, hospitals[hospital], sessions[hospital], in); err != nil {
			t.Fatal(err)
		}
	}
	foreignRecipient := announcementPushFixture()
	foreignRecipient.ID, foreignRecipient.Notification.ID, foreignRecipient.UserID = "9", "9", "43"
	batch := contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{announcementPushFixture(), foreignRecipient}}
	for range 2 {
		if err := store.ingestNotificationBatch(ctx, hospitals[0], batch); err != nil {
			t.Fatal(err)
		}
	}
	jobs, err := store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("expected one scoped, deduplicated announcement job: %+v %v", jobs, err)
	}
	job := jobs[0]
	if job.installation != "announcement_install_001" || job.hospital != hospitals[0].ID || job.payload.UserID != "42" || job.event != "8" {
		t.Fatalf("announcement reached a legacy, foreign or wrong-recipient installation: %+v", job)
	}
}

func TestAnnouncementDeliveryRechecksEligibilityAndInstallationBeforeSend(t *testing.T) {
	for _, change := range []string{"none", "downgrade", "rebind", "withdrawn", "read", "wrong-kind"} {
		t.Run(change, func(t *testing.T) {
			store, hospitals, sessions := notifyGatewayFixture(t)
			ctx := context.Background()
			in := contracts.NotificationDeviceInput{InstallationID: "announcement_install_001", FID: "abcdefghijklmnopqrstuv", Platform: "ios", Services: announcementClientServices}
			if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
				t.Fatal(err)
			}
			item := announcementPushFixture()
			if err := store.ingestNotificationBatch(ctx, hospitals[0], contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{item}}); err != nil {
				t.Fatal(err)
			}
			sender := &fixturePushSender{}
			app, err := New(Config{Store: store, AdminUsername: "fixtures", AdminPassword: "isolated fixture password", NotificationSender: sender, ApprovedUpstreams: []string{hospitals[0].Code + "=" + hospitals[0].APIURL}, Client: &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
				if req.URL.Path == "/api/status" {
					body, _ := json.Marshal(map[string]any{"data": contracts.Status{HospitalCode: hospitals[0].Code, APIVersion: contracts.Version, ERPReachable: true, Backend: "erp_api_module"}})
					return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(body))}, nil
				}
				if req.Method != http.MethodGet || req.URL.Path != "/api/notification-outbox/8" || req.URL.Query().Get("services") != announcementClientServices || len(req.URL.Query()) != 1 || req.Header.Get("Authorization") != "Bearer local-test-token" {
					t.Fatalf("announcement delivery lost current authenticated service scope: %s %s", req.Method, req.URL)
				}
				switch change {
				case "downgrade":
					in.Services = "leave,documents,repairs,meetings,vehicles"
					if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
						t.Fatal(err)
					}
				case "rebind":
					if err := store.registerNotificationDevice(ctx, hospitals[1], sessions[1], in); err != nil {
						t.Fatal(err)
					}
				case "withdrawn":
					return &http.Response{StatusCode: 404, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"error":{"code":"NOT_FOUND"}}`))}, nil
				}
				current := item
				current.UnreadCount = 5
				current.Notification.IsRead = change == "read"
				if change == "wrong-kind" {
					current.Notification.Kind = "announcement_updated"
				}
				body, _ := json.Marshal(map[string]any{"data": current})
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(body))}, nil
			})}})
			if err != nil {
				t.Fatal(err)
			}
			jobs, err := store.nextNotificationJobs(ctx)
			if err != nil || len(jobs) != 1 {
				t.Fatal("missing announcement job", err)
			}
			app.deliverNotification(ctx, jobs[0])
			var status string
			if err := store.db.QueryRow("SELECT status FROM notify_jobs WHERE id=?", jobs[0].id).Scan(&status); err != nil {
				t.Fatal(err)
			}
			if change == "none" {
				if sender.calls != 1 || sender.item.UnreadCount != 5 || sender.item.Notification.Target.Service != "announcements" || status != "accepted" {
					t.Fatalf("announcement not delivered from current scoped data: %+v %s", sender, status)
				}
			} else {
				want := "cancelled"
				if change == "wrong-kind" {
					want = "pending"
				}
				if sender.calls != 0 || status != want {
					t.Fatalf("invalid announcement was delivered: %s %+v %s", change, sender, status)
				}
			}
		})
	}
}

func TestAnnouncementFCMPreservesNativeRoutingMetadata(t *testing.T) {
	item := announcementPushFixture()
	var payload map[string]any
	sender := &FCMSender{project: "test-project", tokens: oauth2.StaticTokenSource(&oauth2.Token{AccessToken: "fixture-token"}), client: &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
		if err := json.NewDecoder(req.Body).Decode(&payload); err != nil {
			t.Fatal(err)
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"name":"fixture-message"}`))}, nil
	})}}
	if err := sender.Send(context.Background(), "abcdefghijklmnopqrstuv", "11447", item, "announcement-job"); err != nil {
		t.Fatal(err)
	}
	message := payload["message"].(map[string]any)
	data := message["data"].(map[string]any)
	if len(data) != 5 || data["hospital_code"] != "11447" || data["notification_id"] != "8" || data["service"] != "announcements" || data["target_id"] != "71" || data["action"] != "detail" {
		t.Fatal("announcement no longer uses the native notification lookup contract", data)
	}
	alert := message["notification"].(map[string]any)
	if alert["title"] != item.Notification.Title || alert["body"] != item.Notification.Message {
		t.Fatal("announcement alert lost its publication text", alert)
	}
}

func TestAnnouncementDetailAndCoverUseExistingAuthenticatedBusinessRelay(t *testing.T) {
	for _, target := range []string{"/api/pr/announcements/71", "/api/pr/announcements/71/cover"} {
		t.Run(target, func(t *testing.T) {
			r := relayRig(t, func(w http.ResponseWriter, req *http.Request) {
				if req.Method != http.MethodGet || req.URL.RequestURI() != target {
					t.Fatalf("announcement path changed in relay: %s %s", req.Method, req.URL.RequestURI())
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"data":{"id":"71"}}`)
			})
			response := relayRequest(r, http.MethodGet, target, "", nil)
			if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"id":"71"`) {
				t.Fatalf("announcement read did not use existing relay: %d %s", response.Code, response.Body.String())
			}
		})
	}
}
