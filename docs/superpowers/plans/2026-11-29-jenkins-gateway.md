# Jenkins Gateway Implementation Plan

> **For agentic workers:** Execute in this authorized checkout with available collaboration tools. Do not install missing skills or create worktrees. User confirmation in this chat now authorizes committing/pushing this pipeline and running its Gateway build/deploy/restart.

**Goal:** Build pushed Gateway source and recreate only Gateway on the selected separate server.

**Architecture:** A single-branch Jenkins job runs on the existing target-server `built-in` node. It builds the existing Dockerfile in an SCM checkout, then uses the existing server Compose directory and an immutable-per-build local image reference.

**Tech Stack:** Jenkins Declarative Pipeline, GitHub webhook, Docker/Compose v2, POSIX shell, Python standard-library mock tests.

**Spec:** `docs/superpowers/specs/2026-11-29-jenkins-gateway-design.md`

## Global constraints

- No Mac deployment, ERP writes, API/TAR workflows, new registry dependency or cleanup/prune. Commit/push and the Gateway-only remote deployment are explicitly authorized.
- Preserve existing Compose files, project, overlays, `.env`, certificates and volumes.
- Only trusted `main` deploys, on the existing `built-in` node with the target daemon and `GATEWAY_DEPLOY_DIR=/home/cpherp/web-server/erp-gateway`.
- Jenkins is `https://jenkins.hospital-erp.org`, job `gateway-main`. GitHub webhook authentication and the first push/build remain pending; remote deployment cannot be claimed before verification.

## Review focus

- Wrong branch or pull request must stop before any Docker mutation.
- Invalid/missing deployment config or an ignored image override must stop before service recreation.
- Failed builds must leave the live service alone.
- Compose overlays and project names must use existing Compose mechanisms.
- Unhealthy, missing, multiple or wrong-image containers must fail the job.

## Tasks

### Task 1: Build and deployment pipeline

**Files:** Create `Jenkinsfile`, `deploy/jenkins/pipeline.sh`, `deploy/jenkins/test_pipeline.py`.

**Interfaces:** Jenkins provides `GATEWAY_DEPLOY_DIR`; standard Docker and Compose environment values select the daemon/project/overlays. The helper takes `build|deploy IMAGE` and operates only on service `gateway`.

- [x] Add a pipeline using the existing node, with push trigger, serialized runs, bounded timeout, explicit checkout and `main`/PR guard.
- [x] Build target `gateway` with the existing Dockerfile, commit label and unique commit/build tag.
- [x] Add a deployment helper that validates the trusted external Compose directory and resolved image before `up --wait --no-deps --no-build --pull never gateway`, then verifies the running image and Gateway healthcheck.
- [x] Exercise success, build/config/deploy/health failures, ignored image override, invalid directory, wrong running image and multiple containers through mocked Docker calls; never mutate a live daemon.

### Task 2: Setup documentation and verification

**Files:** Create `deploy/jenkins/README.md`; add a focused link/section in `README.md` without touching unrelated changes.

- [x] Document existing Jenkins/plugins/node, same-daemon requirement, existing Compose directory/project/overlays and one-time GitHub webhook setup. Explain service interruption and failed-health behavior.
- [x] Run shell syntax checks, mock pipeline/deployment tests and whitespace/diff review using `verification-before-completion`.
- [x] Create and verify the enabled SCM job `gateway-main` with branch `*/main`, `Jenkinsfile`, and GitHub push trigger, without starting a build.
- [ ] Verify the first push/build/deployment after the pipeline files reach `main`; the user has authorized this operation.
- [ ] Finish GitHub webhook setup/delivery verification after user passkey/2FA confirmation if still required; manual Build Now does not depend on webhook availability.

## Verification evidence

- `rtk python3 -B -m unittest discover -s deploy/jenkins -p 'test_*.py' -v`: 11 tests passed; mock Docker/Git only.
- `rtk sh -n deploy/jenkins/pipeline.sh`: exit 0.
- `rtk git diff --check`: exit 0. README's pre-existing ERP API guide addition and all unrelated source changes were preserved.
- The equivalent Declarative model parsed successfully on Jenkins (`DECLARATIVE_VALID=true`). Read-only job inspection confirmed enabled, `Jenkinsfile`, the expected repository, branch `*/main`, `GitHubPushTrigger`, and zero builds.
- Remote read-only Compose validation confirmed project `erp-gateway`, an honored `GATEWAY_IMAGE` override, existing data/config volumes and Gateway healthcheck.
- Pending/unverified: GitHub webhook creation/delivery, commit/push of these new files, real image build and container replacement. No live Gateway restart was performed.
