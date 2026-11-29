package bootstrap

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"erp-platform/gateway/internal/backup"
)

// prepareDestinationCandidate never opens the archive capture writable. The
// migration hook receives only a private copy and cannot affect the live DB.
func (s *backupService) prepareDestinationCandidate(ctx context.Context, stage, source string, key []byte, legacy []string) (string, string, error) {
	candidate := filepath.Join(stage, "candidate.db")
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		if err := os.Remove(candidate + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			return "", "", err
		}
	}
	complete := false
	defer func() {
		if !complete {
			for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
				_ = os.Remove(candidate + suffix)
			}
		}
	}()
	if err := copyBackupFile(source, candidate); err != nil {
		return "", "", err
	}
	if prepare := s.m.options.PrepareDestinationDatabase; prepare != nil {
		if err := prepare(ctx, candidate, append([]byte(nil), key...), cloneStrings(legacy)); err != nil {
			return "", "", err
		}
	}
	if err := backup.VerifySQLite(ctx, candidate); err != nil {
		return "", "", err
	}
	if err := CheckDatabaseKey(candidate, key); err != nil {
		return "", "", err
	}
	if err := ctx.Err(); err != nil {
		return "", "", err
	}
	// A candidate must be a self-contained SQLite file, never dependent on an
	// unsealed WAL that could be lost or replaced independently at cutover.
	for _, suffix := range []string{"-wal", "-journal"} {
		if info, err := os.Stat(candidate + suffix); err == nil && info.Size() != 0 {
			return "", "", errors.New("restore candidate contains uncheckpointed database changes")
		} else if err != nil && !errors.Is(err, os.ErrNotExist) {
			return "", "", err
		}
	}
	digest, err := fileDigest(candidate)
	if err != nil {
		return "", "", err
	}
	complete = true
	return candidate, digest, nil
}

func verifyDestinationCandidate(path, want string) error {
	if len(want) != 64 {
		return errors.New("restore candidate has no inspected digest; inspect the backup again")
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return errors.New("restore candidate is missing or is not a regular file")
	}
	got, err := fileDigest(path)
	if err != nil || got != want {
		return errors.New("restore candidate changed after inspection; inspect the backup again")
	}
	return nil
}

func verifyCutoverCandidates(journal cutoverJournal) error {
	for _, entry := range journal.Entries {
		if entry.SHA256 != "" {
			if err := verifyDestinationCandidate(entry.Next, entry.SHA256); err != nil {
				return err
			}
		}
	}
	return nil
}
