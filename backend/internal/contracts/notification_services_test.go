package contracts

import "testing"

func TestNotificationServicesNegotiation(t *testing.T) {
	for _, tc := range []struct {
		raw, want string
		ok        bool
	}{
		{"", "leave,documents", true},
		{"leave,documents", "leave,documents", true},
		{"repairs,documents,leave", "leave,documents,repairs", true},
		{"repairs", "repairs", true},
		{"documents,leave", "leave,documents", true},
		{"leave,leave", "", false},
		{"leave,documents,unknown", "", false},
		{"leave, documents", "", false},
		{"leave,", "", false},
		{",repairs", "", false},
		{"REPAIRS", "", false},
		{"leave\x00,repairs", "", false},
	} {
		t.Run(tc.raw, func(t *testing.T) {
			got, ok := NormalizeNotificationServices(tc.raw)
			if got != tc.want || ok != tc.ok {
				t.Fatalf("NormalizeNotificationServices(%q) = %q, %v; want %q, %v", tc.raw, got, ok, tc.want, tc.ok)
			}
		})
	}
}

func TestRepairNotificationTargets(t *testing.T) {
	for _, tc := range []struct {
		target NotificationTarget
		valid  bool
	}{
		{NotificationTarget{Service: "repairs", ID: "71", Action: "detail"}, true},
		{NotificationTarget{Service: "repairs", ID: "71", Action: "accept"}, false},
		{NotificationTarget{Service: "repairs", ID: "71", Action: "feedback"}, false},
		{NotificationTarget{Service: "repairs", ID: "71", Action: "approval"}, false},
		{NotificationTarget{Service: "repairs", ID: "0", Action: "detail"}, false},
		{NotificationTarget{Service: "leave", ID: "71", Action: "approval"}, true},
		{NotificationTarget{Service: "documents", ID: "71", Action: "detail"}, true},
	} {
		if ValidNotificationTarget(tc.target) != tc.valid {
			t.Fatalf("unexpected target validity: %+v", tc)
		}
	}
}
