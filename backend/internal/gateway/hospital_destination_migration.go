package gateway

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

const legacyHospitalColumns = "id,code,name,province,api_url,gateway_key,approval_status,enabled,connection_status,checked_at,created_at,start_date,expiry_date"

func scanLegacyHospital(row scanner) (Hospital, error) {
	var h Hospital
	err := row.Scan(&h.ID, &h.Code, &h.Name, &h.Province, &h.APIURL, &h.key, &h.ApprovalStatus, &h.Enabled, &h.ConnectionStatus, &h.CheckedAt, &h.CreatedAt, &h.StartDate, &h.ExpiryDate)
	return h, err
}

func (s *Store) migrateHospitalDestinations(ctx context.Context, legacy []string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var present int
	if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM pragma_table_info('hospitals') WHERE name='destination_proof'").Scan(&present); err != nil {
		return err
	}
	if present != 0 {
		return tx.Commit()
	}
	policy, err := newUpstreamPolicy(legacy, nil, false)
	if err != nil {
		// A malformed deprecated map provides no trustworthy destination matches.
		// Finish the upgrade with quarantined rows so Admin can correct them.
		policy, _ = newUpstreamPolicy(nil, nil, false)
	}
	if _, err = tx.ExecContext(ctx, "ALTER TABLE hospitals ADD COLUMN destination_proof BLOB"); err != nil {
		return err
	}
	last := ""
	for {
		rows, err := tx.QueryContext(ctx, "SELECT "+legacyHospitalColumns+" FROM hospitals WHERE id>? ORDER BY id LIMIT 100", last)
		if err != nil {
			return err
		}
		batch := []Hospital{}
		for rows.Next() {
			h, scanErr := scanLegacyHospital(rows)
			if scanErr != nil {
				rows.Close()
				return scanErr
			}
			batch = append(batch, h)
		}
		rowErr := rows.Err()
		rows.Close()
		if rowErr != nil {
			return rowErr
		}
		if len(batch) == 0 {
			break
		}
		for _, h := range batch {
			_, matchErr := policy.approvedURL(h.Code, h.APIURL)
			key, keyErr := s.decrypt("hospital:"+h.ID, h.key)
			var proof []byte
			if matchErr == nil && keyErr == nil && len(key) >= 32 && len(key) <= 512 && !strings.ContainsAny(key, "\r\n") {
				proof, err = s.sealDestinationProof(h)
				if err != nil && !errors.Is(err, errDestinationProof) {
					return err
				}
			} else {
				err = errDestinationProof
			}
			if err == nil {
				if _, err = tx.ExecContext(ctx, "UPDATE hospitals SET destination_proof=? WHERE id=?", proof, h.ID); err != nil {
					return err
				}
			} else {
				if _, err = tx.ExecContext(ctx, "UPDATE hospitals SET approval_status='pending',enabled=0,connection_status='unknown',checked_at=NULL,destination_proof=NULL WHERE id=?", h.ID); err != nil {
					return err
				}
				if _, err = tx.ExecContext(ctx, "UPDATE sessions SET revoked=1,erp_token=X'' WHERE hospital_id=?", h.ID); err != nil {
					return err
				}
				if _, err = tx.ExecContext(ctx, "INSERT INTO audit(hospital_id,hospital_code,action,reason,created_at) VALUES(?,?, 'destination_migration_quarantine','Legacy destination was not bound to trusted configuration; confirm URL and re-enter key',strftime('%s','now'))", h.ID, h.Code); err != nil {
					return err
				}
			}
			last = h.ID
		}
	}
	return tx.Commit()
}

// PrepareDestinationDatabase operates only on a separately staged, validated
// candidate. It never creates a database or initializes/replaces its key check.
func PrepareDestinationDatabase(ctx context.Context, databasePath string, key []byte, legacy []string) error {
	info, err := os.Lstat(databasePath)
	if err != nil || !filepath.IsAbs(databasePath) || !info.Mode().IsRegular() || len(key) != 32 {
		return errors.New("invalid destination database candidate")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	db, err := sql.Open("sqlite", databasePath)
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	store := &Store{db: db, aead: aead}
	var check []byte
	if err = db.QueryRowContext(ctx, "SELECT value FROM secrets_check WHERE id=1").Scan(&check); err != nil {
		return errors.New("cannot verify candidate database key")
	}
	plain, err := store.decrypt("store-check", check)
	if err != nil || plain != "erp-platform-gateway" {
		return errors.New("cannot verify candidate database key")
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	// Old supported archives can predate the optional hospital date fields.
	// Apply the same prerequisite as OpenStore, only on this isolated candidate.
	if err = store.migrateHospitalMetadata(); err != nil {
		return err
	}
	if err = store.migrateHospitalDestinations(ctx, legacy); err != nil {
		return err
	}
	var busy, log, checkpointed int
	if err = db.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &log, &checkpointed); err != nil || busy != 0 {
		return errors.New("cannot checkpoint candidate destination database")
	}
	return db.Close()
}
