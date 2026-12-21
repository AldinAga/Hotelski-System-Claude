import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { type AriDay, parseHubToHotel } from '@hotel/hub-protocol';
import request from 'supertest';
import { AriStore } from '../src/ari/ari.store';
import { DB, type Db } from '../src/db/tokens';
import { HubMail } from '../src/public-api/hub-mail';
import { PUBLIC_REQUEST_DATA_DAYS, PublicRequestPurge } from '../src/public-api/public-request-purge';
import { belgradeDay } from '../src/public-api/public-requests.service';
import { RateLimiter } from '../src/public-api/rate-limit';
import { HubTurnstile } from '../src/public-api/turnstile';
import { SyncService } from '../src/sync/sync.service';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// The public booking API at its HTTP boundary: the tenant is decided by the
// public key in the path, settings and ARI arrive through the real channel
// handlers, and every refusal names its status and code.

const SHARED = '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02';
const ONLY_B = '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f03';
const SITE = 'https://www.hotel-a.rs';
const PLATFORM = 'http://hub.test:4211';
const FOREIGN = 'https://evil.example';
const BOOKING = ['hotel.core', 'hotel.booking_engine'];

const TODAY = belgradeDay(new Date());
function day(offset: number): string {
  const d = new Date(`${TODAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}
const STAY = { arrival: day(10), departure: day(12) };
const SEARCH = `arrival=${STAY.arrival}&departure=${STAY.departure}&adults=2&children=0`;

describe('public API /v1/public/:publicKey', () => {
  let app: INestApplication;
  let untrusted: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    process.env.HUB_CENTRAL_ADMIN_URL = fake.url;
    process.env.HUB_CENTRAL_ADMIN_TOKEN = HUB_TOKEN;
    // The signed licence check verifies against this key set.
    process.env.HUB_ROOT_KEYSET = JSON.stringify(fake.rootKeySet);
    process.env.HUB_PUBLIC_URL = `${PLATFORM}/`;
    // The hub behind hotel-hub-web: supertest connects from loopback, the trusted proxy here.
    const t = await createTestApp({ env: { HUB_TRUSTED_PROXY: 'loopback' } });
    app = t.app;
    db = t.testDb!;
    // A hub that trusts another proxy address: loopback's X-Forwarded-For must be ignored.
    untrusted = (await createTestApp({ env: { HUB_TRUSTED_PROXY: '10.255.255.1' } })).app;
  });

  afterAll(async () => {
    await untrusted.close();
    await app.close();
    await fake.close();
    delete process.env.HUB_CENTRAL_ADMIN_URL;
    delete process.env.HUB_CENTRAL_ADMIN_TOKEN;
    delete process.env.HUB_ROOT_KEYSET;
    delete process.env.HUB_PUBLIC_URL;
  });

  beforeEach(async () => {
    await db.truncate();
    for (const a of [app, untrusted]) a.get(RateLimiter).clear();
    jest.restoreAllMocks();
  });

  const server = () => app.getHttpServer();

  async function tenant(slug: string, modules: string[] | 'suspended' = BOOKING): Promise<string> {
    const clientId = randomUUID();
    const { rows } = await db.pool.query('INSERT INTO tenant (client_id, slug) VALUES ($1, $2) RETURNING id', [clientId, slug]);
    fake.setAnswer(
      clientId,
      modules === 'suspended' ? { status: 'suspended', modules: [], limits: {} } : { status: 'active', subscriptionStatus: 'active', modules, limits: {} },
    );
    return rows[0].id;
  }

  /** Sends a channel message as the installation of `tenantId` would; returns the hub's answer. */
  async function send(tenantId: string, type: string, payload: unknown, on: INestApplication = app): Promise<unknown> {
    const id = randomUUID();
    return on.get(SyncService).receive(tenantId, JSON.stringify({ id, type, at: new Date().toISOString(), payload }));
  }

  function settings(publicKey: string, patch: Record<string, unknown> = {}) {
    return {
      publicKey,
      allowedOrigins: [SITE],
      languages: ['sr', 'en'],
      requestReplyHours: 2,
      maxGuests: 4,
      domain: null,
      unitTypes: [{ id: SHARED, name: { sr: 'Dvokrevetna soba', en: 'Double room' }, capacity: 3 }],
      ...patch,
    };
  }

  async function withSettings(slug: string, publicKey: string, patch: Record<string, unknown> = {}, modules: string[] | 'suspended' = BOOKING) {
    const id = await tenant(slug, modules);
    expect(await send(id, 'settings.public', settings(publicKey, patch))).toMatchObject({ type: 'ack' });
    return id;
  }

  async function ari(tenantId: string, unitTypeId: string, available: number, priceMinor: number): Promise<void> {
    const days: AriDay[] = [STAY.arrival, day(11)].map((date) => ({
      scope: { unitTypeId },
      date,
      available,
      priceMinor,
      minStay: 1,
      closed: false,
      cta: false,
      ctd: false,
    }));
    const store = app.get(AriStore);
    await app.get<symbol, Db>(DB).transaction((tx) => store.apply(tx, tenantId, { id: randomUUID(), type: 'ari.delta', at: new Date().toISOString(), payload: { revision: Date.now(), days } }));
  }

  function body(patch: Record<string, unknown> = {}) {
    return {
      key: `req-${randomUUID()}`,
      source: 'widget',
      guest: { firstName: 'Ana', lastName: 'Jovanović', email: 'ana@example.com' },
      unitTypeId: SHARED,
      ...STAY,
      adults: 2,
      children: 0,
      language: 'sr',
      ...patch,
    };
  }

  async function counts(): Promise<{ requests: number; deliveries: number }> {
    const r = await db.pool.query('SELECT (SELECT count(*) FROM public_request)::int AS requests, (SELECT count(*) FROM delivery)::int AS deliveries');
    return r.rows[0];
  }

  it('an unknown key is 404 on both routes; a known key without hotel.booking_engine, or of a suspended tenant, is 403 module_not_licensed', async () => {
    await withSettings('hotel-a', 'pk_hotel_a_000001');
    await withSettings('hotel-w', 'pk_hotel_w_000001', {}, ['hotel.core', 'hotel.website']);
    await withSettings('hotel-s', 'pk_hotel_s_000001', {}, 'suspended');
    // Positive control: the licensed key answers on both routes.
    await request(server()).get(`/v1/public/pk_hotel_a_000001/availability?${SEARCH}`).expect(200);
    await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(body()).expect(202);

    const unknownGet = await request(server()).get(`/v1/public/pk_nobody_00000001/availability?${SEARCH}`).expect(404);
    const unknownPost = await request(server()).post('/v1/public/pk_nobody_00000001/requests').send(body()).expect(404);
    expect(unknownGet.body).toEqual({ code: 'not_found', message: 'Nije pronađeno.', details: null });
    expect(unknownPost.body).toEqual(unknownGet.body);
    for (const key of ['pk_hotel_w_000001', 'pk_hotel_s_000001']) {
      const get = await request(server()).get(`/v1/public/${key}/availability?${SEARCH}`).expect(403);
      const post = await request(server()).post(`/v1/public/${key}/requests`).send(body()).expect(403);
      expect([get.body.code, post.body.code]).toEqual(['module_not_licensed', 'module_not_licensed']);
    }
    expect(await counts()).toEqual({ requests: 1, deliveries: 1 });
  });

  it("two tenants with ARI: key B returns B's results; key A never returns B's days or types", async () => {
    const a = await withSettings('hotel-a', 'pk_hotel_a_000001');
    const b = await withSettings('hotel-b', 'pk_hotel_b_000001', {
      unitTypes: [
        { id: SHARED, name: { sr: 'Dvokrevetna' }, capacity: 3 },
        { id: ONLY_B, name: { sr: 'Apartman' }, capacity: 4 },
      ],
    });
    await ari(b, SHARED, 7, 500_000);
    await ari(b, ONLY_B, 1, 900_000);

    const resB = await request(server()).get(`/v1/public/pk_hotel_b_000001/availability?${SEARCH}`).expect(200);
    expect(resB.body.results).toEqual([
      // Seven free units are shown as three (AVAILABLE_CAP): the API does not give away occupancy.
      { unitTypeId: SHARED, available: 3, totalMinor: 1_000_000, minStay: 1, reason: null },
      { unitTypeId: ONLY_B, available: 1, totalMinor: 1_800_000, minStay: 1, reason: null },
    ]);
    expect(resB.body.currency).toBe('RSD');
    expect(typeof resB.body.freshAt).toBe('string');

    const empty = await request(server()).get(`/v1/public/pk_hotel_a_000001/availability?${SEARCH}`).expect(200);
    expect(empty.body).toEqual({ results: [], currency: 'RSD', freshAt: null });

    await ari(a, SHARED, 2, 800_000);
    const resA = await request(server()).get(`/v1/public/pk_hotel_a_000001/availability?${SEARCH}`).expect(200);
    expect(resA.body.results).toEqual([{ unitTypeId: SHARED, available: 2, totalMinor: 1_600_000, minStay: 1, reason: null }]);

    // A guest of A cannot request B's type either.
    const refused = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(body({ unitTypeId: ONLY_B })).expect(422);
    expect(refused.body.details).toEqual({ field: 'unitTypeId' });
  });

  it('search: a party bigger than a type is not offered that type; past dates, long stays and bad numbers are 422 with the field', async () => {
    const b = await withSettings('hotel-b', 'pk_hotel_b_000001', {
      unitTypes: [
        { id: SHARED, name: { sr: 'Dvokrevetna' }, capacity: 2 },
        { id: ONLY_B, name: { sr: 'Apartman' }, capacity: 4 },
      ],
    });
    await ari(b, SHARED, 3, 100);
    await ari(b, ONLY_B, 3, 200);
    const three = await request(server()).get(`/v1/public/pk_hotel_b_000001/availability?arrival=${STAY.arrival}&departure=${STAY.departure}&adults=2&children=1`).expect(200);
    expect(three.body.results.map((r: { unitTypeId: string }) => r.unitTypeId)).toEqual([ONLY_B]);

    const cases: Array<[string, string]> = [
      [`arrival=${day(-1)}&departure=${day(1)}&adults=2`, 'arrival'],
      [`arrival=${day(1)}&departure=${day(32)}&adults=2`, 'departure'],
      [`arrival=${day(3)}&departure=${day(2)}&adults=2`, 'departure'],
      [`arrival=${STAY.arrival}&departure=${STAY.departure}&adults=0`, 'adults'],
      [`arrival=${STAY.arrival}&departure=${STAY.departure}&adults=2.5`, 'adults'],
      [`arrival=${STAY.arrival}&departure=${STAY.departure}&adults=4&children=1`, 'adults'],
    ];
    for (const [query, field] of cases) {
      const res = await request(server()).get(`/v1/public/pk_hotel_b_000001/availability?${query}`).expect(422);
      expect([query, res.body.code, res.body.details]).toEqual([query, 'validation_failed', { field }]);
    }
  });

  it('config gives the booking page its settings and no Turnstile site key while Turnstile is off', async () => {
    await withSettings('hotel-a', 'pk_hotel_a_000001');
    const res = await request(server()).get('/v1/public/pk_hotel_a_000001/config').expect(200);
    expect(res.body).toEqual({
      languages: ['sr', 'en'],
      requestReplyHours: 2,
      maxGuests: 4,
      unitTypes: [{ id: SHARED, name: { sr: 'Dvokrevetna soba', en: 'Double room' }, capacity: 3 }],
      turnstileSiteKey: null,
    });
  });

  it("settings.public with another tenant's key or domain: nack, and the key and domain stay with the first tenant", async () => {
    const a = await withSettings('hotel-a', 'pk_hotel_a_000001', { domain: 'hotel-a.rs' });
    const b = await tenant('hotel-b');
    expect(await send(b, 'settings.public', settings('pk_hotel_a_000001', { unitTypes: [{ id: ONLY_B, name: { sr: 'B' }, capacity: 2 }] }))).toMatchObject({
      type: 'nack',
      code: 'public_key_taken',
      field: 'payload.publicKey',
    });
    expect(await send(b, 'settings.public', settings('pk_hotel_b_000001', { domain: 'hotel-a.rs' }))).toMatchObject({
      type: 'nack',
      code: 'domain_taken',
      field: 'payload.domain',
    });
    const { rows } = await db.pool.query('SELECT id, public_key, domain FROM tenant ORDER BY slug');
    expect(rows).toEqual([
      { id: a, public_key: 'pk_hotel_a_000001', domain: 'hotel-a.rs' },
      { id: b, public_key: null, domain: null },
    ]);
    const config = await request(server()).get('/v1/public/pk_hotel_a_000001/config').expect(200);
    expect(config.body.unitTypes.map((t: { id: string }) => t.id)).toEqual([SHARED]);

    // Positive control: B's own key is taken; a new domain of A drops its verification.
    expect(await send(b, 'settings.public', settings('pk_hotel_b_000001'))).toMatchObject({ type: 'ack' });
    await db.pool.query('UPDATE tenant SET domain_verified_at = now() WHERE id = $1', [a]);
    expect(await send(a, 'settings.public', settings('pk_hotel_a_000001', { domain: 'hotel-a.rs' }))).toMatchObject({ type: 'ack' });
    expect((await db.pool.query('SELECT domain_verified_at FROM tenant WHERE id = $1', [a])).rows[0].domain_verified_at).not.toBeNull();
    expect(await send(a, 'settings.public', settings('pk_hotel_a_000001', { domain: 'www.hotel-a.rs' }))).toMatchObject({ type: 'ack' });
    expect((await db.pool.query('SELECT domain, domain_verified_at FROM tenant WHERE id = $1', [a])).rows[0]).toEqual({
      domain: 'www.hotel-a.rs',
      domain_verified_at: null,
    });
  });

  it('CORS: the allowed origins, the verified domain and the platform pass with headers; another origin is 403 and its preflight has no ACAO', async () => {
    const a = await withSettings('hotel-a', 'pk_hotel_a_000001', { domain: 'hotel-a.rs' });
    const url = `/v1/public/pk_hotel_a_000001/availability?${SEARCH}`;
    for (const origin of [SITE, PLATFORM]) {
      const res = await request(server()).get(url).set('Origin', origin).expect(200);
      expect([res.headers['access-control-allow-origin'], res.headers.vary]).toEqual([origin, 'Origin']);
      const pre = await request(server()).options('/v1/public/pk_hotel_a_000001/requests').set('Origin', origin).set('Access-Control-Request-Method', 'POST').expect(204);
      expect(pre.headers['access-control-allow-origin']).toBe(origin);
      expect(pre.headers['access-control-allow-methods']).toBe('GET, POST');
    }
    // Not a browser: no Origin, no CORS headers, still served.
    const plain = await request(server()).get(url).expect(200);
    expect(plain.headers['access-control-allow-origin']).toBeUndefined();

    // The domain counts only once verified.
    for (const origin of [FOREIGN, 'https://hotel-a.rs', 'null']) {
      const refused = await request(server()).get(url).set('Origin', origin).expect(403);
      expect([origin, refused.body.code, refused.headers['access-control-allow-origin']]).toEqual([origin, 'origin_refused', undefined]);
      const pre = await request(server()).options('/v1/public/pk_hotel_a_000001/requests').set('Origin', origin).set('Access-Control-Request-Method', 'POST').expect(403);
      expect(pre.headers['access-control-allow-origin']).toBeUndefined();
    }
    const post = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').set('Origin', FOREIGN).send(body()).expect(403);
    expect(post.body.code).toBe('origin_refused');
    expect(await counts()).toEqual({ requests: 0, deliveries: 0 });

    await db.pool.query('UPDATE tenant SET domain_verified_at = now() WHERE id = $1', [a]);
    const verified = await request(server()).get(url).set('Origin', 'https://hotel-a.rs').expect(200);
    expect(verified.headers['access-control-allow-origin']).toBe('https://hotel-a.rs');
  });

  it('X-Forwarded-For sets the client IP only when it comes from HUB_TRUSTED_PROXY', async () => {
    await withSettings('hotel-a', 'pk_hotel_a_000001');
    // The untrusted app shares the database; its licence cache is its own.
    const seen = (a: INestApplication) => jest.spyOn(a.get(RateLimiter), 'hit');
    const trustedHit = seen(app);
    const untrustedHit = seen(untrusted);
    await request(server()).get(`/v1/public/pk_hotel_a_000001/availability?${SEARCH}`).set('X-Forwarded-For', '203.0.113.7').expect(200);
    await request(untrusted.getHttpServer()).get(`/v1/public/pk_hotel_a_000001/availability?${SEARCH}`).set('X-Forwarded-For', '203.0.113.7').expect(200);
    expect(trustedHit.mock.calls).toEqual([['search', '203.0.113.7', 'pk_hotel_a_000001']]);
    expect(untrustedHit.mock.calls).toHaveLength(1);
    expect(untrustedHit.mock.calls[0][1]).toMatch(/127\.0\.0\.1$/);
  });

  it('the sixth request in a minute from one client is 429; another client behind the proxy still passes', async () => {
    await withSettings('hotel-a', 'pk_hotel_a_000001');
    const post = (ip: string, on: INestApplication = app) =>
      request(on.getHttpServer()).post('/v1/public/pk_hotel_a_000001/requests').set('X-Forwarded-For', ip).send({});
    for (let i = 0; i < 5; i++) expect((await post('203.0.113.7')).status).toBe(422);
    const sixth = await post('203.0.113.7');
    expect([sixth.status, sixth.body.code]).toEqual([429, 'rate_limited']);
    expect((await post('203.0.113.8')).status).toBe(422);

    // Without trust, five different forwarded addresses are one client.
    for (let i = 0; i < 5; i++) expect((await post(`198.51.100.${i}`, untrusted)).status).toBe(422);
    expect((await post('198.51.100.99', untrusted)).status).toBe(429);
  });

  it('the 31st search in a minute from one client is 429; another client still searches', async () => {
    await withSettings('hotel-a', 'pk_hotel_a_000001');
    const get = (ip: string) => request(server()).get(`/v1/public/pk_hotel_a_000001/availability?${SEARCH}`).set('X-Forwarded-For', ip);
    for (let i = 0; i < 30; i++) expect((await get('203.0.113.7')).status).toBe(200);
    const over = await get('203.0.113.7');
    expect([over.status, over.body.code]).toEqual([429, 'rate_limited']);
    expect((await get('203.0.113.8')).status).toBe(200);
  });

  describe('with Turnstile on', () => {
    let siteverify: Server;

    beforeAll(async () => {
      // Cloudflare's siteverify: only the token "good" passes (a dummy site key answers with an empty action).
      siteverify = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const { response } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(response === 'good' ? { success: true, action: '' } : { success: false, 'error-codes': ['invalid-input-response'] }));
        });
      });
      await new Promise<void>((resolve) => siteverify.listen(0, '127.0.0.1', resolve));
    });

    afterAll(async () => {
      app.get(HubTurnstile).config = null;
      await new Promise((resolve) => siteverify.close(resolve));
    });

    it('a bad or missing token is 403 captcha_failed and nothing is queued; a good one passes', async () => {
      app.get(HubTurnstile).config = {
        siteKey: '1x00000000000000000000AA',
        secretKey: 'test-secret',
        verifyUrl: `http://127.0.0.1:${(siteverify.address() as AddressInfo).port}`,
        timeoutMs: 2000,
      };
      await withSettings('hotel-a', 'pk_hotel_a_000001');
      for (const token of ['bad', undefined]) {
        const res = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(body({ turnstileToken: token })).expect(403);
        expect(res.body.code).toBe('captcha_failed');
      }
      expect(await counts()).toEqual({ requests: 0, deliveries: 0 });
      const config = await request(server()).get('/v1/public/pk_hotel_a_000001/config').expect(200);
      expect(config.body.turnstileSiteKey).toBe('1x00000000000000000000AA');
      await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(body({ turnstileToken: 'good' })).expect(202);
      expect(await counts()).toEqual({ requests: 1, deliveries: 1 });
    });
  });

  it('the same key twice: one public_request and one delivery; the same key with another request is 409', async () => {
    const a = await withSettings('hotel-a', 'pk_hotel_a_000001');
    await ari(a, SHARED, 2, 800_000);
    const first = body({ key: 'booking-key-0001', note: 'Kasni dolazak.' });
    const created = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(first).expect(202);
    expect(created.body).toEqual({ requestId: expect.any(String), status: 'received' });
    const again = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(first).expect(200);
    expect(again.body).toEqual(created.body);
    const other = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send({ ...first, adults: 3 }).expect(409);
    expect(other.body.code).toBe('idempotency_key_reused');
    expect(await counts()).toEqual({ requests: 1, deliveries: 1 });

    const { rows } = await db.pool.query('SELECT tenant_id, type, payload FROM delivery');
    expect(rows[0].tenant_id).toBe(a);
    const msg = parseHubToHotel(rows[0].payload);
    expect(msg).toMatchObject({
      type: 'request.new',
      payload: {
        requestId: created.body.requestId,
        source: 'widget',
        guest: { firstName: 'Ana', lastName: 'Jovanović', email: 'ana@example.com', language: 'sr' },
        unitTypeId: SHARED,
        ...STAY,
        adults: 2,
        children: 0,
        note: 'Kasni dolazak.',
        quotedTotalMinor: 1_600_000,
      },
    });
  });

  it('a wrong request is 422 with its field and nothing is queued', async () => {
    await withSettings('hotel-a', 'pk_hotel_a_000001');
    const limiter = app.get(RateLimiter);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ arrival: day(12), departure: day(10) }, 'departure'],
      [{ adults: 0 }, 'adults'],
      [{ arrival: day(1), departure: day(32) }, 'departure'],
      [{ arrival: day(-1), departure: day(2) }, 'arrival'],
      [{ guest: { firstName: 'Ana', lastName: 'J', email: 'ana.example.com' } }, 'guest.email'],
      [{ adults: 3, children: 1 }, 'adults'],
      [{ unitTypeId: randomUUID() }, 'unitTypeId'],
      [{ key: 'short' }, 'key'],
      [{ source: 'email' }, 'source'],
      [{ language: 'srb' }, 'language'],
      [{ note: 'a\u0000b' }, 'note'],
    ];
    for (const [patch, field] of cases) {
      limiter.clear();
      const res = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(body(patch));
      expect([patch, res.status, res.body.code, res.body.details]).toEqual([patch, 422, 'validation_failed', { field }]);
    }
    expect(await counts()).toEqual({ requests: 0, deliveries: 0 });
  });

  it('the "received" mail is in the language of the request, English otherwise, and names the hotel; without SMTP it is kept unsent with the reason', async () => {
    await withSettings('hotel-a', 'pk_hotel_a_000001', { propertyName: 'Hotel A' });
    await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(body({ language: 'sr' })).expect(202);
    await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(body({ language: 'de', guest: { firstName: 'Max', lastName: 'M', email: 'max@example.de' } })).expect(202);
    const { rows } = await db.pool.query('SELECT to_address, language, subject, sent_at, last_error FROM hub_mail ORDER BY to_address');
    expect(rows).toEqual([
      { to_address: 'ana@example.com', language: 'sr', subject: 'Zahtev je primljen: Hotel A', sent_at: null, last_error: 'smtp_not_configured' },
      { to_address: 'max@example.de', language: 'en', subject: 'Request received: Hotel A', sent_at: null, last_error: 'smtp_not_configured' },
    ]);
  });

  it('with SMTP the mail is sent once after the commit', async () => {
    await withSettings('hotel-a', 'pk_hotel_a_000001');
    const mail = app.get(HubMail);
    const sendMail = jest.fn().mockResolvedValue({});
    mail.smtp = { transport: { sendMail }, from: 'rezervacije@hub.test' };
    try {
      await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(body()).expect(202);
      for (let i = 0; i < 50 && sendMail.mock.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
      for (let i = 0; i < 50; i++) {
        if ((await db.pool.query('SELECT 1 FROM hub_mail WHERE sent_at IS NOT NULL')).rowCount === 1) break;
        await new Promise((r) => setTimeout(r, 50));
      }
    } finally {
      mail.smtp = null;
    }
    expect(sendMail.mock.calls).toEqual([[{ from: 'rezervacije@hub.test', to: 'ana@example.com', subject: 'Zahtev je primljen', text: expect.stringContaining('Dobar dan,\n') }]]);
    // Nothing the visitor typed is sent from the hub's mail server (H-I3).
    expect(sendMail.mock.calls[0][0].text).not.toContain('Ana');
    const { rows } = await db.pool.query('SELECT sent_at IS NOT NULL AS sent, last_error FROM hub_mail');
    expect(rows).toEqual([{ sent: true, last_error: null }]);
  });

  // The purge is a background job, so it is called directly; the requests and the replay go through HTTP.
  it(`guest data of a request older than ${PUBLIC_REQUEST_DATA_DAYS} days is erased from request (hash too), mail and message; a younger one stays; its key is then 409`, async () => {
    await withSettings('hotel-a', 'pk_hotel_a_000001');
    const old = body({ guest: { firstName: 'Stara', lastName: 'Gošća', email: 'stara@example.com', phone: '+381601112233' }, note: 'Stara napomena' });
    const acked = body({ guest: { firstName: 'Potvrđena', lastName: 'Gošća', email: 'acked@example.com' } });
    const young = body({ guest: { firstName: 'Mlada', lastName: 'Gošća', email: 'mlada@example.com' } });
    const { body: oldMade } = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(old).expect(202);
    const { body: ackedMade } = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(acked).expect(202);
    const { body: youngMade } = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(young).expect(202);
    // Two requests arrived 31 days ago (all three rows): the first request.new never answered, the second acked.
    for (const requestId of [oldMade.requestId, ackedMade.requestId]) {
      for (const table of ['public_request', 'hub_mail', 'delivery']) {
        const where = table === 'public_request' ? 'id = $1' : table === 'hub_mail' ? 'public_request_id = $1' : "payload->'payload'->>'requestId' = $1";
        const moved = await db.pool.query(`UPDATE ${table} SET created_at = now() - interval '31 days' WHERE ${where}`, [requestId]);
        expect([table, moved.rowCount]).toEqual([table, 1]);
      }
    }
    await db.pool.query("UPDATE delivery SET acked_at = now() - interval '31 days' WHERE payload->'payload'->>'requestId' = $1", [ackedMade.requestId]);
    const hashOf = async (id: string) => (await db.pool.query('SELECT request_hash FROM public_request WHERE id = $1', [id])).rows[0].request_hash;
    expect(await hashOf(oldMade.requestId)).toMatch(/^[0-9a-f]{64}$/);
    const holding = async (text: string) => {
      const { rows } = await db.pool.query(
        `SELECT 'public_request' AS t FROM public_request WHERE payload::text LIKE $1
         UNION ALL SELECT 'hub_mail' FROM hub_mail WHERE to_address LIKE $1 OR body LIKE $1
         UNION ALL SELECT 'delivery' FROM delivery WHERE payload::text LIKE $1`,
        [`%${text}%`],
      );
      return rows.map((r) => r.t).sort();
    };
    // Positive control: before the purge both guests are in all three tables.
    for (const text of ['stara@example.com', 'acked@example.com', 'mlada@example.com']) {
      expect([text, await holding(text)]).toEqual([text, ['delivery', 'hub_mail', 'public_request']]);
    }

    expect(await app.get(PublicRequestPurge).run()).toEqual({ mails: 2, requests: 2, deliveries: 2 });
    for (const text of ['stara@example.com', 'Stara', '+381601112233', 'Stara napomena', 'acked@example.com', 'Potvrđena']) {
      expect([text, await holding(text)]).toEqual([text, []]);
    }
    expect(await holding('mlada@example.com')).toEqual(['delivery', 'hub_mail', 'public_request']);
    // The unsalted hash over the guest's data goes as well; the young request keeps its own.
    expect([await hashOf(oldMade.requestId), await hashOf(ackedMade.requestId)]).toEqual(['erased', 'erased']);
    expect(await hashOf(youngMade.requestId)).toMatch(/^[0-9a-f]{64}$/);
    // The unanswered message ends as failed (never sent again); the acked one is only emptied.
    const { rows } = await db.pool.query(
      "SELECT payload->'payload' IS NULL AS emptied, acked_at IS NOT NULL AS acked, failed_at IS NOT NULL AS failed, last_error FROM delivery WHERE created_at < now() - interval '30 days' ORDER BY acked_at NULLS FIRST",
    );
    expect(rows).toEqual([
      { emptied: true, acked: false, failed: true, last_error: 'request_data_expired' },
      { emptied: true, acked: true, failed: false, last_error: null },
    ]);
    // The key of an erased request answers 409: a retry after 30 days is a new request with a new key.
    const replay = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(old).expect(409);
    expect(replay.body.code).toBe('idempotency_key_reused');
    expect(await app.get(PublicRequestPurge).run()).toEqual({ mails: 0, requests: 0, deliveries: 0 });
  });

  it("request.outcome changes the status of the tenant's own request only", async () => {
    const a = await withSettings('hotel-a', 'pk_hotel_a_000001');
    const b = await withSettings('hotel-b', 'pk_hotel_b_000001');
    const { body: made } = await request(server()).post('/v1/public/pk_hotel_a_000001/requests').send(body()).expect(202);
    expect(await send(b, 'request.outcome', { requestId: made.requestId, status: 'declined' })).toMatchObject({ type: 'ack' });
    const status = async () => (await db.pool.query('SELECT status FROM public_request WHERE id = $1', [made.requestId])).rows[0].status;
    expect(await status()).toBe('received');
    expect(await send(a, 'request.outcome', { requestId: made.requestId, status: 'confirmed', reservationNumber: 'R-2027-000001' })).toMatchObject({ type: 'ack' });
    expect(await status()).toBe('confirmed');
  });
});
