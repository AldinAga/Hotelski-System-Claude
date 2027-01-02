import { randomBytes } from 'node:crypto';
import { Controller, Get, Post, type INestApplication, type Type } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { DomainErrorFilter } from '../src/common/domain-error';
import { PG_POOL } from '../src/db/tokens';
import { ActivationService } from '../src/licensing/activation.service';
import { CentralAdminClient } from '../src/licensing/central-admin.client';
import { LicenceService } from '../src/licensing/licence.service';
import { LicensedAction, Unlicensed } from '../src/licensing/licensed-action';
import { LICENSING_CONFIG, parseRootKeySet, type LicensingConfig } from '../src/licensing/licensing.config';
import { SecretBox } from '../src/licensing/secret-box';
import { createTestDb, type TestDb } from './db';
import { startFakeCentralAdmin, type FakeCentralAdmin } from './fake-central-admin';
import { seedUser, sessionCookieFor } from './auth-helpers';
import { discoverRoutes, expressRouteCount } from './routes';

const DAY_MS = 86_400_000;

// Test-only stand-in for the reservation routes, which do not exist yet in 1a.
@Controller('test-reservations')
class TestReservationsController {
  @Get()
  @LicensedAction('hotel.core', 'reservation.view')
  list(): { ok: true } {
    return { ok: true };
  }

  @Post()
  @LicensedAction('hotel.core', 'reservation.create')
  create(): { created: true } {
    return { created: true };
  }

  // A view action (in SAFE_MODE_ALLOWED) of an add-on the fake's default licence (hotel.core only) lacks.
  @Get('channels')
  @LicensedAction('hotel.channels', 'reservation.view')
  channels(): { ok: true } {
    return { ok: true };
  }
}

// Positive control for the @Unlicensed pin: a handler opened inside a licensed controller.
@Controller('unlicensed-probe')
@LicensedAction('hotel.core', 'reservation.view')
class UnlicensedProbeController {
  @Get()
  @Unlicensed()
  open(): string {
    return 'x';
  }

  @Get('licensed')
  licensed(): string {
    return 'y';
  }
}

// Positive control for the scan: a controller someone forgot to annotate.
@Controller('forgotten')
class ForgottenController {
  @Get()
  find(): string {
    return 'x';
  }
}

// Each app gets its own pool on the worker's test database: closing the app
// ends its pool (DatabaseModule), which must not end the spec's own.
async function boot(config: LicensingConfig, controllers: Type[] = []): Promise<INestApplication> {
  const appDb = await createTestDb();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, DiscoveryModule],
    controllers,
  })
    .overrideProvider(PG_POOL)
    .useValue(appDb.pool)
    .overrideProvider(LICENSING_CONFIG)
    .useValue(config)
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalFilters(new DomainErrorFilter());
  await app.init();
  return app;
}

describe('licensed routes (e2e)', () => {
  let t: TestDb;
  let fake: FakeCentralAdmin;
  let clock: Date;
  let config: LicensingConfig;

  beforeAll(async () => {
    t = await createTestDb();
    fake = await startFakeCentralAdmin();
  });
  beforeEach(async () => {
    await t.truncate();
    clock = new Date();
    config = {
      client: new CentralAdminClient({ baseUrl: fake.url, allowHttp: true }),
      rootKeySet: parseRootKeySet(JSON.stringify(fake.rootKeySet)),
      secretBox: new SecretBox(randomBytes(32)),
      now: () => clock,
    };
  });
  afterAll(async () => {
    await fake.close();
    await t.close();
  });

  describe('every route is annotated', () => {
    it('the application: every route has @LicensedAction or @Unlicensed', async () => {
      const app = await boot(config);
      try {
        const routes = discoverRoutes(app);
        expect(routes.filter((r) => !r.annotated).map((r) => r.route)).toEqual([]);
        // Not vacuous: /health and /licence at least, and discovery saw every
        // route Express serves.
        expect(routes.length).toBeGreaterThanOrEqual(2);
        expect(routes.map((r) => r.route)).toEqual(
          expect.arrayContaining([expect.stringMatching(/^GET \/health /), expect.stringMatching(/^GET \/licence /)]),
        );
        expect(routes).toHaveLength(expressRouteCount(app));
      } finally {
        await app.close();
      }
    });

    it('phase 4i: every /ical/* route is classified, on hotel.channels, with exactly the planned action', async () => {
      const app = await boot(config);
      try {
        const ical = discoverRoutes(app)
          .filter((r) => r.path.startsWith('/ical/'))
          .map((r) => `${r.method} ${r.path} ${r.annotated ? `${r.module}:${r.action}` : 'UNCLASSIFIED'}`)
          .sort();
        expect(ical).toEqual(
          [
            'DELETE /ical/feeds/:id hotel.channels:ical.manage',
            'GET /ical/conflicts hotel.channels:ical.view',
            'GET /ical/feeds hotel.channels:ical.view',
            'PATCH /ical/feeds/:id hotel.channels:ical.manage',
            'POST /ical/conflicts/:id/resolve hotel.channels:ical.convert',
            'POST /ical/events/:feedId/:key/convert hotel.channels:ical.convert',
            'POST /ical/feeds hotel.channels:ical.manage',
            'POST /ical/feeds/:id/refresh hotel.channels:ical.refresh',
            'POST /ical/feeds/:id/rotate hotel.channels:ical.manage',
          ].sort(),
        );
      } finally {
        await app.close();
      }
    });

    // Mutation: remove @LicensedAction from one of these handlers (or change its module or action) and the list below fails;
    // remove @Roles from a controller and the housekeeping check fails.
    it('reception: exactly the routes of this plan, with the module and action, closed to housekeeping and to a licence not activated', async () => {
      const app = await boot(config);
      try {
        const planned = [
          'GET /front-desk/board hotel.core:reservation.view',
          'GET /stays/:id/change-dates-preview hotel.core:reservation.update',
          'POST /stays/:id/change-dates hotel.core:reservation.update',
          'POST /stays/:id/move-unit hotel.core:reservation.update',
          // e-Turista (Task 9)
          'GET /eturista/queue hotel.eturista:eturista.view',
          'GET /eturista/export hotel.eturista:eturista.export',
          'POST /eturista/check-in/:stayGuestId hotel.eturista:eturista.check_in',
          'POST /eturista/check-out/:stayGuestId hotel.eturista:eturista.check_out',
        ];
        const plannedPaths = planned.map((p) => p.split(' ').slice(0, 2).join(' '));
        const found = discoverRoutes(app)
          .filter((r) => plannedPaths.includes(`${r.method} ${r.path}`))
          .map((r) => `${r.method} ${r.path} ${r.annotated ? `${r.module}:${r.action}` : 'UNCLASSIFIED'}`)
          .sort();
        expect(found).toEqual([...planned].sort());

        const server = app.getHttpServer();
        const id = '00000000-0000-4000-8000-000000000000';
        const call = (line: string, cookie: string) => {
          const [method, path] = line.split(' ');
          const verb = method.toLowerCase() as 'get' | 'post';
          const req = request(server)[verb](path.replace(':id', id)).set('Cookie', cookie);
          return verb === 'post' ? req.send({}) : req;
        };
        const receptionist = await sessionCookieFor(app, (await seedUser(t, 'receptionist')).id);
        const housekeeping = await sessionCookieFor(app, (await seedUser(t, 'housekeeping')).id);

        // No licence activated: the front desk is refused by the licence, not by a missing route.
        await app.get(LicenceService).reload();
        for (const line of plannedPaths) {
          const res = await call(line, receptionist);
          expect([line, res.status, res.body.code]).toEqual([line, 403, 'not_activated']);
        }

        await app.get(ActivationService).activate(fake.issueCode({ licence: { modules: ['hotel.core', 'hotel.eturista'] } }));
        await app.get(LicenceService).reload();
        for (const line of plannedPaths) {
          const denied = await call(line, housekeeping);
          expect([line, denied.status, denied.body.code]).toEqual([line, 403, 'forbidden_role']);
          // Positive control: the same request as a receptionist gets past both guards (whatever the handler then says).
          const allowed = await call(line, receptionist);
          expect([line, allowed.status === 403]).toEqual([line, false]);
        }
      } finally {
        await app.close();
      }
    });

    it('positive control: a controller without an annotation is reported', async () => {
      const app = await boot(config, [ForgottenController]);
      try {
        const offenders = discoverRoutes(app).filter((r) => !r.annotated).map((r) => r.route);
        expect(offenders).toEqual(['GET /forgotten (ForgottenController.find)']);
        // And the guard refuses it at runtime as well.
        const user = await seedUser(t, 'receptionist');
        const res = await request(app.getHttpServer())
          .get('/forgotten')
          .set('Cookie', await sessionCookieFor(app, user.id));
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('route_not_classified');
      } finally {
        await app.close();
      }
    });

    // @Unlicensed skips the licence entirely, so a new one is a hole the "annotated" scan cannot see.
    // The list is the spec's (section 7: health, licence status, sign-in, first-run setup), stated here, plus the
    // licence screen (GET /licence/details): it must answer when the licence is expired or invalid, that is when
    // it is needed. It is owner and manager only and carries licence status, counts and the announced update,
    // no guest or user data (licence-details.ts).
    it('only health, the licence status and details, sign-in and first-run setup are @Unlicensed', async () => {
      const app = await boot(config, [UnlicensedProbeController]);
      try {
        const open = discoverRoutes(app).filter((r) => r.unlicensed);
        // Exact: a new open route, also one added to these same controllers, fails here.
        // The probe's line is the positive control and pins the guard's order (the handler's
        // @Unlicensed wins over its controller's @LicensedAction; its 'licensed' sibling is absent).
        expect(open.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
          [
            'GET /health',
            'GET /licence',
            'GET /licence/details',
            'GET /auth/config',
            'POST /auth/login',
            'POST /auth/logout',
            'GET /auth/me',
            'GET /setup/status',
            'POST /setup/activate',
            'POST /setup/owner',
            'POST /setup/confirm',
            'GET /unlicensed-probe',
          ].sort(),
        );
        await app.get(LicenceService).reload();
        const res = await request(app.getHttpServer()).get('/unlicensed-probe/licensed').set('Cookie', await sessionCookieFor(app, (await seedUser(t, 'receptionist')).id));
        expect([res.status, res.body.code]).toEqual([403, 'not_activated']);
      } finally {
        await app.close();
      }
    });
  });

  describe('the global guard', () => {
    let app: INestApplication;
    let cookie: string;
    // Every request is signed in, so what refuses is the licence, not AuthGuard.
    const get = (path: string) => request(app.getHttpServer()).get(path).set('Cookie', cookie);
    const post = (path: string) => request(app.getHttpServer()).post(path).set('Cookie', cookie);
    beforeEach(async () => {
      app = await boot(config, [TestReservationsController]);
      cookie = await sessionCookieFor(app, (await seedUser(t, 'receptionist')).id);
    });
    afterEach(async () => {
      await app.close();
    });

    async function activateSafeMode(): Promise<void> {
      await app.get(ActivationService).activate(fake.issueCode({ licence: { expiry_mode: 'safe_mode' } }));
      await app.get(LicenceService).reload();
    }

    it('not activated: licensed routes 403 not_activated; /health and /licence answer', async () => {
      await app.get(LicenceService).reload();
      const res = await get('/test-reservations');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('not_activated');
      expect((await request(app.getHttpServer()).get('/health')).status).toBe(200);
      const licence = await get('/licence');
      expect(licence.status).toBe(200);
      expect(licence.body).toMatchObject({ activated: false, state: 'NOT_ACTIVATED' });
    });

    it('VALID: reservation.view and reservation.create pass', async () => {
      await activateSafeMode();
      expect((await get('/test-reservations')).status).toBe(200);
      expect((await post('/test-reservations')).status).toBe(201);
    });

    it('reservation.create in safe mode: 403 safe_mode_blocked; reservation.view still works', async () => {
      await activateSafeMode();
      clock = new Date(clock.getTime() + 40 * DAY_MS); // past grace_until (issue + 37 days)
      const create = await post('/test-reservations');
      expect(create.status).toBe(403);
      expect(create.body).toMatchObject({ code: 'safe_mode_blocked' });

      expect((await get('/test-reservations')).status).toBe(200);
      expect((await get('/licence')).body).toMatchObject({ state: 'EXPIRED' });
    });

    it('GRACE (past valid_until, before grace_until): changes still pass', async () => {
      await activateSafeMode();
      clock = new Date(clock.getTime() + 33 * DAY_MS); // valid_until is issue + 30 days, grace_until + 37
      expect((await get('/licence')).body).toMatchObject({ state: 'GRACE' });
      expect((await post('/test-reservations')).status).toBe(201);
      expect((await get('/test-reservations')).status).toBe(200);
    });

    it('hard_lock past grace_until: views and changes are 403 expired_hard_lock; /health and /licence still answer', async () => {
      // The fake's default licence is expiry_mode hard_lock.
      await app.get(ActivationService).activate(fake.issueCode());
      await app.get(LicenceService).reload();
      expect((await get('/test-reservations')).status).toBe(200);
      clock = new Date(clock.getTime() + 40 * DAY_MS);
      for (const res of [await get('/test-reservations'), await post('/test-reservations')]) {
        expect([res.status, res.body.code]).toEqual([403, 'expired_hard_lock']);
      }
      expect((await request(app.getHttpServer()).get('/health')).status).toBe(200);
      const licence = await get('/licence');
      expect([licence.status, licence.body.state]).toEqual([200, 'EXPIRED']);
    });

    it('a module the signed licence does not list: 403 module_not_licensed with a Serbian message and the module', async () => {
      await activateSafeMode(); // modules: hotel.core only
      const res = await get('/test-reservations/channels');
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        code: 'module_not_licensed',
        message: 'Ovaj modul nije uključen u licencu.',
        details: { module: 'hotel.channels', action: 'reservation.view' },
      });
      // Positive control on the same app: the licensed module's route passes.
      expect((await get('/test-reservations')).status).toBe(200);
    });

    it('the same route passes once the signed licence lists the module', async () => {
      await app.get(ActivationService).activate(fake.issueCode({ licence: { modules: ['hotel.core', 'hotel.channels'] } }));
      await app.get(LicenceService).reload();
      expect((await get('/test-reservations/channels')).status).toBe(200);
    });

    it('GET /licence returns the snapshot without signature or keys', async () => {
      await activateSafeMode();
      const res = await get('/licence');
      expect(res.status).toBe(200);
      expect(res.body).toEqual(app.get(LicenceService).snapshot());
      expect(Object.keys(res.body).sort()).toEqual([
        'activated',
        'daysLeft',
        'expiryMode',
        'expiryWarning',
        'graceUntil',
        'limits',
        'modules',
        'state',
        'subscriptionStatus',
        'validUntil',
      ]);
      const text = JSON.stringify(res.body);
      for (const secret of ['signature', 'public_key', 'key_id', 'installation_id', 'k2']) {
        expect(text).not.toContain(secret);
      }
    });
  });
});
