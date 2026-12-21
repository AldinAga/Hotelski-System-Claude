import { randomUUID } from 'node:crypto';
import { Controller, Get, type INestApplication, Logger, Req } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { DB, PG_POOL } from '../src/db/tokens';
import { DomainErrorFilter } from '../src/domain-error';
import { configureHttp, HTTP_OPTIONS } from '../src/http';
import { CentralAdminClient, type CheckAnswer } from '../src/licensing/central-admin.client';
import { LICENCE_CACHE_MS, TenantLicenceService } from '../src/licensing/tenant-licence.service';
import { TenantModule, tenantOf } from '../src/licensing/tenant-module.guard';
import { TenantsModule } from '../src/tenants/tenants.module';
import { createTestDb, type TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// A public route as Tasks 5, 11, 14 and 15 will write it.
@Controller('v1/public/:publicKey')
class ProbeController {
  @Get('probe')
  @TenantModule('hotel.booking_engine')
  probe(@Req() req: Request) {
    return { tenantId: tenantOf(req) };
  }
}

describe('tenant licence (Admin Panel /v1/licenses/check) and @TenantModule', () => {
  let app: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;
  let licence: TenantLicenceService;
  let clock: number;

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    process.env.HUB_CENTRAL_ADMIN_URL = fake.url;
    process.env.HUB_CENTRAL_ADMIN_TOKEN = HUB_TOKEN;
    db = await createTestDb();
    // The probe controller sits in the root module, which imports TenantsModule as a feature module would.
    const moduleRef = await Test.createTestingModule({ imports: [AppModule, TenantsModule], controllers: [ProbeController] })
      .overrideProvider(PG_POOL)
      .useValue(db.pool)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>(HTTP_OPTIONS);
    configureHttp(app as NestExpressApplication, {});
    app.useGlobalFilters(new DomainErrorFilter());
    await app.init();
    licence = app.get(TenantLicenceService);
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    delete process.env.HUB_CENTRAL_ADMIN_URL;
    delete process.env.HUB_CENTRAL_ADMIN_TOKEN;
  });

  beforeEach(async () => {
    await db.truncate();
    fake.setDown(false);
    fake.setRefusal(null);
    jest.restoreAllMocks();
    clock = Date.parse('2026-12-09T10:00:00Z');
    licence.now = () => clock;
    licence.random = Math.random;
  });

  async function tenant(slug: string, publicKey: string | null = null): Promise<{ id: string; clientId: string }> {
    const clientId = randomUUID();
    const { rows } = await db.pool.query('INSERT INTO tenant (client_id, slug, public_key) VALUES ($1, $2, $3) RETURNING id', [clientId, slug, publicKey]);
    return { id: rows[0].id, clientId };
  }

  it("asks for the tenant's client and maps the statuses: expired and suspended are suspended, error is no answer", async () => {
    const t = [await tenant('a'), await tenant('b'), await tenant('c'), await tenant('d'), await tenant('e')];
    // Shapes as hosted-api.service.ts on Admin Panel master answers them.
    const period = { currentPeriodEnd: '2026-12-31T00:00:00.000Z', graceUntil: '2027-01-07T00:00:00.000Z' };
    fake.setAnswer(t[0].clientId, {
      status: 'active',
      subscriptionStatus: 'past_due',
      modules: ['hotel.core', 'hotel.website'],
      limits: { rooms: 20, users: null },
      ...period,
    });
    fake.setAnswer(t[1].clientId, { status: 'expired', modules: [], limits: {}, ...period });
    fake.setAnswer(t[2].clientId, { status: 'suspended', modules: [], limits: {} });
    fake.setAnswer(t[3].clientId, { status: 'error', code: 'catalogue_drift' });
    // t[4] has no subscription: none.
    const before = fake.checks.length;
    const answers = [];
    for (const x of t) answers.push(await licence.modules(x.id));
    expect(answers).toEqual([
      { status: 'active', modules: ['hotel.core', 'hotel.website'], limits: { rooms: 20, users: null } },
      { status: 'suspended', modules: [], limits: {} },
      { status: 'suspended', modules: [], limits: {} },
      { status: 'none', modules: [], limits: {} },
      { status: 'none', modules: [], limits: {} },
    ]);
    expect(fake.checks.slice(before)).toEqual(t.map((x) => ({ clientId: x.clientId })));
  });

  it('Admin Panel down 48 h: a licence that runs 10 more days keeps the tenant open; past its graceUntil it is none; one attempt per 5 minutes', async () => {
    const start = clock;
    const { id, clientId } = await tenant('a', 'pk_a');
    // currentPeriodEnd 3 days ahead, graceUntil 10 days ahead: the licence's own terms.
    const graceUntil = new Date(start + 10 * DAY_MS).toISOString();
    fake.setAnswer(clientId, {
      status: 'active',
      subscriptionStatus: 'active',
      modules: ['hotel.booking_engine'],
      limits: {},
      currentPeriodEnd: new Date(start + 3 * DAY_MS).toISOString(),
      graceUntil,
    });
    const active = { status: 'active', modules: ['hotel.booking_engine'], limits: {} };
    expect(await licence.modules(id)).toEqual(active);

    // Cached: no request inside 5 minutes.
    const hits = fake.hits();
    clock += LICENCE_CACHE_MS - 1;
    expect(await licence.modules(id)).toEqual(active);
    expect(fake.hits()).toBe(hits);

    fake.setDown(true);
    clock += 1;
    expect(await licence.modules(id)).toEqual(active);
    expect(fake.hits()).toBe(hits + 1);
    // The failed attempt is cached too.
    expect(await licence.modules(id)).toEqual(active);
    expect(fake.hits()).toBe(hits + 1);

    // 48 h without the Admin Panel: still open, /health warns and stays 200.
    clock = start + 48 * HOUR_MS;
    expect(await licence.modules(id)).toEqual(active);
    // The booking gate (@TenantModule) lets the guest through.
    await request(app.getHttpServer()).get('/v1/public/pk_a/probe').expect(200, { tenantId: id });
    const health = await request(app.getHttpServer()).get('/health').expect(200);
    expect(health.body).toEqual({
      status: 'ok',
      adminPanel: { reachable: false, since: new Date(start + LICENCE_CACHE_MS).toISOString(), hours: 47, message: 'Centralni admin nije dostupan 47 h.' },
    });

    // A hub restarted during the outage reads the last answer from tenant_licence.
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    expect(await restarted.modules(id)).toEqual(active);

    // Past graceUntil the licence itself has run out: none, also after a restart.
    clock = Date.parse(graceUntil);
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
    const closed = await request(app.getHttpServer()).get('/v1/public/pk_a/probe').expect(403);
    expect(closed.body.code).toBe('module_not_licensed');
    const later = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    later.now = () => clock;
    expect(await later.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });

    fake.setDown(false);
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(active);
    await request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' });
  });

  it('Admin Panel down: an active answer without currentPeriodEnd or graceUntil holds only for the 5 minute cache; a tenant never answered for is none', async () => {
    const a = await tenant('a');
    const b = await tenant('b');
    fake.setAnswer(a.clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} });
    expect(await licence.modules(a.id)).toEqual({ status: 'active', modules: ['hotel.core'], limits: {} });
    fake.setDown(true);
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(a.id)).toEqual({ status: 'none', modules: [], limits: {} });
    expect(await licence.modules(b.id)).toEqual({ status: 'none', modules: [], limits: {} });
    fake.setDown(false);
  });

  it('without graceUntil the answer holds to currentPeriodEnd; an unreadable date holds only for the cache', async () => {
    const start = clock;
    const a = await tenant('a');
    const b = await tenant('b');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    const none = { status: 'none', modules: [], limits: {} };
    fake.setAnswer(a.clientId, { ...active, subscriptionStatus: 'active', currentPeriodEnd: new Date(start + 5 * DAY_MS).toISOString() });
    fake.setAnswer(b.clientId, { ...active, subscriptionStatus: 'active', graceUntil: 'not-a-date', currentPeriodEnd: 'soon' });
    expect([await licence.modules(a.id), await licence.modules(b.id)]).toEqual([active, active]);

    fake.setDown(true);
    clock = start + 2 * DAY_MS;
    expect([await licence.modules(a.id), await licence.modules(b.id)]).toEqual([active, none]);
    clock = start + 5 * DAY_MS;
    expect(await licence.modules(a.id)).toEqual(none);
    fake.setDown(false);
  });

  it('an expired answer closes the tenant, and stays closed while the Admin Panel is down', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, { status: 'expired', modules: [], limits: {}, currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' });
    expect(await licence.modules(id)).toEqual({ status: 'suspended', modules: [], limits: {} });
    fake.setDown(true);
    clock += 2 * DAY_MS;
    expect(await licence.modules(id)).toEqual({ status: 'suspended', modules: [], limits: {} });
    fake.setDown(false);
  });

  it('@TenantModule: the tenant of the public key with the module passes; without it 403; suspended 403; unknown key 404', async () => {
    const a = await tenant('a', 'pk_a');
    const b = await tenant('b', 'pk_b');
    const c = await tenant('c', 'pk_c');
    fake.setAnswer(a.clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core', 'hotel.booking_engine'], limits: {} });
    fake.setAnswer(b.clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core', 'hotel.website'], limits: {} });
    fake.setAnswer(c.clientId, { status: 'suspended', modules: [], limits: {} });
    const server = app.getHttpServer();

    await request(server).get('/v1/public/pk_a/probe').expect(200, { tenantId: a.id });
    for (const key of ['pk_b', 'pk_c']) {
      const res = await request(server).get(`/v1/public/${key}/probe`).expect(403);
      expect(res.body.code).toBe('module_not_licensed');
    }
    const unknown = await request(server).get('/v1/public/pk_nobody/probe').expect(404);
    expect(unknown.body.code).toBe('not_found');
  });

  it('an active answer with limits that are not number-or-null is no answer (absent is forbidden, never unlimited)', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: { rooms: 'unlimited' } });
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
  });

  it('a token of another product answers 200 for that product: modules outside hotel.* log one error per change and grant nothing', async () => {
    const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const a = await tenant('a', 'pk_a');
    const b = await tenant('b');
    const c = await tenant('c');
    const d = await tenant('d');
    fake.setAnswer(a.clientId, { status: 'active', subscriptionStatus: 'active', modules: ['pos.core', 'pos.kds'], limits: {} });
    fake.setAnswer(b.clientId, { status: 'active', subscriptionStatus: 'active', modules: ['pos.kds', 'pos.core'], limits: {} });
    fake.setAnswer(c.clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} });
    fake.setAnswer(d.clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core', 'pos.fiscal'], limits: {} });

    await licence.modules(a.id);
    await licence.modules(b.id);
    await licence.modules(c.id);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0][0])).toMatch(/outside hotel\.\* \(pos\.core,pos\.kds\).*another product/);
    expect(String(errors.mock.calls[0][0])).not.toContain(a.clientId);
    await licence.modules(d.id);
    expect(errors).toHaveBeenCalledTimes(2);
    expect(String(errors.mock.calls[1][0])).toMatch(/\(pos\.fiscal\)/);
    await request(app.getHttpServer()).get('/v1/public/pk_a/probe').expect(403);
  });

  // Review finding 2: only a network failure, a timeout and a 5xx are an outage. Before, every non-200 held the
  // last active answer until graceUntil, so a deleted client (404) stayed open for days.
  it.each([
    ['404 (deleted client)', (_c: string) => fake.setRefusal({ status: 404, code: 'not_found' })],
    ['422', (_c: string) => fake.setRefusal({ status: 422, code: 'validation_failed' })],
    ['an unreadable 200', (c: string) => fake.setAnswer(c, { status: 'active', modules: 'hotel.booking_engine', limits: {} })],
  ])('%s closes a tenant whose licence runs 30 more days: none, kept so, also after a restart, and no outage', async (_name, fail) => {
    const { id, clientId } = await tenant('a', 'pk_a');
    const active = { status: 'active', modules: ['hotel.booking_engine'], limits: {} };
    const none = { status: 'none', modules: [], limits: {} };
    fake.setAnswer(clientId, { ...active, subscriptionStatus: 'active', graceUntil: new Date(clock + 30 * DAY_MS).toISOString() });
    expect(await licence.modules(id)).toEqual(active);

    fail(clientId);
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(none);
    // Cached as closed: the next call inside 5 minutes does not reopen it.
    clock += 1;
    expect(await licence.modules(id)).toEqual(none);
    expect((await request(app.getHttpServer()).get('/v1/public/pk_a/probe').expect(403)).body.code).toBe('module_not_licensed');
    await request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' });

    // A later outage and a restart read the closed answer from tenant_licence, not the older active one.
    fake.setRefusal(null);
    fake.setDown(true);
    clock += LICENCE_CACHE_MS;
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    expect(await restarted.modules(id)).toEqual(none);
    expect(await licence.modules(id)).toEqual(none);
    fake.setDown(false);
  });

  it.each([
    ['502', () => fake.setRefusal({ status: 502, code: 'bad_gateway' })],
    ['503', () => fake.setDown(true)],
    // Orchestrator ruling 2026-12-21: 429 is an interruption, not a licence refusal.
    ['429', () => fake.setRefusal({ status: 429, code: 'rate_limited' })],
    ['a timeout', () => jest.spyOn(globalThis, 'fetch').mockRejectedValue(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))],
  ])('%s is an outage: the active answer holds until graceUntil, then none', async (_name, fail) => {
    const start = clock;
    const { id, clientId } = await tenant('a');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    const graceUntil = start + 2 * DAY_MS;
    fake.setAnswer(clientId, { ...active, subscriptionStatus: 'active', graceUntil: new Date(graceUntil).toISOString() });
    expect(await licence.modules(id)).toEqual(active);

    fail();
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(active);
    clock = graceUntil - 1;
    expect(await licence.modules(id)).toEqual(active);
    clock = graceUntil;
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
    fake.setDown(false);
  });

  it('429 backs off only that tenant, 5 minutes plus its own jitter: no request before, then one; other tenants are asked', async () => {
    const start = clock;
    const a = await tenant('a');
    const b = await tenant('b');
    const c = await tenant('c');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    const answer = { ...active, subscriptionStatus: 'active', graceUntil: new Date(start + 30 * DAY_MS).toISOString() };
    for (const t of [a, b, c]) fake.setAnswer(t.clientId, answer);
    expect([await licence.modules(a.id), await licence.modules(b.id)]).toEqual([active, active]);

    // a draws 0 (no jitter), b draws 0.5 (30 s).
    licence.random = jest.fn().mockReturnValueOnce(0).mockReturnValueOnce(0.5);
    fake.setRefusal({ status: 429, code: 'rate_limited' });
    clock = start + LICENCE_CACHE_MS;
    expect([await licence.modules(a.id), await licence.modules(b.id)]).toEqual([active, active]);
    const throttled = start + LICENCE_CACHE_MS;
    fake.setRefusal(null);

    // Inside the backoff: the held answer, no request for a or b.
    const hits = fake.hits();
    clock = throttled + LICENCE_CACHE_MS - 1;
    expect([await licence.modules(a.id), await licence.modules(b.id)]).toEqual([active, active]);
    expect(fake.hits()).toBe(hits);
    // The backoff is per tenant, not per token: c, never throttled, is asked at once.
    expect(await licence.modules(c.id)).toEqual(active);
    expect(fake.hits()).toBe(hits + 1);

    // a after 5 minutes; b only 30 s later, by its own jitter.
    clock = throttled + LICENCE_CACHE_MS;
    await licence.modules(a.id);
    await licence.modules(b.id);
    expect(fake.hits()).toBe(hits + 2);
    clock = throttled + LICENCE_CACHE_MS + 30_000;
    expect(await licence.modules(b.id)).toEqual(active);
    expect(fake.hits()).toBe(hits + 3);
  });

  // Review finding 1: a check that started earlier and finishes later must not overwrite the newer answer, neither
  // in tenant_licence (another hub process, a restart) nor in this process's cache.
  it('an older answer that arrives after a newer one does not replace it, in tenant_licence and in memory', async () => {
    const t1 = clock;
    const t2 = t1 + 1_000;
    const { id, clientId } = await tenant('a');
    const graceUntil = new Date(t1 + 30 * DAY_MS).toISOString();
    const newer = { status: 'active', modules: ['hotel.booking_engine'], limits: {} };
    const older = { status: 'active', modules: ['hotel.website'], limits: {} };
    fake.setAnswer(clientId, { ...newer, subscriptionStatus: 'active', graceUntil });

    // The first check (started at t1) hangs until released; the second (t2) goes to the fake Admin Panel.
    let release: (a: CheckAnswer) => void = () => undefined;
    const check = jest.spyOn(app.get(CentralAdminClient), 'check');
    check.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const slow = licence.modules(id);
    while (check.mock.calls.length === 0) await new Promise((r) => setImmediate(r));
    clock = t2;
    expect(await licence.modules(id)).toEqual(newer);
    release({ status: 'active', modules: ['hotel.website'], limits: {}, holdsUntil: graceUntil });
    expect(await slow).toEqual(older);

    // In memory: inside the cache window the newer answer still counts.
    clock = t2 + 1;
    expect(await licence.modules(id)).toEqual(newer);
    // In tenant_licence: a hub restarted during an outage reads the newer answer.
    fake.setDown(true);
    clock = t2 + LICENCE_CACHE_MS;
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    expect(await restarted.modules(id)).toEqual(newer);
    const { rows } = await db.pool.query('SELECT modules FROM tenant_licence WHERE tenant_id = $1', [id]);
    expect(rows).toEqual([{ modules: ['hotel.booking_engine'] }]);
    fake.setDown(false);
  });

  it('401/403 is a refused credential, not an outage: one error log with the code, shown on /health until an answer comes back', async () => {
    const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const warns = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const a = await tenant('a');
    const b = await tenant('b');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    // A licence that runs another 30 days, so it is held through the outage and the refusal below.
    fake.setAnswer(a.clientId, {
      status: 'active',
      subscriptionStatus: 'active',
      modules: ['hotel.core'],
      limits: {},
      graceUntil: new Date(clock + 30 * DAY_MS).toISOString(),
    });
    expect(await licence.modules(a.id)).toEqual(active);
    const server = app.getHttpServer();
    await request(server).get('/health').expect(200, { status: 'ok' });

    // An outage is not a refusal: /health names the outage, not a credential.
    fake.setDown(true);
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(a.id)).toEqual(active);
    await request(server)
      .get('/health')
      .expect(200, { status: 'ok', adminPanel: { reachable: false, since: new Date(clock).toISOString(), hours: 0, message: 'Centralni admin nije dostupan 0 h.' } });
    expect(errors).not.toHaveBeenCalled();
    expect(warns).toHaveBeenCalledTimes(1);
    fake.setDown(false);

    // Wrong role: two tenants and a cache expiry, one error log naming the code; the held answer still counts.
    fake.setRefusal({ status: 403, code: 'forbidden_role' });
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(a.id)).toEqual(active);
    expect(await licence.modules(b.id)).toEqual({ status: 'none', modules: [], limits: {} });
    clock += LICENCE_CACHE_MS;
    await licence.modules(a.id);
    await licence.modules(b.id);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0][0])).toMatch(/HTTP 403 code=forbidden_role/);
    expect(warns).toHaveBeenCalledTimes(1);
    await request(server)
      .get('/health')
      .expect(200, { status: 'ok', adminPanel: { credential: 'refused', httpStatus: 403, code: 'forbidden_role' } });

    // Another refusal (revoked token) logs again.
    fake.setRefusal(null);
    process.env.HUB_CENTRAL_ADMIN_TOKEN = `pk_${'x'.repeat(43)}`;
    clock += LICENCE_CACHE_MS;
    await licence.modules(a.id);
    expect(errors).toHaveBeenCalledTimes(2);
    expect(String(errors.mock.calls[1][0])).toMatch(/HTTP 401 code=token_invalid/);
    expect(String(errors.mock.calls[1][0])).not.toContain('x'.repeat(43));
    await request(server)
      .get('/health')
      .expect(200, { status: 'ok', adminPanel: { credential: 'refused', httpStatus: 401, code: 'token_invalid' } });

    // Fixed: the next answer clears it.
    process.env.HUB_CENTRAL_ADMIN_TOKEN = HUB_TOKEN;
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(a.id)).toEqual(active);
    await request(server).get('/health').expect(200, { status: 'ok' });
  });
});
