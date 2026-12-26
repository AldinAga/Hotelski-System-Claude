#!/usr/bin/env bash
# Runs ON THE NAS (deploy.sh runs the copy from the deployed ref,
# /volume1/ci/hotel/deploy/infrastructure/nas/hotel-env.sh). Completes
# /volume1/ci/hotel/hotel.env for hotel-api, add-only:
#
#   HOTEL_SECRET_KEY   32 random bytes, base64url; made once, never changed
#                      (it encrypts the installation's private key in the database)
#   HOTEL_ROOT_KEYSET  GET http://192.168.1.199:4100/v1/keys, base64 of the JSON,
#                      pinned once. STAGING ONLY: this is the staging Admin Panel's
#                      root. Production never runs this script; its root comes from
#                      the owner (docs/produkcija-licenca.md), and hotel-api with
#                      HOTEL_ENV=production refuses this staging root.
#   DATABASE_URL       postgres://<user>:<password>@hotel-postgres-claude:5432/<db>,
#                      built from the HOTEL_POSTGRES_* lines already in the file
#   HUB_DATABASE_URL   postgres://...@hotel-hub-postgres-claude:5432/<db>, from the
#                      HOTEL_HUB_POSTGRES_* lines (compose defaults when absent)
#   HUB_INTERNAL_TOKEN, HUB_PAYMENT_MOCK_SECRET
#                      32 random bytes each, base64url; made once
#   HUB_WEB_INTERNAL_URL
#                      http://hotel-hub-web-claude:3000 (the hub calls its
#                      /internal/revalidate there, inside hotel-network-claude)
#   HUB_ROOT_KEYSET, HUB_CENTRAL_ADMIN_URL, HUB_CENTRAL_ADMIN_TOKEN
#                      NOT generated: the owner adds them. Missing ones get a
#                      commented placeholder once and a WARNING naming the keys.
#
# A key that is already present is never rewritten; a key whose line has an
# empty value stops the script (see has/blank below). No value is ever printed:
# the script reports key names only. The file stays mode 600.
set -euo pipefail
umask 077

F="${HOTEL_ENV_FILE:-/volume1/ci/hotel/hotel.env}" # override: scripts/hotel-env.test.mjs
KEYS_URL=http://192.168.1.199:4100/v1/keys

if [ ! -f "$F" ]; then
  echo "   $F does not exist; it is created once by hand (see CLAUDE.md)" >&2
  exit 1
fi

# Without a final newline the first appended line would be glued onto the last
# existing value (and change a password); end the file with one first.
if [ -s "$F" ] && [ -n "$(tail -c1 "$F")" ]; then printf '\n' >> "$F"; fi

# A key counts as present only with a non-blank value. A line that names the key
# but has no value (`KEY=` or `KEY=   `) is neither kept nor rewritten: a second
# `KEY=` line would leave two definitions whose winner depends on the reader,
# and editing the file in place is exactly what this script never does. So it
# stops and names the key (never a value); a person removes that line by hand.
has() { grep -q "^$1=[^[:space:]]" "$F"; }
blank() { grep -q "^$1=[[:space:]]*$" "$F"; }
val() { grep -m1 "^$1=" "$F" | cut -d= -f2-; }

for k in HOTEL_SECRET_KEY HOTEL_ROOT_KEYSET DATABASE_URL HUB_DATABASE_URL; do
  if ! has "$k" && blank "$k"; then
    echo "   $k is in $F with an empty value; remove that line by hand and deploy again" >&2
    exit 1
  fi
done

if has HOTEL_SECRET_KEY; then
  echo "   HOTEL_SECRET_KEY present, kept"
else
  key="$(head -c 32 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '=')"
  if [ "${#key}" -ne 43 ]; then echo "   could not generate HOTEL_SECRET_KEY" >&2; exit 1; fi
  printf 'HOTEL_SECRET_KEY=%s\n' "$key" >> "$F"
  unset key
  echo "   HOTEL_SECRET_KEY added"
fi

if has HOTEL_ROOT_KEYSET; then
  echo "   HOTEL_ROOT_KEYSET present, kept"
else
  keyset="$(curl -sf --max-time 20 "$KEYS_URL")" || { echo "   $KEYS_URL is not reachable" >&2; exit 1; }
  if ! printf '%s' "$keyset" | grep -q '"type":"keyset"'; then
    echo "   $KEYS_URL did not answer with a signed key set" >&2
    exit 1
  fi
  printf 'HOTEL_ROOT_KEYSET=%s\n' "$(printf '%s' "$keyset" | base64 -w0)" >> "$F"
  unset keyset
  echo "   HOTEL_ROOT_KEYSET added"
fi

if has DATABASE_URL; then
  echo "   DATABASE_URL present, kept"
else
  user="$(val HOTEL_POSTGRES_USER)"
  pass="$(val HOTEL_POSTGRES_PASSWORD)"
  db="$(val HOTEL_POSTGRES_DB)"
  # Only URL-safe values go into a URL unescaped.
  for part in "$user" "$pass" "$db"; do
    case "$part" in
      '' | *[!A-Za-z0-9_-]*)
        echo "   HOTEL_POSTGRES_USER/PASSWORD/DB missing or not URL-safe; DATABASE_URL not written" >&2
        exit 1
        ;;
    esac
  done
  printf 'DATABASE_URL=postgres://%s:%s@hotel-postgres-claude:5432/%s\n' "$user" "$pass" "$db" >> "$F"
  unset user pass db
  echo "   DATABASE_URL added"
fi

# hotel-hub (phase 3). Its own database, never DATABASE_URL above.
if has HUB_DATABASE_URL; then
  echo "   HUB_DATABASE_URL present, kept"
else
  # The same fallbacks as the hub-postgres service in docker-compose.yml, so the
  # URL names the user, password and database the container was created with.
  # `|| true`: a missing line makes grep fail, which set -e would turn into a silent exit.
  user="$(val HOTEL_HUB_POSTGRES_USER || true)"; user="${user:-hotel_hub}"
  pass="$(val HOTEL_HUB_POSTGRES_PASSWORD || true)"; pass="${pass:-hotel_hub_dev}"
  db="$(val HOTEL_HUB_POSTGRES_DB || true)"; db="${db:-hotel_hub}"
  for part in "$user" "$pass" "$db"; do
    case "$part" in
      *[!A-Za-z0-9_-]*)
        echo "   HOTEL_HUB_POSTGRES_USER/PASSWORD/DB not URL-safe; HUB_DATABASE_URL not written" >&2
        exit 1
        ;;
    esac
  done
  if ! has HOTEL_HUB_POSTGRES_PASSWORD; then
    echo "   note: HOTEL_HUB_POSTGRES_PASSWORD is not in $F; HUB_DATABASE_URL uses the compose default"
  fi
  printf 'HUB_DATABASE_URL=postgres://%s:%s@hotel-hub-postgres-claude:5432/%s\n' "$user" "$pass" "$db" >> "$F"
  unset user pass db
  echo "   HUB_DATABASE_URL added"
fi

# Random secrets of the hub: the token hotel-api and the hub share for internal
# calls, and the signing secret of the mock payment provider (Task 14).
for k in HUB_INTERNAL_TOKEN HUB_PAYMENT_MOCK_SECRET; do
  if ! has "$k" && blank "$k"; then
    echo "   $k is in $F with an empty value; remove that line by hand and deploy again" >&2
    exit 1
  fi
  if has "$k"; then
    echo "   $k present, kept"
    continue
  fi
  key="$(head -c 32 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '=')"
  if [ "${#key}" -ne 43 ]; then echo "   could not generate $k" >&2; exit 1; fi
  printf '%s=%s\n' "$k" "$key" >> "$F"
  unset key
  echo "   $k added"
done

# Not a secret: where hotel-hub-web listens inside the Docker network.
if ! has HUB_WEB_INTERNAL_URL && blank HUB_WEB_INTERNAL_URL; then
  echo "   HUB_WEB_INTERNAL_URL is in $F with an empty value; remove that line by hand and deploy again" >&2
  exit 1
fi
if has HUB_WEB_INTERNAL_URL; then
  echo "   HUB_WEB_INTERNAL_URL present, kept"
else
  printf 'HUB_WEB_INTERNAL_URL=http://hotel-hub-web-claude:3000\n' >> "$F"
  echo "   HUB_WEB_INTERNAL_URL added"
fi

# Values the owner supplies; this script never invents them. The hub starts without
# them (compose passes an empty string) but tenant licence checks stay "not
# configured" (/health 503). A commented placeholder is written once so the owner
# sees the name; every deploy warns with the names only.
#   HUB_ROOT_KEYSET          base64 of the Admin Panel's signed key set (public keys)
#   HUB_CENTRAL_ADMIN_URL    Admin Panel address (staging address: CLAUDE.md)
#   HUB_CENTRAL_ADMIN_TOKEN  hosted_service token for product hotel
missing=""
for k in HUB_ROOT_KEYSET HUB_CENTRAL_ADMIN_URL HUB_CENTRAL_ADMIN_TOKEN; do
  if has "$k"; then
    echo "   $k present, kept"
    continue
  fi
  missing="$missing $k"
  if ! grep -q "^#* *$k=" "$F"; then
    # Bare "# KEY=": uncommenting it by hand gives an empty value, never text.
    printf '# Owner fills in the next line (remove the #, add the value after =)\n# %s=\n' "$k" >> "$F"
  fi
done
if [ -n "$missing" ]; then
  echo "   WARNING: the owner must add to $F (hub licence check stays off until then):$missing" >&2
fi

chmod 600 "$F"
echo "   hotel.env keys: $(grep -v '^#' "$F" | grep '=' | cut -d= -f1 | tr '\n' ' ')"
