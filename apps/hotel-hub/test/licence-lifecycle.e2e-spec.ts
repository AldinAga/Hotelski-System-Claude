import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import WebSocket from 'ws';
import { DB } from '../src/db/tokens';
import { CentralAdminClient } from '../src/licensing/central-admin.client';
import { PortalRateLimit } from '../src/portal/portal.controller';
import { RateLimiter } from '../src/public-api/rate-limit';
import { LICENCE_CACHE_MS, TenantLicenceService } from '../src/licensing/tenant-licence.service';
import { SyncService } from '../src/sync/sync.service';
import { TenantsService } from '../src/tenants/tenants.service';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// The whole life of one tenant's licence on the hub, with REAL signed answers from the fake Admin Panel (the same
// fake and the same TenantLicenceService, CentralAdminClient and routes the other hub specs use), in the order the
// hotel-api lifecycle spec walks: first signed check, renewal, suspension, reactivation, revocation (the Admin Panel
// no longer has this installation active: a signed `none`), real expiry, renewal after expiry. The hub has no
// cancelled state of its own (a cancelled subscription is answered as one of the four below), so there is no step for it.
//
// tenant-licence.e2e-spec.ts and licensed-routes.e2e-spec.ts hold the rules one state at a time (and the outage
// table); this spec holds a few representative routes of each kind in every state IN SEQUENCE on one database, so it
// also pins what happens BETWEEN states: how long the Admin Panel's change takes to show (LICENCE_CACHE_MS), that no
// restart is needed to open or to close, that a restart (a second service on the same database) changes nothing,
// and that an outage never opens what a signed answer closed. The tests depend on each other; read the first failure.
//
// Representative routes (kinds as in licensed-routes.e2e-spec.ts): write = needs `active` (booking engine config and
// requests, portal check-in, payment start, blob upload, the WebSocket upgrade); read = still served after a real
// expiry (portal guide, payment page, site resolve); open = no licence gate (health).

jest.setTimeout(120_000);

const DAY_MS = 86_400_000;
const MODULES = ['hotel.core', 'hotel.booking_engine', 'hotel.website', 'hotel.guest_portal', 'hotel.card_payments'];
const LIMITS = { rooms: 20, users: null };
const INTERNAL = 'internal-token-for-the-lifecycle-spec-0123456789';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('lifecycle')]);
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** active: everything works; expired: reads only; closed: suspended or none, nothing. */
type Kind = 'active' | 'expired' | 'closed';

describe('the lifecycle of a tenant licence on the hub (e2e)', () => {
  let app: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;
  let licence: TenantLicenceService;
  let mediaDir: string;
  let wsUrl: string;
  let clock: number;
  let tenantId: string;
  let clientId: string;
  let installationId: string;
  let credential: string;
  let publicKey: string;
  let slug: string;
  let portalToken: string;
  let payToken: string;
  const ENV = ['HUB_ROOT_KEYSET', 'HUB_CENTRAL_ADMIN_URL', 'HUB_CENTRAL_ADMIN_TOKEN', 'HUB_MEDIA_DIR', 'HUB_INTERNAL_TOKEN'];

  /** The dates are the Admin Panel's terms, counted from the hub clock of the moment the answer is made. */
  const ends = (days: number) => new Date(clock + days * DAY_MS).toISOString();
  const active = (days: number, subscriptionStatus = 'active') => ({
    status: 'active',
    subscriptionStatus,
    modules: MODULES,
    limits: LIMITS,
    currentPeriodEnd: ends(days - 7),
    graceUntil: ends(days),
  });
  const closed = { status: 'suspended', modules: [], limits: {} };
  const row = async () =>
    (await db.pool.query('SELECT status, modules, holds_until, answered_at, judged_at, verified FROM tenant_licence WHERE tenant_id = $1', [tenantId])).rows[0];
  /** Another hub process, or this one after a restart: nothing in memory, the database and the Admin Panel only. */
  const twin = () => {
    const service = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    service.now = () => clock;
    return service;
  };

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    mediaDir = await mkdtemp(join(tmpdir(), 'hub-lifecycle-'));
    Object.assign(process.env, {
      HUB_ROOT_KEYSET: JSON.stringify(fake.rootKeySet),
      HUB_CENTRAL_ADMIN_URL: fake.url,
      HUB_CENTRAL_ADMIN_TOKEN: HUB_TOKEN,
      HUB_MEDIA_DIR: mediaDir,
      HUB_INTERNAL_TOKEN: INTERNAL,
    });
    // The payment start probe expects no provider (503 payments_unavailable); another spec's setting must not leak in.
    delete process.env.HUB_PAYMENT_PROVIDER;
    const t = await createTestApp();
    app = t.app;
    db = t.testDb!;
    await db.truncate();
    await app.listen(0, '127.0.0.1');
    wsUrl = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/sync`;
    licence = app.get(TenantLicenceService);
    clock = Date.now();
    licence.now = () => clock;

    // One tenant, paired for real, with the data every probe route needs (as licensed-routes.e2e-spec.ts builds it).
    clientId = randomUUID();
    slug = 'lifecycle-hotel';
    publicKey = 'pk_lifecycle_000001';
    portalToken = randomBytes(32).toString('base64url');
    payToken = randomBytes(32).toString('base64url');
    const tenants = app.get(TenantsService);
    const created = await tenants.create(clientId, slug);
    tenantId = created.tenantId;
    ({ credential } = await tenants.pair({ code: created.code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain }));
    installationId = (await db.pool.query('SELECT installation_id FROM installation WHERE tenant_id = $1 AND revoked_at IS NULL', [tenantId])).rows[0].installation_id;
    fake.setInstallation(clientId, installationId);
    fake.setAnswer(clientId, active(30));
    const sync = app.get(SyncService);
    const send = async (type: string, payload: unknown) => {
      const id = randomUUID();
      expect(await sync.receive(tenantId, JSON.stringify({ id, type, at: new Date().toISOString(), payload }))).toEqual({ type: 'ack', id });
    };
    const day = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
    await send('settings.public', {
      publicKey,
      allowedOrigins: [],
      languages: ['sr', 'en'],
      requestReplyHours: 2,
      maxGuests: 4,
      domain: null,
      unitTypes: [{ id: randomUUID(), name: { sr: 'Dvokrevetna soba', en: 'Double room' }, capacity: 2 }],
    });
    await send('portal.invite', {
      portalId: randomUUID(),
      tokenHash: sha(portalToken),
      reservationNumber: 'R-2026-000001',
      arrival: day(3),
      departure: day(5),
      guestCount: 2,
      guide: { sr: 'Vodič.', en: 'Guide.' },
      houseRules: { sr: 'Red.', en: 'Rules.' },
      expiresAt: new Date(Date.now() + 6 * DAY_MS).toISOString(),
    });
    await send('card_link.create', {
      linkId: randomUUID(),
      tokenHash: sha(payToken),
      reservationNumber: 'R-2026-000001',
      amountMinor: 1_000_000,
      currency: 'RSD',
      expiresAt: new Date(Date.now() + 2 * DAY_MS).toISOString(),
      language: 'sr',
    });
    const up = await request(app.getHttpServer()).put(`/v1/sync/blobs/${sha(PNG)}`).set('authorization', `Bearer ${credential}`).set('content-type', 'image/png').send(PNG);
    expect(up.status).toBe(204);
  });

  afterEach(() => {
    fake.setDown(false);
    fake.setRefusal(null);
  });

  afterAll(async () => {
    licence.now = Date.now;
    await app.close();
    await fake.close();
    await rm(mediaDir, { recursive: true, force: true });
    for (const k of ENV) delete process.env[k];
  });

  /** The HTTP status of a WebSocket upgrade with the installation's credential: 101 when accepted. */
  const upgradeStatus = () =>
    new Promise<number>((resolve) => {
      const ws = new WebSocket(wsUrl, { headers: { authorization: `Bearer ${credential}` } });
      ws.once('open', () => {
        ws.terminate();
        resolve(101);
      });
      ws.once('unexpected-response', (_req, res) => {
        ws.terminate();
        resolve(res.statusCode ?? 0);
      });
      ws.once('error', () => undefined);
    });

  /**
   * One representative of each kind of route against `kind`. A write route needs `active`; after a real expiry the
   * two guest routes that hold a link or token say why (403 module_not_licensed) instead of 404, and the pages of
   * the reads say `licence: 'expired'`. Everything else is as licensed-routes.e2e-spec.ts pins it.
   */
  async function routes(kind: Kind): Promise<void> {
    // The public routes allow 5 requests a minute per (ip, key) and the portal 10 check-ins per ip, in real time; this
    // spec calls those routes about ten times within one real minute (the hub clock moves, the limiters' do not), so
    // every round starts with fresh windows. These are the only two limiters in the hub (grep "clear(): void").
    app.get(RateLimiter).clear();
    app.get(PortalRateLimit).clear();
    const http = () => request(app.getHttpServer());
    const bearer = { authorization: `Bearer ${INTERNAL}` };
    const A = kind === 'active';
    const E = kind === 'expired';
    const refused = 'module_not_licensed';
    const rows: Array<[string, request.Response, number, string | undefined]> = [
      ['GET /health', await http().get('/health'), 200, undefined],
      ['GET /v1/public/:publicKey/config', await http().get(`/v1/public/${publicKey}/config`), A ? 200 : 403, A ? undefined : refused],
      ['POST /v1/public/:publicKey/requests', await http().post(`/v1/public/${publicKey}/requests`).send({}), A ? 422 : 403, A ? 'validation_failed' : refused],
      ['GET /v1/portal/:token', await http().get(`/v1/portal/${portalToken}`), A || E ? 200 : 404, A || E ? undefined : 'not_found'],
      ['POST /v1/portal/:token/checkin', await http().post(`/v1/portal/${portalToken}/checkin`).send({}), A ? 422 : E ? 403 : 404, A ? 'validation_failed' : E ? refused : 'not_found'],
      ['GET /v1/payments/links/:token', await http().get(`/v1/payments/links/${payToken}`), A || E ? 200 : 404, A || E ? undefined : 'not_found'],
      ['POST /v1/payments/links/:token/start', await http().post(`/v1/payments/links/${payToken}/start`).send({}), A ? 503 : E ? 403 : 404, A ? 'payments_unavailable' : E ? refused : 'not_found'],
      ['GET /v1/sites/resolve', await http().get(`/v1/sites/resolve?slug=${slug}`).set(bearer), 200, undefined],
      ['POST /v1/sync/blobs/missing', await http().post('/v1/sync/blobs/missing').set('authorization', `Bearer ${credential}`).send({ hashes: [sha(PNG)] }), A ? 200 : 403, A ? undefined : refused],
    ];
    for (const [label, res, status, code] of rows) {
      expect([kind, label, res.status, code === undefined ? undefined : res.body.code]).toEqual([kind, label, status, code]);
    }
    const body = (label: string) => rows.find(([l]) => l === label)![1].body;
    // The reads say so when the licence is expired, and are silent while it is active (control for the signal).
    expect(body('GET /v1/portal/:token').licence).toBe(E ? 'expired' : undefined);
    expect(body('GET /v1/payments/links/:token').licence).toBe(E ? 'expired' : undefined);
    expect(body('GET /v1/sites/resolve').available).toBe(A || E);
    expect([kind, 'WebSocket /v1/sync', await upgradeStatus()]).toEqual([kind, 'WebSocket /v1/sync', A ? 101 : 403]);
  }

  /**
   * The Admin Panel changes its answer. The hub keeps each answer LICENCE_CACHE_MS from its last check, so inside that
   * window it still behaves as `before` (up to 5 minutes of lag, by design); one millisecond later it asks and behaves
   * as `after`, with no restart. Every step ends with the hub having asked at the current clock, so the next one's
   * window is counted from it.
   */
  async function flip(answer: Record<string, unknown>, before: Kind, after: Kind): Promise<void> {
    fake.setAnswer(clientId, answer);
    await sleep(5); // the signed issued_at must be later than the previous answer's
    clock += LICENCE_CACHE_MS - 1;
    await routes(before);
    clock += 1;
    await routes(after);
  }

  // ---- 1. first signed check ---------------------------------------------------------------------------------------
  // Mutations: the answer not stored (a restart loses it and an outage closes the tenant); the check sent without the
  // live installation (the signed answer must name it); holdsUntil not taken from the signed grace_until.
  it('1 first signed check: the tenant is active with its modules, the answer is stored, a restart with the Admin Panel down agrees', async () => {
    expect(await licence.modules(tenantId)).toEqual({ status: 'active', modules: MODULES, limits: LIMITS });
    const stored = await row();
    expect(stored).toMatchObject({ status: 'active', modules: MODULES, verified: true });
    expect(stored.holds_until).not.toBeNull();
    expect(stored.judged_at.getTime()).toBe(clock); // what the hub judged the answer at is kept too (restart + clock set back)
    expect(fake.checks[fake.checks.length - 1]).toEqual({ clientId, installationId, nonce: expect.any(String) });
    await routes('active');

    fake.setDown(true);
    expect(await twin().modules(tenantId)).toEqual({ status: 'active', modules: MODULES, limits: LIMITS });
  });

  // ---- 2. renewal --------------------------------------------------------------------------------------------------
  // Mutations: a later signed answer not replacing the stored one (the old term ends the tenant); past_due treated as
  // not active; holds_until not renewed (the 40-day outage below closes the tenant at the old 30-day end).
  it('2 renewal: a later signed answer extends the term (past_due still active) and carries the tenant through an outage past the old end', async () => {
    const before = await row();
    fake.setAnswer(clientId, active(60, 'past_due'));
    await sleep(5);
    clock += LICENCE_CACHE_MS + 1_000;
    expect(await licence.modules(tenantId)).toEqual({ status: 'active', modules: MODULES, limits: LIMITS });
    const after = await row();
    expect(after.answered_at.getTime()).toBeGreaterThan(before.answered_at.getTime());
    expect(after.holds_until.getTime()).toBeGreaterThanOrEqual(before.holds_until.getTime() + 29 * DAY_MS);
    await routes('active');

    // 40 days on, the Admin Panel down: the first term (30 days) is over, the renewed one (60) is not.
    fake.setDown(true);
    clock += 40 * DAY_MS;
    expect(await licence.modules(tenantId)).toEqual({ status: 'active', modules: MODULES, limits: LIMITS });
    expect((await licence.adminPanelOutage())?.kind).toBe('unreachable');
    await routes('active');
    expect(await twin().modules(tenantId)).toEqual({ status: 'active', modules: MODULES, limits: LIMITS });
  });

  // ---- 3. suspension -----------------------------------------------------------------------------------------------
  // Mutations: the hub opening a suspended answer for reads (the pages stay served); a cached active answer not
  // dropped after LICENCE_CACHE_MS; an outage reopening a suspended tenant (held() or stored() treating it as an
  // active answer to hold); the suspended answer not stored (a restart during an outage reopens the tenant).
  it('3 suspension: after the cache window everything is closed, reads too (404 and refused); an outage and a restart keep it closed', async () => {
    await flip(closed, 'active', 'closed');
    expect(await licence.modules(tenantId)).toEqual({ status: 'suspended', modules: [], limits: {} });
    expect(await row()).toMatchObject({ status: 'suspended', verified: true });

    fake.setDown(true);
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(tenantId)).toEqual({ status: 'suspended', modules: [], limits: {} });
    await routes('closed');
    expect(await twin().modules(tenantId)).toEqual({ status: 'suspended', modules: [], limits: {} });
  });

  // ---- 4. reactivation ---------------------------------------------------------------------------------------------
  // Mutations: a closed answer cached for ever (reopens only after a restart); the new active answer losing to the
  // stored suspended one (newest() / the upsert's answered_at rule).
  it('4 reactivation: a later signed active answer opens everything after the cache window, without a restart', async () => {
    fake.setDown(false);
    await flip(active(30), 'closed', 'active');
    expect(await licence.modules(tenantId)).toEqual({ status: 'active', modules: MODULES, limits: LIMITS });
    expect(await row()).toMatchObject({ status: 'active', modules: MODULES, verified: true });
  });

  // ---- 5. revocation: the Admin Panel no longer has this installation active -----------------------------------------
  // Mutations: the installation not sent with the check (the Admin Panel could not tell, and answers for the
  // subscription: the tenant stays open); a signed none held like an outage (the tenant stays open until its grace_until);
  // none not stored (a restart during an outage reopens it).
  it('5 revocation: a signed none closes at once (no hold), also during an outage and after a restart; a new signed active for the live installation reopens', async () => {
    fake.setInstallation(clientId, randomUUID()); // re-activated elsewhere: ours is no longer the active installation
    await flip(active(30), 'active', 'closed');
    expect(await licence.modules(tenantId)).toEqual({ status: 'none', modules: [], limits: {} });
    expect(await row()).toMatchObject({ status: 'none', verified: true });
    expect(await licence.adminPanelOutage()).toBeNull(); // an answer, not an outage

    fake.setDown(true);
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(tenantId)).toEqual({ status: 'none', modules: [], limits: {} });
    await routes('closed');
    expect(await twin().modules(tenantId)).toEqual({ status: 'none', modules: [], limits: {} });

    fake.setDown(false);
    fake.setInstallation(clientId, installationId);
    await flip(active(30), 'closed', 'active');
    expect(await licence.modules(tenantId)).toEqual({ status: 'active', modules: MODULES, limits: LIMITS });
  });

  // ---- 6. real expiry ----------------------------------------------------------------------------------------------
  // Mutations: expired treated as suspended (the reads close: portal guide 404); expired treated as active (writes
  // open); the modules of the last active answer not kept (reads closed, "module_not_licensed" everywhere); an outage
  // or a restart changing an expired answer.
  it('6 real expiry: reads keep working and say expired, every write is refused; an outage and a restart change nothing', async () => {
    const ended = { currentPeriodEnd: ends(-10), graceUntil: ends(-3) };
    await flip({ status: 'expired', modules: [], limits: {}, ...ended }, 'active', 'expired');
    // The modules are those of the last active answer; limits are not kept.
    expect(await licence.modules(tenantId)).toEqual({ status: 'expired', modules: MODULES, limits: {} });
    expect(await row()).toMatchObject({ status: 'expired', modules: MODULES, verified: true });

    fake.setDown(true);
    clock += 3 * DAY_MS;
    expect(await licence.modules(tenantId)).toEqual({ status: 'expired', modules: MODULES, limits: {} });
    await routes('expired');
    expect(await twin().modules(tenantId)).toEqual({ status: 'expired', modules: MODULES, limits: {} });
  });

  // ---- 7. renewal after expiry -------------------------------------------------------------------------------------
  // Mutations: an expired answer that no later active answer can replace; the write routes staying closed until a restart.
  it('7 renewal after expiry: a later signed active answer reopens the writes without a restart', async () => {
    fake.setDown(false);
    await flip(active(30), 'expired', 'active');
    expect(await licence.modules(tenantId)).toEqual({ status: 'active', modules: MODULES, limits: LIMITS });
    expect(await row()).toMatchObject({ status: 'active', modules: MODULES, verified: true });
    fake.setDown(true);
    expect(await twin().modules(tenantId)).toEqual({ status: 'active', modules: MODULES, limits: LIMITS });
  });
});
