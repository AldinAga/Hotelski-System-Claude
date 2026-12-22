import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { SitePackage } from '@hotel/hub-protocol';
import request from 'supertest';
import { LICENCE_CACHE_MS, TenantLicenceService } from '../src/licensing/tenant-licence.service';
import { DomainsService } from '../src/sites/domains.service';
import { SyncService } from '../src/sync/sync.service';
import { TenantsService } from '../src/tenants/tenants.service';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// Hotel websites on the hub (plan Task 11): uploads, site.publish/rollback,
// and what hotel-hub-web asks for. Two tenants each time, so every refusal has
// a positive control on the other tenant.

const INTERNAL = 'internal-token-for-the-sites-spec-0123456789';
const FIXTURE = join(__dirname, '../../../packages/hub-protocol/fixtures/valid/site.publish.json');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const png = (label: string) => Buffer.concat([PNG_MAGIC, Buffer.from(label)]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** The protocol fixture's package with every photo pointing at `hash`, and a title to tell packages apart. */
function pkg(hash: string, name: string): SitePackage {
  const p = structuredClone(JSON.parse(readFileSync(FIXTURE, 'utf8')).message.payload.package) as SitePackage;
  for (const photo of Object.values(p.photos)) photo.sizes = { '480': hash };
  p.property.name = name;
  return p;
}

describe('sites on the hub', () => {
  let app: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;
  let sync: SyncService;
  let mediaDir: string;
  let recorder: Server;
  const revalidated: Array<{ auth: unknown; body: unknown }> = [];

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    mediaDir = await mkdtemp(join(tmpdir(), 'hub-media-'));
    recorder = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        revalidated.push({ auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        res.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((resolve) => recorder.listen(0, '127.0.0.1', resolve));
    Object.assign(process.env, {
      HUB_ROOT_KEYSET: JSON.stringify(fake.rootKeySet),
      HUB_CENTRAL_ADMIN_URL: fake.url,
      HUB_CENTRAL_ADMIN_TOKEN: HUB_TOKEN,
      HUB_MEDIA_DIR: mediaDir,
      HUB_INTERNAL_TOKEN: INTERNAL,
      HUB_PUBLIC_URL: 'https://hub.example',
      HUB_PUBLIC_HOST: 'hub.example',
      HUB_WEB_INTERNAL_URL: `http://127.0.0.1:${(recorder.address() as AddressInfo).port}`,
    });
    const t = await createTestApp();
    app = t.app;
    db = t.testDb!;
    sync = app.get(SyncService);
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    await new Promise((resolve) => recorder.close(resolve));
    await rm(mediaDir, { recursive: true, force: true });
    for (const k of ['HUB_ROOT_KEYSET', 'HUB_CENTRAL_ADMIN_URL', 'HUB_CENTRAL_ADMIN_TOKEN', 'HUB_MEDIA_DIR', 'HUB_INTERNAL_TOKEN', 'HUB_PUBLIC_URL', 'HUB_PUBLIC_HOST', 'HUB_WEB_INTERNAL_URL']) {
      delete process.env[k];
    }
  });

  beforeEach(async () => {
    await db.truncate();
    revalidated.length = 0;
  });

  async function tenant(slug: string, modules = ['hotel.core', 'hotel.website']) {
    const clientId = randomUUID();
    const tenants = app.get(TenantsService);
    const { tenantId, code } = await tenants.create(clientId, slug);
    const { credential } = await tenants.pair({ code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain });
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules, limits: {} });
    return { tenantId, credential, auth: `Bearer ${credential}` };
  }

  const http = () => request(app.getHttpServer());
  const upload = (auth: string, body: Buffer, hash = sha(body)) =>
    http().put(`/v1/sync/blobs/${hash}`).set('authorization', auth).set('content-type', 'image/png').send(body);
  const internal = (path: string) => http().get(path).set('authorization', `Bearer ${INTERNAL}`);

  function send(tenantId: string, type: 'site.publish' | 'site.rollback', payload: unknown) {
    const id = randomUUID();
    return sync.receive(tenantId, JSON.stringify({ id, type, at: new Date().toISOString(), payload })).then((answer) => ({ id, answer }));
  }

  async function live(tenantId: string): Promise<number | null> {
    const { rows } = await db.pool.query('SELECT live_version FROM tenant WHERE id = $1', [tenantId]);
    return rows[0].live_version;
  }

  it('an upload is stored only when its bytes hash to the path; "missing" is per tenant', async () => {
    const a = await tenant('hotel-a');
    const b = await tenant('hotel-b');
    const img = png('facade');

    const wrong = await upload(b.auth, img, sha(png('something else')));
    expect(wrong.status).toBe(422);
    expect(wrong.body.code).toBe('hash_mismatch');
    expect((await db.pool.query('SELECT 1 FROM blob')).rowCount).toBe(0);

    expect((await upload(b.auth, Buffer.from('GIF89a not an image we take'), sha(Buffer.from('GIF89a not an image we take')))).status).toBe(422);
    expect((await upload('Bearer not-a-credential', img)).status).toBe(401);

    expect((await upload(b.auth, img)).status).toBe(204);
    const missing = (auth: string) => http().post('/v1/sync/blobs/missing').set('authorization', auth).send({ hashes: [sha(img), sha(png('x'))] });
    expect((await missing(b.auth)).body).toEqual({ missing: [sha(png('x'))] });
    // B's copy does not count for A.
    expect((await missing(a.auth)).body).toEqual({ missing: [sha(img), sha(png('x'))] });
    expect((await http().post('/v1/sync/blobs/missing').set('authorization', a.auth).send({ hashes: ['../etc/passwd'] })).body.details).toEqual({ field: 'hashes.0' });
  });

  it('a publish naming an image the tenant did not upload is refused (nack) and live stays; its own is served', async () => {
    const a = await tenant('hotel-a');
    const b = await tenant('hotel-b');
    const img = png('lobby');
    expect((await upload(b.auth, img)).status).toBe(204);

    // A names B's image: refused, nothing stored.
    const refused = await send(a.tenantId, 'site.publish', { version: 1, package: pkg(sha(img), 'Hotel A') });
    expect(refused.answer).toEqual({ type: 'nack', id: refused.id, code: 'blob_missing', field: 'payload.package.photos.logo.sizes.480' });
    expect(await live(a.tenantId)).toBeNull();
    // A hash nobody sent: refused too.
    const unsent = await send(a.tenantId, 'site.publish', { version: 1, package: pkg(sha(png('never sent')), 'Hotel A') });
    expect(unsent.answer).toMatchObject({ type: 'nack', code: 'blob_missing' });

    // Positive control: B publishes with its own image.
    const ok = await send(b.tenantId, 'site.publish', { version: 1, package: pkg(sha(img), 'Hotel B') });
    expect(ok.answer).toEqual({ type: 'ack', id: ok.id });
    expect(await live(b.tenantId)).toBe(1);
    const resolved = await internal('/v1/sites/resolve?slug=hotel-b');
    expect(resolved.status).toBe(200);
    expect(resolved.body).toMatchObject({ tenantId: b.tenantId, slug: 'hotel-b', available: true, siteUrl: 'https://hub.example/_t/hotel-b' });
    expect(resolved.body.live.property.name).toBe('Hotel B');

    // hotel-hub-web is told to drop its copy, after the commit.
    await new Promise((r) => setTimeout(r, 1_500));
    expect(revalidated).toEqual([{ auth: `Bearer ${INTERNAL}`, body: { tags: ['site:slug:hotel-b'] } }]);
  });

  it('rollback to a version the hub does not have: nack, live stays; to one it has: served again', async () => {
    const a = await tenant('hotel-a');
    const img = png('facade');
    await upload(a.auth, img);
    await send(a.tenantId, 'site.publish', { version: 1, package: pkg(sha(img), 'First') });
    await send(a.tenantId, 'site.publish', { version: 2, package: pkg(sha(img), 'Second') });
    expect(await live(a.tenantId)).toBe(2);

    const missing = await send(a.tenantId, 'site.rollback', { version: 7 });
    expect(missing.answer).toEqual({ type: 'nack', id: missing.id, code: 'version_not_found', field: 'payload.version' });
    expect(await live(a.tenantId)).toBe(2);

    // Another tenant's version 1 is not this tenant's.
    const b = await tenant('hotel-b');
    expect((await send(b.tenantId, 'site.rollback', { version: 1 })).answer).toMatchObject({ type: 'nack', code: 'version_not_found' });
    expect(await live(b.tenantId)).toBeNull();

    expect((await send(a.tenantId, 'site.rollback', { version: 1 })).answer).toMatchObject({ type: 'ack' });
    expect(await live(a.tenantId)).toBe(1);
    expect((await internal('/v1/sites/resolve?slug=hotel-a')).body.live.property.name).toBe('First');
  });

  it("a tenant's images are served only through its own site: A's image over B's host is 404", async () => {
    const a = await tenant('hotel-a');
    const b = await tenant('hotel-b');
    const imgA = png('only A');
    const imgB = png('only B');
    await upload(a.auth, imgA);
    await upload(b.auth, imgB);
    await db.pool.query(`UPDATE tenant SET domain = 'hotel-a.example', domain_verified_at = now() WHERE id = $1`, [a.tenantId]);
    await db.pool.query(`UPDATE tenant SET domain = 'hotel-b.example', domain_verified_at = now() WHERE id = $1`, [b.tenantId]);

    const ownA = await internal(`/v1/sites/media/${sha(imgA)}?host=hotel-a.example`);
    expect(ownA.status).toBe(200);
    expect(ownA.headers['content-type']).toBe('image/png');
    expect(Buffer.compare(ownA.body as Buffer, imgA)).toBe(0);
    expect((await internal(`/v1/sites/media/${sha(imgB)}?slug=hotel-b`)).status).toBe(200);

    expect((await internal(`/v1/sites/media/${sha(imgA)}?host=hotel-b.example`)).status).toBe(404);
    expect((await internal(`/v1/sites/media/${sha(imgA)}?slug=hotel-b`)).status).toBe(404);
    expect((await internal(`/v1/sites/media/..%2F..%2Fetc%2Fpasswd?slug=hotel-a`)).status).toBe(404);
    // Without the internal token nothing is served.
    expect((await http().get(`/v1/sites/media/${sha(imgA)}?slug=hotel-a`)).status).toBe(401);
    expect((await http().get('/v1/sites/resolve?slug=hotel-a').set('authorization', 'Bearer wrong')).status).toBe(401);
  });

  it('media: without hotel.website, or with a suspended tenant, its own uploaded image is the same 404 as an unknown one', async () => {
    const a = await tenant('hotel-a');
    const b = await tenant('hotel-b', ['hotel.core']);
    const img = png('own image');
    await upload(a.auth, img);
    await upload(b.auth, img);

    // Positive control: the licensed tenant gets the very same bytes.
    expect((await internal(`/v1/sites/media/${sha(img)}?slug=hotel-a`)).status).toBe(200);
    // B uploaded it (tenant_blob row exists), so only the licence refuses it.
    expect((await db.pool.query('SELECT 1 FROM tenant_blob WHERE tenant_id = $1', [b.tenantId])).rowCount).toBe(1);
    const unlicensed = await internal(`/v1/sites/media/${sha(img)}?slug=hotel-b`);
    expect([unlicensed.status, unlicensed.body.code]).toEqual([404, 'not_found']);

    const c = await tenant('hotel-c');
    await upload(c.auth, img);
    const { rows } = await db.pool.query('SELECT client_id FROM tenant WHERE id = $1', [c.tenantId]);
    fake.setAnswer(rows[0].client_id, { status: 'suspended' });
    // The upload above already asked the licence (active, cached): move past the cache so the new answer is read.
    const licence = app.get(TenantLicenceService);
    licence.now = () => Date.now() + LICENCE_CACHE_MS + 1_000;
    try {
      expect((await internal(`/v1/sites/media/${sha(img)}?slug=hotel-c`)).status).toBe(404);
    } finally {
      licence.now = Date.now;
    }
  });

  it('media: a really expired licence still serves it (read only, modules of the last active answer); with the Admin Panel down 48 h a licence running 10 more days still serves, past its graceUntil 404', async () => {
    const img = png('expiry');
    const d = await tenant('hotel-d');
    expect((await upload(d.auth, img)).status).toBe(204);
    const { rows } = await db.pool.query('SELECT client_id FROM tenant WHERE id = $1', [d.tenantId]);
    // Signed later than the active answer the upload cached, or the older active one would stay in force and prove nothing.
    await new Promise((r) => setTimeout(r, 5));
    fake.setAnswer(rows[0].client_id, { status: 'expired' });
    const licence = app.get(TenantLicenceService);
    // The upload above already asked the licence (active, cached): move past the cache so the new answer is read.
    licence.now = () => Date.now() + LICENCE_CACHE_MS + 1_000;
    try {
      expect((await internal(`/v1/sites/media/${sha(img)}?slug=hotel-d`)).status).toBe(200);
      // The licence really was expired when it served (not still the cached active answer) ...
      expect((await db.pool.query('SELECT status FROM tenant_licence WHERE tenant_id = $1', [d.tenantId])).rows).toEqual([{ status: 'expired' }]);
      // ... resolve says so, so the booking page can close itself (an active tenant carries no such field, below) ...
      expect((await internal('/v1/sites/resolve?slug=hotel-d')).body).toMatchObject({ available: true, licence: 'expired' });
      // ... a write is refused by the same answer ...
      expect((await upload(d.auth, png('after expiry'))).status).toBe(403);
      // ... and an expired answer with no active one before it keeps no module, so it serves nothing (same blob, own tenant_blob row).
      const never = await tenant('hotel-never');
      await db.pool.query('INSERT INTO tenant_blob (tenant_id, sha256) VALUES ($1, $2)', [never.tenantId, sha(img)]);
      const { rows: nr } = await db.pool.query('SELECT client_id FROM tenant WHERE id = $1', [never.tenantId]);
      fake.setAnswer(nr[0].client_id, { status: 'expired' });
      expect((await internal(`/v1/sites/media/${sha(img)}?slug=hotel-never`)).status).toBe(404);
    } finally {
      licence.now = Date.now;
    }

    const e = await tenant('hotel-e');
    expect((await upload(e.auth, img)).status).toBe(204);
    // The upload above cached the default answer: start past that cache so the answer with graceUntil is asked for.
    let clock = Date.now() + LICENCE_CACHE_MS + 1_000;
    const graceUntil = clock + 10 * 86_400_000;
    const { rows: er } = await db.pool.query('SELECT client_id FROM tenant WHERE id = $1', [e.tenantId]);
    fake.setAnswer(er[0].client_id, {
      status: 'active',
      subscriptionStatus: 'active',
      modules: ['hotel.core', 'hotel.website'],
      limits: {},
      graceUntil: new Date(graceUntil).toISOString(),
    });
    licence.now = () => clock;
    try {
      expect((await internal(`/v1/sites/media/${sha(img)}?slug=hotel-e`)).status).toBe(200);
      fake.setDown(true);
      clock += 48 * 3_600_000; // two days without the Admin Panel: the licence's own term still runs
      expect((await internal(`/v1/sites/media/${sha(img)}?slug=hotel-e`)).status).toBe(200);
      const stillActive = (await internal('/v1/sites/resolve?slug=hotel-e')).body;
      expect([stillActive.available, stillActive.licence]).toEqual([true, undefined]);
      clock = graceUntil + LICENCE_CACHE_MS; // past graceUntil: closed, outage or not
      expect((await internal(`/v1/sites/media/${sha(img)}?slug=hotel-e`)).status).toBe(404);
      expect((await internal('/v1/sites/resolve?slug=hotel-e')).body.available).toBe(false);
    } finally {
      fake.setDown(false);
      licence.now = Date.now;
    }
  });

  it('resolve: the tenant comes from the host or slug asked for; without hotel.website the site is unavailable and empty', async () => {
    const a = await tenant('hotel-a');
    const b = await tenant('hotel-b', ['hotel.core']);
    const img = png('x');
    await upload(a.auth, img);
    await upload(b.auth, img);
    await send(a.tenantId, 'site.publish', { version: 1, package: pkg(sha(img), 'Hotel A') });
    await send(b.tenantId, 'site.publish', { version: 1, package: pkg(sha(img), 'Hotel B') });
    await db.pool.query(`UPDATE tenant SET domain = 'hotel-a.example', domain_verified_at = now() WHERE id = $1`, [a.tenantId]);

    const byHost = await internal('/v1/sites/resolve?host=Hotel-A.example:443');
    expect(byHost.body).toMatchObject({ tenantId: a.tenantId, available: true, siteUrl: 'https://hotel-a.example' });
    expect(byHost.body.live.property.name).toBe('Hotel A');

    const unlicensed = await internal('/v1/sites/resolve?slug=hotel-b');
    expect(unlicensed.status).toBe(200);
    expect(unlicensed.body).toMatchObject({ tenantId: b.tenantId, available: false, live: null });

    expect((await internal('/v1/sites/resolve?slug=nobody')).status).toBe(404);
    // An unverified domain does not serve a site.
    await db.pool.query(`UPDATE tenant SET domain = 'hotel-b.example', domain_verified_at = NULL WHERE id = $1`, [b.tenantId]);
    expect((await internal('/v1/sites/resolve?host=hotel-b.example')).status).toBe(404);
  });

  it("resolve?publicKey= names the booking page's tenant; an unknown key is 404; publish drops its cache tag", async () => {
    const a = await tenant('hotel-a');
    await tenant('hotel-b');
    const key = 'pk_hotel_a';
    await db.pool.query(`UPDATE tenant SET public_key = $2 WHERE id = $1`, [a.tenantId, key]);

    const byKey = await internal(`/v1/sites/resolve?publicKey=${key}`);
    expect(byKey.status).toBe(200);
    expect(byKey.body).toMatchObject({ tenantId: a.tenantId, slug: 'hotel-a', bookingUrl: `https://hub.example/b/${key}` });
    expect((await internal('/v1/sites/resolve?publicKey=pk_nobody')).status).toBe(404);

    const img = png('key');
    await upload(a.auth, img);
    await send(a.tenantId, 'site.publish', { version: 1, package: pkg(sha(img), 'Hotel A') });
    await new Promise((r) => setTimeout(r, 1_500));
    // Calls from the previous test's publishes may land here too (their 1 s timers), so look for this one.
    expect(revalidated.map((r) => r.body)).toContainEqual({ tags: ['site:slug:hotel-a', `site:key:${key}`] });
  });

  it("resolve?publicKey= gives exactly the tenant's allowedOrigins and verified domain as frame ancestors, never another tenant's", async () => {
    const a = await tenant('hotel-a');
    const b = await tenant('hotel-b');
    const settings = (publicKey: string, allowedOrigins: string[], domain: string, propertyName: string) => ({
      publicKey,
      allowedOrigins,
      languages: ['sr', 'en'],
      requestReplyHours: 2,
      maxGuests: 4,
      domain,
      unitTypes: [],
      propertyName,
    });
    const settle = (tenantId: string, payload: unknown) =>
      sync.receive(tenantId, JSON.stringify({ id: randomUUID(), type: 'settings.public', at: new Date().toISOString(), payload }));
    expect(await settle(a.tenantId, settings('pk_frames_hotel_a', ['https://www.hotel-a.rs', 'https://booking.hotel-a.rs'], 'hotel-a.rs', 'Hotel A'))).toMatchObject({ type: 'ack' });
    expect(await settle(b.tenantId, settings('pk_frames_hotel_b', ['https://www.hotel-b.rs'], 'hotel-b.rs', 'Hotel B'))).toMatchObject({ type: 'ack' });
    // Only B's domain is verified: A's unverified domain may not frame the page.
    await db.pool.query(`UPDATE tenant SET domain_verified_at = now() WHERE id = $1`, [b.tenantId]);

    // Positive control: B's key gives B's origins and B's verified domain.
    const byB = await internal('/v1/sites/resolve?publicKey=pk_frames_hotel_b');
    expect(byB.body).toMatchObject({ tenantId: b.tenantId, propertyName: 'Hotel B' });
    expect(byB.body.frameAncestors).toEqual(['https://www.hotel-b.rs', 'https://hotel-b.rs']);

    const byA = await internal('/v1/sites/resolve?publicKey=pk_frames_hotel_a');
    expect(byA.body).toMatchObject({ tenantId: a.tenantId, propertyName: 'Hotel A' });
    expect(byA.body.frameAncestors).toEqual(['https://www.hotel-a.rs', 'https://booking.hotel-a.rs']);
  });

  it('tls/ask: 200 only for a domain whose DNS was verified to point at the hub', async () => {
    const a = await tenant('hotel-a');
    const b = await tenant('hotel-b');
    await db.pool.query(`UPDATE tenant SET domain = 'hotel-a.example' WHERE id = $1`, [a.tenantId]);
    await db.pool.query(`UPDATE tenant SET domain = 'hotel-b.example' WHERE id = $1`, [b.tenantId]);
    const domains = app.get(DomainsService);
    domains.resolver = {
      cname: async (host) => (host === 'hotel-a.example' ? ['hub.example.'] : []),
      addresses: async (host) => (host === 'hub.example' ? ['203.0.113.7'] : host === 'hotel-b.example' ? ['198.51.100.1'] : []),
    };

    expect((await http().get('/internal/tls/ask?domain=hotel-a.example')).status).toBe(404);
    await domains.checkAll();
    expect((await http().get('/internal/tls/ask?domain=hotel-a.example')).status).toBe(200);
    expect((await http().get('/internal/tls/ask?domain=hotel-b.example')).status).toBe(404);
    expect((await http().get('/internal/tls/ask?domain=unknown.example')).status).toBe(404);

    // B moves its A record to the hub: verified on the next pass; A leaves: unverified.
    domains.resolver = {
      cname: async () => [],
      addresses: async (host) => (host === 'hub.example' || host === 'hotel-b.example' ? ['203.0.113.7'] : []),
    };
    await domains.checkAll();
    expect((await http().get('/internal/tls/ask?domain=hotel-b.example')).status).toBe(200);
    expect((await http().get('/internal/tls/ask?domain=hotel-a.example')).status).toBe(404);
  });

  it("the hub's own host and names under it belong to no tenant: settings.public nack, never verified, no certificate", async () => {
    const a = await tenant('hotel-a');
    const settings = (domain: string) => ({
      publicKey: 'pk_reserved_hotel_a',
      allowedOrigins: [],
      languages: ['sr'],
      requestReplyHours: 2,
      maxGuests: 2,
      domain,
      unitTypes: [],
    });
    const settle = (domain: string) => sendSettings(a.tenantId, settings(domain));
    for (const domain of ['hub.example', 'www.hub.example']) {
      const { id, answer } = await settle(domain);
      expect([domain, answer]).toEqual([domain, { type: 'nack', id, code: 'domain_reserved', field: 'payload.domain' }]);
    }
    expect((await db.pool.query('SELECT domain FROM tenant WHERE id = $1', [a.tenantId])).rows[0].domain).toBeNull();
    // Positive control: a name that only ends in the same letters is the tenant's.
    expect((await settle('myhub.example')).answer).toMatchObject({ type: 'ack' });

    // A row stored before the refusal existed: DNS points at the hub, yet the pass never verifies it.
    await db.pool.query(`UPDATE tenant SET domain = 'www.hub.example', domain_verified_at = NULL WHERE id = $1`, [a.tenantId]);
    const domains = app.get(DomainsService);
    domains.resolver = { cname: async () => ['hub.example.'], addresses: async () => ['203.0.113.7'] };
    await domains.checkAll();
    expect((await db.pool.query('SELECT domain_verified_at FROM tenant WHERE id = $1', [a.tenantId])).rows[0].domain_verified_at).toBeNull();
    // One verified by an older hub loses it on the next pass.
    await db.pool.query(`UPDATE tenant SET domain_verified_at = now() WHERE id = $1`, [a.tenantId]);
    await domains.checkAll();
    expect((await db.pool.query('SELECT domain_verified_at FROM tenant WHERE id = $1', [a.tenantId])).rows[0].domain_verified_at).toBeNull();
    expect((await http().get('/internal/tls/ask?domain=www.hub.example')).status).toBe(404);
    expect((await internal('/v1/sites/resolve?host=www.hub.example')).status).toBe(404);
  });

  function sendSettings(tenantId: string, payload: unknown) {
    const id = randomUUID();
    return sync.receive(tenantId, JSON.stringify({ id, type: 'settings.public', at: new Date().toISOString(), payload })).then((answer) => ({ id, answer }));
  }
});
