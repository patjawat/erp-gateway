package gateway

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	"erp-platform/gateway/internal/contracts"
)

const proxyPeerProofContext = "erp-api-proxy-peer-v1\n"

type proxyPeerEnvelope struct {
	Backend      string `json:"backend"`
	APIVersion   string `json:"api_version"`
	HospitalCode string `json:"hospital_code"`
	Nonce        string `json:"nonce"`
	PeerIP       string `json:"peer_ip"`
	PeerCIDR     string `json:"peer_cidr"`
	Proof        string `json:"proof"`
}

func verifiedProxyPeer(value proxyPeerEnvelope, nonce string, hospital Hospital, key string) bool {
	if value.Backend != "erp_api_module" || value.APIVersion != contracts.Version ||
		value.HospitalCode != hospital.Code || value.Nonce != nonce || len(value.Proof) != sha256.Size*2 ||
		value.Proof != strings.ToLower(value.Proof) {
		return false
	}
	peer, err := netip.ParseAddr(value.PeerIP)
	if err != nil || peer.Zone() != "" || peer.String() != value.PeerIP ||
		(!peer.IsGlobalUnicast() && !peer.IsLoopback() && !peer.IsLinkLocalUnicast()) {
		return false
	}
	// Do not Unmap: IPv4-mapped IPv6 is still the IPv6 socket family, /128.
	expectedCIDR := peer.String() + "/" + strconv.Itoa(peer.BitLen())
	if value.PeerCIDR != expectedCIDR {
		return false
	}
	proof, err := hex.DecodeString(value.Proof)
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, []byte(key))
	_, _ = mac.Write([]byte(proxyPeerProofContext + nonce + "\n" + hospital.Code + "\n" + value.PeerIP + "\n" + value.PeerCIDR))
	return hmac.Equal(proof, mac.Sum(nil))
}

func (s *Server) adminProxyPeer(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.adminAuth(w, r, true); !ok {
		return
	}
	if !s.limit(w, r, "admin-proxy-peer:"+s.clientIP(r), 30, time.Minute) {
		return
	}
	if !s.beginManagement(w) {
		return
	}
	defer s.management.mu.Unlock()

	var input struct {
		HospitalCode   string `json:"hospital_code"`
		ExpectedDomain string `json:"expected_domain"`
	}
	if !decodeLimit(w, r, &input, 1024) {
		return
	}
	expectedDomain := strings.ToLower(input.ExpectedDomain)
	domain, domainErr := url.Parse("https://" + expectedDomain)
	if !codePattern.MatchString(input.HospitalCode) || len(expectedDomain) > 253 ||
		domainErr != nil || domain.Hostname() == "" || domain.Hostname() != expectedDomain ||
		domain.Host != expectedDomain || domain.User != nil || domain.Path != "" ||
		domain.RawQuery != "" || domain.Fragment != "" || domain.ForceQuery ||
		strings.ContainsAny(expectedDomain, "\\\r\n%#") {
		fail(w, 422, "INVALID_PROXY_PEER_TARGET", "กรอกรหัสหน่วยงาน 5 หลักและโดเมน ERP ที่ถูกต้อง")
		return
	}
	hospital, err := s.config.Store.hospital(r.Context(), "code", input.HospitalCode)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 404, "HOSPITAL_NOT_REGISTERED", "เพิ่มหน่วยงานและ URL ของ ERP ในหน้าหน่วยงานก่อนตรวจ IP ของ Nginx")
		} else {
			unavailable(w)
		}
		return
	}
	hospital, base, err := s.destinationFor(r.Context(), hospital, true)
	if err != nil {
		if errors.Is(err, errConfigChanged) {
			fail(w, 409, "STATE_CONFLICT", "ข้อมูลหน่วยงานเปลี่ยนระหว่างตรวจ กรุณาลองใหม่")
		} else {
			fail(w, 503, "PROXY_PEER_UNAVAILABLE", "ปลายทาง ERP ยังไม่พร้อมสำหรับตรวจ IP ของ Nginx")
		}
		return
	}
	if base.Hostname() != expectedDomain {
		fail(w, 409, "HOSPITAL_DOMAIN_MISMATCH", "โดเมนในคู่มือไม่ตรงกับ URL ที่บันทึกไว้ในหน้าหน่วยงาน")
		return
	}

	key, err := s.config.Store.decrypt("hospital:"+hospital.ID, hospital.key)
	if err != nil {
		unavailable(w)
		return
	}
	random := make([]byte, 32)
	if _, err = rand.Read(random); err != nil {
		unavailable(w)
		return
	}
	nonce := hex.EncodeToString(random)
	body, _ := json.Marshal(struct {
		Nonce string `json:"nonce"`
	}{nonce})
	// This is an explicit authenticated administrator diagnostic, never a
	// browser-selected path or a business/discovery fallback.
	response, err := s.hospitalRequest(r.Context(), hospital, base, http.MethodPost, "/api/proxy-peer", "", body)
	if err != nil {
		fail(w, 503, "PROXY_PEER_UNAVAILABLE", "ยังตรวจ IP ของ Nginx ไม่ได้ กรุณาโหลดคอนฟิกและ ERP รุ่นที่รองรับการตรวจนี้ก่อน")
		return
	}
	if response.StatusCode != http.StatusOK {
		response.Body.Close()
		fail(w, 503, "PROXY_PEER_UNAVAILABLE", "ยังตรวจ IP ของ Nginx ไม่ได้ กรุณาโหลดคอนฟิกและ ERP รุ่นที่รองรับการตรวจนี้ก่อน")
		return
	}
	var peer proxyPeerEnvelope
	if readEnvelopeLimit(response, &peer, 4096) != nil || !verifiedProxyPeer(peer, nonce, hospital, key) {
		fail(w, 502, "INVALID_PROXY_PEER_RESPONSE", "ผลตรวจจาก ERP ไม่ตรงกับคำขอหรือตรวจสอบตัวตนไม่ได้ กรุณาลองใหม่")
		return
	}
	// A valid proof for the old installation must not populate a changed form
	// or target. This read performs no connection/approval/capability updates.
	if current := s.management.current.Load(); current == nil || current.value != s.managementRevision {
		fail(w, 409, "STALE_RUNTIME", "การตั้งค่าระบบเปลี่ยนแล้ว กรุณาโหลดหน้าใหม่และเข้าสู่ระบบอีกครั้ง")
		return
	}
	if _, _, err = s.destinationFor(r.Context(), hospital, true); err != nil {
		fail(w, 409, "STATE_CONFLICT", "ข้อมูลหน่วยงานเปลี่ยนระหว่างตรวจ กรุณาลองใหม่")
		return
	}
	writeData(w, struct {
		HospitalCode string `json:"hospital_code"`
		APIURL       string `json:"api_url"`
		PeerIP       string `json:"peer_ip"`
		PeerCIDR     string `json:"peer_cidr"`
	}{hospital.Code, hospital.APIURL, peer.PeerIP, peer.PeerCIDR})
}
