package gateway

import (
	"bytes"
	"compress/gzip"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestERPOnlyRejectsRetiredOrMissingBackendBeforeAuthAndBusiness(t *testing.T) {
	for _, marker := range []string{"missing", "go"} {
		for _, path := range []string{"/api/auth/backend", "/api/vehicles/destinations?page=1&per_page=50", "/api/auth/login"} {
			t.Run(marker+path, func(t *testing.T) {
				r := newDirectoryDiscoveryRig(t)
				f := r.fixtures["12448"]
				f.markerPresent, f.marker = marker != "missing", marker
				prior := r.app.client.Transport
				businessCalls := 0
				r.app.client.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
					if req.URL.Path != "/api/status" {
						businessCalls++
					}
					return prior.RoundTrip(req)
				})
				method := http.MethodGet
				if path == "/api/auth/login" {
					method = http.MethodPost
				}
				req := httptest.NewRequest(method, "https://gateway.example.invalid"+path, bytes.NewBufferString(`{"hospital_code":"12448","username":"staff","password":"secret"}`))
				req.Header.Set("Authorization", "Bearer "+r.tokens["12448"])
				req.Header.Set("Content-Type", "application/json")
				w := httptest.NewRecorder()
				r.handler.ServeHTTP(w, req)
				if w.Code != http.StatusServiceUnavailable || businessCalls != 0 {
					t.Fatalf("retired backend accepted: status=%d calls=%d body=%s", w.Code, businessCalls, w.Body.String())
				}
			})
		}
	}
}

func TestERPProfileIdentityRemainsBoundToCentralSession(t *testing.T) {
	for _, path := range []string{"/api/profile", "/api/profile/update"} {
		for _, id := range []string{"8", "null", "{}", "missing"} {
			t.Run(path+id, func(t *testing.T) {
				calls := 0
				r := relayRig(t, func(w http.ResponseWriter, req *http.Request) {
					calls++
					if req.Header.Get("Idempotency-Key") != "unchanged-attempt" {
						t.Error("mutation identity changed")
					}
					w.Header().Set("Content-Type", "application/json")
					field := `"id":` + id + `,`
					if id == "missing" {
						field = ""
					}
					_, _ = w.Write([]byte(`{"data":{` + field + `"private":"must-not-leak"}}`))
				})
				method := http.MethodGet
				if strings.HasSuffix(path, "/update") {
					method = http.MethodPost
				}
				got := relayRequest(r, method, path, `{}`, http.Header{"Idempotency-Key": {"unchanged-attempt"}})
				if got.Code != http.StatusUnauthorized || strings.Contains(got.Body.String(), "must-not-leak") || calls != 1 {
					t.Fatalf("unbound profile leaked or mutation retried: %d calls=%d %s", got.Code, calls, got.Body.String())
				}
				session, err := r.store.session(context.Background(), r.tokens["12448"])
				if err != nil || !session.revoked {
					t.Fatal("mismatched profile did not revoke central session", err)
				}
			})
		}
	}
}

func TestERPProfileIdentityValidationPreservesRawFieldsAndHeaders(t *testing.T) {
	body := " {\"data\":{\"id\":7,\"future_profile\":{\"version\":99,\"unknown\":[null,1.2300]}}} \n"
	r := relayRig(t, func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("ETag", `"raw-profile"`)
		_, _ = w.Write([]byte(body))
	})
	got := relayRequest(r, http.MethodGet, "/api/profile", "", nil)
	if got.Code != http.StatusOK || got.Body.String() != body || got.Header().Get("ETag") != `"raw-profile"` {
		t.Fatalf("profile reconstructed: %d %q", got.Code, got.Body.String())
	}
}

func TestERPProfileIdentityValidationPreservesGzipAndBoundsInput(t *testing.T) {
	var encoded bytes.Buffer
	writer := gzip.NewWriter(&encoded)
	_, _ = writer.Write([]byte(`{"data":{"id":"7","future":"opaque"}}`))
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	r := relayRig(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Encoding", "gzip")
		_, _ = w.Write(encoded.Bytes())
	})
	got := relayRequest(r, http.MethodGet, "/api/profile", "", nil)
	if got.Code != http.StatusOK || !bytes.Equal(got.Body.Bytes(), encoded.Bytes()) || got.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("profile gzip representation changed: %d", got.Code)
	}
	r = relayRig(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":{"id":7,"private":"` + strings.Repeat("x", 1024*1024) + `"}}`))
	})
	got = relayRequest(r, http.MethodGet, "/api/profile", "", nil)
	if got.Code != http.StatusServiceUnavailable || strings.Contains(got.Body.String(), "private") {
		t.Fatalf("unbounded identity response released: %d", got.Code)
	}
}

func TestRetiredHospitalAPIUpdateRoutesAreAbsent(t *testing.T) {
	r := rig(t)
	h := r.add(t, "11447")
	r.enable(t, h)
	token := r.login(t, h.Code)
	before := r.erpCalls[h.Code]
	if got := r.request(t, http.MethodGet, "/depdrop/employee-by-id?q=staff", nil, token, false); got.Code != http.StatusNotFound || r.erpCalls[h.Code] != before {
		t.Fatalf("retired Go personnel alias remains reachable: %d", got.Code)
	}
	for _, path := range []string{"/admin/api/updates/status", "/admin/api/updates/releases", "/admin/api/updates/jobs", "/admin/api/hospitals/" + h.ID + "/updater-token", "/agent/v1/poll", "/agent/v1/report"} {
		got := r.request(t, http.MethodPost, path, map[string]any{}, "", true)
		if got.Code != http.StatusNotFound {
			t.Fatalf("retired update route %s still available: %d", path, got.Code)
		}
	}
	var tables int
	if err := r.app.config.Store.db.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('update_agents','update_jobs','update_releases','update_rollouts')").Scan(&tables); err != nil || tables != 0 {
		t.Fatalf("new ERP-only database creates retired update tables: %d %v", tables, err)
	}
}
