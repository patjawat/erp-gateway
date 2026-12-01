# Automatic ERP-observed proxy peer

The user requests automatic detection instead of manually understanding or entering Nginx CIDRs. Extend the existing installation guide: prepare files without a CIDR, then automatically obtain the actual ERP socket peer through the configured Gateway → mTLS → Nginx → ERP path once that path is loaded. Never infer a peer from a Docker subnet, the Gateway IP, or forwarded headers.

## Design

- Add one read-only ERP-module endpoint: `POST /api/proxy-peer` (resolved `ProxyPeerController::actionIndex`). It requires the configured hospital Gateway key, Nginx proxy secret, TLS SUCCESS and the current CA/clientAuth/expiry/SPKI checks. Only this action may report its socket peer before the CIDR prerequisite is configured. All normal API config/guard behavior remains unchanged.
- The endpoint reads at most 2048 bytes of JSON containing one `nonce` (64 lowercase hex), rejects method overrides and invalid methods/content types, and returns no business data. No DB/session/runtime writes or persistent learned trust.
- Response data: `backend=erp_api_module`, `api_version=1`, `hospital_code`, `nonce`, normalized `peer_ip`, exact `peer_cidr` (`/32` or `/128`, preserving IPv6 family), and `proof`.
- `proof` is lowercase hex HMAC-SHA256 using the existing hospital Gateway key over `erp-api-proxy-peer-v1\n{nonce}\n{hospital_code}\n{peer_ip}\n{peer_cidr}`. No timestamp/state/new secret is needed: Gateway generates a fresh random nonce per bounded request and checks the response.
- Add authenticated/CSRF-protected `POST /admin/api/hospitals/proxy-peer`, accepting `hospital_code` and `expected_domain`. Resolve the existing registered hospital, require its saved URL hostname matches the current guide domain, apply existing destination/egress/DNS/TLS/no-redirect policy and credential loader, and call only the fixed new endpoint. Verify nonce, HMAC, backend/version/code and exact peer mask. Return `{hospital_code, api_url, peer_ip, peer_cidr}`. Keep normal online/test/approval state unchanged; no config mutation or deployment.
- Guide auto-runs one debounced probe after a valid hospital code/domain/current identity are available. It shows a readonly detected CIDR and an explicit retry action. Ignore stale responses after any relevant field/identity/session change or destruction; allow only one active request. No secret is entered into or stored by the browser.
- Empty CIDRs no longer block file preparation. The `.env` fragment omits a trusted CIDR assignment until a verified result is available, with clear instructions. It must not insert `/0`, a guessed IP, or clear an existing deployment value. After discovery the existing fragment includes the detected exact mask automatically. Existing manually supplied valid CIDR values remain supported by the pure generator for compatibility.
- Several independent ERP hosts each discover their own peer. A probe observes one proxy path only; never infer or broaden to an entire subnet. A new explicit probe may collect up to 32 distinct verified peers for the same current configuration; reset this set on configuration/identity changes.

## Existing alternatives and limits

- Inspecting Docker networks or a direct CLI curl is insufficient because it may follow a different path/NAT from Nginx. Do not use it as automatic trust.
- Automatically trusting the first incoming request or disabling CIDR checks for normal routes weakens the existing contract and is excluded.
- The actual Nginx/ERP configuration and an ERP image containing the new diagnostic must be loaded before a probe can succeed. The guide explains this bootstrap state and can prepare the files beforehand. HTTPS/tunnel protection for separate Nginx/ERP machines remains required.

## Scope and checks

ERP writes remain strictly in `erp/modules/api/`; existing unrelated module edits in the worktree are preserved. Gateway changes stay in its existing guide, fixed-path admin APIs, and tests/docs. No simulator, live deployment, build of an ERP image, migration, commit or push is implied by this request.

Tests must show successful discovery with absent CIDRs while normal status/login/business still fail closed; bad key/secret/cert/purpose/pin/nonce/method/body/alias must not disclose a peer. Gateway tests cover authentication/CSRF, saved destination/key scope, proof validation, stale config and no online/approval updates. Frontend tests cover automatic fill, bootstrap scripts, stale and single-flight behavior, retry and narrow/light/dark rendering.
