#!/usr/bin/env bash
# Runs ON THE VPS, by hand (monthly, see README). Proves that one copy made by backup-hosted.sh can be
# restored: the copy goes into a SEPARATE scratch database inside the client's own postgres container,
# schema_migrations is counted there, and only the scratch database is dropped afterwards. The client's
# live database is never written, dropped or restored over (same approach as infrastructure/nas/restore-proof.sh).
#
#   restore-proof-hosted.sh <slug> --file <copy>.sql.gz[.age] [--identity -]
#
#   <slug>       HOTEL_CLIENT_SLUG of the client (lowercase letters, digits and dashes).
#   --file       a copy made by backup-hosted.sh (.sql.gz.age, or an old plain .sql.gz); its
#                <copy>.sha256 must sit beside it and match.
#   --identity   required for a .age copy, and only "-": the age PRIVATE key is read from stdin, piped in
#                over ssh from the owner's computer, so it never becomes a file on the VPS. A file path is
#                refused. The script passes stdin to `age -d -i -` only; it never copies, reads or prints it.
#
# Checks (any failure exits non-zero, "RESTORE PROOF FAILED <slug>" is the last stderr line; success
# prints PASS and exits 0):
#   - the copy matches its sha256;
#   - decryption (age), decompression and the restore (psql, ON_ERROR_STOP) all succeed, and the dump has
#     the pg_dump banner and its closing line (checked on the stream; no plaintext is written to disk);
#   - schema_migrations exists in the restored database and has at least one row.
# Only numbers are printed: the row count of schema_migrations and the number of tables. psql errors of
# the restore are counted, not shown, because they can quote rows (guest data).
#
# Everything goes through `docker exec` into the running container; no new container is created,
# nothing is stopped or restarted. User and password come from the environment inside the container.
# The scratch database is named proof_<epoch>_<pid>_<8 hex>, checked against that pattern before it is
# created or dropped; it is the only name any DROP in this script can receive.
#
# Overrides, for the test only: DOCKER, AGE.
set -euo pipefail
umask 077
export LC_ALL=C

DOCKER="${DOCKER:-docker}"
AGE="${AGE:-age}"
SLUG=""; FILE=""; IDENTITY=""; HAS_IDENTITY=0
CONTAINER=""; TMPDB=""; CREATED=0; WORK=""; CHECK_PID=""

# SQL on stdin, run by psql inside the container in database $1 (never empty: no fallback to the live one).
psql_in() {
  [ -n "$1" ] || return 1
  "$DOCKER" exec -i "$CONTAINER" sh -c 'exec psql -U "$POSTGRES_USER" -d "$1" -X -q -At -v ON_ERROR_STOP=1' sh "$1"
}

scratch_ok() { printf '%s' "$1" | grep -Eq '^proof_[0-9]+_[0-9]+_[0-9a-f]{8}$'; }

on_exit() {
  local rc=$?
  if [ -n "$CHECK_PID" ]; then kill "$CHECK_PID" 2> /dev/null || true; fi
  if [ "$CREATED" = 1 ] && scratch_ok "$TMPDB"; then
    echo "DROP DATABASE IF EXISTS \"$TMPDB\" WITH (FORCE)" | psql_in postgres > /dev/null 2>&1 \
      || echo "restore-proof-hosted: could not drop scratch database $TMPDB; drop it by hand" >&2
  fi
  if [ -n "$WORK" ]; then rm -rf "$WORK"; fi
  if [ "$rc" -ne 0 ]; then echo "RESTORE PROOF FAILED ${SLUG:-?}" >&2; fi
  exit "$rc"
}
trap on_exit EXIT

fail() { echo "restore-proof-hosted: FAIL: $*" >&2; exit 1; }
usage() { fail "usage: restore-proof-hosted.sh <slug> --file <copy>.sql.gz[.age] [--identity -]"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --file) [ $# -ge 2 ] || usage; FILE="$2"; shift 2 ;;
    --identity) [ $# -ge 2 ] || usage; IDENTITY="$2"; HAS_IDENTITY=1; shift 2 ;;
    -*) usage ;;
    *) [ -z "$SLUG" ] || usage; SLUG="$1"; shift ;;
  esac
done

case "$SLUG" in
  '' | -* | *[!a-z0-9-]*) SLUG="?"; fail "the slug must be lowercase letters, digits and dashes" ;;
esac
[ "${#SLUG}" -le 63 ] || { SLUG="?"; fail "the slug is longer than 63 characters"; }
if [ "$HAS_IDENTITY" = 1 ] && [ "$IDENTITY" != "-" ]; then
  fail "--identity accepts only - (the private key piped on stdin); a key file on the server is not allowed"
fi
[ -n "$FILE" ] || usage
case "$FILE" in -*) fail "--file must not start with a dash" ;; esac
[ -s "$FILE" ] || fail "$FILE is missing or empty"
case "$FILE" in
  *.sql.gz.age) ENC=1 ;;
  *.sql.gz) ENC=0 ;;
  *) fail "--file must be a .sql.gz or .sql.gz.age copy made by backup-hosted.sh" ;;
esac
if [ "$ENC" = 1 ]; then
  [ "$HAS_IDENTITY" = 1 ] || fail "an encrypted copy needs --identity - (the private key piped on stdin)"
  command -v "$AGE" > /dev/null 2>&1 || fail "age is not installed, and an encrypted copy needs it"
else
  [ "$HAS_IDENTITY" = 0 ] || fail "--identity is only for a .age copy"
fi

# The sha256 file holds "<hash>  <name>"; the hash is compared directly, so the copy may have been moved.
[ -s "$FILE.sha256" ] || fail "$FILE.sha256 is missing"
WANT="$(head -n 1 "$FILE.sha256" | cut -d' ' -f1)"
printf '%s' "$WANT" | grep -Eq '^[0-9a-f]{64}$' || fail "$FILE.sha256 does not hold a sha256"
GOT="$(sha256sum < "$FILE" | cut -d' ' -f1)"
[ "$GOT" = "$WANT" ] || fail "the copy does not match its sha256 (damaged or changed)"

FOUND="$("$DOCKER" ps -a --filter "label=com.docker.compose.project=hotel-$SLUG" \
  --filter label=com.docker.compose.service=postgres --format '{{.Names}}' < /dev/null)" || fail "docker ps failed"
[ -n "$FOUND" ] || fail "no postgres container for project hotel-$SLUG"
[ "$(printf '%s\n' "$FOUND" | wc -l)" -eq 1 ] || fail "more than one postgres container for project hotel-$SLUG"
CONTAINER="$FOUND"
[ "$("$DOCKER" inspect -f '{{.State.Running}}' "$CONTAINER" < /dev/null)" = "true" ] || fail "$CONTAINER is not running"

TMPDB="proof_$(date +%s)_$$_$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
scratch_ok "$TMPDB" || fail "scratch name '$TMPDB' does not match the proof_ pattern"

WORK="$(mktemp -d)"
CREATED=1
echo "CREATE DATABASE \"$TMPDB\"" | psql_in postgres > /dev/null || fail "could not create scratch database $TMPDB"
echo "restore-proof-hosted: restoring into scratch database $TMPDB"

# The plaintext SQL. With "-" age reads the identity from this script's stdin, which nothing before
# this point has read (every docker call above has its own stdin).
plain() {
  if [ "$ENC" = 1 ]; then "$AGE" -d -i "$IDENTITY" "$FILE" | gzip -dc; else gzip -dc < "$FILE"; fi
}

mkfifo "$WORK/check"
awk '/^-- PostgreSQL database dump$/ { head = 1 } /^-- PostgreSQL database dump complete$/ { tail = 1 } END { exit !(head && tail) }' < "$WORK/check" &
CHECK_PID=$!
RESTORE_OK=1
plain | tee "$WORK/check" | psql_in "$TMPDB" > /dev/null 2> "$WORK/restore.err" || RESTORE_OK=0
if [ "$RESTORE_OK" = 0 ]; then kill "$CHECK_PID" 2> /dev/null || true; fi
COMPLETE=1
wait "$CHECK_PID" 2> /dev/null || COMPLETE=0
CHECK_PID=""
if [ "$RESTORE_OK" = 0 ]; then
  fail "decryption, decompression or the restore failed ($(grep -c . "$WORK/restore.err" || true) psql error lines, not shown: they can quote guest data)"
fi
[ "$COMPLETE" = 1 ] || fail "the copy is empty or incomplete (no pg_dump banner or closing line)"

COUNTS="$(echo "SELECT (SELECT count(*) FROM schema_migrations) || '|' || (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE');" \
  | psql_in "$TMPDB" 2> /dev/null)" || fail "schema_migrations is missing in the restored copy"
MIG="${COUNTS%%|*}"; TABLES="${COUNTS##*|}"
case "$MIG" in '' | *[!0-9]*) fail "unexpected answer for the schema_migrations count" ;; esac
case "$TABLES" in '' | *[!0-9]*) fail "unexpected answer for the table count" ;; esac
[ "$MIG" -gt 0 ] || fail "schema_migrations is empty in the restored copy"

echo "restore-proof-hosted: PASS: $SLUG, the copy restores; schema_migrations has $MIG rows, $TABLES tables in schema public"
