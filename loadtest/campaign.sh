#!/usr/bin/env sh
# Runs the load profiles one after another against a deployment, and records when each one
# started and ended and whether the services were healthy afterwards.
#
#   loadtest/campaign.sh <base-url> [profile...]
#
#   base-url  address of the gateway, for example http://<public-ip>
#   profile   any of smoke, normal, peak, overload (default: normal peak overload)
#
# PAUSE (seconds, default 120) is the wait between two profiles. It lets the queues empty, and
# the health check after each profile shows whether the services recovered. The times in the log
# are UTC: loadtest/metrics.sh takes them to read the metrics of the instance in that window.
set -u

if [ $# -lt 1 ]; then
  echo "usage: loadtest/campaign.sh <base-url> [profile...]" >&2
  exit 2
fi
BASE_URL="${1%/}"
shift
PROFILES="${*:-normal peak overload}"
PAUSE="${PAUSE:-120}"

DIR="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$DIR/results"
LOG="$DIR/results/campaign-$(date -u +%Y%m%dT%H%M%SZ).log"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" | tee -a "$LOG"; }

# One request to each service through the gateway: the status and how long it took.
health() {
  for service in document-service traceability-service submission-service; do
    result=$(curl --silent --output /dev/null --max-time 10 \
      --write-out '%{http_code} in %{time_total}s' "$BASE_URL/health/$service")
    log "  health $service: $result"
  done
}

log "campaign against $BASE_URL, profiles: $PROFILES"

# The time a request takes with nobody else using the system. The latency measured from this
# machine includes the path to the data centre: this is how much of it.
log "baseline, five requests to /health:"
for _ in 1 2 3 4 5; do
  log "  $(curl --silent --output /dev/null --max-time 10 \
    --write-out 'connect %{time_connect}s, total %{time_total}s' "$BASE_URL/health")"
done
health

count=0
total=$(echo "$PROFILES" | wc -w)
for profile in $PROFILES; do
  count=$((count + 1))
  log "START $profile"
  sh "$DIR/run.sh" "$profile" "$BASE_URL"
  log "END $profile (k6 exit code $?)"
  log "health after $profile:"
  health
  if [ "$count" -lt "$total" ]; then
    log "waiting $PAUSE s"
    sleep "$PAUSE"
  fi
done
log "campaign finished; log in loadtest/results/$(basename "$LOG")"
