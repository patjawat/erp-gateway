# Copyable ERP API installation scripts

The user approved this direction on 1 December 2026: copy a script from Gateway, paste it into the destination server terminal, and create the required local files there. No Mac-side generation or SCP is required. Preserve the existing Gateway → HTTPS/mTLS → Nginx → new ERP API contract.

## Approaches

- **Selected:** generate a self-contained shell script for the selected server role. Random secrets stay on the installation server. Shell/OpenSSL are sufficient; no ERP checkout or PHP CLI is required.
- Existing alternative: the PHP helper on a source machine followed by file transfer remains documented for existing users, but is no longer the primary installation flow.
- Downloading an installation script adds a delivery step without improving the copy/paste workflow and is not needed.

## Outputs and configuration

- Reuse the existing domain, backend, root, certificate, CA and proxy-secret path inputs. Add only inputs needed for actual behavior: deployment (`host-nginx` / existing Compose `api` profile), server role (combined / ERP / Nginx), hospital code, actual trusted-proxy CIDRs, ERP-container CA path, and backend HTTPS parameters.
- Each ERP installation owns its proxy secret; colocated Nginx/ERP use a newly generated matched pair. Separate ERP/Nginx machines require the same administrator-supplied secret, entered privately on each terminal; never generate independent secrets for that pair. No actual secret travels through Gateway or its browser storage.
- Create `proxy.env` and `proxy-secret.conf` using the existing formats, directory `0700`, files `0600`. Rerunning preserves a complete valid pair; incomplete/conflicting state stops with a recovery instruction.
- Include the public CA in the generated script. Extend the existing authenticated certificates response with public trust data derived only from the active, currently verified client chain, never from a pending CSR or a private key. Missing/invalid chain disables scripts with a useful explanation.
- Create public CA only when missing; retain an equivalent existing CA, reject conflicting or unsafe paths. Public CA and parent paths must be readable/traversable by the actual PHP/Nginx runtime; keep private paths restricted.
- Write a new Nginx candidate config and provide `.env` / Compose fragments for the existing deployment. Never replace the live Nginx server block, `.env`, Compose, database settings, HTTPS certificates, or keys.
- The existing `erp-production --profile api` path continues using its own `.env` and template, without duplicate `private` includes. Its generated setup uses its existing CA mount layout and supplies the matching `.env` fragment.

## Transport and correctness

- Gateway on another server is already normal. Multiple ERP servers each run their own script and get distinct secrets while trusting copies of the same public CA.
- Host Nginx can use loopback ERP; Docker Nginx can use a trusted private network. For separate Nginx/ERP hosts, use a protected tunnel endpoint or generated upstream HTTPS with CA/name verification. Never claim unprotected HTTP across hosts is complete.
- Validate domains, ports, CIDRs and absolute paths. Use shell quoting and quoted heredocs so Nginx variables remain literal. Validate the active client certificate against the embedded CA and SPKI on the target before publishing files.
- Preflight dependencies and parent permissions, reject symlinks and non-regular destinations, publish files without clobbering existing files, and clean only temporary files created by the script. Preserve completed files after partial failures and explain retry behavior.
- Summarize created/retained files and the next verification commands without printing secrets. Do not install packages, alter firewall rules, restart/recreate containers, reload Nginx, deploy, migrate, or use retired APIs automatically.

## UI

Extend the existing configuration guide using existing fields, details disclosure, theme tokens, labels, readonly output and clipboard fallback. Keep legacy config/URL/SPKI copy actions working. Label the script's target machine and show missing/invalid prerequisites beside their inputs. Do not persist installation inputs or certificate data in browser storage.

## Verification

Exercise generated scripts against temporary directories with synthetic public certificates: new installation, rerun, separate roles, wrong CA/SPKI, existing conflicting files, symlink paths, missing dependencies, permissions, and quoted Nginx variables. Test authenticated public trust output and rejection of invalid chains. Run focused frontend/Go tests, inspect rendered light/dark and narrow layouts, and review the complete diff. No live deployment, simulator, ERP image build, database mutation, or writes outside Gateway are required.
