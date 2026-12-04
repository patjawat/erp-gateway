package contracts

import "testing"

func TestAttendanceNotificationServices(t *testing.T) {
	const fullScope = "leave,documents,repairs,meetings,vehicles,announcements,attendance"
	for _, tc := range []struct {
		raw, want string
		valid     bool
	}{
		{"attendance,announcements,vehicles,meetings,repairs,documents,leave", fullScope, true},
		{"attendance", "attendance", true},
		{"", LegacyNotificationServices, true},
		{"attendance,attendance", "", false},
		{"attendance,unknown", "", false},
	} {
		if got, valid := NormalizeNotificationServices(tc.raw); got != tc.want || valid != tc.valid {
			t.Errorf("NormalizeNotificationServices(%q) = %q, %v; want %q, %v", tc.raw, got, valid, tc.want, tc.valid)
		}
	}
	if !NotificationServicesInclude(fullScope, "attendance") || NotificationServicesInclude("", "attendance") || NotificationServicesInclude(fullScope, "announcements,attendance") {
		t.Fatal("attendance capability must be explicit and match exactly")
	}
}

func TestAttendanceNotificationKindAndTarget(t *testing.T) {
	for _, tc := range []struct {
		kind, id, action string
		valid            bool
	}{
		{"attendance_check_in", "71", "detail", true},
		{"attendance_check_out", "72", "detail", true},
		{"attendance_edited", "71", "detail", false},
		{"attendance_check_in", "71", "approval", false},
		{"attendance_check_in", "0", "detail", false},
		{"attendance_check_out", "../72", "detail", false},
	} {
		item := Notification{
			ID: "1", Kind: tc.kind, Title: "ลงเวลา", CreatedAt: "2026-12-04T03:00:00Z",
			Target: NotificationTarget{Service: "attendance", ID: tc.id, Action: tc.action},
		}
		if ValidNotification(item) != tc.valid {
			t.Errorf("unexpected validity for %+v", item)
		}
	}
	item := Notification{
		ID: "1", Kind: "attendance_check_in", Title: "ลงเวลา", CreatedAt: "2026-12-04T03:00:00Z",
		Target: NotificationTarget{Service: "documents", ID: "71", Action: "detail"},
	}
	if ValidNotification(item) {
		t.Error("an attendance kind must use an attendance target")
	}
}
