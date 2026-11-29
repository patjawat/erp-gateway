# Gateway source deployment through Jenkins

## Intent

Pushes to `patjawat/erp-gateway:main` should build the latest Gateway source and start that image on the user's separate Gateway server. The user supplied `https://jenkins.hospital-erp.org`, with Jenkins container `jenkins` on the same server as Gateway. Do not deploy to this Mac.

## Approach

Use the single-branch Jenkins Pipeline job `gateway-main` and the existing `built-in` node connected to the target server's Docker Engine. GitHub push webhooks trigger `Jenkinsfile`. The existing Dockerfile builds Angular and Go together. Tag each local image with the checkout commit and Jenkins build number; no registry is needed when build and deployment use the same daemon.

Building on an unrelated agent and transferring through a registry adds credentials and image publication that this request does not need. Building in the live source directory risks changing its configuration and local edits. Instead, build in the Jenkins checkout and deploy through the server's existing Compose directory.

These are implementation choices under the project's default instruction to proceed. Read-only server checks confirmed Docker access, matching host/container mounts at `/home/cpherp/web-server`, the existing Compose directory `/home/cpherp/web-server/erp-gateway`, project `erp-gateway`, and named volumes `erp-gateway_gateway-workspace-data` and `erp-gateway_gateway-workspace-config`. Reuse these without new agent or access settings.

## Behavior and constraints

- The job checks out only `main`; reject pull requests and a checkout that is not `origin/main` before build or deployment.
- Serialize builds and use a bounded job timeout. Each build uses a distinct image tag.
- `GATEWAY_DEPLOY_DIR` identifies an existing absolute server directory outside the Jenkins source checkout. Use its existing Compose files, `.env`, project name, overlays and named volumes. Standard `COMPOSE_FILE`/`COMPOSE_PROJECT_NAME` remain available; introduce no parallel configuration mechanism.
- Validate the deployment configuration and confirm it resolves service `gateway` to the image just built before recreating anything.
- Build must succeed before deployment. Recreate only `gateway`, without building/pulling again or starting dependencies. Wait for health and execute the Gateway healthcheck. Confirm the running container uses the built image ID.
- Do not overwrite `.env`, Compose files, keys, certificates or volumes. Do not run `down`, prune images/volumes, package TAR files, invoke Updater or touch ERP/API services.
- A failed build leaves the running service unchanged. A failed deployment or healthcheck fails the Jenkins job; do not automatically roll back stateful database changes. Recreating a single Gateway container involves a brief interruption.
- No commit, push, live Jenkins installation/configuration or remote deployment is performed without the required connection details and applicable authorization. Existing unrelated workspace changes remain intact.

## Verification

Use a mock Docker executable to prove configuration failure and image mismatch never recreate the service; build failure never reaches deployment; successful deployment preserves the Compose directory and uses the exact build tag; deployment, healthcheck and running-image failures remain failures. Validate shell syntax, exercise build/deploy commands through a local mocked harness, and review the diff. No live container restart is needed for these tests. The SCM job is configured; GitHub requests passkey/2FA confirmation before adding the webhook. Real webhook/build/deployment verification remains pending that authentication and the first push of the new pipeline files.
