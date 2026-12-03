package gateway

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"erp-platform/gateway/internal/contracts"
)

func vehiclePushFixture() contracts.NotificationPushItem {
	item := notifyPushFixture()
	item.ID, item.Notification.ID = "3", "3"
	item.Notification.Kind = "vehicle_completed"
	item.Notification.Target = contracts.NotificationTarget{Service: "vehicles", ID: "71", Action: "rating"}
	return item
}

func TestVehicleFanoutNegotiatesCapabilitiesAndDoesNotDuplicateJobs(t *testing.T) {
	store, hospitals, sessions := notifyGatewayFixture(t)
	ctx := context.Background()
	for _, in := range []contracts.NotificationDeviceInput{
		{InstallationID: "legacy_vehicle_001", FID: "abcdefghijklmnopqrstuv", Platform: "android"},
		{InstallationID: "modern_vehicle_001", FID: "bcdefghijklmnopqrstuvw", Platform: "ios", Services: "leave,documents,repairs,meetings,vehicles"},
	} {
		if err := store.registerNotificationDevice(ctx, hospitals[0], sessions[0], in); err != nil {
			t.Fatal(err)
		}
	}
	batch := contracts.NotificationPushBatch{Items: []contracts.NotificationPushItem{vehiclePushFixture()}}
	for range 2 {
		if err := store.ingestNotificationBatch(ctx, hospitals[0], batch); err != nil {
			t.Fatal(err)
		}
	}
	jobs, err := store.nextNotificationJobs(ctx)
	if err != nil || len(jobs) != 1 || jobs[0].installation != "modern_vehicle_001" {
		t.Fatalf("vehicle event leaked to legacy installation or duplicated: %+v %v", jobs, err)
	}
}

func TestVehicleNotificationResolutionRemainsAnAuthenticatedBusinessRelay(t *testing.T) {
	const target = "/api/notifications/3/vehicle?services=leave%2Cdocuments%2Crepairs%2Cmeetings%2Cvehicles"
	r := relayRig(t, func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodGet || req.URL.RequestURI() != target {
			t.Fatal("vehicle notification resolution changed in relay", req.Method, req.URL.RequestURI())
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":{"id":"71","action":"rating"}}`)
	})
	w := relayRequest(r, http.MethodGet, target, "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"action":"rating"`) {
		t.Fatalf("vehicle resolution relay failed: %d %s", w.Code, w.Body.String())
	}
}
