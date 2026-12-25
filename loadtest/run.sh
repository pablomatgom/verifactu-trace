#!/usr/bin/env sh
# Runs the load test with k6, in a container: nothing has to be installed except Docker.
#
#   loadtest/run.sh [profile] [base-url]
#
#   profile   smoke | normal | peak | overload   (default smoke)
#   base-url  address of the gateway             (default http://host.docker.internal:8080)
#
# K6_NETWORK=host shares the network of the host (Linux only; the CI uses it).
#
# The summary is printed and also saved as JSON in loadtest/results/. WRITE_RATIO and THINK_TIME
# (see script.js) are passed on if they are set. Against a deployment, give its URL, for example
# `loadtest/run.sh peak "$(terraform -chdir=infra output -raw api_url)"`.
set -eu

PROFILE="${1:-smoke}"
# From inside the container, the gateway published on the host is host.docker.internal.
BASE_URL="${2:-http://host.docker.internal:8080}"
K6_IMAGE="grafana/k6:2.4.0"

DIR="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$DIR/results"
# k6 runs in the container as another user and has to be able to write its summary here.
chmod a+rwx "$DIR/results"
RESULT="results/$PROFILE-$(date -u +%Y%m%dT%H%M%SZ).json"

# On a Linux machine that reaches the gateway at 127.0.0.1 (the CI), K6_NETWORK=host shares the
# network of the host. Docker Desktop does not support it: use host.docker.internal there.
NETWORK="--add-host=host.docker.internal:host-gateway"
if [ "${K6_NETWORK:-}" = "host" ]; then NETWORK="--network=host"; fi

# MSYS_NO_PATHCONV stops Git Bash on Windows from rewriting the paths of the container.
MSYS_NO_PATHCONV=1 docker run --rm -i \
  "$NETWORK" \
  -e PROFILE="$PROFILE" -e BASE_URL="$BASE_URL" \
  -e WRITE_RATIO="${WRITE_RATIO:-0.2}" -e THINK_TIME="${THINK_TIME:-0.5}" \
  -v "$DIR:/loadtest" -w /loadtest \
  "$K6_IMAGE" run --quiet --summary-export "$RESULT" script.js
echo "Summary saved in loadtest/$RESULT"
