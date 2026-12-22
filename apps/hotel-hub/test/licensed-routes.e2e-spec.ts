import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { LICENCE_CACHE_MS, TenantLicenceService } from '../src/licensing/tenant-licence.service';
import { SyncService } from '../src/sync/sync.service';
import { TenantsService } from '../src/tenants/tenants.service';
import { createTestApp } from './app';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// The hub has no global licence guard like hotel-api's LicenceGuard: each route
// checks its module where the tenant becomes known (@TenantModule, or the
// service that finds the tenant by token, slug or host). So a new route must be
// classified here, by hand, with the gate it has; a route missing from GATES
// fails this spec. The gates themselves are proven by the specs named below.
// The WebSocket /v1/sync is not an Express route, so GATES cannot see it: the
// installation's credential plus an active licence, proven in
// sync-licence.e2e-spec.ts (403 at the upgrade, close 4403 when it lapses).

// Owner ruling 2026-12-22 ("Čitanje ostaje"): after a REAL expiry (a signed `expired`) the public site and the
// guest's view of what exists stay readable; everything new or changing is locked. Suspended and none lock all.
// Every route carries one access:
//   read  - works for an expired tenant that had the module (TenantModule(..., 'read') or grants(..., 'read'));
//   write - needs an active licence (a route with no mark is a write: fail-closed);
//   open  - no licence gate at all, by design (the reason is in `gate`).
// The booking engine's GETs are 'write': they exist only to book a new stay.
type Access = 'read' | 'write' | 'open';
const g = (access: Access, gate: string) => ({ access, gate });

const GATES: Record<string, { access: Access; gate: string }> = {
  'GET /health': g('open', 'open: liveness only'),
  'POST /v1/pair': g('open', 'one-time code + signed licence; grants no module (pairing.e2e-spec.ts)'),
  // hotel.booking_engine: @TenantModule, unmarked (tenant-licence.e2e-spec.ts, public-api.e2e-spec.ts).
  'GET /v1/public/:publicKey/config': g('write', 'module hotel.booking_engine'),
  'GET /v1/public/:publicKey/availability': g('write', 'module hotel.booking_engine'),
  'POST /v1/public/:publicKey/requests': g('write', 'module hotel.booking_engine'),
  'OPTIONS /v1/public/:publicKey/config': g('open', 'CORS preflight, no data'),
  'OPTIONS /v1/public/:publicKey/availability': g('open', 'CORS preflight, no data'),
  'OPTIONS /v1/public/:publicKey/requests': g('open', 'CORS preflight, no data'),
  // hotel.card_payments: PaymentsService.byToken (payments.e2e-spec.ts "bez hotel.card_payments").
  'GET /v1/payments/links/:token': g('read', 'module hotel.card_payments'),
  'POST /v1/payments/links/:token/start': g('write', 'module hotel.card_payments'),
  'POST /v1/payments/callback/:provider': g('open', "provider's signature; money already taken is recorded whatever the licence (payments.e2e-spec.ts)"),
  'GET /v1/payments/mock/:ref': g('open', 'only with HUB_PAYMENT_PROVIDER=mock (404 otherwise)'),
  'POST /v1/payments/mock/:ref': g('open', 'only with HUB_PAYMENT_PROVIDER=mock (404 otherwise)'),
  // hotel.guest_portal: PortalService.find (portal.e2e-spec.ts "without hotel.guest_portal").
  'GET /v1/portal/:token': g('read', 'module hotel.guest_portal'),
  'POST /v1/portal/:token/checkin': g('write', 'module hotel.guest_portal'),
  // Uploads are stored for the credential's tenant and need an active licence (any module; blobs-licence.e2e-spec.ts);
  // serving them needs hotel.website (below). Not "module hotel.x": no single add-on is asked, so no PROBES entry.
  'POST /v1/sync/blobs/missing': g('write', "installation's credential + active licence; stores, does not serve"),
  'PUT /v1/sync/blobs/:sha256': g('write', "installation's credential + active licence; stores, does not serve"),
  // hotel.website: SitesService.resolve and .media (sites.e2e-spec.ts).
  'GET /v1/sites/resolve': g('read', 'HUB_INTERNAL_TOKEN + module hotel.website (available)'),
  'GET /v1/sites/media/:sha256': g('read', 'HUB_INTERNAL_TOKEN + module hotel.website'),
  'GET /internal/tls/ask': g('open', 'verified domain only; issues no content'),
};

const ACCESSES: readonly string[] = ['read', 'write', 'open'];
/** Routes whose entry has no valid access: a new route must say read, write or open. */
const unmarked = (gates: Record<string, { access?: string }>) => Object.keys(gates).filter((r) => !ACCESSES.includes(gates[r].access ?? ''));

/** Every "METHOD /path" Express serves, read from its router (not from Nest's metadata). */
function expressRoutes(app: INestApplication): string[] {
  const instance = app.getHttpAdapter().getInstance() as {
    _router: { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> };
  };
  return instance._router.stack.flatMap((layer) =>
    layer.route ? Object.keys(layer.route.methods).filter((m) => layer.route!.methods[m]).map((m) => `${m.toUpperCase()} ${layer.route!.path}`) : [],
  );
}

// Positive control: a route someone added without classifying it.
@Controller('v1/forgotten')
class ForgottenController {
  @Get()
  find(): string {
    return 'x';
  }
}

describe('hub routes and their licence gates', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('every route the hub serves is classified in GATES, and every entry is still served', async () => {
    ({ app } = await createTestApp());
    const served = expressRoutes(app);
    expect(served.filter((r) => !(r in GATES))).toEqual([]);
    expect(Object.keys(GATES).filter((r) => !served.includes(r))).toEqual([]);
    // Not vacuous: the router was really read.
    expect(served.length).toBeGreaterThanOrEqual(Object.keys(GATES).length);
  });

  it('positive control: an unclassified route is reported', async () => {
    ({ app } = await createTestApp({ controllers: [ForgottenController] }));
    expect(expressRoutes(app).filter((r) => !(r in GATES))).toEqual(['GET /v1/forgotten']);
  });

  it('every entry is read, write or open, and a route without one is reported', () => {
    expect(unmarked(GATES)).toEqual([]);
    // Not vacuous: the three kinds are all in use, and the check does catch an entry without an access or with a typo.
    expect(new Set(Object.values(GATES).map((e) => e.access))).toEqual(new Set(['read', 'write', 'open']));
    expect(unmarked({ 'GET /v1/new': { access: undefined }, 'GET /v1/typo': { access: 'readonly' }, 'GET /v1/ok': { access: 'write' } })).toEqual(['GET /v1/new', 'GET /v1/typo']);
  });
});

// The table above only names a gate. Here every module route is asked for real,
// for tenants that differ only in their Admin Panel answer: per add-on one tenant
// with hotel.core and that add-on alone, and U with hotel.core only. Each route is
// served to the tenant of the module its GATES entry names, so a route that asks
// for another module (or for two) refuses it and the "served" line fails; removing
// @TenantModule or a service's module check makes U's answer look served, and the
// "refused" line fails.

const INTERNAL = 'internal-token-for-the-gates-spec-0123456789';
const HUB_ADDONS = ['hotel.booking_engine', 'hotel.website', 'hotel.guest_portal', 'hotel.card_payments'];
/** The one module a route's GATES entry names. */
const moduleOf = (route: string) => /module (hotel\.[a-z_]+)/.exec(GATES[route].gate)![1];
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('gates')]);
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

/** What one tenant hands out: the public key, the site slug, a portal token, a payment link token. */
interface Keys {
  clientId: string;
  /** The installation's bearer credential (blobs). */
  credential: string;
  publicKey: string;
  slug: string;
  portalToken: string;
  payToken: string;
}

interface Probe {
  call(http: () => ReturnType<typeof request>, k: Keys): request.Test;
  /** U's answer: the module's refusal. */
  refused(res: request.Response): void;
  /** L's answer: past the module check (any answer but the refusal). */
  served(res: request.Response): void;
}

const notLicensed = (res: request.Response) => expect([res.status, res.body.code]).toEqual([403, 'module_not_licensed']);
const notFound = (res: request.Response) => expect([res.status, res.body.code]).toEqual([404, 'not_found']);
/** L's exact answer past the module check: the status and, for an error, its code. */
const answers = (status: number, code?: string) => (res: request.Response) =>
  expect([res.status, code === undefined ? undefined : res.body.code]).toEqual([status, code]);
const internal = (t: request.Test) => t.set('authorization', `Bearer ${INTERNAL}`);

const PROBES: Record<string, Probe> = {
  'GET /v1/public/:publicKey/config': {
    call: (http, k) => http().get(`/v1/public/${k.publicKey}/config`),
    refused: notLicensed,
    served: answers(200),
  },
  // No dates and an empty body: past the module check, the first validation answers.
  'GET /v1/public/:publicKey/availability': {
    call: (http, k) => http().get(`/v1/public/${k.publicKey}/availability`),
    refused: notLicensed,
    served: answers(422, 'validation_failed'),
  },
  'POST /v1/public/:publicKey/requests': {
    call: (http, k) => http().post(`/v1/public/${k.publicKey}/requests`).send({}),
    refused: notLicensed,
    served: answers(422, 'validation_failed'),
  },
  'GET /v1/payments/links/:token': {
    call: (http, k) => http().get(`/v1/payments/links/${k.payToken}`),
    refused: notFound,
    served: answers(200),
  },
  // This spec runs without HUB_PAYMENT_PROVIDER: the link is found, then there is no provider.
  'POST /v1/payments/links/:token/start': {
    call: (http, k) => http().post(`/v1/payments/links/${k.payToken}/start`).send({}),
    refused: notFound,
    served: answers(503, 'payments_unavailable'),
  },
  'GET /v1/portal/:token': {
    call: (http, k) => http().get(`/v1/portal/${k.portalToken}`),
    refused: notFound,
    served: answers(200),
  },
  // find() runs before the body is read, so an empty body is 422 only past the module check.
  'POST /v1/portal/:token/checkin': {
    call: (http, k) => http().post(`/v1/portal/${k.portalToken}/checkin`).send({}),
    refused: notFound,
    served: answers(422, 'validation_failed'),
  },
  'GET /v1/sites/resolve': {
    call: (http, k) => internal(http().get(`/v1/sites/resolve?slug=${k.slug}`)),
    refused: (res) => expect([res.status, res.body.available]).toEqual([200, false]),
    served: (res) => expect([res.status, res.body.available]).toEqual([200, true]),
  },
  'GET /v1/sites/media/:sha256': {
    call: (http, k) => internal(http().get(`/v1/sites/media/${sha(PNG)}?slug=${k.slug}`)),
    refused: notFound,
    served: answers(200),
  },
};

// Routes whose gate is the credential and an active licence, not one module (every one a write).
const bearer = (t: request.Test, k: Keys) => t.set('authorization', `Bearer ${k.credential}`);
const BLOB_PROBES: Record<string, Probe> = {
  'POST /v1/sync/blobs/missing': {
    call: (http, k) => bearer(http().post('/v1/sync/blobs/missing'), k).send({ hashes: [sha(PNG)] }),
    refused: notLicensed,
    served: answers(200),
  },
  'PUT /v1/sync/blobs/:sha256': {
    call: (http, k) => bearer(http().put(`/v1/sync/blobs/${sha(PNG)}`), k).set('content-type', 'image/png').send(PNG),
    refused: notLicensed,
    served: answers(204),
  },
};
const ALL_PROBES: Record<string, Probe> = { ...PROBES, ...BLOB_PROBES };

describe('hub module routes refuse a tenant without the module', () => {
  let app: INestApplication;
  let fake: FakeCentralAdmin;
  let mediaDir: string;
  const ENV = ['HUB_ROOT_KEYSET', 'HUB_CENTRAL_ADMIN_URL', 'HUB_CENTRAL_ADMIN_TOKEN', 'HUB_MEDIA_DIR', 'HUB_INTERNAL_TOKEN'];
  /** Per add-on, the tenant that has hotel.core and that add-on only. */
  const licensed = new Map<string, Keys>();
  let unlicensed: Keys;

  async function tenant(slug: string, modules: string[]): Promise<Keys> {
    const clientId = randomUUID();
    const tenants = app.get(TenantsService);
    const { tenantId, code } = await tenants.create(clientId, slug);
    const { credential } = await tenants.pair({ code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain });
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules, limits: {} });
    const keys: Keys = {
      clientId,
      credential,
      publicKey: `pk_${slug.replace(/-/g, '_')}_000001`,
      slug,
      portalToken: randomBytes(32).toString('base64url'),
      payToken: randomBytes(32).toString('base64url'),
    };
    const sync = app.get(SyncService);
    const send = async (type: string, payload: unknown) => {
      const id = randomUUID();
      expect(await sync.receive(tenantId, JSON.stringify({ id, type, at: new Date().toISOString(), payload }))).toEqual({ type: 'ack', id });
    };
    // The public key and the booking settings, as the installation sends them (config needs the settings row).
    await send('settings.public', {
      publicKey: keys.publicKey,
      allowedOrigins: [],
      languages: ['sr', 'en'],
      requestReplyHours: 2,
      maxGuests: 4,
      domain: null,
      unitTypes: [{ id: randomUUID(), name: { sr: 'Dvokrevetna soba', en: 'Double room' }, capacity: 2 }],
    });
    const day = (days: number) => future(days).slice(0, 10);
    await send('portal.invite', {
      portalId: randomUUID(),
      tokenHash: sha(keys.portalToken),
      reservationNumber: 'R-2026-000001',
      arrival: day(3),
      departure: day(5),
      guestCount: 2,
      guide: { sr: 'Vodič.', en: 'Guide.' },
      houseRules: { sr: 'Red.', en: 'Rules.' },
      expiresAt: future(6),
    });
    await send('card_link.create', {
      linkId: randomUUID(),
      tokenHash: sha(keys.payToken),
      reservationNumber: 'R-2026-000001',
      amountMinor: 1_000_000,
      currency: 'RSD',
      expiresAt: future(2),
      language: 'sr',
    });
    const up = await request(app.getHttpServer())
      .put(`/v1/sync/blobs/${sha(PNG)}`)
      .set('authorization', `Bearer ${credential}`)
      .set('content-type', 'image/png')
      .send(PNG);
    expect(up.status).toBe(204);
    return keys;
  }

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    mediaDir = await mkdtemp(join(tmpdir(), 'hub-gates-'));
    Object.assign(process.env, {
      HUB_ROOT_KEYSET: JSON.stringify(fake.rootKeySet),
      HUB_CENTRAL_ADMIN_URL: fake.url,
      HUB_CENTRAL_ADMIN_TOKEN: HUB_TOKEN,
      HUB_MEDIA_DIR: mediaDir,
      HUB_INTERNAL_TOKEN: INTERNAL,
    });
    // The start probe expects no payment provider (503); another spec's setting must not leak in.
    delete process.env.HUB_PAYMENT_PROVIDER;
    const t = await createTestApp();
    app = t.app;
    await t.testDb!.truncate();
    for (const m of HUB_ADDONS) licensed.set(m, await tenant(`gates-${m.slice('hotel.'.length).replace(/_/g, '-')}`, ['hotel.core', m]));
    unlicensed = await tenant('gates-u', ['hotel.core']);
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    await rm(mediaDir, { recursive: true, force: true });
    for (const k of ENV) delete process.env[k];
  });

  it('every route whose gate names a module has a probe, and no probe is for a route outside GATES', () => {
    const moduleRoutes = Object.entries(GATES).filter(([, e]) => /module hotel\./.test(e.gate)).map(([route]) => route);
    expect(moduleRoutes.sort()).toEqual(Object.keys(PROBES).sort());
    expect(moduleRoutes.length).toBeGreaterThanOrEqual(9);
    // Every module a gate names has its single-add-on tenant, and every add-on is some route's gate.
    expect([...new Set(moduleRoutes.map(moduleOf))].sort()).toEqual([...HUB_ADDONS].sort());
  });

  it.each(Object.keys(PROBES))('%s: the tenant with only its module is served, the one without is refused', async (route) => {
    const probe = PROBES[route];
    const http = () => request(app.getHttpServer());
    probe.served(await probe.call(http, licensed.get(moduleOf(route))!));
    probe.refused(await probe.call(http, unlicensed));
  });

  it('the blob routes are served to an active tenant', async () => {
    for (const probe of Object.values(BLOB_PROBES)) probe.served(await probe.call(() => request(app.getHttpServer()), licensed.get('hotel.website')!));
  });

  it('every read and write route of GATES has a probe, and no open route has one', () => {
    const gated = Object.entries(GATES).filter(([, e]) => e.access !== 'open').map(([route]) => route);
    expect(Object.keys(ALL_PROBES).sort()).toEqual(gated.sort());
    expect(gated.length).toBeGreaterThanOrEqual(11);
  });

  it('while the licence is active the payment page and the portal guide carry no licence field (control for the expired signal)', async () => {
    const pay = await request(app.getHttpServer()).get(`/v1/payments/links/${licensed.get('hotel.card_payments')!.payToken}`).expect(200);
    const portal = await request(app.getHttpServer()).get(`/v1/portal/${licensed.get('hotel.guest_portal')!.portalToken}`).expect(200);
    expect([pay.body.licence, portal.body.licence]).toEqual([undefined, undefined]);
  });

  // The licence ends for every tenant at once, as the Admin Panel would say it (signed). The hub's clock is moved past
  // the cache each time, so the new answer is the one asked for. Every route of GATES that has a gate is called, so a
  // write that is marked or coded as a read (or not marked at all and read as one) is a failing line below.
  describe('as the licence ends', () => {
    let clock: number;
    let licence: TenantLicenceService;
    const http = () => request(app.getHttpServer());
    const routesOf = (access: Access) => Object.entries(GATES).filter(([, e]) => e.access === access).map(([route]) => route);
    const tenantFor = (route: string) => (route in BLOB_PROBES ? licensed.get('hotel.website')! : licensed.get(moduleOf(route))!);
    const ended = { currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' };

    async function allBecome(answer: Record<string, unknown>) {
      for (const k of [...licensed.values(), unlicensed]) fake.setAnswer(k.clientId, answer);
      // A later signed time than the active answers (and than the previous step).
      await new Promise((r) => setTimeout(r, 5));
      clock += LICENCE_CACHE_MS + 1_000;
    }

    beforeAll(() => {
      licence = app.get(TenantLicenceService);
      clock = Date.now();
      licence.now = () => clock;
    });
    afterAll(() => {
      licence.now = Date.now;
    });

    describe('a real expiry (signed expired)', () => {
      beforeAll(() => allBecome({ status: 'expired', modules: [], limits: {}, ...ended }));

      it.each(routesOf('read'))('%s (read): the tenant that had the module is still served, the one that did not is refused', async (route) => {
        const probe = ALL_PROBES[route];
        probe.served(await probe.call(http, tenantFor(route)));
        probe.refused(await probe.call(http, unlicensed));
      });

      // The guest holds a valid link or token, so after a real expiry these two say why (403) instead of "not found".
      const EXPIRY_SAYS_WHY = ['POST /v1/payments/links/:token/start', 'POST /v1/portal/:token/checkin'];

      it.each(routesOf('write'))('%s (write): refused even for the tenant that had the module', async (route) => {
        const res = await ALL_PROBES[route].call(http, tenantFor(route));
        (EXPIRY_SAYS_WHY.includes(route) ? notLicensed : ALL_PROBES[route].refused)(res);
      });

      it('the two guest routes that say why still answer the tenant without the module with the one 404', async () => {
        for (const route of EXPIRY_SAYS_WHY) notFound(await ALL_PROBES[route].call(http, unlicensed));
      });

      it('the payment page and the portal guide stay readable and say the licence is expired', async () => {
        const pay = await http().get(`/v1/payments/links/${licensed.get('hotel.card_payments')!.payToken}`).expect(200);
        const portal = await http().get(`/v1/portal/${licensed.get('hotel.guest_portal')!.portalToken}`).expect(200);
        expect([pay.body.licence, portal.body.licence]).toEqual(['expired', 'expired']);
      });
    });

    describe.each([
      ['suspended', { status: 'suspended', modules: [], limits: {} }],
      ['none', { status: 'none', modules: [], limits: {} }],
    ])('%s', (_name, answer) => {
      beforeAll(() => allBecome(answer));

      it.each([...routesOf('read'), ...routesOf('write')])('%s: refused, reads too', async (route) => {
        ALL_PROBES[route].refused(await ALL_PROBES[route].call(http, tenantFor(route)));
      });
    });
  });
});
