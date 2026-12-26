# Hosted hotel installation

One isolated stack (api, web, PostgreSQL) per client on the VPS. It is not multi-tenant and shares
nothing with other clients. The repo deploys nothing: the operator runs these steps.

## Before you start

- Backups run only once the operator installs the cron line from "Backup" below; the cron user needs docker
  access and write access to the backup dir. The copies stay on the same disk as the database volume
  `hotel-<slug>-postgres-data`, so a lost disk or VPS loses both until the operator ships copies off the VPS.
  Set that up before hosting a client who needs it.
- The image: the owner publishes a release image and passes its ref as `HOTEL_IMAGE`. No registry
  is chosen yet (plan H8).

## Steps

1. In the Centralni admin create the client and a subscription for product `hotel`, then an
   installation with kind `hosted` and copy its activation code. The plan must carry the limits
   `rooms` and `users`.
2. Copy `hotel-hosted.env.example` to `<slug>.env`, set `chmod 600`, fill every value. Take
   `HOTEL_ROOT_KEYSET` from `GET /v1/keys` of the centre and generate a fresh `HOTEL_SECRET_KEY`
   and database password for this client.
3. Start it: `docker compose -f docker-compose.hosted.yml --env-file <slug>.env up -d --wait`.
4. Read the setup token from the API log: `docker compose -f docker-compose.hosted.yml --env-file <slug>.env logs api | grep "Kod za prvo podešavanje"`.
5. Put the reverse proxy (HTTPS) in front of `127.0.0.1:<HOTEL_WEB_PORT>`, open the reception
   site, go to `/aktivacija`, enter the setup token and the activation code.

## Notes

- Ports are bound to `127.0.0.1` on purpose; only the reverse proxy reaches them.
- `CENTRAL_ADMIN_ALLOW_HTTP` is not set: the centre must be reached over https.
- The api runs with `HOTEL_ENV=production` (fixed in the compose file). `apps/hotel-api/src/production-guard.ts`
  then refuses to start unless `CENTRAL_ADMIN_URL` is exactly `https://admin.ald1n.com` (the compose default),
  `HOTEL_ROOT_KEYSET` holds only the production root keys and `HOTEL_SECRET_KEY` is set. A refused start keeps the
  container up with `/health` 503 and the reason in `docker compose … logs api`. `PRODUCTION_ROOT_PUBLIC_KEYS`
  holds the single production root key, so an empty root list no longer blocks a hosted start; `HOTEL_ROOT_KEYSET`
  must carry the same key, and the list must be extended when the root is rotated.
- `HOTEL_WEB_ORIGIN` is required: the public https origin of the reception site, e.g. `https://recepcija.hotel.rs`
  (a comma-separated list is allowed; no http, wildcard or path). Compose refuses to start without it, and the
  guard refuses any value that is not a list of https origins.
- Several clients on one VPS need different `HOTEL_API_PORT` and `HOTEL_WEB_PORT`.
- Updating is manual: set the new `HOTEL_IMAGE` and run `up -d` again. Run
  `backup-hosted.sh <slug> --dir <backup dir> --keep 14 --age-recipients /etc/hotel-backup/age-recipients.txt` first (the same flags
  as the cron line): the api migrates during its start, and only that
  copy can undo a migration. Before changing `HOTEL_IMAGE`, keep the old value with the date as a comment in
  `<slug>.env` (`# until <UTC date>: HOTEL_IMAGE=<old ref>`): a restore needs the image that ran with the copy.
  The volume `hotel-<slug>-spool` holds crash reports written while the process was dying; it survives the
  recreated container, so a crash of the old version is still reported by the new one.

## Backup

`backup-hosted.sh <slug> --age-recipients <file> [--env-file <slug>.env] [--dir <backup dir>] [--keep N] [--min-ratio P]`
copies one client's database, encrypted, while the stack runs. Encryption is required: without
`--age-recipients` (or `HOTEL_BACKUP_AGE_RECIPIENTS`) the script stops before any docker call with
`BACKUP FAILED <slug>`. It finds the postgres container of compose project `hotel-<slug>` by its labels and runs
`pg_dump --clean --if-exists` through `docker exec` (never `docker run`, nothing is stopped). User, database and
password stay inside the container. `--env-file` is optional: only its `HOTEL_CLIENT_SLUG` line is read, and it
must equal `<slug>`.

- Copies go to `<backup dir>/<slug>/<UTC yyyymmddThhmmssZ>.sql.gz.age`, each with a `.sha256` file beside it,
  computed over the encrypted file. The default backup dir is `/var/backups/hotel-hosted`. The client directory
  is `700` and the files are `600`.
- A copy lands only after the checks. The pg_dump banner and closing line are checked on the plaintext stream
  before it is encrypted (no plaintext touches the disk), and the stored file must start with the age header. It
  cannot be `gzip -t`-ed afterwards without the private key, so the gzip check is gzip's own exit status. Until
  then it is a hidden `.partial` file, removed on failure.
- Older plain `<ts>.sql.gz` copies (written before encryption was required) are still read, rotated and
  accepted by the restore proof and the restore below; no new plain copy is written.
- The 14 newest copies stay (`--keep`, default 14). Old ones are removed only after a new copy passed the checks.
  Use the same `--keep 14` in every call, cron, by hand and before a restore: a smaller value in one manual run
  deletes copies the cron line would have kept.
- Size check (`--min-ratio`, percent, default 50, `0` switches it off): when the new copy is smaller than 50%
  of the previous newest good copy (its sha256 still matches), the database was probably emptied. The new copy
  is kept and marked `<name>.small`, nothing is rotated, stderr says
  `backup-hosted: WARNING smaller than previous copy…`, and the run fails with `BACKUP FAILED <slug>`. A copy
  marked `.small` is never the yardstick, so an empty database keeps failing every night. The compressed sizes
  are compared (simpler than decompressing both; the compression ratio of one client's dump barely changes).
  The first copy has nothing to compare with and passes. If the data really shrank (a client cleaned up), run
  once by hand with `--min-ratio 0`. Rotation never counts or removes a copy marked `.small`; the operator deletes
  it by hand (the copy, its `.sha256` and `.small`) once it is confirmed that the database really is smaller.
- A lock directory `<backup dir>/<slug>/.lock` stops two runs for one client. If a run was killed, the next
  ones fail until the operator removes that directory.
- Any failure exits non-zero and the last stderr line is `BACKUP FAILED <slug>`.

### Encryption (age)

The recipients are the SAME as for the Centralni admin backup: the owner's two public age keys. One file serves
every client on the VPS. The private keys stay with the owner and never come to the server. The file itself is
not in the repo.

1. Make the file from the owner's two public keys, one `age1…` line per recipient (comment lines with `#` are
   allowed). Each public key comes from its private key on the owner's own computer:
   `age-keygen -y <private key file>` prints the `age1…` line.
2. Put it on the VPS at `/etc/hotel-backup/age-recipients.txt` (directory `700`, file `600`, owned by the user
   that runs the cron line). Pass it as `--age-recipients /etc/hotel-backup/age-recipients.txt` in every call, or
   set `HOTEL_BACKUP_AGE_RECIPIENTS` (the option wins).
3. The script refuses to run when the file is missing or unreadable, has no `age1…` line, holds a private key
   (`AGE-SECRET-KEY-`), or `age` is not installed.

Either private key decrypts every copy; if both are lost, so are the copies.

Cron, one line per client (all paths are placeholders; the script locks itself, `flock` also stops a run that
would wait behind a hung one):

```
15 3 * * * flock -n /run/lock/hotel-backup-<slug> <hotel dir>/backup-hosted.sh <slug> --env-file <hotel dir>/<slug>.env --dir <backup dir> --keep 14 --age-recipients /etc/hotel-backup/age-recipients.txt >> <log dir>/hotel-backup-<slug>.log 2>&1 || <alarm command> "BACKUP FAILED <slug>"
```

The alarm command is the operator's (mail, Telegram, monitoring). The script makes no network calls. Give each
client its own minute if several share a VPS.

Check a copy by hand: `cd <backup dir>/<slug> && sha256sum -c <name>.sha256` (for an old plain `.sql.gz` also
`gzip -t <name>`). An `.age` copy is only really checked by the restore proof below.

### Monthly restore proof

`restore-proof-hosted.sh <slug> --file <copy> [--identity -]` restores one copy into a scratch database
`proof_…` inside the client's own postgres container and drops it afterwards. The live database is not touched
and no container is created or stopped. It checks the sha256, decrypts (age) and decompresses on the stream, needs
the pg_dump banner and closing line, refuses a dump with `\connect` (or any other psql meta-command) or
`CREATE`/`DROP DATABASE` before that line reaches psql, and passes only when `schema_migrations` exists and has
rows. psql errors are counted, never written to disk or shown. It prints only
numbers (rows of `schema_migrations`, number of tables). Any failure exits non-zero with
`RESTORE PROOF FAILED <slug>` as the last stderr line.

Run it the first time RIGHT AFTER the first encrypted copy of each client: with a wrong public key in the
recipients file every night writes a copy nobody can decrypt, and after 14 nights rotation has removed the last
copy from before. After that,
once a month per client, and after any change of the keys or of the backup script:

1. Pick the newest copy: `ls -1 <backup dir>/<slug>/ | grep -E 'Z\.sql\.gz(\.age)?$' | tail -n 1`. The scratch
   database lives on the client's live postgres volume, and a full volume stops the live database too. Compare
   the free space (`df -h` on the Docker data directory) with the database size (`C` as in "Restore" below:
   `C exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres -At -c "SELECT pg_size_pretty(pg_database_size('"'"'hotel'"'"'))"'`)
   and stop if it is not at least twice that. A run killed with `kill -9` can leave a `proof_…` database behind:
   list them with `\l` and drop only names of that form.
2. The owner runs it from the computer that holds a private key, piped over ssh so the key never becomes a file
   on the VPS. `--identity` accepts only `-` (stdin); a file path is refused.
   ```
   ssh <vps> '<hotel dir>/restore-proof-hosted.sh <slug> --file <backup dir>/<slug>/<copy>.sql.gz.age --identity -' < <private key file>
   ```
   An old plain `.sql.gz` copy needs no `--identity`. Check that `--file` is a copy of this `<slug>`: the script
   restores any copy it is given into that client's container.
3. Note the date and the PASS line. A FAIL means the backups cannot be trusted: treat it like `BACKUP FAILED`.

The proof runs while the stack runs; it adds load to the client's postgres for the length of the restore, so run
it outside the busy hours. Nothing reminds anyone to run it (no schedule, no alarm when it was skipped).

### Restore

Restoring replaces the client's data with the copy. Everything written after the copy is lost. The copy only
works with the same `HOTEL_SECRET_KEY` the client had when it was taken (it encrypts the installation key in the
database), so keep `<slug>.env`. The operator runs these steps on the VPS. It is the operator's stack, so
stopping its api and web is the operator's call. `C` stands for
`docker compose -f docker-compose.hosted.yml --env-file <slug>.env`.

1. Copy the chosen `<copy>` (`.sql.gz.age`, or an old plain `.sql.gz`) and its `.sha256` out of
   `<backup dir>/<slug>/` into a private directory (`700`). The next step rotates copies and could remove the
   oldest one.
2. Take a copy of the current state: `backup-hosted.sh <slug> --dir <backup dir> --keep 14 --age-recipients
   /etc/hotel-backup/age-recipients.txt` (the same flags as cron). If the database was emptied, this ends with the size WARNING and
   `BACKUP FAILED`; the copy is still kept and nothing is rotated, so go on. Then check the copy to restore, in the
   private directory: `sha256sum -c`, and run the restore proof on it (above). Note which `HOTEL_IMAGE` ran when
   that copy was taken (the dated comments in `<slug>.env`, see "Notes").
3. Stop api and web, so nothing writes during the restore: `C stop api web`. Never restore under a running api.
4. Restore into a NEW database, not over the live one (an older `--clean` dump would leave newer tables behind):
   ```
   C exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" hotel_restore'
   ```
   Then decrypt on the stream, the private key piped over ssh from the owner's computer (the plaintext never
   lands on the VPS disk). Give the FULL path of the copy from step 1. `set -o pipefail` is required: without it
   a failed `age` or `gunzip` feeds psql an empty input, and psql reports success. The remote login shell
   must be bash (`set -o pipefail` is not in every `sh`).
   ```
   ssh <vps> 'set -o pipefail; cd <hotel dir> && age -d -i - <private dir>/<copy>.sql.gz.age | gunzip -c | docker compose -f docker-compose.hosted.yml --env-file <slug>.env exec -T postgres sh -c '"'"'psql -U "$POSTGRES_USER" -d hotel_restore -X -q -v ON_ERROR_STOP=1 --single-transaction'"'"'; echo "exit $?"' < <private key file>
   ```
   Go on only when it prints `exit 0`. An old plain `.sql.gz` copy needs no key, on the VPS in bash:
   `set -o pipefail; gunzip -c <private dir>/<copy>.sql.gz | C exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d hotel_restore -X -q -v ON_ERROR_STOP=1 --single-transaction'; echo "exit $?"`.
   Any error stops the restore and leaves `hotel_restore` incomplete. Drop it (`dropdb`) and look at the error.
5. Look at it: `C exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d hotel_restore -c "SELECT count(*) FROM schema_migrations"'`
   must show rows. Count the rows of a table the client uses every day too.
6. Swap names. Connect to the `postgres` database, because a database cannot be renamed while you are connected
   to it:
   ```
   C exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE hotel RENAME TO hotel_before_restore" -c "ALTER DATABASE hotel_restore RENAME TO hotel"'
   ```
7. Put the old image back: set `HOTEL_IMAGE` in `<slug>.env` to the image that ran when the copy was taken
   (step 2), and keep the current value as a dated comment. Without this, `up -d` starts the newer image on the
   older database. Move to the newer image later as a normal update, with a fresh backup first.
8. Start again: `C up -d --wait`. Check `/health` and log in.
9. Keep `hotel_before_restore` until the client confirms the data. Then drop it:
   `C exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" hotel_before_restore'`.

To go back on step 6, stop api and web, rename the other way and set `HOTEL_IMAGE` back to the value from
before step 7.

### Open (waiting for the owner)

- Business tables in the restore proof: it only counts `schema_migrations` and tables. Which tables must hold
  rows (the production prep doc names `reservation` and `folio_document`, names not checked) is not decided.
- Off-VPS copy: no destination yet. A copy on the same disk does not survive a lost disk or VPS. Nothing ships
  copies elsewhere until the owner names a target.
- Who notices a skipped monthly restore proof, and a backup that never ran at all (cron missing, VPS off):
  `BACKUP FAILED` only covers a run that started. This is A6 in LICENSING-100.

### Not solved yet

- The dump stays plain SQL (`pg_dump --clean --if-exists`), not the `-Fc` of the proposal in
  `docs/deploy/hotel-produkcija-priprema.md` section 3.2.
- Only the database is copied. The crash spool volume is not, and neither is `<slug>.env`: keep
  `HOTEL_SECRET_KEY` apart from the copies (password manager), or the copies are useless after a lost disk.
- Not verified: what the Centralni admin does with the heartbeat of a hotel whose database went back to an
  older copy (its heartbeat counter goes back too). Watch the api log after a restore.
