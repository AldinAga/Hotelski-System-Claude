#!/usr/bin/env bash
# Runs ON THE VPS, one hosted client per call (cron or by hand). Takes a copy of that client's
# database while the stack keeps running.
#
#   backup-hosted.sh <slug> [--env-file <slug>.env] [--dir <backup dir>] [--keep N] [--min-ratio P]
#                    [--age-recipients <file>]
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
#   --age-recipients  file with the PUBLIC age recipient(s), one age1... per line (or the environment
#                variable HOTEL_BACKUP_AGE_RECIPIENTS; the option wins). With it the copy is
#                <name>.sql.gz.age: pg_dump | gzip | age -R <file>, so no plaintext copy is ever on disk.
#                The private key never belongs on the server: a file holding AGE-SECRET-KEY- is refused,
#                as is a file without an age1... line, and a missing `age` binary. Without it the copy is
#                written unencrypted, and the output says so.
#
# Writes <dir>/<slug>/<UTC yyyymmddThhmmssZ>.sql.gz and <same>.sql.gz.sha256 (directory 700, files 600):
# `pg_dump --clean --if-exists`, gzip, through `docker exec` into the running postgres container of
# compose project hotel-<slug>. Never `docker run`; no container is stopped or restarted. The database
# user, name and password come from the environment inside the container; none is read or printed here.
#
# The copy is written to a hidden .partial file and moved into place only after the checks: the gzip
# is valid, and the dump has the pg_dump banner and its closing line. With age the dump is checked on
# the plaintext stream before encryption (tee into a FIFO read by awk), because the encrypted file can
# not be read back here without the private key; the gzip check then rests on gzip's own exit status,
# and the file on disk is checked to start with the age header. Older copies are removed only
# after that, so a failed run never costs a good copy. Two runs for one client never overlap (lock
# directory <dir>/<slug>/.lock).
#
# Any failure exits non-zero and prints "BACKUP FAILED <slug>" as the last line on stderr: wire that
# to the alarm (README). A copy on the same disk does not survive the loss of the disk or the VPS.
#
# Overrides, for the test only: DOCKER, AGE.
set -euo pipefail
umask 077

DOCKER="${DOCKER:-docker}"
AGE="${AGE:-age}"
SLUG=""; ENV_FILE=""; BASE="/var/backups/hotel-hosted"; KEEP=14; MIN_RATIO=50
RECIPIENTS="${HOTEL_BACKUP_AGE_RECIPIENTS:-}"
TMP=""; SHATMP=""; FIFO=""; LOCK=""; LOCKED=0

on_exit() {
  local rc=$?
  if [ -n "$TMP" ]; then rm -f "$TMP"; fi
  if [ -n "$SHATMP" ]; then rm -f "$SHATMP"; fi
  if [ -n "$FIFO" ]; then rm -f "$FIFO"; fi
  if [ "$LOCKED" = 1 ]; then rmdir "$LOCK" 2>/dev/null || true; fi
  if [ "$rc" -ne 0 ]; then echo "BACKUP FAILED ${SLUG:-?}" >&2; fi
  exit "$rc"
}
trap on_exit EXIT

fail() { echo "backup-hosted: $*" >&2; exit 1; }
usage() { fail "usage: backup-hosted.sh <slug> [--env-file <slug>.env] [--dir <backup dir>] [--keep N] [--min-ratio P] [--age-recipients <file>]"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) [ $# -ge 2 ] || usage; ENV_FILE="$2"; shift 2 ;;
    --dir) [ $# -ge 2 ] || usage; BASE="$2"; shift 2 ;;
    --keep) [ $# -ge 2 ] || usage; KEEP="$2"; shift 2 ;;
    --min-ratio) [ $# -ge 2 ] || usage; MIN_RATIO="$2"; shift 2 ;;
    --age-recipients) [ $# -ge 2 ] || usage; RECIPIENTS="$2"; [ -n "$RECIPIENTS" ] || usage; shift 2 ;;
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

# Checked before any docker call: a bad key setup must not cost a dump.
if [ -n "$RECIPIENTS" ]; then
  { [ -r "$RECIPIENTS" ] && [ -s "$RECIPIENTS" ]; } || fail "the age recipients file is missing, empty or not readable"
  if grep -q 'AGE-SECRET-KEY-' "$RECIPIENTS"; then
    fail "the age recipients file holds a PRIVATE key; only the public age1... line belongs on the server"
  fi
  grep -q '^age1' "$RECIPIENTS" || fail "no age1... public recipient in the age recipients file"
  command -v "$AGE" > /dev/null 2>&1 || fail "age is not installed, and --age-recipients needs it"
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
if [ -n "$RECIPIENTS" ]; then NAME="$NAME.age"; fi
OUT="$DEST/$NAME"
[ ! -e "$OUT" ] || fail "$OUT already exists"
TMP="$DEST/.$NAME.partial"
SHATMP="$DEST/.$NAME.sha256.partial"

# A complete dump starts with the pg_dump banner and ends with its closing line. awk reads to the end
# (no early exit, so no SIGPIPE upstream).
dump_complete() { awk '/^-- PostgreSQL database dump$/ { head = 1 } /^-- PostgreSQL database dump complete$/ { tail = 1 } END { exit !(head && tail) }'; }

# The single quotes keep the variables for the shell INSIDE the container. pipefail makes a failed
# pg_dump fail the pipeline even though gzip succeeds.
dump() { "$DOCKER" exec "$CONTAINER" sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists'; }

if [ -n "$RECIPIENTS" ]; then
  # awk only watches a copy of the plaintext stream (FIFO in the 700 directory); the stream itself goes
  # through gzip into age, so the plaintext never lands on disk.
  FIFO="$DEST/.$NAME.check"
  mkfifo "$FIFO"
  dump_complete < "$FIFO" &
  CHECK_PID=$!
  if ! dump | tee "$FIFO" | gzip -c | "$AGE" -R "$RECIPIENTS" -o "$TMP"; then
    # If tee never opened the FIFO the watcher would wait for a writer forever.
    kill "$CHECK_PID" 2> /dev/null || true
    wait "$CHECK_PID" 2> /dev/null || true
    fail "pg_dump, gzip or age failed"
  fi
  wait "$CHECK_PID" || fail "the dump is empty or incomplete"
  rm -f "$FIFO"; FIFO=""
  [ -s "$TMP" ] || fail "age wrote an empty file"
  [ "$(head -c 21 "$TMP")" = "age-encryption.org/v1" ] || fail "the encrypted copy does not start with the age header"
else
  dump | gzip -c > "$TMP" || fail "pg_dump failed"
  [ -s "$TMP" ] || fail "the dump file is empty"
  gzip -t < "$TMP" || fail "the dump is not a valid gzip file"
  # gzip of nothing is still a 20-byte file, so look inside.
  gzip -dc "$TMP" | dump_complete || fail "the dump is empty or incomplete"
fi

# "<hash>  <name>": `cd <dir>/<slug> && sha256sum -c <name>.sha256` checks the copy later.
HASH="$(sha256sum < "$TMP" | cut -d' ' -f1)"
[ -n "$HASH" ] || fail "sha256sum failed"
printf '%s  %s\n' "$HASH" "$NAME" > "$SHATMP"
chmod 600 "$TMP" "$SHATMP"
mv -f "$SHATMP" "$OUT.sha256"; SHATMP=""
mv -f "$TMP" "$OUT"; TMP=""
SIZE="$(wc -c < "$OUT" | tr -d ' ')"
if [ -n "$RECIPIENTS" ]; then
  echo "backup-hosted: $OUT ($SIZE bytes, encrypted with age)"
else
  echo "backup-hosted: $OUT ($SIZE bytes, NOT encrypted: pass --age-recipients to encrypt)"
fi

# This client's copies, plain and encrypted, newest first (names are UTC timestamps, so name order is age order).
copies() { ls -1 "$DEST" | grep -E '^[0-9]{8}T[0-9]{6}Z\.sql\.gz(\.age)?$' | LC_ALL=C sort -r || true; }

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
