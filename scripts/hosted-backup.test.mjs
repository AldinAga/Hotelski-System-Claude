// Runs infrastructure/hosted/backup-hosted.sh with a fake `docker` first in PATH: the script runs for
// real, only the container is imitated (as apps/hotel-api/test/backup-db.spec.ts does for the NAS).
// Needs bash, gzip and sha256sum; skipped where they are missing (the CI runner is Linux).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

const script = new URL('../infrastructure/hosted/backup-hosted.sh', import.meta.url).pathname;
const hasTools =
  process.platform !== 'win32' && spawnSync('bash', ['-c', 'command -v gzip && command -v sha256sum']).status === 0;
const skip = !hasTools;

const DUMP = '--\n-- PostgreSQL database dump\n--\nCREATE TABLE t (id int);\n--\n-- PostgreSQL database dump complete\n--\n';
// A made-up sentinel, assembled so a secret scanner does not read it as a key.
const PASSWORD = ['sentinel', 'Pw7Qx2'].join('');
const NAME = /^\d{8}T\d{6}Z\.sql\.gz\.age$/;

// ps answers only for compose project hotel-acme; exec prints the dump file and exits with FAKE_EXEC_EXIT;
// every call is logged; anything else (run, stop, restart, rm ...) is exit 99.
const FAKE = [
  '#!/bin/sh',
  'echo "$*" >> "$FAKE_CALLS"',
  'case "$1" in',
  '  ps) case "$*" in *com.docker.compose.project=hotel-acme\\ *) echo hotel-acme-postgres-1 ;; esac ;;',
  '  inspect) echo true ;;',
  '  exec) cat "$FAKE_DUMP"; exit "${FAKE_EXEC_EXIT:-0}" ;;',
  '  *) echo "unexpected docker $*" >&2; exit 99 ;;',
  'esac',
  '',
].join('\n');

// Fake age: encryption only (-R <file> -o <out>, input on stdin). It logs its arguments and the listing of
// the client directory at the moment it runs, then writes the age header, a marker line and the input.
// FAKE_AGE_EXIT makes it fail after reading its input.
const AGE_HEADER = 'age-encryption.org/v1\nFAKE\n';
const FAKE_AGE = [
  '#!/bin/sh',
  'echo "$*" >> "$FAKE_AGE_CALLS"',
  // "<type> <name>" per entry: fifo, dir or file, so a plain file named *.check cannot pass for the FIFO.
  'for e in "$FAKE_LIST_DIR"/.* "$FAKE_LIST_DIR"/*; do',
  '  [ -e "$e" ] || [ -p "$e" ] || continue',
  '  if [ -p "$e" ]; then t=fifo; elif [ -d "$e" ]; then t=dir; else t=file; fi',
  '  echo "$t ${e##*/}" >> "$FAKE_AGE_LS"',
  'done',
  'out=""',
  'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; *) shift ;; esac; done',
  'if [ "${FAKE_AGE_EXIT:-0}" != 0 ]; then cat > /dev/null; exit "$FAKE_AGE_EXIT"; fi',
  "{ printf 'age-encryption.org/v1\\nFAKE\\n'; cat; } > \"$out\"",
  '',
].join('\n');

// Made-up key material, assembled so a secret scanner does not read it as a key.
const RECIPIENT = ['age1', 'q'.repeat(58)].join('');
const PRIVATE = ['AGE', 'SECRET', 'KEY', '1' + 'Q'.repeat(58)].join('-');

function setup(dump = DUMP, execExit = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'hosted-backup-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), FAKE);
  chmodSync(join(bin, 'docker'), 0o755);
  writeFileSync(join(bin, 'age'), FAKE_AGE);
  chmodSync(join(bin, 'age'), 0o755);
  writeFileSync(join(dir, 'dump.txt'), dump);
  writeFileSync(join(dir, 'calls.log'), '');
  writeFileSync(join(dir, 'age.log'), '');
  writeFileSync(join(dir, 'age-ls.log'), '');
  const recipients = join(dir, 'recipients.txt');
  writeFileSync(recipients, `# public only\n${RECIPIENT}\n`);
  const backups = join(dir, 'backups');
  const run = (args, extra = {}) => {
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_CALLS: join(dir, 'calls.log'),
      FAKE_DUMP: join(dir, 'dump.txt'),
      FAKE_EXEC_EXIT: String(execExit),
      FAKE_AGE_CALLS: join(dir, 'age.log'),
      FAKE_AGE_LS: join(dir, 'age-ls.log'),
      FAKE_LIST_DIR: join(backups, 'acme'),
      HOTEL_POSTGRES_PASSWORD: PASSWORD,
      // Encryption is required, so every call gets the recipients file unless a test overrides it.
      HOTEL_BACKUP_AGE_RECIPIENTS: recipients,
      ...extra,
    };
    // A FIFO mistake hangs instead of failing; the timeout turns it into a failure.
    const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', env, timeout: 20000 });
    return {
      ...r,
      out: r.stdout + r.stderr,
      calls: readFileSync(join(dir, 'calls.log'), 'utf8'),
      ageCalls: readFileSync(join(dir, 'age.log'), 'utf8'),
      ageLs: readFileSync(join(dir, 'age-ls.log'), 'utf8'),
    };
  };
  return { dir, backups, recipients, client: join(backups, 'acme'), run };
}

const mode = (p) => statSync(p).mode & 0o777;
const copies = (d) => (existsSync(d) ? readdirSync(d).filter((f) => /\.sql\.gz(\.age)?$/.test(f)).sort() : []);

/** A valid old copy (with its sha256 file) named for the given timestamp. */
function seed(client, stamp, dump = DUMP) {
  mkdirSync(client, { recursive: true, mode: 0o700 });
  const name = `${stamp}.sql.gz`;
  const body = gzipSync(dump);
  writeFileSync(join(client, name), body, { mode: 0o600 });
  writeFileSync(join(client, `${name}.sha256`), `${createHash('sha256').update(body).digest('hex')}  ${name}\n`);
  return name;
}

test('backup-hosted.sh: writes a checked copy, 600 in a 700 directory, with a matching sha256 file', { skip }, () => {
  const { backups, client, run } = setup();
  const r = run(['acme', '--dir', backups]);
  assert.equal(r.status, 0, r.out);
  const [name] = copies(client);
  assert.match(name, NAME);
  const file = join(client, name);
  const body = readFileSync(file);
  assert.equal(body.subarray(0, AGE_HEADER.length).toString(), AGE_HEADER, 'not written by age');
  assert.equal(gunzipSync(body.subarray(AGE_HEADER.length)).toString(), DUMP);
  assert.equal(mode(file), 0o600);
  assert.equal(mode(client), 0o700);
  const sha = join(client, `${name}.sha256`);
  assert.equal(mode(sha), 0o600);
  // Independent oracle: the hash node computes over the bytes on disk, in sha256sum -c format.
  assert.equal(readFileSync(sha, 'utf8'), `${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${name}\n`);
  assert.deepEqual(readdirSync(client).sort(), [name, `${name}.sha256`].sort(), 'no .partial or lock left behind');
  // Only reading calls reach docker: no run, stop or restart.
  assert.deepEqual(r.calls.trim().split('\n').map((l) => l.split(' ')[0]), ['ps', 'inspect', 'exec']);
  assert.match(r.stdout, /encrypted with age/);
});

// Intended mutation (not run): bring back a plain mode (skip age when no recipients are set); the run then dumps
// and writes a .sql.gz, and this fails.
test('backup-hosted.sh: without a recipients file nothing runs: no docker call, no file', { skip }, () => {
  const { backups, run } = setup();
  const r = run(['acme', '--dir', backups], { HOTEL_BACKUP_AGE_RECIPIENTS: '' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /encryption is required/);
  assert.match(r.stderr, /BACKUP FAILED acme\s*$/);
  assert.equal(r.calls, '');
  assert.equal(r.ageCalls, '');
  assert.ok(!existsSync(backups), 'a directory or file was created');
});

test('backup-hosted.sh: an empty dump fails loudly and the old copy stays', { skip }, () => {
  const { backups, client, run } = setup('');
  const old = seed(client, '20260101T031500Z');
  const r = run(['acme', '--dir', backups]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /BACKUP FAILED acme\s*$/);
  assert.deepEqual(copies(client), [old]);
  assert.deepEqual(readdirSync(client).sort(), [old, `${old}.sha256`].sort(), 'no .partial left behind');
});

// Intended mutation (not run): drop the closing-line half of the awk check; this fails.
test('backup-hosted.sh: a dump cut off before its closing line is not a copy', { skip }, () => {
  const { backups, client, run } = setup('--\n-- PostgreSQL database dump\n--\nCREATE TABLE t (id int);\n');
  const old = seed(client, '20260101T031500Z');
  const r = run(['acme', '--dir', backups]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /incomplete/);
  assert.match(r.stderr, /BACKUP FAILED acme/);
  assert.deepEqual(copies(client), [old]);
});

// Intended mutation (not run): remove pipefail; gzip succeeds, the full dump passes the checks, and this fails.
test('backup-hosted.sh: pg_dump exiting non-zero fails even when its output looks complete', { skip }, () => {
  const { backups, client, run } = setup(DUMP, 1);
  const r = run(['acme', '--dir', backups]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /pg_dump, gzip or age failed/);
  assert.deepEqual(copies(client), []);
});

test('backup-hosted.sh: keeps the N newest copies and removes their sha256 files with them', { skip }, () => {
  const { backups, client, run } = setup();
  const old = ['20260101T031500Z', '20260102T031500Z', '20260103T031500Z', '20260104T031500Z', '20260105T031500Z'].map(
    (s) => seed(client, s),
  );
  writeFileSync(join(client, 'notes.txt'), 'operator file');
  const r = run(['acme', '--dir', backups, '--keep', '3']);
  assert.equal(r.status, 0, r.out);
  const left = copies(client);
  assert.equal(left.length, 3);
  const fresh = left.find((f) => !old.includes(f));
  assert.ok(fresh, 'the new copy is kept');
  assert.deepEqual(left.filter((f) => f !== fresh), [old[3], old[4]]);
  for (const f of old.slice(0, 3)) assert.ok(!existsSync(join(client, `${f}.sha256`)), `${f}.sha256 not removed`);
  for (const f of left) assert.ok(existsSync(join(client, `${f}.sha256`)), `${f}.sha256 missing`);
  assert.ok(existsSync(join(client, 'notes.txt')), 'a file the script did not name is left alone');
});

test('backup-hosted.sh: --keep 0 is refused before anything is touched', { skip }, () => {
  const { backups, client, run } = setup();
  const old = seed(client, '20260101T031500Z');
  const r = run(['acme', '--dir', backups, '--keep', '0']);
  assert.notEqual(r.status, 0);
  assert.equal(r.calls, '');
  assert.deepEqual(copies(client), [old]);
});

test('backup-hosted.sh: a slug that is not a plain lowercase name is refused without a docker call', { skip }, () => {
  for (const bad of ['../acme', 'acme/x', 'Acme', '', 'a b', 'acme\n../x', '-acme', 'a'.repeat(64)]) {
    const { backups, run } = setup();
    const r = run([bad, '--dir', backups]);
    assert.notEqual(r.status, 0, `accepted ${JSON.stringify(bad)}`);
    assert.match(r.stderr, /BACKUP FAILED/);
    assert.equal(r.calls, '', `docker called for ${JSON.stringify(bad)}`);
    assert.ok(!existsSync(backups), `created ${backups} for ${JSON.stringify(bad)}`);
  }
});

test('backup-hosted.sh: an unknown client (no postgres container) fails', { skip }, () => {
  const { backups, run } = setup();
  const r = run(['other', '--dir', backups]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no postgres container for project hotel-other/);
  assert.match(r.stderr, /BACKUP FAILED other/);
});

test('backup-hosted.sh: the database password from the env file never reaches the output or docker', { skip }, () => {
  const { dir, backups, run } = setup();
  const env = join(dir, 'acme.env');
  writeFileSync(env, `HOTEL_CLIENT_SLUG=acme\nHOTEL_POSTGRES_PASSWORD=${PASSWORD}\nHOTEL_SECRET_KEY=${PASSWORD}k\n`);
  const r = run(['acme', '--env-file', env, '--dir', backups]);
  assert.equal(r.status, 0, r.out);
  assert.ok(!r.out.includes(PASSWORD), 'password printed');
  assert.ok(!r.calls.includes(PASSWORD), 'password passed to docker');
});

test('backup-hosted.sh: an env file of another client is refused', { skip }, () => {
  const { dir, backups, run } = setup();
  const env = join(dir, 'other.env');
  writeFileSync(env, 'HOTEL_CLIENT_SLUG=other\n');
  const r = run(['acme', '--env-file', env, '--dir', backups]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not 'acme'/);
  assert.equal(r.calls, '');
});

// Intended mutation (not run): drop the mkdir lock; the run succeeds and this fails. The failing run must not remove a lock it does not hold.
test('backup-hosted.sh: a second backup of the same client while one holds the lock fails and leaves the lock', { skip }, () => {
  const { backups, client, run } = setup();
  const old = seed(client, '20260101T031500Z');
  mkdirSync(join(client, '.lock'));
  const r = run(['acme', '--dir', backups]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /another backup of acme is running/);
  assert.ok(!r.calls.includes('exec'), 'dumped despite the lock');
  assert.ok(existsSync(join(client, '.lock')), 'removed a lock it did not take');
  assert.deepEqual(copies(client), [old]);
});

// Intended mutation (not run): start the rotation counter at -1 (keeps one copy too many); an old copy survives and this fails.
test('backup-hosted.sh: --keep 1 with two good old copies leaves only the new copy and its sha256', { skip }, () => {
  const { backups, client, run } = setup();
  const old = [seed(client, '20260101T031500Z'), seed(client, '20260102T031500Z')];
  const r = run(['acme', '--dir', backups, '--keep', '1']);
  assert.equal(r.status, 0, r.out);
  const [fresh] = copies(client);
  assert.ok(fresh && !old.includes(fresh), 'the new copy is the one left');
  assert.deepEqual(readdirSync(client).sort(), [fresh, `${fresh}.sha256`].sort());
});

// A dump of a real-looking database: banner, 2000 lines that do not compress away, closing line.
const BIG = (() => {
  const lines = ['--', '-- PostgreSQL database dump', '--'];
  let h = 'seed';
  for (let i = 0; i < 2000; i++) {
    h = createHash('sha256').update(h).digest('hex');
    lines.push(`INSERT INTO t VALUES ('${h}');`);
  }
  return lines.join('\n') + '\n--\n-- PostgreSQL database dump complete\n--\n';
})();

// Intended mutation (not run): delete the --min-ratio block; the run passes, rotation removes both old copies and this fails.
test('backup-hosted.sh: a copy much smaller than the previous good one is kept, nothing is rotated, and the run fails', { skip }, () => {
  const { backups, client, run } = setup(DUMP);
  const old = [seed(client, '20260101T031500Z', BIG), seed(client, '20260102T031500Z', BIG)];
  const r = run(['acme', '--dir', backups, '--keep', '1']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /backup-hosted: WARNING smaller than previous copy/);
  assert.match(r.stderr, /BACKUP FAILED acme\s*$/);
  const left = copies(client);
  assert.equal(left.length, 3, 'both old copies and the new one stay');
  for (const f of old) assert.ok(existsSync(join(client, `${f}.sha256`)), `${f}.sha256 removed`);
  const fresh = left.find((f) => !old.includes(f));
  assert.ok(existsSync(join(client, `${fresh}.small`)), 'the small copy is marked');
});

// Intended mutation (not run): drop the ".small" skip when picking the previous copy; the second small copy then passes and rotates the good ones out.
test('backup-hosted.sh: a copy marked small is not the yardstick, so an empty database fails again the next night', { skip }, () => {
  const { backups, client, run } = setup(DUMP);
  const good = seed(client, '20260101T031500Z', BIG);
  const small = seed(client, '20260102T031500Z', DUMP);
  writeFileSync(join(client, `${small}.small`), '');
  const r = run(['acme', '--dir', backups, '--keep', '1']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /WARNING smaller than previous copy/);
  assert.ok(copies(client).includes(good), 'the good copy was rotated out');
});

/** A copy marked small by an earlier run (body = the small DUMP). */
function seedSmall(client, stamp) {
  const name = seed(client, stamp, DUMP);
  writeFileSync(join(client, `${name}.small`), '');
  return name;
}

// Intended mutation (not run): delete the ".small" skip at the top of the rotation loop; the two small copies
// then count against --keep 1 and are removed, and this fails.
test('backup-hosted.sh: rotation neither counts nor removes copies marked small', { skip }, () => {
  const { backups, client, run } = setup(DUMP);
  const good = seed(client, '20260101T031500Z', DUMP);
  const smalls = [seedSmall(client, '20260102T031500Z'), seedSmall(client, '20260103T031500Z')];
  const r = run(['acme', '--dir', backups, '--keep', '1']);
  assert.equal(r.status, 0, r.out);
  const left = copies(client);
  const fresh = left.find((f) => f !== good && !smalls.includes(f));
  assert.ok(fresh, 'the new copy stays');
  assert.ok(!existsSync(join(client, `${fresh}.small`)), 'a passing copy is not marked');
  // Counting only unmarked copies, the good old one is the second and goes; the marked ones stay with their files.
  assert.ok(!left.includes(good), 'the good old copy exceeds --keep 1 and is removed');
  for (const s of smalls) {
    assert.ok(left.includes(s), `${s} removed`);
    assert.ok(existsSync(join(client, `${s}.small`)), `${s}.small removed`);
    assert.ok(existsSync(join(client, `${s}.sha256`)), `${s}.sha256 removed`);
  }
});

// Intended mutation (not run): drop the ".small" skip when choosing the previous copy; the new small copy then
// matches a small one, passes, and rotation removes the good copy, so this fails.
test('backup-hosted.sh: after two small copies, a third small one fails and removes nothing', { skip }, () => {
  const { backups, client, run } = setup(DUMP);
  const good = seed(client, '20260101T031500Z', BIG);
  const smalls = [seedSmall(client, '20260102T031500Z'), seedSmall(client, '20260103T031500Z')];
  const r = run(['acme', '--dir', backups, '--keep', '1']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /WARNING smaller than previous copy/);
  const left = copies(client);
  assert.equal(left.length, 4, 'the good copy, both small ones and the new one stay');
  assert.ok(left.includes(good));
  for (const f of [good, ...smalls]) assert.ok(existsSync(join(client, `${f}.sha256`)), `${f}.sha256 removed`);
  for (const s of smalls) assert.ok(existsSync(join(client, `${s}.small`)), `${s}.small removed`);
});

// Intended mutation (not run): flip the comparison to -gt; this fails.
test('backup-hosted.sh: a copy of about the same size passes and rotates', { skip }, () => {
  const { backups, client, run } = setup(BIG);
  seed(client, '20260101T031500Z', BIG);
  const r = run(['acme', '--dir', backups, '--keep', '1']);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.stderr, /WARNING/);
  assert.equal(copies(client).length, 1);
});

// Intended mutation (not run): ignore --min-ratio 0 (always compare); this fails.
test('backup-hosted.sh: --min-ratio 0 switches the size check off', { skip }, () => {
  const { backups, client, run } = setup(DUMP);
  seed(client, '20260101T031500Z', BIG);
  const r = run(['acme', '--dir', backups, '--keep', '1', '--min-ratio', '0']);
  assert.equal(r.status, 0, r.out);
  assert.equal(copies(client).length, 1);
  assert.equal(readdirSync(client).filter((f) => f.endsWith('.small')).length, 0);
});

test('backup-hosted.sh: --min-ratio outside 0-100 is refused before any docker call', { skip }, () => {
  for (const bad of ['101', '-1', 'x', '', '5000']) {
    const { backups, run } = setup();
    const r = run(['acme', '--dir', backups, '--min-ratio', bad]);
    assert.notEqual(r.status, 0, `accepted ${JSON.stringify(bad)}`);
    assert.equal(r.calls, '');
  }
});

// ---- age encryption ----

/** A valid old encrypted copy in the fake age format (header + gzip), with its sha256 file. */
function seedAge(client, stamp, dump = DUMP) {
  mkdirSync(client, { recursive: true, mode: 0o700 });
  const name = `${stamp}.sql.gz.age`;
  const body = Buffer.concat([Buffer.from(AGE_HEADER), gzipSync(dump)]);
  writeFileSync(join(client, name), body, { mode: 0o600 });
  writeFileSync(join(client, `${name}.sha256`), `${createHash('sha256').update(body).digest('hex')}  ${name}\n`);
  return name;
}

/** What the fake age wrote, minus its header: the gzip stream it was given. */
const unwrap = (buf) => {
  assert.equal(buf.subarray(0, AGE_HEADER.length).toString(), AGE_HEADER, 'no age header');
  return gunzipSync(buf.subarray(AGE_HEADER.length)).toString();
};

// Intended mutations (not run): (a) write the gzip stream to .partial first and encrypt that file afterwards;
// the listing taken while age runs then shows the plaintext file and this fails. (b) Replace `mkfifo "$FIFO"`
// with `: > "$FIFO"` (and drop the reader); tee then writes the plaintext into a regular *.check file, the
// listing types it "file" instead of "fifo", and this fails.
test('backup-hosted.sh: with --age-recipients the copy is .sql.gz.age, its sha256 matches and no plaintext file exists', { skip }, () => {
  const { backups, client, recipients, run } = setup();
  // The option alone, with the environment variable empty.
  const r = run(['acme', '--dir', backups, '--age-recipients', recipients], { HOTEL_BACKUP_AGE_RECIPIENTS: '' });
  assert.equal(r.status, 0, r.out);
  const [name] = copies(client);
  assert.match(name, /^\d{8}T\d{6}Z\.sql\.gz\.age$/);
  const file = join(client, name);
  assert.equal(unwrap(readFileSync(file)), DUMP);
  assert.equal(mode(file), 0o600);
  assert.equal(readFileSync(join(client, `${name}.sha256`), 'utf8'), `${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${name}\n`);
  assert.deepEqual(readdirSync(client).sort(), [name, `${name}.sha256`].sort(), 'no plaintext, FIFO, .partial or lock left');
  assert.ok(r.ageCalls.includes(`-R ${recipients}`), `age was not given the recipients file: ${r.ageCalls}`);
  // While age ran, the directory held only the lock and the FIFO the checker reads: no plaintext file. The
  // *.check entry must really be a FIFO; a regular file of that name would hold the plaintext.
  const seen = r.ageLs.split('\n').filter(Boolean);
  assert.ok(seen.length >= 3, 'age listing missing');
  const allowed = ['dir .', 'dir ..', 'dir .lock'];
  for (const e of seen) assert.ok(allowed.includes(e) || /^fifo \..*\.check$/.test(e), `on disk while encrypting: ${e}`);
  assert.equal(seen.filter((e) => /^fifo /.test(e)).length, 1, `the FIFO is missing: ${seen.join(', ')}`);
  assert.match(r.stdout, /encrypted with age/);
});

test('backup-hosted.sh: HOTEL_BACKUP_AGE_RECIPIENTS works in place of the option', { skip }, () => {
  const { backups, client, recipients, run } = setup();
  const r = run(['acme', '--dir', backups], { HOTEL_BACKUP_AGE_RECIPIENTS: recipients });
  assert.equal(r.status, 0, r.out);
  assert.match(copies(client)[0], /\.sql\.gz\.age$/);
});

// Intended mutation (not run): drop the AGE-SECRET-KEY- grep; the file also has an age1 line, so it passes and this fails.
test('backup-hosted.sh: a recipients file that holds a private key is refused before any docker or age call', { skip }, () => {
  const { dir, backups, client, run } = setup();
  const bad = join(dir, 'with-private.txt');
  writeFileSync(bad, `${RECIPIENT}\n${PRIVATE}\n`);
  const r = run(['acme', '--dir', backups, '--age-recipients', bad]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /PRIVATE key/);
  assert.match(r.stderr, /BACKUP FAILED acme\s*$/);
  assert.ok(!r.out.includes(PRIVATE), 'the private key was printed');
  assert.equal(r.calls, '');
  assert.equal(r.ageCalls, '');
  assert.deepEqual(copies(client), []);
});

test('backup-hosted.sh: a missing recipients file, or one without an age1 line, is refused before any docker call', { skip }, () => {
  const { dir, backups, run } = setup();
  const noKey = join(dir, 'no-key.txt');
  writeFileSync(noKey, '# nothing here\n');
  for (const f of [join(dir, 'missing.txt'), noKey]) {
    const r = run(['acme', '--dir', backups, '--age-recipients', f]);
    assert.notEqual(r.status, 0, f);
    assert.match(r.stderr, /BACKUP FAILED acme/);
    assert.equal(r.calls, '', f);
  }
});

// Intended mutation (not run): drop the `command -v "$AGE"` check; the pipeline then fails later, after a dump, and the calls log is not empty.
test('backup-hosted.sh: age not installed is a clear error before the dump', { skip }, () => {
  const { backups, client, recipients, run } = setup();
  const r = run(['acme', '--dir', backups, '--age-recipients', recipients], { AGE: '/nonexistent/age' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /age is not installed/);
  assert.match(r.stderr, /BACKUP FAILED acme\s*$/);
  assert.equal(r.calls, '');
  assert.deepEqual(copies(client), []);
});

test('backup-hosted.sh: age failing leaves no copy, no .partial and no FIFO behind', { skip }, () => {
  const { backups, client, recipients, run } = setup();
  const old = seedAge(client, '20260101T031500Z');
  const r = run(['acme', '--dir', backups, '--age-recipients', recipients], { FAKE_AGE_EXIT: '1' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /pg_dump, gzip or age failed/);
  assert.deepEqual(readdirSync(client).sort(), [old, `${old}.sha256`].sort());
});

// Intended mutation (not run): drop `wait "$CHECK_PID" || fail`; the cut-off dump is then encrypted and kept, and this fails.
test('backup-hosted.sh: a cut-off dump is caught on the stream next to an old .age copy, which stays', { skip }, () => {
  const { backups, client, recipients, run } = setup('--\n-- PostgreSQL database dump\n--\nCREATE TABLE t (id int);\n');
  const old = seedAge(client, '20260101T031500Z');
  const r = run(['acme', '--dir', backups, '--age-recipients', recipients]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /incomplete/);
  assert.deepEqual(readdirSync(client).sort(), [old, `${old}.sha256`].sort());
});

// Intended mutation (not run): leave "(\.age)?" out of copies(); the old .age copies are then never rotated and this fails.
test('backup-hosted.sh: rotation covers .age copies and older plaintext copies alike', { skip }, () => {
  const { backups, client, recipients, run } = setup();
  const old = [seed(client, '20260101T031500Z'), seedAge(client, '20260102T031500Z'), seedAge(client, '20260103T031500Z')];
  const r = run(['acme', '--dir', backups, '--keep', '1', '--age-recipients', recipients]);
  assert.equal(r.status, 0, r.out);
  const [fresh] = copies(client);
  assert.ok(fresh && !old.includes(fresh));
  assert.deepEqual(readdirSync(client).sort(), [fresh, `${fresh}.sha256`].sort());
});

test('backup-hosted.sh: the --min-ratio check works on .age copies', { skip }, () => {
  const { backups, client, recipients, run } = setup(DUMP);
  const good = seedAge(client, '20260101T031500Z', BIG);
  const r = run(['acme', '--dir', backups, '--keep', '1', '--age-recipients', recipients]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /WARNING smaller than previous copy/);
  const left = copies(client);
  assert.ok(left.includes(good), 'the good copy was rotated out');
  const fresh = left.find((f) => f !== good);
  assert.ok(existsSync(join(client, `${fresh}.small`)));
});
