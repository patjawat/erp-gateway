# ERP API configuration guide implementation plan

**Goal:** Add a short Settings guide that generates and copies safe Nginx configuration from a domain and ERP backend port.

**Architecture:** A pure generator resolves defaults and validates inputs. A standalone Angular component owns only its local form and clipboard feedback; Settings embeds it. Existing security contracts, theme tokens and deployment mechanisms remain authoritative.

**Spec:** `../specs/2026-11-29-erp-api-config-guide-design.md`

**Constraints:** Work in this Gateway checkout; no worktree, commits, deployment or ERP source changes. Use existing Angular/Vitest dependencies and paired theme tokens. Keep actual keys and runtime settings out of the form. No data collection or remote list is introduced.

## Tasks

- [x] Add meaningful generator and component tests for domain/port/path injection, matching the ERP Nginx contract, current-value copying and HTTP clipboard fallback; run the generator tests before implementing its missing module.
- [x] Implement `erp-api-config.ts`, `erp-api-config-guide.component.ts` and its template; embed the guide in `settings.page.ts`/`.html`.
- [x] Add the concise operator guide `deploy/gateway/ERP_API_SETUP.md` and link it from README.
- [x] Run targeted and complete frontend tests, Angular build and generated Nginx syntax validation using synthetic certificates in an isolated temporary container.
- [x] Inspect both themes and narrow/wide rendered layouts, run the Impeccable detector, and review the final diff and documentation links.

## Review focus

- HTTPS domain and backend port describe different hops; the public URL must not acquire `11447` or `/api`.
- Any user text interpolated into Nginx must reject directive/variable injection.
- Identity headers must remain inherited for Yii query/path aliases, including requests routed through `/`.
- Existing custom paths must survive domain edits; invalid input must not copy stale text.
- Clipboard failure on HTTP must leave selectable text and understandable feedback.

## Verification results

- Frontend: 16 test files, 241 tests passed; Angular production build passed.
- Generated configuration: `nginx -t` passed with temporary synthetic TLS files; verification container and test keys removed.
- Impeccable detector: no findings on the changed UI targets.
- Browser: current-value clipboard contents confirmed, invalid domain disables copying, advanced controls inspected. Both themes checked at 1440×1050 and 390×844 without document overflow; new text contrast exceeds 4.5:1.
- Visual preview used synthetic settings on a separate loopback server. No deployment or live Gateway settings were changed.
