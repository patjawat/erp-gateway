package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func approveHospitalFixture(t *testing.T, store *Store, h Hospital) Hospital {
	t.Helper()
	if err := store.connection(context.Background(), h, true); err != nil {
		t.Fatal(err)
	}
	if err := store.change(context.Background(), h.ID, "approve", ""); err != nil {
		t.Fatal(err)
	}
	current, err := store.hospital(context.Background(), "id", h.ID)
	if err != nil {
		t.Fatal(err)
	}
	return current
}

// A configuration change in a fixture must use the same authenticated mutation
// and proof lifecycle as production; direct SQL is reserved for tamper tests.
func editDirectoryHospitalFixture(t *testing.T, r *directoryDiscoveryRig, code, target, key string) {
	t.Helper()
	h := r.sites[code]
	const adminToken, csrf = "fixture-admin-token", "fixture-csrf"
	r.app.mu.Lock()
	r.app.admins[tokenHash(adminToken)] = adminSession{csrf: csrf, expires: time.Now().Add(time.Hour)}
	r.app.mu.Unlock()
	body, _ := json.Marshal(map[string]string{"code": code, "name": h.Name, "province": h.Province, "api_url": target, "gateway_key": key})
	for i, suffix := range []string{"", "/test", "/approve"} {
		method := http.MethodPost
		var data []byte
		if i == 0 {
			method, data = http.MethodPut, body
		}
		req := httptest.NewRequest(method, "https://gateway.example.invalid/admin/api/hospitals/"+h.ID+suffix, bytes.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-CSRF-Token", csrf)
		req.AddCookie(&http.Cookie{Name: adminCookie, Value: adminToken})
		w := httptest.NewRecorder()
		r.handler.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatal("fixture edit/test/approve", suffix, w.Code, w.Body.String())
		}
	}
	r.renewSession(t, code)
}

func TestRegistryDestinationWithoutGlobalAllowlist(t *testing.T) {
	r := rig(t)
	cfg := r.app.config
	cfg.ApprovedUpstreams = nil
	next, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	loginNextManagementServer(t, r, next)
	h := r.add(t, "11447")
	if w := r.request(t, "POST", "/api/auth/login", map[string]string{"hospital_code": h.Code, "username": "staff", "password": "secret"}, "", false); w.Code != http.StatusForbidden || r.erpCalls[h.Code] != 0 {
		t.Fatal("pending registration admitted login", w.Code, r.erpCalls)
	}
	r.enable(t, h)
	token := r.login(t, h.Code)
	if w := r.request(t, "GET", "/api/profile", nil, token, false); w.Code != http.StatusOK {
		t.Fatal("approved registry cannot route without global list", w.Code, w.Body.String())
	}
}

func TestRegistryDestinationPendingOnlyAllowsExplicitAdminProbe(t *testing.T) {
	r := rig(t)
	added := r.add(t, "11447")
	h, err := r.app.config.Store.hospital(context.Background(), "id", added.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/status", "/api/auth/login", "/api/profile"} {
		resp, err := r.app.upstream(context.Background(), h, http.MethodGet, path, "mobile-bearer-must-not-escape", nil)
		if resp != nil {
			resp.Body.Close()
		}
		if err == nil || r.erpCalls[h.Code] != 0 {
			t.Fatal("ordinary upstream admitted pending site", path, err, r.erpCalls)
		}
	}
	if w := r.request(t, "POST", "/admin/api/hospitals/"+h.ID+"/test", nil, "", true); w.Code != http.StatusOK || r.erpCalls[h.Code] != 1 {
		t.Fatal("explicit authenticated probe failed", w.Code, w.Body.String())
	}
}

func TestRegistryDestinationTamperBlockedAcrossEveryTransport(t *testing.T) {
	r := rig(t)
	added := r.add(t, "11447")
	r.enable(t, added)
	if _, err := r.app.config.Store.db.Exec("UPDATE hospitals SET api_url=? WHERE id=?", "https://12448.example.invalid", added.ID); err != nil {
		t.Fatal(err)
	}
	h, err := r.app.config.Store.hospital(context.Background(), "id", added.ID)
	if err != nil {
		t.Fatal(err)
	}
	calls := r.erpCalls["11447"] + r.erpCalls["12448"]
	if resp, err := r.app.upstream(context.Background(), h, "POST", "/api/auth/login", "must-not-escape", []byte(`{"password":"must-not-escape"}`)); err == nil {
		resp.Body.Close()
		t.Fatal("ordinary upstream accepted altered registry")
	}
	req := httptest.NewRequest("POST", "https://gateway.example.invalid/api/attendance/photos", strings.NewReader("opaque"))
	if resp, err := r.app.attendanceUploadUpstream(req, h, "must-not-escape", []byte("opaque"), "application/octet-stream"); err == nil {
		resp.Body.Close()
		t.Fatal("multipart path accepted altered registry")
	}
	w := httptest.NewRecorder()
	r.app.serveBusinessRelay(w, req, h, "must-not-escape", "/api/attendance/photos")
	if w.Code != http.StatusServiceUnavailable {
		t.Fatal("opaque relay accepted altered registry", w.Code)
	}
	if _, err := r.app.directoryUpstreamPath(context.Background(), h); err == nil {
		t.Fatal("discovery accepted altered registry")
	}
	if got := r.erpCalls["11447"] + r.erpCalls["12448"]; got != calls {
		t.Fatal("rejected destination received network traffic", calls, got)
	}
}

func TestRegistryDestinationOldSnapshotNeverFollowsReapprovedURL(t *testing.T) {
	r := rig(t)
	added := r.add(t, "11447")
	r.enable(t, added)
	old, err := r.app.config.Store.hospital(context.Background(), "id", added.ID)
	if err != nil {
		t.Fatal(err)
	}
	// Both installations report this tenant; an old request must still stay
	// bound to its original URL rather than follow a newer approved one.
	r.app.client.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		fixtureHospital(t, old.Code, func() { r.erpCalls[old.Code]++ }).ServeHTTP(w, req)
		return w.Result(), nil
	})
	w := r.request(t, "PUT", "/admin/api/hospitals/"+old.ID, map[string]string{"code": old.Code, "name": old.Name, "province": old.Province, "api_url": "https://replacement.example.invalid"}, "", true)
	if w.Code != http.StatusOK {
		t.Fatal(w.Code, w.Body.String())
	}
	r.enable(t, added)
	calls := r.erpCalls[old.Code]
	if resp, err := r.app.upstream(context.Background(), old, "GET", "/api/profile", "old-erp-token", nil); err == nil {
		resp.Body.Close()
		t.Fatal("in-flight old snapshot followed reapproved destination")
	}
	if r.erpCalls[old.Code] != calls {
		t.Fatal("old token escaped to replacement installation")
	}
}
