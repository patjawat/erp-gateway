package gateway

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"erp-platform/gateway/internal/contracts"
)

func legacyDestination(t *testing.T, store *Store, code, url string) Hospital {
	t.Helper()
	id, _ := randomToken()
	key, _ := store.encrypt("hospital:"+id, "legacy-synthetic-key-at-least-32-bytes")
	h := Hospital{Hospital: contracts.Hospital{ID: id, Code: code, Name: "Legacy", Province: "Fixture"}, APIURL: url, key: key, ApprovalStatus: "approved", Enabled: true, ConnectionStatus: "online"}
	checked := time.Now().Unix()
	h.CheckedAt = &checked
	if _, err := store.db.Exec("INSERT INTO hospitals(id,code,name,province,api_url,gateway_key,approval_status,enabled,connection_status,checked_at,created_at,start_date,expiry_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,? ,?)", h.ID, h.Code, h.Name, h.Province, h.APIURL, h.key, h.ApprovalStatus, h.Enabled, h.ConnectionStatus, checked, checked, "", ""); err != nil {
		t.Fatal(err)
	}
	return h
}

func TestLegacyDestinationUpgrade(t *testing.T) {
	s, err := OpenStore(":memory:", bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	good := legacyDestination(t, s, "11447", "https://ERP.example/base/")
	bad := legacyDestination(t, s, "22448", "https://erp.example:443")
	if _, err = s.db.Exec("INSERT INTO sessions(token_hash,hospital_id,user_id,erp_token,expires_at) VALUES('legacy',?,'u',X'01',?)", bad.ID, time.Now().Add(time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	if err = s.migrateHospitalDestinations(context.Background(), []string{"11447=https://erp.example/base", "22448=https://erp.example"}); err != nil {
		t.Fatal(err)
	}
	current, _ := s.hospital(context.Background(), "id", good.ID)
	if !bytes.Equal(current.key, good.key) || current.APIURL != good.APIURL || !current.Enabled {
		t.Fatal("matching legacy row changed")
	}
	server := &Server{config: Config{Store: s}}
	if _, _, err = server.destinationFor(context.Background(), current, false); err != nil {
		t.Fatal(err)
	}
	current, _ = s.hospital(context.Background(), "id", bad.ID)
	if current.Enabled || current.ApprovalStatus != "pending" || current.CheckedAt != nil || len(current.destinationProof) != 0 {
		t.Fatal("conflict was not quarantined")
	}
	if _, _, err = server.destinationFor(context.Background(), current, true); err == nil {
		t.Fatal("quarantined key permitted probe")
	}
	var revoked bool
	var upstream []byte
	if err = s.db.QueryRow("SELECT revoked,erp_token FROM sessions WHERE token_hash='legacy'").Scan(&revoked, &upstream); err != nil || !revoked || len(upstream) != 0 {
		t.Fatal("conflict sessions retained", err)
	}
	if err = s.migrateHospitalDestinations(context.Background(), []string{"22448=https://erp.example:443"}); err != nil {
		t.Fatal(err)
	}
	current, _ = s.hospital(context.Background(), "id", bad.ID)
	if len(current.destinationProof) != 0 {
		t.Fatal("upgraded schema silently resealed missing proof")
	}
}

func TestDestinationUpgradeRollback(t *testing.T) {
	s, err := OpenStore(":memory:", bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	h := legacyDestination(t, s, "11447", "https://conflict.example")
	if _, err = s.db.Exec("CREATE TRIGGER reject_destination_audit BEFORE INSERT ON audit WHEN NEW.action='destination_migration_quarantine' BEGIN SELECT RAISE(ABORT,'fixture failure'); END"); err != nil {
		t.Fatal(err)
	}
	if err = s.migrateHospitalDestinations(context.Background(), nil); err == nil {
		t.Fatal("fixture migration failure ignored")
	}
	var columns int
	if err = s.db.QueryRow("SELECT COUNT(*) FROM pragma_table_info('hospitals') WHERE name='destination_proof'").Scan(&columns); err != nil || columns != 0 {
		t.Fatal("failed migration left schema change", err)
	}
	var enabled bool
	var key []byte
	if err = s.db.QueryRow("SELECT enabled,gateway_key FROM hospitals WHERE id=?", h.ID).Scan(&enabled, &key); err != nil || !enabled || !bytes.Equal(key, h.key) {
		t.Fatal("failed migration changed row/key", err)
	}
}

func TestLegacyDestinationInvalidMapQuarantines(t *testing.T) {
	s, err := OpenStore(":memory:", bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	h := legacyDestination(t, s, "11447", "https://erp.example")
	if _, err = s.db.Exec("INSERT INTO sessions(token_hash,hospital_id,user_id,erp_token,expires_at) VALUES('legacy-invalid',?,'17',X'01',?)", h.ID, time.Now().Add(time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	if err = s.migrateHospitalDestinations(context.Background(), []string{"11447=https://erp.example", "malformed-legacy-entry"}); err != nil {
		t.Fatal("invalid hidden legacy policy trapped startup", err)
	}
	current, err := s.hospital(context.Background(), "id", h.ID)
	if err != nil || current.Enabled || current.ApprovalStatus != "pending" || current.CheckedAt != nil || len(current.destinationProof) != 0 || !bytes.Equal(current.key, h.key) {
		t.Fatal("partly valid untrusted legacy map granted access or changed key", err)
	}
	var revoked bool
	var upstream []byte
	if err = s.db.QueryRow("SELECT revoked,erp_token FROM sessions WHERE token_hash='legacy-invalid'").Scan(&revoked, &upstream); err != nil || !revoked || len(upstream) != 0 {
		t.Fatal("invalid legacy policy retained sessions", err)
	}
	var audits int
	if err = s.db.QueryRow("SELECT COUNT(*) FROM audit WHERE hospital_id=? AND action='destination_migration_quarantine'", h.ID).Scan(&audits); err != nil || audits != 1 {
		t.Fatal("invalid legacy policy was not audited", err)
	}
}

func TestDestinationPreparedCandidate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "candidate.db")
	key := bytes.Repeat([]byte{7}, 32)
	s, err := OpenStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	h := legacyDestination(t, s, "11447", "https://erp.example")
	s.Close()
	if err = PrepareDestinationDatabase(context.Background(), path, bytes.Repeat([]byte{8}, 32), []string{"11447=https://erp.example"}); err == nil {
		t.Fatal("wrong candidate key accepted")
	}
	if err = PrepareDestinationDatabase(context.Background(), path, key, []string{"11447=https://erp.example"}); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(path + "-wal"); err == nil && info.Size() != 0 {
		t.Fatal("prepared candidate retained nonempty WAL")
	}
	s, err = OpenStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	h, err = s.hospital(context.Background(), "id", h.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.verifyDestinationProof(h); err != nil {
		t.Fatal("candidate proof invalid", err)
	}
	missing := filepath.Join(t.TempDir(), "missing.db")
	if err = PrepareDestinationDatabase(context.Background(), missing, key, nil); err == nil {
		t.Fatal("candidate helper created missing DB")
	}
}

func TestDestinationPreparedCandidateFromPreMetadataSchema(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old-archive-candidate.db")
	key := bytes.Repeat([]byte{7}, 32)
	s, err := OpenStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	h := legacyDestination(t, s, "11447", "https://erp.example")
	// Recreate a supported archive from before the optional date metadata.
	for _, column := range []string{"start_date", "expiry_date"} {
		if _, err := s.db.Exec("ALTER TABLE hospitals DROP COLUMN " + column); err != nil {
			s.Close()
			t.Fatal(err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if err := PrepareDestinationDatabase(context.Background(), path, key, []string{"11447=https://erp.example"}); err != nil {
		t.Fatal("supported pre-metadata archive cannot prepare", err)
	}
	s, err = OpenStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	current, err := s.hospital(context.Background(), "id", h.ID)
	if err != nil || current.StartDate != "" || current.ExpiryDate != "" || !current.Enabled || !bytes.Equal(current.key, h.key) {
		t.Fatal("candidate metadata upgrade changed trusted hospital", err)
	}
	if _, err := s.verifyDestinationProof(current); err != nil {
		t.Fatal("pre-metadata archive proof invalid", err)
	}
}
