#!/usr/bin/env bash
# Runs ON THE NAS, by hand. Proves that a database copy can be restored: the copy goes into a
# SEPARATE scratch database inside the same Postgres container, the scratch database is compared
# with the live one, and only the scratch database is dropped afterwards. The live database is
# only read (SELECT, pg_dump); it is never written, dropped or restored over.
#
#   restore-proof.sh --db hotel|hub [--file <dump.sql.gz>] [--dry-run]
#
#   --db hotel   service `postgres`     (container hotel-postgres-claude)
#   --db hub     service `hub-postgres` (container hotel-hub-postgres-claude)
#   --file F     a copy made by backup-db.sh (<sha>.sql.gz). Without it the script takes a fresh
#                dump of the live database the same way backup-db.sh does, and restores that.
#   --dry-run    prints what would be done and calls nothing (not even docker).
#
# Checks (any failure prints FAIL and exits 1; success prints PASS and exits 0):
#   - the dump is complete (pg_dump banner and closing line) and the restore ends without error;
#   - fresh dump: row count of every table in schema public and every schema_migrations
#     (name, content_hash) row equal the live database. Run it when the system is quiet: a write
#     between the dump and the comparison is a false FAIL, and the answer is to run it again.
#   - --file: the copy is older than the live database, so row counts are only listed; every
#     (name, content_hash) in the restored schema_migrations must exist unchanged in the live one.
#
# Everything goes through `docker exec` into the running container; no new container is created,
# nothing is stopped or restarted. User and database come from the environment inside the
# container; no password is read, passed or printed. The scratch database is named
# proof_<epoch>_<pid>_<8 hex>, checked against that pattern before it is created or dropped, and it
# is the only name any DROP in this script can receive.
#
# Overrides, for the test only: DOCKER.
set -euo pipefail
umask 077

DOCKER="${DOCKER:-/usr/local/bin/docker}"

usage() { echo "usage: restore-proof.sh --db hotel|hub [--file <dump.sql.gz>] [--dry-run]" >&2; exit 2; }

DB=""; FILE=""; DRY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --db) [ $# -ge 2 ] || usage; DB="$2"; shift 2 ;;
    --file) [ $# -ge 2 ] || usage; FILE="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    *) usage ;;
  esac
done
case "$DB" in
  hotel) SERVICE=postgres ;;
  hub) SERVICE=hub-postgres ;;
  *) usage ;;
esac

TMPDB="proof_$(date +%s)_$$_$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
if ! printf '%s' "$TMPDB" | grep -Eq '^proof_[0-9]+_[0-9]+_[0-9a-f]{8}$'; then
  echo "restore-proof: scratch name '$TMPDB' does not match the proof_ pattern" >&2; exit 1
fi

if [ "$DRY" = 1 ]; then
  echo "restore-proof: dry run, nothing is executed (no docker call)"
  echo "  1. find the container of service $SERVICE in compose project claude-hotel; it must be running"
  if [ -n "$FILE" ]; then
    echo "  2. use the copy $FILE (must exist and be complete)"
  else
    echo "  2. pg_dump the live database through docker exec into a private temp dir (same options as backup-db.sh)"
  fi
  echo "  3. CREATE DATABASE $TMPDB (scratch, never the live name)"
  echo "  4. restore the copy into $TMPDB with psql (ON_ERROR_STOP)"
  echo "  5. compare row counts per table and schema_migrations (name, content_hash) with the live database (read only)"
  echo "  6. drop only the scratch database $TMPDB and remove the temp dir, whatever the result"
  echo "  7. print PASS (exit 0) or FAIL (exit 1)"
  exit 0
fi

fail() { echo "restore-proof: FAIL: $*" >&2; exit 1; }

if [ -n "$FILE" ] && [ ! -s "$FILE" ]; then fail "$FILE is missing or empty"; fi

CONTAINER="$("$DOCKER" ps -a --filter label=com.docker.compose.project=claude-hotel \
  --filter label=com.docker.compose.service="$SERVICE" --format '{{.Names}}')"
[ -n "$CONTAINER" ] || fail "no container for service $SERVICE"
if [ "$("$DOCKER" inspect -f '{{.State.Running}}' "$CONTAINER")" != "true" ]; then
  fail "$CONTAINER is not running"
fi

WORK="$(mktemp -d)"
CREATED=0
cleanup() {
  local rc=$?
  if [ "$CREATED" = 1 ]; then
    echo "DROP DATABASE IF EXISTS \"$TMPDB\" WITH (FORCE)" | psql_in postgres >/dev/null \
      || echo "restore-proof: could not drop scratch database $TMPDB; drop it by hand" >&2
  fi
  rm -rf "$WORK"
  exit "$rc"
}
trap cleanup EXIT

# SQL on stdin, run by psql inside the container. $1 = database; empty = the container's own.
psql_in() {
  "$DOCKER" exec -i "$CONTAINER" sh -c 'exec psql -U "$POSTGRES_USER" -d "${1:-$POSTGRES_DB}" -X -q -At -F "|" -v ON_ERROR_STOP=1' sh "$1"
}

# One line per table (row count) and per applied migration; sorted so two snapshots can be diffed.
SNAP_SQL="SELECT 'rows|' || t.table_name || '|' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text FROM information_schema.tables t WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE';
SELECT 'mig|' || name || '|' || coalesce(content_hash, '') FROM schema_migrations;"
snapshot() { printf '%s\n' "$SNAP_SQL" | psql_in "$1" | LC_ALL=C sort; }

if [ -n "$FILE" ]; then
  DUMP="$FILE"
else
  DUMP="$WORK/live.sql.gz"
  echo "restore-proof: dumping live $SERVICE"
  "$DOCKER" exec "$CONTAINER" sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' \
    | gzip -c > "$DUMP" || fail "pg_dump of the live database failed"
fi
if ! gzip -dc "$DUMP" | awk '/^-- PostgreSQL database dump$/ { head = 1 } /^-- PostgreSQL database dump complete$/ { tail = 1 } END { exit !(head && tail) }'; then
  fail "the copy is empty or incomplete"
fi

CREATED=1
echo "CREATE DATABASE \"$TMPDB\"" | psql_in postgres >/dev/null || fail "could not create scratch database $TMPDB"
echo "restore-proof: restoring into scratch database $TMPDB"
if ! gzip -dc "$DUMP" | psql_in "$TMPDB" >/dev/null 2>"$WORK/restore.err"; then
  head -n 3 "$WORK/restore.err" >&2
  fail "the restore stopped with an error"
fi

snapshot "$TMPDB" > "$WORK/restored.txt" || fail "could not read the restored database"
snapshot "" > "$WORK/live.txt" || fail "could not read the live database"

grep -c '^rows|' "$WORK/restored.txt" >/dev/null || fail "the restored database has no tables"
grep -c '^mig|' "$WORK/restored.txt" >/dev/null || fail "the restored database has no applied migrations"

if [ -z "$FILE" ]; then
  if ! diff "$WORK/live.txt" "$WORK/restored.txt" > "$WORK/diff.txt"; then
    head -n 10 "$WORK/diff.txt" >&2
    fail "row counts or schema_migrations differ between the live database and its restore"
  fi
  echo "restore-proof: PASS: $(grep -c '^rows|' "$WORK/restored.txt") tables and $(grep -c '^mig|' "$WORK/restored.txt") migrations equal the live database"
else
  grep '^mig|' "$WORK/restored.txt" > "$WORK/restored.mig"
  grep '^mig|' "$WORK/live.txt" > "$WORK/live.mig" || true
  MISSING="$(LC_ALL=C comm -23 "$WORK/restored.mig" "$WORK/live.mig")"
  if [ -n "$MISSING" ]; then
    printf '%s\n' "$MISSING" | head -n 10 >&2
    fail "migrations in the copy that the live database does not have unchanged"
  fi
  grep '^rows|' "$WORK/restored.txt" | sed 's/^/   restored /'
  echo "restore-proof: PASS: the copy restores; $(grep -c '^rows|' "$WORK/restored.txt") tables, $(grep -c '^mig|' "$WORK/restored.txt") migrations, all present in the live database (row counts listed above, not compared)"
fi
