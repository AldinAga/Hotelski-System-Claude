import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PortalRateLimit } from '../src/portal/portal.controller';
import { belgradeDay } from '../src/public-api/public-requests.service';
import { RateLimiter } from '../src/public-api/rate-limit';
import { LICENCE_CACHE_MS, TenantLicenceService } from '../src/licensing/tenant-licence.service';
import { SyncService } from '../src/sync/sync.service';
import { TenantsService } from '../src/tenants/tenants.service';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// What a GUEST can do after a real expiry of the hotel's licence (a signed `expired` answer), and after a suspended or
// `none` answer (the second test), with the guest's own requests: read what exists after an expiry, and nothing else, and
// nothing is written. licensed-routes.e2e-spec.ts and
// licence-lifecycle.e2e-spec.ts already pin the status of every guest route in every state, but they send `{}` to
// the writes (a 403 before the body is read) and never look at the database. Here the writes carry bodies that
// WOULD succeed (they do, after the renewal at the end), and every table is compared before and after.
//
// What the code does, found while writing this: the refusal is 403 module_not_licensed (the hub has no safe_mode or
// hard_lock of its own: it knows active, expired, suspended and none). The booking engine's config and availability
// GETs are gated as writes, so an expired hotel's booking widget gets 403 on them too; the guest's portal guide, the
// payment page and the published site stay readable and say `licence: 'expired'` (portal, payment page).

jest.setTimeout(120_000);

const MODULES = ['hotel.core', 'hotel.booking_engine', 'hotel.website', 'hotel.guest_portal', 'hotel.card_payments'];
const INTERNAL = 'internal-token-for-the-guest-expiry-spec-0123456789';
const ENV = ['HUB_ROOT_KEYSET', 'HUB_CENTRAL_ADMIN_URL', 'HUB_CENTRAL_ADMIN_TOKEN', 'HUB_MEDIA_DIR', 'HUB_INTERNAL_TOKEN'];
const SLUG = 'guest-expiry-hotel';
const PUBLIC_KEY = 'pk_guest_expiry_000001';
const UNIT_TYPE = '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02';
const DAY_MS = 86_400_000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const future = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();
const dayIn = (days: number) => {
  const d = new Date(`${belgradeDay(new Date())}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

describe('the guest side after the hotel licence expired, was suspended or ended (hub e2e)', () => {
  let app: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;
  let licence: TenantLicenceService;
  let mediaDir: string;
  let clock: number;
  let clientId: string;
  const portalToken = randomBytes(32).toString('base64url');
  const payToken = randomBytes(32).toString('base64url');

  const http = () => request(app.getHttpServer());
  const active = { status: 'active', subscriptionStatus: 'active', modules: MODULES, limits: {} };
  const expired = { status: 'expired', modules: [], limits: {}, currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' };

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    mediaDir = await mkdtemp(join(tmpdir(), 'hub-guest-expiry-'));
    Object.assign(process.env, {
      HUB_ROOT_KEYSET: JSON.stringify(fake.rootKeySet),
      HUB_CENTRAL_ADMIN_URL: fake.url,
      HUB_CENTRAL_ADMIN_TOKEN: HUB_TOKEN,
      HUB_MEDIA_DIR: mediaDir,
      HUB_INTERNAL_TOKEN: INTERNAL,
    });
    // The payment start probe expects no provider (503 payments_unavailable while active); another spec's setting must not leak in.
    delete process.env.HUB_PAYMENT_PROVIDER;
    const t = await createTestApp();
    app = t.app;
    db = t.testDb!;
    await db.truncate();

    clientId = randomUUID();
    const tenants = app.get(TenantsService);
    const created = await tenants.create(clientId, SLUG);
    await tenants.pair({ code: created.code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain });
    fake.setAnswer(clientId, active);
    const sync = app.get(SyncService);
    const send = async (type: string, payload: unknown) => {
      const id = randomUUID();
      expect(await sync.receive(created.tenantId, JSON.stringify({ id, type, at: new Date().toISOString(), payload }))).toEqual({ type: 'ack', id });
    };
    await send('settings.public', {
      publicKey: PUBLIC_KEY,
      allowedOrigins: [],
      languages: ['sr', 'en'],
      requestReplyHours: 2,
      maxGuests: 4,
      domain: null,
      unitTypes: [{ id: UNIT_TYPE, name: { sr: 'Dvokrevetna soba', en: 'Double room' }, capacity: 3 }],
    });
    await send('portal.invite', {
      portalId: randomUUID(),
      tokenHash: sha(portalToken),
      reservationNumber: 'R-2026-000001',
      arrival: dayIn(3),
      departure: dayIn(5),
      guestCount: 2,
      guide: { sr: 'Vodič.', en: 'Guide.' },
      houseRules: { sr: 'Red.', en: 'Rules.' },
      expiresAt: future(6),
    });
    await send('card_link.create', {
      linkId: randomUUID(),
      tokenHash: sha(payToken),
      reservationNumber: 'R-2026-000001',
      amountMinor: 1_000_000,
      currency: 'RSD',
      expiresAt: future(2),
      language: 'sr',
    });

    licence = app.get(TenantLicenceService);
    clock = Date.now();
    licence.now = () => clock;
  });

  afterAll(async () => {
    licence.now = Date.now;
    await app.close();
    await fake.close();
    await rm(mediaDir, { recursive: true, force: true });
    for (const k of ENV) delete process.env[k];
  });

  /** The Admin Panel changes its answer; the hub asks again once its cache window is over (signed later than the last). */
  async function answer(a: Record<string, unknown>): Promise<void> {
    fake.setAnswer(clientId, a);
    await sleep(5);
    clock += LICENCE_CACHE_MS + 1_000;
    app.get(RateLimiter).clear();
    app.get(PortalRateLimit).clear();
  }

  /** Every table but the licence cache (rewritten whenever the hub asks again) and the migrations: row count and a hash of the rows. */
  async function fingerprint(): Promise<Record<string, string>> {
    const { rows: tables } = await db.pool.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('schema_migrations', 'tenant_licence') ORDER BY tablename`,
    );
    const out: Record<string, string> = {};
    for (const { tablename } of tables) {
      const { rows } = await db.pool.query<{ n: number; h: string }>(
        `SELECT count(*)::int AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM "public"."${tablename}" t`,
      );
      out[tablename] = `${rows[0].n} rows, ${rows[0].h}`;
    }
    return out;
  }
  const changed = (a: Record<string, string>, b: Record<string, string>) => Object.keys({ ...a, ...b }).filter((t) => a[t] !== b[t]).sort();

  const reads = () => [
    ['GET /v1/portal/:token', () => http().get(`/v1/portal/${portalToken}`)],
    ['GET /v1/payments/links/:token', () => http().get(`/v1/payments/links/${payToken}`)],
    ['GET /v1/sites/resolve', () => http().get(`/v1/sites/resolve?slug=${SLUG}`).set('authorization', `Bearer ${INTERNAL}`)],
  ] as const;

  const bookingBody = { key: `req-${randomUUID()}`, source: 'widget', guest: { firstName: 'Ana', lastName: 'Jovanović', email: 'ana@example.com' }, unitTypeId: UNIT_TYPE, arrival: dayIn(10), departure: dayIn(12), adults: 2, children: 0, language: 'sr' };
  const checkinBody = { key: 'expiry-checkin-1', guests: [{ firstName: 'Zorana', lastName: 'Anić', birthDate: '1990-05-17', citizenship: 'RS' }], arrivalTime: '21:30', rulesAccepted: true };
  /** The guest's actions, with bodies that succeed while the licence is active. `writes`: the success leaves a trace in the database. */
  const actions = () =>
    [
      { label: 'GET /v1/public/:publicKey/config', send: () => http().get(`/v1/public/${PUBLIC_KEY}/config`), ok: 200, writes: false },
      { label: 'GET /v1/public/:publicKey/availability', send: () => http().get(`/v1/public/${PUBLIC_KEY}/availability?arrival=${dayIn(10)}&departure=${dayIn(12)}&adults=2&children=0`), ok: 200, writes: false },
      { label: 'POST /v1/public/:publicKey/requests', send: () => http().post(`/v1/public/${PUBLIC_KEY}/requests`).send(bookingBody), ok: 202, writes: true },
      { label: 'POST /v1/portal/:token/checkin', send: () => http().post(`/v1/portal/${portalToken}/checkin`).send(checkinBody), ok: 200, writes: true },
      // No payment provider is configured in this spec, so while active this answers 503 payments_unavailable (not an
      // error of the licence, and it writes nothing): what matters is that expired it is 403 before the provider is asked.
      { label: 'POST /v1/payments/links/:token/start', send: () => http().post(`/v1/payments/links/${payToken}/start`).send({}), ok: 503, writes: false },
    ] as const;

  // Mutations: a guest read that stores a "viewed" stamp; the booking request, the portal check-in or the payment start
  // written before the licence is looked at (the 403 would still come, the row would stay); the portal guide losing
  // `licence: 'expired'` (the page cannot tell the guest why check-in is closed).
  it('after a real expiry: the guest still reads, says expired, and every action is 403 module_not_licensed with no table changed', async () => {
    // Active first, so the first check is a real one and the control below has a state to compare with.
    await answer(active);
    for (const [label, send] of reads()) expect([label, (await send()).status]).toEqual([label, 200]);

    await answer(expired);
    const before = await fingerprint();
    expect(Object.keys(before).length).toBeGreaterThan(5); // not vacuous: the schema was read
    expect(before.payment_link).toMatch(/^1 rows/); // the link the guest reads is there
    expect(before.public_request).toMatch(/^0 rows/); // and no request exists yet, so a stored one would show

    const wrong: string[] = [];
    for (const [label, send] of reads()) {
      const res = await send();
      if (res.status !== 200) wrong.push(`${label}: ${res.status} ${res.body?.code ?? ''}`);
    }
    const portal = await http().get(`/v1/portal/${portalToken}`);
    const pay = await http().get(`/v1/payments/links/${payToken}`);
    expect([portal.body.licence, pay.body.licence]).toEqual(['expired', 'expired']);

    for (const a of actions()) {
      const res = await a.send();
      if (!(res.status === 403 && res.body?.code === 'module_not_licensed')) wrong.push(`${a.label}: ${res.status} ${res.body?.code ?? ''}`);
    }
    expect(wrong).toEqual([]);
    expect(changed(before, await fingerprint())).toEqual([]);
  });

  // A suspended or `none` tenant is not an expiry: nothing is served, reads too (the portal and the payment page are
  // 404, the site is not available), and the actions are refused before anything is stored. licensed-routes.e2e-spec.ts
  // and licence-lifecycle.e2e-spec.ts show those answers with `{}` bodies; here the bodies are the ones that succeed
  // when the licence is active (and do, in the renewal test below), and every table is compared before and after.
  // Mutations: grants() in PortalService.find, PaymentsService.byToken or SitesService.resolve accepting a suspended or
  // none answer for a 'read' (the portal, the payment page or the site answer 200 / available true, and the check-in or
  // payment start answer 403 instead of 404); TenantModuleGuard letting the booking routes through; the booking
  // request, the check-in or the payment start written before the licence is looked at (a table in the fingerprint changes).
  it.each([
    ['suspended', { status: 'suspended', modules: [], limits: {} }],
    ['none', { status: 'none', modules: [], limits: {} }],
  ])('after a %s answer: nothing is read, every action is refused with a body that succeeds when active, and no table changes', async (_name, closed) => {
    // Active first: the control that the reads and the routes below exist and are served.
    await answer(active);
    for (const [label, send] of reads()) expect([label, (await send()).status]).toEqual([label, 200]);

    await answer(closed);
    const before = await fingerprint();
    expect(before.payment_link).toMatch(/^1 rows/); // the link the guest asks for exists, so a 404 is the licence
    expect(before.public_request).toMatch(/^0 rows/); // no request yet, so a stored one would show

    const wrong: string[] = [];
    const refused: Record<string, [number, string]> = {
      'GET /v1/public/:publicKey/config': [403, 'module_not_licensed'],
      'GET /v1/public/:publicKey/availability': [403, 'module_not_licensed'],
      'POST /v1/public/:publicKey/requests': [403, 'module_not_licensed'],
      'POST /v1/portal/:token/checkin': [404, 'not_found'],
      'POST /v1/payments/links/:token/start': [404, 'not_found'],
    };
    expect(actions().map((a) => a.label).sort()).toEqual(Object.keys(refused).sort()); // every action of the guest is asked
    for (const a of actions()) {
      const res = await a.send();
      const [status, code] = refused[a.label];
      if (!(res.status === status && res.body?.code === code)) wrong.push(`${a.label}: wanted ${status} ${code}, got ${res.status} ${res.body?.code ?? ''}`);
    }
    const portal = await http().get(`/v1/portal/${portalToken}`);
    const pay = await http().get(`/v1/payments/links/${payToken}`);
    for (const [label, res] of [['GET /v1/portal/:token', portal], ['GET /v1/payments/links/:token', pay]] as const) {
      if (!(res.status === 404 && res.body?.code === 'not_found')) wrong.push(`${label}: wanted 404 not_found, got ${res.status} ${res.body?.code ?? ''}`);
    }
    const site = await http().get(`/v1/sites/resolve?slug=${SLUG}`).set('authorization', `Bearer ${INTERNAL}`);
    if (!(site.status === 200 && site.body.available === false)) wrong.push(`GET /v1/sites/resolve: wanted 200 available=false, got ${site.status} ${site.body?.available}`);
    expect(wrong).toEqual([]);
    expect(changed(before, await fingerprint())).toEqual([]);
  });

  // Mutations: the renewed answer not taken over until a restart; the actions refused for another reason once the
  // licence lets them in (a body that is wrong would answer 422 here: the same bodies were refused above).
  it('after a renewal (a later signed active answer) the same requests work, with no restart, and the booking request and the check-in are stored', async () => {
    await answer(active);
    const wrong: string[] = [];
    for (const a of actions()) {
      const before = await fingerprint();
      const res = await a.send();
      if (res.status !== a.ok) wrong.push(`${a.label}: wanted ${a.ok}, got ${res.status} ${res.body?.code ?? ''}`);
      const tables = changed(before, await fingerprint());
      if (a.writes && tables.length === 0) wrong.push(`${a.label}: answered ${res.status} but wrote nothing`);
      if (!a.writes && tables.length > 0) wrong.push(`${a.label}: unexpected write to ${tables.join(', ')}`);
    }
    expect(wrong).toEqual([]);
    const portal = await http().get(`/v1/portal/${portalToken}`);
    expect(portal.body.licence).toBeUndefined();
  });
});
