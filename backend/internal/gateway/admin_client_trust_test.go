package gateway

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type clientTrustResponse struct {
	Status           string `json:"status"`
	Message          string `json:"message"`
	CAPEM            string `json:"ca_pem"`
	ClientPEM        string `json:"client_pem"`
	IntermediatesPEM string `json:"intermediates_pem"`
	CAFingerprint    string `json:"ca_fingerprint"`
}

func certificateTrustResponse(t *testing.T, r *testRig) (clientTrustResponse, string) {
	t.Helper()
	w := r.request(t, "GET", "/admin/api/certificates", nil, "", true)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var envelope struct {
		Data struct {
			Trust   clientTrustResponse `json:"client_trust"`
			Gateway certificateInfo     `json:"gateway"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	return envelope.Data.Trust, envelope.Data.Gateway.Fingerprint
}

func TestClientTrustUsesOnlyActivePublicChainAndRequiresAuthentication(t *testing.T) {
	r := rig(t)
	pair, root, _ := testClientIdentity(t)
	// Public trust extraction must never inspect or serialize private-key fields.
	pair.PrivateKey = "active-private-material-do-not-export"
	r.app.config.GatewayClientCert = &pair
	r.app.config.IdentityDirectory = t.TempDir()
	pending := storedCertificateRequest{certificateRequest: certificateRequest{CSR: "pending CSR differs from active identity", Fingerprint: "pending fingerprint"}, KeyPEM: "pending-private-material-do-not-export"}
	data, err := json.Marshal(pending)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(r.app.config.IdentityDirectory, "pending.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	unauthenticated := r.request(t, "GET", "/admin/api/certificates", nil, "", false)
	if unauthenticated.Code != 401 || bytes.Contains(unauthenticated.Body.Bytes(), []byte("BEGIN CERTIFICATE")) {
		t.Fatal("public trust escaped admin authentication", unauthenticated.Code)
	}
	trust, pin := certificateTrustResponse(t, r)
	if trust.Status != "ready" || trust.Message == "" {
		t.Fatalf("active chain unavailable: %+v", trust)
	}
	if trust.CAPEM != string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: root.Raw})) || trust.ClientPEM != string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: pair.Certificate[0]})) || trust.IntermediatesPEM != "" {
		t.Fatal("response did not contain exactly the active public leaf/root")
	}
	rootHash := sha256.Sum256(root.Raw)
	if trust.CAFingerprint != hex.EncodeToString(rootHash[:]) {
		t.Fatal("CA fingerprint is not the root certificate SHA-256")
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil || pin != publicKeyFingerprint(leaf.RawSubjectPublicKeyInfo) {
		t.Fatal("existing Gateway SPKI changed", err)
	}
	w := r.request(t, "GET", "/admin/api/certificates", nil, "", true)
	for _, forbidden := range []string{"active-private-material-do-not-export", "pending-private-material-do-not-export", "PRIVATE KEY", "private_key_pem"} {
		if bytes.Contains(w.Body.Bytes(), []byte(forbidden)) {
			t.Fatalf("response exposed %q", forbidden)
		}
	}
}

func issueClientTrustTestCertificate(t *testing.T, template, parent *x509.Certificate, publicKey any, signer *ecdsa.PrivateKey) []byte {
	t.Helper()
	der, err := x509.CreateCertificate(rand.Reader, template, parent, publicKey, signer)
	if err != nil {
		t.Fatal(err)
	}
	return der
}

func TestClientTrustIncludesOnlyVerifiedIntermediates(t *testing.T) {
	r := rig(t)
	pair, root, rootKey := testClientIdentity(t)
	intermediateKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(4), Subject: pkix.Name{CommonName: "client intermediate"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	intermediateDER := issueClientTrustTestCertificate(t, template, root, &intermediateKey.PublicKey, rootKey)
	intermediate, err := x509.ParseCertificate(intermediateDER)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	leafDER := issueClientTrustTestCertificate(t, leaf, intermediate, leaf.PublicKey, intermediateKey)
	pair.Certificate = [][]byte{leafDER, intermediateDER, root.Raw}
	r.app.config.GatewayClientCert = &pair
	trust, _ := certificateTrustResponse(t, r)
	if trust.Status != "ready" || trust.IntermediatesPEM != string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: intermediateDER})) {
		t.Fatalf("verified intermediate was not exported: %+v", trust)
	}
}

func TestClientTrustUnavailableNeverReturnsPEM(t *testing.T) {
	pair, root, rootKey := testClientIdentity(t)
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	withLeaf := func(mutate func(*x509.Certificate)) *tls.Certificate {
		template := *leaf
		mutate(&template)
		der := issueClientTrustTestCertificate(t, &template, root, leaf.PublicKey, rootKey)
		return &tls.Certificate{Certificate: [][]byte{der, root.Raw}}
	}
	expiredRoot := *root
	expiredRoot.NotAfter = time.Now().Add(-time.Minute)
	expiredRootDER := issueClientTrustTestCertificate(t, &expiredRoot, &expiredRoot, root.PublicKey, rootKey)
	other, _, _ := testClientIdentity(t)
	oversized := make([]byte, (1<<20)+1)
	tests := map[string]*tls.Certificate{
		"missing identity": nil,
		"empty chain":      {},
		"missing root":     {Certificate: pair.Certificate[:1]},
		"malformed cert":   {Certificate: [][]byte{[]byte("invalid"), root.Raw}},
		"expired leaf": withLeaf(func(c *x509.Certificate) {
			c.NotAfter = time.Now().Add(-time.Minute)
		}),
		"future leaf": withLeaf(func(c *x509.Certificate) {
			c.NotBefore = time.Now().Add(time.Hour)
		}),
		"wrong purpose": withLeaf(func(c *x509.Certificate) {
			c.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
		}),
		"implicit any purpose": withLeaf(func(c *x509.Certificate) {
			c.ExtKeyUsage = nil
		}),
		"CA leaf": withLeaf(func(c *x509.Certificate) {
			c.IsCA = true
		}),
		"expired root":     {Certificate: [][]byte{pair.Certificate[0], expiredRootDER}},
		"wrong signature":  {Certificate: [][]byte{other.Certificate[0], root.Raw}},
		"duplicate root":   {Certificate: [][]byte{pair.Certificate[0], root.Raw, root.Raw}},
		"unverified extra": {Certificate: [][]byte{pair.Certificate[0], other.Certificate[1], root.Raw}},
		"oversized chain":  {Certificate: [][]byte{oversized, root.Raw}},
		"too many entries": {Certificate: make([][]byte, 17)},
	}
	for name, certificate := range tests {
		t.Run(name, func(t *testing.T) {
			r := rig(t)
			r.app.config.GatewayClientCert = certificate
			trust, _ := certificateTrustResponse(t, r)
			if trust.Status != "unavailable" || trust.Message == "" || trust.CAPEM != "" || trust.ClientPEM != "" || trust.IntermediatesPEM != "" || trust.CAFingerprint != "" {
				t.Fatalf("unsafe/incomplete chain exposed trust: %+v", trust)
			}
			w := r.request(t, "GET", "/admin/api/certificates", nil, "", true)
			if bytes.Contains(w.Body.Bytes(), []byte("BEGIN CERTIFICATE")) {
				t.Fatal("unavailable response leaked certificate PEM")
			}
		})
	}
}
