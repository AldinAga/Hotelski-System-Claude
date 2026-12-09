import { randomUUID } from 'node:crypto';
import { Controller, Get, type INestApplication, Req } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PG_POOL } from '../src/db/tokens';
import { DomainErrorFilter } from '../src/domain-error';
import { configureHttp, HTTP_OPTIONS } from '../src/http';
import { LICENCE_CACHE_MS, LICENCE_STALE_MS, TenantLicenceService } from '../src/licensing/tenant-licence.service';
import { TenantModule, tenantOf } from '../src/licensing/tenant-module.guard';
import { TenantsModule } from '../src/tenants/tenants.module';
import { createTestDb, type TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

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
    clock = Date.parse('2026-12-09T10:00:00Z');
    licence.now = () => clock;
  });

  async function tenant(slug: string, publicKey: string | null = null): Promise<{ id: string; clientId: string }> {
    const clientId = randomUUID();
    const { rows } = await db.pool.query('INSERT INTO tenant (client_id, slug, public_key) VALUES ($1, $2, $3) RETURNING id', [clientId, slug, publicKey]);
    return { id: rows[0].id, clientId };
  }

  it("asks for the tenant's client and maps the statuses: expired and suspended are suspended, error is no answer", async () => {
    const t = [await tenant('a'), await tenant('b'), await tenant('c'), await tenant('d'), await tenant('e')];
    fake.setAnswer(t[0].clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core', 'hotel.website'], limits: {} });
    fake.setAnswer(t[1].clientId, { status: 'expired', modules: [], limits: {} });
    fake.setAnswer(t[2].clientId, { status: 'suspended', modules: [], limits: {} });
    fake.setAnswer(t[3].clientId, { status: 'error', code: 'catalogue_drift' });
    // t[4] has no subscription: none.
    const before = fake.checks.length;
    const answers = [];
    for (const x of t) answers.push(await licence.modules(x.id));
    expect(answers).toEqual([
      { status: 'active', modules: ['hotel.core', 'hotel.website'] },
      { status: 'suspended', modules: [] },
      { status: 'suspended', modules: [] },
      { status: 'none', modules: [] },
      { status: 'none', modules: [] },
    ]);
    expect(fake.checks.slice(before)).toEqual(t.map((x) => ({ clientId: x.clientId })));
  });

  it('Admin Panel not answering: the last answer holds up to 24 h, then none; one attempt per 5 minutes', async () => {
    const { id, clientId } = await tenant('a');
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.booking_engine'], limits: {} });
    const active = { status: 'active', modules: ['hotel.booking_engine'] };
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

    clock = Date.parse('2026-12-09T10:00:00Z') + LICENCE_STALE_MS - 1;
    expect(await licence.modules(id)).toEqual(active);
    clock += 1 + LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual({ status: 'none', modules: [] });

    fake.setDown(false);
    clock += LICENCE_CACHE_MS;
    expect(await licence.modules(id)).toEqual(active);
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
});
