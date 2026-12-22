#!/usr/bin/env bash
# Reads hub /health once after its startup grace; run on the NAS by deploy.sh (step 10).
#
#   hub-health.sh --validate <seconds>   # only checks the value (deploy.sh runs this first, locally)
#   hub-health.sh <seconds>              # waits that long, then reads /health
#
# <seconds> is POST_GRACE_WAIT: whole seconds, 0 skips the check, otherwise at least
# GRACE_S (the hub's STARTUP_GRACE_MS), since /health answers 200 inside the grace whatever
# the licence state. Passes only on HTTP 200 with exactly {"status":"ok"}: a 200 that names
# a licence problem (adminPanel, a refused credential) is reported and fails too. If the
# container restarted during the wait its grace began again, so the answer proves nothing:
# that fails as well. Nothing is rolled back here.
# DOCKER, CURL, SLEEP and HUB_HEALTH_URL can be overridden (the spec runs it with fakes).
set -euo pipefail

GRACE_S=180
CONTAINER=hotel-hub-api-claude

validate() {
  case "$1" in
    '' | *[!0-9]*)
      echo "POST_GRACE_WAIT must be whole seconds (0 skips the check), got '$1'" >&2
      exit 2
      ;;
  esac
  local s=$((10#$1))
  if [ "$s" -ne 0 ] && [ "$s" -lt "$GRACE_S" ]; then
    echo "POST_GRACE_WAIT=$s is inside the hub's ${GRACE_S}s startup grace, where /health is 200 anyway; use 0 or at least $GRACE_S" >&2
    exit 2
  fi
  WAIT=$s
}

if [ "${1:-}" = --validate ]; then
  validate "${2:-}"
  exit 0
fi
validate "${1:-}"
if [ "$WAIT" -eq 0 ]; then
  echo "   hub /health after the startup grace: skipped (POST_GRACE_WAIT=0)"
  exit 0
fi

DOCKER="${DOCKER:-/usr/local/bin/docker}"
CURL="${CURL:-curl}"
SLEEP="${SLEEP:-sleep}"
URL="${HUB_HEALTH_URL:-http://127.0.0.1:4210/health}"

started() { "$DOCKER" inspect "$CONTAINER" --format '{{.State.StartedAt}}'; }

echo "==> hub /health after the startup grace: waiting ${WAIT}s"
before="$(started)"
"$SLEEP" "$WAIT"
after="$(started)"
if [ "$before" != "$after" ]; then
  echo "$CONTAINER restarted during the wait ($before -> $after): its startup grace began again, so /health proves nothing yet; read it again after ${GRACE_S}s" >&2
  exit 1
fi

out="$("$CURL" -s -m 10 -w '\n%{http_code}' "$URL" || true)"
code="$(printf '%s\n' "$out" | tail -n 1)"
body="$(printf '%s\n' "$out" | sed '$d')"
if [ "$code" = 200 ] && [ "$body" = '{"status":"ok"}' ]; then
  echo "   hub /health 200 {\"status\":\"ok\"}"
  exit 0
fi
echo "hub /health after the startup grace: HTTP ${code:-none} ${body} (deployed, nothing rolled back)" >&2
echo "See docs/produkcija-hub.md, \"Provera posle starta\"." >&2
exit 1
