# Hospital Destination Authority Implementation Plan

> **For agentic workers:** ทำทีละ task ใน checkout นี้ ใช้เฉพาะ skills ที่ติดตั้งแล้ว ไม่สร้าง worktree ไม่ commit/push/deploy อัตโนมัติ

**สถานะ:** ผู้ใช้อนุมัติแล้วและลงมือใน checkout นี้ งาน CIDR/ERP API guide/Jenkins เดิมยังคงอยู่ การ commit/push ทำตามคำสั่งผู้ใช้แยกจาก deployment ยังไม่มี deploy หรือ migration บนข้อมูลจริง ดู [ผลตรวจ](2026-11-29-hospital-destination-authority-verification.md)

**Goal:** เอาช่องและข้อบังคับ `approved_upstreams` ออก ให้ทะเบียนหน่วยงานเป็นจุดตั้งค่า URL ครั้งเดียว แล้วใช้ Test/Approve เดิม

**Architecture:** แยก network policy ออกจากสิทธิ์ปลายทาง ใช้ resolver ร่วมที่ตรวจรายการล่าสุดกับหลักฐาน `destination_proof` ซึ่งรับรองด้วย encryption key เดิม แปลงรายการรุ่นเก่าอย่างปลอดภัยใน Gateway SQLite โดยไม่เพิ่ม operator flag หรือแหล่งข้อมูล URL ชุดที่สอง

**Tech Stack:** Go, existing SQLite/AES-GCM, Angular, Vitest/JSDOM, existing embedded UI build

**Spec:** [2026-11-29-hospital-destination-authority-design.md](../specs/2026-11-29-hospital-destination-authority-design.md)

## Global Constraints

- งานนี้เฉพาะ Gateway source/docs/tests; ERP และ Mobile ไม่อยู่ในขอบเขต
- ใช้ `rtk` กับ shell ทุกคำสั่ง; รักษางาน dirty เดิมรวม CIDR, ERP API guide และ Jenkins
- ไม่เพิ่ม flag/config/secret/ขั้นตอนอนุมัติที่ซ้ำกัน ใช้ Test/Approve และ encryption key เดิม
- ผลทดสอบสำหรับ approve/enable ต้องสำเร็จภายใน **5 นาที** และตรงกับข้อมูลปัจจุบัน
- คง HTTPS/mTLS, ทุก-IP DNS validation, direct checked-IP dial, no redirect, no environment proxy และ private IP policy เดิม
- Gateway database migration ในแผนนี้ทดสอบกับ synthetic fixtures ก่อน ห้ามรันกับ DB จริงหรือ deploy อัตโนมัติ
- ไม่สร้าง simulator/emulator หรือ worktree ไม่ติดตั้ง dependencies/skills เพิ่ม ไม่แก้ generated frontend assets ด้วยมือ

## Review Focus

1. Config-only recovery รุ่นเก่ากับ DB ที่ใหม่กว่า: ห้ามปลดสิทธิ์ที่เดิมถูกบล็อกเมื่อยังไม่มีหลักฐานใหม่ (Task 1/2)
2. DB URL/key/proof ถูกแก้หรือสลับข้ามหน่วยงาน: ห้ามส่ง credential หรือ Mobile bearer แม้ใช้ cache (Task 1/2)
3. Admin กำลังทดสอบ/อนุมัติระหว่าง URL/key เปลี่ยนหรือ runtime สลับรุ่น: ปฏิเสธผลที่ค้าง (Task 1/2)
4. Suspended site ต้องทดสอบเพื่อ enable ใหม่ได้ โดยไม่มีสิทธิ์ใช้ business API ระหว่างถูกพัก (Task 1/2)
5. Streaming, upload และ background jobs ต้องผ่านสิทธิ์เดียวกัน ไม่เหลือทางลัดที่ใช้แค่ URL parser (Task 2)

---

### Task 1: หลักฐานปลายทางและ lifecycle ของหน่วยงาน

**Files:**
- Create: `backend/internal/gateway/hospital_destination.go`
- Create: `backend/internal/gateway/hospital_destination_migration.go`
- Create: `backend/internal/gateway/hospital_destination_test.go`
- Create: `backend/internal/gateway/hospital_destination_migration_test.go`
- Modify: `backend/internal/gateway/store.go`, `admin.go`, `management_state.go`
- Test/update: existing hospital/approval/session/management tests in `backend/internal/gateway/`

**Interfaces:**
- `type destinationProof struct` owns authenticated configuration fingerprint, tested snapshot/time/result, approved/enabled state and proof format version; no business fields.
- `func (s *Store) migrateHospitalDestinations(ctx context.Context, legacy []string) error` adds the column AND backfills `destination_proof BLOB` in one transaction after legacy config is available. Do not add the column in `OpenStore` and accidentally skip reconciliation on the column-exists check.
- `func (s *Server) destinationFor(ctx context.Context, snapshot Hospital, probe bool) (Hospital, *url.URL, error)` reloads the saved row through `s.config.Store`, verifies proof and snapshot equality; ordinary use requires approved/enabled and existing date policy. The internal probe argument is never bound from client JSON/query/header.
- `Hospital` carries the proof privately; no proof/key ciphertext is serialized in Admin/Mobile responses.
- Add/Edit, `Store.connection` and `Store.change` update proof and existing row/session/audit state in the same transaction.

- [x] **Step 1:** Add failing tests `TestDestinationProofTampering`, `TestDestinationSnapshotChanged`, `TestDestinationLifecycle`, `TestLegacyDestinationUpgrade`, `TestDestinationUpgradeRollback`.
  - Assertions: tampering with URL/code/key/proof or moving proof to another ID fails before dialing; fresh pending proof permits only probe; recent matching test permits approval; stale test or edit forbids it; suspend blocks ordinary use but permits re-test; matching legacy rows retain existing state; mismatches never gain access; migration failure leaves original rows/schema/key intact.
  - Include missing proof in an already-upgraded DB: reject without silently resealing.
  - Include legacy URL canonicalization: preserve the current `parseUpstreamURL`/`approvedURL` matching of case/trailing slash, explicit port and base path. Do not broaden old matches, including explicit `:443` versus omitted port.
  - Include failed re-test of an active approved site: update test result while preserving its approval/enabled facts; the failed test cannot authorize a later approve/enable.
- [x] **Step 2:** From `gateway/backend`, run `rtk go test ./internal/gateway -run 'Test(Destination|LegacyDestination)' -count=1`; confirm failures correspond to absent new behavior.
- [x] **Step 3:** Implement the interfaces with existing AES-GCM encrypt/decrypt and purpose separation per hospital ID. Verify configured proof before retaining/decrypting an existing key, including before Admin probe. Do not use an unauthenticated SHA as authorization.
  - Initial upgrade backfills only exact code/canonical-URL matches from the legacy policy with decryptable credentials. Conflicts become pending/disabled with test reset, session revocation and audit; preserving their key requires explicit trustworthy Admin re-entry.
  - Already-upgraded records never rederive approval from an old list; pending and suspended rows are not enabled by migration.
  - Keep conditional snapshot updates, management serialization and revocation semantics; no arbitrary unbounded hospital collection loaded into a routing map.
- [x] **Step 4:** Rerun the focused tests with `-race -count=1`; inspect exact failure/success and row/credential preservation.

### Task 2: ใช้สิทธิ์จากทะเบียนในทุกทางเชื่อมต่อและเลิกพึ่งรายการกลาง

**Files:**
- Modify: `backend/internal/gateway/upstream_policy.go`, `server.go`, `business_relay.go`, `attendance_live.go`, `backend_discovery.go`, `admin_settings.go`
- Modify: `backend/cmd/gateway/main.go`
- Modify: `backend/internal/bootstrap/config.go`, `settings.go`, `manager.go`, `recovery.go` and `backup_restore.go`
- Create: `backend/internal/gateway/hospital_destination_integration_test.go`
- Create: `backend/internal/bootstrap/destination_compatibility_test.go`
- Update existing upstream-policy, settings, discovery, relay, upload, notification, usage and updater tests as their fixtures require

**Interfaces:**
- Normal `Server.upstream`, business streaming and multipart resolve through Task 1's `destinationFor(..., false)` before decrypt/send.
- `func (s *Server) probeHospitalStatus(ctx context.Context, h Hospital) (*http.Response, error)` uses `destinationFor(..., true)` and fixes method/path to `GET /api/status`, no Mobile bearer/body. Only authenticated Admin Test uses this entry point.
- `parseUpstreamURL` and checked-IP transport remain generic network validators; global `bases` / `approvedURL` stop authorizing traffic.
- Legacy `approved_upstreams` fields remain decode-only compatibility input for old-schema migration, not editable live policy. After the DB has proofs they cannot grant, deny or overwrite a destination.

- [x] **Step 1:** Add failing tests for adding/testing/approving without any allowlist, pre-approval login/relay rejection, expired/replaced test, URL/key change during login/probe, stale runtime, and suspended-site re-enable.
  - Verify no denied destination receives a dial, `X-Gateway-Key` or bearer, including cached discovery and multipart uploads.
  - Exercise HTTP status/body/headers/query/binary/upload preservation after successful authorization; do not introduce business DTOs.
  - Add legacy runtime/env, restart, config-only recovery, full old/new archive, staged migration failure and rollback tests with matching and conflicting registries. Keep real config/DB/key files untouched.
  - Include stale/invalid unused legacy map entries with a valid already-upgraded DB: they must not become an active policy or block the proven registry.
- [x] **Step 2:** Run the focused new integration/compatibility tests and confirm the old code fails for the expected allowlist dependency.
- [x] **Step 3:** Route every Hospital API transport through the new authority, retain current SSRF/mTLS/tenant/session checks and limit the probe exception. Keep FCM's separate transport outside this change.
  - Validate URL on Add/Edit without a network request or preregistered map.
  - Remove active-site dependence on Settings allowlist edits while retaining private-network and trusted-proxy protections.
  - Perform migration after validating the real Gateway encryption key and before installing an operational runtime. For restore, validate the original capture manifest/hash/key, keep that capture immutable, migrate a separate writable candidate copy, then validate and bind that candidate's hashes to the cutover journal. Rejected candidate build/restore must not partially change live approval data.
  - New Setup/Settings bodies omit the list. Accept bounded deprecated old fields only for compatibility, with no effect on the registry's authenticated authority; avoid rejecting old clients solely for still sending the field.
  - Remove map entries from management fingerprints/caches after replacing their security role; preserve stale-generation checks for the remaining management configuration.
- [x] **Step 4:** Run relevant integration tests under race detection plus existing DNS rebinding, mixed-public/private-answer, redirect, mTLS, cross-tenant, worker and upload regressions.

### Task 3: เอาช่องและคำแนะนำซ้ำออก พร้อมตรวจการใช้งานจริงของ UI

**Files:**
- Modify: `frontend/src/app/pages/management/settings.page.ts`, `settings.page.html`, `management.models.ts`
- Modify: `frontend/src/app/pages/management/erp-api-config-guide.component.html` and its tests
- Modify: `backend/internal/admin/assets/index.html`, `guided.js`
- Update/create focused Angular/JSDOM destination workflow tests beside existing Settings/Setup tests
- Modify: `docker-compose.yml`, relevant `.env*.example`, `deploy/gateway/docker-compose*.yml`, `deploy/gateway/.env.example`
- Modify: `README.md`, `deploy/gateway/WEB_SETUP.md`, `ERP_API_SETUP.md`, upgrade verification scripts and any current operator guide that requires the old list

**Interfaces:** Setup/Settings have no editable, summary, draft, review or payload field for the global URL list. The existing hospital form remains the only URL/key editor. ERP API guide links users there directly.

- [x] **Step 1:** Add failing rendered Angular/JSDOM tests: no global list field; Setup succeeds without it; Add/Edit/Test/Approve works through hospital screen; preserving private CIDR policy and unrelated Settings still works; no stale element access on logout.
- [x] **Step 2:** Run focused frontend tests and confirm the old field/workflow causes the expected failures.
- [x] **Step 3:** Remove fields and duplicate instructions from both UI implementations, examples and Compose. Preserve current styling, accessibility, CIDR work, ERP API guide and unrelated Jenkins changes. Do not add an alternative allowlist flag, auto-approval switch or extra confirmation step.
- [x] **Step 4:** Run complete verification from the appropriate repo subdirectories:
  - `gateway/frontend`: `rtk npm test`
  - `gateway`: `rtk proxy bash deploy/gateway/build-admin-ui.sh`
  - `gateway/backend`: `rtk go test -race ./...`
  - `gateway/backend`: `rtk go vet ./...`
  - `gateway`: `rtk git diff --check`
  - Validate changed Compose examples with synthetic placeholder paths/values, without reading live `.env` or starting a deployment.
- [x] **Step 5:** Inspect built Setup and Settings in light/dark, wide/narrow layouts using a synthetic local fixture. Exercise the hospital workflow against an isolated test backend; verify denied requests do not reach the fake upstream. Review actual diff against every spec requirement.
- [x] **Step 6:** Report passed, failed and untested items distinctly, including migration/restore evidence and the changed files. Provide the reviewed source without automatic commit, push, real DB migration or deployment.

## Delivery acceptance

- [x] Fresh Setup and existing Settings no longer require or display the global URL list.
- [x] One saved hospital URL works after Test/Approve; changing it invalidates the old test/approval/session.
- [x] Pending/suspended/untrusted snapshots cannot send business data or credentials through an unintended path.
- [x] Existing valid sites retain access; legacy inconsistencies require explicit Admin correction instead of silent access expansion.
- [x] Old/new backup and config-only recovery preserve key/tenant binding and fail safely on inconsistency.
- [x] No duplicate operator controls, ERP changes or live deployment side effects were introduced.
