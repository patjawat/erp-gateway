package contracts

import "testing"

const announcementServices = "leave,documents,repairs,meetings,vehicles,announcements"

func TestAnnouncementServicesAreExplicitAndCanonical(t *testing.T) {
	for _, tc := range []struct {
		raw, want string
		valid     bool
	}{
		{"", LegacyNotificationServices, true},
		{"announcements", "announcements", true},
		{"announcements,vehicles,meetings,repairs,documents,leave", announcementServices, true},
		{"leave,documents,repairs,meetings,vehicles", "leave,documents,repairs,meetings,vehicles", true},
		{"announcements,announcements", "", false},
		{"announcements,unknown", "", false},
		{"announcements, leave", "", false},
		{"announcement", "", false},
	} {
		t.Run(tc.raw, func(t *testing.T) {
			got, valid := NormalizeNotificationServices(tc.raw)
			if valid != tc.valid || got != tc.want {
				t.Fatalf("NormalizeNotificationServices(%q) = %q, %v; want %q, %v", tc.raw, got, valid, tc.want, tc.valid)
			}
		})
	}
	if NotificationServicesInclude("", "announcements") || NotificationServicesInclude("leave,documents,repairs,meetings,vehicles", "announcements") {
		t.Fatal("an older client implicitly acquired announcement capability")
	}
	if !NotificationServicesInclude(announcementServices, "announcements") || NotificationServicesInclude(announcementServices, "announcement") {
		t.Fatal("announcement membership is not an exact canonical service match")
	}
}

func TestAnnouncementTargetRequiresDecimalIDAndDetail(t *testing.T) {
	for _, tc := range []struct {
		id, action string
		valid      bool
	}{
		{"71", "detail", true},
		{"9223372036854775807", "detail", true},
		{"0", "detail", false},
		{"071", "detail", false},
		{"../71", "detail", false},
		{"9223372036854775808", "detail", false},
		{"71", "approval", false},
		{"71", "publish", false},
		{"71", "", false},
	} {
		target := NotificationTarget{Service: "announcements", ID: tc.id, Action: tc.action}
		if ValidNotificationTarget(target) != tc.valid {
			t.Errorf("unexpected target validation for %+v", target)
		}
	}
}

func TestAnnouncementNotificationRequiresPublicationKind(t *testing.T) {
	n := Notification{ID: "8", Kind: "announcement_published", Title: "ข่าวประชาสัมพันธ์ใหม่", Message: "หัวข้อข่าว", CreatedAt: "2026-12-03T09:00:00+07:00", Target: NotificationTarget{Service: "announcements", ID: "71", Action: "detail"}}
	if !ValidNotification(n) {
		t.Fatal("published announcement notification rejected")
	}
	for _, kind := range []string{"", "announcement_created", "announcement_updated", "repair_created"} {
		n.Kind = kind
		if ValidNotification(n) {
			t.Errorf("announcement accepted non-publication kind %q", kind)
		}
	}
	// This addition must not narrow the established kinds of another service.
	n.Kind = "document_comment"
	n.Target = NotificationTarget{Service: "documents", ID: "71", Action: "detail"}
	if !ValidNotification(n) {
		t.Fatal("announcement validation changed an existing notification service")
	}
}
