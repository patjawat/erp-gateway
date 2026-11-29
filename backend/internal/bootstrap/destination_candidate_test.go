package bootstrap

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"erp-platform/gateway/internal/gateway"
)

func destinationCandidateSource(t *testing.T) (string, []byte) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "source.db")
	key := bytes.Repeat([]byte{41}, 32)
	store, err := gateway.OpenStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	return path, key
}

func TestDestinationCandidatePreservesCaptureAndRejectsChanges(t *testing.T) {
	s, _ := lifecycleService(t)
	source, key := destinationCandidateSource(t)
	before := mustRead(t, source)
	legacy := []string{"01447=https://legacy.example.org"}
	s.m.options.PrepareDestinationDatabase = func(ctx context.Context, path string, gotKey []byte, gotLegacy []string) error {
		if path == source || path == s.m.options.DatabasePath || !bytes.Equal(key, gotKey) || !reflect.DeepEqual(legacy, gotLegacy) {
			t.Fatal("migration did not receive an isolated candidate and matching evidence")
		}
		return gateway.PrepareDestinationDatabase(ctx, path, gotKey, gotLegacy)
	}
	candidate, digest, err := s.prepareDestinationCandidate(context.Background(), t.TempDir(), source, key, legacy)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, mustRead(t, source)) {
		t.Fatal("archive source changed during destination migration")
	}
	if err := verifyDestinationCandidate(candidate, digest); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", candidate)
	if err != nil {
		t.Fatal(err)
	}
	var proofColumns int
	if err := db.QueryRow("SELECT count(*) FROM pragma_table_info('hospitals') WHERE name='destination_proof'").Scan(&proofColumns); err != nil || proofColumns != 1 {
		t.Fatal("candidate was not migrated", proofColumns, err)
	}
	if _, err := db.Exec("INSERT INTO audit(hospital_id,hospital_code,action,reason,created_at) VALUES('test','01447','changed','test',1)"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if err := verifyDestinationCandidate(candidate, digest); err == nil {
		t.Fatal("changed candidate passed its sealed inspection hash")
	}
	if err := verifyDestinationCandidate(source, ""); err == nil {
		t.Fatal("inspection without candidate hash was silently trusted")
	}
}

func TestDestinationCandidateFailureLeavesSourceAndLiveDatabaseUntouched(t *testing.T) {
	for _, fail := range []string{"migration", "wrong-key", "cancelled"} {
		t.Run(fail, func(t *testing.T) {
			s, _ := lifecycleService(t)
			source, key := destinationCandidateSource(t)
			beforeSource, beforeLive := mustRead(t, source), mustRead(t, s.m.options.DatabasePath)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			s.m.options.PrepareDestinationDatabase = func(ctx context.Context, path string, key []byte, legacy []string) error {
				if fail == "cancelled" {
					cancel()
					return nil
				}
				if fail == "migration" {
					_ = os.WriteFile(path, []byte("incomplete migration"), 0600)
					return errors.New("synthetic migration failure")
				}
				return nil
			}
			if fail == "wrong-key" {
				key = bytes.Repeat([]byte{99}, 32)
			}
			stage := t.TempDir()
			if _, _, err := s.prepareDestinationCandidate(ctx, stage, source, key, nil); err == nil {
				t.Fatal("failed candidate preparation succeeded")
			}
			if !bytes.Equal(beforeSource, mustRead(t, source)) || !bytes.Equal(beforeLive, mustRead(t, s.m.options.DatabasePath)) || exists(filepath.Join(stage, "candidate.db")) {
				t.Fatal("failed candidate damaged source/live data or leaked the candidate")
			}
		})
	}
}

// Exercise the same activation/journal path as an unpacked old archive, using
// synthetic files so this safety rehearsal does not require an external restic.
func destinationRestoreInspection(t *testing.T, s *backupService) (resultInspection, string) {
	t.Helper()
	id := backupID()
	stage := filepath.Join(s.root, "staging", id)
	capture := filepath.Join(stage, "capture")
	if err := os.MkdirAll(capture, 0700); err != nil {
		t.Fatal(err)
	}
	source, key := destinationCandidateSource(t)
	if err := copyBackupFile(source, filepath.Join(capture, "gateway.db")); err != nil {
		t.Fatal(err)
	}
	in := testInput(t)
	cfg, err := passwordConfig(in.AdminUsername, in.AdminPassword)
	if err != nil {
		t.Fatal(err)
	}
	cfg.PublicURL = in.PublicURL
	payload := RecoveryPayload{Version: 1, Config: cfg, EncryptionKey: base64.StdEncoding.EncodeToString(key), ClientCertificatePEM: in.ClientCertificatePEM, ClientPrivateKeyPEM: in.ClientPrivateKeyPEM}
	settings := s.state
	settings.Dataset = backupID()
	for name, value := range map[string]any{"config.json": payload, "backup-settings.json": settings} {
		body, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(capture, name), body, 0600); err != nil {
			t.Fatal(err)
		}
	}
	manifest := captureManifest{Version: 1, Schema: "gateway-full-v1", Dataset: settings.Dataset, CaptureID: backupID(), Files: map[string]string{}}
	for _, name := range []string{"gateway.db", "config.json", "backup-settings.json"} {
		digest, err := fileDigest(filepath.Join(capture, name))
		if err != nil {
			t.Fatal(err)
		}
		manifest.Files[name] = digest
	}
	s.m.options.PrepareDestinationDatabase = gateway.PrepareDestinationDatabase
	_, digest, err := s.prepareDestinationCandidate(context.Background(), stage, filepath.Join(capture, "gateway.db"), key, nil)
	if err != nil {
		t.Fatal(err)
	}
	inspection := resultInspection{Result: restoreInspection{ID: id, Ready: true}, Manifest: manifest, Payload: payload, Settings: settings, CandidateHash: digest}
	if err := s.saveSealed(filepath.Join(stage, "inspection.enc"), inspection); err != nil {
		t.Fatal(err)
	}
	return inspection, capture
}

func TestDestinationRestoreCandidateActivationAndRollback(t *testing.T) {
	for _, mode := range []string{"success", "tampered", "build-failure"} {
		t.Run(mode, func(t *testing.T) {
			s, _ := lifecycleService(t)
			beforeLive := mustRead(t, s.m.options.DatabasePath)
			inspection, capture := destinationRestoreInspection(t, s)
			if err := verifyCaptureFiles(capture, inspection.Manifest); err != nil {
				t.Fatal("candidate migration broke original archive manifest", err)
			}
			s.m.options.Build = dummyRuntime
			if mode == "build-failure" {
				s.m.options.Build = func(RuntimeConfig, []byte) (Runtime, error) {
					return Runtime{}, errors.New("synthetic runtime failure")
				}
			}
			if mode == "tampered" {
				if err := os.WriteFile(filepath.Join(s.root, "staging", inspection.Result.ID, "candidate.db"), []byte("tampered"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			err := s.activateRestore(context.Background(), inspection.Result.ID, "", true)
			if mode == "success" {
				if err != nil || s.m.current == nil || s.m.fenced {
					t.Fatal("valid candidate did not activate", err)
				}
				var journal cutoverJournal
				if err := readBackupJSON(journalPath(s.m.options.Directory), &journal, 1<<20); err != nil || journal.Entries[0].SHA256 != inspection.CandidateHash || journal.Phase != "active" {
					t.Fatal("candidate digest was not bound to durable activation", err)
				}
			} else {
				if err == nil || !bytes.Equal(beforeLive, mustRead(t, s.m.options.DatabasePath)) || s.m.fenced {
					t.Fatal("rejected activation changed live data or retained a restore fence", err)
				}
				if err := verifyCaptureFiles(capture, inspection.Manifest); err != nil {
					t.Fatal("failed activation modified the original capture", err)
				}
			}
		})
	}
}
