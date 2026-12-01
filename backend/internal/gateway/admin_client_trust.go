package gateway

import (
	"bytes"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"time"
)

type clientTrustInfo struct {
	Status           string `json:"status"`
	Message          string `json:"message"`
	CAPEM            string `json:"ca_pem,omitempty"`
	ClientPEM        string `json:"client_pem,omitempty"`
	IntermediatesPEM string `json:"intermediates_pem,omitempty"`
	CAFingerprint    string `json:"ca_fingerprint,omitempty"`
}

func unavailableClientTrust(message string) clientTrustInfo {
	return clientTrustInfo{Status: "unavailable", Message: message}
}

// gatewayClientTrust exports only certificates from the active identity. It
// never reads its private key or a pending CSR, and never uses system roots to
// fill in missing trust material for an installation on another machine.
func (s *Server) gatewayClientTrust() clientTrustInfo {
	const maxChainBytes = 1 << 20
	const maxChainCertificates = 16
	pair := s.config.GatewayClientCert
	if pair == nil || len(pair.Certificate) < 2 {
		return unavailableClientTrust("ใบรับรอง Gateway ที่เปิดใช้อยู่ต้องมี client certificate และ chain จนถึง root CA ก่อนสร้างสคริปต์ติดตั้ง")
	}
	if len(pair.Certificate) > maxChainCertificates {
		return unavailableClientTrust("chain ของใบรับรอง Gateway มีจำนวนใบเกินขอบเขตที่รองรับ")
	}
	certificates := make([]*x509.Certificate, 0, len(pair.Certificate))
	seen := make(map[string]struct{}, len(pair.Certificate))
	totalBytes := 0
	for _, der := range pair.Certificate {
		if len(der) == 0 || len(der) > maxChainBytes-totalBytes {
			return unavailableClientTrust("ขนาด chain ของใบรับรอง Gateway ไม่ถูกต้องหรือเกินขอบเขตที่รองรับ")
		}
		totalBytes += len(der)
		certificate, err := x509.ParseCertificate(der)
		if err != nil {
			return unavailableClientTrust("อ่าน chain ของใบรับรอง Gateway ที่เปิดใช้อยู่ไม่ได้ กรุณานำเข้า chain ที่สมบูรณ์")
		}
		if _, duplicate := seen[string(certificate.Raw)]; duplicate {
			return unavailableClientTrust("chain ของใบรับรอง Gateway มีใบรับรองซ้ำ กรุณานำเข้า chain ที่สมบูรณ์")
		}
		seen[string(certificate.Raw)] = struct{}{}
		certificates = append(certificates, certificate)
	}
	leaf := certificates[0]
	clientAuth := false
	for _, usage := range leaf.ExtKeyUsage {
		if usage == x509.ExtKeyUsageClientAuth {
			clientAuth = true
		}
	}
	if leaf.IsCA || !clientAuth {
		return unavailableClientTrust("ใบรับรอง Gateway ต้องเป็น client leaf certificate ที่ระบุ clientAuth")
	}
	root := certificates[len(certificates)-1]
	if !root.IsCA || !bytes.Equal(root.RawSubject, root.RawIssuer) || root.CheckSignatureFrom(root) != nil {
		return unavailableClientTrust("chain ของใบรับรอง Gateway ต้องมี self-signed root CA ที่ถูกต้องครบถ้วน")
	}
	roots := x509.NewCertPool()
	roots.AddCert(root)
	intermediates := x509.NewCertPool()
	for _, certificate := range certificates[1 : len(certificates)-1] {
		intermediates.AddCert(certificate)
	}
	chains, err := leaf.Verify(x509.VerifyOptions{
		Roots: roots, Intermediates: intermediates,
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}, CurrentTime: time.Now(),
	})
	if err != nil {
		return unavailableClientTrust("chain, อายุ หรือ clientAuth ของใบรับรอง Gateway ไม่ผ่านการตรวจสอบ กรุณาต่ออายุหรือนำเข้า chain ที่สมบูรณ์")
	}
	// Do not export unrelated or unverified certificates bundled with a valid
	// path. Publish the complete verified path in its canonical leaf-first order.
	for _, chain := range chains {
		if len(chain) != len(certificates) || !chain[len(chain)-1].Equal(root) {
			continue
		}
		complete := true
		for _, certificate := range chain {
			if _, included := seen[string(certificate.Raw)]; !included {
				complete = false
				break
			}
		}
		if !complete {
			continue
		}
		var intermediatePEM bytes.Buffer
		for _, certificate := range chain[1 : len(chain)-1] {
			_ = pem.Encode(&intermediatePEM, &pem.Block{Type: "CERTIFICATE", Bytes: certificate.Raw})
		}
		fingerprint := sha256.Sum256(root.Raw)
		return clientTrustInfo{
			Status: "ready", Message: "ตรวจสอบ public client certificate และ chain ของ Gateway ที่เปิดใช้อยู่แล้ว",
			CAPEM:            string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: root.Raw})),
			ClientPEM:        string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: leaf.Raw})),
			IntermediatesPEM: intermediatePEM.String(), CAFingerprint: hex.EncodeToString(fingerprint[:]),
		}
	}
	return unavailableClientTrust("chain ของใบรับรอง Gateway มีใบรับรองที่ไม่ได้อยู่ในเส้นทางที่ตรวจสอบแล้ว กรุณานำเข้า chain ที่สมบูรณ์")
}
