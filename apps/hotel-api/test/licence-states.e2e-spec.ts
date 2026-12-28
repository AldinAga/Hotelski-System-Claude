import request from 'supertest';
import { SAFE_MODE_ALLOWED, SUSPENDED_IN_HOUSE_READ, SUSPENDED_STILL_ALLOWED } from '../src/licensing/safe-mode';
import { LicenceService } from '../src/licensing/licence.service';
import { LICENSING_CONFIG } from '../src/licensing/licensing.config';
import { sessionCookieFor } from './auth-helpers';
import { startFrontDesk, type FrontDesk } from './front-desk';
import { discoverRoutes, type RouteInfo } from './routes';

// Every route of the application against every licence state. The expectation is the table below, written by
// hand from the rules (SPEC section 7 and safe-mode.ts); the routes and their annotations are read from the
// running app and compared with it, so a route without a row, or a row without a route, fails the first tests.
//
// Classes: O = open (@Unlicensed, answers in every state); S = still works after the licence expired in
// safe_mode (reading, check-out, payments and documents, closing the day); B = blocked once expired
// (everything else). The guard answers with 403 and a code (not 402): safe_mode_blocked, expired_hard_lock,
// invalid_license, not_activated.
// Under a suspension or a revocation the S routes whose action is in SUSPENDED_STILL_ALLOWED answer as H (wantFor):
// check-out, payments and refunds, documents, the close, and since 2026-12-28 GET /business-day (business_day.status,
// the open day the close sends). GET /business-days and /business-days/:day (business_day.view) stay locked.
// POST /folio-lines/:id/reverse (folio.line.reverse) is S and H since 2026-12-28: the guard lets it through for the storno
// of a training line; the service refuses a real line with the code of folio.correct (an empty body here is 422 before
// that, so this table only shows the guard; training-mode.e2e-spec.ts has the real and the training line).
type RouteClass = 'O' | 'S' | 'B';

const TABLE_TEXT = `
O GET /health
O GET /licence
O GET /licence/details
O GET /auth/config
O POST /auth/login
O POST /auth/logout
O GET /auth/me
O GET /setup/status
O POST /setup/activate
O POST /setup/owner
O POST /setup/confirm
S GET /users
B POST /users
B PATCH /users/:id
B POST /users/:id/reset-totp
B POST /mcp-keys
S GET /mcp-keys
S DELETE /mcp-keys/:id
S GET /booking-requests
S GET /booking-requests/count
B POST /booking-requests/:id/confirm
B POST /booking-requests/:id/offer-alternative
B POST /booking-requests/:id/decline
S GET /settings/online
B PUT /settings/online
B POST /settings/online/rotate-key
S GET /business-day
S GET /settings/business
B PUT /settings/business
S GET /settings/training-mode
B PUT /settings/training-mode
S POST /business-day/close
S GET /business-days
S GET /business-days/:day
S GET /calendar
S GET /front-desk/board
S GET /eturista/queue
S GET /eturista/export
B POST /eturista/check-in/:stayGuestId
S POST /eturista/check-out/:stayGuestId
S GET /companies
S GET /companies/:id
B POST /companies
B PUT /companies/:id
B POST /companies/:id/deactivate
B POST /stays/:id/folio/company-invoice
S GET /stays/:id/folio
B POST /stays/:id/folio/charges
S POST /folio-lines/:id/reverse
S POST /stays/:id/folio/payments
S POST /stays/:id/folio/refunds
B POST /payments/:id/void
S POST /stays/:id/folio/documents
S GET /stays/:id/folio/documents
S GET /folio-documents/:id
S GET /reservations/:id/ips-qr
S GET /gallery
B POST /gallery/photos
B PUT /gallery/photos/:id
B DELETE /gallery/photos/:id
B POST /gallery/categories
B PUT /gallery/categories/:id
B PUT /gallery/order
S GET /media/:sha256
B POST /reservations/:id/portal-link
S GET /reservations/:id/online-checkin
B POST /reservations/:id/online-checkin/apply
S GET /settings/portal
B PUT /settings/portal
S GET /guests
B POST /guests
B PATCH /guests/:id
B POST /stays/:id/guests
B DELETE /stays/:id/guests/:guestId
B POST /stays/:id/guests/:guestId/primary
B POST /cleaners
S GET /cleaners
S POST /cleaners/:id/rotate
S POST /cleaners/:id/deactivate
B POST /housekeeping/tasks/:id/assign
S GET /housekeeping/board
B PUT /units/:id/cleanliness
B POST /housekeeping/tasks
B POST /housekeeping/tasks/:id/done
S GET /public/cleaning/:token
B POST /public/cleaning/:token/tasks/:id/done
B POST /hub/pair
S GET /hub/status
B PUT /hub/online-plan
S GET /ical/conflicts
B POST /ical/conflicts/:id/resolve
B POST /ical/events/:feedId/:key/convert
S GET /ical/feeds
B POST /ical/feeds
B PATCH /ical/feeds/:id
B DELETE /ical/feeds/:id
B POST /ical/feeds/:id/refresh
B POST /ical/feeds/:id/rotate
B POST /units/:unitId/blocks
B DELETE /units/:unitId/blocks/:blockId
S GET /legal-profile
B PUT /legal-profile
S GET /reservations/:id/messages
B POST /messages/:id/resend
S GET /maintenance/issues
B POST /maintenance/issues
B POST /maintenance/issues/:id/status
S GET /reservations/:id/card-links
B POST /reservations/:id/card-link
B GET /pos/in-house
B POST /pos/charges
B POST /pos/charges/:key/void
B POST /pos/devices
S GET /pos/devices
B POST /pos/devices/:id/revoke
S GET /rate-plans
B POST /rate-plans
B PATCH /rate-plans/:id
S GET /rate-plans/:id/days
B PUT /rate-plans/:id/days
S GET /reports/occupancy
S GET /reports/revenue
S GET /reports/tourist-tax
S GET /reports/daily
B POST /reservations
S POST /reservations/quote
S GET /reservations
S GET /reservations/:id
B POST /reservations/:id/company
B POST /reservations/:id/note
B POST /reservations/:id/cancel
B POST /stays/:id/assign-unit
B POST /stays/:id/move-unit
B POST /documents/:id/sef
S GET /documents/:id/sef
B GET /stays/:id/change-dates-preview
B POST /stays/:id/change-dates
B POST /stays/:id/check-in
S GET /stays/:id/check-out-preview
S POST /stays/:id/check-out
S GET /unit-types
B POST /unit-types
B PATCH /unit-types/:id
S GET /units
B POST /units
B PATCH /units/:id
S GET /site
S GET /site/preview-package
B PUT /site/settings
B POST /site/pages
B PUT /site/pages/:id
B DELETE /site/pages/:id
B PUT /site/pages/:id/blocks
B POST /site/publish
B POST /site/rollback
S GET /site/versions
`;

function parseTable(text: string): Map<string, RouteClass> {
  const table = new Map<string, RouteClass>();
  for (const line of text.trim().split('\n')) {
    const [cls, method, path] = line.trim().split(/\s+/);
    const key = `${method} ${path}`;
    if (!['O', 'S', 'B'].includes(cls) || !method || !path || table.has(key)) throw new Error(`bad table line: "${line}"`);
    table.set(key, cls as RouteClass);
  }
  return table;
}

const TABLE = parseTable(TABLE_TEXT);

/** The routes the app serves that have no row, and the rows no route answers to. */
function diffRoutes(served: string[], table: Map<string, RouteClass>): { unclassified: string[]; stale: string[] } {
  const servedSet = new Set(served);
  return {
    unclassified: served.filter((key) => !table.has(key)).sort(),
    stale: [...table.keys()].filter((key) => !servedSet.has(key)).sort(),
  };
}

// Every licence module the routes ask for, so that "module_not_licensed" never explains a refusal here.
const ALL_MODULES = [
  'hotel.core',
  'hotel.folio',
  'hotel.housekeeping',
  'hotel.maintenance',
  'hotel.b2b',
  'hotel.pos_link',
  'hotel.channels',
  'hotel.booking_engine',
  'hotel.website',
  'hotel.guest_portal',
  'hotel.card_payments',
  'hotel.eturista',
];

/** The 403 codes LicenceGuard answers with. Anything else (422, 404, a role refusal) means the licence let the request in. */
const LICENCE_CODES = new Set([
  'not_activated',
  'invalid_license',
  'module_not_licensed',
  'safe_mode_blocked',
  'expired_hard_lock',
  'licence_suspended',
  'licence_revoked',
  'route_not_classified',
]);

const DAY_MS = 86_400_000;
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';
const concretePath = (path: string) => path.replace(/:day\b/, '2026-11-02').replace(/:[A-Za-z0-9]+/g, ZERO_UUID);

type Served = RouteInfo & { key: string };

interface Scenario {
  name: string;
  /** What GET /licence must say once the scenario is set up (a scenario that did not take hold must not pass). */
  state: string;
  /** What a class S and a class B route answer; null: the licence lets it through. Class O always passes. */
  S: string | null;
  B: string | null;
  /** What the in-house S routes (SUSPENDED_STILL_ALLOWED actions) answer; absent: the same as S. */
  H?: string | null;
  /** What GET /licence must say as subscriptionStatus; absent: not checked. A trial row must not pass as an active licence. */
  status?: string;
  prepare(fd: FrontDesk): Promise<void>;
}

/**
 * The @InHouseRead routes (owner decision 2026-12-27): under a suspension or revocation they pass the guard for a
 * session and answer for guests in the house only. With the zero ids of this table no stay is in the house, so the
 * id routes give the lock code (InHouseGate) and only the board, which has no id, is let through.
 */
const IN_HOUSE_READ_ROUTES = ['GET /folio-documents/:id', 'GET /front-desk/board', 'GET /reservations/:id', 'GET /stays/:id/folio', 'GET /stays/:id/folio/documents'];
const IN_HOUSE_LET_THROUGH = new Set(['GET /front-desk/board']);

/** The answer a route of class `cls` must get in `scenario`: a refusal code, or null when the licence lets it through. */
function wantFor(scenario: Scenario, r: Served, cls: RouteClass): string | null {
  if (cls === 'O') return null;
  if (cls === 'B') return scenario.B;
  const house = scenario.H === undefined ? scenario.S : scenario.H;
  if (SUSPENDED_STILL_ALLOWED.has(r.action ?? '')) return house;
  // Locked by a suspension or revocation: the in-house reads go on to the resolver like the house actions (H), then the gate.
  if (r.inHouseRead && (scenario.S === 'licence_suspended' || scenario.S === 'licence_revoked')) {
    return house !== null ? house : IN_HOUSE_LET_THROUGH.has(r.key) ? null : scenario.S;
  }
  return scenario.S;
}

const withModules = (expiry_mode: 'safe_mode' | 'hard_lock') => ({ modules: ALL_MODULES, expiry_mode });

/** A signed licence whose subscription the Admin Panel then suspends or cancels; the next heartbeat brings the new lease. */
async function suspended(fd: FrontDesk, expiry_mode: 'safe_mode' | 'hard_lock', status: 'suspended' | 'cancelled' = 'suspended'): Promise<void> {
  await fd.reset(withModules(expiry_mode));
  fd.fake.setLicence({ subscription_status: status });
  const licence = fd.app.get(LicenceService);
  await licence.heartbeat();
  await licence.idle();
}

/**
 * A trial licence (subscription_status 'trial'), then the licence clock moved by `shiftMs`. Set through the fake's
 * setLicence and a heartbeat, like suspended(): afterEach pins the fake's global patch to 'active', and that patch wins
 * over what fd.reset() passes, so a trial given to reset() would be issued as active from the second scenario on.
 */
async function trial(fd: FrontDesk, expiry_mode: 'safe_mode' | 'hard_lock', shiftMs: number): Promise<void> {
  await fd.reset(withModules(expiry_mode));
  fd.fake.setLicence({ subscription_status: 'trial' });
  const licence = fd.app.get(LicenceService);
  await licence.heartbeat();
  await licence.idle();
  fd.shiftLicence(shiftMs);
}

/**
 * A valid licence whose installation the Admin Panel then revokes (403 installation_revoked on the heartbeat), after
 * which the service restarts (reload: memory dropped, state read from the database) and the Admin Panel is down.
 * The signed licence still says VALID; only the stored revocation can lock the routes.
 */
async function revoked(fd: FrontDesk, expiry_mode: 'safe_mode' | 'hard_lock'): Promise<void> {
  await fd.reset(withModules(expiry_mode));
  fd.fake.setRefusal({ status: 403, code: 'installation_revoked' });
  const licence = fd.app.get(LicenceService);
  await licence.heartbeat();
  await licence.idle();
  await licence.reload();
  fd.fake.setRefusal(null);
  fd.fake.setDown(true);
  await licence.heartbeat();
  await licence.idle();
}

const SCENARIOS: Scenario[] = [
  { name: 'VALID', state: 'VALID', S: null, B: null, prepare: (fd) => fd.reset(withModules('safe_mode')) },
  {
    name: 'GRACE (past valid_until, before grace_until)',
    state: 'GRACE',
    S: null,
    B: null,
    prepare: async (fd) => {
      await fd.reset(withModules('safe_mode'));
      fd.shiftLicence(33 * DAY_MS);
    },
  },
  {
    name: 'EXPIRED, safe_mode',
    state: 'EXPIRED',
    S: null,
    B: 'safe_mode_blocked',
    prepare: async (fd) => {
      await fd.reset(withModules('safe_mode'));
      fd.shiftLicence(400 * DAY_MS);
    },
  },
  {
    name: 'EXPIRED, hard_lock',
    state: 'EXPIRED',
    S: 'expired_hard_lock',
    B: 'expired_hard_lock',
    prepare: async (fd) => {
      await fd.reset(withModules('hard_lock'));
      fd.shiftLicence(400 * DAY_MS);
    },
  },
  // A trial (probna) licence: SPEC rule 8 says trial (like past_due) is ordinary and follows the dates, and the hotel
  // adds nothing of its own, so each row is the paid row above it. VALID and GRACE open every route; the only hotel-side
  // line that could tell a trial apart is LOCKING_SUBSCRIPTION_STATUSES (safe-mode.ts), which counts only once EXPIRED.
  // Mutation (VALID, GRACE rows): none in the hotel's code reaches these with one edit; the rule is the kit's (evaluate:
  // trial treated like suspended, or the resolver's GRACE line refusing). The status check fails if the fake issued active.
  // Mutation (EXPIRED rows): add 'trial' to LOCKING_SUBSCRIPTION_STATUSES: the S and B routes then answer
  // licence_suspended instead of passing / safe_mode_blocked / expired_hard_lock.
  { name: 'trial, VALID', state: 'VALID', status: 'trial', S: null, B: null, prepare: (fd) => trial(fd, 'safe_mode', 0) },
  { name: 'trial, GRACE (past valid_until, before grace_until)', state: 'GRACE', status: 'trial', S: null, B: null, prepare: (fd) => trial(fd, 'safe_mode', 33 * DAY_MS) },
  { name: 'trial, EXPIRED, safe_mode', state: 'EXPIRED', status: 'trial', S: null, B: 'safe_mode_blocked', prepare: (fd) => trial(fd, 'safe_mode', 400 * DAY_MS) },
  { name: 'trial, EXPIRED, hard_lock', state: 'EXPIRED', status: 'trial', S: 'expired_hard_lock', B: 'expired_hard_lock', prepare: (fd) => trial(fd, 'hard_lock', 400 * DAY_MS) },
  // The library evaluates a suspended or cancelled subscription as EXPIRED at once, but "reading stays after expiry"
  // is for a real expiry only: the guard locks every licensed route with licence_suspended. The in-house actions
  // (check-out, payment, documents, closing the day) keep what they had (H): the expiry_mode decides, as before.
  // Decision confirmed by the owner on 2026-12-23: docs/contracts/admin-panel.md.
  { name: 'suspended subscription, expiry_mode safe_mode', state: 'EXPIRED', S: 'licence_suspended', B: 'licence_suspended', H: null, prepare: (fd) => suspended(fd, 'safe_mode') },
  { name: 'suspended subscription, expiry_mode hard_lock', state: 'EXPIRED', S: 'licence_suspended', B: 'licence_suspended', H: 'expired_hard_lock', prepare: (fd) => suspended(fd, 'hard_lock') },
  { name: 'cancelled subscription, expiry_mode safe_mode', state: 'EXPIRED', S: 'licence_suspended', B: 'licence_suspended', H: null, prepare: (fd) => suspended(fd, 'safe_mode', 'cancelled') },
  // Revoked: same rule as suspended (all licensed routes 403, in-house actions as before), a new code. The signed
  // licence still evaluates as VALID, so this fails without the stored revocation.
  { name: 'revoked installation, expiry_mode safe_mode, after a restart with the Admin Panel down', state: 'VALID', S: 'licence_revoked', B: 'licence_revoked', H: null, prepare: (fd) => revoked(fd, 'safe_mode') },
  { name: 'revoked installation, expiry_mode hard_lock, after a restart with the Admin Panel down', state: 'VALID', S: 'licence_revoked', B: 'licence_revoked', H: null, prepare: (fd) => revoked(fd, 'hard_lock') },
  {
    name: 'INVALID (the pinned root key set is gone, nothing verifies)',
    state: 'INVALID',
    S: 'invalid_license',
    B: 'invalid_license',
    prepare: async (fd) => {
      await fd.reset(withModules('safe_mode'));
      (fd.app.get(LICENSING_CONFIG) as { rootKeySet: unknown }).rootKeySet = null;
      await fd.app.get(LicenceService).reload();
    },
  },
  {
    name: 'NOT_ACTIVATED',
    state: 'NOT_ACTIVATED',
    S: 'not_activated',
    B: 'not_activated',
    prepare: async (fd) => {
      await fd.reset(withModules('safe_mode'));
      await fd.sql('DELETE FROM installation_licence');
      await fd.app.get(LicenceService).reload();
    },
  },
];

jest.setTimeout(300_000);

describe('licence states across every route (e2e)', () => {
  let fd: FrontDesk;
  let served: Served[];
  let rootKeySet: unknown;

  beforeAll(async () => {
    fd = await startFrontDesk();
    served = discoverRoutes(fd.app).map((r) => ({ ...r, key: `${r.method} ${r.path}` }));
    rootKeySet = (fd.app.get(LICENSING_CONFIG) as { rootKeySet: unknown }).rootKeySet;
  });
  afterEach(() => {
    // Put back what a scenario changed on the shared app and the shared fake Admin Panel.
    (fd.app.get(LICENSING_CONFIG) as { rootKeySet: unknown }).rootKeySet = rootKeySet;
    fd.fake.setLicence({ subscription_status: 'active' });
    fd.fake.setRefusal(null);
    fd.fake.setDown(false);
  });
  afterAll(async () => {
    await fd.close();
  });

  describe('the table', () => {
    it('is not vacuous: the app serves routes, every class occurs, no route is served twice', () => {
      expect(served.length).toBeGreaterThanOrEqual(130);
      expect(new Set(served.map((r) => r.key)).size).toBe(served.length);
      for (const cls of ['O', 'S', 'B'] as const) expect([...TABLE.values()].filter((c) => c === cls).length).toBeGreaterThan(5);
    });

    it('has a row for every route the app serves and no row for a route it does not (a new route fails here until classified)', () => {
      expect(diffRoutes(served.map((r) => r.key), TABLE)).toEqual({ unclassified: [], stale: [] });
    });

    it('positive control: diffRoutes names a route without a row and a row without a route', () => {
      const keys = served.map((r) => r.key);
      expect(diffRoutes([...keys, 'POST /brand-new-route'], TABLE).unclassified).toEqual(['POST /brand-new-route']);
      expect(diffRoutes(keys.filter((k) => k !== 'GET /guests'), TABLE).stale).toEqual(['GET /guests']);
    });

    it('agrees with the code: O exactly where the route is @Unlicensed, S exactly where its action is in SAFE_MODE_ALLOWED', () => {
      const disagree = served
        .filter((r) => {
          const cls = TABLE.get(r.key);
          if (cls === undefined) return false; // the previous test reports it
          if (cls === 'O' || r.unlicensed) return (cls === 'O') !== r.unlicensed;
          return (cls === 'S') !== SAFE_MODE_ALLOWED.has(r.action ?? '');
        })
        .map((r) => `${r.key} is ${TABLE.get(r.key)} in the table; code: ${r.unlicensed ? '@Unlicensed' : r.action}`);
      expect(disagree).toEqual([]);
    });

    // Mutation: put @InHouseRead on another route (GET /reservations, GET /calendar, ...) or drop it from one of these.
    it('@InHouseRead is on exactly the five reads of the check-out screens, all class S with an action in SUSPENDED_IN_HOUSE_READ', () => {
      const marked = served.filter((r) => r.inHouseRead);
      expect(marked.map((r) => r.key).sort()).toEqual(IN_HOUSE_READ_ROUTES);
      for (const r of marked) expect([r.key, TABLE.get(r.key), SUSPENDED_IN_HOUSE_READ.has(r.action ?? '')]).toEqual([r.key, 'S', true]);
    });

    it('every module the routes ask for is one of the modules these tests license', () => {
      const unknown = served.filter((r) => r.module !== undefined && !ALL_MODULES.includes(r.module)).map((r) => `${r.key} -> ${r.module}`);
      expect(unknown).toEqual([]);
    });
  });

  /** One request to `r` as the owner (who has every role); the placeholders are zero ids, so a handler that runs answers 4xx. */
  const send = (r: Served, cookie: string) => {
    const path = concretePath(r.path);
    switch (r.method) {
      case 'GET':
        return fd.get(path, cookie);
      case 'POST':
        // The one route whose body is a raw image: a JSON body is 415 before any guard (src/http.ts).
        if (r.key === 'POST /gallery/photos') return fd.post(path, Buffer.from('not-an-image'), cookie).type('image/png');
        return fd.post(path, {}, cookie);
      case 'PUT':
        return fd.put(path, {}, cookie);
      case 'PATCH':
        return fd.patch(path, {}, cookie);
      default:
        return fd.del(path, cookie);
    }
  };

  describe('revocation is lifted only by a new signed licence', () => {
    it('stays while the Admin Panel keeps refusing or is down, then a 200 licence opens the routes again (also after a restart)', async () => {
      await revoked(fd, 'safe_mode');
      const licence = fd.app.get(LicenceService);
      const code = async () => (await fd.get('/guests', fd.owner)).body?.code;
      expect(await code()).toBe('licence_revoked');
      expect((await fd.get('/licence', fd.owner)).body).toMatchObject({ state: 'VALID', subscriptionStatus: 'revoked' });

      // Still refused: nothing changes.
      fd.fake.setDown(false);
      fd.fake.setRefusal({ status: 403, code: 'installation_revoked' });
      await licence.heartbeat();
      await licence.idle();
      expect(await code()).toBe('licence_revoked');

      // Another 403 (a refused body, not a revocation) does not lift it either.
      fd.fake.setRefusal({ status: 403, code: 'forbidden_something' });
      await licence.heartbeat();
      await licence.idle();
      expect(await code()).toBe('licence_revoked');

      // The Admin Panel answers again: the heartbeat fetches the licence, the signed 200 lifts the revocation.
      fd.fake.setRefusal(null);
      await licence.heartbeat();
      await licence.idle();
      await licence.reload();
      expect(await code()).not.toBe('licence_revoked');
      expect((await fd.get('/licence', fd.owner)).body.subscriptionStatus).toBe('active');
    });
  });

  // Routes with no session (the cleaner's token link, the POS till) answer a licence refusal with the code only:
  // they must not learn that the subscription is suspended. A signed-in user gets the status for the screen.
  describe('the refusal explains itself only to a signed-in user', () => {
    const NO_ID = '00000000-0000-4000-8000-000000000000';

    it.each(['suspended', 'cancelled'] as const)('hard_lock + %s: public and POS routes give only module and action, the session route also licenceStatus', async (status) => {
      await suspended(fd, 'hard_lock', status);
      const server = fd.app.getHttpServer();

      const cleaner = await request(server).get('/public/cleaning/no-such-token');
      // Neither cleaner.task.view nor pos.charge is in SUSPENDED_STILL_ALLOWED, so the guard answers licence_suspended
      // before the resolver; that refusal never carried details beyond module and action.
      expect([cleaner.status, cleaner.body.code]).toEqual([403, 'licence_suspended']);
      expect(cleaner.body.details).toEqual({ module: 'hotel.housekeeping', action: 'cleaner.task.view' });

      const pos = await request(server).post('/pos/charges').send({});
      expect([pos.status, pos.body.code]).toEqual([403, 'licence_suspended']);
      expect(pos.body.details).toEqual({ module: 'hotel.pos_link', action: 'pos.charge' });

      const desk = await fd.post(`/stays/${NO_ID}/check-out`, { version: 1 });
      expect([desk.status, desk.body.code]).toEqual([403, 'expired_hard_lock']);
      expect(desk.body.details).toMatchObject({ licenceStatus: status });
    });
  });

  // What the banner and the licence screen get for a trial: the same fields as for a paid licence, with
  // subscriptionStatus 'trial'. daysLeft and expiryWarning exist in VALID only (licence.service.ts evaluate); in GRACE
  // the screen has graceUntil and no day count. The fake issues valid_until = issue + 30 days, grace_until = + 7 more.
  describe('a trial licence on GET /licence and /licence/details', () => {
    // Mutation: drop `subscriptionStatus: payload.subscription_status` from evaluate() in licence.service.ts (fails here);
    // compute daysLeft for every state instead of `evaluation.state === 'VALID'` (fails the GRACE and EXPIRED steps).
    it('VALID shows trial and the days left; 23.5 days later the 7-day warning; GRACE shows graceUntil and no day count; past grace_until EXPIRED, still trial', async () => {
      await trial(fd, 'safe_mode', 0);
      const valid = (await fd.get('/licence', fd.owner)).body;
      expect(valid).toMatchObject({ activated: true, state: 'VALID', subscriptionStatus: 'trial', expiryMode: 'safe_mode', daysLeft: 30, expiryWarning: null });
      expect(Date.parse(valid.graceUntil) - Date.parse(valid.validUntil)).toBe(7 * DAY_MS);
      expect((await fd.get('/licence/details', fd.owner)).body).toMatchObject({ state: 'VALID', subscriptionStatus: 'trial', graceUntil: valid.graceUntil });

      // Mid-day, so ceil() is not on a boundary: 6.5 days left is 7, the 7-day threshold.
      fd.shiftLicence(23.5 * DAY_MS);
      expect((await fd.get('/licence', fd.owner)).body).toMatchObject({ state: 'VALID', subscriptionStatus: 'trial', daysLeft: 7, expiryWarning: 7 });

      fd.shiftLicence(33 * DAY_MS);
      const grace = (await fd.get('/licence', fd.owner)).body;
      expect(grace).toMatchObject({ state: 'GRACE', subscriptionStatus: 'trial', validUntil: valid.validUntil, graceUntil: valid.graceUntil });
      expect(grace).not.toHaveProperty('daysLeft');
      expect(grace).not.toHaveProperty('expiryWarning');
      // GRACE refuses nothing: a write gets past the licence (a validation answer, not a licence code).
      const write = await fd.post('/guests', {});
      expect([write.status, LICENCE_CODES.has(write.body?.code)]).not.toEqual([403, true]);
      expect(write.status).toBeLessThan(500);

      // One running installation, the clock past grace_until: the expiry behaviour of a paid licence (safe_mode).
      fd.shiftLicence(38 * DAY_MS);
      const expired = (await fd.get('/licence', fd.owner)).body;
      expect(expired).toMatchObject({ state: 'EXPIRED', subscriptionStatus: 'trial', graceUntil: valid.graceUntil });
      expect(expired).not.toHaveProperty('daysLeft');
      expect((await fd.get('/licence/details', fd.owner)).body).toMatchObject({ state: 'EXPIRED', subscriptionStatus: 'trial' });
      // Mutation: add 'trial' to LOCKING_SUBSCRIPTION_STATUSES (safe-mode.ts): both answer licence_suspended.
      const blocked = await fd.post('/guests', {});
      expect([blocked.status, blocked.body.code]).toEqual([403, 'safe_mode_blocked']);
      expect((await fd.get('/guests')).status).toBe(200);
    });

    it('hard_lock: GRACE still opens reads and writes, past grace_until everything licensed is expired_hard_lock', async () => {
      await trial(fd, 'hard_lock', 33 * DAY_MS);
      expect((await fd.get('/licence', fd.owner)).body).toMatchObject({ state: 'GRACE', subscriptionStatus: 'trial', expiryMode: 'hard_lock' });
      expect((await fd.get('/guests')).status).toBe(200);

      fd.shiftLicence(38 * DAY_MS);
      expect((await fd.get('/licence', fd.owner)).body).toMatchObject({ state: 'EXPIRED', subscriptionStatus: 'trial' });
      for (const res of [await fd.get('/guests'), await fd.post('/guests', {})]) {
        expect([res.status, res.body.code]).toEqual([403, 'expired_hard_lock']);
      }
    });
  });

  describe.each(SCENARIOS)('$name', (scenario) => {
    it('every route answers as the rules say', async () => {
      await scenario.prepare(fd);
      const licence = (await fd.get('/licence', fd.owner)).body;
      expect([licence.state, scenario.name]).toEqual([scenario.state, scenario.name]);
      if (scenario.status !== undefined) expect([licence.subscriptionStatus, scenario.name]).toEqual([scenario.status, scenario.name]);

      // A throwaway session: POST /auth/logout ends the one it is sent with.
      const logoutCookie = await sessionCookieFor(fd.app, fd.managerId);
      const wrong: string[] = [];
      let refused = 0;
      for (const r of served) {
        const cls = TABLE.get(r.key) as RouteClass;
        const want = wantFor(scenario, r, cls);
        const res = await send(r, r.key === 'POST /auth/logout' ? logoutCookie : fd.owner);
        const code: string | undefined = res.body?.code;
        const licenceRefusal = res.status === 403 && code !== undefined && LICENCE_CODES.has(code);
        if (licenceRefusal) refused += 1;
        // "Let through" means the handler ran: no licence refusal and no crash (5xx). A 401 counts only when the route
        // checks its own credentials after the guard (login, POS device): that is the handler answering, not the session.
        const ownAuth401 = res.status === 401 && (code === 'invalid_credentials' || code === 'device_unauthorized');
        const ok =
          want === null
            ? !licenceRefusal && (res.status !== 401 || ownAuth401) && res.status < 500
            : res.status === 403 && code === want;
        if (!ok) wrong.push(`${r.key} (${cls}): wanted ${want ?? 'not refused by the licence'}, got ${res.status} ${code ?? ''}`);
      }
      expect(wrong).toEqual([]);
      // Not vacuous: a scenario that refuses routes refused exactly the S and B routes it should.
      const expectedRefusals = served.filter((r) => wantFor(scenario, r, TABLE.get(r.key) as RouteClass) !== null).length;
      expect(refused).toBe(expectedRefusals);
      // The suspended rows must really refuse routes, and spare exactly the in-house ones.
      if (scenario.S === 'licence_suspended' || scenario.S === 'licence_revoked') {
        expect(refused).toBeGreaterThan(100);
        expect(served.filter((r) => SUSPENDED_STILL_ALLOWED.has(r.action ?? '')).length).toBeGreaterThanOrEqual(4);
      }

      // Open routes really answer: the licence screen and health in every state, details for the owner.
      for (const path of ['/health', '/licence', '/licence/details']) {
        expect([path, (await fd.get(path, fd.owner)).status]).toEqual([path, 200]);
      }
    });
  });
});
