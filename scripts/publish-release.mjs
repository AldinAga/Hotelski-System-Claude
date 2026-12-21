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
// unchanged (it keeps its own version). Exit 0: the centre confirmed this version and channel (201),
// or names this version as already published with the same digest. Exit 1: bad input, an answer
// that does not confirm the release, a 409 without the same digest, the Centralni admin refused the
// release (problems printed one per line) or was unreachable. The token is never printed; redirects are refused so it cannot leave for
// another location.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** The value after `name`; a following flag is not a value (`--ref --digest x` leaves --ref empty). */
function argValue(name) {
  const i = process.argv.indexOf(name);
  const next = i >= 0 ? process.argv[i + 1] : undefined;
  return next === undefined || next.startsWith('--') ? undefined : next;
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
// Credentials in the URL would be printed by fetch's own error text, and the bearer token is the only credential.
if (centre.username || centre.password) fail('CENTRAL_ADMIN_URL ne sme sadržati korisničko ime ni lozinku.');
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

const scrub = (text) =>
  String(text)
    .split(token)
    .join('***')
    .replace(/[\u0000-\u001f\u007f]/g, ' ');
/** A short machine value from the centre (a code, a digest): only safe characters, never the token. */
const word = (value) => scrub(value).replace(/[^\w.:-]/g, '?').slice(0, 100);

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
  fail(`Centralni admin nije dostupan na ${centre.host} (${scrub(err.cause?.message ?? err.message)}).`);
}

const text = await res.text();
let answer = {};
try {
  const parsed = text ? JSON.parse(text) : {};
  // null, a number or an array is valid JSON but no answer object: reading .code from it must not crash the script.
  answer = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {};
} catch {
  answer = { message: text.slice(0, 500) };
}

// The centre answers 201 { id, version, channel, publishedAt } (Admin Panel releases.service.ts publish()).
// Any other 2xx, or one for another version or channel, is not a publish this script can vouch for.
if (res.ok) {
  if (res.status === 201 && typeof answer.id === 'string' && answer.version === version && answer.channel === channel) {
    console.log(`Objavljeno izdanje hotel ${version} (${channel}).`);
    process.exit(0);
  }
  console.error(`Centralni admin je odgovorio HTTP ${res.status}, ali ne potvrđuje izdanje ${version} (${channel}); proverite u Centralnom adminu.`);
  process.exit(1);
}

// release_exists is { code, message } only (Admin Panel errors.ts): the published digest is not in it, so a
// repeat is a success only when the centre names the same digest. Otherwise nobody knows which image hotels get.
if (res.status === 409 && answer.code === 'release_exists') {
  const raw = answer.artifacts?.[0]?.digest ?? answer.digest;
  if (raw === digest) {
    console.log(`Izdanje ${version} je već objavljeno sa istim digestom; ništa nije promenjeno.`);
    process.exit(0);
  }
  console.error(
    raw === undefined
      ? `Izdanje ${version} već postoji, a centar ne vraća digest: nije potvrđeno da je to ista slika. Podignite verziju ili proverite izdanje u Centralnom adminu.`
      : `Izdanje ${version} već postoji sa drugim digestom (${word(raw)}); podignite verziju da bi hoteli dobili novu sliku.`,
  );
  process.exit(1);
}

console.error(`Centralni admin je odbio izdanje (HTTP ${res.status}${answer.code ? `, ${word(answer.code)}` : ''}).`);
if (Array.isArray(answer.problems) && answer.problems.length > 0) {
  for (const p of answer.problems) console.error(`  - ${scrub(p)}`);
} else if (answer.message) {
  console.error(`  ${scrub(answer.message)}`);
}
process.exit(1);
