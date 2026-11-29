package bootstrap

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func setupPolicyBody(t *testing.T, in Input, private any, include bool) map[string]any {
	t.Helper()
	raw, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	var body map[string]any
	if err = json.Unmarshal(raw, &body); err != nil {
		t.Fatal(err)
	}
	delete(body, "private_upstream_cidrs")
	if include {
		body["private_upstream_cidrs"] = private
	}
	return body
}

func TestSetupOmittedPrivatePolicyUsesDefaultsWithoutExposingThem(t *testing.T) {
	for _, defaults := range [][]string{nil, {"10.20.30.40/32"}} {
		for _, includeNull := range []bool{false, true} {
			t.Run(strings.Join(defaults, ",")+map[bool]string{false: "/omitted", true: "/null"}[includeNull], func(t *testing.T) {
				m := managerForTest(t, dummyRuntime)
				m.options.ValidatePolicy = testSettingsPolicy
				m.options.PrivateUpstreamCIDRs = cloneStrings(defaults)
				cookie, csrf := setupSessionForTest(t, m)
				body := setupPolicyBody(t, testInput(t), nil, includeNull)
				for _, action := range []string{"validate", "activate"} {
					w := request(t, m, "/setup/api/"+action, body, cookie, csrf)
					if w.Code != 200 {
						t.Fatal(action, w.Code, w.Body.String())
					}
					if len(defaults) != 0 && strings.Contains(w.Body.String(), defaults[0]) {
						t.Fatal("setup response exposed private network policy")
					}
				}
				cfg, _, err := LoadRuntime(m.options.Directory)
				if err != nil || !reflect.DeepEqual(cfg.PrivateUpstreamCIDRs, cloneStrings(defaults)) {
					t.Fatal("omitted policy did not retain setup defaults", err)
				}
			})
		}
	}
}

func TestSetupRecoveryPreservesStoredPrivatePolicyAndExplicitEmptyClears(t *testing.T) {
	for _, explicitEmpty := range []bool{false, true} {
		t.Run(map[bool]string{false: "omitted", true: "explicit-empty"}[explicitEmpty], func(t *testing.T) {
			m := activeSettingsManager(t)
			settings, err := m.Settings()
			if err != nil {
				t.Fatal(err)
			}
			settings.PrivateUpstreamCIDRs = []string{"10.20.30.40/32"}
			if err = m.ApplySettings(context.Background(), settings); err != nil {
				t.Fatal(err)
			}
			previous, key, err := LoadRuntime(m.options.Directory)
			if err != nil {
				t.Fatal(err)
			}
			m.Close()
			// Recovery must retain public policy even when identity paths are missing.
			if err = os.Remove(previous.ClientCertFile); err != nil {
				t.Fatal(err)
			}
			options := m.options
			options.PrivateUpstreamCIDRs = []string{"10.99.99.99/32"}
			recovery, err := New(options)
			if err != nil {
				t.Fatal(err)
			}
			defer recovery.Close()
			if recovery.state != "recovery" || recovery.config.Version != 0 {
				t.Fatal("fixture did not enter identity recovery")
			}
			cookie, csrf := setupSessionForTest(t, recovery)
			body := setupPolicyBody(t, testInput(t), []string{}, explicitEmpty)
			for _, action := range []string{"validate", "activate"} {
				if w := request(t, recovery, "/setup/api/"+action, body, cookie, csrf); w.Code != 200 {
					t.Fatal(action, w.Code, w.Body.String())
				}
			}
			after, afterKey, err := LoadRuntime(recovery.options.Directory)
			wanted := previous.PrivateUpstreamCIDRs
			if explicitEmpty {
				wanted = []string{}
			}
			if err != nil || !reflect.DeepEqual(after.PrivateUpstreamCIDRs, wanted) || !bytes.Equal(key, afterKey) {
				t.Fatal("recovery changed preserved policy or encryption key", err)
			}
		})
	}
}

func TestSetupExplicitEmptyPrivatePolicyOverridesDefaults(t *testing.T) {
	m := managerForTest(t, dummyRuntime)
	m.options.ValidatePolicy = testSettingsPolicy
	m.options.PrivateUpstreamCIDRs = []string{"10.20.30.40/32"}
	cookie, csrf := setupSessionForTest(t, m)
	body := setupPolicyBody(t, testInput(t), []string{}, true)
	if w := request(t, m, "/setup/api/activate", body, cookie, csrf); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if len(m.config.PrivateUpstreamCIDRs) != 0 {
		t.Fatal("explicit empty private policy was replaced with defaults")
	}
}

func TestSetupStoredPolicyWinsOverUnusedInvalidDefaults(t *testing.T) {
	m := activeSettingsManager(t)
	settings, err := m.Settings()
	if err != nil {
		t.Fatal(err)
	}
	settings.PrivateUpstreamCIDRs = []string{"10.20.30.40/32"}
	if err = m.ApplySettings(context.Background(), settings); err != nil {
		t.Fatal(err)
	}
	m.Close()
	options := m.options
	options.PrivateUpstreamCIDRs = []string{"invalid-unused-default"}
	active, err := New(options)
	if err != nil {
		t.Fatal("unused initial network policy blocked healthy persisted runtime", err)
	}
	defer active.Close()
	if active.current == nil || !reflect.DeepEqual(active.config.PrivateUpstreamCIDRs, settings.PrivateUpstreamCIDRs) {
		t.Fatal("persisted network policy lost precedence")
	}
	preserved, err := setupPrivatePolicy(options.Directory, options.PrivateUpstreamCIDRs, options.ValidatePolicy)
	if err != nil || !reflect.DeepEqual(preserved, settings.PrivateUpstreamCIDRs) {
		t.Fatal("recovery policy did not prefer stored settings over unused defaults", err)
	}
}

func TestSetupOmittedPrivatePolicyFailsClosedOnInvalidSavedPolicy(t *testing.T) {
	for _, kind := range []string{"json", "version", "type", "cidr", "oversize", "symlink"} {
		t.Run(kind, func(t *testing.T) {
			m := managerForTest(t, dummyRuntime)
			m.options.ValidatePolicy = testSettingsPolicy
			name := filepath.Join(m.options.Directory, "runtime.json")
			body := []byte(`{"version":1,"private_upstream_cidrs":["10.20.30.40/32"]}`)
			switch kind {
			case "json":
				body = []byte(`{"version":1,"private_upstream_cidrs":["10.20.30.40/32"]`)
			case "version":
				body = []byte(`{"version":2,"private_upstream_cidrs":[]}`)
			case "type":
				body = []byte(`{"version":1,"private_upstream_cidrs":"10.20.30.40/32"}`)
			case "cidr":
				body = []byte(`{"version":1,"private_upstream_cidrs":["0.0.0.0/0"]}`)
			case "oversize":
				body = bytes.Repeat([]byte{' '}, (1<<20)+1)
			}
			if kind == "symlink" {
				target := filepath.Join(t.TempDir(), "untrusted-policy.json")
				if err := os.WriteFile(target, body, 0600); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(target, name); err != nil {
					t.Fatal(err)
				}
			} else if err := os.WriteFile(name, body, 0600); err != nil {
				t.Fatal(err)
			}
			cookie, csrf := setupSessionForTest(t, m)
			in := testInput(t)
			for _, action := range []string{"validate", "activate"} {
				w := request(t, m, "/setup/api/"+action, setupPolicyBody(t, in, nil, false), cookie, csrf)
				if w.Code != 409 || !strings.Contains(w.Body.String(), "NETWORK_POLICY_RECOVERY_REQUIRED") {
					t.Fatal("invalid saved network policy was silently replaced", action, w.Code)
				}
				if strings.Contains(w.Body.String(), "10.20.30.40") || strings.Contains(w.Body.String(), in.ClientPrivateKeyPEM) {
					t.Fatal("network policy error exposed stored/input data")
				}
			}
			after, err := os.ReadFile(name)
			if err != nil || !bytes.Equal(body, after) || exists(filepath.Join(m.options.Directory, "encryption.key")) {
				t.Fatal("failed policy preservation mutated existing files", err)
			}
		})
	}
}
