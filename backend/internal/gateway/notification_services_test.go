package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"erp-platform/gateway/internal/contracts"
	"golang.org/x/oauth2"
)

func repairPushFixture() contracts.NotificationPushItem {
	item := notifyPushFixture()
	item.ID, item.Notification.ID = "2", "2"
	item.Notification.Kind = "repair_created"
	item.Notification.Target = contracts.NotificationTarget{Service: "repairs", ID: "71", Action: "detail"}
	return item
}

func TestRepairCreatedFCMDoesNotExposeInboxLocationOrProblem(t *testing.T) {
	item := repairPushFixture()
	item.Notification.Title = "ห้องประชุม ชั้น 2"
	item.Notification.Message = "เครื่องปรับอากาศไม่เย็น · ความเร่งด่วน สูง · งานซ่อมบำรุง"
	var payload map[string]any
	sender := &FCMSender{project: "test-project", tokens: oauth2.StaticTokenSource(&oauth2.Token{AccessToken: "fixture-token"}), client: &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
		if err := json.NewDecoder(req.Body).Decode(&payload); err != nil {
			t.Fatal(err)
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"name":"fixture-message"}`))}, nil
	})}}
	if err := sender.Send(context.Background(), "abcdefghijklmnopqrstuv", "11447", item, "repair-created-job"); err != nil {
		t.Fatal(err)
	}
	message := payload["message"].(map[string]any)
	alert := message["notification"].(map[string]any)
	if alert["title"] != "มีงานแจ้งซ่อมใหม่" || alert["body"] != "เปิดแอปเพื่อดูงานที่ส่งถึงแผนกของคุณ" {
		t.Fatalf("repair lock-screen alert exposed inbox details: %+v", alert)
	}
	data := message["data"].(map[string]any)
	if data["notification_id"] != item.ID || data["target_id"] != "71" || data["service"] != "repairs" || data["hospital_code"] != "11447" {
		t.Fatal("generic alert changed authenticated routing metadata", data)
	}
	raw, err := json.Marshal(payload)
	if err != nil || bytes.Contains(raw, []byte(item.Notification.Title)) || bytes.Contains(raw, []byte("เครื่องปรับอากาศไม่เย็น")) {
		t.Fatal("sensitive inbox text remains in the FCM payload", err)
	}
}

func TestRepairFanoutUsesInstallationServices(t *testing.T) {
	store, hospitals, sessions := notifyGatewayFixture(t)
	ctx := context.Background()
	for _, in := range []contracts.NotificationDeviceInput{
		{InstallationID: "legacy_install_001", FID: "abcdefghijklmnopqrstuv", Platform: "android"},
		{InstallationID: "modern_install_001", FID: "bcdefghijklmnopqrstuvw", Platform: "ios", Services: "repairs,documents,leave"},
	} {
		if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
			t.Fatal(err)
		}
	}
	batch := contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{notifyPushFixture(), repairPushFixture()}}
	if err := store.ingestNotificationBatch(ctx, hospitals[0], batch); err != nil {
		t.Fatal(err)
	}
	jobs, err := store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 3 {
		t.Fatalf("expected two leave jobs and one modern repair job: %+v, %v", jobs, err)
	}
	for _, job := range jobs {
		if job.payload.Notification.Target.Service == "repairs" && job.installation != "modern_install_001" {
			t.Fatal("legacy installation received an unsupported repair notification")
		}
	}
	if err := store.ingestNotificationBatch(ctx, hospitals[0], batch); err != nil {
		t.Fatal(err)
	}
	jobs, err = store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 3 {
		t.Fatal("replayed batch duplicated device jobs", err)
	}
}

func TestRepairJobRechecksCurrentDeviceServices(t *testing.T) {
	store, hospitals, sessions := notifyGatewayFixture(t)
	ctx := context.Background()
	in := contracts.NotificationDeviceInput{InstallationID: "modern_install_001", FID: "abcdefghijklmnopqrstuv", Platform: "ios", Services: "leave,documents,repairs"}
	if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
		t.Fatal(err)
	}
	if err := store.ingestNotificationBatch(ctx, hospitals[0], contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{repairPushFixture()}}); err != nil {
		t.Fatal(err)
	}
	jobs, err := store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 1 {
		t.Fatal("missing repair job", err)
	}
	in.Services = ""
	if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
		t.Fatal(err)
	}
	if ok, err := store.notificationJobToken(ctx, &jobs[0]); err != nil || ok {
		t.Fatal("downgraded installation retained repair delivery", err)
	}
}

func TestDeviceServicesValidationDoesNotReplaceExistingBinding(t *testing.T) {
	store, hospitals, sessions := notifyGatewayFixture(t)
	ctx := context.Background()
	in := contracts.NotificationDeviceInput{InstallationID: "modern_install_001", FID: "abcdefghijklmnopqrstuv", Platform: "ios", Services: "leave,documents,repairs"}
	if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
		t.Fatal(err)
	}
	in.Services = "leave,repairs,repairs"
	if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err == nil {
		t.Fatal("duplicate services were accepted")
	}
	var got string
	if err := store.db.QueryRow("SELECT services FROM notify_devices WHERE installation=?", in.InstallationID).Scan(&got); err != nil || got != "leave,documents,repairs" {
		t.Fatal("invalid capability request changed the existing binding", got, err)
	}
}

func TestRepairDeliveryRequestsCurrentInstallationScopeAndBadge(t *testing.T) {
	for _, change := range []string{"none", "downgrade", "rebind", "narrow"} {
		t.Run(change, func(t *testing.T) { testRepairDeliveryInstallationScope(t, change) })
	}
}

func testRepairDeliveryInstallationScope(t *testing.T, change string) {
	t.Helper()
	store, hospitals, sessions := notifyGatewayFixture(t)
	ctx := context.Background()
	in := contracts.NotificationDeviceInput{InstallationID: "modern_install_001", FID: "abcdefghijklmnopqrstuv", Platform: "ios", Services: "leave,documents,repairs"}
	if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
		t.Fatal(err)
	}
	item := repairPushFixture()
	if err := store.ingestNotificationBatch(ctx, hospitals[0], contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{item}}); err != nil {
		t.Fatal(err)
	}
	sender := &fixturePushSender{}
	app, err := New(Config{Store: store, AdminUsername: "fixtures", AdminPassword: "isolated fixture password", NotificationSender: sender, ApprovedUpstreams: []string{hospitals[0].Code + "=" + hospitals[0].APIURL}, Client: &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/api/status" {
			body, _ := json.Marshal(map[string]any{"data": contracts.Status{HospitalCode: hospitals[0].Code, APIVersion: contracts.Version, ERPReachable: true, Backend: "erp_api_module"}})
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(body))}, nil
		}
		if req.URL.Path != "/api/notification-outbox/2" || req.URL.Query().Get("services") != "leave,documents,repairs" || len(req.URL.Query()) != 1 || req.Header.Get("Authorization") != "Bearer local-test-token" {
			t.Fatalf("unscoped or unauthorized delivery check: %s", req.URL)
		}
		switch change {
		case "downgrade":
			in.Services = ""
			if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
				t.Fatal(err)
			}
		case "rebind":
			if err := store.registerNotificationDevice(ctx, hospitals[1], sessions[1], in); err != nil {
				t.Fatal(err)
			}
		case "narrow":
			in.Services = "repairs"
			if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
				t.Fatal(err)
			}
		}
		current := item
		current.UnreadCount = 7
		body, _ := json.Marshal(map[string]any{"data": current})
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(body))}, nil
	})}})
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 1 {
		t.Fatal(err)
	}
	app.deliverNotification(ctx, jobs[0])
	var status string
	if err := store.db.QueryRow("SELECT status FROM notify_jobs WHERE id=?", jobs[0].id).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if change == "none" {
		if sender.calls != 1 || sender.item.UnreadCount != 7 || status != "accepted" {
			t.Fatalf("delivery did not use current scoped unread count: %+v %s", sender, status)
		}
	} else {
		want := "cancelled"
		if change == "narrow" {
			want = "pending"
		}
		if sender.calls != 0 || status != want {
			t.Fatalf("changed installation was sent stale data: %s, %+v, %s", change, sender, status)
		}
	}
}

func TestNotificationRegistrationRejectsInvalidServiceCapabilities(t *testing.T) {
	for _, services := range []string{`"repairs,repairs"`, `"leave,unknown"`, `["leave","repairs"]`} {
		t.Run(services, func(t *testing.T) {
			r := newDirectoryDiscoveryRig(t)
			w := relayRequest(r, http.MethodPost, "/api/notification-devices/register", `{"installation_id":"modern_install_001","fid":"abcdefghijklmnopqrstuv","platform":"ios","services":`+services+`}`, http.Header{"Content-Type": {"application/json"}})
			if w.Code != 400 {
				t.Fatalf("invalid capability should fail before registration: %d %s", w.Code, w.Body.String())
			}
			var count int
			if err := r.store.db.QueryRow("SELECT COUNT(*) FROM notify_devices").Scan(&count); err != nil || count != 0 {
				t.Fatal("invalid request registered an installation", err)
			}
		})
	}
}

func TestRepairBusinessRelayPreservesWorkRoutesAndNotificationScope(t *testing.T) {
	for _, tc := range []struct{ method, target, body string }{
		{http.MethodGet, "/api/repairs/work/options", ""},
		{http.MethodGet, "/api/repairs/work?scope=mine&page=1&per_page=20&repair_group=1", ""},
		{http.MethodGet, "/api/repairs/71/work", ""},
		{http.MethodGet, "/api/repairs/71/team?page=2&per_page=20", ""},
		{http.MethodPost, "/api/repairs/71/accept", `{"request_id":"repair-accept-0001"}`},
		{http.MethodPost, "/api/repairs/work/state", `{"ids":["71","72"]}`},
		{http.MethodGet, "/api/notifications/2/repair?services=leave%2Cdocuments%2Crepairs", ""},
		{http.MethodPost, "/api/notifications/read-all?services=leave%2Cdocuments%2Crepairs", `{"snapshot":"2"}`},
	} {
		t.Run(tc.target, func(t *testing.T) {
			r := relayRig(t, func(w http.ResponseWriter, req *http.Request) {
				body, _ := io.ReadAll(req.Body)
				if req.Method != tc.method || req.URL.RequestURI() != tc.target || string(body) != tc.body {
					t.Fatalf("relay changed repair request: %s %s %s", req.Method, req.URL.RequestURI(), body)
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"data":{"opaque":"preserved"}}`)
			})
			w := relayRequest(r, tc.method, tc.target, tc.body, http.Header{"Content-Type": {"application/json"}})
			if w.Code != 200 || !strings.Contains(w.Body.String(), `"opaque":"preserved"`) {
				t.Fatalf("repair relay failed: %d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestNotificationServicesUpgradePreservesExistingDevice(t *testing.T) {
	store, _, _ := notifyGatewayFixture(t)
	if _, err := store.db.Exec("DROP TABLE notify_devices; CREATE TABLE notify_devices(installation TEXT PRIMARY KEY,hospital_id TEXT,user_id TEXT,session_hash TEXT,token_hash TEXT,token BLOB,platform TEXT,enabled INTEGER,updated_at INTEGER); INSERT INTO notify_devices VALUES('old-install','hospital','42','session','token',X'0102','ios',1,123)"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := store.migrateNotifications(); err != nil {
			t.Fatal(err)
		}
	}
	var services string
	var token []byte
	var updated int64
	if err := store.db.QueryRow("SELECT services,token,updated_at FROM notify_devices WHERE installation='old-install'").Scan(&services, &token, &updated); err != nil || services != "leave,documents" || !bytes.Equal(token, []byte{1, 2}) || updated != 123 {
		t.Fatal("legacy device data was changed", services, token, updated, err)
	}
	var jobCount int
	if err := store.db.QueryRow("SELECT COUNT(*) FROM notify_jobs WHERE created_at>?", time.Now().Unix()).Scan(&jobCount); err != nil || jobCount != 0 {
		t.Fatal("schema upgrade created work", err)
	}
}
