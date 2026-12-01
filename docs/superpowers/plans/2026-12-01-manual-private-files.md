# Manual Private Files Implementation Plan

> **For agentic workers:** Use the current Codex session and focused subagent work. Do not install additional execution skills or create a worktree.

**Goal:** Add numbered instructions for creating each private proxy file directly on the installation server.

**Architecture:** Keep the existing ERP `.env` as the sole proxy-secret source. Both manual per-file commands and the full installer use the same server-side parser to render the Nginx include. Secrets stay on the server and never enter the browser.

**Tech Stack:** Angular, TypeScript, Vitest, POSIX shell and a server text editor.

**Spec:** User request: add manual per-file creation, retaining the copied-script alternative. This is a focused addition to the existing guide, not a replacement installer or IP-discovery implementation.

## Global Constraints

- Write only Gateway source/docs; ERP remains untouched.
- Keep the existing Nginx deployment, paths and proxy authentication contract.
- New private directory: `0700`; new files: `0600`.
- One proxy secret per ERP installation, shared with its paired Nginx even across servers.
- Preserve existing files/secrets; never advise deleting them or silently rotating secrets.
- `.env`-owned proxy secret remains the single configuration owner; Compose API keeps its existing `.env`/template.
- Manual instructions must work without a loaded Gateway certificate, hospital code or peer IP.
- No commit, push, deployment or service restart.

## Review Focus

- Invalid or colliding paths must not become copyable filesystem commands.
- Manual creation must remain available when Gateway identity cannot load.
- ERP and Nginx on separate servers must see only the files needed for their roles.
- Existing `.env` ownership must not introduce a conflicting `proxy.env` source.
- File creation must refuse existing destinations, including symlinks.

## Correction: remove duplicate proxy-secret configuration

The user explicitly rejected retaining the `proxy.env` workflow. Existing files on deployment servers are not deleted by these source changes.

- [x] Require `ERP_API_PROXY_SECRET` in the existing ERP `.env`; no creation, reading or fallback to `proxy.env`.
- [x] Render `proxy-secret.conf` from `.env` using the existing safe parser/publication helpers, without manually copying the secret.
- [x] Keep the separate-Nginx hidden terminal prompt because it cannot read the ERP server's `.env` remotely.
- [x] ERP-only preparation must not create a private directory or another env file.
- [x] Remove obsolete pair-file/helper instructions and update regression tests, documentation and visual checks.

Correction verified: full frontend suite 318/318; affected component tests 30/30 after the clipboard disclosure fallback fix; Angular template/type checking passed. Desktop/light and 390px mobile/dark verified without page overflow. Focused security review found no remaining actionable issues. ERP and remote deployments were not modified.

### Task 1: Add the manual per-file guide

**Files:**
- Create: `frontend/src/app/pages/management/erp-api-private-guide.component.ts`
- Create: `frontend/src/app/pages/management/erp-api-private-guide.component.html`
- Modify: `frontend/src/app/pages/management/erp-api-install-guide.component.ts`
- Modify: `frontend/src/app/pages/management/erp-api-install-guide.component.html`
- Test: `frontend/src/app/pages/management/erp-api-install-guide.component.spec.ts`

**Interfaces:**
- Consumes: `config: ReturnType<typeof buildErpApiConfig>` and `role: combined | erp | nginx`.
- Produces: a standalone `gw-erp-api-private-guide` component with numbered directory, secret, file-editing and permission-check steps.

- [x] Add the component using validated current paths and incumbent design tokens.
- [x] Place the manual guide before full-installer identity/configuration requirements, with clear manual/script alternatives. Keep ERP/peer settings and configuration fragments shared below both methods.
- [x] Keep Compose API on the existing `.env` path without private-file steps.
- [x] Verify missing identity, path changes, unsafe/colliding paths, separate roles and no-clobber file creation.

### Task 2: Document and verify

**Files:**
- Modify: `deploy/gateway/ERP_API_SETUP.md`

- [x] Add matching numbered per-file instructions with real sample paths, secret ownership and separate-server notes.
- [x] Run focused Angular tests and TypeScript checks. Full frontend suite: 309 passing tests.
- [x] Inspect the rendered guide on desktop/mobile in light/dark appearances; verify wrapping, disclosure and keyboard focus. Mobile viewport 390px: no horizontal page overflow; numbered list and copy controls verified.
- [x] Review diff and report scope and verification without committing or pushing. Focused security review found no remaining actionable issues.
