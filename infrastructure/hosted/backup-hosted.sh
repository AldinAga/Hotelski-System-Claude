#!/usr/bin/env bash
# Runs ON THE VPS, one hosted client per call (cron or by hand). Takes a copy of that client's
# database while the stack keeps running.
#
#   backup-hosted.sh <slug> [--env-file <slug>.env] [--dir <backup dir>] [--keep N] [--min-ratio P]
#
#   <slug>       HOTEL_CLIENT_SLUG of the client: lowercase letters, digits and dashes.
#   --env-file   optional; only its HOTEL_CLIENT_SLUG line is read and must equal <slug>, so a cron
#                line cannot back up one client under another client's name. Nothing else is read.
#   --dir        absolute base directory (default /var/backups/hotel-hosted). Copies go to <dir>/<slug>/.
#   --keep       how many copies of this client stay (default 14, at least 1). Use one value in every call.
#   --min-ratio  percent, 0-100 (default 50; 0 switches the check off). A new copy whose .sql.gz is smaller
#                than P% of the previous newest good copy (sha256 still matches, not itself marked small)
#                is kept but marked <name>.small (never rotated, not counted in --keep; the operator
#                removes it by hand), nothing is rotated, a WARNING is printed and the run
#                fails: an emptied database must not push the good copies out. The .gz sizes are compared
#                (no second decompression). The first copy has nothing to compare with and passes.
#
# Writes <dir>/<slug>/<UTC yyyymmddThhmmssZ>.sql.gz and <same>.sql.gz.sha256 (directory 700, files 600):
# `pg_dump --clean --if-exists`, gzip, through `docker exec` into the running postgres container of
# compose project hotel-<slug>. Never `docker run`; no container is stopped or restarted. The database
# user, name and password come from the environment inside the container; none is read or printed here.
#
# The copy is written to a hidden .partial file and moved into place only after the checks: the gzip
# is valid, and the dump has the pg_dump banner and its closing line. Older copies are removed only
# after that, so a failed run never costs a good copy. Two runs for one client never overlap (lock
# directory <dir>/<slug>/.lock).
#
# Any failure exits non-zero and prints "BACKUP FAILED <slug>" as the last line on stderr: wire that
# to the alarm (README). A copy on the same disk does not survive the loss of the disk or the VPS.
#
# Overrides, for the test only: DOCKER.
set -euo pipefail
umask 077

DOCKER="${DOCKER:-docker}"
SLUG=""; ENV_FILE=""; BASE="/var/backups/hotel-hosted"; KEEP=14; MIN_RATIO=50
TMP=""; SHATMP=""; LOCK=""; LOCKED=0

on_exit() {
  local rc=$?
  if [ -n "$TMP" ]; then rm -f "$TMP"; fi
  if [ -n "$SHATMP" ]; then rm -f "$SHATMP"; fi
  if [ "$LOCKED" = 1 ]; then rmdir "$LOCK" 2>/dev/null || true; fi
  if [ "$rc" -ne 0 ]; then echo "BACKUP FAILED ${SLUG:-?}" >&2; fi
  exit "$rc"
}
trap on_exit EXIT

fail() { echo "backup-hosted: $*" >&2; exit 1; }
usage() { fail "usage: backup-hosted.sh <slug> [--env-file <slug>.env] [--dir <backup dir>] [--keep N] [--min-ratio P]"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) [ $# -ge 2 ] || usage; ENV_FILE="$2"; shift 2 ;;
    --dir) [ $# -ge 2 ] || usage; BASE="$2"; shift 2 ;;
    --keep) [ $# -ge 2 ] || usage; KEEP="$2"; shift 2 ;;
    --min-ratio) [ $# -ge 2 ] || usage; MIN_RATIO="$2"; shift 2 ;;
    -*) usage ;;
    *) [ -z "$SLUG" ] || usage; SLUG="$1"; shift ;;
  esac
done

# The slug becomes a path and a label value: no "/", "..", spaces or upper case.
export LC_ALL=C
case "$SLUG" in
  '' | -* | *[!a-z0-9-]*) SLUG="?"; fail "the slug must be lowercase letters, digits and dashes" ;;
esac
[ "${#SLUG}" -le 63 ] || { SLUG="?"; fail "the slug is longer than 63 characters"; }
case "$KEEP" in '' | *[!0-9]*) fail "--keep must be a whole number of at least 1" ;; esac
[ "$KEEP" -ge 1 ] || fail "--keep must be at least 1 (the newest copy is never removed)"
case "$MIN_RATIO" in '' | *[!0-9]* | ????*) fail "--min-ratio must be a whole percent from 0 to 100" ;; esac
MIN_RATIO=$((10#$MIN_RATIO))
[ "$MIN_RATIO" -le 100 ] || fail "--min-ratio must be a whole percent from 0 to 100"
case "$BASE" in /*) ;; *) fail "--dir must be an absolute path" ;; esac

if [ -n "$ENV_FILE" ]; then
  [ -r "$ENV_FILE" ] || fail "cannot read the env file"
  FILE_SLUG="$(grep -E '^HOTEL_CLIENT_SLUG=' "$ENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d '\r"'"'" || true)"
  [ "$FILE_SLUG" = "$SLUG" ] || fail "the env file is for client '$FILE_SLUG', not '$SLUG'"
fi

# Found by the compose labels (the compose file sets no container_name, so the name is compose's own).
FOUND="$("$DOCKER" ps -a --filter "label=com.docker.compose.project=hotel-$SLUG" \
  --filter label=com.docker.compose.service=postgres --format '{{.Names}}')" || fail "docker ps failed"
[ -n "$FOUND" ] || fail "no postgres container for project hotel-$SLUG (unknown client or stack never started)"
[ "$(printf '%s\n' "$FOUND" | wc -l)" -eq 1 ] || fail "more than one postgres container for project hotel-$SLUG"
CONTAINER="$FOUND"
[ "$("$DOCKER" inspect -f '{{.State.Running}}' "$CONTAINER")" = "true" ] || fail "$CONTAINER is not running"

DEST="$BASE/$SLUG"
mkdir -p "$DEST"
chmod 700 "$DEST"
LOCK="$DEST/.lock"
mkdir "$LOCK" 2>/dev/null || fail "another backup of $SLUG is running (if none is, remove the stale lock $LOCK)"
LOCKED=1

NAME="$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
OUT="$DEST/$NAME"
[ ! -e "$OUT" ] || fail "$OUT already exists"
TMP="$DEST/.$NAME.partial"
SHATMP="$DEST/.$NAME.sha256.partial"

# The single quotes keep the variables for the shell INSIDE the container. pipefail makes a failed
# pg_dump fail the pipeline even though gzip succeeds.
"$DOCKER" exec "$CONTAINER" sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' \
  | gzip -c > "$TMP" || fail "pg_dump failed"

[ -s "$TMP" ] || fail "the dump file is empty"
gzip -t < "$TMP" || fail "the dump is not a valid gzip file"
# gzip of nothing is still a 20-byte file, so look inside: a complete dump starts with the pg_dump
# banner and ends with its closing line. awk reads to the end (no early exit, so no SIGPIPE).
if ! gzip -dc "$TMP" | awk '/^-- PostgreSQL database dump$/ { head = 1 } /^-- PostgreSQL database dump complete$/ { tail = 1 } END { exit !(head && tail) }'; then
  fail "the dump is empty or incomplete"
fi

# "<hash>  <name>": `cd <dir>/<slug> && sha256sum -c <name>.sha256` checks the copy later.
HASH="$(sha256sum < "$TMP" | cut -d' ' -f1)"
[ -n "$HASH" ] || fail "sha256sum failed"
printf '%s  %s\n' "$HASH" "$NAME" > "$SHATMP"
chmod 600 "$TMP" "$SHATMP"
mv -f "$SHATMP" "$OUT.sha256"; SHATMP=""
mv -f "$TMP" "$OUT"; TMP=""
SIZE="$(wc -c < "$OUT" | tr -d ' ')"
echo "backup-hosted: $OUT ($SIZE bytes)"

# This client's copies, newest first (names are UTC timestamps, so name order is age order).
copies() { ls -1 "$DEST" | grep -E '^[0-9]{8}T[0-9]{6}Z\.sql\.gz$' | LC_ALL=C sort -r || true; }

# Compared with the newest earlier copy that still matches its sha256 and was not itself marked small,
# so a database that stays empty fails every night instead of only the first one.
if [ "$MIN_RATIO" -gt 0 ]; then
  for f in $(copies); do
    if [ "$f" = "$NAME" ] || [ -e "$DEST/$f.small" ]; then continue; fi
    (cd "$DEST" && sha256sum -c --status "$f.sha256" 2>/dev/null) || continue
    PREV="$(wc -c < "$DEST/$f" | tr -d ' ')"
    if [ $((SIZE * 100)) -lt $((PREV * MIN_RATIO)) ]; then
      : > "$OUT.small"
      echo "backup-hosted: WARNING smaller than previous copy: $NAME is $SIZE bytes, $f is $PREV bytes (below $MIN_RATIO%). Kept and marked $NAME.small; no old copy removed. If the database really shrank, run once with --min-ratio 0." >&2
      exit 1
    fi
    break
  done
fi

# Keep the $KEEP newest copies; only files this script names are considered, and the copy just written
# is never removed. Copies marked .small are neither counted nor removed: after an emptied database they
# must not push the good copies out, and the operator removes them by hand.
n=0
for f in $(copies); do
  if [ "$f" != "$NAME" ] && [ -e "$DEST/$f.small" ]; then continue; fi
  n=$((n + 1))
  if [ "$n" -le "$KEEP" ] || [ "$f" = "$NAME" ]; then continue; fi
  rm -f "$DEST/$f" "$DEST/$f.sha256"
  echo "backup-hosted: removed $DEST/$f"
done
