// Runs scripts/check-licensing-prep.mjs for real against small fixture repositories in a temp directory
// (and once against this repository). Every negative case changes one thing in the passing fixture and
// asserts the FAIL line of that item and its reason, not only the exit code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./check-licensing-prep.mjs', import.meta.url));
const repo = fileURLToPath(new URL('..', import.meta.url));

// Made-up values, assembled so a secret scanner does not read them as keys. None may reach the output.
const ROOT_KEY = ['Zk', 'q'.repeat(41)].join('');
const ENV_SENTINEL = ['sentinel', 'Host7Qx'].join('');
const SECRET_SENTINEL = ['sentinel', 'Secret9Pw'].join('');

const MANIFEST = () => ({
  version: '0.1.0',
  expiry_modes: ['safe_mode'],
  modules: [
    { key: 'hotel.core', name: 'Jezgro', description: '', depends_on: [], core: true, remote_toggle: false, required_by_profile: [] },
    { key: 'hotel.folio', name: 'Folio', description: '', depends_on: [], core: true, remote_toggle: false, required_by_profile: [] },
    { key: 'hotel.b2b', name: 'Firme', description: '', depends_on: ['hotel.folio'], core: false, remote_toggle: true, required_by_profile: [] },
    { key: 'hotel.owners', name: 'Vlasnici', description: '', depends_on: ['hotel.folio'], core: false, remote_toggle: true, required_by_profile: [] },
  ],
  limit_types: [
    { key: 'rooms', name: 'Jedinice', unit: 'jedinica' },
    { key: 'users', name: 'Korisnici', unit: 'korisnik' },
  ],
  metric_types: [],
});

const CONTROLLER = [
  "import { B2B_MODULE } from './companies.service';",
  'export class C {',
  "  @LicensedAction('hotel.core', 'reservation.view')",
  '  a() {}',
  "  @LicensedAction(B2B_MODULE, 'company.view')",
  '  b() {}',
  '}',
  '',
].join('\n');
const SERVICE = "export const B2B_MODULE = 'hotel.b2b';\n";
// A spec decorates with a module the manifest lacks (as licence.guard.spec.ts does); specs are not product code.
const SPEC = "class T {\n  @LicensedAction('hotel.nope', 'x.view')\n  a() {}\n}\n";
const ROOT_TS = (list) =>
  `/** PRODUCTION_ROOT_PUBLIC_KEYS: javni ključevi. */\nexport const PRODUCTION_ROOT_PUBLIC_KEYS: readonly string[] = ${list};\n` +
  "export const PRODUCTION_CENTRAL_ADMIN_URL = 'https://admin.example';\n";

const ENV = () =>
  [
    '# primer',
    'HOTEL_ENV=',
    `CENTRAL_ADMIN_URL=http://${ENV_SENTINEL}:4100`,
    'CENTRAL_ADMIN_ALLOW_HTTP=true',
    'HOTEL_ROOT_KEYSET=',
    'HOTEL_SECRET_KEY=',
    'HOTEL_PUBLISHER_TOKEN=',
    'HUB_ENV=development',
    'HUB_ROOT_KEYSET=',
    `HUB_CENTRAL_ADMIN_URL=http://${ENV_SENTINEL}:4100`,
    'HUB_CENTRAL_ADMIN_TOKEN=',
    'HUB_INTERNAL_TOKEN=',
    'HUB_PAYMENT_PROVIDER=',
    'HUB_PAYMENT_MOCK_SECRET=',
    '',
  ].join('\n');

/** A passing fixture repository; `change` edits the file map before it is written. */
function fixture(change = () => {}) {
  const files = {
    'product/manifest.json': JSON.stringify(MANIFEST(), null, 2),
    'apps/hotel-api/src/companies/companies.controller.ts': CONTROLLER,
    'apps/hotel-api/src/companies/companies.service.ts': SERVICE,
    'apps/hotel-api/src/companies/companies.controller.spec.ts': SPEC,
    'packages/hub-protocol/src/production-root.ts': ROOT_TS(`['${ROOT_KEY}']`),
    '.env.example': ENV(),
  };
  change(files);
  const dir = mkdtempSync(join(tmpdir(), 'licensing-prep-'));
  for (const [rel, body] of Object.entries(files)) {
    if (body === undefined) continue;
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

function run(dir) {
  const r = spawnSync(process.execPath, [script, '--root', dir], { encoding: 'utf8', timeout: 20000 });
  // Remove only what fixture() made: a licensing-prep-* directory directly under tmpdir(), never the checkout.
  if (dirname(dir) === tmpdir() && basename(dir).startsWith('licensing-prep-')) rmSync(dir, { recursive: true, force: true });
  const out = r.stdout + r.stderr;
  const line = (name) => out.split('\n').find((l) => l.startsWith(`PASS ${name}:`) || l.startsWith(`FAIL ${name}:`)) ?? '';
  return { status: r.status, out, line };
}

const ITEMS = ['manifest', 'licensed-modules', 'production-root', 'env-example-keys', 'env-example-secrets'];
const withManifest = (edit) => (files) => {
  const m = MANIFEST();
  edit(m);
  files['product/manifest.json'] = JSON.stringify(m);
};

// Mutation (not run): drop the spec/test exclusion in tsFiles(); the spec's hotel.nope then fails licensed-modules here.
test('check-licensing-prep: a complete fixture passes every item and prints no value', () => {
  const r = run(fixture());
  assert.equal(r.status, 0, r.out);
  for (const name of ITEMS) assert.match(r.line(name), new RegExp(`^PASS ${name}:`), r.out);
  assert.match(r.line('licensed-modules'), /2 upotreba, 2 modula/);
  assert.match(r.out, /INFO licensed-modules: .*hotel\.owners/, 'a manifest module without code is info, not a failure');
  for (const secret of [ROOT_KEY, ENV_SENTINEL]) assert.ok(!r.out.includes(secret), 'a value reached the output');
});

// Positive control on the real tree, so drift between the manifest, the code and the root list reddens CI.
test('check-licensing-prep: this repository passes, and the scan sees the real decorators', () => {
  const r = run(repo);
  assert.equal(r.status, 0, r.out);
  const n = Number(r.line('licensed-modules').match(/(\d+) upotreba/)?.[1]);
  // A concrete floor (133 on 2026-12-27): a scan that silently stops finding files must not pass.
  assert.ok(n >= 100, `only ${n} @LicensedAction found`);
});

test('check-licensing-prep: a manifest that is not JSON fails it and the module comparison', () => {
  const r = run(fixture((f) => (f['product/manifest.json'] = '{ "version": ')));
  assert.equal(r.status, 1);
  assert.match(r.line('manifest'), /^FAIL manifest: .*nije čitljiv JSON/);
  assert.match(r.line('licensed-modules'), /^FAIL licensed-modules: manifest ne prolazi/);
});

// Mutation (not run): empty REQUIRED_LIMITS; a manifest without users then passes and this fails.
test('check-licensing-prep: a manifest without the users limit fails', () => {
  const r = run(fixture(withManifest((m) => (m.limit_types = m.limit_types.filter((l) => l.key !== 'users')))));
  assert.equal(r.status, 1);
  assert.match(r.line('manifest'), /^FAIL manifest: .*limit_types nema users/);
});

test('check-licensing-prep: manifest version, duplicate key, unknown dependency and a core module downgraded each fail', () => {
  const cases = [
    [(m) => (m.version = '0.1'), /version nije oblika X\.Y\.Z/],
    [(m) => m.modules.push({ ...m.modules[2] }), /hotel\.b2b je naveden dvaput/],
    [(m) => (m.modules[2].depends_on = ['hotel.nope']), /zavisi od nepoznatog hotel\.nope/],
    [(m) => (m.modules[1].core = false), /nema hotel\.folio sa core: true/],
    [(m) => (m.expiry_modes = ['forever']), /expiry_modes/],
  ];
  for (const [edit, reason] of cases) {
    const r = run(fixture(withManifest(edit)));
    assert.equal(r.status, 1, String(reason));
    assert.match(r.line('manifest'), reason);
  }
});

// Mutation (not run): skip the "nije u manifestu" loop; this fails.
test('check-licensing-prep: code that gates on a module missing from the manifest fails and names module and place', () => {
  const r = run(fixture((f) => (f['apps/hotel-api/src/companies/companies.controller.ts'] = CONTROLLER.replace("'hotel.core'", "'hotel.fiscal'"))));
  assert.equal(r.status, 1);
  assert.match(r.line('licensed-modules'), /^FAIL licensed-modules: hotel\.fiscal \(apps\/hotel-api\/src\/companies\/companies\.controller\.ts:3\) nije u manifestu/);
});

// Mutation (not run): ignore identifier arguments (count only literals); B2B_MODULE = 'hotel.b2c' then passes and this fails.
test('check-licensing-prep: a module named through a constant is resolved and compared', () => {
  const r = run(fixture((f) => (f['apps/hotel-api/src/companies/companies.service.ts'] = "export const B2B_MODULE = 'hotel.b2c';\n")));
  assert.equal(r.status, 1);
  assert.match(r.line('licensed-modules'), /hotel\.b2c .*nije u manifestu/);
});

test('check-licensing-prep: a constant that cannot be resolved, or has two values, fails instead of being skipped', () => {
  let r = run(fixture((f) => (f['apps/hotel-api/src/companies/companies.service.ts'] = undefined)));
  assert.equal(r.status, 1);
  assert.match(r.line('licensed-modules'), /B2B_MODULE nije konstanta sa vrednošću u hotel-api\/src/);
  r = run(fixture((f) => (f['apps/hotel-api/src/other.ts'] = "const B2B_MODULE = 'hotel.core';\n")));
  assert.equal(r.status, 1);
  assert.match(r.line('licensed-modules'), /B2B_MODULE ima više vrednosti/);
});

test('check-licensing-prep: a decorator split over lines is still read', () => {
  const r = run(fixture((f) => (f['apps/hotel-api/src/x.ts'] = "class X {\n  @LicensedAction(\n    'hotel.split',\n    'x.view',\n  )\n  a() {}\n}\n")));
  assert.equal(r.status, 1);
  assert.match(r.line('licensed-modules'), /hotel\.split .*nije u manifestu/);
});

// Mutation (not run): delete the count === 0 guard; an app tree without decorators then passes and this fails.
test('check-licensing-prep: no @LicensedAction at all fails (the scan sees nothing)', () => {
  const r = run(fixture((f) => (f['apps/hotel-api/src/companies/companies.controller.ts'] = 'export class C {}\n')));
  assert.equal(r.status, 1);
  assert.match(r.line('licensed-modules'), /^FAIL licensed-modules: nijedan @LicensedAction/);
});

// Mutation (not run): drop the trim/blank filter (pinnedRootKeys rule); [''] then counts as one key and fails the
// base64url check instead of "prazna", so the reason assertion fails.
test('check-licensing-prep: an empty root list fails, also with blank or commented-out entries', () => {
  for (const list of ['[]', "['', '  ']", `[\n  // '${ROOT_KEY}',\n]`, `[ /* '${ROOT_KEY}' */ ]`]) {
    const r = run(fixture((f) => (f['packages/hub-protocol/src/production-root.ts'] = ROOT_TS(list))));
    assert.equal(r.status, 1, list);
    assert.match(r.line('production-root'), /^FAIL production-root: lista je prazna/, list);
    assert.ok(!r.out.includes(ROOT_KEY), 'a key value reached the output');
  }
});

test('check-licensing-prep: a root entry that is not an Ed25519 key, a duplicate, or a non-literal fails', () => {
  const cases = [
    [`['${ROOT_KEY}', 'abc']`, /unos 2 nije Ed25519 javni ključ/],
    [`['${ROOT_KEY}', '${ROOT_KEY}']`, /isti ključ je naveden dvaput/],
    ['[...OTHER_KEYS]', /ne sadrži samo string literale/],
  ];
  for (const [list, reason] of cases) {
    const r = run(fixture((f) => (f['packages/hub-protocol/src/production-root.ts'] = ROOT_TS(list))));
    assert.equal(r.status, 1, list);
    assert.match(r.line('production-root'), reason, list);
  }
});

// Mutation (not run): match the key anywhere in the line (includes) instead of at its start; the commented line then
// counts and this fails.
test('check-licensing-prep: a required key that is missing or only commented out in .env.example fails by name', () => {
  for (const edit of [(e) => e.replace('HUB_ROOT_KEYSET=\n', ''), (e) => e.replace('HUB_ROOT_KEYSET=', '# HUB_ROOT_KEYSET=')]) {
    const r = run(fixture((f) => (f['.env.example'] = edit(ENV()))));
    assert.equal(r.status, 1);
    assert.match(r.line('env-example-keys'), /^FAIL env-example-keys: nedostaje .*HUB_ROOT_KEYSET/);
  }
});

// Mutation (not run): print the offending line instead of the key name; the sentinel then shows and this fails.
test('check-licensing-prep: a secret with a value in .env.example fails by key name and the value is not printed', () => {
  const r = run(fixture((f) => (f['.env.example'] = ENV().replace('HOTEL_SECRET_KEY=', `HOTEL_SECRET_KEY=${SECRET_SENTINEL}`))));
  assert.equal(r.status, 1);
  assert.match(r.line('env-example-secrets'), /^FAIL env-example-secrets: .*HOTEL_SECRET_KEY/);
  assert.match(r.line('env-example-keys'), /^PASS/);
  assert.ok(!r.out.includes(SECRET_SENTINEL), 'the secret value reached the output');
});

test('check-licensing-prep: a missing --root directory or an unknown argument exits 2', () => {
  for (const args of [['--root', join(tmpdir(), 'licensing-prep-does-not-exist-7Qx')], ['--publish']]) {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
  }
});
