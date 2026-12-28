import { randomUUID } from 'node:crypto';
import { Controller, Get, type INestApplication, Logger, Req } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { DB, PG_POOL } from '../src/db/tokens';
import { DomainErrorFilter } from '../src/domain-error';
import { configureHttp, HTTP_OPTIONS } from '../src/http';
import { CentralAdminClient, type CheckAnswer, MAX_RETRY_AFTER_MS } from '../src/licensing/central-admin.client';
import { grants, LICENCE_CACHE_MS, MAX_THROTTLE_HOLD_MS, STARTUP_GRACE_MS, THROTTLE_JITTER_MS, TenantLicenceService } from '../src/licensing/tenant-licence.service';
import { HealthController } from '../src/health.controller';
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

  // The same gate marked as a read: the only kind a really expired tenant may still use.
  @Get('probe-read')
  @TenantModule('hotel.booking_engine', 'read')
  probeRead(@Req() req: Request) {
    return { tenantId: tenantOf(req) };
  }
}

// 'read' on the class only: a method that carries no mark of its own is still a write.
@Controller('v1/public/:publicKey')
@TenantModule('hotel.booking_engine', 'read')
class ClassReadProbeController {
  @Get('probe-class')
  probeClass(@Req() req: Request) {
    return { tenantId: tenantOf(req) };
  }

  @Get('probe-class-read')
  @TenantModule('hotel.booking_engine', 'read')
  probeClassRead(@Req() req: Request) {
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
    // The signed licence check verifies against this key set.
    process.env.HUB_ROOT_KEYSET = JSON.stringify(fake.rootKeySet);
    db = await createTestDb();
    // The probe controller sits in the root module, which imports TenantsModule as a feature module would.
    const moduleRef = await Test.createTestingModule({ imports: [AppModule, TenantsModule], controllers: [ProbeController, ClassReadProbeController] })
      .overrideProvider(PG_POOL)
      .useValue(db.pool)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>(HTTP_OPTIONS);
    configureHttp(app as NestExpressApplication, {});
    app.useGlobalFilters(new DomainErrorFilter());
    await app.init();
    licence = app.get(TenantLicenceService);
    // No interval probe of the app racing the checks a test counts (the probe tests drive their own service).
    licence.onModuleDestroy();
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    delete process.env.HUB_CENTRAL_ADMIN_URL;
    delete process.env.HUB_CENTRAL_ADMIN_TOKEN;
    delete process.env.HUB_ROOT_KEYSET;
  });

  beforeEach(async () => {
    await db.truncate();
    fake.setDown(false);
    fake.setRefusal(null);
    fake.setTamper(null);
    jest.restoreAllMocks();
    clock = Date.parse('2026-12-09T10:00:00Z');
    licence.now = () => clock;
    // Past the startup grace unless a test says otherwise; the grace's monotonic clock follows the spec's clock.
    licence.uptime = () => clock;
    licence.startedAt = clock - STARTUP_GRACE_MS;
    licence.random = Math.random;
  });

  async function tenant(slug: string, publicKey: string | null = null): Promise<{ id: string; clientId: string }> {
    const clientId = randomUUID();
    const { rows } = await db.pool.query('INSERT INTO tenant (client_id, slug, public_key) VALUES ($1, $2, $3) RETURNING id', [clientId, slug, publicKey]);
    return { id: rows[0].id, clientId };
  }

  it("asks for the tenant's client and maps the statuses: expired is its own status, error is no answer", async () => {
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
      { status: 'expired', modules: [], limits: {} },
      { status: 'suspended', modules: [], limits: {} },
      { status: 'none', modules: [], limits: {} },
      { status: 'none', modules: [], limits: {} },
    ]);
    // No installation is paired here, so the body is { clientId, nonce }, with a fresh nonce each time.
    const sent = fake.checks.slice(before);
    expect(sent.map((c) => [c.clientId, Object.keys(c).sort()])).toEqual(t.map((x) => [x.clientId, ['clientId', 'nonce']]));
    for (const c of sent) expect(c.nonce).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(new Set(sent.map((c) => c.nonce)).size).toBe(sent.length);
  });

  it("sends the tenant's live installation, and the signed answer must name it", async () => {
    const { id, clientId } = await tenant('a');
    const installationId = randomUUID();
    // A revoked earlier installation of the same tenant must not be the one sent.
    await db.pool.query("INSERT INTO installation (tenant_id, installation_id, credential_hash, revoked_at) VALUES ($1, $2, 'h0', now())", [id, randomUUID()]);
    await db.pool.query("INSERT INTO installation (tenant_id, installation_id, credential_hash) VALUES ($1, $2, 'h1')", [id, installationId]);
    // The fake answers `none` to any other installation id, so a wrong id fails here, not just in the body check.
    fake.setInstallation(clientId, installationId);
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} });
    const before = fake.checks.length;
    expect(await licence.modules(id)).toEqual({ status: 'active', modules: ['hotel.core'], limits: {} });
    expect(fake.checks.slice(before)).toEqual([{ clientId, installationId, nonce: expect.any(String) }]);

    // An answer about no installation (or another one) does not count.
    fake.setTamper({ payload: (p) => ({ ...p, installation_id: null }) });
    const other = await tenant('b');
    fake.setAnswer(other.clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} });
    await db.pool.query("INSERT INTO installation (tenant_id, installation_id, credential_hash) VALUES ($1, $2, 'h2')", [other.id, randomUUID()]);
    expect(await licence.modules(other.id)).toEqual({ status: 'none', modules: [], limits: {} });
  });

  it('a signed none because the Admin Panel no longer has this installation active is a real refusal: it closes the tenant and clears the held state', async () => {
    const { id, clientId } = await tenant('a');
    const installationId = randomUUID();
    await db.pool.query("INSERT INTO installation (tenant_id, installation_id, credential_hash) VALUES ($1, $2, 'h1')", [id, installationId]);
    fake.setInstallation(clientId, installationId);
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {}, graceUntil: new Date(clock + 30 * DAY_MS).toISOString() });
    expect(await licence.modules(id)).toEqual({ status: 'active', modules: ['hotel.core'], limits: {} });

    // Re-activated in the Admin Panel without pairing again: the hub's installation is not the active one there.
    fake.setInstallation(clientId, randomUUID());
    clock += LICENCE_CACHE_MS;
    const none = { status: 'none', modules: [], limits: {} };
    expect(await licence.modules(id)).toEqual(none);
    // Not an outage, and nothing held: an outage right after keeps the tenant closed, also after a restart.
    expect(await licence.adminPanelOutage()).toBeNull();
    fake.setDown(true);
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(none);
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    expect(await restarted.modules(id)).toEqual(none);
  });

  it('a row from before 0009 (unsigned, verified = false) is never held through an outage, even if it says active until 2099', async () => {
    const { id } = await tenant('a', 'pk_a');
    // What an unsigned (forgeable) answer left behind; verified takes its default, false, as for rows that existed at 0009.
    await db.pool.query(
      `INSERT INTO tenant_licence (tenant_id, status, modules, limits, holds_until, answered_at)
       VALUES ($1, 'active', '["hotel.booking_engine"]', '{}', '2099-01-01T00:00:00Z', $2)`,
      [id, new Date(clock - 60_000).toISOString()],
    );
    fake.setDown(true);
    const none = { status: 'none', modules: [], limits: {} };
    expect(await licence.modules(id)).toEqual(none);
    const res = await request(app.getHttpServer()).get('/v1/public/pk_a/probe').expect(403);
    expect(res.body.code).toBe('module_not_licensed');
  });

  it('a bad signed answer after a good one keeps the good one (memory and database), and /health names the signature', async () => {
    const { id, clientId } = await tenant('a');
    const graceUntil = new Date(clock + 3 * DAY_MS).toISOString();
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {}, graceUntil });
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    expect(await licence.modules(id)).toEqual(active);
    const row = async () =>
      (await db.pool.query('SELECT status, modules, holds_until, answered_at, verified FROM tenant_licence WHERE tenant_id = $1', [id])).rows[0];
    const good = await row();

    // The Admin Panel now says suspended, but under a key nobody vouched for: not believed.
    fake.setAnswer(clientId, { status: 'suspended' });
    fake.setTamper({ signer: 'foreign' });
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(active);
    expect(await row()).toEqual(good);
    expect((await licence.adminPanelOutage())?.kind).toBe('untrusted');
    const health = await request(app.getHttpServer()).get('/health').expect(200);
    expect(health.body.adminPanel.message).toMatch(/^Potpis odgovora Centralnog admina nije prihvaćen 0 h/);

    // Still never past the good answer's own graceUntil.
    clock = Date.parse(graceUntil);
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
  });

  it('422 to the check (Admin Panel without PR #45) is an outage with its own /health message, not a closed tenant', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {}, graceUntil: new Date(clock + 3 * DAY_MS).toISOString() });
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    expect(await licence.modules(id)).toEqual(active);
    fake.setRefusal({ status: 422, code: 'unknown_field' });
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(active);
    expect(licence.credentialRefusal()).toBeNull();
    const health = await request(app.getHttpServer()).get('/health').expect(200);
    expect(health.body.adminPanel).toEqual({
      reachable: false,
      since: new Date(clock).toISOString(),
      hours: 0,
      message: 'Centralni admin ne podržava potpisanu proveru 0 h; ažurirajte Admin Panel.',
    });
  });

  it('503 no_signing_key is an outage: the last verified answer holds until its graceUntil, never longer', async () => {
    const start = clock;
    const { id, clientId } = await tenant('a');
    const graceUntil = new Date(start + 3 * DAY_MS).toISOString();
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {}, graceUntil });
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    expect(await licence.modules(id)).toEqual(active);

    fake.setRefusal({ status: 503, code: 'no_signing_key' });
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(active);
    expect(licence.credentialRefusal()).toBeNull();
    expect(await licence.adminPanelOutage()).toEqual({ since: new Date(clock).toISOString(), hours: 0, kind: 'unreachable' });
    // Each new attempt during the 503 does not move the hold.
    clock = Date.parse(graceUntil) - 1;
    expect(await licence.modules(id)).toEqual(active);
    clock = Date.parse(graceUntil);
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });

    fake.setRefusal(null);
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(active);
    expect(await licence.adminPanelOutage()).toBeNull();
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

  // GRACE on the hub: the hub never judges dates itself while the Admin Panel answers. A subscription past its
  // current_period_end and before grace_until still comes as a signed `active` (docs/contracts/admin-panel.md, the
  // answer table), here for a trial. The hub's own part is the outage: the answer holds to grace_until (holdsUntil),
  // not to the period end that has already passed. After grace: a signed `expired` keeps reads; an outage past
  // grace_until is `none`, which closes reads too.
  it('trial in grace (period ended, grace_until ahead): reads and writes open, an outage holds to grace_until and not the period end, then none; a signed expired keeps reads only', async () => {
    const start = clock;
    const { id, clientId } = await tenant('t', 'pk_t');
    const periodEnd = new Date(start - 3 * DAY_MS).toISOString();
    const graceUntil = start + 4 * DAY_MS;
    // Both dates given: the fake copies one into the other when either is missing.
    fake.setAnswer(clientId, {
      status: 'active',
      subscriptionStatus: 'trial',
      modules: ['hotel.booking_engine'],
      limits: {},
      currentPeriodEnd: periodEnd,
      graceUntil: new Date(graceUntil).toISOString(),
    });
    const active = { status: 'active', modules: ['hotel.booking_engine'], limits: {} };
    const none = { status: 'none', modules: [], limits: {} };
    const server = app.getHttpServer();
    const readAndWrite = async () => [
      (await request(server).get('/v1/public/pk_t/probe-read')).status,
      (await request(server).get('/v1/public/pk_t/probe')).status,
    ];

    expect(await licence.modules(id)).toEqual(active);
    expect(await readAndWrite()).toEqual([200, 200]);

    // Mutation: holdsUntil from p.current_period_end first (central-admin.client.ts, check): the outage then holds only
    // the 5 minute cache, and the tenant is none here.
    fake.setDown(true);
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(active);
    expect(await readAndWrite()).toEqual([200, 200]);
    clock = graceUntil - 1;
    expect(await licence.modules(id)).toEqual(active);
    expect(await readAndWrite()).toEqual([200, 200]);

    // Mutation: `< entry.holdsUntil` -> `<=` in held(): still active at the instant of grace_until.
    clock = graceUntil;
    expect(await licence.modules(id)).toEqual(none);
    expect(await readAndWrite()).toEqual([403, 403]);

    // The Admin Panel answers again, past grace: a signed expired (signed later than the active one).
    fake.setDown(false);
    await new Promise((r) => setTimeout(r, 5));
    clock += LICENCE_CACHE_MS;
    fake.setAnswer(clientId, { status: 'expired', modules: [], limits: {}, currentPeriodEnd: periodEnd, graceUntil: new Date(graceUntil).toISOString() });
    // Mutation: modulesBeforeExpiry() returns [] (tenant-licence.service.ts): the read route is 403 too.
    expect(await licence.modules(id)).toEqual({ status: 'expired', modules: ['hotel.booking_engine'], limits: {} });
    expect(await readAndWrite()).toEqual([200, 403]);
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

  it('without graceUntil the answer holds to currentPeriodEnd; an unreadable date makes the signed answer no answer at all', async () => {
    const start = clock;
    const a = await tenant('a');
    const b = await tenant('b');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    const none = { status: 'none', modules: [], limits: {} };
    fake.setAnswer(a.clientId, { ...active, subscriptionStatus: 'active', currentPeriodEnd: new Date(start + 5 * DAY_MS).toISOString() });
    fake.setAnswer(b.clientId, { ...active, subscriptionStatus: 'active', graceUntil: 'not-a-date', currentPeriodEnd: 'soon' });
    expect([await licence.modules(a.id), await licence.modules(b.id)]).toEqual([active, none]);

    fake.setDown(true);
    clock = start + 2 * DAY_MS;
    expect([await licence.modules(a.id), await licence.modules(b.id)]).toEqual([active, none]);
    clock = start + 5 * DAY_MS;
    expect(await licence.modules(a.id)).toEqual(none);
    fake.setDown(false);
  });

  it('a signed expired keeps the modules of the last verified active answer (read only), also while the Admin Panel is down and after a restart', async () => {
    const { id, clientId } = await tenant('a');
    const ended = { currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' };
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core', 'hotel.website'], limits: { rooms: 5 } });
    expect((await licence.modules(id)).status).toBe('active');
    clock += LICENCE_CACHE_MS;
    // The Admin Panel itself says expired with no modules: what the hub keeps is what the licence had, and no limits.
    fake.setAnswer(clientId, { status: 'expired', modules: [], limits: {}, ...ended });
    const expired = { status: 'expired', modules: ['hotel.core', 'hotel.website'], limits: {} };
    expect(await licence.modules(id)).toEqual(expired);
    // Real expiry is permanent until the next verified answer: a long outage does not reopen it, nor close it.
    fake.setDown(true);
    clock += 3 * DAY_MS;
    expect(await licence.modules(id)).toEqual(expired);
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    expect(await restarted.modules(id)).toEqual(expired);
    fake.setDown(false);
    // Renewed: active again with the new modules.
    clock += LICENCE_CACHE_MS;
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} });
    expect(await licence.modules(id)).toEqual({ status: 'active', modules: ['hotel.core'], limits: {} });
  });

  it('active, then expired, then expired again after a new check: the second expired keeps the modules too (reads stay open)', async () => {
    const { id, clientId } = await tenant('a');
    const ended = { currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' };
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core', 'hotel.website'], limits: {} });
    await licence.modules(id);
    clock += LICENCE_CACHE_MS;
    fake.setAnswer(clientId, { status: 'expired', modules: [], limits: {}, ...ended });
    const expired = { status: 'expired', modules: ['hotel.core', 'hotel.website'], limits: {} };
    expect(await licence.modules(id)).toEqual(expired);

    // Five minutes on the check is asked again and the Admin Panel says expired again (signed later, so it replaces the first).
    await new Promise((r) => setTimeout(r, 5));
    clock += LICENCE_CACHE_MS;
    const hits = fake.hits();
    expect(await licence.modules(id)).toEqual(expired);
    expect(fake.hits()).toBeGreaterThan(hits);
    expect((await db.pool.query('SELECT modules FROM tenant_licence WHERE tenant_id = $1', [id])).rows).toEqual([
      { modules: ['hotel.core', 'hotel.website'] },
    ]);
  });

  it('an expired answer keeps no modules when no active answer came before it, or when the last one was suspended or none', async () => {
    const never = await tenant('a');
    const suspended = await tenant('b');
    const ended = { currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' };
    fake.setAnswer(never.clientId, { status: 'expired', modules: ['hotel.website'], limits: {}, ...ended });
    expect(await licence.modules(never.id)).toEqual({ status: 'expired', modules: [], limits: {} });

    fake.setAnswer(suspended.clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core', 'hotel.website'], limits: {} });
    await licence.modules(suspended.id);
    clock += LICENCE_CACHE_MS;
    fake.setAnswer(suspended.clientId, { status: 'suspended', modules: [], limits: {} });
    expect((await licence.modules(suspended.id)).status).toBe('suspended');
    clock += LICENCE_CACHE_MS;
    // A later signed time than the suspended answer (the same millisecond would not replace it).
    await new Promise((r) => setTimeout(r, 5));
    fake.setAnswer(suspended.clientId, { status: 'expired', modules: [], limits: {}, ...ended });
    expect(await licence.modules(suspended.id)).toEqual({ status: 'expired', modules: [], limits: {} });
  });

  it('an unsigned or unverified answer is never an expiry: it holds the active answer by its own terms, it does not make it expired', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, {
      status: 'active',
      subscriptionStatus: 'active',
      modules: ['hotel.core', 'hotel.website'],
      limits: {},
      graceUntil: new Date(clock + 10 * DAY_MS).toISOString(),
    });
    const active = { status: 'active', modules: ['hotel.core', 'hotel.website'], limits: {} };
    expect(await licence.modules(id)).toEqual(active);
    clock += LICENCE_CACHE_MS;
    fake.setAnswer(clientId, { status: 'expired', modules: [], limits: {}, currentPeriodEnd: '2026-12-01T00:00:00.000Z' });
    // Signed by a key nobody vouched for: refused, so an outage, so the active answer holds.
    fake.setTamper({ signer: 'foreign' });
    expect(await licence.modules(id)).toEqual(active);
    fake.setTamper(null);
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

  it('@TenantModule after a real expiry: a route marked read passes, an unmarked one (a write) is 403; suspended and none refuse both; the module is still required', async () => {
    const server = app.getHttpServer();
    const modules = ['hotel.core', 'hotel.booking_engine'];
    const expiredNow = await tenant('e', 'pk_e');
    const noModule = await tenant('n', 'pk_n');
    const suspended = await tenant('s', 'pk_s');
    const active = await tenant('a', 'pk_a');
    await tenant('z', 'pk_z');
    const ended = { currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' };
    for (const t of [expiredNow, noModule, suspended, active]) {
      fake.setAnswer(t.clientId, { status: 'active', subscriptionStatus: 'active', modules: t === noModule ? ['hotel.core'] : modules, limits: {} });
      await licence.modules(t.id);
    }
    clock += LICENCE_CACHE_MS;
    fake.setAnswer(expiredNow.clientId, { status: 'expired', modules: [], limits: {}, ...ended });
    fake.setAnswer(noModule.clientId, { status: 'expired', modules: [], limits: {}, ...ended });
    fake.setAnswer(suspended.clientId, { status: 'suspended', modules: [], limits: {} });

    const code = async (key: string, path: string) => (await request(server).get(`/v1/public/${key}/${path}`)).body.code;
    const status = async (key: string, path: string) => (await request(server).get(`/v1/public/${key}/${path}`)).status;
    expect([await status('pk_e', 'probe-read'), await status('pk_e', 'probe')]).toEqual([200, 403]);
    expect(await code('pk_e', 'probe')).toBe('module_not_licensed');
    // Expired without the module before it: nothing to read.
    expect([await status('pk_n', 'probe-read'), await status('pk_n', 'probe')]).toEqual([403, 403]);
    expect([await status('pk_s', 'probe-read'), await status('pk_s', 'probe')]).toEqual([403, 403]);
    expect([await status('pk_a', 'probe-read'), await status('pk_a', 'probe')]).toEqual([200, 200]);
    // No answer at all (none).
    expect([await status('pk_z', 'probe-read'), await status('pk_z', 'probe')]).toEqual([403, 403]);
  });

  it("@TenantModule: a 'read' on the class is not inherited by a method without its own mark: after a real expiry that method is 403", async () => {
    const server = app.getHttpServer();
    const expiredNow = await tenant('e', 'pk_e');
    const active = await tenant('a', 'pk_a');
    for (const t of [expiredNow, active]) {
      fake.setAnswer(t.clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core', 'hotel.booking_engine'], limits: {} });
      await licence.modules(t.id);
    }
    clock += LICENCE_CACHE_MS;
    fake.setAnswer(expiredNow.clientId, { status: 'expired', modules: [], limits: {}, currentPeriodEnd: '2026-12-01T00:00:00.000Z' });
    const status = async (key: string, path: string) => (await request(server).get(`/v1/public/${key}/${path}`)).status;
    expect([await status('pk_e', 'probe-class-read'), await status('pk_e', 'probe-class')]).toEqual([200, 403]);
    // Control: an active tenant passes both, so the 403 above is the access mark and not the module.
    expect([await status('pk_a', 'probe-class-read'), await status('pk_a', 'probe-class')]).toEqual([200, 200]);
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

  // Orchestrator ruling 2026-12-21: only a signed none, suspended or expired closes a tenant. A 404 (wrong route:
  // the Admin Panel has no 404 for an unknown client, that is a signed none) and a 502 are outages like any other.
  it.each([
    ['404', 404, 'not_found'],
    ['502', 502, 'bad_gateway'],
  ])('%s holds the last verified answer until graceUntil, also after a restart, then none', async (_name, status, code) => {
    const start = clock;
    const { id, clientId } = await tenant('a');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    const graceUntil = start + 2 * DAY_MS;
    fake.setAnswer(clientId, { ...active, subscriptionStatus: 'active', graceUntil: new Date(graceUntil).toISOString() });
    expect(await licence.modules(id)).toEqual(active);

    fake.setRefusal({ status, code });
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(active);
    expect((await licence.adminPanelOutage())?.kind).toBe('unreachable');
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    expect(await restarted.modules(id)).toEqual(active);
    clock = graceUntil;
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
  });

  it('429 holds the state and backs off only that tenant, 5 minutes plus its own jitter; /health names the throttling', async () => {
    const start = clock;
    const a = await tenant('a');
    const b = await tenant('b');
    const c = await tenant('c');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    const answer = { ...active, subscriptionStatus: 'active', graceUntil: new Date(start + 30 * DAY_MS).toISOString() };
    for (const t of [a, b, c]) fake.setAnswer(t.clientId, answer);
    expect([await licence.modules(a.id), await licence.modules(b.id)]).toEqual([active, active]);

    // a draws 0 (no jitter), b draws 0.5 (half of THROTTLE_JITTER_MS).
    licence.random = jest.fn().mockReturnValueOnce(0).mockReturnValueOnce(0.5);
    fake.setRefusal({ status: 429, code: 'rate_limited' });
    const throttled = start + LICENCE_CACHE_MS;
    clock = throttled;
    expect([await licence.modules(a.id), await licence.modules(b.id)]).toEqual([active, active]);
    const health = await request(app.getHttpServer()).get('/health').expect(200);
    expect(health.body.adminPanel.message).toBe('Centralni admin ograničava broj provera (429) 0 h; tenanti zadržavaju poslednje provereno stanje.');
    fake.setRefusal(null);

    // Inside the backoff: the held answer, no request for a or b.
    const hits = fake.hits();
    clock = throttled + LICENCE_CACHE_MS - 1;
    expect([await licence.modules(a.id), await licence.modules(b.id)]).toEqual([active, active]);
    expect(fake.hits()).toBe(hits);
    // Per tenant, not per token: c, never throttled, is asked at once.
    expect(await licence.modules(c.id)).toEqual(active);
    const afterC = fake.hits();
    expect(afterC).toBeGreaterThan(hits);

    // a after 5 minutes; b half of THROTTLE_JITTER_MS later, by its own jitter.
    clock = throttled + LICENCE_CACHE_MS;
    await licence.modules(a.id);
    const afterA = fake.hits();
    expect(afterA).toBeGreaterThan(afterC);
    await licence.modules(b.id);
    expect(fake.hits()).toBe(afterA);
    clock = throttled + LICENCE_CACHE_MS + THROTTLE_JITTER_MS / 2;
    expect(await licence.modules(b.id)).toEqual(active);
    expect(fake.hits()).toBeGreaterThan(afterA);
  });

  // Review of #18, findings 1 and 2. Answers here come from a mocked client.check, so their signed issued_at sits on
  // this spec's clock (the fake Admin Panel signs with the real one).
  describe('which answer is in force: single flight, signed issued_at, the newest of memory and tenant_licence', () => {
    const at = (ms: number) => new Date(ms).toISOString();
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    const suspended = { status: 'suspended', modules: [], limits: {} };
    const activeAt = (issued: number): CheckAnswer => ({ ...active, status: 'active', holdsUntil: at(clock + 30 * DAY_MS), issuedAt: at(issued) });
    const suspendedAt = (issued: number): CheckAnswer => ({ status: 'suspended', issuedAt: at(issued) });
    const tick = () => new Promise((r) => setImmediate(r));
    /** Another hub process (or the same one after a restart) over the same database. */
    const twin = () => {
      const s = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
      s.now = () => clock;
      return s;
    };
    const statusRow = async (id: string) => (await db.pool.query('SELECT status FROM tenant_licence WHERE tenant_id = $1', [id])).rows;

    it('one check per tenant in flight: a caller during it gets that answer (suspended), not a 429 of its own', async () => {
      const { id } = await tenant('a');
      const check = jest.spyOn(app.get(CentralAdminClient), 'check').mockResolvedValueOnce(activeAt(clock));
      expect(await licence.modules(id)).toEqual(active);

      clock += LICENCE_CACHE_MS;
      let release: (a: CheckAnswer) => void = () => undefined;
      check.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
      // Any second request would reach the fake Admin Panel and get a 429.
      fake.setRefusal({ status: 429, code: 'rate_limited' });
      const first = licence.modules(id);
      while (check.mock.calls.length < 2) await tick();
      const second = licence.modules(id);
      for (let i = 0; i < 5; i++) await tick();
      release(suspendedAt(clock));
      expect(await Promise.all([first, second])).toEqual([suspended, suspended]);
      expect(check).toHaveBeenCalledTimes(2);
      expect(await licence.modules(id)).toEqual(suspended);
      // tenant_licence has it too: a restart during an outage reads suspended.
      fake.setDown(true);
      expect(await twin().modules(id)).toEqual(suspended);
    });

    it.each([
      ['429', () => fake.setRefusal({ status: 429, code: 'rate_limited' })],
      ['503', () => fake.setDown(true)],
    ])('a failed check (%s) holds the newest answer known, also one another hub process stored, not its own older one', async (_name, fail) => {
      const { id } = await tenant('a');
      const check = jest.spyOn(app.get(CentralAdminClient), 'check').mockResolvedValueOnce(activeAt(clock));
      const other = twin();
      expect(await other.modules(id)).toEqual(active);

      // This process gets the newer signed suspended and stores it.
      clock += LICENCE_CACHE_MS;
      check.mockResolvedValueOnce(suspendedAt(clock));
      expect(await licence.modules(id)).toEqual(suspended);

      // The other process's next check fails: it must not keep its own active answer.
      fail();
      expect(await other.modules(id)).toEqual(suspended);
      expect(await other.modules(id)).toEqual(suspended);
      expect(await twin().modules(id)).toEqual(suspended);
      expect(await statusRow(id)).toEqual([{ status: 'suspended' }]);
    });

    it('latency inversion: the answer signed later wins even when it arrives first; the older one arriving later changes nothing', async () => {
      const { id } = await tenant('a');
      const check = jest.spyOn(app.get(CentralAdminClient), 'check');
      // This process asks first, its answer is signed at +1 s and arrives last.
      let release: (a: CheckAnswer) => void = () => undefined;
      check.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
      const slow = licence.modules(id);
      while (check.mock.calls.length < 1) await tick();
      // Another process asks second; its answer is signed at +2 s and arrives first.
      check.mockResolvedValueOnce(suspendedAt(clock + 2_000));
      expect(await twin().modules(id)).toEqual(suspended);
      release(activeAt(clock + 1_000));
      expect(await slow).toEqual(suspended);
      expect(await statusRow(id)).toEqual([{ status: 'suspended' }]);
      // And in memory, inside the cache window.
      expect(await licence.modules(id)).toEqual(suspended);
    });

    it.each([
      ['active, then suspended', [activeAt, suspendedAt]],
      ['suspended, then active', [suspendedAt, activeAt]],
    ] as const)('an equal issued_at: the closing answer wins whatever the order (%s)', async (_name, [firstAt, secondAt]) => {
      const { id } = await tenant('a');
      const issued = clock;
      jest.spyOn(app.get(CentralAdminClient), 'check').mockResolvedValueOnce(firstAt(issued)).mockResolvedValueOnce(secondAt(issued));
      await licence.modules(id);
      expect(await twin().modules(id)).toEqual(suspended);
      expect(await statusRow(id)).toEqual([{ status: 'suspended' }]);
    });

    it('a verified row dated ahead of the hub (a clock set back) does not block a fresh answer', async () => {
      const { id } = await tenant('a');
      await db.pool.query(
        `INSERT INTO tenant_licence (tenant_id, status, modules, limits, holds_until, answered_at, verified)
         VALUES ($1, 'suspended', '[]', '{}', NULL, $2, true)`,
        [id, at(clock + DAY_MS)],
      );
      jest.spyOn(app.get(CentralAdminClient), 'check').mockResolvedValueOnce(activeAt(clock));
      expect(await licence.modules(id)).toEqual(active);
      expect(await statusRow(id)).toEqual([{ status: 'active' }]);
      fake.setDown(true);
      expect(await twin().modules(id)).toEqual(active);
    });

    // Follow-up of #18, A3: the same rule in memory (supersedes), where tenant_licence alone would not catch it.
    it('in memory too: an answer dated ahead of the hub clock gives way to a fresh one', async () => {
      const { id } = await tenant('a');
      const check = jest.spyOn(app.get(CentralAdminClient), 'check').mockResolvedValueOnce(suspendedAt(clock + DAY_MS));
      expect(await licence.modules(id)).toEqual(suspended);
      clock += LICENCE_CACHE_MS;
      check.mockResolvedValueOnce(activeAt(clock));
      expect(await licence.modules(id)).toEqual(active);
    });

    it('a hub clock set back asks again at once instead of waiting until it catches up', async () => {
      const { id } = await tenant('a');
      const check = jest.spyOn(app.get(CentralAdminClient), 'check').mockResolvedValueOnce(activeAt(clock)).mockResolvedValueOnce(activeAt(clock));
      await licence.modules(id);
      clock -= 60 * 60_000;
      await licence.modules(id);
      expect(check).toHaveBeenCalledTimes(2);
    });
  });

  it('a verified row from before 0010 (received_at null) counts from its answered_at: 5 minutes, then none', async () => {
    const { id } = await tenant('a');
    await db.pool.query(
      `INSERT INTO tenant_licence (tenant_id, status, modules, limits, holds_until, answered_at, received_at, verified)
       VALUES ($1, 'active', '["hotel.core"]', '{}', NULL, $2, NULL, true)`,
      [id, new Date(clock - 60_000).toISOString()],
    );
    fake.setDown(true);
    const start = clock;
    expect(await licence.modules(id)).toEqual({ status: 'active', modules: ['hotel.core'], limits: {} });
    // Its window ends LICENCE_CACHE_MS after answered_at, a minute before start + LICENCE_CACHE_MS.
    clock = start + LICENCE_CACHE_MS - 60_000 - 1;
    expect(await licence.modules(id)).toEqual({ status: 'active', modules: ['hotel.core'], limits: {} });
    clock = start + LICENCE_CACHE_MS - 60_000;
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
    clock = start + LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
  });

  it('the 429 jitter reaches just under THROTTLE_JITTER_MS and no further', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {}, graceUntil: new Date(clock + 30 * DAY_MS).toISOString() });
    await licence.modules(id);
    licence.random = () => 0.999999;
    clock += LICENCE_CACHE_MS;
    const throttled = clock;
    fake.setRefusal({ status: 429, code: 'rate_limited' });
    await licence.modules(id);
    fake.setRefusal(null);
    const hits = fake.hits();
    // floor(0.999999 * THROTTLE_JITTER_MS) = THROTTLE_JITTER_MS - 1.
    clock = throttled + LICENCE_CACHE_MS + THROTTLE_JITTER_MS - 2;
    await licence.modules(id);
    expect(fake.hits()).toBe(hits);
    clock = throttled + LICENCE_CACHE_MS + THROTTLE_JITTER_MS - 1;
    await licence.modules(id);
    expect(fake.hits()).toBeGreaterThan(hits);
  });

  it('/health names the most severe kind in this order: not_configured, untrusted, unsupported, rejected, unreachable, throttled', async () => {
    const t = [await tenant('a'), await tenant('b'), await tenant('c'), await tenant('d'), await tenant('e'), await tenant('f')];
    const answer = { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {}, graceUntil: new Date(clock + 30 * DAY_MS).toISOString() };
    for (const x of t) fake.setAnswer(x.clientId, answer);
    for (const x of t) await licence.modules(x.id);
    clock += LICENCE_CACHE_MS;
    const url = process.env.HUB_CENTRAL_ADMIN_URL;
    delete process.env.HUB_CENTRAL_ADMIN_URL;
    try {
      await licence.modules(t[0].id);
    } finally {
      process.env.HUB_CENTRAL_ADMIN_URL = url;
    }
    fake.setTamper({ signer: 'foreign' });
    await licence.modules(t[1].id);
    fake.setTamper(null);
    fake.setRefusal({ status: 422, code: 'unknown_field' });
    await licence.modules(t[2].id);
    fake.setRefusal({ status: 422, code: 'validation_error' });
    await licence.modules(t[3].id);
    fake.setRefusal(null);
    fake.setDown(true);
    await licence.modules(t[4].id);
    fake.setDown(false);
    fake.setRefusal({ status: 429, code: 'rate_limited' });
    await licence.modules(t[5].id);
    fake.setRefusal(null);
    const kinds: Array<string | undefined> = [(await licence.adminPanelOutage())?.kind];
    // Each answers again in turn (f stays in its backoff): the next most severe kind is named.
    clock += LICENCE_CACHE_MS;
    for (const x of t.slice(0, 5)) {
      await licence.modules(x.id);
      kinds.push((await licence.adminPanelOutage())?.kind);
    }
    expect(kinds).toEqual(['not_configured', 'untrusted', 'unsupported', 'rejected', 'unreachable', 'throttled']);
  });

  it('the conditional upsert still replaces an unverified row from before 0009, even one dated in the future', async () => {
    const { id, clientId } = await tenant('a');
    await db.pool.query(
      `INSERT INTO tenant_licence (tenant_id, status, modules, limits, holds_until, answered_at)
       VALUES ($1, 'active', '["hotel.website"]', '{}', '2099-01-01T00:00:00Z', '2099-01-01T00:00:00Z')`,
      [id],
    );
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    fake.setAnswer(clientId, { ...active, subscriptionStatus: 'active', graceUntil: new Date(clock + 3 * DAY_MS).toISOString() });
    expect(await licence.modules(id)).toEqual(active);
    const { rows } = await db.pool.query('SELECT modules, verified FROM tenant_licence WHERE tenant_id = $1', [id]);
    expect(rows).toEqual([{ modules: ['hotel.core'], verified: true }]);
  });

  // Review of #18, finding 4.
  it('outage state is per tenant: an answer for one does not clear another; /health names the most severe kind', async () => {
    const a = await tenant('a');
    const b = await tenant('b');
    const answer = { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {}, graceUntil: new Date(clock + 30 * DAY_MS).toISOString() };
    fake.setAnswer(a.clientId, answer);
    fake.setAnswer(b.clientId, answer);
    await licence.modules(a.id);
    await licence.modules(b.id);

    // a: a signature the hub refuses (untrusted); then b: unreachable, seen last.
    clock += LICENCE_CACHE_MS;
    fake.setTamper({ signer: 'foreign' });
    await licence.modules(a.id);
    fake.setTamper(null);
    fake.setDown(true);
    await licence.modules(b.id);
    expect(await licence.adminPanelOutage()).toMatchObject({ kind: 'untrusted' });

    // b answers again: a is still in its outage.
    fake.setDown(false);
    clock += LICENCE_CACHE_MS;
    fake.setTamper({ signer: 'foreign' });
    await licence.modules(a.id);
    fake.setTamper(null);
    await licence.modules(b.id);
    expect(await licence.adminPanelOutage()).toMatchObject({ kind: 'untrusted' });
    const health = await request(app.getHttpServer()).get('/health').expect(200);
    expect(health.body.adminPanel.message).toMatch(/^Potpis odgovora Centralnog admina nije prihvaćen/);

    // A deleted tenant does not pin /health.
    await db.pool.query('DELETE FROM tenant_licence WHERE tenant_id = $1', [a.id]);
    await db.pool.query('DELETE FROM tenant WHERE id = $1', [a.id]);
    expect(await licence.adminPanelOutage()).toBeNull();
  });

  it('a 429 with Retry-After backs the tenant off that long (capped at an hour), plus its jitter', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {}, graceUntil: new Date(clock + 30 * DAY_MS).toISOString() });
    await licence.modules(id);
    licence.random = () => 0;
    clock += LICENCE_CACHE_MS;
    const throttled = clock;
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': '1800' } });
    await licence.modules(id);
    fake.setRefusal(null);
    const hits = fake.hits();
    clock = throttled + 30 * 60_000 - 1;
    await licence.modules(id);
    expect(fake.hits()).toBe(hits);
    clock = throttled + 30 * 60_000;
    await licence.modules(id);
    expect(fake.hits()).toBeGreaterThan(hits);

    // A day-long Retry-After is cut to MAX_RETRY_AFTER_MS.
    clock += LICENCE_CACHE_MS;
    const again = clock;
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': String(24 * 3600) } });
    await licence.modules(id);
    fake.setRefusal(null);
    const before = fake.hits();
    clock = again + MAX_RETRY_AFTER_MS;
    await licence.modules(id);
    expect(fake.hits()).toBeGreaterThan(before);
  });

  // Review of #18, finding 3: a hub whose tenants never got one verified answer is misconfigured, not degraded.
  // Follow-up of #18, A1: the hub may not ask before retryAt, so an active answer without dates must not drop to none
  // 5 minutes into an hour-long backoff; a 429 again at retryAt keeps holding it.
  // PR #19 review, finding 2: never more than MAX_THROTTLE_HOLD_MS after the answer was received.
  // With @platform/licensing 0.5.x a signed active answer always has both dates, but tenant_licence.holds_until is
  // nullable: a verified row written before the kit (or by an older image) holds an active answer without dates.
  // These tests start from such a row, the way a restarted hub reads it, not from a mocked client.
  const datelessRow = (tenantId: string, received: number) =>
    db.pool.query(
      `INSERT INTO tenant_licence (tenant_id, status, modules, limits, holds_until, answered_at, received_at, verified)
       VALUES ($1, 'active', '["hotel.core"]', '{}', NULL, $2, $2, true)`,
      [tenantId, new Date(received).toISOString()],
    );

  it('a 429 with a long Retry-After holds an active answer without dates until the next attempt, at most an hour from its receipt', async () => {
    const { id } = await tenant('a');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    const none = { status: 'none', modules: [], limits: {} };
    const received = clock;
    await datelessRow(id, received);
    licence.random = () => 0;
    // The 5 minute window has just run out: the next check is due and comes back 429 (next attempt at received + 65 min).
    clock = received + LICENCE_CACHE_MS;
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': '3600' } });
    expect(await licence.modules(id)).toEqual(active);
    clock = received + 35 * 60_000;
    expect(await licence.modules(id)).toEqual(active);
    const hits = fake.hits();
    clock = received + MAX_THROTTLE_HOLD_MS - 1;
    expect(await licence.modules(id)).toEqual(active);
    // The ceiling, before the next attempt: none, without asking.
    clock = received + MAX_THROTTLE_HOLD_MS;
    expect(await licence.modules(id)).toEqual(none);
    expect(fake.hits()).toBe(hits);
    // The next attempt is throttled again: still none.
    clock = received + 65 * 60_000;
    expect(await licence.modules(id)).toEqual(none);
    expect(fake.hits()).toBeGreaterThan(hits);
  });

  it('a chain of short 429s does not hold an active answer without dates past an hour from its receipt', async () => {
    const { id } = await tenant('a');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    const received = clock;
    await datelessRow(id, received);
    licence.random = () => 0;
    fake.setRefusal({ status: 429, code: 'rate_limited' });
    // A 429 at every attempt, each 5 minutes after the last.
    for (let t = received + LICENCE_CACHE_MS; t < received + MAX_THROTTLE_HOLD_MS; t += LICENCE_CACHE_MS) {
      clock = t;
      expect(await licence.modules(id)).toEqual(active);
    }
    clock = received + MAX_THROTTLE_HOLD_MS;
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
  });

  // PR #19 review, finding 1: the 429 hold is only for an active answer without dates. One with graceUntil holds
  // by its own terms, never past them, and one whose graceUntil has already run out is not revived.
  it('a 429 does not hold an answer with graceUntil past its graceUntil (long Retry-After inside the grace)', async () => {
    const { id, clientId } = await tenant('a');
    const start = clock;
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    fake.setAnswer(clientId, { ...active, subscriptionStatus: 'active', graceUntil: new Date(start + 30 * 60_000).toISOString() });
    expect(await licence.modules(id)).toEqual(active);
    licence.random = () => 0;
    clock = start + 25 * 60_000;
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': '3600' } });
    expect(await licence.modules(id)).toEqual(active);
    clock = start + 30 * 60_000 - 1;
    expect(await licence.modules(id)).toEqual(active);
    clock = start + 30 * 60_000;
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
  });

  it('a 429 does not revive an answer whose graceUntil ran out just before it', async () => {
    const { id, clientId } = await tenant('a');
    const start = clock;
    fake.setAnswer(clientId, {
      status: 'active',
      subscriptionStatus: 'active',
      modules: ['hotel.core'],
      limits: {},
      graceUntil: new Date(start + 3 * 60_000).toISOString(),
    });
    await licence.modules(id);
    licence.random = () => 0;
    clock = start + LICENCE_CACHE_MS;
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': '3600' } });
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
    clock = start + 30 * 60_000;
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
  });

  it('a 429 after a signed suspended keeps it suspended', async () => {
    const { id, clientId } = await tenant('a');
    const suspended = { status: 'suspended', modules: [], limits: {} };
    fake.setAnswer(clientId, { status: 'suspended', modules: [], limits: {} });
    expect(await licence.modules(id)).toEqual(suspended);
    clock += LICENCE_CACHE_MS;
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': '3600' } });
    expect(await licence.modules(id)).toEqual(suspended);
    clock += 30 * 60_000;
    expect(await licence.modules(id)).toEqual(suspended);
  });

  // The boundary: held, or ran out less than LICENCE_CACHE_MS before the 429 (received under 10 minutes ago).
  it('a 429 holds an active answer without dates received under 10 minutes ago, and does not revive an older one', async () => {
    const a = await tenant('a');
    const b = await tenant('b');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    const received = clock;
    await datelessRow(a.id, received);
    await datelessRow(b.id, received);
    licence.random = () => 0;
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': '3600' } });
    clock = received + 2 * LICENCE_CACHE_MS - 1;
    expect(await licence.modules(a.id)).toEqual(active);
    clock = received + 2 * LICENCE_CACHE_MS;
    expect(await licence.modules(b.id)).toEqual({ status: 'none', modules: [], limits: {} });
  });

  // Follow-up of #18, A4: a hub clock set back before the receipt does not make an old answer fresh again.
  it('a clock set back before the receipt does not stretch the 5 minute window of an answer without dates', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} });
    const received = clock;
    expect(await licence.modules(id)).toMatchObject({ status: 'active' });
    fake.setDown(true);
    clock = received - 60 * 60_000;
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
  });

  it('/health past the startup grace is 503 licence_never_verified while tenants exist and none has a verified answer; 200 with no tenants', async () => {
    const server = app.getHttpServer();
    const { id } = await tenant('a');
    fake.setDown(true);
    await licence.modules(id);
    const res = await request(server).get('/health').expect(503);
    expect(res.body).toMatchObject({ status: 'unavailable', reason: 'licence_never_verified', adminPanel: { reachable: false } });

    // A hub with no tenant yet (before tenant-cli create) is healthy.
    await db.pool.query('DELETE FROM tenant WHERE id = $1', [id]);
    await request(server).get('/health').expect(200, { status: 'ok' });

    // One verified answer for any tenant is enough.
    const b = await tenant('b');
    fake.setDown(false);
    fake.setAnswer(b.clientId, { status: 'none' });
    await tenant('c');
    await licence.modules(b.id);
    await request(server).get('/health').expect(200, { status: 'ok' });
  });

  // Follow-up of #18, A6: a hub without its own settings is not "Centralni admin nije dostupan".
  it('/health names a hub that is not configured for the check, not an unreachable Admin Panel', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {}, graceUntil: new Date(clock + 30 * DAY_MS).toISOString() });
    await licence.modules(id);
    const saved = process.env.HUB_CENTRAL_ADMIN_URL;
    delete process.env.HUB_CENTRAL_ADMIN_URL;
    try {
      clock += LICENCE_CACHE_MS;
      await licence.modules(id);
      const health = await request(app.getHttpServer()).get('/health').expect(200);
      expect(health.body.adminPanel.message).toMatch(/^Provera licence na hubu nije podešena 0 h/);
    } finally {
      process.env.HUB_CENTRAL_ADMIN_URL = saved;
    }
    // The same for HUB_ROOT_KEYSET, which only the answer's verification reads.
    const root = process.env.HUB_ROOT_KEYSET;
    delete process.env.HUB_ROOT_KEYSET;
    try {
      clock += LICENCE_CACHE_MS;
      await licence.modules(id);
      expect(await licence.adminPanelOutage()).toMatchObject({ kind: 'not_configured' });
    } finally {
      process.env.HUB_ROOT_KEYSET = root;
    }
  });

  // Owner ruling: a missing token or key set is an outage, so the last signed answer holds by its own terms; after them it is closed.
  it('without HUB_CENTRAL_ADMIN_TOKEN and HUB_ROOT_KEYSET an earlier signed answer holds until its graceUntil, then the route is 403 module_not_licensed', async () => {
    const { id, clientId } = await tenant('a', 'pk_a');
    const graceUntil = clock + 3 * DAY_MS;
    fake.setAnswer(clientId, {
      status: 'active',
      subscriptionStatus: 'active',
      modules: ['hotel.booking_engine'],
      limits: {},
      graceUntil: new Date(graceUntil).toISOString(),
    });
    const server = app.getHttpServer();
    const probe = () => request(server).get('/v1/public/pk_a/probe');
    await probe().expect(200, { tenantId: id });

    const token = process.env.HUB_CENTRAL_ADMIN_TOKEN;
    const root = process.env.HUB_ROOT_KEYSET;
    delete process.env.HUB_CENTRAL_ADMIN_TOKEN;
    delete process.env.HUB_ROOT_KEYSET;
    try {
      const before = fake.hits();
      clock += LICENCE_CACHE_MS;
      await probe().expect(200, { tenantId: id });
      expect(await licence.adminPanelOutage()).toMatchObject({ kind: 'not_configured' });
      clock = graceUntil - 1;
      await probe().expect(200, { tenantId: id });
      // The hub never reached the Admin Panel without its token: nothing it could have been told.
      expect(fake.hits()).toBe(before);

      clock = graceUntil;
      const closed = await probe().expect(403);
      expect(closed.body.code).toBe('module_not_licensed');
      // A restarted hub reads the same answer from tenant_licence and is closed too.
      const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
      restarted.now = () => clock;
      expect(await restarted.modules(id)).toEqual({ status: 'none', modules: [], limits: {} });
    } finally {
      process.env.HUB_CENTRAL_ADMIN_TOKEN = token;
      process.env.HUB_ROOT_KEYSET = root;
    }
  });

  // A hub clock set back below a time already judged must not reopen a tenant whose licence ran out (outage, no answer).
  it('a clock set back after a tenant closed at its graceUntil does not reopen it until a verified answer says so', async () => {
    const { id, clientId } = await tenant('a', 'pk_a');
    const graceUntil = clock + 3 * DAY_MS;
    fake.setAnswer(clientId, {
      status: 'active',
      subscriptionStatus: 'active',
      modules: ['hotel.booking_engine'],
      limits: {},
      graceUntil: new Date(graceUntil).toISOString(),
    });
    const probe = () => request(app.getHttpServer()).get('/v1/public/pk_a/probe');
    await probe().expect(200, { tenantId: id });
    fake.setDown(true);

    clock = graceUntil;
    await probe().expect(403);
    // Set back by an hour (far more than MAX_CLOCK_SKEW_MS): by the clock alone the licence would run for another hour.
    clock = graceUntil - HOUR_MS;
    const res = await probe().expect(403);
    expect(res.body.code).toBe('module_not_licensed');
    // Also inside the 5 minute window of the answer's receipt, as the receipt is long behind this clock now.
    clock = Date.parse('2026-12-09T10:00:00Z') + LICENCE_CACHE_MS - 1;
    await probe().expect(403);
    // A verified answer from the Admin Panel starts over: the tenant is licensed again when it says so.
    // The failed ask above re-stamped the cached entry at this clock: it is due again one cache window later
    // (still far below what was judged, so the clock is still "set back").
    clock += LICENCE_CACHE_MS;
    fake.setDown(false);
    fake.setAnswer(clientId, {
      status: 'active',
      subscriptionStatus: 'active',
      modules: ['hotel.booking_engine'],
      limits: {},
      graceUntil: new Date(clock + 3 * DAY_MS).toISOString(),
    });
    await probe().expect(200, { tenantId: id });
  });

  // The judged time lives in tenant_licence.judged_at (migration 0012), so a restart does not forget it.
  describe('judged_at (the latest time a kept answer was judged)', () => {
    const none = { status: 'none', modules: [], limits: {} };
    const judgedMs = async (id: string): Promise<number | null> => {
      const { rows } = await db.pool.query('SELECT (extract(epoch FROM judged_at) * 1000)::float8 AS ms FROM tenant_licence WHERE tenant_id = $1', [id]);
      return rows[0].ms === null ? null : Number(rows[0].ms);
    };
    const closedAtGrace = async (slug: string) => {
      const { id, clientId } = await tenant(slug);
      const graceUntil = clock + 3 * DAY_MS;
      fake.setAnswer(clientId, {
        status: 'active',
        subscriptionStatus: 'active',
        modules: ['hotel.booking_engine'],
        limits: {},
        graceUntil: new Date(graceUntil).toISOString(),
      });
      expect((await licence.modules(id)).status).toBe('active');
      fake.setDown(true);
      clock = graceUntil;
      expect(await licence.modules(id)).toEqual(none);
      return { id, graceUntil };
    };

    it('a restarted hub with its clock set back before holdsUntil stays closed while the Admin Panel is down', async () => {
      const { id, graceUntil } = await closedAtGrace('a');
      expect(await judgedMs(id)).toBe(graceUntil);

      clock = graceUntil - HOUR_MS;
      const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
      restarted.now = () => clock;
      restarted.uptime = () => clock;
      expect(grants(await restarted.modules(id), 'hotel.booking_engine', 'write')).toBe(false);
      expect(grants(await restarted.modules(id), 'hotel.booking_engine', 'read')).toBe(false);
    });

    it('judged_at is never lowered by a clock set back, and a row with a NULL judged_at is judged from the clock alone', async () => {
      const { id, graceUntil } = await closedAtGrace('a');
      clock = graceUntil - HOUR_MS;
      const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
      restarted.now = () => clock;
      restarted.uptime = () => clock;
      await restarted.modules(id);
      clock = graceUntil - 2 * HOUR_MS;
      await licence.modules(id);
      expect(await judgedMs(id)).toBe(graceUntil);

      // A row from before 0012: nothing to read back, so by the clock alone the answer still runs for another hour.
      await db.pool.query('UPDATE tenant_licence SET judged_at = NULL WHERE tenant_id = $1', [id]);
      clock = graceUntil - HOUR_MS;
      const old = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
      old.now = () => clock;
      old.uptime = () => clock;
      expect(grants(await old.modules(id), 'hotel.booking_engine', 'write')).toBe(true);
    });

    const MIN = 60_000;
    const service = () => {
      const s = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
      s.now = () => clock;
      s.uptime = () => clock;
      return s;
    };
    const sqlText = (q: unknown) => new PgDialect().sqlToQuery(q as SQL).sql;
    const isJudgedUpdate = (q: unknown) => /^\s*UPDATE tenant_licence SET judged_at/.test(sqlText(q));
    /** db.execute passes through, except that a judged_at UPDATE can be made to throw; returns the statements seen. */
    const watchJudgedUpdates = (failWhen: () => boolean = () => false) => {
      const dbx = app.get(DB);
      const real = dbx.execute.bind(dbx);
      const updates: string[] = [];
      jest.spyOn(dbx, 'execute').mockImplementation(((q: SQL) => {
        if (!isJudgedUpdate(q)) return real(q);
        updates.push(sqlText(q));
        return failWhen() ? Promise.reject(new Error('boom')) : real(q);
      }) as unknown as typeof dbx.execute);
      return updates;
    };
    const setJudged = (id: string, ms: number) => db.pool.query('UPDATE tenant_licence SET judged_at = $1 WHERE tenant_id = $2', [new Date(ms).toISOString(), id]);

    // Mutation: in persistJudged() drop `closes` from the throttle test -> the column stays at T+9:50 and this fails.
    it('the first time the judged time passes the end of a held answer it is written at once, not throttled (a restart cannot reopen it)', async () => {
      const { id, clientId } = await tenant('a');
      const start = clock;
      const graceUntil = start + 10 * MIN;
      fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.booking_engine'], limits: {}, graceUntil: new Date(graceUntil).toISOString() });
      expect((await licence.modules(id)).status).toBe('active');
      fake.setDown(true);
      // The failed check re-stamps the entry at T+6 min (judged_at written), then the cache window of that check runs to T+11.
      clock = start + 6 * MIN;
      expect((await licence.modules(id)).status).toBe('active');
      clock = start + 9 * MIN + 50_000;
      expect((await licence.modules(id)).status).toBe('active');
      expect(await judgedMs(id)).toBe(clock);
      // 20 s later the answer has run out: inside the 1 minute throttle, but it is the closing moment.
      clock = graceUntil + 10_000;
      expect(await licence.modules(id)).toEqual(none);
      expect(await judgedMs(id)).toBe(clock);

      // A restart with the clock set back to before graceUntil stays closed.
      clock = start + 9 * MIN;
      expect(await service().modules(id)).toEqual(none);
    });

    // Mutation: drop the persistJudged call from modules() -> the column stays at the refresh time.
    // Mutation: drop the `mono - last.at < JUDGED_WRITE_EVERY_MS` throttle -> the T+120 s call writes.
    it('the cache path writes judged_at, at most once a minute', async () => {
      const { id, clientId } = await tenant('a');
      const start = clock;
      fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.booking_engine'], limits: {}, graceUntil: new Date(start + 3 * DAY_MS).toISOString() });
      await licence.modules(id);
      expect(await judgedMs(id)).toBe(start);
      clock = start + 90_000;
      await licence.modules(id);
      expect(await judgedMs(id)).toBe(clock);
      const written = clock;
      clock = start + 120_000;
      await licence.modules(id);
      expect(await judgedMs(id)).toBe(written);
      clock = start + 150_000;
      await licence.modules(id);
      expect(await judgedMs(id)).toBe(clock);
    });

    // Mutation: GREATEST(judged_at, x) -> x in the routine UPDATE -> the column is lowered to T+2 min.
    it('a write of a lower time (a second hub process judged later) never lowers judged_at', async () => {
      const { id, clientId } = await tenant('a');
      const start = clock;
      fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.booking_engine'], limits: {}, graceUntil: new Date(start + 3 * DAY_MS).toISOString() });
      const b = service();
      await b.modules(id);
      await setJudged(id, start + HOUR_MS);
      clock = start + 2 * MIN;
      await b.modules(id);
      expect(await judgedMs(id)).toBe(start + HOUR_MS);
    });

    // Mutation: drop the judged_at assignment from store()'s upsert -> the column stays at graceUntil.
    // Mutation: set it in a separate UPDATE after the upsert -> `updates` has one statement.
    it('a verified answer sets judged_at back to the hub clock in the same statement as the answer', async () => {
      const { id, graceUntil } = await closedAtGrace('a');
      expect(await judgedMs(id)).toBe(graceUntil);
      const updates = watchJudgedUpdates();
      fake.setDown(false);
      const { clientId } = (await db.pool.query('SELECT client_id AS "clientId" FROM tenant WHERE id = $1', [id])).rows[0];
      clock = graceUntil - HOUR_MS;
      fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.booking_engine'], limits: {}, graceUntil: new Date(clock + 3 * DAY_MS).toISOString() });
      expect((await licence.modules(id)).status).toBe('active');
      expect(await judgedMs(id)).toBe(clock);
      expect(updates).toEqual([]);
    });

    // Mutation: remove the try/catch in persistJudged() -> the licence check throws.
    it('a judged_at write that fails is logged and does not fail the licence check', async () => {
      const { id, clientId } = await tenant('a');
      const start = clock;
      fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.booking_engine'], limits: {}, graceUntil: new Date(start + 3 * DAY_MS).toISOString() });
      await licence.modules(id);
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const updates = watchJudgedUpdates(() => true);
      clock = start + 2 * MIN;
      expect((await licence.modules(id)).status).toBe('active');
      expect(updates).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('judged_at not written'));
      expect(await judgedMs(id)).toBe(start);
    });

    // The reset that is a separate UPDATE (a newer answer is already in tenant_licence) fails: the check still passes,
    // the column keeps its future value, and the next verified answer puts it right.
    // Mutation: drop the `judged_at = EXCLUDED.judged_at` from the upsert -> the last assertion fails.
    it('a failed reset of judged_at is logged, leaves the check working, and the next verified answer repairs it', async () => {
      const { id } = await tenant('a');
      const start = clock;
      const iso = (ms: number) => new Date(ms).toISOString();
      const answer = (issued: number): CheckAnswer => ({ status: 'active', modules: ['hotel.core'], limits: {}, holdsUntil: iso(start + 30 * DAY_MS), issuedAt: iso(issued) });
      jest
        .spyOn(app.get(CentralAdminClient), 'check')
        .mockResolvedValueOnce(answer(start))
        // Older than what tenant_licence has: not stored, so the reset is a separate UPDATE.
        .mockResolvedValueOnce(answer(start - HOUR_MS))
        .mockResolvedValueOnce(answer(start + 10 * MIN));
      expect((await licence.modules(id)).status).toBe('active');
      await setJudged(id, start + HOUR_MS);

      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      let failing = true;
      const updates = watchJudgedUpdates(() => failing);
      clock = start + 5 * MIN;
      expect((await licence.modules(id)).status).toBe('active');
      expect(updates).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('judged_at not written'));
      expect(await judgedMs(id)).toBe(start + HOUR_MS);

      failing = false;
      clock = start + 10 * MIN;
      expect((await licence.modules(id)).status).toBe('active');
      expect(await judgedMs(id)).toBe(clock);
    });

    // A restarted hub, its clock set back, a 429: the answer is judged at judged_at, so the 429 hold cannot revive it.
    // Mutation: pass `now` instead of `at` to throttleHold() in refresh() -> the first tenant is active.
    it('after a restart with the clock set back a 429 does not revive an answer without dates that was judged long gone', async () => {
      const a = await tenant('a');
      const b = await tenant('b');
      const received = clock;
      await datelessRow(a.id, received);
      await datelessRow(b.id, received);
      await setJudged(a.id, received + 2 * HOUR_MS);
      licence.random = () => 0;
      fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': '3600' } });
      // 6 minutes after receipt by the clock: by the clock alone the 5 minute window ran out 1 minute ago and a 429 holds it.
      clock = received + LICENCE_CACHE_MS + MIN;
      const restarted = service();
      expect(await restarted.modules(a.id)).toEqual(none);
      // Control: the same row with no judged_at (from before 0012) is held, so the test sees the difference.
      expect((await service().modules(b.id)).status).toBe('active');
    });
  });

  // Follow-up of #18, A2: inside the startup grace (deploy.sh waits for healthy) licence faults are named with 200.
  it('/health is 200 inside the startup grace, before and after a first failed check, and 503 once it is over', async () => {
    const server = app.getHttpServer();
    licence.startedAt = clock;
    const { id } = await tenant('a');
    await request(server).get('/health').expect(200, { status: 'ok' });
    fake.setDown(true);
    await licence.modules(id);
    const inGrace = await request(server).get('/health').expect(200);
    expect(inGrace.body.adminPanel).toMatchObject({ reachable: false });
    clock += STARTUP_GRACE_MS;
    const after = await request(server).get('/health').expect(503);
    expect(after.body.reason).toBe('licence_never_verified');
  });

  // PR #19 review, finding 4.
  it('the startup grace runs on a monotonic clock: a wall clock set forward or back neither ends nor stretches it', () => {
    let mono = 1_000;
    licence.uptime = () => mono;
    licence.startedAt = mono;
    // An NTP step forward by a day right after start: still in the grace.
    clock += DAY_MS;
    expect(licence.inStartupGrace()).toBe(true);
    // A wall clock set back: the grace still ends on time.
    clock -= 2 * DAY_MS;
    mono += STARTUP_GRACE_MS;
    expect(licence.inStartupGrace()).toBe(false);
  });

  // Follow-up of #18, A2: a restarted hub with tenants and no verified row is 503 after the grace even with no traffic
  // (no failed check in this process), and its probe clears that by itself once the Admin Panel answers.
  it('a restarted hub with tenants and no verified answer is 503 without any request; its probe recovers it', async () => {
    const { clientId } = await tenant('a');
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    restarted.uptime = () => clock;
    restarted.startedAt = clock - STARTUP_GRACE_MS;
    const health = new HealthController(db.pool, restarted);
    await expect(health.check()).rejects.toMatchObject({ response: { reason: 'licence_never_verified' } });

    // The probe while the Admin Panel is down: still 503.
    fake.setDown(true);
    await restarted.probe();
    await expect(health.check()).rejects.toMatchObject({ response: { reason: 'licence_never_verified' } });
    // Up again: the next probe (every 5 minutes) checks the tenant and /health is 200.
    fake.setDown(false);
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} });
    clock += LICENCE_CACHE_MS;
    await restarted.probe();
    await expect(health.check()).resolves.toEqual({ status: 'ok' });
  });

  // After #20, finding 1: a throw inside the kit's verifier is a refused answer (an outage that holds), never a 500.
  it('a verifier that throws (hub clock past the Date range) is an untrusted outage that holds and shows on /health', async () => {
    const { id, clientId } = await tenant('a');
    const active = { status: 'active', modules: ['hotel.core'], limits: {} };
    fake.setAnswer(clientId, { ...active, subscriptionStatus: 'active', graceUntil: new Date(clock + 30 * DAY_MS).toISOString() });
    expect(await licence.modules(id)).toEqual(active);
    const client = app.get(CentralAdminClient);
    const realNow = client.now;
    // Finite, so it passes the NaN guard, but new Date(1e16) is invalid: the kit throws TypeError("now is an invalid Date").
    client.now = () => 1e16;
    try {
      clock += LICENCE_CACHE_MS;
      expect(await licence.modules(id)).toEqual(active);
      expect(await licence.adminPanelOutage()).toMatchObject({ kind: 'untrusted' });
      const health = await request(app.getHttpServer()).get('/health').expect(200);
      expect(health.body.adminPanel.message).toMatch(/^Potpis odgovora Centralnog admina nije prihvaćen/);
    } finally {
      client.now = realNow;
    }
  });

  // After #19, finding 1: with verified rows the probe still asks, so a broken token or key set shows without traffic.
  it('the probe still checks a tenant when verified rows exist: a refused token and a missing key set reach /health', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {}, graceUntil: new Date(clock + 30 * DAY_MS).toISOString() });
    await licence.modules(id);
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    restarted.uptime = () => clock;
    restarted.startedAt = clock - STARTUP_GRACE_MS;
    const health = new HealthController(db.pool, restarted);
    await expect(health.check()).resolves.toEqual({ status: 'ok' });

    fake.setRefusal({ status: 401, code: 'invalid_token' });
    try {
      await restarted.probe();
      expect(restarted.credentialRefusal()).toEqual({ httpStatus: 401, code: 'invalid_token' });
      await expect(health.check()).rejects.toMatchObject({ response: { reason: 'credential_refused' } });
    } finally {
      fake.setRefusal(null);
    }

    const keyset = process.env.HUB_ROOT_KEYSET;
    delete process.env.HUB_ROOT_KEYSET;
    try {
      clock += 1_000;
      await restarted.probe();
      expect(await restarted.adminPanelOutage()).toMatchObject({ kind: 'not_configured' });
    } finally {
      process.env.HUB_ROOT_KEYSET = keyset;
    }
  });

  // PR #19 review, finding 3: the wiring (bootstrap and interval) and which tenant the probe picks.
  it('the probe runs at bootstrap and then every LICENCE_CACHE_MS until the module is destroyed', () => {
    const s = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    const probe = jest.spyOn(s, 'probe').mockResolvedValue(undefined);
    jest.useFakeTimers();
    try {
      s.onApplicationBootstrap();
      expect(probe).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(LICENCE_CACHE_MS - 1);
      expect(probe).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1);
      expect(probe).toHaveBeenCalledTimes(2);
      jest.advanceTimersByTime(LICENCE_CACHE_MS);
      expect(probe).toHaveBeenCalledTimes(3);
      s.onModuleDestroy();
      jest.advanceTimersByTime(10 * LICENCE_CACHE_MS);
      expect(probe).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('the probe takes the tenant checked longest ago, skips the cache window and keeps a 429 backoff', async () => {
    const a = await tenant('a');
    const b = await tenant('b');
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    restarted.random = () => 0;
    const check = jest.spyOn(app.get(CentralAdminClient), 'check');
    fake.setDown(true);
    // Two ticks reach both tenants, not the first by id twice.
    await restarted.probe();
    await restarted.probe();
    expect(new Set(check.mock.calls.map((c) => c[0]))).toEqual(new Set([a.clientId, b.clientId]));
    // A tick one minute later still checks, inside the 5 minute window.
    clock += 60_000;
    await restarted.probe();
    expect(check).toHaveBeenCalledTimes(3);
    // A 429 backs the probe off like any check: no check before retryAt.
    fake.setDown(false);
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': '3600' } });
    clock += 60_000;
    await restarted.probe();
    await restarted.probe();
    const throttled = check.mock.calls.length;
    clock += 30 * 60_000;
    await restarted.probe();
    await restarted.probe();
    expect(check).toHaveBeenCalledTimes(throttled);
  });

  // After #22, finding 1: a check that throws something other than an outage leaves no cache entry behind.
  it('a tenant whose check throws an unexpected error does not hold the probe: the other is checked on the next tick', async () => {
    await tenant('a');
    await tenant('b');
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    const check = jest.spyOn(app.get(CentralAdminClient), 'check').mockRejectedValueOnce(new TypeError('unexpected'));
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fake.setDown(true);
    await restarted.probe();
    clock += LICENCE_CACHE_MS;
    await restarted.probe();
    const [first, second] = check.mock.calls.map((c) => c[0]);
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  // After #23, finding 4: probedAt keeps only tenants that still exist.
  it('the probe forgets a deleted tenant', async () => {
    const a = await tenant('a');
    const b = await tenant('b');
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    fake.setDown(true);
    await restarted.probe();
    await restarted.probe();
    const probedAt = (restarted as unknown as { probedAt: Map<string, number> }).probedAt;
    expect([...probedAt.keys()].sort()).toEqual([a.id, b.id].sort());
    await db.pool.query('DELETE FROM tenant WHERE id = $1', [a.id]);
    clock += LICENCE_CACHE_MS;
    await restarted.probe();
    expect([...probedAt.keys()]).toEqual([b.id]);
  });

  it('a tenant in its 429 backoff does not hold the probe away from another failing tenant', async () => {
    await tenant('a');
    await tenant('b');
    const restarted = new TenantLicenceService(app.get(DB), app.get(CentralAdminClient));
    restarted.now = () => clock;
    restarted.random = () => 0;
    const check = jest.spyOn(app.get(CentralAdminClient), 'check');
    // The first tick is throttled for an hour; the second, a second later, finds the other tenant unreachable.
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': '3600' } });
    await restarted.probe();
    fake.setRefusal(null);
    fake.setDown(true);
    clock += 1_000;
    await restarted.probe();
    const [throttledId, downId] = check.mock.calls.map((c) => c[0]);
    expect(downId).not.toBe(throttledId);
    // Five minutes on: the throttled tenant is the one checked longest ago, but the unreachable one is asked.
    clock += LICENCE_CACHE_MS;
    await restarted.probe();
    expect(check.mock.calls.map((c) => c[0])).toEqual([throttledId, downId, downId]);
  });

  it('a refused credential inside the startup grace is named on /health with 200', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} });
    await licence.modules(id);
    fake.setRefusal({ status: 403, code: 'forbidden_role' });
    clock += LICENCE_CACHE_MS;
    // A process that has just started (and is still in its grace) sees the refusal.
    licence.startedAt = clock;
    await licence.modules(id);
    await request(app.getHttpServer())
      .get('/health')
      .expect(200, { status: 'ok', adminPanel: { credential: 'refused', httpStatus: 403, code: 'forbidden_role' } });
    // Leave no refusal behind for the next test.
    fake.setRefusal(null);
    clock += LICENCE_CACHE_MS;
    await licence.modules(id);
  });

  it('401/403 is a refused credential, not an outage: one error log with the code, /health 503 until an answer comes back', async () => {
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
      .expect(503, { status: 'unavailable', reason: 'credential_refused', adminPanel: { credential: 'refused', httpStatus: 403, code: 'forbidden_role' } });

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
      .expect(503, { status: 'unavailable', reason: 'credential_refused', adminPanel: { credential: 'refused', httpStatus: 401, code: 'token_invalid' } });

    // Fixed: the next answer clears it.
    process.env.HUB_CENTRAL_ADMIN_TOKEN = HUB_TOKEN;
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(a.id)).toEqual(active);
    await request(server).get('/health').expect(200, { status: 'ok' });
  });
});
