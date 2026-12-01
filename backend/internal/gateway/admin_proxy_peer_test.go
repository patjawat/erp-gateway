package gateway

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

type proxyPeerFixture struct {
	rig    *testRig
	site   Hospital
	calls  int
	nonces []string
}

func fixtureProxyPeerProof(value proxyPeerEnvelope, key string) string {
	mac := hmac.New(sha256.New, []byte(key))
	_, _ = mac.Write([]byte("erp-api-proxy-peer-v1\n" + value.Nonce + "\n" + value.HospitalCode + "\n" + value.PeerIP + "\n" + value.PeerCIDR))
	return hex.EncodeToString(mac.Sum(nil))
}

func signedProxyPeerFixture(nonce, peerIP string) proxyPeerEnvelope {
	peer := netip.MustParseAddr(peerIP)
	value := proxyPeerEnvelope{
		Backend: "erp_api_module", APIVersion: "1", HospitalCode: "11447", Nonce: nonce,
		PeerIP: peer.String(), PeerCIDR: peer.String() + "/" + strconv.Itoa(peer.BitLen()),
	}
	value.Proof = fixtureProxyPeerProof(value, strings.Repeat("11447", 8))
	return value
}

func newProxyPeerFixture(t *testing.T, response func(string) proxyPeerEnvelope) *proxyPeerFixture {
	t.Helper()
	fixture := &proxyPeerFixture{rig: rig(t)}
	fixture.site = fixture.rig.add(t, "11447")
	fixture.rig.app.client.Transport = transportFunc(func(request *http.Request) (*http.Response, error) {
		fixture.calls++
		if request.Method != http.MethodPost || request.URL.Host != "11447.example.invalid" ||
			request.URL.Path != "/api/proxy-peer" || request.URL.RawQuery != "" ||
			request.Header.Get("X-Gateway-Key") != strings.Repeat("11447", 8) ||
			request.Header.Get("Authorization") != "" || request.Header.Get("Cookie") != "" {
			t.Fatalf("proxy probe escaped fixed destination, path or credential scope: %s %s", request.Method, request.URL)
		}
		var input struct {
			Nonce string `json:"nonce"`
		}
		decoder := json.NewDecoder(request.Body)
		decoder.DisallowUnknownFields()
		if decoder.Decode(&input) != nil || decoder.Decode(&struct{}{}) != io.EOF || !regexp.MustCompile("^[0-9a-f]{64}$").MatchString(input.Nonce) {
			t.Fatal("probe did not send one fresh bounded lowercase nonce")
		}
		fixture.nonces = append(fixture.nonces, input.Nonce)
		value := signedProxyPeerFixture(input.Nonce, "172.18.0.1")
		if response != nil {
			value = response(input.Nonce)
		}
		w := httptest.NewRecorder()
		writeData(w, value)
		return w.Result(), nil
	})
	return fixture
}

func (fixture *proxyPeerFixture) request(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	return fixture.rig.request(t, http.MethodPost, "/admin/api/hospitals/proxy-peer",
		map[string]string{"hospital_code": fixture.site.Code, "expected_domain": "11447.example.invalid"}, "", true)
}

func TestProxyPeerDiscoveryIsBoundedAuthenticatedAndReadOnly(t *testing.T) {
	for _, peerIP := range []string{"172.18.0.1", "::1", "2001:db8::42", "::ffff:172.18.0.1"} {
		t.Run(peerIP, func(t *testing.T) {
			fixture := newProxyPeerFixture(t, func(nonce string) proxyPeerEnvelope { return signedProxyPeerFixture(nonce, peerIP) })
			before, err := fixture.rig.app.config.Store.hospital(context.Background(), "id", fixture.site.ID)
			if err != nil {
				t.Fatal(err)
			}
			for range 2 {
				w := fixture.request(t)
				if w.Code != http.StatusOK {
					t.Fatal(w.Code, w.Body.String())
				}
				var envelope struct {
					Data struct {
						HospitalCode string `json:"hospital_code"`
						APIURL       string `json:"api_url"`
						PeerIP       string `json:"peer_ip"`
						PeerCIDR     string `json:"peer_cidr"`
					} `json:"data"`
				}
				if json.Unmarshal(w.Body.Bytes(), &envelope) != nil {
					t.Fatal("bad admin result")
				}
				peer := netip.MustParseAddr(peerIP)
				if envelope.Data.HospitalCode != before.Code || envelope.Data.APIURL != before.APIURL ||
					envelope.Data.PeerIP != peer.String() || envelope.Data.PeerCIDR != peer.String()+"/"+strconv.Itoa(peer.BitLen()) {
					t.Fatal("wrong peer or lost IPv6 family", w.Body.String())
				}
				for _, private := range []string{"proof", "nonce", "gateway_key", "PRIVATE KEY", strings.Repeat("11447", 8)} {
					if strings.Contains(w.Body.String(), private) {
						t.Fatal("admin response leaked diagnostic credentials/material", private)
					}
				}
			}
			after, err := fixture.rig.app.config.Store.hospital(context.Background(), "id", fixture.site.ID)
			if err != nil || !reflect.DeepEqual(before, after) {
				t.Fatal("diagnostic mutated hospital approval, connection, destination or credentials", err)
			}
			if len(fixture.rig.app.directoryBackends.entries) != 0 || fixture.calls != 2 ||
				len(fixture.nonces) != 2 || fixture.nonces[0] == fixture.nonces[1] {
				t.Fatal("diagnostic changed business discovery state or reused a challenge")
			}
		})
	}
}

func TestProxyPeerDiscoveryRequiresAdminCSRFAndOrigin(t *testing.T) {
	fixture := newProxyPeerFixture(t, nil)
	body := map[string]string{"hospital_code": fixture.site.Code, "expected_domain": "11447.example.invalid"}
	if w := fixture.rig.request(t, http.MethodPost, "/admin/api/hospitals/proxy-peer", body, "", false); w.Code != http.StatusUnauthorized {
		t.Fatal("unauthenticated probe admitted", w.Code)
	}
	for _, mode := range []string{"missing-csrf", "wrong-csrf", "foreign-origin"} {
		data, _ := json.Marshal(body)
		request := httptest.NewRequest(http.MethodPost, "https://gateway.example.invalid/admin/api/hospitals/proxy-peer", bytes.NewReader(data))
		request.Header.Set("Content-Type", "application/json")
		request.AddCookie(fixture.rig.cookie)
		if mode == "wrong-csrf" {
			request.Header.Set("X-CSRF-Token", "wrong")
		} else if mode == "foreign-origin" {
			request.Header.Set("X-CSRF-Token", fixture.rig.csrf)
			request.Header.Set("Origin", "https://foreign.example.invalid")
		}
		w := httptest.NewRecorder()
		fixture.rig.handler.ServeHTTP(w, request)
		if w.Code != http.StatusForbidden {
			t.Fatal(mode, w.Code)
		}
	}
	if fixture.calls != 0 {
		t.Fatal("rejected auth requests reached ERP")
	}
}

func TestProxyPeerDiscoveryBindsRegisteredCodeAndCurrentDomain(t *testing.T) {
	fixture := newProxyPeerFixture(t, nil)
	tests := []struct {
		body map[string]string
		code int
	}{
		{map[string]string{"hospital_code": "99999", "expected_domain": "11447.example.invalid"}, http.StatusNotFound},
		{map[string]string{"hospital_code": "11447", "expected_domain": "other.example.invalid"}, http.StatusConflict},
		{map[string]string{"hospital_code": "11447", "expected_domain": "https://11447.example.invalid"}, http.StatusUnprocessableEntity},
		{map[string]string{"hospital_code": "11447", "expected_domain": "11447.example.invalid:443"}, http.StatusUnprocessableEntity},
		{map[string]string{"hospital_code": "11447", "expected_domain": "11447.example.invalid/api"}, http.StatusUnprocessableEntity},
		{map[string]string{"hospital_code": "11447", "expected_domain": "11447.example.invalid?x=1"}, http.StatusUnprocessableEntity},
		{map[string]string{"hospital_code": "11447", "expected_domain": "user@11447.example.invalid"}, http.StatusUnprocessableEntity},
		{map[string]string{"hospital_code": "1144", "expected_domain": "11447.example.invalid"}, http.StatusUnprocessableEntity},
		{map[string]string{"hospital_code": "11447", "expected_domain": "11447.example.invalid", "gateway_key": "browser-secret"}, http.StatusBadRequest},
		{map[string]string{"hospital_code": "11447", "expected_domain": "11447.example.invalid", "api_url": "https://attacker.example.invalid"}, http.StatusBadRequest},
	}
	for _, test := range tests {
		w := fixture.rig.request(t, http.MethodPost, "/admin/api/hospitals/proxy-peer", test.body, "", true)
		if w.Code != test.code {
			t.Fatal(test.body, w.Code, w.Body.String())
		}
	}
	if fixture.calls != 0 {
		t.Fatal("unbound probe reached a destination")
	}
	w := fixture.rig.request(t, http.MethodPost, "/admin/api/hospitals/proxy-peer",
		map[string]string{"hospital_code": "11447", "expected_domain": "11447.EXAMPLE.INVALID"}, "", true)
	if w.Code != http.StatusOK || fixture.calls != 1 {
		t.Fatal("case-normalized registered domain failed", w.Code, w.Body.String())
	}
}

func TestProxyPeerDiscoveryRejectsInvalidSignedMetadata(t *testing.T) {
	tests := map[string]func(*proxyPeerEnvelope){
		"nonce":           func(value *proxyPeerEnvelope) { value.Nonce = strings.Repeat("a", 64) },
		"hospital":        func(value *proxyPeerEnvelope) { value.HospitalCode = "12448" },
		"backend":         func(value *proxyPeerEnvelope) { value.Backend = "hospital_go_api" },
		"missing-backend": func(value *proxyPeerEnvelope) { value.Backend = "" },
		"version":         func(value *proxyPeerEnvelope) { value.APIVersion = "2" },
		"subnet":          func(value *proxyPeerEnvelope) { value.PeerCIDR = "172.18.0.0/24" },
		"zero-mask":       func(value *proxyPeerEnvelope) { value.PeerCIDR = "172.18.0.1/0" },
		"other-peer":      func(value *proxyPeerEnvelope) { value.PeerCIDR = "172.18.0.2/32" },
		"invalid-peer":    func(value *proxyPeerEnvelope) { value.PeerIP = "999.1.1.1" },
		"forwarded-list":  func(value *proxyPeerEnvelope) { value.PeerIP = "172.18.0.1, 10.0.0.1" },
		"zone":            func(value *proxyPeerEnvelope) { value.PeerIP = "fe80::1%en0"; value.PeerCIDR = "fe80::1%en0/128" },
		"un-normalized-ipv6": func(value *proxyPeerEnvelope) {
			value.PeerIP = "2001:0db8:0:0:0:0:0:1"
			value.PeerCIDR = value.PeerIP + "/128"
		},
		"mapped-wrong-family": func(value *proxyPeerEnvelope) {
			value.PeerIP = "::ffff:172.18.0.1"
			value.PeerCIDR = value.PeerIP + "/32"
		},
		"unspecified": func(value *proxyPeerEnvelope) { value.PeerIP = "0.0.0.0"; value.PeerCIDR = "0.0.0.0/32" },
	}
	for name, mutation := range tests {
		t.Run(name, func(t *testing.T) {
			fixture := newProxyPeerFixture(t, func(nonce string) proxyPeerEnvelope {
				value := signedProxyPeerFixture(nonce, "172.18.0.1")
				mutation(&value)
				// Even a correctly signed invalid claim must not become a CIDR.
				value.Proof = fixtureProxyPeerProof(value, strings.Repeat("11447", 8))
				return value
			})
			w := fixture.request(t)
			if w.Code != http.StatusBadGateway || strings.Contains(w.Body.String(), "peer_cidr") || fixture.calls != 1 {
				t.Fatal("invalid signed metadata admitted or fallback invoked", w.Code, w.Body.String(), fixture.calls)
			}
		})
	}
	for _, bad := range []string{"", strings.Repeat("0", 64), strings.Repeat("A", 64), strings.Repeat("x", 64), strings.Repeat("a", 66)} {
		t.Run("proof-"+bad, func(t *testing.T) {
			fixture := newProxyPeerFixture(t, func(nonce string) proxyPeerEnvelope {
				value := signedProxyPeerFixture(nonce, "172.18.0.1")
				value.Proof = bad
				return value
			})
			if w := fixture.request(t); w.Code != http.StatusBadGateway {
				t.Fatal("invalid proof admitted", w.Code, w.Body.String())
			}
		})
	}
}

func TestProxyPeerDiscoveryRejectsChangedSnapshotAndRuntime(t *testing.T) {
	for _, mode := range []string{"target-before", "target-during", "key-during", "runtime-before", "runtime-during"} {
		t.Run(mode, func(t *testing.T) {
			fixture := newProxyPeerFixture(t, nil)
			change := func() {
				if strings.HasPrefix(mode, "runtime") {
					fixture.rig.app.management.current.Store(&managementRevision{value: "changed-runtime"})
				} else if mode == "key-during" {
					key, err := fixture.rig.app.config.Store.encrypt("hospital:"+fixture.site.ID, strings.Repeat("new-key", 8))
					if err != nil {
						t.Fatal(err)
					}
					if _, err = fixture.rig.app.config.Store.db.Exec("UPDATE hospitals SET gateway_key=? WHERE id=?", key, fixture.site.ID); err != nil {
						t.Fatal(err)
					}
				} else if _, err := fixture.rig.app.config.Store.db.Exec("UPDATE hospitals SET api_url=? WHERE id=?", "https://11447.example.invalid/changed", fixture.site.ID); err != nil {
					t.Fatal(err)
				}
			}
			if strings.HasSuffix(mode, "before") {
				change()
			} else {
				original := fixture.rig.app.client.Transport
				fixture.rig.app.client.Transport = transportFunc(func(request *http.Request) (*http.Response, error) {
					response, err := original.RoundTrip(request)
					change()
					return response, err
				})
			}
			w := fixture.request(t)
			if w.Code != http.StatusConflict && w.Code != http.StatusServiceUnavailable {
				t.Fatal("changed state admitted", mode, w.Code, w.Body.String())
			}
			if strings.HasSuffix(mode, "before") && fixture.calls != 0 {
				t.Fatal("rejected snapshot reached ERP")
			}
			if strings.Contains(w.Body.String(), "peer_cidr") {
				t.Fatal("stale peer escaped")
			}
		})
	}
}

func TestProxyPeerDiscoveryBoundsResponsesAndNeverFollowsFallbacks(t *testing.T) {
	for _, mode := range []string{"unavailable", "redirect", "non-json", "oversized", "transport-error"} {
		t.Run(mode, func(t *testing.T) {
			fixture := newProxyPeerFixture(t, nil)
			fixture.rig.app.client.Transport = transportFunc(func(request *http.Request) (*http.Response, error) {
				fixture.calls++
				if request.URL.Path != "/api/proxy-peer" {
					t.Fatal("probe followed another endpoint", request.URL.Path)
				}
				if mode == "transport-error" {
					return nil, errors.New("private upstream failure that must stay private")
				}
				w := httptest.NewRecorder()
				w.Header().Set("Content-Type", "application/json")
				switch mode {
				case "unavailable":
					w.WriteHeader(http.StatusNotFound)
					_, _ = w.Write([]byte("private upstream failure that must stay private"))
				case "redirect":
					w.Header().Set("Location", "https://other.example.invalid/api/status")
					w.WriteHeader(http.StatusTemporaryRedirect)
				case "non-json":
					w.Header().Set("Content-Type", "text/html")
					_, _ = w.Write([]byte("<html>private upstream failure that must stay private</html>"))
				case "oversized":
					_, _ = w.Write([]byte(`{"data":{"padding":"` + strings.Repeat("x", 5000) + `"}}`))
				}
				return w.Result(), nil
			})
			w := fixture.request(t)
			if (w.Code != http.StatusServiceUnavailable && w.Code != http.StatusBadGateway) || fixture.calls != 1 ||
				strings.Contains(w.Body.String(), "private upstream failure") {
				t.Fatal("invalid response admitted, leaked, redirected or invoked fallback", mode, w.Code, fixture.calls, w.Body.String())
			}
		})
	}
}

func TestProxyPeerDiscoveryRateLimit(t *testing.T) {
	fixture := newProxyPeerFixture(t, nil)
	for range 30 {
		if w := fixture.request(t); w.Code != http.StatusOK {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	w := fixture.request(t)
	if w.Code != http.StatusTooManyRequests || fixture.calls != 30 || w.Header().Get("Retry-After") == "" {
		t.Fatal("diagnostic rate limit failed", w.Code, fixture.calls)
	}
}
