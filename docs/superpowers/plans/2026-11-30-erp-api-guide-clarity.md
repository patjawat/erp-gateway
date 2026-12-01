# ERP API Guide Clarity Implementation Plan

**Goal:** Explain all seven ERP connection settings in actionable Thai and let administrators copy the current Gateway client SPKI directly from the guide.

**Architecture:** Reuse the authenticated `GatewayApi.get<CertificatesResponse>("certificates")` endpoint and its active `gateway.fingerprint`. Keep the Nginx generator, connection checks and approval flow unchanged. Update the on-screen guide and deployment document together.

**Tech Stack:** Angular signals, existing Gateway admin API, Vitest.

**Spec:** User instructions in this chat: summarize before editing, then complete the consolidated update without another approval; show and copy the current SPKI; clarify the ERP trusted proxy setting.

## Constraints

- No new endpoint, dependency, config flag, real secret generation or deployment.
- Preserve existing generator and clipboard fallback; never use a pending CSR as the active certificate.
- Distinguish host Nginx from the existing erp-production `api` profile so setup steps are not duplicated.
- Reuse existing secrets; do not rotate them during a documentation update.

## Tasks and verification

- [x] Expand `frontend/src/app/pages/management/erp-api-config-guide.component.html` and `deploy/gateway/ERP_API_SETUP.md`: purpose, source, exact destination and matching counterpart for all seven values, independent secret creation, public CA/container paths, real proxy peer, environment reload and existing Test/Approve flow.
- [x] Extend `erp-api-config-guide.component.ts` to load the active SPKI, display loading/error/retry/empty states, block stale copies and ignore late responses after destruction. Add only local layout styles needed for longer content and narrow screens.
- [x] Extend `erp-api-config-guide.spec.ts` to verify active versus pending certificate, exact clipboard content/manual fallback, refresh failure/retry, single request and late-response handling. Keep existing guide tests passing.
- [x] Run frontend tests, build embedded admin UI, inspect wide/narrow and light/dark rendering with synthetic API data, and review the diff independently.

## Review focus

- Active certificate missing or malformed: no usable copy value; recovery points to Certificates.
- Refresh failure: an old pin cannot look current or remain copyable.
- Clipboard unavailable: select the complete current 64-character value for manual copy.
- Navigation/logout during request: late results do not repopulate an inactive guide.
- Deployment modes: the api profile consumes one proxy secret from ERP `.env`; host Nginx requires its matching include, without making users perform both methods.

Commit, push and deploy remain outside this task.

## Verification evidence

- `rtk npm test` in `gateway/frontend`: 264 tests passed across 19 files; guide tests 19/19.
- `rtk proxy bash deploy/gateway/build-admin-ui.sh`: Angular production build and embedded asset staging passed.
- Synthetic loopback preview: current pin displayed; Copy SPKI followed by pasting into the test form produced exactly the expected 64 characters; simulated HTTP 503 cleared the old pin and disabled copy; retry restored it.
- Reviewed at 320px and 1280px, in light/dark themes. At 320px document width equaled viewport width and changed guide text/controls had no horizontal overflow. Temporary viewport override reset.
- Independent facts review resolved the host443/profile11448 URL distinction and single-source proxy-secret instructions.
- Screenshots and fixture are under workspace `output/gateway-erp-api-guide-20261130/`. These contain synthetic values only; no live `.env`, certificate identity or secret was changed.
