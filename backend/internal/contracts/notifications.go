package contracts

import (
	"regexp"
	"strconv"
)

const NotificationBatchSize = 50

var notificationID = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
var installationID = regexp.MustCompile(`^[A-Za-z0-9_-]{16,100}$`)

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
	return ValidNotificationID(v.ID) && v.Title != "" && len(v.Title) < 300 && len(v.Message) < 1000 && v.CreatedAt != "" && ValidNotificationTarget(v.Target)
}
func ValidNotificationTarget(t NotificationTarget) bool {
	return ValidNotificationID(t.ID) && ((t.Service == "leave" && (t.Action == "detail" || t.Action == "approval")) || (t.Service == "documents" && t.Action == "detail"))
}

type NotificationPushItem struct {
	ID           string       `json:"id"`
	UserID       string       `json:"user_id"`
	UnreadCount  int          `json:"unread_count"`
	Notification Notification `json:"notification"`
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
}
