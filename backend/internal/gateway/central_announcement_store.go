package gateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"erp-platform/gateway/internal/contracts"
)

const centralAnnouncementJobPrefix = "central-announcement:"

var (
	errCentralReplayConflict  = errors.New("central announcement request changed")
	errCentralNoRecipients    = errors.New("no eligible central announcement recipients")
	errCentralPushUnavailable = errors.New("central announcement sender unavailable")
	errCentralDeliveryExpired = errors.New("central announcement session expired before provider send")
)

const centralAnnouncementColumns = `CAST(id AS TEXT),title,message,audience,hospital_id,user_id,created_at,recipient_count,device_count`

const centralEligibleDevices = ` FROM notify_devices d
	JOIN sessions s ON s.token_hash=d.session_hash AND s.hospital_id=d.hospital_id
	JOIN hospitals h ON h.id=d.hospital_id
	WHERE h.enabled=1 AND h.approval_status='approved' AND d.enabled=1
	AND s.revoked=0 AND s.expires_at>? AND d.updated_at>?
	AND instr(','||d.services||',',','||?||',')>0`

func centralEligibleArgs(now int64) []any {
	return []any{now, now - 90*86400, contracts.CentralAnnouncementService}
}

func migrateCentralAnnouncements(tx *sql.Tx) error {
	_, err := tx.Exec(`CREATE TABLE IF NOT EXISTS central_announcements(
		id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE,
		title TEXT NOT NULL, message TEXT NOT NULL, audience TEXT NOT NULL,
		hospital_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL,
		recipient_count INTEGER NOT NULL DEFAULT 0, device_count INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE IF NOT EXISTS central_announcement_recipients(
		announcement_id INTEGER NOT NULL REFERENCES central_announcements(id),
		hospital_id TEXT NOT NULL, user_id TEXT NOT NULL, session_hash TEXT NOT NULL,
		PRIMARY KEY(announcement_id,hospital_id,user_id,session_hash)
	);`)
	return err
}

func scanCentralAnnouncement(row scanner, includeDelivery bool) (centralAnnouncement, error) {
	var item centralAnnouncement
	var createdAt int64
	var delivery string
	fields := []any{&item.ID, &item.Title, &item.Message, &item.Audience, &item.HospitalID, &item.UserID, &createdAt, &item.RecipientCount, &item.DeviceCount}
	if includeDelivery {
		fields = append(fields, &delivery)
	}
	if err := row.Scan(fields...); err != nil {
		return item, err
	}
	item.CreatedAt = time.Unix(createdAt, 0).UTC().Format(time.RFC3339)
	if includeDelivery {
		if err := json.Unmarshal([]byte(delivery), &item.Delivery); err != nil {
			return item, err
		}
	}
	return item, nil
}

func (s *Store) publishCentralAnnouncement(ctx context.Context, in centralAnnouncementInput, pushAvailable bool) (centralAnnouncement, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return centralAnnouncement{}, err
	}
	defer tx.Rollback()
	prev, err := scanCentralAnnouncement(tx.QueryRowContext(ctx, "SELECT "+centralAnnouncementColumns+" FROM central_announcements WHERE request_id=?", in.RequestID), false)
	if err == nil {
		if prev.Title != in.Title || prev.Message != in.Message || prev.Audience != in.Audience || prev.HospitalID != in.HospitalID || prev.UserID != in.UserID {
			return centralAnnouncement{}, errCentralReplayConflict
		}
		return prev, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return centralAnnouncement{}, err
	}
	if !pushAvailable {
		return centralAnnouncement{}, errCentralPushUnavailable
	}
	now := time.Now().Unix()
	createdAt := time.Unix(now, 0).UTC().Format(time.RFC3339)
	insert, err := tx.ExecContext(ctx, `INSERT INTO central_announcements(request_id,title,message,audience,hospital_id,user_id,created_at) VALUES(?,?,?,?,?,?,?)`,
		in.RequestID, in.Title, in.Message, in.Audience, in.HospitalID, in.UserID, now)
	if err != nil {
		return centralAnnouncement{}, err
	}
	id, err := insert.LastInsertId()
	if err != nil {
		return centralAnnouncement{}, err
	}
	eligibility := centralEligibleDevices
	args := append([]any{id}, centralEligibleArgs(now)...)
	if in.Audience == "user" {
		eligibility += " AND h.id=? AND d.user_id=?"
		args = append(args, in.HospitalID, in.UserID)
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO central_announcement_recipients(announcement_id,hospital_id,user_id,session_hash)
		SELECT DISTINCT ?,h.id,d.user_id,s.token_hash`+eligibility, args...); err != nil {
		return centralAnnouncement{}, err
	}
	var recipientCount int64
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM (SELECT DISTINCT hospital_id,user_id FROM central_announcement_recipients WHERE announcement_id=?)`, id).Scan(&recipientCount); err != nil {
		return centralAnnouncement{}, err
	}
	if recipientCount == 0 {
		return centralAnnouncement{}, errCentralNoRecipients
	}
	idText := strconv.FormatInt(id, 10)
	pushTitle := in.Title
	if in.Audience == "user" {
		pushTitle = "มีประกาศใหม่จากส่วนกลาง"
	}
	// The full message is only available through the addressed account's detail endpoint.
	payload, err := json.Marshal(contracts.NotificationPushItem{ID: idText, Notification: contracts.Notification{
		ID: idText, Kind: "central_announcement", Title: pushTitle, Message: "เปิดแอปเพื่ออ่านประกาศ", CreatedAt: createdAt,
		Target: contracts.NotificationTarget{Service: contracts.CentralAnnouncementService, ID: idText, Action: "detail"},
	}})
	if err != nil {
		return centralAnnouncement{}, err
	}
	args = append([]any{centralAnnouncementJobPrefix + idText, string(payload), now, now}, centralEligibleArgs(now)...)
	args = append(args, id)
	result, err := tx.ExecContext(ctx, `INSERT INTO notify_jobs(hospital_id,event_id,installation,token_hash,payload,available_at,created_at)
		SELECT h.id,?,d.installation,d.token_hash,json_set(?,'$.user_id',d.user_id,'$.original_session_hash',s.token_hash),?,?`+centralEligibleDevices+`
		AND EXISTS(SELECT 1 FROM central_announcement_recipients r WHERE r.announcement_id=?
		AND r.hospital_id=h.id AND r.user_id=d.user_id AND r.session_hash=s.token_hash)`, args...)
	if err != nil {
		return centralAnnouncement{}, err
	}
	deviceCount, err := result.RowsAffected()
	if err != nil {
		return centralAnnouncement{}, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE central_announcements SET recipient_count=?,device_count=? WHERE id=?`, recipientCount, deviceCount, id); err != nil {
		return centralAnnouncement{}, err
	}
	if err = tx.Commit(); err != nil {
		return centralAnnouncement{}, err
	}
	return centralAnnouncement{ID: idText, Title: in.Title, Message: in.Message, Audience: in.Audience,
		HospitalID: in.HospitalID, UserID: in.UserID, CreatedAt: createdAt, RecipientCount: recipientCount, DeviceCount: deviceCount}, nil
}

func (s *Store) centralAnnouncements(ctx context.Context, before string, limit int) ([]centralAnnouncement, error) {
	where, args := "", []any{}
	if before != "" {
		where = " WHERE id<CAST(? AS INTEGER)"
		args = append(args, before)
	}
	args = append(args, limit, centralAnnouncementJobPrefix)
	rows, err := s.db.QueryContext(ctx, `WITH page AS (SELECT * FROM central_announcements`+where+` ORDER BY id DESC LIMIT ?)
		SELECT `+centralAnnouncementColumns+`, (SELECT json_group_object(status,total) FROM (
		SELECT status,COUNT(*) total FROM notify_jobs WHERE event_id=?||page.id GROUP BY status))
		FROM page ORDER BY page.id DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]centralAnnouncement, 0, limit)
	for rows.Next() {
		item, err := scanCentralAnnouncement(rows, true)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) centralAnnouncementRecipients(ctx context.Context, q string, cursor adminPageCursor, limit int) ([]centralRecipient, error) {
	query := `WITH recipients AS (
		SELECT h.id hospital_id,h.code hospital_code,h.name hospital_name,d.user_id,MAX(d.display_name) display_name,COUNT(*) device_count` + centralEligibleDevices + `
		GROUP BY h.id,d.user_id)
		SELECT hospital_id,hospital_code,hospital_name,user_id,display_name,device_count FROM recipients WHERE 1=1`
	args := centralEligibleArgs(time.Now().Unix())
	if q != "" {
		query += ` AND (display_name LIKE ? ESCAPE '\' OR hospital_name LIKE ? ESCAPE '\' OR hospital_code LIKE ? ESCAPE '\' OR user_id LIKE ? ESCAPE '\')`
		pattern := likeText(q)
		args = append(args, pattern, pattern, pattern, pattern)
	}
	if cursor.Key != "" {
		query += ` AND (hospital_code,user_id) > (?,?)`
		args = append(args, cursor.Key, cursor.ID)
	}
	args = append(args, limit)
	rows, err := s.db.QueryContext(ctx, query+` ORDER BY hospital_code,user_id LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]centralRecipient, 0, limit)
	for rows.Next() {
		var item centralRecipient
		if err = rows.Scan(&item.HospitalID, &item.HospitalCode, &item.HospitalName, &item.UserID, &item.DisplayName, &item.DeviceCount); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) centralAnnouncementDetail(ctx context.Context, id, hospitalID, sessionHash string) (title, body, publishedAt string, err error) {
	var createdAt int64
	args := append([]any{id}, centralEligibleArgs(time.Now().Unix())...)
	args = append(args, hospitalID, sessionHash)
	err = s.db.QueryRowContext(ctx, `SELECT a.title,a.message,a.created_at FROM central_announcements a WHERE a.id=CAST(? AS INTEGER)
		AND EXISTS(SELECT 1`+centralEligibleDevices+` AND h.id=? AND s.token_hash=?
		AND EXISTS(SELECT 1 FROM central_announcement_recipients r WHERE r.announcement_id=a.id AND r.hospital_id=h.id AND r.user_id=d.user_id))`, args...).Scan(&title, &body, &createdAt)
	if err == nil {
		publishedAt = time.Unix(createdAt, 0).UTC().Format(time.RFC3339)
	}
	return title, body, publishedAt, err
}

func (s *Store) centralAnnouncementDeliveryExpiry(ctx context.Context, j notificationJob) (int64, error) {
	n := j.payload.Notification
	if j.originalSessionHash == "" || j.sessionHash != j.originalSessionHash ||
		j.event != centralAnnouncementJobPrefix+j.payload.ID || j.payload.ID != n.ID || n.ID != n.Target.ID ||
		n.Target.Service != contracts.CentralAnnouncementService || !contracts.ValidNotification(n) {
		return 0, sql.ErrNoRows
	}
	args := append(centralEligibleArgs(time.Now().Unix()), j.installation, j.tokenHash, j.sessionHash, j.hospital, j.payload.UserID, j.payload.ID)
	var expires int64
	err := s.db.QueryRowContext(ctx, `SELECT s.expires_at`+centralEligibleDevices+`
		AND d.installation=? AND d.token_hash=? AND s.token_hash=? AND h.id=? AND d.user_id=?
		AND EXISTS(SELECT 1 FROM central_announcement_recipients r WHERE r.announcement_id=CAST(? AS INTEGER)
		AND r.hospital_id=h.id AND r.user_id=d.user_id AND r.session_hash=s.token_hash)`, args...).Scan(&expires)
	return expires, err
}
