#!/bin/bash
# Deploys a version of the application on the instance. The CD workflow sends it through
# Systems Manager, together with the compose file of the commit being deployed.
#
# Usage: deploy.sh <image-tag> <compose-file>
#
# Docker Compose only recreates the containers whose image or configuration changed, so
# PostgreSQL and Redis keep running and the services are replaced one by one. If the new version
# does not become healthy, the previous one is started again and the script fails.
set -euo pipefail

TAG="${1:?image tag missing}"
NEW_COMPOSE="${2:?compose file missing}"
APP_DIR=/opt/verifactu

# An image tag of the project: the commit (sha-1234567) or a release (1.2.3).
[[ "$TAG" =~ ^(sha-[0-9a-f]{7,40}|[0-9]+\.[0-9]+\.[0-9]+)$ ]] || { echo "Invalid image tag: $TAG"; exit 1; }

cd "$APP_DIR"
PREVIOUS_TAG=$(grep '^IMAGE_TAG=' .env | cut -d= -f2)
echo "== Deploying $TAG (running now: $PREVIOUS_TAG)"

cp compose.yaml compose.yaml.previous
install -m 644 "$NEW_COMPOSE" compose.yaml
sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$TAG/" .env

rollback() {
  echo "== The new version is not healthy: going back to $PREVIOUS_TAG"
  cp compose.yaml.previous compose.yaml
  sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$PREVIOUS_TAG/" .env
  docker compose up -d --remove-orphans --wait --wait-timeout 180 || true
  docker compose ps
}

echo "== Pull the images"
docker compose pull --quiet || { rollback; exit 1; }

echo "== Start the new version"
docker compose up -d --remove-orphans --wait --wait-timeout 180 || { rollback; exit 1; }

docker compose ps
# Images of earlier versions are no longer needed and fill the disk.
docker image prune --all --force > /dev/null
echo "== Done: $TAG"
