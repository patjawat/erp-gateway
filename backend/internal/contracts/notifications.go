package contracts

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const NotificationBatchSize = 50
const LegacyNotificationServices = "leave,documents"
const AttendanceNotificationService = "attendance"
const CentralAnnouncementService = "central_announcements"
const allNotificationServices = "leave,documents,repairs,meetings,vehicles,announcements," + AttendanceNotificationService + "," + CentralAnnouncementService

var notificationID = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
var installationID = regexp.MustCompile(`^[A-Za-z0-9_-]{16,100}$`)
var notificationServiceOrder = strings.Split(allNotificationServices, ",")

type Notification struct {
	ID        string             `json:"id"`
	Kind      string             `json:"kind"`
	Title     string             `json:"title"`
	Message   string             `json:"message"`
	CreatedAt string             `json:"created_at"`
	IsRead    bool               `json:"is_read"`
	Target    NotificationTarget `json:"target"`
}
type NotificationTarget struct {
	Service string `json:"service"`
	ID      string `json:"id"`
	Action  string `json:"action"`
}

func ValidNotificationID(s string) bool {
	_, e := strconv.ParseInt(s, 10, 64)
	return notificationID.MatchString(s) && e == nil
}
func ValidInstallationID(s string) bool { return installationID.MatchString(s) }
func ValidNotification(v Notification) bool {
	if v.Target.Service == "announcements" && v.Kind != "announcement_published" {
		return false
	}
	isAttendanceKind := v.Kind == "attendance_check_in" || v.Kind == "attendance_check_out"
	if isAttendanceKind != (v.Target.Service == AttendanceNotificationService) {
		return false
	}
	if v.Target.Service == CentralAnnouncementService && v.Kind != "central_announcement" {
		return false
	}
	return ValidNotificationID(v.ID) && v.Title != "" && len(v.Title) < 300 && len(v.Message) < 1000 && v.CreatedAt != "" && ValidNotificationTarget(v.Target)
}
func ValidNotificationTarget(t NotificationTarget) bool {
	if !ValidNotificationID(t.ID) {
		return false
	}
	switch t.Service {
	case "leave", "meetings":
		return t.Action == "detail" || t.Action == "approval"
	case "documents", "repairs", "announcements", AttendanceNotificationService, CentralAnnouncementService:
		return t.Action == "detail"
	case "vehicles":
		return t.Action == "driver" || t.Action == "rating"
	default:
		return false
	}
}

// Missing capabilities belong to older clients. The same canonical CSV is
// used by the installation registration and the scoped ERP delivery lookup.
func NormalizeNotificationServices(raw string) (string, bool) {
	if raw == "" {
		return LegacyNotificationServices, true
	}
	if len(raw) > len(allNotificationServices) {
		return "", false
	}
	selected := make(map[string]bool)
	for _, service := range strings.Split(raw, ",") {
		if selected[service] || !slices.Contains(notificationServiceOrder, service) {
			return "", false
		}
		selected[service] = true
	}
	ordered := make([]string, 0, len(selected))
	for _, service := range notificationServiceOrder {
		if selected[service] {
			ordered = append(ordered, service)
		}
	}
	return strings.Join(ordered, ","), true
}

func NotificationServicesInclude(services, service string) bool {
	canonical, ok := NormalizeNotificationServices(services)
	return ok && slices.Contains(notificationServiceOrder, service) && strings.Contains(","+canonical+",", ","+service+",")
}

type NotificationPushItem struct {
	ID           string       `json:"id"`
	UserID       string       `json:"user_id"`
	UnreadCount  int          `json:"unread_count"`
	Notification Notification `json:"notification"`
	ExpiresAt    int64        `json:"-"`
}
type NotificationPushBatch struct {
	Items []NotificationPushItem `json:"items"`
}
type NotificationAck struct {
	IDs []string `json:"ids"`
}
type NotificationDeviceInput struct {
	InstallationID string `json:"installation_id"`
	FID            string `json:"fid"`
	Platform       string `json:"platform"`
	Services       string `json:"services,omitempty"`
	ProfileName    string `json:"-"`
}
