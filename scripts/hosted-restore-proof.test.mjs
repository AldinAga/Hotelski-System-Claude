// Runs infrastructure/hosted/restore-proof-hosted.sh with a fake `docker` and a fake `age` first in PATH
// (as hosted-backup.test.mjs does). The fake docker imitates the client's postgres container: it keeps
// what was restored, answers the schema_migrations count and logs every SQL statement, so the tests pin
// WHAT the script asks of Docker. That a real Postgres restores the dump is only shown on a real VPS.
// Needs bash, gzip and sha256sum; skipped where they are missing (the CI runner is Linux).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const script = new URL('../infrastructure/hosted/restore-proof-hosted.sh', import.meta.url).pathname;
const hasTools =
  process.platform !== 'win32' && spawnSync('bash', ['-c', 'command -v gzip && command -v sha256sum']).status === 0;
const skip = !hasTools;

// A guest name that must never reach the output.
const GUEST = ['Sentinel', 'Guestname'].join(' ');
const DUMP = `--\n-- PostgreSQL database dump\n--\nCREATE TABLE guest (name text);\nINSERT INTO guest VALUES ('${GUEST}');\n--\n-- PostgreSQL database dump complete\n--\n`;
const AGE_HEADER = 'age-encryption.org/v1\nFAKE\n';
// Made-up key material, assembled so a secret scanner does not read it as a key.
const PRIVATE = ['AGE', 'SECRET', 'KEY', '1' + 'Q'.repeat(58)].join('-');

const FAKE_DOCKER = [
  '#!/bin/sh',
  'echo "$*" >> "$FAKE_CALLS"',
  'case "$1" in',
  '  ps) case "$*" in *com.docker.compose.project=hotel-acme\\ *) echo hotel-acme-postgres-1 ;; esac ;;',
  '  inspect) echo true ;;',
  '  exec)',
  '    shift; if [ "$1" = "-i" ]; then shift; fi',
  '    shift; shift; shift',
  '    db="$3"',
  '    sql=$(cat)',
  '    case "$sql" in',
  '      *"PostgreSQL database dump"*)',
  '        printf "%s\\n" "$sql" > "$FAKE_RESTORED"',
  '        echo "restore $db" >> "$FAKE_SQL"',
  '        if [ -n "$FAKE_RESTORE_ERR" ]; then echo "$FAKE_RESTORE_ERR" >&2; fi',
  '        exit "${FAKE_RESTORE_EXIT:-0}" ;;',
  '      *"CREATE DATABASE"*|*"DROP DATABASE"*) printf "%s\\n" "$sql" >> "$FAKE_SQL" ;;',
  '      *schema_migrations*)',
  '        echo "count $db" >> "$FAKE_SQL"',
  '        if [ "$FAKE_MIG" = missing ]; then echo "ERROR: relation does not exist" >&2; exit 1; fi',
  '        echo "${FAKE_MIG}|4" ;;',
  '      *) echo "unexpected sql" >&2; exit 98 ;;',
  '    esac ;;',
  '  *) echo "unexpected docker $*" >&2; exit 99 ;;',
  'esac',
  '',
].join('\n');

// Fake age: decryption only (-d -i <identity|-> <file>). Keeps the identity it got, accepts only one that
// holds a private key, and strips the two header lines the fake format adds.
const FAKE_AGE = [
  '#!/bin/sh',
  'echo "$*" >> "$FAKE_AGE_CALLS"',
  'if [ "$1" != "-d" ] || [ "$2" != "-i" ]; then echo "unexpected age $*" >&2; exit 97; fi',
  'if [ "$3" = "-" ]; then id=$(cat); else id=$(cat "$3"); fi',
  'printf "%s\\n" "$id" > "$FAKE_AGE_ID"',
  'case "$id" in *AGE-SECRET-KEY-*) ;; *) echo "no identity matched" >&2; exit 1 ;; esac',
  'tail -n +3 "$4"',
  '',
].join('\n');

function setup({ dump = DUMP, encrypted = false, mig = '7' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hosted-proof-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), FAKE_DOCKER);
  writeFileSync(join(bin, 'age'), FAKE_AGE);
  chmodSync(join(bin, 'docker'), 0o755);
  chmodSync(join(bin, 'age'), 0o755);
  for (const f of ['calls.log', 'sql.log', 'age.log']) writeFileSync(join(dir, f), '');
  const copiesDir = join(dir, 'copies');
  mkdirSync(copiesDir, { mode: 0o700 });
  const name = encrypted ? '20260101T031500Z.sql.gz.age' : '20260101T031500Z.sql.gz';
  const body = encrypted ? Buffer.concat([Buffer.from(AGE_HEADER), gzipSync(dump)]) : gzipSync(dump);
  const file = join(copiesDir, name);
  writeFileSync(file, body);
  writeFileSync(`${file}.sha256`, `${createHash('sha256').update(body).digest('hex')}  ${name}\n`);
  const run = (args, { input, env: extra = {} } = {}) => {
    const r = spawnSync('bash', [script, ...args], {
      encoding: 'utf8',
      input,
      timeout: 20000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_CALLS: join(dir, 'calls.log'),
        FAKE_SQL: join(dir, 'sql.log'),
        FAKE_RESTORED: join(dir, 'restored.sql'),
        FAKE_AGE_CALLS: join(dir, 'age.log'),
        FAKE_AGE_ID: join(dir, 'age-identity.seen'),
        FAKE_MIG: mig,
        ...extra,
      },
    });
    const sql = readFileSync(join(dir, 'sql.log'), 'utf8');
    return {
      ...r,
      out: r.stdout + r.stderr,
      calls: readFileSync(join(dir, 'calls.log'), 'utf8'),
      sql,
      created: [...sql.matchAll(/CREATE DATABASE "(\w+)"/g)].map((m) => m[1]),
      dropped: [...sql.matchAll(/DROP DATABASE IF EXISTS "(\w+)"/g)].map((m) => m[1]),
      restored: existsSync(join(dir, 'restored.sql')) ? readFileSync(join(dir, 'restored.sql'), 'utf8') : null,
      ageCalls: readFileSync(join(dir, 'age.log'), 'utf8'),
      ageId: existsSync(join(dir, 'age-identity.seen')) ? readFileSync(join(dir, 'age-identity.seen'), 'utf8') : null,
    };
  };
  return { dir, file, run };
}

/** The scratch database was created, used for the restore and the count, and dropped; nothing else was. */
function scratchOnly(r) {
  assert.equal(r.created.length, 1, `created: ${r.created}`);
  const [db] = r.created;
  assert.match(db, /^proof_\d+_\d+_[0-9a-f]{8}$/);
  assert.deepEqual(r.dropped, [db], 'only the scratch database may be dropped, and it must be');
  for (const l of r.sql.split('\n').filter((x) => /^(restore|count) /.test(x))) assert.equal(l.split(' ')[1], db, l);
  assert.ok(!r.calls.split('\n').some((l) => /^(run|stop|restart|rm|start|create) /.test(l)), 'a container was created or changed');
  return db;
}

test('restore-proof-hosted.sh: a plain copy restores into a scratch database and passes', { skip }, () => {
  const { file, run } = setup();
  const r = run(['acme', '--file', file]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /PASS: acme.*schema_migrations has 7 rows, 4 tables/);
  assert.equal(r.restored, DUMP);
  scratchOnly(r);
  assert.match(r.sql, /^count proof_/m);
  assert.equal(r.ageCalls, '', 'age called for a plain copy');
  assert.ok(!r.out.includes(GUEST), 'guest data printed');
});

// Intended mutation (not run): read the identity with `cat` into a variable before the pipeline; age then gets an
// empty stdin, the fake refuses it and this fails.
test('restore-proof-hosted.sh: an encrypted copy restores with the identity piped on stdin', { skip }, () => {
  const { file, run } = setup({ encrypted: true });
  const r = run(['acme', '--file', file, '--identity', '-'], { input: `${PRIVATE}\n` });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.restored, DUMP);
  assert.equal(r.ageId, `${PRIVATE}\n`, 'age did not get the identity intact');
  assert.equal(r.ageCalls.trim(), `-d -i - ${file}`);
  assert.ok(!r.out.includes(PRIVATE), 'the private key was printed');
  scratchOnly(r);
});

// Intended mutation (not run): drop the "only -" check; the path then reaches age, the restore passes and this fails.
test('restore-proof-hosted.sh: --identity with a file path is refused before any docker or age call', { skip }, () => {
  const { dir, file, run } = setup({ encrypted: true });
  const id = join(dir, 'identity.txt');
  writeFileSync(id, `${PRIVATE}\n`, { mode: 0o600 });
  const r = run(['acme', '--file', file, '--identity', id]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /accepts only -/);
  assert.match(r.stderr, /RESTORE PROOF FAILED acme\s*$/);
  assert.equal(r.calls, '');
  assert.equal(r.ageCalls, '');
});

test('restore-proof-hosted.sh: an encrypted copy without --identity is refused before any docker call', { skip }, () => {
  const { file, run } = setup({ encrypted: true });
  const r = run(['acme', '--file', file]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /needs --identity/);
  assert.match(r.stderr, /RESTORE PROOF FAILED acme\s*$/);
  assert.equal(r.calls, '');
});

test('restore-proof-hosted.sh: a wrong identity fails and the scratch database is dropped', { skip }, () => {
  const { file, run } = setup({ encrypted: true });
  const r = run(['acme', '--file', file, '--identity', '-'], { input: 'not a key\n' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /RESTORE PROOF FAILED acme/);
  scratchOnly(r);
});

// Intended mutation (not run): drop the sha256 comparison; the changed copy restores and this fails.
test('restore-proof-hosted.sh: a copy that does not match its sha256 fails before any docker call', { skip }, () => {
  const { file, run } = setup();
  writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('x')]));
  const r = run(['acme', '--file', file]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /does not match its sha256/);
  assert.match(r.stderr, /RESTORE PROOF FAILED acme\s*$/);
  assert.equal(r.calls, '');
});

test('restore-proof-hosted.sh: a copy without its .sha256 file fails', { skip }, () => {
  const { file, run } = setup();
  writeFileSync(`${file}.sha256`, '');
  const r = run(['acme', '--file', file]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /sha256 is missing/);
});

// Intended mutation (not run): change `-gt 0` to `-ge 0`; an empty schema_migrations then passes and this fails.
test('restore-proof-hosted.sh: an empty schema_migrations fails, and the scratch database is dropped', { skip }, () => {
  const { file, run } = setup({ mig: '0' });
  const r = run(['acme', '--file', file]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /schema_migrations is empty/);
  assert.match(r.stderr, /RESTORE PROOF FAILED acme\s*$/);
  scratchOnly(r);
});

test('restore-proof-hosted.sh: a restore without schema_migrations fails', { skip }, () => {
  const { file, run } = setup({ mig: 'missing' });
  const r = run(['acme', '--file', file]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /schema_migrations is missing/);
  scratchOnly(r);
});

// Intended mutation (not run): ignore the watcher's exit status; the cut-off copy then passes and this fails.
test('restore-proof-hosted.sh: a copy cut off before its closing line fails', { skip }, () => {
  const { file, run } = setup({ dump: '--\n-- PostgreSQL database dump\n--\nCREATE TABLE guest (name text);\n' });
  const r = run(['acme', '--file', file]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /empty or incomplete/);
  scratchOnly(r);
});

// Intended mutation (not run): print `head -n 3` of the psql errors as infrastructure/nas/restore-proof.sh does; the guest name then shows and this fails.
test('restore-proof-hosted.sh: a failed restore reports a count of psql errors, never their text', { skip }, () => {
  const { file, run } = setup();
  const r = run(['acme', '--file', file], { env: { FAKE_RESTORE_EXIT: '3', FAKE_RESTORE_ERR: `ERROR: bad row ('${GUEST}')` } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /1 psql error lines, not shown/);
  assert.ok(!r.out.includes(GUEST), 'guest data printed');
  scratchOnly(r);
});

test('restore-proof-hosted.sh: a slug that is not a plain lowercase name is refused without a docker call', { skip }, () => {
  for (const bad of ['../acme', 'Acme', '', 'acme\n../x', '-acme']) {
    const { file, run } = setup();
    const r = run([bad, '--file', file]);
    assert.notEqual(r.status, 0, `accepted ${JSON.stringify(bad)}`);
    assert.match(r.stderr, /RESTORE PROOF FAILED/);
    assert.equal(r.calls, '', `docker called for ${JSON.stringify(bad)}`);
  }
});

test('restore-proof-hosted.sh: an unknown client fails without creating a database', { skip }, () => {
  const { file, run } = setup();
  const r = run(['other', '--file', file]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no postgres container for project hotel-other/);
  assert.equal(r.created.length, 0);
});
