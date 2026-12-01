# Copyable ERP API Install Implementation Plan

> **For agentic workers:** Use the current Codex session and available collaboration tools task-by-task. Optional superpowers execution skills are not installed; do not install them, create worktrees, or commit.

**Goal:** Let administrators copy a script from Gateway and create validated installation files directly on each destination server.

**Architecture:** Extend the existing authenticated certificates response with verified public trust data. A pure TypeScript generator combines that data with existing Nginx configuration and installation inputs; an existing-style guide component exposes scripts and deployment fragments without handling actual secrets.

**Tech Stack:** Go standard-library X.509, Angular 22, TypeScript, Vitest, POSIX shell/OpenSSL.

**Spec:** `docs/superpowers/specs/2026-12-01-copyable-erp-api-install-design.md` (approved direction and six installation requirements from the conversation).

## Global Constraints

- Work in the current Gateway checkout; retain earlier uncommitted guide edits.
- All shell commands run through `rtk`; prefix command segments independently.
- Do not modify any ERP path, live deployment, database, or simulator. No Git commits, pushes, package installations or whole-ERP builds.
- Reuse existing configuration and API routes. No readiness flags, browser secret generation/storage, duplicate Compose `api` config sources, or legacy fallback.
- Scripts never overwrite live config, reload/restart, install dependencies, or print secrets.

## Review Focus

- Existing/incomplete private files and failures during publication must not rotate or mismatch secrets.
- Symlinks, shell-active strings, and newlines must not redirect writes or execute code.
- CA/leaf/SPKI must belong to the active verified identity; absent/stale identity cannot enable copy.
- Separate machines must share one supplied proxy secret and protect the backend transport.
- Light/dark narrow layouts, invalid fields, stale clipboard output, and existing Compose templates must retain the current workflow.

### Task 1: Verified public certificate material

**Files:** `backend/internal/gateway/admin_certificates.go`, certificate tests, optionally a focused new public-trust Go file.

**Interface:** Add `client_trust` to the existing certificates response: `{status, message, ca_pem?, client_pem?, intermediates_pem?, ca_fingerprint?}`. `status=ready` requires a current valid client-auth leaf chain through its included self-signed root; return no PEM on unavailable state. Existing `gateway.fingerprint` remains the SPKI source.

- [x] Test valid chain, missing chain, expired/wrong-purpose/bad-signature chain, authentication and absence of private data.
- [x] Implement bounded public trust extraction without exporting keys or changing import/identity behavior.
- [x] Run `rtk go test ./internal/gateway -run 'Certificate|ClientTrust'` from `backend`.

### Task 2: Script and transport generators

**Files:** new `frontend/src/app/pages/management/erp-api-install.ts` and spec; existing `erp-api-config.ts` and spec.

**Interfaces:** Export `ErpApiInstallDraft`, `defaultErpApiInstallDraft()`, `GatewayClientTrust`, and `buildErpApiInstall(config, draft, trust, fingerprint)` returning `{errors, script, env, compose, checks, target}`. Draft fields: `deployment: host-nginx|compose-api`, `role: combined|erp|nginx`, `hospitalCode`, `trustedProxyCidrs`, `erpCaPath`. Extend existing config draft with optional HTTPS backend settings using exact types agreed with UI implementer.

- [x] Test temporary real execution and adversarial input classes from Review Focus, preserving existing Nginx generator tests.
- [x] Implement local secret generation for combined mode, terminal-supplied matching secret for separate roles, public CA validation/publishing, no-clobber candidates, environment/Compose fragments, and checks.
- [x] Implement upstream HTTPS verification; preserve HTTP behavior for local/trusted-network endpoints and document the tunnel case.
- [x] Run focused Vitest tests with generated-script execution only in temporary directories; no real host services.

### Task 3: Guide integration and documentation

**Files:** new install guide component/template/spec; existing `erp-api-config-guide.component.ts/html/spec.ts`, `management.models.ts`; `deploy/gateway/ERP_API_SETUP.md`.

- [x] Consume public trust using the existing certificate request and clear it while refreshing or after session/identity changes.
- [x] Add labeled installation controls, target-specific readonly scripts, copy fallback and validation, inheriting existing design/theme tokens. Keep actual secrets out of inputs/storage.
- [x] Replace the Mac/SCP-first guide text with direct-server instructions; retain the helper as an alternative and explain existing Compose `api` behavior.
- [x] Run focused integration tests, inspect rendered light/dark desktop/narrow states and mechanical design checks.

### Task 4: Final verification and review

- [x] Run affected Go/frontend tests and `rtk git diff --check`; inspect every result.
- [x] Have a fresh agent review security/correctness and the rendered change, resolve material findings, then rerun only affected checks.
- [x] Check the six approved requirements against the final implementation and report verified behavior and any deployment limitations. Do not claim live-server validation or deploy.


## Verification record

- Frontend: `rtk npm test` — 21 files, 288 tests passed.
- Backend: `rtk go test ./internal/gateway -run 'Certificate|ClientTrust' -count=1` — 19 passed.
- TypeScript: `rtk proxy npx tsc --noEmit -p tsconfig.app.json` — passed.
- Actual Angular development preview compiled and was exercised using synthetic certificate/session fixtures only. Verified live copy feedback, HTTPS prerequisites, light desktop and 390px dark layout; document width remained 390px.
- Generated scripts executed only in temporary directories with synthetic certificates, including hidden terminal input and concurrent publication.
- Independent security review findings about publication races, existing `.env` secrets, path containment and blank template values were resolved and covered by tests.
- Independent frontend finish review: ship; screenshots in ignored `.impeccable/review/` inspected. Mechanical UI detector returned no findings.
- Documentation shell blocks parse; `rtk git diff --check` passed.
- The preview services were stopped. No live server, database, ERP image, simulator, commit or deployment was changed. Real remote HTTPS/tunnel and production installation remain deployment verification, not claims of this source change.
