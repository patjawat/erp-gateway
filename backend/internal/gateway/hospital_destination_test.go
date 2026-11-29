package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"erp-platform/gateway/internal/contracts"
)

func destinationStore(t *testing.T) (*Store, Hospital, *Server) {
	t.Helper()
	s, err := OpenStore(":memory:", bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	if err = s.migrateHospitalDestinations(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
	h, err := s.addHospital(context.Background(), Hospital{Hospital: contracts.Hospital{Code: "11447", Name: "Fixture", Province: "Province"}, APIURL: "https://erp.example/api-base"}, "synthetic-gateway-key-at-least-32-bytes")
	if err != nil {
		t.Fatal(err)
	}
	return s, h, &Server{config: Config{Store: s}}
}

func TestDestinationLifecycle(t *testing.T) {
	ctx := context.Background()
	s, h, server := destinationStore(t)
	if _, _, err := server.destinationFor(ctx, h, true); err != nil {
		t.Fatal("pending probe denied", err)
	}
	if _, _, err := server.destinationFor(ctx, h, false); err == nil {
		t.Fatal("pending ordinary access accepted")
	}
	if err := s.change(ctx, h.ID, "approve", ""); err == nil {
		t.Fatal("untested site approved")
	}
	if err := s.connection(ctx, h, true); err != nil {
		t.Fatal(err)
	}
	if err := s.change(ctx, h.ID, "approve", ""); err != nil {
		t.Fatal(err)
	}
	h, _ = s.hospital(ctx, "id", h.ID)
	if _, _, err := server.destinationFor(ctx, h, false); err != nil {
		t.Fatal("approved access denied", err)
	}
	token, err := s.createSession(ctx, h, contracts.Token{AccessToken: "opaque", UserID: json.RawMessage(`"17"`), ExpiresAt: time.Now().Add(time.Hour).Unix()})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.connection(ctx, h, false); err != nil {
		t.Fatal(err)
	}
	h, _ = s.hospital(ctx, "id", h.ID)
	if !h.Enabled || h.ApprovalStatus != "approved" {
		t.Fatal("failed retest revoked active approval")
	}
	if _, _, err = server.destinationFor(ctx, h, false); err != nil {
		t.Fatal("failed retest disabled existing approved route", err)
	}
	if err = s.change(ctx, h.ID, "approve", ""); err == nil {
		t.Fatal("failed retest approved site")
	}
	if err = s.change(ctx, h.ID, "suspend", "fixture"); err != nil {
		t.Fatal(err)
	}
	h, _ = s.hospital(ctx, "id", h.ID)
	if _, _, err = server.destinationFor(ctx, h, false); err == nil {
		t.Fatal("suspended ordinary access accepted")
	}
	if _, _, err = server.destinationFor(ctx, h, true); err != nil {
		t.Fatal("suspended probe denied", err)
	}
	session, _ := s.session(ctx, token)
	if !session.revoked || len(session.upstream) != 0 {
		t.Fatal("suspend did not revoke session")
	}
	if err = s.connection(ctx, h, true); err != nil {
		t.Fatal(err)
	}
	if err = s.change(ctx, h.ID, "enable", ""); err != nil {
		t.Fatal(err)
	}
}

func TestDestinationProofTampering(t *testing.T) {
	for _, mutation := range []string{"url", "code", "key", "name", "province", "proof", "missing", "status", "checked"} {
		t.Run(mutation, func(t *testing.T) {
			s, h, server := destinationStore(t)
			query, value := "", any(nil)
			switch mutation {
			case "url":
				query, value = "api_url", "https://attacker.example"
			case "code":
				query, value = "code", "22448"
			case "key":
				query, value = "gateway_key", []byte("tampered")
			case "name":
				query, value = "name", "Changed"
			case "province":
				query, value = "province", "Changed"
			case "proof":
				query, value = "destination_proof", []byte("tampered")
			case "missing":
				query, value = "destination_proof", nil
			case "status":
				query, value = "approval_status", "approved"
			case "checked":
				query, value = "checked_at", time.Now().Unix()
			}
			if _, err := s.db.Exec("UPDATE hospitals SET "+query+"=? WHERE id=?", value, h.ID); err != nil {
				t.Fatal(err)
			}
			current, _ := s.hospital(context.Background(), "id", h.ID)
			if _, _, err := server.destinationFor(context.Background(), current, true); err == nil {
				t.Fatal("tampered row permitted probe")
			}
		})
	}
}

func TestDestinationSnapshotChanged(t *testing.T) {
	s, h, server := destinationStore(t)
	other, err := s.addHospital(context.Background(), Hospital{Hospital: contracts.Hospital{Code: "22448", Name: "Other"}, APIURL: h.APIURL}, "another-synthetic-key-at-least-32-bytes")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec("UPDATE hospitals SET destination_proof=? WHERE id=?", h.destinationProof, other.ID); err != nil {
		t.Fatal(err)
	}
	other, _ = s.hospital(context.Background(), "id", other.ID)
	if _, _, err = server.destinationFor(context.Background(), other, true); err == nil {
		t.Fatal("cross-hospital proof accepted")
	}
	stale := h
	stale.APIURL = "https://stale.example"
	if _, _, err = server.destinationFor(context.Background(), stale, true); err == nil {
		t.Fatal("stale snapshot accepted")
	}
	if err = s.connection(context.Background(), stale, true); err == nil {
		t.Fatal("stale test result accepted")
	}
}

func TestDestinationExpiredTestCannotApprove(t *testing.T) {
	s, h, _ := destinationStore(t)
	checked := time.Now().Add(-6 * time.Minute).Unix()
	h.ConnectionStatus, h.CheckedAt = "online", &checked
	proof, err := s.sealDestinationProof(h)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec("UPDATE hospitals SET connection_status=?,checked_at=?,destination_proof=? WHERE id=?", h.ConnectionStatus, checked, proof, h.ID); err != nil {
		t.Fatal(err)
	}
	if err = s.change(context.Background(), h.ID, "approve", ""); err == nil {
		t.Fatal("expired authenticated test approved")
	}
}

func TestDestinationInvalidProofRequiresKeyReentry(t *testing.T) {
	r := rig(t)
	h := r.add(t, "11447")
	before, err := r.app.config.Store.hospital(context.Background(), "id", h.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.app.config.Store.db.Exec("UPDATE hospitals SET destination_proof=NULL WHERE id=?", h.ID); err != nil {
		t.Fatal(err)
	}
	body := map[string]string{"code": h.Code, "name": h.Name, "province": h.Province, "api_url": h.APIURL, "gateway_key": ""}
	w := r.request(t, "PUT", "/admin/api/hospitals/"+h.ID, body, "", true)
	if w.Code != 409 || !strings.Contains(w.Body.String(), "DESTINATION_KEY_REQUIRED") {
		t.Fatal("invalid proof retained old key", w.Code)
	}
	current, _ := r.app.config.Store.hospital(context.Background(), "id", h.ID)
	if !bytes.Equal(before.key, current.key) || len(current.destinationProof) != 0 {
		t.Fatal("rejected edit changed credential/proof")
	}
	body["gateway_key"] = strings.Repeat(h.Code, 8)
	w = r.request(t, "PUT", "/admin/api/hospitals/"+h.ID, body, "", true)
	if w.Code != 200 {
		t.Fatal("explicit key reentry rejected", w.Code, w.Body.String())
	}
	current, _ = r.app.config.Store.hospital(context.Background(), "id", h.ID)
	if _, err = r.app.config.Store.verifyDestinationProof(current); err != nil || current.Enabled || current.ApprovalStatus != "pending" {
		t.Fatal("explicit correction did not configure pending proof", err)
	}
	if r.erpCalls[h.Code] != 0 {
		t.Fatal("Admin edit dialed upstream before explicit test")
	}
	r.enable(t, h)
}
