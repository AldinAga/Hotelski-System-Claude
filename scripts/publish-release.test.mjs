// Tests for scripts/publish-release.mjs against a local HTTP stub of the Centralni admin.
// Run with: node --test scripts/
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, 'publish-release.mjs');
const TOKEN = 'pk_test_secret_token_value_123';
const DIGEST = `sha256:${'ab12'.repeat(16)}`;

const dir = mkdtempSync(join(tmpdir(), 'publish-release-'));
const fixtureManifest = { version: '1.2.3', modules: [{ key: 'hotel.core' }], limit_types: [], metric_types: [], expiry_modes: ['hard_lock'] };
const manifestPath = join(dir, 'manifest.json');
const packagePath = join(dir, 'package.json');
const zeroPackagePath = join(dir, 'package-zero.json');
const notesPath = join(dir, 'notes.md');
writeFileSync(manifestPath, JSON.stringify(fixtureManifest));
writeFileSync(packagePath, JSON.stringify({ version: '1.2.3' }));
writeFileSync(zeroPackagePath, JSON.stringify({ version: '0.0.0' }));
writeFileSync(notesPath, 'Prva beleška izdanja.');

/** @type {{ method: string, url: string, headers: Record<string,string|string[]|undefined>, body: any }[]} */
let requests = [];
// The Centralni admin's 201: { id, version, channel, publishedAt } of the release it stored (releases.service.ts).
const created = () => {
  const { version, channel } = requests[requests.length - 1].body;
  return { status: 201, body: { id: 'r1', version, channel, publishedAt: '2026-12-21T10:00:00.000Z' } };
};
let respond = created;
let server;
let baseUrl;
let bystander;
let bystanderHits = 0;

before(async () => {
  server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      const r = respond(requests.length);
      res.writeHead(r.status, { 'content-type': 'application/json', ...(r.headers ?? {}) });
      res.end(r.raw ?? JSON.stringify(r.body ?? {}));
    });
  });
  bystander = createServer((req, res) => {
    bystanderHits += 1;
    res.writeHead(200).end('{}');
  });
  await Promise.all([
    new Promise((ok) => server.listen(0, '127.0.0.1', ok)),
    new Promise((ok) => bystander.listen(0, '127.0.0.1', ok)),
  ]);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  bystander.close();
});

function reset(answer) {
  requests = [];
  bystanderHits = 0;
  respond = answer ?? created;
}

const goodArgs = ['--channel', 'stable', '--ref', 'hotel-claude:abc1234', '--digest', DIGEST, '--package', packagePath, '--manifest', manifestPath];

function run(args, { env = {} } = {}) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, CENTRAL_ADMIN_URL: baseUrl, HOTEL_PUBLISHER_TOKEN: TOKEN, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('close', (code) => ok({ code, stdout, stderr }));
  });
}

describe('publish-release', () => {
  it('posts the documented body with the bearer token and exits 0 on 201', async () => {
    reset();
    const r = await run([...goodArgs, '--notes-file', notesPath]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(requests.length, 1);
    const [req] = requests;
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/products/hotel/releases');
    assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(req.body, {
      version: '1.2.3',
      channel: 'stable',
      artifacts: [{ name: 'hotel', ref: 'hotel-claude:abc1234', digest: DIGEST }],
      protocolMin: 1,
      protocolMax: 1,
      manifest: fixtureManifest,
      notes: 'Prva beleška izdanja.',
    });
    assert.match(r.stdout, /1\.2\.3/);
  });

  it('defaults to the real package version, the real manifest and protocol 1', async () => {
    reset();
    const r = await run(['--channel', 'beta', '--ref', 'x', '--digest', DIGEST, '--name', 'hotel-web']);
    assert.equal(r.code, 0, r.stderr);
    const realVersion = JSON.parse(readFileSync(resolve(here, '../apps/hotel-api/package.json'), 'utf8')).version;
    const realManifest = JSON.parse(readFileSync(resolve(here, '../product/manifest.json'), 'utf8'));
    assert.notEqual(realVersion, '0.0.0');
    assert.equal(requests[0].body.version, realVersion);
    assert.deepEqual(requests[0].body.manifest, realManifest);
    assert.ok(realManifest.modules.length >= 10, 'manifest fixture is not empty');
    assert.equal(requests[0].body.protocolMin, 1);
    assert.equal(requests[0].body.protocolMax, 1);
    assert.equal(requests[0].body.channel, 'beta');
    assert.equal(requests[0].body.artifacts[0].name, 'hotel-web');
    assert.equal(requests[0].body.notes, '');
  });

  // Follow-up of the #17 review (C e): a body of null is valid JSON, and reading .code from it threw a TypeError.
  it('a centre that answers the body null is a refusal with its status, not a crash', async () => {
    for (const raw of ['null', '[]', '7']) {
      reset(() => ({ status: 500, raw }));
      const r = await run(goodArgs);
      assert.equal(r.code, 1, raw);
      assert.match(r.stderr, /odbio izdanje \(HTTP 500\)/, raw);
      assert.doesNotMatch(r.stderr, /TypeError/, raw);
    }
  });

  it('refuses a malformed digest before anything is sent', async () => {
    const bad = [`sha256:${'AB12'.repeat(16)}`, `sha256:${'ab12'.repeat(16).slice(1)}`, 'ab12'.repeat(16), `md5:${'ab12'.repeat(16)}`, ''];
    for (const digest of bad) {
      reset();
      const r = await run(['--channel', 'stable', '--ref', 'x', '--digest', digest, '--package', packagePath, '--manifest', manifestPath]);
      assert.equal(r.code, 1, `digest ${digest}`);
      assert.match(r.stderr, /--digest/);
      assert.equal(requests.length, 0, `digest ${digest} must not reach the centre`);
    }
  });

  it('refuses version 0.0.0, a bad channel and a missing token without sending', async () => {
    reset();
    const zero = await run(['--channel', 'stable', '--ref', 'x', '--digest', DIGEST, '--package', zeroPackagePath, '--manifest', manifestPath]);
    assert.equal(zero.code, 1);
    assert.match(zero.stderr, /0\.0\.0/);

    const channel = await run(['--channel', 'nightly', '--ref', 'x', '--digest', DIGEST, '--package', packagePath, '--manifest', manifestPath]);
    assert.equal(channel.code, 1);
    assert.match(channel.stderr, /--channel/);

    const noToken = await run(goodArgs, { env: { HOTEL_PUBLISHER_TOKEN: '' } });
    assert.equal(noToken.code, 1);
    assert.match(noToken.stderr, /HOTEL_PUBLISHER_TOKEN/);
    assert.equal(requests.length, 0);
  });

  it('takes an explicit --protocol-min and refuses one above the build protocol', async () => {
    reset();
    // The build protocol is 1, so the only valid minimum is 1; 2 is above protocolMax.
    const above = await run([...goodArgs, '--protocol-min', '2']);
    assert.equal(above.code, 1);
    assert.equal(requests.length, 0);

    const protocolFile = join(dir, 'protocol.ts');
    writeFileSync(protocolFile, 'export const HOTEL_PROTOCOL_VERSION = 4;\n');
    const ok = await run([...goodArgs, '--protocol-file', protocolFile, '--protocol-min', '2']);
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(requests[0].body.protocolMin, 2);
    assert.equal(requests[0].body.protocolMax, 4);
  });

  // Review finding: the real 409 is { code, message } only, so "exit 0" meant "some image is out there".
  it('on the real 409 release_exists (no digest) exits 1 and says the image is not confirmed', async () => {
    reset(() => ({ status: 409, body: { code: 'release_exists', message: 'Izdanje verzije "1.2.3" je već objavljeno.' } }));
    const r = await run(goodArgs);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /nije potvrđeno da je to ista slika/);
    assert.doesNotMatch(r.stdout, /Objavljeno/);
    assert.equal(requests.length, 1);
  });

  it('a 2xx that does not confirm this version and channel is not "Objavljeno"', async () => {
    for (const answer of [
      { status: 200, body: {} },
      { status: 201, body: {} },
      { status: 201, body: { id: 'r1', version: '9.9.9', channel: 'stable' } },
      { status: 201, body: { id: 'r1', version: '1.2.3', channel: 'beta' } },
      { status: 204, body: undefined },
      // PR #19 review, finding 8: a 2xx whose body is valid JSON but no object, or no JSON at all.
      { status: 201, raw: 'null' },
      { status: 201, raw: '[]' },
      { status: 201, raw: '7' },
      { status: 200, raw: 'null' },
      { status: 201, raw: 'ok' },
    ]) {
      reset(() => answer);
      const r = await run(goodArgs);
      assert.equal(r.code, 1, JSON.stringify(answer));
      assert.doesNotMatch(r.stdout, /Objavljeno/);
      assert.match(r.stderr, /ne potvrđuje izdanje 1\.2\.3/, JSON.stringify(answer));
      assert.doesNotMatch(r.stderr, /TypeError/, JSON.stringify(answer));
    }
  });

  it('a value after a flag that is itself a flag is not taken as the value', async () => {
    reset();
    const r = await run(['--channel', 'stable', '--ref', '--digest', DIGEST, '--package', packagePath, '--manifest', manifestPath]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /--ref/);
    assert.equal(requests.length, 0);
  });

  it('a code or digest from the centre is printed as a short safe word, never with the token or control characters', async () => {
    reset(() => ({ status: 409, body: { code: 'release_exists', artifacts: [{ digest: `x\u001b[2J${TOKEN}\nlažni red` }] } }));
    const r = await run(goodArgs);
    assert.equal(r.code, 1);
    assert.ok(!r.stderr.includes(TOKEN));
    assert.ok(!r.stderr.includes('\u001b'));
    assert.ok(!/\nlažni red/.test(r.stderr));

    reset(() => ({ status: 422, body: { code: `bad\n${TOKEN}`, message: 'x' } }));
    const refused = await run(goodArgs);
    assert.ok(!refused.stderr.includes(TOKEN));
    assert.match(refused.stderr, /HTTP 422, bad\?+\)/);
  });

  it('refuses a CENTRAL_ADMIN_URL with credentials and never prints them', async () => {
    reset();
    const r = await run(goodArgs, { env: { CENTRAL_ADMIN_URL: 'http://korisnik:tajna-lozinka@127.0.0.2:9' } });
    assert.equal(r.code, 1);
    assert.ok(!r.stderr.includes('tajna-lozinka') && !r.stdout.includes('tajna-lozinka'));
    assert.match(r.stderr, /korisničko ime ni lozinku/);
  });

  it('on 409 release_exists exits 1 when the published digest is another one, 0 when it is the same', async () => {
    const other = `sha256:${'cd34'.repeat(16)}`;
    reset(() => ({ status: 409, body: { code: 'release_exists', artifacts: [{ digest: other }] } }));
    const differs = await run(goodArgs);
    assert.equal(differs.code, 1);
    assert.match(differs.stderr, /drugim digestom/);

    reset(() => ({ status: 409, body: { code: 'release_exists', artifacts: [{ digest: DIGEST }] } }));
    const same = await run(goodArgs);
    assert.equal(same.code, 0, same.stderr);
  });

  it('exits 1 and prints the refusal on other errors, and never prints the token', async () => {
    reset(() => ({ status: 422, body: { code: 'validation_error', message: `digest nije ispravan za ${TOKEN}` } }));
    const refused = await run(goodArgs);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /422, validation_error/);
    assert.match(refused.stderr, /digest nije ispravan/);
    assert.ok(refused.stderr.length > 0);
    assert.ok(!refused.stdout.includes(TOKEN) && !refused.stderr.includes(TOKEN), 'token leaked on refusal');

    reset(() => ({ status: 409, body: { code: 'product_archived', message: 'Proizvod je arhiviran.' } }));
    const archived = await run(goodArgs);
    assert.equal(archived.code, 1, 'only release_exists is a success');

    reset();
    const ok = await run(goodArgs);
    assert.ok(ok.stdout.length > 0);
    assert.ok(!ok.stdout.includes(TOKEN) && !ok.stderr.includes(TOKEN), 'token leaked on success');
  });

  it('refuses a plain-http centre off loopback unless --allow-http is given (L-1)', async () => {
    reset();
    const lan = { CENTRAL_ADMIN_URL: 'http://192.0.2.1:4100' };
    const refused = await run(goodArgs, { env: lan });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /https/);
    assert.ok(!refused.stderr.includes(TOKEN));

    // Past the guard the run only fails because nothing listens there (closed loopback port).
    const closed = { CENTRAL_ADMIN_URL: 'http://127.0.0.2:9' };
    const allowed = await run([...goodArgs, '--allow-http'], { env: closed });
    assert.equal(allowed.code, 1);
    assert.match(allowed.stderr, /nije dostupan/);
    assert.equal(requests.length, 0);
  });

  it('refuses a manifest whose version differs from the release version (L-2)', async () => {
    reset();
    const stale = join(dir, 'manifest-stale.json');
    writeFileSync(stale, JSON.stringify({ ...fixtureManifest, version: '1.2.2' }));
    const r = await run(goodArgs.map((a) => (a === manifestPath ? stale : a)));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /verzija manifesta/);
    assert.equal(requests.length, 0);
  });

  it('refuses a redirect instead of following it with the token', async () => {
    reset(() => ({ status: 307, headers: { location: `http://127.0.0.1:${bystander.address().port}/steal` }, body: {} }));
    const r = await run(goodArgs);
    assert.equal(r.code, 1);
    assert.equal(bystanderHits, 0);
    assert.ok(!r.stderr.includes(TOKEN));
  });
});
