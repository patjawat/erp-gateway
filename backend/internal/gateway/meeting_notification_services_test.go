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
)

func meetingPushFixture(id, kind, action string) contracts.NotificationPushItem {
	item := notifyPushFixture()
	item.ID, item.Notification.ID = id, id
	item.Notification.Kind = kind
	item.Notification.Target = contracts.NotificationTarget{Service: "meetings", ID: "91", Action: action}
	return item
}

func TestMeetingCombinedClientRegistrationPreservesCapabilitiesAndHospital(t *testing.T) {
	const services = "leave,documents,repairs,meetings,vehicles"
	r := relayRig(t, func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodGet || req.URL.Path != "/api/profile" {
			t.Fatalf("unexpected registration identity lookup: %s %s", req.Method, req.URL)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":{"id":7}}`)
	})
	r.app.config.NotificationSender = &fixturePushSender{}
	response := relayRequest(r, http.MethodPost, "/api/notification-devices/register",
		`{"installation_id":"meeting_install_001","fid":"abcdefghijklmnopqrstuv","platform":"ios","services":"`+services+`"}`,
		http.Header{"Content-Type": {"application/json"}})
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"registered":true`) {
		t.Fatalf("current combined client capability was rejected: %d %s", response.Code, response.Body.String())
	}
	var gotServices, hospitalID, userID string
	if err := r.store.db.QueryRow("SELECT services,hospital_id,user_id FROM notify_devices WHERE installation=?", "meeting_install_001").Scan(&gotServices, &hospitalID, &userID); err != nil {
		t.Fatal(err)
	}
	if gotServices != services || hospitalID != r.sites["12448"].ID || userID != "7" {
		t.Fatalf("registration lost capabilities or authenticated identity: %s %s %s", gotServices, hospitalID, userID)
	}
}

func TestMeetingFanoutRequiresExplicitCapabilityAndSameHospital(t *testing.T) {
	store, hospitals, sessions := notifyGatewayFixture(t)
	ctx := context.Background()
	for i, in := range []contracts.NotificationDeviceInput{
		{InstallationID: "legacy_install_001", FID: "abcdefghijklmnopqrstuv", Platform: "android"},
		{InstallationID: "repair_install_001", FID: "bcdefghijklmnopqrstuvw", Platform: "android", Services: "leave,documents,repairs"},
		{InstallationID: "meeting_install_001", FID: "cdefghijklmnopqrstuvwx", Platform: "ios", Services: "leave,documents,repairs,meetings,vehicles"},
		{InstallationID: "other_hospital_001", FID: "defghijklmnopqrstuvwxy", Platform: "ios", Services: "meetings"},
	} {
		hospital := 0
		if i == 3 {
			hospital = 1
		}
		if err := store.registerNotificationDevice(ctx, hospitals[hospital], sessions[hospital], in); err != nil {
			t.Fatal(err)
		}
	}
	batch := contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{
		meetingPushFixture("3", "meeting_requested", "approval"),
		meetingPushFixture("4", "meeting_approved", "detail"),
		meetingPushFixture("5", "meeting_rejected", "detail"),
	}}
	for range 2 {
		if err := store.ingestNotificationBatch(ctx, hospitals[0], batch); err != nil {
			t.Fatal(err)
		}
	}
	jobs, err := store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 3 {
		t.Fatalf("expected one scoped job for each meeting event: %+v, %v", jobs, err)
	}
	for _, job := range jobs {
		if job.installation != "meeting_install_001" || job.hospital != hospitals[0].ID {
			t.Fatalf("meeting job reached an unsupported or foreign installation: %+v", job)
		}
	}
}

func TestMeetingDeliveryRechecksCapabilityHospitalAndTargetAccess(t *testing.T) {
	for _, change := range []string{"none", "downgrade", "rebind", "forbidden", "foreign-user"} {
		t.Run(change, func(t *testing.T) {
			store, hospitals, sessions := notifyGatewayFixture(t)
			ctx := context.Background()
			in := contracts.NotificationDeviceInput{InstallationID: "meeting_install_001", FID: "abcdefghijklmnopqrstuv", Platform: "ios", Services: "leave,documents,repairs,meetings,vehicles"}
			if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
				t.Fatal(err)
			}
			item := meetingPushFixture("3", "meeting_requested", "approval")
			if err := store.ingestNotificationBatch(ctx, hospitals[0], contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{item}}); err != nil {
				t.Fatal(err)
			}
			sender := &fixturePushSender{}
			app, err := New(Config{Store: store, AdminUsername: "fixtures", AdminPassword: "isolated fixture password", NotificationSender: sender, ApprovedUpstreams: []string{hospitals[0].Code + "=" + hospitals[0].APIURL}, Client: &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
				if req.URL.Path == "/api/status" {
					body, _ := json.Marshal(map[string]any{"data": contracts.Status{HospitalCode: hospitals[0].Code, APIVersion: contracts.Version, ERPReachable: true, Backend: "erp_api_module"}})
					return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(body))}, nil
				}
				if req.URL.Path != "/api/notification-outbox/3" || req.URL.Query().Get("services") != "leave,documents,repairs,meetings,vehicles" || len(req.URL.Query()) != 1 || req.Header.Get("Authorization") != "Bearer local-test-token" {
					t.Fatalf("unscoped or unauthorized meeting delivery check: %s", req.URL)
				}
				switch change {
				case "downgrade":
					in.Services = "leave,documents,repairs"
					if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
						t.Fatal(err)
					}
				case "rebind":
					if err := store.registerNotificationDevice(ctx, hospitals[1], sessions[1], in); err != nil {
						t.Fatal(err)
					}
				case "forbidden":
					return &http.Response{StatusCode: 403, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader([]byte(`{"error":{"code":"FORBIDDEN"}}`)))}, nil
				}
				current := item
				current.UnreadCount = 8
				if change == "foreign-user" {
					current.UserID = "43"
				}
				body, _ := json.Marshal(map[string]any{"data": current})
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(body))}, nil
			})}})
			if err != nil {
				t.Fatal(err)
			}
			jobs, err := store.nextNotificationJobs(ctx)
			if err != nil || len(jobs) != 1 {
				t.Fatal("missing meeting job", err)
			}
			app.deliverNotification(ctx, jobs[0])
			var status string
			if err := store.db.QueryRow("SELECT status FROM notify_jobs WHERE id=?", jobs[0].id).Scan(&status); err != nil {
				t.Fatal(err)
			}
			if change == "none" {
				if sender.calls != 1 || sender.item.UnreadCount != 8 || sender.item.Notification.Target.Action != "approval" || status != "accepted" {
					t.Fatalf("meeting delivery lost scoped current data: %+v %s", sender, status)
				}
			} else {
				want := "cancelled"
				if change == "foreign-user" {
					want = "pending"
				}
				if sender.calls != 0 || status != want {
					t.Fatalf("invalid meeting target was delivered: %s, %+v, %s", change, sender, status)
				}
			}
		})
	}
}
