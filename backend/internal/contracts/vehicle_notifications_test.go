package contracts

import "testing"

func TestVehicleNotificationServiceCapabilitiesAndTargets(t *testing.T) {
	got, ok := NormalizeNotificationServices("vehicles,meetings,documents,repairs,leave")
	if !ok || got != "leave,documents,repairs,meetings,vehicles" {
		t.Fatalf("vehicle scope did not retain existing capabilities: %q %v", got, ok)
	}
	if NotificationServicesInclude(LegacyNotificationServices, "vehicles") || !NotificationServicesInclude(got, "vehicles") {
		t.Fatal("vehicle pushes must use the installation's negotiated capabilities")
	}
	for _, action := range []string{"driver", "rating"} {
		if !ValidNotificationTarget(NotificationTarget{Service: "vehicles", ID: "71", Action: action}) {
			t.Fatal("valid vehicle target rejected", action)
		}
	}
	for _, action := range []string{"detail", "approval", "complete", "../rating", ""} {
		if ValidNotificationTarget(NotificationTarget{Service: "vehicles", ID: "71", Action: action}) {
			t.Fatal("unsupported vehicle action accepted", action)
		}
	}
	for _, service := range []string{"leave", "documents", "repairs", "meetings"} {
		if ValidNotificationTarget(NotificationTarget{Service: service, ID: "71", Action: "rating"}) {
			t.Fatal("vehicle assessment action broadened another service", service)
		}
	}
}
