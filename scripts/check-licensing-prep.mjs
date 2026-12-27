#!/usr/bin/env node
// Local, read-only check before the hotel goes to production licensing
// (docs/runbooks/production-licensing-prep.md). No network, no tokens, no env file:
// it reads only files in the repository.
//
//   node scripts/check-licensing-prep.mjs [--root <repo>]
//
// One line per item, PASS or FAIL (plus INFO lines); exit 0 when every item
// passes, 1 when any fails, 2 on bad arguments. Values from .env.example and the
// pinned root keys are never printed: only key names and counts.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Keys production licensing needs to be documented in .env.example (docs/produkcija-licenca.md, docs/produkcija-hub.md). */
const REQUIRED_ENV_KEYS = [
  'HOTEL_ENV',
  'CENTRAL_ADMIN_URL',
  'CENTRAL_ADMIN_ALLOW_HTTP',
  'HOTEL_ROOT_KEYSET',
  'HOTEL_SECRET_KEY',
  'HOTEL_PUBLISHER_TOKEN',
  'HUB_ENV',
  'HUB_ROOT_KEYSET',
  'HUB_CENTRAL_ADMIN_URL',
  'HUB_CENTRAL_ADMIN_TOKEN',
  'HUB_INTERNAL_TOKEN',
  'HUB_PAYMENT_PROVIDER',
];
/** Secrets: .env.example is in a public repo, so these lines must stay empty. */
const SECRET_ENV_KEYS = [
  'HOTEL_ROOT_KEYSET',
  'HOTEL_SECRET_KEY',
  'HOTEL_PUBLISHER_TOKEN',
  'HUB_ROOT_KEYSET',
  'HUB_CENTRAL_ADMIN_TOKEN',
  'HUB_INTERNAL_TOKEN',
  'HUB_PAYMENT_MOCK_SECRET',
];
/** A limit the licence does not carry is a ban (assertLimit), so every plan needs these two. */
const REQUIRED_LIMITS = ['rooms', 'users'];
const CORE_MODULES = ['hotel.core', 'hotel.folio'];
const EXPIRY_MODES = ['safe_mode', 'hard_lock'];
/** Ed25519 public key: 32 bytes, base64url without padding. */
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;

function parseArgs(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  let root = resolve(here, '..');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) root = resolve(argv[++i]);
    else return null;
  }
  return existsSync(root) && statSync(root).isDirectory() ? root : null;
}

const read = (root, rel) => readFileSync(join(root, rel), 'utf8');

function checkManifest(root) {
  let m;
  try {
    m = JSON.parse(read(root, 'product/manifest.json'));
  } catch (err) {
    return { ok: false, detail: `product/manifest.json nije čitljiv JSON (${err.code ?? err.name})`, keys: null };
  }
  const problems = [];
  if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version)) problems.push('version nije oblika X.Y.Z');
  if (!Array.isArray(m.expiry_modes) || m.expiry_modes.length === 0 || !m.expiry_modes.every((e) => EXPIRY_MODES.includes(e)))
    problems.push(`expiry_modes mora biti neprazna lista od ${EXPIRY_MODES.join(', ')}`);
  const modules = Array.isArray(m.modules) ? m.modules : [];
  if (modules.length === 0) problems.push('modules je prazan ili nije lista');
  const keys = new Set();
  for (const [i, mod] of modules.entries()) {
    const key = typeof mod?.key === 'string' ? mod.key : `#${i}`;
    if (!/^hotel\.[a-z][a-z0-9_]*$/.test(key)) problems.push(`modul ${key}: key nije hotel.<ime>`);
    if (keys.has(key)) problems.push(`modul ${key} je naveden dvaput`);
    keys.add(key);
    if (typeof mod?.name !== 'string' || !mod.name.trim()) problems.push(`modul ${key}: nema name`);
    if (typeof mod?.core !== 'boolean') problems.push(`modul ${key}: core nije true/false`);
    if (typeof mod?.remote_toggle !== 'boolean') problems.push(`modul ${key}: remote_toggle nije true/false`);
    if (!Array.isArray(mod?.depends_on)) problems.push(`modul ${key}: depends_on nije lista`);
    if (!Array.isArray(mod?.required_by_profile)) problems.push(`modul ${key}: required_by_profile nije lista`);
  }
  for (const mod of modules) {
    for (const dep of Array.isArray(mod?.depends_on) ? mod.depends_on : [])
      if (!keys.has(dep)) problems.push(`modul ${mod.key}: zavisi od nepoznatog ${dep}`);
  }
  for (const core of CORE_MODULES) {
    if (!modules.some((mod) => mod?.key === core && mod.core === true)) problems.push(`nema ${core} sa core: true`);
  }
  const limits = Array.isArray(m.limit_types) ? m.limit_types.map((l) => l?.key) : [];
  if (new Set(limits).size !== limits.length) problems.push('limit_types ima dvostruk ključ');
  for (const l of REQUIRED_LIMITS) if (!limits.includes(l)) problems.push(`limit_types nema ${l}`);
  if (!Array.isArray(m.metric_types)) problems.push('metric_types nije lista');
  if (problems.length) return { ok: false, detail: problems.join('; '), keys: null };
  return { ok: true, detail: `verzija ${m.version}, ${modules.length} modula, ${limits.length} tipova limita`, keys };
}

function tsFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...tsFiles(p));
    else if (/\.ts$/.test(e.name) && !/\.(spec|test|d)\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

function checkLicensedModules(root, manifestKeys) {
  if (!manifestKeys) return { ok: false, detail: 'manifest ne prolazi proveru, pa nema sa čim da se poredi' };
  const appsDir = join(root, 'apps');
  const apps = existsSync(appsDir) ? readdirSync(appsDir, { withFileTypes: true }).filter((e) => e.isDirectory()) : [];
  const problems = [];
  const used = new Map(); // module -> first place it is used
  let count = 0;
  for (const app of apps) {
    const files = tsFiles(join(appsDir, app.name, 'src')).map((f) => ({ f, text: readFileSync(f, 'utf8') }));
    const consts = new Map(); // NAME -> Set of string values, within this app
    for (const { text } of files) {
      for (const c of text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*(?::\s*string\s*)?=\s*['"]([^'"]*)['"]/g)) {
        if (!consts.has(c[1])) consts.set(c[1], new Set());
        consts.get(c[1]).add(c[2]);
      }
    }
    for (const { f, text } of files) {
      for (const u of text.matchAll(/@LicensedAction\(\s*(?:'([^']*)'|"([^"]*)"|([A-Za-z_$][\w$]*))\s*,/g)) {
        count++;
        const where = `${relative(root, f).replace(/\\/g, '/')}:${lineOf(text, u.index)}`;
        let mod = u[1] ?? u[2];
        if (mod === undefined) {
          const values = consts.get(u[3]);
          if (!values) {
            problems.push(`${where}: ${u[3]} nije konstanta sa vrednošću u ${app.name}/src`);
            continue;
          }
          if (values.size > 1) {
            problems.push(`${where}: ${u[3]} ima više vrednosti u ${app.name}/src`);
            continue;
          }
          [mod] = values;
        }
        if (!used.has(mod)) used.set(mod, where);
      }
    }
  }
  if (count === 0) return { ok: false, detail: 'nijedan @LicensedAction pod apps/*/src (pretraga ne vidi kod)' };
  for (const [mod, where] of used) if (!manifestKeys.has(mod)) problems.push(`${mod} (${where}) nije u manifestu`);
  const unused = [...manifestKeys].filter((k) => !used.has(k));
  const info = unused.length ? `moduli iz manifesta bez @LicensedAction (još bez koda): ${unused.join(', ')}` : null;
  if (problems.length) return { ok: false, detail: problems.join('; '), info };
  return { ok: true, detail: `${count} upotreba, ${used.size} modula, svi u manifestu`, info };
}

function checkProductionRoot(root) {
  let text;
  try {
    text = read(root, 'packages/hub-protocol/src/production-root.ts');
  } catch {
    return { ok: false, detail: 'packages/hub-protocol/src/production-root.ts ne postoji' };
  }
  const m = text.match(/PRODUCTION_ROOT_PUBLIC_KEYS\s*(?::[^=]*)?=\s*\[([^\]]*)\]/);
  if (!m) return { ok: false, detail: 'PRODUCTION_ROOT_PUBLIC_KEYS = [...] nije nađen' };
  // Comments inside the list do not count (base64url keys never contain a slash).
  const body = m[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const literal = /'([^']*)'|"([^"]*)"|`([^`]*)`/g;
  const rest = body.replace(literal, '').replace(/[\s,]/g, '');
  if (rest) return { ok: false, detail: 'lista ne sadrži samo string literale, pa se ne može proveriti bez pokretanja koda' };
  // Same rule as pinnedRootKeys: trimmed, blank entries dropped.
  const keys = [...body.matchAll(literal)].map((x) => (x[1] ?? x[2] ?? x[3]).trim()).filter((k) => k !== '');
  if (keys.length === 0) return { ok: false, detail: 'lista je prazna: produkcioni start hotel-api i huba se odbija' };
  const bad = keys.map((k, i) => (PUBLIC_KEY.test(k) ? null : i + 1)).filter((i) => i !== null);
  if (bad.length) return { ok: false, detail: `unos ${bad.join(', ')} nije Ed25519 javni ključ (43 znaka base64url)` };
  if (new Set(keys).size !== keys.length) return { ok: false, detail: 'isti ključ je naveden dvaput' };
  return { ok: true, detail: `${keys.length} ključ(a) korena` };
}

function envLines(root) {
  try {
    return read(root, '.env.example').split(/\r?\n/);
  } catch {
    return null;
  }
}

function checkEnvKeys(lines) {
  if (!lines) return { ok: false, detail: '.env.example ne postoji' };
  const missing = REQUIRED_ENV_KEYS.filter((k) => !lines.some((l) => l.startsWith(`${k}=`)));
  if (missing.length) return { ok: false, detail: `nedostaje (nezakomentarisan red KEY=): ${missing.join(', ')}` };
  return { ok: true, detail: `${REQUIRED_ENV_KEYS.length} ključeva postoji` };
}

function checkEnvSecrets(lines) {
  if (!lines) return { ok: false, detail: '.env.example ne postoji' };
  const filled = SECRET_ENV_KEYS.filter((k) => lines.some((l) => l.startsWith(`${k}=`) && l.slice(k.length + 1).trim() !== ''));
  if (filled.length) return { ok: false, detail: `tajna ima vrednost u javnom .env.example (vrednost se ne ispisuje): ${filled.join(', ')}` };
  return { ok: true, detail: 'tajne su prazne' };
}

const root = parseArgs(process.argv.slice(2));
if (!root) {
  console.error('Upotreba: node scripts/check-licensing-prep.mjs [--root <postojeći direktorijum repoa>]');
  process.exit(2);
}

const manifest = checkManifest(root);
const lines = envLines(root);
const results = [
  ['manifest', manifest],
  ['licensed-modules', checkLicensedModules(root, manifest.keys)],
  ['production-root', checkProductionRoot(root)],
  ['env-example-keys', checkEnvKeys(lines)],
  ['env-example-secrets', checkEnvSecrets(lines)],
];
for (const [name, r] of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name}: ${r.detail}`);
  if (r.info) console.log(`INFO ${name}: ${r.info}`);
}
const failed = results.filter(([, r]) => !r.ok).length;
console.log(failed ? `${failed} od ${results.length} stavki ne prolazi.` : `Svih ${results.length} stavki prolazi.`);
process.exit(failed ? 1 : 0);
