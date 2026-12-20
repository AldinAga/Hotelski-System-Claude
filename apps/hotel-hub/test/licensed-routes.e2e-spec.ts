import { Controller, Get, type INestApplication } from '@nestjs/common';
import { createTestApp } from './app';

// The hub has no global licence guard like hotel-api's LicenceGuard: each route
// checks its module where the tenant becomes known (@TenantModule, or the
// service that finds the tenant by token, slug or host). So a new route must be
// classified here, by hand, with the gate it has; a route missing from GATES
// fails this spec. The gates themselves are proven by the specs named below.
// The WebSocket /v1/sync is not an Express route: the installation's
// credential (sync.e2e-spec.ts); it stores, it does not serve.

const GATES: Record<string, string> = {
  'GET /health': 'open: liveness only',
  'POST /v1/pair': 'one-time code + signed licence; grants no module (pairing.e2e-spec.ts)',
  // hotel.booking_engine: @TenantModule (tenant-licence.e2e-spec.ts, public-api.e2e-spec.ts).
  'GET /v1/public/:publicKey/config': 'module hotel.booking_engine',
  'GET /v1/public/:publicKey/availability': 'module hotel.booking_engine',
  'POST /v1/public/:publicKey/requests': 'module hotel.booking_engine',
  'OPTIONS /v1/public/:publicKey/config': 'CORS preflight, no data',
  'OPTIONS /v1/public/:publicKey/availability': 'CORS preflight, no data',
  'OPTIONS /v1/public/:publicKey/requests': 'CORS preflight, no data',
  // hotel.card_payments: PaymentsService.byToken (payments.e2e-spec.ts "bez hotel.card_payments").
  'GET /v1/payments/links/:token': 'module hotel.card_payments',
  'POST /v1/payments/links/:token/start': 'module hotel.card_payments',
  'POST /v1/payments/callback/:provider': "provider's signature; money already taken is recorded whatever the licence",
  'GET /v1/payments/mock/:ref': 'only with HUB_PAYMENT_PROVIDER=mock (404 otherwise)',
  'POST /v1/payments/mock/:ref': 'only with HUB_PAYMENT_PROVIDER=mock (404 otherwise)',
  // hotel.guest_portal: PortalService.find (portal.e2e-spec.ts "without hotel.guest_portal").
  'GET /v1/portal/:token': 'module hotel.guest_portal',
  'POST /v1/portal/:token/checkin': 'module hotel.guest_portal',
  // Uploads are stored for the credential's tenant; serving them needs hotel.website (below).
  'POST /v1/sync/blobs/missing': "installation's credential; stores, does not serve",
  'PUT /v1/sync/blobs/:sha256': "installation's credential; stores, does not serve",
  // hotel.website: SitesService.resolve and .media (sites.e2e-spec.ts).
  'GET /v1/sites/resolve': 'HUB_INTERNAL_TOKEN + module hotel.website (available)',
  'GET /v1/sites/media/:sha256': 'HUB_INTERNAL_TOKEN + module hotel.website',
  'GET /internal/tls/ask': 'verified domain only; issues no content',
};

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
});
