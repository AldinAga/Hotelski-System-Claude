#!/usr/bin/env node
// Publishes a hotel release to the Centralni admin:
//   POST {CENTRAL_ADMIN_URL}/v1/products/hotel/releases
//   Authorization: Bearer {HOTEL_PUBLISHER_TOKEN}   (a product_publisher service token)
//
//   CENTRAL_ADMIN_URL=http://192.168.1.199:4100 HOTEL_PUBLISHER_TOKEN=... \
//     node scripts/publish-release.mjs --allow-http --channel stable --ref <image ref> --digest sha256:<64 hex> [--notes-file notes.md]
//
// Options: --channel stable|beta (required), --ref, --digest (required), --name (artifact name,
// default hotel), --notes-file, --protocol-min (default: the build's protocol version),
// --allow-http (a non-loopback http:// centre, e.g. the LAN one; https and loopback need no flag).
// The manifest version must equal the release version.
// Test overrides: --package, --manifest, --protocol-file.
//
// The version comes from apps/hotel-api/package.json and 0.0.0 is refused. The manifest is sent
// unchanged (it keeps its own version). Exit 0: published, or this version already exists.
// Exit 1: bad input, the Centralni admin refused the release (problems printed one per line) or
// was unreachable. The token is never printed; redirects are refused so it cannot leave for
// another location.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function fail(message) {
  console.error(`Neuspešno: ${message}`);
  process.exit(1);
}

function readText(path, what) {
  try {
    return readFileSync(path, 'utf8');
  } catch (err) {
    return fail(`${what} ${path} nije čitljiv (${err.message}).`);
  }
}

const baseUrl = (process.env.CENTRAL_ADMIN_URL ?? '').trim().replace(/\/+$/, '');
const token = (process.env.HOTEL_PUBLISHER_TOKEN ?? '').trim();
if (!baseUrl) fail('CENTRAL_ADMIN_URL nije postavljen.');
if (!token) fail('HOTEL_PUBLISHER_TOKEN nije postavljen (servisni token product_publisher iz Centralnog admina).');

// The bearer token must not cross a network in clear text (the hotel client has the same rule).
let centre;
try {
  centre = new URL(baseUrl);
} catch {
  fail('CENTRAL_ADMIN_URL nije ispravan URL.');
}
const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(centre.hostname);
if (centre.protocol !== 'https:' && !loopback && !process.argv.includes('--allow-http')) {
  fail('CENTRAL_ADMIN_URL mora biti https; za LAN bez TLS-a dodaj --allow-http.');
}

const channel = argValue('--channel');
if (channel !== 'stable' && channel !== 'beta') fail('--channel mora biti stable ili beta.');

const ref = (argValue('--ref') ?? '').trim();
if (!ref || ref.length > 500) fail('--ref je obavezan (1 do 500 znakova).');

const digest = (argValue('--digest') ?? '').trim();
if (!/^sha256:[0-9a-f]{64}$/.test(digest)) fail('--digest mora biti sha256: i 64 mala heksadecimalna znaka.');

const name = (argValue('--name') ?? 'hotel').trim();
if (name.length < 1 || name.length > 64) fail('--name mora imati 1 do 64 znakova.');

const packagePath = resolve(argValue('--package') ?? resolve(here, '../apps/hotel-api/package.json'));
let version;
try {
  version = JSON.parse(readText(packagePath, 'package.json')).version;
} catch (err) {
  fail(`package.json ${packagePath} nije ispravan JSON (${err.message}).`);
}
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) fail(`verzija "${version}" nije oblika x.y.z.`);
if (version === '0.0.0') fail('verzija 0.0.0 se ne objavljuje; podigni verziju u apps/hotel-api/package.json.');

// The build's own protocol version (H18) is read from its source so the script cannot drift from it.
const protocolSource = readText(
  resolve(argValue('--protocol-file') ?? resolve(here, '../apps/hotel-api/src/licensing/protocol.ts')),
  'protocol.ts',
);
const protocolMatch = /HOTEL_PROTOCOL_VERSION\s*=\s*(\d+)/.exec(protocolSource);
if (!protocolMatch) fail('HOTEL_PROTOCOL_VERSION nije pronađen u protocol.ts.');
const protocolMax = Number(protocolMatch[1]);
const protocolMin = argValue('--protocol-min') === undefined ? protocolMax : Number(argValue('--protocol-min'));
if (!Number.isInteger(protocolMin) || protocolMin < 1 || protocolMin > protocolMax) {
  fail(`--protocol-min mora biti ceo broj od 1 do ${protocolMax}.`);
}

const manifestPath = resolve(argValue('--manifest') ?? resolve(here, '../product/manifest.json'));
let manifest;
try {
  manifest = JSON.parse(readText(manifestPath, 'manifest'));
} catch (err) {
  fail(`manifest ${manifestPath} nije ispravan JSON (${err.message}).`);
}

// The manifest keeps its own version, so a forgotten bump would publish a manifest that
// describes another release than the one named in the body.
if (manifest?.version !== version) {
  fail(`verzija manifesta (${manifest?.version}) nije ista kao verzija izdanja (${version}); uskladi product/manifest.json.`);
}

const notesFile = argValue('--notes-file');
const notes = notesFile ? readText(resolve(notesFile), 'fajl sa beleškama') : '';

const body = { version, channel, artifacts: [{ name, ref, digest }], protocolMin, protocolMax, manifest, notes };

const scrub = (text) => String(text).split(token).join('***');

let res;
try {
  res = await fetch(`${baseUrl}/v1/products/hotel/releases`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
} catch (err) {
  fail(`Centralni admin nije dostupan na ${baseUrl} (${scrub(err.cause?.message ?? err.message)}).`);
}

const text = await res.text();
let answer = {};
try {
  answer = text ? JSON.parse(text) : {};
} catch {
  answer = { message: text.slice(0, 500) };
}

if (res.ok) {
  console.log(`Objavljeno izdanje hotel ${answer.version ?? version} (${answer.channel ?? channel}).`);
  process.exit(0);
}

if (res.status === 409 && answer.code === 'release_exists') {
  const published = answer.artifacts?.[0]?.digest ?? answer.digest;
  if (published !== undefined && published !== digest) {
    console.error(`Izdanje ${version} već postoji sa drugi digest (${published}); podignite verziju da bi hoteli dobili novu sliku.`);
    process.exit(1);
  }
  console.log(
    `Izdanje ${version} je već objavljeno; ništa nije promenjeno.` +
      (published === undefined ? ' Centar ne vraća digest: digest nije proveren, a ako je slika menjana, podignite verziju.' : ''),
  );
  process.exit(0);
}

console.error(`Centralni admin je odbio izdanje (HTTP ${res.status}${answer.code ? `, ${answer.code}` : ''}).`);
if (Array.isArray(answer.problems) && answer.problems.length > 0) {
  for (const p of answer.problems) console.error(`  - ${scrub(p)}`);
} else if (answer.message) {
  console.error(`  ${scrub(answer.message)}`);
}
process.exit(1);
