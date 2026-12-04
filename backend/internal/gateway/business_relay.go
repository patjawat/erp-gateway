package gateway

import (
	"bytes"
	"compress/gzip"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
)

// This is a transport ceiling, independent of each ERP service's file/field
// policies. Responses are streamed with a fixed-size buffer, not accumulated.
const businessRequestLimit int64 = 32 * 1024 * 1024

// relayBusiness forwards only authenticated ERP-module business traffic.
// No Hospital Go implementation or business DTO fallback remains.
func (s *Server) relayBusiness(w http.ResponseWriter, r *http.Request) bool {
	if r.Method == http.MethodConnect || r.Method == http.MethodTrace {
		fail(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "ไม่รองรับ method ที่ร้องขอ")
		return true
	}
	if !strings.HasPrefix(r.URL.Path, "/api/") {
		return false
	}
	if !safeBusinessPath(r) {
		fail(w, 400, "INVALID_REQUEST", "เส้นทางคำขอไม่ถูกต้อง")
		return true
	}
	{
		first := strings.ToLower(strings.SplitN(strings.TrimPrefix(r.URL.Path, "/api/"), "/", 2)[0])
		switch first {
		case "auth", "hospitals", "notification-devices", "central-announcements":
			// These namespaces terminate at Gateway, including unknown operations.
			return false
		case "status", "version", "management", "notification-outbox", "internal", "admin", "gateway", "updater", "healthz":
			fail(w, 404, "NOT_FOUND", "ไม่พบรายการที่ร้องขอ")
			return true
		}
	}
	// Business calls always require an authenticated Gateway session.
	match := bearerPattern.FindStringSubmatch(r.Header.Get("Authorization"))
	if match == nil {
		return false
	}
	session, err := s.config.Store.session(r.Context(), match[1])
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			expired(w)
		} else {
			unavailable(w)
		}
		return true
	}
	h, err := s.config.Store.hospital(r.Context(), "id", session.hospitalID)
	if err != nil {
		unavailable(w)
		return true
	}
	if !active(h) {
		disabled(w)
		return true
	}
	if session.revoked || session.expires <= time.Now().Unix() {
		expired(w)
		return true
	}
	discoveredConfig := directoryBackendFingerprint(h, s.managementRevision)
	backend, err := s.directoryUpstreamPath(r.Context(), h)
	if err != nil {
		upstreamUnavailable(w)
		return true
	}
	if backend != erpDirectoryPath {
		upstreamUnavailable(w)
		return true
	}
	h, token, ok := s.authorize(w, r)
	if !ok {
		return true
	}
	if directoryBackendFingerprint(h, s.managementRevision) != discoveredConfig {
		upstreamUnavailable(w)
		return true
	}
	if !s.businessRateLimit(w, r, h, token) {
		return true
	}
	upstreamPath := r.URL.Path
	s.serveBusinessRelay(w, r, h, token, upstreamPath)
	return true
}

func safeBusinessPath(r *http.Request) bool {
	p := r.URL.Path
	if strings.ContainsAny(p, "\\%\x00\r\n") || path.Clean(p) != strings.TrimSuffix(p, "/") {
		return false
	}
	encoded := strings.ToLower(r.URL.RawPath)
	return !strings.Contains(encoded, "%2f") && !strings.Contains(encoded, "%5c")
}

func (s *Server) businessRateLimit(w http.ResponseWriter, r *http.Request, h Hospital, token string) bool {
	if !s.limit(w, r, "business:"+h.ID+":"+tokenHash(token), 600, time.Minute) {
		return false
	}
	// Retain the existing connection-abuse budgets without parsing domain data.
	p := r.URL.Path
	switch {
	case p == "/api/usage/activity":
		return s.limit(w, r, "usage:"+h.ID+":"+tokenHash(token), 30, time.Hour)
	case p == "/api/attendance/approvals" || strings.HasPrefix(p, "/api/attendance/approvals/"):
		return s.limit(w, r, "attendance-review:"+h.ID+":"+token, 60, time.Minute)
	case strings.HasPrefix(p, "/api/attendance/") && !strings.HasPrefix(p, "/api/attendance/team"):
		return s.limit(w, r, "attendance:"+h.ID+":"+token, 60, time.Minute)
	case p == "/api/leaves/approvals" || strings.HasPrefix(p, "/api/leaves/approvals/"):
		return s.limit(w, r, "leave-review:"+h.ID+":"+tokenHash(token), 90, time.Minute)
	default:
		return true
	}
}

func (s *Server) serveBusinessRelay(w http.ResponseWriter, r *http.Request, h Hospital, token, upstreamPath string) {
	h, base, err := s.destinationFor(r.Context(), h, false)
	if err != nil {
		upstreamUnavailable(w)
		return
	}
	key, err := s.config.Store.decrypt("hospital:"+h.ID, h.key)
	if err != nil {
		unavailable(w)
		return
	}
	if r.ContentLength > businessRequestLimit {
		fail(w, http.StatusRequestEntityTooLarge, "REQUEST_TOO_LARGE", "คำขอมีขนาดใหญ่เกินกำหนด")
		return
	}
	prefix, escapedPrefix := strings.TrimRight(base.Path, "/"), strings.TrimRight(base.EscapedPath(), "/")
	base.Path = prefix + upstreamPath
	if r.URL.RawPath != "" && upstreamPath == r.URL.Path {
		base.RawPath = escapedPrefix + r.URL.RawPath
	}
	base.RawQuery, base.ForceQuery = r.URL.RawQuery, r.URL.ForceQuery
	body := r.Body
	if body != nil {
		body = http.MaxBytesReader(w, body, businessRequestLimit)
	}
	req, err := http.NewRequestWithContext(r.Context(), r.Method, base.String(), body)
	if err != nil {
		fail(w, 400, "INVALID_REQUEST", "คำขอไม่ถูกต้อง")
		return
	}
	req.ContentLength = r.ContentLength
	req.Header = relayHeaders(r.Header)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Gateway-Key", key)
	// Prevent Go's transport from transparently decompressing a response; byte
	// representation and Content-Encoding belong to the ERP response.
	if req.Header.Get("Accept-Encoding") == "" {
		req.Header.Set("Accept-Encoding", "identity")
	}
	resp, err := s.client.Do(req)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			fail(w, http.StatusRequestEntityTooLarge, "REQUEST_TOO_LARGE", "คำขอมีขนาดใหญ่เกินกำหนด")
		} else {
			upstreamUnavailable(w)
		}
		return
	}
	defer resp.Body.Close()
	responseBody := io.Reader(resp.Body)
	var profileID json.RawMessage
	profileResponse := resp.StatusCode >= 200 && resp.StatusCode < 300 && ((r.Method == http.MethodGet && upstreamPath == "/api/profile") || (r.Method == http.MethodPost && upstreamPath == "/api/profile/update"))
	if profileResponse {
		// Identity is a Gateway session boundary, not a business profile schema.
		// Validate only that envelope field and retain the exact raw bytes/headers.
		raw, id, err := profileResponseIdentity(resp)
		if err != nil {
			upstreamUnavailable(w)
			return
		}
		profileID = id
		responseBody = bytes.NewReader(raw)
	}
	// Check revocation/configuration changes before releasing the first byte.
	current, currentToken, ok := s.authorize(w, r)
	if !ok {
		return
	}
	if current.ID != h.ID || current.APIURL != h.APIURL || !bytes.Equal(current.key, h.key) || currentToken != token {
		expired(w)
		return
	}
	if profileResponse {
		centralToken := bearerPattern.FindStringSubmatch(r.Header.Get("Authorization"))[1]
		session, err := s.config.Store.session(r.Context(), centralToken)
		if err != nil {
			unavailable(w)
			return
		}
		if identity(profileID) == "" || identity(profileID) != identity(json.RawMessage(session.userID)) {
			// A profile mutation may already have committed. Never retry it here;
			// the caller retains its unchanged request ID for explicit recovery.
			_ = s.config.Store.revoke(r.Context(), centralToken)
			expired(w)
			return
		}
	}
	if !s.stillActive(w, r, h) {
		return
	}
	for name, values := range relayHeaders(resp.Header) {
		w.Header()[name] = values
	}
	w.WriteHeader(resp.StatusCode)
	if r.Method == http.MethodHead || resp.StatusCode == http.StatusNoContent || resp.StatusCode == http.StatusNotModified {
		return
	}
	if _, err := io.CopyBuffer(w, responseBody, make([]byte, 32*1024)); err != nil {
		// Headers may already be sent. Abort the stream instead of turning an
		// incomplete success into valid-looking JSON or appending an error body.
		panic(http.ErrAbortHandler)
	}
}

func profileResponseIdentity(resp *http.Response) ([]byte, json.RawMessage, error) {
	const limit = 1024 * 1024
	media, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if err != nil || (media != "application/json" && !strings.HasSuffix(media, "+json")) {
		return nil, nil, errors.New("invalid profile identity response")
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(raw) > limit {
		return nil, nil, errors.New("profile identity response unavailable")
	}
	decoded := raw
	switch strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Encoding"))) {
	case "", "identity":
	case "gzip":
		reader, err := gzip.NewReader(bytes.NewReader(raw))
		if err != nil {
			return nil, nil, err
		}
		defer reader.Close()
		decoded, err = io.ReadAll(io.LimitReader(reader, limit+1))
		if err != nil || len(decoded) > limit {
			return nil, nil, errors.New("profile identity response unavailable")
		}
	default:
		return nil, nil, errors.New("unsupported profile identity encoding")
	}
	var envelope struct {
		Data struct {
			ID json.RawMessage `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(decoded, &envelope); err != nil {
		return nil, nil, err
	}
	return raw, envelope.Data.ID, nil
}

func relayHeaders(source http.Header) http.Header {
	result := source.Clone()
	for _, line := range source.Values("Connection") {
		for _, value := range strings.Split(line, ",") {
			result.Del(strings.TrimSpace(value))
		}
	}
	for name := range result {
		lower := strings.ToLower(name)
		switch lower {
		case "connection", "proxy-connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "authorization", "cookie", "set-cookie", "forwarded", "host", "x-http-method-override", "x-method-override", "x-original-url", "x-original-uri", "x-rewrite-url":
			result.Del(name)
		default:
			if strings.HasPrefix(lower, "x-forwarded-") || strings.HasPrefix(lower, "x-gateway-") || strings.HasPrefix(lower, "x-erp-") || strings.HasPrefix(lower, "x-ssl-") || strings.HasPrefix(lower, "x-client-cert") || strings.HasPrefix(lower, "x-accel-") {
				result.Del(name)
			}
		}
	}
	return result
}
