package contracts

import "testing"

func TestMeetingNotificationServicesNegotiation(t *testing.T) {
	for _, tc := range []struct {
		raw, want string
		ok        bool
	}{
		{"meetings", "meetings", true},
		{"meetings,repairs,documents,leave", "leave,documents,repairs,meetings", true},
		{"leave,documents,repairs,meetings", "leave,documents,repairs,meetings", true},
		{"leave,documents,repairs,meetings,vehicles", "leave,documents,repairs,meetings,vehicles", true},
		{"vehicles,meetings,repairs,documents,leave", "leave,documents,repairs,meetings,vehicles", true},
		{"meetings,meetings", "", false},
		{"meetings,unknown", "", false},
		{"meetings, approval", "", false},
	} {
		t.Run(tc.raw, func(t *testing.T) {
			got, ok := NormalizeNotificationServices(tc.raw)
			if got != tc.want || ok != tc.ok {
				t.Fatalf("NormalizeNotificationServices(%q) = %q, %v; want %q, %v", tc.raw, got, ok, tc.want, tc.ok)
			}
		})
	}
	if NotificationServicesInclude("", "meetings") || NotificationServicesInclude("leave,documents,repairs", "meetings") {
		t.Fatal("older installations implicitly received meeting capabilities")
	}
	if !NotificationServicesInclude("meetings,leave", "meetings") {
		t.Fatal("explicit meeting capability was ignored")
	}
}

func TestMeetingNotificationTargets(t *testing.T) {
	for _, tc := range []struct {
		target NotificationTarget
		valid  bool
	}{
		{NotificationTarget{Service: "meetings", ID: "91", Action: "approval"}, true},
		{NotificationTarget{Service: "meetings", ID: "91", Action: "detail"}, true},
		{NotificationTarget{Service: "meetings", ID: "91", Action: "approve"}, false},
		{NotificationTarget{Service: "meetings", ID: "91", Action: "reject"}, false},
		{NotificationTarget{Service: "meetings", ID: "91", Action: "cancel"}, false},
		{NotificationTarget{Service: "meetings", ID: "0", Action: "detail"}, false},
		{NotificationTarget{Service: "meetings", ID: "../91", Action: "detail"}, false},
		{NotificationTarget{Service: "repairs", ID: "91", Action: "approval"}, false},
		{NotificationTarget{Service: "documents", ID: "91", Action: "approval"}, false},
	} {
		if ValidNotificationTarget(tc.target) != tc.valid {
			t.Fatalf("unexpected target validity: %+v", tc)
		}
	}
}

func TestMeetingNotificationKindsUseScopedTargets(t *testing.T) {
	for _, tc := range []struct{ kind, action string }{
		{"meeting_requested", "approval"},
		{"meeting_approved", "detail"},
		{"meeting_rejected", "detail"},
	} {
		n := Notification{
			ID: "51", Kind: tc.kind, Title: "คำขอจองห้องประชุม", Message: "เปิดแอปเพื่อตรวจสอบ",
			CreatedAt: "2026-12-03T09:00:00+07:00",
			Target:    NotificationTarget{Service: "meetings", ID: "91", Action: tc.action},
		}
		if !ValidNotification(n) {
			t.Fatalf("valid meeting event rejected: %s", tc.kind)
		}
	}
}
