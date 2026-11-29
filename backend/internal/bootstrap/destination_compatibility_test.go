package bootstrap

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestDestinationLegacyFieldsAreBoundedDecodeOnly(t *testing.T) {
	m := activeSettingsManager(t)
	// Simulate an older config whose map is still needed for its first DB upgrade.
	legacy := []string{"01447=https://retained.example.org"}
	m.config.ApprovedUpstreams = cloneStrings(legacy)
	if err := persistJSON(filepath.Join(m.options.Directory, "runtime.json"), m.config); err != nil {
		t.Fatal(err)
	}
	before, key, err := LoadRuntime(m.options.Directory)
	if err != nil {
		t.Fatal(err)
	}
	settings, err := m.Settings()
	if err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(settings)
	if strings.Contains(string(body), "approved_upstreams") {
		t.Fatal("deprecated global list exposed as editable settings")
	}
	settings.ApprovedUpstreams = []string{"stale malformed legacy value"}
	settings.PublicURL = "https://changed.example.org"
	m.options.ValidatePolicy = func(entries, networks []string) error {
		if len(entries) != 0 {
			t.Fatal("deprecated destinations reached live policy validation")
		}
		return testSettingsPolicy(nil, networks)
	}
	if err := m.ApplySettings(context.Background(), settings); err != nil {
		t.Fatal(err)
	}
	after, afterKey, err := LoadRuntime(m.options.Directory)
	if err != nil || !reflect.DeepEqual(after.ApprovedUpstreams, legacy) || !bytes.Equal(key, afterKey) || before.PasswordHash != after.PasswordHash {
		t.Fatal("settings modified migration evidence, key or identity", err)
	}
	settings.ApprovedUpstreams = []string{strings.Repeat("x", 4097)}
	if err := m.ApplySettings(context.Background(), settings); err == nil {
		t.Fatal("unbounded deprecated compatibility field accepted")
	}
}

func TestDestinationSetupIgnoresClientMapAndPreservesSavedMigrationEvidence(t *testing.T) {
	for _, recovering := range []bool{false, true} {
		t.Run(map[bool]string{false: "fresh", true: "recovery"}[recovering], func(t *testing.T) {
			m := managerForTest(t, dummyRuntime)
			m.options.ValidatePolicy = testSettingsPolicy
			legacy := []string(nil)
			if recovering {
				legacy = []string{"01447=https://saved.example.org"}
				if err := persistJSON(filepath.Join(m.options.Directory, "runtime.json"), RuntimeConfig{Version: 1, ApprovedUpstreams: legacy}); err != nil {
					t.Fatal(err)
				}
			}
			cookie, csrf := setupSessionForTest(t, m)
			in := testInput(t)
			in.ApprovedUpstreams = []string{"attacker=https://replacement.example.org"}
			if w := request(t, m, "/setup/api/activate", in, cookie, csrf); w.Code != 200 {
				t.Fatal(w.Code, w.Body.String())
			}
			cfg, _, err := LoadRuntime(m.options.Directory)
			if err != nil || strings.Join(cfg.ApprovedUpstreams, "\n") != strings.Join(legacy, "\n") {
				t.Fatal("setup trusted stale client map or erased saved evidence", err)
			}
		})
	}
}

func TestDestinationRestartAndConfigRecoveryIgnoreObsoleteMap(t *testing.T) {
	m := activeSettingsManager(t)
	cfg := m.config
	cfg.ApprovedUpstreams = []string{"obsolete malformed unused value"}
	if err := persistJSON(filepath.Join(m.options.Directory, "runtime.json"), cfg); err != nil {
		t.Fatal(err)
	}
	options := m.options
	m.Close()
	options.ValidatePolicy = func(entries, networks []string) error {
		if len(entries) != 0 {
			t.Fatal("obsolete map blocked restarted proven registry")
		}
		return testSettingsPolicy(nil, networks)
	}
	restarted, err := New(options)
	if err != nil || restarted.current == nil {
		t.Fatal("obsolete map blocked startup", err)
	}
	defer restarted.Close()
	archive, err := restarted.ExportRecovery(context.Background(), "test-recovery-password-12345")
	if err != nil {
		t.Fatal(err)
	}
	destination := filepath.Join(t.TempDir(), "restored-config")
	if err := RestoreRecovery(context.Background(), archive, "test-recovery-password-12345", destination, options.ValidatePolicy); err != nil {
		t.Fatal("old recovery payload field failed compatibility decoding", err)
	}
	restored, key, err := LoadRuntime(destination)
	if err != nil || !reflect.DeepEqual(restored.ApprovedUpstreams, cfg.ApprovedUpstreams) || !bytes.Equal(key, restarted.key) {
		t.Fatal("config recovery lost legacy evidence or changed key", err)
	}
	if _, err := os.Stat(filepath.Join(destination, "runtime.json")); err != nil {
		t.Fatal(err)
	}
}

func TestDestinationRecoveryWithoutRuntimePreservesLegacyEnvEvidence(t *testing.T) {
	m := managerForTest(t, dummyRuntime)
	key := bytes.Repeat([]byte{37}, 32)
	writeSentinel(t, m.options.DatabasePath, key)
	legacy := []string{"01447=https://existing.example.org"}
	options := m.options
	options.LegacyApprovedUpstreams = cloneStrings(legacy)
	options.ValidatePolicy = testSettingsPolicy
	var built RuntimeConfig
	options.Build = func(cfg RuntimeConfig, gotKey []byte) (Runtime, error) {
		if !bytes.Equal(gotKey, key) {
			t.Fatal("recovery changed the existing database key")
		}
		built = cfg
		return dummyRuntime(cfg, gotKey)
	}
	m.Close()
	recovery, err := New(options)
	if err != nil || recovery.state != "recovery" {
		t.Fatal("old database did not enter identity/setup recovery", err)
	}
	defer recovery.Close()
	// A caller may retain its slice; Manager must own an independent copy.
	options.LegacyApprovedUpstreams[0] = "changed-after-New"
	cookie, csrf := setupSessionForTest(t, recovery)
	in := testInput(t)
	in.EncryptionKey = base64.StdEncoding.EncodeToString(key)
	in.ApprovedUpstreams = []string{"01447=https://stale-browser.example.org"}
	if w := request(t, recovery, "/setup/api/activate", in, cookie, csrf); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if !reflect.DeepEqual(built.ApprovedUpstreams, legacy) {
		t.Fatal("recovery lost env-only first-upgrade evidence", built.ApprovedUpstreams)
	}
	cfg, savedKey, err := LoadRuntime(recovery.options.Directory)
	if err != nil || !reflect.DeepEqual(cfg.ApprovedUpstreams, legacy) || !bytes.Equal(savedKey, key) {
		t.Fatal("recovery did not durably preserve migration evidence and original key", err)
	}
}

func TestDestinationSavedLegacyMapWinsOverEnvDefaults(t *testing.T) {
	for _, saved := range [][]string{nil, {}, {"01447=https://saved.example.org"}} {
		dir := t.TempDir()
		if err := persistJSON(filepath.Join(dir, "runtime.json"), RuntimeConfig{Version: 1, ApprovedUpstreams: saved}); err != nil {
			t.Fatal(err)
		}
		// Unused defaults must neither overwrite an empty saved policy nor fail validation.
		got, err := setupLegacyDestinations(dir, []string{strings.Repeat("x", 4097)})
		if err != nil || strings.Join(got, "\n") != strings.Join(saved, "\n") {
			t.Fatal("environment replaced the stored policy", got, err)
		}
	}
	if _, err := setupLegacyDestinations(t.TempDir(), []string{strings.Repeat("x", 4097)}); err == nil {
		t.Fatal("unbounded env-only migration defaults accepted")
	}
}
