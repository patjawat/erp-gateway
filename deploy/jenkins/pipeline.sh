#!/bin/sh
# Build in the Jenkins checkout; deploy through the server's existing Compose.
set -eu

die() { printf 'Gateway pipeline: %s\n' "$*" >&2; exit 1; }
[ "$#" -eq 2 ] || die 'Usage: pipeline.sh build|deploy IMAGE'
action=$1
image=$2
case "$action" in build|deploy) ;; *) die 'Choose build or deploy.' ;; esac
case "$image" in
    ''|*[!a-z0-9./:_-]*|[-./:]*) die 'Invalid local image reference.' ;;
esac

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
[ -z "${CHANGE_ID:-}" ] || die 'Pull requests cannot deploy Gateway.'
case "${BRANCH_NAME:-main}" in main|'') ;; *) die 'Only main can deploy Gateway.' ;; esac
revision=$(git -C "$source_dir" rev-parse --verify HEAD)
main_revision=$(git -C "$source_dir" rev-parse --verify refs/remotes/origin/main)
[ "$revision" = "$main_revision" ] || die 'The checkout must be origin/main.'

case "${GATEWAY_DEPLOY_DIR:-}" in /*) ;; *) die 'Set GATEWAY_DEPLOY_DIR to the existing absolute server Compose directory.' ;; esac
[ -d "$GATEWAY_DEPLOY_DIR" ] || die 'GATEWAY_DEPLOY_DIR does not exist.'
cd -- "$GATEWAY_DEPLOY_DIR"
case "$(pwd -P)/" in
    "$source_dir/"*) die 'Keep the server Compose directory outside the Jenkins checkout.' ;;
esac
if [ -z "${COMPOSE_FILE:-}" ] && [ ! -f compose.yaml ] && [ ! -f compose.yml ] && [ ! -f docker-compose.yaml ] && [ ! -f docker-compose.yml ]; then
    die 'No Compose file in the deployment directory. Use its existing COMPOSE_FILE setting for custom filenames.'
fi

export GATEWAY_IMAGE="$image" GATEWAY_PULL_POLICY=never
# Working in this directory preserves .env, relative mounts, Compose project
# discovery and standard COMPOSE_FILE/COMPOSE_PROJECT_NAME overrides.
docker compose config --quiet
configured_image=$(docker compose config --images gateway)
[ "$configured_image" = "$image" ] || die 'The existing Compose gateway service must use ${GATEWAY_IMAGE}.'

if [ "$action" = build ]; then
    docker build --pull --target gateway \
        --label "org.opencontainers.image.revision=$revision" \
        --tag "$image" "$source_dir"
    exit 0
fi

built_id=$(docker image inspect --format '{{.Id}}' "$image")
[ -n "$built_id" ] || die 'The built image is missing from this Docker daemon.'
docker compose up --detach --wait --wait-timeout 120 --no-deps --no-build --pull never gateway
container_ids=$(docker compose ps --all --quiet gateway)
set -f
# Docker container IDs contain no whitespace; reject missing/multiple replicas.
set -- $container_ids
[ "$#" -eq 1 ] || die 'Expected exactly one Gateway container after deployment.'
running_id=$(docker inspect --format '{{.Image}}' "$1")
[ "$running_id" = "$built_id" ] || die 'The running Gateway does not use the image just built.'
docker compose exec -T gateway /usr/local/bin/gateway healthcheck
printf 'Gateway is healthy with image %s\n' "$image"
