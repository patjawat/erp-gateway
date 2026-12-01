# Automatic Proxy Peer Implementation Plan

> **For agentic workers:** Implement in this Codex session using available collaboration tools. Do not create worktrees, install optional execution skills, commit, push or deploy.

**Goal:** Remove mandatory manual Nginx-IP entry by discovering the exact peer ERP sees over the real configured route.

**Architecture:** A narrowly authenticated read-only module diagnostic signs a nonce-bound peer response. Gateway validates it over its existing registered mTLS destination; the existing guide debounces discovery and fills its generated environment fragment.

**Tech Stack:** PHP/Yii module, Go standard-library HTTP/HMAC/netip, Angular/TypeScript, existing standalone PHP and Vitest/Go tests.

**Spec:** `docs/superpowers/specs/2026-12-01-automatic-proxy-peer-design.md`.

## Global Constraints

- Preserve the existing normal CIDR, proxy-secret, Gateway-key, CA/clientAuth/expiry/SPKI checks. Only the exact metadata diagnostic excludes its yet-unknown CIDR prerequisite.
- No new config flag, secret store, learned runtime trust, DB schema/data change, authentication fallback, or retired endpoint.
- Respect existing ERP worktree changes and the `erp/modules/api/` write boundary; direct all temporary test outputs outside ERP source.
- All shell commands through `rtk`. No simulator or live-service mutation.

## Review Focus

- Query aliases, method overrides and non-diagnostic actions must not reach the special authorization path.
- Challenge/HMAC must bind nonce, hospital and exact raw socket peer; mapped IPv6 must retain its address family.
- Saved destination/key and current Gateway identity must scope every request; stale results cannot authorize a changed target.
- Bootstrap with no CIDR must prepare files but never fabricate or clear deployed trust.
- In-flight input changes, retry, destruction and multiple observed peers must remain bounded and preserve the current UI workflow.

### Task 1: ERP read-only diagnostic

**Files:** module-local new `controllers/ProxyPeerController.php`, new security/service helper and tests; minimal `Module.php` dispatch and module-local documentation changes. Preserve existing changes in README/repositories/tests.

**Interface:** `POST /api/proxy-peer`, request `{nonce}`, signed response fields exactly as spec.

- [x] Implement authentication/config projection without calling `ApiServices` before normal configuration is complete. Keep normal guard unchanged.
- [x] Test metadata response and fail-closed business routes, all auth/body/method/alias classes, no storage/DB/session writes.
- [x] Run focused PHP tests with temporary fixture output and lint changed PHP files.

### Task 2: Gateway fixed-path discovery

**Files:** new `backend/internal/gateway/admin_proxy_peer.go`/test and route registration only.

**Interface:** `POST /admin/api/hospitals/proxy-peer`, body `{hospital_code,expected_domain}`, response `{hospital_code,api_url,peer_ip,peer_cidr}`.

- [x] Reuse admin auth/CSRF/management guard, hospital lookup, destination policy and hospitalRequest; generate nonce and verify bounded signed response.
- [x] Keep online/approval and directory capability state unchanged. Reject missing hospital, mismatched domain, wrong proof/nonce/marker/code/peer and stale configuration.
- [x] Run focused Go tests.

### Task 3: Optional CIDR bootstrap generation

**Files:** `frontend/src/app/pages/management/erp-api-install.ts` and spec only.

- [x] Permit an empty CIDR for preparation, continue rejecting invalid nonempty values. Omit the env assignment until detected; include an actionable comment and check instructions.
- [x] Retain all script/secret/file-preservation behavior and add tests for empty versus detected trusted ranges.
- [x] Run focused generator tests with temporary files only.

### Task 4: Automatic guide integration

**Files:** install guide component/template/spec, affected existing guide tests, `deploy/gateway/ERP_API_SETUP.md` and new module-local diagnostic guide.

- [x] Replace mandatory manual CIDR with readonly discovery output and retry. Auto-detect after bounded debounce, one request at a time, using existing hospital code/domain and authenticated API.
- [x] Invalidate results on target/config/identity/session changes; ignore stale/destroyed responses; collect at most32 distinct verified peers per configuration.
- [x] Explain file preparation and live-route prerequisites. Keep bootstrap script available when discovery cannot yet run.
- [x] Run focused/full frontend tests, type/template checks and UI light/dark/narrow verification.

### Task 5: Review and completion

- [x] Independently review the security exception, wire contract and UI lifecycle. Resolve material findings and repeat only affected checks.
- [x] Verify changed-path boundaries, current tests and `git diff --check` for Gateway and the changed module files. Report that the new module image/route needs deployment before real-server detection works.


## Verification record

- Frontend full suite: `rtk npm test -- --maxWorkers=2` —21 files,296 tests passed. The multiprocess preservation test has its own bounded15-second timeout; no global timeout or production behavior changed.
- Gateway: `rtk go test ./internal/gateway -run 'ProxyPeer|Certificate|ClientTrust' -count=1` —59 tests/subcases passed.
- ERP: `rtk php erp/vendor/bin/phpunit --configuration erp/modules/api/tests/phpunit.xml --do-not-cache-result --filter 'ProxyPeer|ModuleBoundary|GatewayGuard|TrustedProxyGatewayIdentityVerifier|TlsGatewayIdentityVerifier|ApiConfig'` —134 tests,308 assertions passed. Lint passed the six changed/new PHP source and fixture files.
- TypeScript no-emit check passed. Actual Angular dev preview compiled successfully using a synthetic API/certificate fixture only.
- Live UI checks: unavailable-route response retained bootstrap script; changing only the hospital code automatically filled readonly172.18.0.1/32 and its generated env assignment. Mobile dark390px document width remained390px. Desktop light/mobile dark/crop screenshots saved under ignored `.impeccable/review/auto-peer-*.jpg`.
- Mechanical UI detector returned no findings. Fresh independent security review found no material issues; fresh independent frontend finish review disposition:ship.
- Gateway diff check and scoped ERP module diff check passed. Pre-existing ERP README/repository/attendance changes were preserved.
- Preview services stopped and synthetic certificate fixture removed. No live deployment, ERP image build, migration, commit or push performed for this change. Real-server detection needs both the updated Gateway and ERP module route deployed and their existing Nginx/auth configuration loaded.
