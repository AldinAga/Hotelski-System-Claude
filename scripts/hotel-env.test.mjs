// Runs infrastructure/nas/hotel-env.sh against a temp file (HOTEL_ENV_FILE).
// Needs bash; skipped where it is missing (the CI runner is Linux).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('../infrastructure/nas/hotel-env.sh', import.meta.url).pathname;
const hasBash = spawnSync('bash', ['-c', 'true']).status === 0 && process.platform !== 'win32';

const BASE = [
  'HOTEL_POSTGRES_USER=u1',
  'HOTEL_POSTGRES_PASSWORD=p1',
  'HOTEL_POSTGRES_DB=d1',
  'HOTEL_SECRET_KEY=existing-secret-value',
  'HOTEL_ROOT_KEYSET=existing-keyset-value',
  'DATABASE_URL=postgres://x:y@h:5432/z',
].join('\n') + '\n';

function run(content) {
  const file = join(mkdtempSync(join(tmpdir(), 'hotel-env-')), 'hotel.env');
  writeFileSync(file, content);
  const r = spawnSync('bash', [script], { env: { ...process.env, HOTEL_ENV_FILE: file }, encoding: 'utf8' });
  return { r, text: readFileSync(file, 'utf8'), out: r.stdout + r.stderr };
}

const OWNER = ['HUB_ROOT_KEYSET', 'HUB_CENTRAL_ADMIN_URL', 'HUB_CENTRAL_ADMIN_TOKEN'];

test('hotel-env.sh: adds missing hub keys, keeps existing, warns with names only', { skip: !hasBash }, () => {
  const { r, text, out } = run(BASE + 'HUB_INTERNAL_TOKEN=keep-this-token\n');
  assert.equal(r.status, 0, out);
  for (const k of ['HUB_DATABASE_URL', 'HUB_PAYMENT_MOCK_SECRET', 'HUB_WEB_INTERNAL_URL']) {
    assert.match(text, new RegExp(`^${k}=\\S`, 'm'), k);
  }
  assert.match(text, /^HUB_INTERNAL_TOKEN=keep-this-token$/m);
  assert.match(text, /^HOTEL_SECRET_KEY=existing-secret-value$/m);
  for (const k of OWNER) {
    assert.doesNotMatch(text, new RegExp(`^${k}=`, 'm'), `${k} must not be invented`);
    assert.match(text, new RegExp(`^# ${k}=`, 'm'));
    assert.match(r.stderr, new RegExp(`WARNING.*${k}`));
  }
  // names only: no generated value reaches the output
  for (const m of text.matchAll(/^HUB_(?:PAYMENT_MOCK_SECRET|DATABASE_URL)=(.+)$/gm)) {
    assert.ok(!out.includes(m[1]), 'a value was printed');
  }
  assert.ok(!out.includes('keep-this-token') && !out.includes('existing-secret-value'));
});

test('hotel-env.sh: second run changes nothing', { skip: !hasBash }, () => {
  const first = run(BASE);
  const file = join(mkdtempSync(join(tmpdir(), 'hotel-env-')), 'hotel.env');
  writeFileSync(file, first.text);
  const r = spawnSync('bash', [script], { env: { ...process.env, HOTEL_ENV_FILE: file }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(file, 'utf8'), first.text);
});

test('hotel-env.sh: owner keys already set are kept and not warned about', { skip: !hasBash }, () => {
  const owner = OWNER.map((k) => `${k}=owner-${k}`).join('\n') + '\n';
  const { r, text, out } = run(BASE + owner);
  assert.equal(r.status, 0, out);
  for (const k of OWNER) assert.match(text, new RegExp(`^${k}=owner-${k}$`, 'm'));
  assert.doesNotMatch(r.stderr, /WARNING/);
  assert.doesNotMatch(text, /^# HUB_/m);
});
