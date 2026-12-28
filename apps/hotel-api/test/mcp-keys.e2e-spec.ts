import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { Readable } from 'node:stream';
import type { RequestNew } from '@hotel/hub-protocol';
import { Controller, Get, Logger, Post, Req } from '@nestjs/common';
import request from 'supertest';
import { AllowApiKey, API_KEY_READ_METHODS, type AuthRequest } from '../src/auth/auth.guard';
import { McpKeysService } from '../src/auth/mcp-keys.service';
import { DB, type Db } from '../src/db/tokens';
import { HubInboundRegistry } from '../src/hub-link/hub-inbound.registry';
import { IcalFetcher, IcalSyncScheduler } from '../src/ical/ical-sync.scheduler';
import { INVENTORY_SCOPE_LOCK_NS } from '../src/inventory/inventory.service';
import { SessionsService } from '../src/auth/sessions.service';
import { LicenceService } from '../src/licensing/licence.service';
import { LicensedAction } from '../src/licensing/licensed-action';
import { sessionCookieFor } from './auth-helpers';
import { DAY_MS, DEFAULT_HOLDER, NOW, startFrontDesk, type FrontDesk } from './front-desk';
import { discoverRoutes, type RouteInfo } from './routes';

// Automation keys (MCP), docs/contracts/mcp-keys.md. The key is "Authorization: Bearer mk_<43>"; it acts as the
// owner who made it, inside the key's property, and only while that user is an active owner. Every route of the
// application is classified below by hand (R read-ok, X rejected for any key, W closed to keys because it writes,
// A a write open to a write key: waves 1 and 2 and the room assignment, @AllowApiKey); the classification is compared with the decorators the running
// app carries, then each class is called with a real read key and a real write key. A new route fails the first tests
// until it gets a row.
//
// Written without being run (no Docker on the machine that wrote it): CI is the first run.

jest.setTimeout(300_000);

type KeyClass = 'R' | 'X' | 'W' | 'A';

/** Wave 1: exactly the production routes a write key may change (docs/contracts/mcp-keys.md, "Talas 1"). */
const WAVE_1 = [
  'PATCH /guests/:id',
  'PATCH /rate-plans/:id',
  'PATCH /unit-types/:id',
  'PATCH /units/:id',
  'POST /rate-plans',
  'POST /reservations',
  'POST /reservations/:id/cancel',
  'POST /site/pages',
  'POST /unit-types',
  'POST /units',
  'PUT /rate-plans/:id/days',
  'PUT /site/pages/:id',
  'PUT /site/pages/:id/blocks',
  'PUT /units/:id/cleanliness',
];

/** Wave 2 (no money): housekeeping, maintenance, unit blocks, booking requests, companies, iCal resolving. */
const WAVE_2 = [
  'POST /booking-requests/:id/confirm',
  'POST /booking-requests/:id/decline',
  'POST /booking-requests/:id/offer-alternative',
  'POST /companies',
  'POST /companies/:id/deactivate',
  'POST /housekeeping/tasks',
  'POST /housekeeping/tasks/:id/assign',
  'POST /housekeeping/tasks/:id/done',
  'POST /ical/conflicts/:id/resolve',
  'POST /ical/events/:feedId/:key/convert',
  'POST /ical/feeds/:id/refresh',
  'POST /maintenance/issues',
  'POST /maintenance/issues/:id/status',
  'POST /units/:unitId/blocks',
  'PUT /companies/:id',
];

/** Room assignment (no money, docs/contracts/mcp-keys.md "Dodela sobe"): an expected stay gets a unit of its type. */
const ROOM_ASSIGN = ['POST /stays/:id/assign-unit'];

/** Every production route a write key may change. */
const OPEN = [...WAVE_1, ...WAVE_2, ...ROOM_ASSIGN];

const TABLE_TEXT = `
R GET /health
X GET /auth/config
X POST /auth/login
X POST /auth/logout
X GET /auth/me
X GET /setup/status
X POST /setup/activate
X POST /setup/owner
X POST /setup/confirm
X GET /licence
X GET /licence/details
R GET /users
X POST /users
X PATCH /users/:id
X POST /users/:id/reset-totp
X POST /mcp-keys
X GET /mcp-keys
X DELETE /mcp-keys/:id
R GET /booking-requests
R GET /booking-requests/count
A POST /booking-requests/:id/confirm
A POST /booking-requests/:id/offer-alternative
A POST /booking-requests/:id/decline
R GET /settings/online
X PUT /settings/online
X POST /settings/online/rotate-key
R GET /business-day
R GET /settings/business
X PUT /settings/business
R GET /settings/training-mode
X PUT /settings/training-mode
W POST /business-day/close
R GET /business-days
R GET /business-days/:day
R GET /calendar
R GET /front-desk/board
X GET /eturista/queue
X GET /eturista/export
X POST /eturista/check-in/:stayGuestId
X POST /eturista/check-out/:stayGuestId
R GET /companies
R GET /companies/:id
A POST /companies
A PUT /companies/:id
A POST /companies/:id/deactivate
X POST /stays/:id/folio/company-invoice
R GET /stays/:id/folio
W POST /stays/:id/folio/charges
W POST /folio-lines/:id/reverse
W POST /stays/:id/folio/payments
W POST /stays/:id/folio/refunds
W POST /payments/:id/void
W POST /stays/:id/folio/documents
R GET /stays/:id/folio/documents
R GET /folio-documents/:id
R GET /reservations/:id/ips-qr
R GET /gallery
W POST /gallery/photos
W PUT /gallery/photos/:id
W DELETE /gallery/photos/:id
W POST /gallery/categories
W PUT /gallery/categories/:id
W PUT /gallery/order
R GET /media/:sha256
X POST /reservations/:id/portal-link
R GET /reservations/:id/online-checkin
W POST /reservations/:id/online-checkin/apply
R GET /settings/portal
W PUT /settings/portal
R GET /guests
W POST /guests
A PATCH /guests/:id
W POST /stays/:id/guests
W DELETE /stays/:id/guests/:guestId
W POST /stays/:id/guests/:guestId/primary
X POST /cleaners
R GET /cleaners
X POST /cleaners/:id/rotate
X POST /cleaners/:id/deactivate
A POST /housekeeping/tasks/:id/assign
R GET /housekeeping/board
A PUT /units/:id/cleanliness
A POST /housekeeping/tasks
A POST /housekeeping/tasks/:id/done
R GET /public/cleaning/:token
W POST /public/cleaning/:token/tasks/:id/done
X POST /hub/pair
R GET /hub/status
W PUT /hub/online-plan
R GET /ical/conflicts
A POST /ical/conflicts/:id/resolve
A POST /ical/events/:feedId/:key/convert
R GET /ical/feeds
X POST /ical/feeds
W PATCH /ical/feeds/:id
W DELETE /ical/feeds/:id
A POST /ical/feeds/:id/refresh
X POST /ical/feeds/:id/rotate
A POST /units/:unitId/blocks
W DELETE /units/:unitId/blocks/:blockId
R GET /legal-profile
X PUT /legal-profile
R GET /reservations/:id/messages
W POST /messages/:id/resend
R GET /maintenance/issues
A POST /maintenance/issues
A POST /maintenance/issues/:id/status
R GET /reservations/:id/card-links
X POST /reservations/:id/card-link
R GET /pos/in-house
W POST /pos/charges
W POST /pos/charges/:key/void
X POST /pos/devices
R GET /pos/devices
X POST /pos/devices/:id/revoke
R GET /rate-plans
A POST /rate-plans
A PATCH /rate-plans/:id
R GET /rate-plans/:id/days
A PUT /rate-plans/:id/days
R GET /reports/occupancy
R GET /reports/revenue
R GET /reports/tourist-tax
R GET /reports/daily
A POST /reservations
W POST /reservations/quote
R GET /reservations
R GET /reservations/:id
W POST /reservations/:id/company
W POST /reservations/:id/note
A POST /reservations/:id/cancel
A POST /stays/:id/assign-unit
W POST /stays/:id/move-unit
X POST /documents/:id/sef
X GET /documents/:id/sef
R GET /stays/:id/change-dates-preview
W POST /stays/:id/change-dates
W POST /stays/:id/check-in
R GET /stays/:id/check-out-preview
W POST /stays/:id/check-out
R GET /unit-types
A POST /unit-types
A PATCH /unit-types/:id
R GET /units
A POST /units
A PATCH /units/:id
R GET /site
R GET /site/preview-package
W PUT /site/settings
A POST /site/pages
A PUT /site/pages/:id
W DELETE /site/pages/:id
A PUT /site/pages/:id/blocks
W POST /site/publish
W POST /site/rollback
R GET /site/versions
`;

function parseTable(text: string): Map<string, KeyClass> {
  const table = new Map<string, KeyClass>();
  for (const line of text.trim().split('\n')) {
    const [cls, method, path] = line.trim().split(/\s+/);
    const key = `${method} ${path}`;
    if (!['R', 'X', 'W', 'A'].includes(cls) || !method || !path || table.has(key)) throw new Error(`bad table line: "${line}"`);
    table.set(key, cls as KeyClass);
  }
  return table;
}

const TABLE = parseTable(TABLE_TEXT);

/** What the decorators make of a route for a key: X if @RejectApiKey, else R for a reading method, else A if @AllowApiKey, else W. */
function classOf(r: RouteInfo): KeyClass {
  if (r.rejectApiKey) return 'X';
  if (API_KEY_READ_METHODS.has(r.method)) return 'R';
  return r.allowApiKey ? 'A' : 'W';
}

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
];
const LICENCE_CODES = new Set(['not_activated', 'invalid_license', 'module_not_licensed', 'safe_mode_blocked', 'expired_hard_lock', 'licence_suspended', 'licence_revoked', 'route_not_classified']);
const KEY_CODES = new Set(['api_key_rejected', 'api_key_read_only', 'api_key_write_closed']);
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';
const KEY_FORMAT = /^mk_[A-Za-z0-9_-]{43}$/;
/** Field names a read answer must never carry (credentials, their hashes, TOTP). */
const FORBIDDEN_FIELD = /password|secret|totp|token_?hash|key_?hash|credential/i;

/** Independent of the code under test: SHA-256 hex, as the contract states. */
const sha256Hex = (text: string) => createHash('sha256').update(text).digest('hex');

/** Every path of a JSON value whose field name is forbidden. */
function forbiddenFields(value: unknown, path = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => forbiddenFields(v, `${path}[${i}]`));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => [...(FORBIDDEN_FIELD.test(k) ? [`${path}.${k}`] : []), ...forbiddenFields(v, `${path}.${k}`)]);
  }
  return [];
}

/** Made-up e-Turista identity data of a guest (docs/contracts/eturista.md); every value is obviously fake. */
const IDENTITY_SAMPLE = {
  sex: 'X',
  birthDate: '1961-07-15',
  citizenship: 'ZZ',
  documentType: 'other',
  documentNumber: 'TESTDOC-4711-0042',
  address: 'Izmišljena ulica 99, Testgrad',
};
/** Identity field names a key must never read. `address` is checked by value: companies and the legal profile have one. */
const IDENTITY_FIELD = /^(sex|birthDate|citizenship|documentType|documentNumber\w*)$/;

function identityFields(value: unknown, path = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => identityFields(v, `${path}[${i}]`));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => [...(IDENTITY_FIELD.test(k) ? [`${path}.${k}`] : []), ...identityFields(v, `${path}.${k}`)]);
  }
  return [];
}

// Test-only routes: who AuthGuard says is calling, a closed write, and a write marked @AllowApiKey (the production
// routes that carry it are pinned below as WAVE_1).
@Controller('mcp-probe')
class McpProbeController {
  @Get('whoami')
  @LicensedAction('hotel.core', 'reservation.view')
  whoami(@Req() req: AuthRequest) {
    return { user: req.user ?? null, apiKey: req.apiKey ?? null };
  }

  @Post('closed')
  @LicensedAction('hotel.core', 'reservation.create')
  closed() {
    return { ran: true };
  }

  @Post('allowed')
  @AllowApiKey()
  @LicensedAction('hotel.core', 'reservation.create')
  allowed(@Req() req: AuthRequest) {
    return { ran: true, user: req.user ?? null, apiKey: req.apiKey ?? null };
  }
}

const isProbe = (r: { path: string }) => r.path.startsWith('/mcp-probe');

interface Created {
  id: string;
  key: string;
  keyPrefix: string;
  scope: 'read' | 'write';
  userId: string;
  expiresAt: string;
  revokedAt: string | null;
}

describe('automation keys (MCP) (e2e)', () => {
  let fd: FrontDesk;
  let served: Array<RouteInfo & { key: string }>;

  beforeAll(async () => {
    fd = await startFrontDesk({ controllers: [McpProbeController] });
    served = discoverRoutes(fd.app)
      .filter((r) => !isProbe(r))
      .map((r) => ({ ...r, key: `${r.method} ${r.path}` }));
  });
  afterEach(() => {
    fd.fake.setLicence({ subscription_status: 'active' });
    fd.fake.setRefusal(null);
    fd.fake.setDown(false);
  });
  afterAll(async () => {
    await fd.close();
  });

  const server = () => fd.app.getHttpServer();
  const bearer = (key: string) => `Bearer ${key}`;

  /** One request; `key` goes in Authorization, `cookie` in Cookie. Bodies are empty JSON (the gallery upload: an image type). */
  function call(method: string, path: string, auth: { key?: string; cookie?: string }) {
    const s = request(server());
    let t = method === 'GET' ? s.get(path) : method === 'POST' ? s.post(path) : method === 'PUT' ? s.put(path) : method === 'PATCH' ? s.patch(path) : s.delete(path);
    if (auth.key) t = t.set('Authorization', bearer(auth.key));
    if (auth.cookie) t = t.set('Cookie', auth.cookie);
    if (method === 'GET' || method === 'DELETE') return t;
    if (`${method} ${path}` === 'POST /gallery/photos') return t.type('image/png').send(Buffer.from('not-an-image'));
    return t.send({});
  }

  async function makeKey(scope: 'read' | 'write', extra: Record<string, unknown> = {}, cookie = fd.owner): Promise<Created> {
    const res = await fd.post('/mcp-keys', { name: `Ključ ${scope}`, scope, ...extra }, cookie);
    if (res.status !== 201) throw new Error(`mcp key: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as Created;
  }

  const ownerId = async () => (await fd.sql<{ id: string }>(`SELECT id FROM app_user WHERE role = 'owner' ORDER BY created_at LIMIT 1`))[0].id;
  const whoami = (key: string) => request(server()).get('/mcp-probe/whoami').set('Authorization', bearer(key));

  describe('the classification table', () => {
    it('is not vacuous: the app serves routes and every class occurs', () => {
      expect(served.length).toBeGreaterThanOrEqual(140);
      expect(new Set(served.map((r) => r.key)).size).toBe(served.length);
      const count = (c: KeyClass) => [...TABLE.values()].filter((v) => v === c).length;
      expect(count('R')).toBeGreaterThanOrEqual(45);
      expect(count('X')).toBeGreaterThanOrEqual(30);
      expect(count('W')).toBeGreaterThanOrEqual(35);
      expect(count('A')).toBe(OPEN.length);
    });

    // A route added without a row fails here, and so does a row whose route is gone.
    it('has a row for every route the app serves and no row for a route it does not', () => {
      const keys = new Set(served.map((r) => r.key));
      expect({
        unclassified: served.filter((r) => !TABLE.has(r.key)).map((r) => r.key).sort(),
        stale: [...TABLE.keys()].filter((k) => !keys.has(k)).sort(),
      }).toEqual({ unclassified: [], stale: [] });
    });

    // Mutation: drop @RejectApiKey from any X route (or add it to an R/W/A route), or move @AllowApiKey between a W and
    // an A route, and this fails naming the route.
    it('agrees with the decorators: X exactly where @RejectApiKey is, R for the other reading methods, A exactly where @AllowApiKey is', () => {
      const disagree = served.filter((r) => TABLE.has(r.key) && TABLE.get(r.key) !== classOf(r)).map((r) => `${r.key}: table ${TABLE.get(r.key)}, code ${classOf(r)}`);
      expect(disagree).toEqual([]);
    });

    // Opening a route to keys is a separate, approved step (docs/contracts/mcp-keys.md); waves 1 and 2 and the room
    // assignment are pinned here.
    // Mutation: put @AllowApiKey on any other production handler (e.g. POST /business-day/close or POST
    // /stays/:id/move-unit), or take it off one of the pinned routes, and this fails naming it.
    it('the production routes marked @AllowApiKey are exactly waves 1 and 2 and the room assignment (the probe is the positive control)', () => {
      expect(WAVE_1.filter((k) => WAVE_2.includes(k) || ROOM_ASSIGN.includes(k))).toEqual([]);
      expect(WAVE_2.filter((k) => ROOM_ASSIGN.includes(k))).toEqual([]);
      expect(served.filter((r) => r.allowApiKey).map((r) => r.key).sort()).toEqual([...OPEN].sort());
      const probe = discoverRoutes(fd.app).filter(isProbe);
      expect(probe.filter((r) => r.allowApiKey).map((r) => `${r.method} ${r.path}`)).toEqual(['POST /mcp-probe/allowed']);
    });

    // @RejectApiKey wins in AuthGuard anyway; a route carrying both is a mistake in review, so none may.
    // Mutation: add @AllowApiKey to PUT /settings/online (or any rejected route) and this fails naming it.
    it('no route is both @RejectApiKey and @AllowApiKey, and the open routes are only writes', () => {
      expect(served.filter((r) => r.rejectApiKey && r.allowApiKey).map((r) => r.key)).toEqual([]);
      const open = served.filter((r) => OPEN.includes(r.key));
      expect(open).toHaveLength(OPEN.length);
      expect(open.filter((r) => API_KEY_READ_METHODS.has(r.method) || r.isPublic).map((r) => r.key)).toEqual([]);
    });

    // A write key passes the same LicenceGuard as the owner: every open route keeps a licence module and action. (That
    // @Roles admits the owner is shown by the write-key tests of each group below, which reach the handler.)
    // Mutation: make an open route @Unlicensed or drop its @LicensedAction and this fails.
    it('every open route (waves 1 and 2, room assignment) carries a licence module and action', () => {
      const wrong = served
        .filter((r) => OPEN.includes(r.key))
        .filter((r) => !r.annotated || r.unlicensed || !r.module || !r.action)
        .map((r) => r.key);
      expect(wrong).toEqual([]);
    });

    // Every category the contract names has at least one representative route on the rejected list.
    // Mutation: remove @RejectApiKey from a listed route (e.g. the POST /users handler) and its line fails.
    it('the rejected list covers users, setup, licence, the keys, fiscal routes and every issuer of a lasting access', () => {
      const rejected = new Set(served.filter((r) => r.rejectApiKey).map((r) => r.key));
      for (const key of [
        'POST /users',
        'PATCH /users/:id',
        'POST /users/:id/reset-totp',
        'POST /auth/login',
        'GET /auth/me',
        'POST /setup/activate',
        'POST /setup/owner',
        'GET /licence',
        'GET /licence/details',
        'POST /mcp-keys',
        'GET /mcp-keys',
        'DELETE /mcp-keys/:id',
        'POST /documents/:id/sef',
        'POST /stays/:id/folio/company-invoice',
        'PUT /legal-profile',
        'PUT /settings/business',
        'POST /pos/devices',
        'POST /cleaners',
        'POST /cleaners/:id/rotate',
        'POST /reservations/:id/portal-link',
        'POST /reservations/:id/card-link',
        'POST /ical/feeds',
        'POST /ical/feeds/:id/rotate',
        'POST /settings/online/rotate-key',
        'POST /hub/pair',
        // e-Turista: the export carries identity data and the document number (docs/contracts/eturista.md).
        'GET /eturista/queue',
        'GET /eturista/export',
        'POST /eturista/check-in/:stayGuestId',
        'POST /eturista/check-out/:stayGuestId',
      ]) {
        expect([key, rejected.has(key)]).toEqual([key, true]);
      }
    });

    // There is no audit route to reject: reading the audit log is not served at all. A future one must be classified
    // (the table test) and belongs on the rejected list.
    it('serves no audit route', () => {
      expect(served.filter((r) => /audit/i.test(r.path)).map((r) => r.key)).toEqual([]);
    });
  });

  describe('every route, with a real key (VALID licence, every module)', () => {
    beforeAll(async () => {
      await fd.reset({ modules: ALL_MODULES, limits: { rooms: 20, users: 10 } });
    });

    /** What a route of class `cls` must answer to a key of `scope`: a key refusal code, or null (the key passed). */
    const wantFor = (cls: KeyClass, scope: 'read' | 'write'): string | null => {
      if (cls === 'X') return 'api_key_rejected';
      if (cls === 'W') return scope === 'read' ? 'api_key_read_only' : 'api_key_write_closed';
      if (cls === 'A') return scope === 'read' ? 'api_key_read_only' : null;
      return null;
    };

    // Mutation: drop the read-only check, the closed-by-default check or the @RejectApiKey check in AuthGuard.byApiKey,
    // or let a valid key fall through to the cookie path (401): each makes rows of this sweep fail. Bodies are empty, so
    // an open route answers a write key with its own validation or 404, never a change.
    it.each(['read', 'write'] as const)('a %s key gets exactly the answer of the class on every route', async (scope) => {
      const k = await makeKey(scope);
      const wrong: string[] = [];
      let refused = 0;
      let passed = 0;
      for (const r of served) {
        const cls = TABLE.get(r.key) as KeyClass;
        const want = wantFor(cls, scope);
        const res = await call(r.method, r.path.replace(/:day\b/, '2026-11-02').replace(/:[A-Za-z0-9]+/g, ZERO_UUID), { key: k.key });
        const code: string | undefined = res.body?.code;
        if (want !== null) {
          if (res.status === 403 && code === want) refused += 1;
          else wrong.push(`${r.key} (${cls}): wanted ${want}, got ${res.status} ${code ?? ''}`);
          continue;
        }
        // A key that passes reaches the handler: no 401 (except a route checking its own device credential), no key code, no crash.
        const ok = (res.status !== 401 || code === 'device_unauthorized') && !KEY_CODES.has(code ?? '') && res.status < 500;
        if (ok) passed += 1;
        else wrong.push(`${r.key} (${cls}): wanted the handler, got ${res.status} ${code ?? ''}`);
      }
      expect(wrong).toEqual([]);
      // Not vacuous: both outcomes really happened, as often as the table says.
      const count = (c: KeyClass) => [...TABLE.values()].filter((v) => v === c).length;
      expect(passed).toBe(count('R') + (scope === 'write' ? count('A') : 0));
      expect(refused).toBe(served.length - passed);
      expect(refused).toBeGreaterThanOrEqual(scope === 'write' ? 65 : 95);
    });

    // Positive control of the mechanism: only the marked probe write is open, and only to a write key.
    // Mutation: make AuthGuard ignore ALLOW_API_KEY (always closed) and the 201 fails; always open, and 'closed' fails.
    it('@AllowApiKey opens a write to a write key only; an unmarked write stays closed', async () => {
      const write = await makeKey('write');
      const read = await makeKey('read');
      const post = (path: string, key: string) => request(server()).post(path).set('Authorization', bearer(key)).send({});
      const allowed = await post('/mcp-probe/allowed', write.key);
      expect([allowed.status, allowed.body.ran, allowed.body.apiKey]).toEqual([201, true, { id: write.id, scope: 'write', keyPrefix: write.keyPrefix }]);
      expect([(await post('/mcp-probe/allowed', read.key)).body.code]).toEqual(['api_key_read_only']);
      expect([(await post('/mcp-probe/closed', write.key)).body.code]).toEqual(['api_key_write_closed']);
      // The session is not affected by any of this: the owner's cookie still writes.
      expect((await fd.post('/mcp-probe/closed', {}, fd.owner)).status).toBe(201);
    });
  });

  describe('making, listing and revoking keys', () => {
    beforeEach(async () => {
      await fd.reset({ modules: ALL_MODULES, limits: { rooms: 20, users: 10 } });
    });

    // Mutation: store the key instead of its hash, or select keyHash into the list view, and this fails.
    it('the key is in the create answer only; the database keeps its SHA-256, the list neither', async () => {
      const created = await fd.post('/mcp-keys', { name: 'Asistent', scope: 'read' }, fd.owner);
      expect(created.status).toBe(201);
      expect(created.headers['cache-control']).toBe('no-store');
      const k = created.body as Created;
      expect(k.key).toMatch(KEY_FORMAT);
      expect(k.keyPrefix).toBe(k.key.slice(3, 11));
      expect(k.userId).toBe(await ownerId());

      const rows = await fd.sql<{ row: string; key_hash: string }>(`SELECT row_to_json(k)::text AS row, key_hash FROM mcp_api_key k`);
      expect(rows).toHaveLength(1);
      expect(rows[0].key_hash).toBe(sha256Hex(k.key));
      expect(rows[0].row).not.toContain(k.key);
      expect(rows[0].row).not.toContain(k.key.slice(3));

      const list = await fd.get('/mcp-keys', fd.owner);
      expect(list.status).toBe(200);
      expect(list.body).toHaveLength(1);
      expect(Object.keys(list.body[0]).sort()).toEqual(['createdAt', 'expiresAt', 'id', 'keyPrefix', 'lastUsedAt', 'name', 'revokedAt', 'scope', 'userId']);
      const text = JSON.stringify(list.body);
      expect(text).not.toContain(k.key.slice(3, 12));
      expect(text).not.toContain(sha256Hex(k.key));
    });

    // Mutation: derive the key from the name or a fixed seed and this fails (the unique hash index would make the second create 500).
    it('two keys made the same way differ (random), and each works on its own', async () => {
      const a = await makeKey('read');
      const b = await makeKey('read');
      expect(a.key).not.toBe(b.key);
      expect(a.keyPrefix).not.toBe(b.keyPrefix);
      expect((await whoami(a.key)).body.apiKey.id).toBe(a.id);
      expect((await whoami(b.key)).body.apiKey.id).toBe(b.id);
    });

    // Mutation: widen McpKeysController's @Roles('owner') (e.g. add 'manager') and this fails.
    it('only the owner: manager, receptionist and housekeeping get 403 forbidden_role on every key route', async () => {
      const k = await makeKey('read');
      const wrong: string[] = [];
      for (const [role, cookie] of [['manager', fd.manager], ['receptionist', fd.receptionist], ['housekeeping', fd.housekeeping]] as const) {
        for (const res of [await fd.post('/mcp-keys', { name: 'x', scope: 'read' }, cookie), await fd.get('/mcp-keys', cookie), await fd.del(`/mcp-keys/${k.id}`, cookie)]) {
          if (res.status !== 403 || res.body.code !== 'forbidden_role') wrong.push(`${role}: ${res.status} ${res.body.code}`);
        }
      }
      expect(wrong).toEqual([]);
      // Nothing was made or revoked by them.
      expect(await fd.sql(`SELECT 1 FROM mcp_api_key WHERE revoked_at IS NOT NULL`)).toEqual([]);
      expect(await fd.sql(`SELECT 1 FROM mcp_api_key`)).toHaveLength(1);
    });

    // Mutation: change MCP_KEY_DEFAULT_DAYS, drop either side of the clamp in expiryDays, or accept a string, and this fails.
    it('validates name and scope; expiry is 90 days by default and held to 1..365', async () => {
      for (const body of [{ scope: 'read' }, { name: '', scope: 'read' }, { name: 'x'.repeat(101), scope: 'read' }, { name: 'x', scope: 'admin' }, { name: 'x', scope: 'read', expiresInDays: 'deset' }]) {
        const res = await fd.post('/mcp-keys', body, fd.owner);
        expect([JSON.stringify(body), res.status, res.body.code]).toEqual([JSON.stringify(body), 422, 'validation_failed']);
      }
      const days = async (extra: Record<string, unknown>) => (new Date((await makeKey('read', extra)).expiresAt).getTime() - NOW.getTime()) / DAY_MS;
      expect(await days({})).toBe(90);
      expect(await days({ expiresInDays: 30 })).toBe(30);
      expect(await days({ expiresInDays: 0 })).toBe(1);
      expect(await days({ expiresInDays: -5 })).toBe(1);
      expect(await days({ expiresInDays: 1000 })).toBe(365);
      expect(await days({ expiresInDays: 365 })).toBe(365);
    });

    // Mutation: drop isNull(revokedAt) from authenticate, or the property predicate from revoke's lookup, and this fails.
    it('revoking sets revoked_at once, writes one audit row, and the key is 401 from then on', async () => {
      const k = await makeKey('write');
      expect((await whoami(k.key)).status).toBe(200);
      const revoked = await fd.del(`/mcp-keys/${k.id}`, fd.owner);
      expect([revoked.status, revoked.body.id, typeof revoked.body.revokedAt]).toEqual([200, k.id, 'string']);
      const again = await fd.del(`/mcp-keys/${k.id}`, fd.owner);
      expect([again.status, again.body.revokedAt]).toEqual([200, revoked.body.revokedAt]);
      expect(await fd.sql(`SELECT 1 FROM audit_log WHERE action = 'mcp_key.revoke'`)).toHaveLength(1);
      const res = await whoami(k.key);
      expect([res.status, res.body.code]).toEqual([401, 'session_required']);
      // Unknown and malformed ids: 404, not 500.
      for (const id of [ZERO_UUID, 'nije-uuid']) {
        const missing = await fd.del(`/mcp-keys/${id}`, fd.owner);
        expect([id, missing.status, missing.body.code]).toEqual([id, 404, 'mcp_key_not_found']);
      }
    });

    // create() runs after AuthGuard accepted the session, so over HTTP the guard answers first; the race it closes (a
    // reset of TOTP or a deactivation deleting the sessions between the guard and the insert) is reached by calling the
    // service with the actor the guard produced. One violation per case; the positive control first.
    // Mutation: drop the user_session lookup, the active or the role check in McpKeysService.create, and a case fails.
    it('create re-checks under the user lock: a session gone after authentication, a deactivated or demoted owner get 401 and no key', async () => {
      const keys = fd.app.get(McpKeysService);
      const sessions = fd.app.get(SessionsService);
      const owner = await ownerId();
      const actorOf = async () => {
        const token = (await sessionCookieFor(fd.app, owner)).slice('hotel_session='.length);
        const actor = await sessions.authenticate(token);
        if (!actor) throw new Error('setup: the new session did not authenticate');
        return actor;
      };
      const body = { name: 'Usred reseta', scope: 'write' };
      const keyRows = async () => (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM mcp_api_key`))[0].n;

      // Positive control: the same call with a live session of an active owner makes the key.
      const ok = await keys.create(await actorOf(), body);
      expect(ok.key).toMatch(KEY_FORMAT);
      expect(await keyRows()).toBe(1);
      await fd.sql(`DELETE FROM audit_log WHERE action = 'mcp_key.create'`);
      await fd.sql(`DELETE FROM mcp_api_key`);

      const refused = { code: 'session_required', status: 401 };
      // 1. The session row is deleted after authentication (what a TOTP reset does).
      const gone = await actorOf();
      await fd.sql(`DELETE FROM user_session WHERE id = $1`, [gone.sessionId]);
      await expect(keys.create(gone, body)).rejects.toMatchObject(refused);
      // 1b. A session id that never existed, and one that is not a uuid (a key's "mcp:<id>").
      await expect(keys.create({ ...(await actorOf()), sessionId: '00000000-0000-4000-8000-0000000000aa' }, body)).rejects.toMatchObject(refused);
      await expect(keys.create({ ...(await actorOf()), sessionId: `mcp:${ZERO_UUID}` }, body)).rejects.toMatchObject(refused);
      // 2. The owner is deactivated after authentication; the session row is still there.
      const deactivated = await actorOf();
      await fd.sql(`UPDATE app_user SET active = false WHERE id = $1`, [owner]);
      await expect(keys.create(deactivated, body)).rejects.toMatchObject(refused);
      // 3. The owner is demoted after authentication.
      await fd.sql(`UPDATE app_user SET active = true, role = 'manager' WHERE id = $1`, [owner]);
      await expect(keys.create(deactivated, body)).rejects.toMatchObject(refused);
      await fd.sql(`UPDATE app_user SET role = 'owner' WHERE id = $1`, [owner]);

      expect(await keyRows()).toBe(0);
      expect(await fd.sql(`SELECT 1 FROM audit_log WHERE action = 'mcp_key.create'`)).toEqual([]);
    });

    // The race itself: a reset holds the owner's row FOR UPDATE, deletes the sessions and revokes the keys, while create
    // runs with the actor AuthGuard already accepted. create must wait on the row lock and, after the commit, refuse.
    // Mutation: drop .for('update') in create. Its session lookup then does not wait and still sees the uncommitted
    // delete's row (READ COMMITTED); the insert waits only on the foreign key to app_user and goes on after the commit,
    // so the key exists and create resolves: the outcome assertions fail (and the barrier may time out first).
    it('create waits on a reset holding the owner row and then answers 401 without a key', async () => {
      const keys = fd.app.get(McpKeysService);
      const owner = await ownerId();
      const token = (await sessionCookieFor(fd.app, owner)).slice('hotel_session='.length);
      const actor = await fd.app.get(SessionsService).authenticate(token);
      if (!actor) throw new Error('setup: the new session did not authenticate');
      const before = (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM mcp_api_key`))[0].n;

      const reset = await fd.ta.testDb.pool.connect();
      let created: Promise<unknown> | null = null;
      try {
        await reset.query('BEGIN');
        const { rows } = await reset.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await reset.query(`SELECT id FROM app_user WHERE id = $1 FOR UPDATE`, [owner]);
        await reset.query(`DELETE FROM user_session WHERE user_id = $1`, [owner]);
        await reset.query(`UPDATE mcp_api_key SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [owner]);

        let settled = false;
        created = keys.create(actor, { name: 'Za vreme reseta', scope: 'write' }).then(
          (v) => ((settled = true), v),
          (e: unknown) => {
            settled = true;
            throw e;
          },
        );
        created.catch(() => undefined); // observed below; no unhandled rejection meanwhile
        // Barrier: create's connection waits on a lock behind this transaction (not a sleep).
        const deadline = Date.now() + 5_000;
        for (;;) {
          const [{ waiting }] = await fd.sql<{ waiting: number }>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> $1`,
            [rows[0].pid],
          );
          if (waiting >= 1) break;
          if (settled) throw new Error('create finished while the reset held the owner row: it did not wait');
          if (Date.now() > deadline) throw new Error('barrier: create never waited on the owner row');
          await new Promise<void>((r) => setTimeout(r, 20));
        }
        expect(settled).toBe(false);
      } finally {
        await reset.query('COMMIT');
        reset.release();
      }
      await expect(created).rejects.toMatchObject({ code: 'session_required', status: 401 });
      expect((await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM mcp_api_key`))[0].n).toBe(before);
      expect(await fd.sql(`SELECT 1 FROM mcp_api_key WHERE name = 'Za vreme reseta'`)).toEqual([]);
    });

    // Mutation: drop gt(expiresAt, now) from authenticate, or compare with Date.now() instead of CLOCK, and this fails.
    it('an expired key is 401: it works until expires_at and not after', async () => {
      const k = await makeKey('read', { expiresInDays: 1 });
      await fd.travel(new Date(NOW.getTime() + DAY_MS - 60_000));
      expect((await whoami(k.key)).status).toBe(200);
      await fd.travel(new Date(NOW.getTime() + DAY_MS + 60_000));
      const res = await whoami(k.key);
      expect([res.status, res.body.code]).toEqual([401, 'session_required']);
    });

    // A key is as strong as its owner now: deactivating or demoting the owner switches it off, restoring brings it back.
    // Mutation: drop eq(appUser.active, true) or eq(appUser.role, 'owner') from authenticate and this fails.
    it('a deactivated or demoted owner: the key is 401; restored, it works again', async () => {
      const k = await makeKey('read');
      const owner = await ownerId();
      expect((await whoami(k.key)).status).toBe(200);
      await fd.sql(`UPDATE app_user SET active = false WHERE id = $1`, [owner]);
      expect([(await whoami(k.key)).status]).toEqual([401]);
      await fd.sql(`UPDATE app_user SET active = true, role = 'manager' WHERE id = $1`, [owner]);
      expect([(await whoami(k.key)).status]).toEqual([401]);
      await fd.sql(`UPDATE app_user SET role = 'owner' WHERE id = $1`, [owner]);
      expect([(await whoami(k.key)).status]).toEqual([200]);
    });

    // Mutation: write last_used_at on every call (no throttle), or never, and this fails.
    it('last_used_at is written on use, at most once a minute', async () => {
      const k = await makeKey('read');
      const lastUsed = async () => (await fd.sql<{ t: string | null }>(`SELECT last_used_at::text AS t FROM mcp_api_key WHERE id = $1`, [k.id]))[0].t;
      expect(await lastUsed()).toBeNull();
      await whoami(k.key);
      const first = await lastUsed();
      expect(first).not.toBeNull();
      fd.setNow(new Date(NOW.getTime() + 30_000));
      await whoami(k.key);
      expect(await lastUsed()).toBe(first);
      fd.setNow(new Date(NOW.getTime() + 120_000));
      await whoami(k.key);
      expect(await lastUsed()).not.toBe(first);
    });

    // Mutation: record the created view with `key` (or the hash) in audit `after`, or drop the audit call, and this fails.
    it('the audit row of a new key carries name, prefix, scope and expiry, never the key or its hash', async () => {
      const k = await makeKey('write');
      const rows = await fd.sql<{ actor_user_id: string; entity_id: string; row: string }>(
        `SELECT actor_user_id, entity_id, row_to_json(a)::text AS row FROM audit_log a WHERE action = 'mcp_key.create'`,
      );
      expect(rows).toHaveLength(1);
      expect([rows[0].actor_user_id, rows[0].entity_id]).toEqual([await ownerId(), k.id]);
      expect(rows[0].row).toContain(k.keyPrefix);
      // Nothing of the key past the 8-character prefix, and not the hash.
      expect(rows[0].row).not.toContain(k.key.slice(3, 12));
      expect(rows[0].row).not.toContain(sha256Hex(k.key));
    });
  });

  describe('AuthGuard with a key', () => {
    beforeEach(async () => {
      await fd.reset({ modules: ALL_MODULES, limits: { rooms: 20, users: 10 } });
    });

    // Mutation: take the property from PropertyContext or a header, or reuse a real session id, and this fails.
    it('sets the owner of the key row, a session id that is not a session, and the key id and scope', async () => {
      const k = await makeKey('read');
      const res = await whoami(k.key);
      expect(res.status).toBe(200);
      const propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
      expect(res.body.user).toMatchObject({ id: await ownerId(), role: 'owner', propertyId, sessionId: `mcp:${k.id}` });
      expect(res.body.apiKey).toEqual({ id: k.id, scope: 'read', keyPrefix: k.keyPrefix });
      expect(await fd.sql(`SELECT 1 FROM user_session WHERE id::text = $1`, [k.id])).toEqual([]);
      // A key never becomes a cookie.
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    // Mutation: answer a bad key with another code or message than a bad session, or accept a key as a cookie, and this fails.
    it('unknown, malformed and cookie-borne keys are the same 401 as a bad session', async () => {
      const k = await makeKey('write');
      const badSession = await request(server()).get('/mcp-probe/whoami').set('Cookie', 'hotel_session=nope');
      expect([badSession.status, badSession.body.code]).toEqual([401, 'session_required']);
      const answers = [
        await whoami(`mk_${randomBytes(32).toString('base64url')}`),
        await whoami('mk_abc'),
        await whoami(`${k.key}x`),
        // The key as a session cookie: a key never becomes a session.
        await request(server()).get('/mcp-probe/whoami').set('Cookie', `hotel_session=${k.key}`),
        await request(server()).get('/mcp-probe/whoami').set('Cookie', `hotel_session=${k.key.slice(3)}`),
      ];
      for (const res of answers) expect([res.status, res.body]).toEqual([401, badSession.body]);
    });

    // Mutation: fall back to the cookie when the key is bad, or read the cookie first, and this fails.
    it('a bearer without mk_ is ignored as before; with mk_ the key decides, never the cookie next to it', async () => {
      const plain = await request(server()).get('/mcp-probe/whoami').set('Authorization', 'Bearer something-else').set('Cookie', fd.owner);
      expect([plain.status, plain.body.apiKey]).toEqual([200, null]);
      const k = await makeKey('read');
      const both = await request(server()).get('/mcp-probe/whoami').set('Authorization', bearer(k.key)).set('Cookie', fd.receptionist);
      expect([both.status, both.body.user.role, both.body.apiKey?.id]).toEqual([200, 'owner', k.id]);
      // A bad key next to a good cookie is still 401: the cookie does not rescue it.
      const bad = await request(server()).get('/mcp-probe/whoami').set('Authorization', bearer('mk_abc')).set('Cookie', fd.owner);
      expect(bad.status).toBe(401);
      // A read key next to an owner cookie still cannot write.
      const write = await request(server()).post('/mcp-probe/allowed').set('Authorization', bearer(k.key)).set('Cookie', fd.owner).send({});
      expect(write.body.code).toBe('api_key_read_only');
    });

    // One representative route per rejected category, both scopes; a valid body, so a refusal is the key rule and not validation.
    // Mutation: remove @RejectApiKey from the POST /users handler and its lines answer read_only / write_closed instead of
    // api_key_rejected, so this fails; remove the check from AuthGuard and every line fails.
    it('rejected routes: 403 api_key_rejected for both scopes, and nothing changes', async () => {
      const owner = await ownerId();
      const managerId = fd.managerId;
      const valid: Array<[string, string, object]> = [
        ['POST', '/users', { email: 'novi-vlasnik@hotel.test', name: 'Novi', role: 'owner', password: ['dugacka', 'lozinka', '123'].join('-') }],
        ['PATCH', `/users/${managerId}`, { role: 'owner', active: true }],
        ['POST', `/users/${owner}/reset-totp`, {}],
        ['POST', '/setup/activate', { code: 'x' }],
        ['GET', '/licence', {}],
        ['GET', '/auth/me', {}],
        ['POST', '/mcp-keys', { name: 'Iz ključa', scope: 'write' }],
        ['GET', '/mcp-keys', {}],
        ['POST', '/pos/devices', { name: 'Kasa' }],
        ['POST', '/cleaners', { name: 'Ana' }],
        ['PUT', '/legal-profile', { kind: 'legal_entity' }],
        ['GET', `/documents/${ZERO_UUID}/sef`, {}],
      ];
      const keys = [await makeKey('read'), await makeKey('write')];
      const before = await fd.sql<{ n: number }>(
        `SELECT (SELECT count(*) FROM app_user)::int + (SELECT count(*) FROM mcp_api_key)::int + (SELECT count(*) FROM pos_device)::int + (SELECT count(*) FROM cleaner)::int AS n`,
      );
      const wrong: string[] = [];
      for (const k of keys) {
        for (const [method, path, body] of valid) {
          const s = request(server());
          const t = method === 'GET' ? s.get(path) : method === 'PATCH' ? s.patch(path) : method === 'PUT' ? s.put(path) : s.post(path);
          const res = await (method === 'GET' ? t : t.send(body)).set('Authorization', bearer(k.key));
          if (res.status !== 403 || res.body.code !== 'api_key_rejected') wrong.push(`${k.scope} ${method} ${path}: ${res.status} ${res.body.code}`);
        }
      }
      expect(wrong).toEqual([]);
      expect(await fd.sql<{ n: number }>(
        `SELECT (SELECT count(*) FROM app_user)::int + (SELECT count(*) FROM mcp_api_key)::int + (SELECT count(*) FROM pos_device)::int + (SELECT count(*) FROM cleaner)::int AS n`,
      )).toEqual(before);
      expect((await fd.sql<{ role: string }>(`SELECT role FROM app_user WHERE id = $1`, [managerId]))[0].role).toBe('manager');
      // Positive control: the same owner, with a session, may do the first of them.
      expect((await fd.post('/users', valid[0][2], fd.owner)).status).toBe(201);
    });

    // The list is the one /users route a key may call, and it answers a short view. A session keeps the full one.
    // Mutation: return the full list (email, totpConfigured, createdAt) to a key, i.e. drop the req.apiKey branch in
    // UsersController.list, and the key set below differs; make the session call the short view and the session
    // assertions fail; put @RejectApiKey back on the class and the key gets 403.
    it('GET /users: a key of either scope reads id, name, role and active only; a session still reads the full list', async () => {
      const keys = [await makeKey('read'), await makeKey('write')];
      const [owner] = await fd.sql<{ email: string; password_hash: string; totp_secret: string | null }>(
        `SELECT email, password_hash, totp_secret FROM app_user WHERE role = 'owner' ORDER BY created_at LIMIT 1`,
      );
      const dbCount = (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM app_user`))[0].n;
      for (const k of keys) {
        const res = await request(server()).get('/users').set('Authorization', bearer(k.key));
        expect([k.scope, res.status]).toEqual([k.scope, 200]);
        expect(res.body).toHaveLength(dbCount);
        for (const u of res.body as Array<Record<string, unknown>>) {
          expect(Object.keys(u).sort()).toEqual(['active', 'id', 'name', 'role']);
        }
        // Nothing else leaks in the raw text either: the owner's address, hash or TOTP secret.
        for (const secret of [owner.email, owner.password_hash, owner.totp_secret, 'totp', 'passwordHash', 'sessions']) {
          if (secret) expect([k.scope, res.text.includes(secret)]).toEqual([k.scope, false]);
        }
      }
      // The same call by a session (owner and manager) still carries the full shape.
      for (const cookie of [fd.owner, fd.manager]) {
        const res = await fd.get('/users', cookie);
        expect(res.status).toBe(200);
        expect(Object.keys(res.body[0]).sort()).toEqual(['active', 'createdAt', 'email', 'id', 'name', 'role', 'totpConfigured']);
      }
    });

    // Mutation: drop the property predicate from UsersService.listForKey and the foreign owner shows up here.
    it("GET /users with a key lists only the key's own property", async () => {
      const home = await makeKey('read');
      await fd.withForeignProperty(async (foreign) => {
        // The helper does not delete users: ours go before it drops the foreign property and restores the index.
        try {
          await fd.sql(
            `INSERT INTO app_user (property_id, email, name, role, password_hash, totp_state) VALUES ($1, 'tudji-korisnik@hotel.test', 'Tuđ korisnik', 'owner', 'x', 'none')`,
            [foreign.propertyId],
          );
          const res = await request(server()).get('/users').set('Authorization', bearer(home.key));
          expect(res.status).toBe(200);
          expect((res.body as Array<{ name: string }>).map((u) => u.name)).not.toContain('Tuđ korisnik');
          expect(res.body).toHaveLength((await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM app_user WHERE property_id <> $1`, [foreign.propertyId]))[0].n);
        } finally {
          await fd.sql(`DELETE FROM app_user WHERE property_id = $1`, [foreign.propertyId]);
        }
      });
    });

    // Mutation: remove @RejectApiKey from the PATCH or reset-totp handler and that line is read_only/write_closed instead.
    it('the other /users routes stay rejected for a key', () => {
      const rejected = new Set(served.filter((r) => r.rejectApiKey).map((r) => r.key));
      expect(['POST /users', 'PATCH /users/:id', 'POST /users/:id/reset-totp'].filter((k) => !rejected.has(k))).toEqual([]);
      expect(rejected.has('GET /users')).toBe(false);
    });

    // Mutation: move the @RejectApiKey check after authenticate and this answers 401.
    it('a key is refused on a rejected route before it is looked up: an unknown key gets the same 403', async () => {
      const res = await request(server()).get('/mcp-keys').set('Authorization', bearer(`mk_${randomBytes(32).toString('base64url')}`));
      expect([res.status, res.body.code]).toEqual([403, 'api_key_rejected']);
    });

    // The property comes from the key's row: a header, query or body naming another property changes nothing, and a
    // key of another property sees that property, not this one. Its owner's session neither lists nor revokes ours.
    // Mutation: drop the property predicate from list or revoke, take propertyId from the body, or set req.user.propertyId
    // from PropertyContext, and this fails.
    it('another property: its key and its owner see only their own property; request fields are ignored', async () => {
      const home = await makeKey('read');
      const homeProperty = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
      await fd.withForeignProperty(async (foreign) => {
        const [{ id: foreignOwner }] = await fd.sql<{ id: string }>(
          `INSERT INTO app_user (property_id, email, name, role, password_hash, totp_state) VALUES ($1, 'tudji-vlasnik@hotel.test', 'Tuđ vlasnik', 'owner', 'x', 'none') RETURNING id`,
          [foreign.propertyId],
        );
        const foreignKey = `mk_${randomBytes(32).toString('base64url')}`;
        try {
          await fd.sql(
            `INSERT INTO mcp_api_key (property_id, user_id, name, key_prefix, key_hash, scope, expires_at) VALUES ($1, $2, 'Tuđ ključ', $3, $4, 'read', $5)`,
            [foreign.propertyId, foreignOwner, foreignKey.slice(3, 11), sha256Hex(foreignKey), new Date(NOW.getTime() + DAY_MS)],
          );
          const asked = (key: string, other: string) =>
            request(server()).get(`/mcp-probe/whoami?propertyId=${other}`).set('Authorization', bearer(key)).set('X-Property-Id', other);
          expect((await asked(home.key, foreign.propertyId)).body.user.propertyId).toBe(homeProperty);
          const theirs = await asked(foreignKey, homeProperty);
          expect([theirs.status, theirs.body.user.propertyId, theirs.body.user.id]).toEqual([200, foreign.propertyId, foreignOwner]);

          const foreignCookie = await sessionCookieFor(fd.app, foreignOwner);
          const list = await fd.get('/mcp-keys', foreignCookie);
          expect([list.status, list.body.map((k: { name: string }) => k.name)]).toEqual([200, ['Tuđ ključ']]);
          const steal = await fd.del(`/mcp-keys/${home.id}`, foreignCookie);
          expect([steal.status, steal.body.code]).toEqual([404, 'mcp_key_not_found']);
          expect((await whoami(home.key)).status).toBe(200);
          // A propertyId in the body is ignored: the new key belongs to the session user's property.
          const made = await fd.post('/mcp-keys', { name: 'Telo', scope: 'read', propertyId: homeProperty }, foreignCookie);
          expect(made.status).toBe(201);
          expect((await fd.sql<{ property_id: string }>(`SELECT property_id FROM mcp_api_key WHERE id = $1`, [made.body.id]))[0].property_id).toBe(foreign.propertyId);
          // Ours still lists only our key.
          expect((await fd.get('/mcp-keys', fd.owner)).body.map((k: { id: string }) => k.id)).toEqual([home.id]);
        } finally {
          await fd.sql(`DELETE FROM mcp_api_key WHERE property_id = $1`, [foreign.propertyId]);
          await fd.sql(`DELETE FROM audit_log WHERE property_id = $1`, [foreign.propertyId]);
          await fd.sql(`DELETE FROM user_session WHERE user_id = $1`, [foreignOwner]);
          await fd.sql(`DELETE FROM app_user WHERE id = $1`, [foreignOwner]);
        }
      });
    });

    // Mutation: put the key in a DomainError message, or log it at error level in AuthGuard, and this fails. The testing
    // logger of @nestjs/testing prints errors only, so the capture covers error-level logging (the marker proves it works).
    it('a key or its hash never appears in a response body of a refusal or in anything the app logs', async () => {
      const k = await makeKey('read');
      const written: string[] = [];
      const capture = (chunk: unknown) => {
        written.push(String(chunk));
        return true;
      };
      const out = jest.spyOn(process.stdout, 'write').mockImplementation(capture);
      const err = jest.spyOn(process.stderr, 'write').mockImplementation(capture);
      const bodies: string[] = [];
      try {
        new Logger('McpKeysSpec').error('capture-marker-7f3a');
        for (const res of [
          await whoami(k.key),
          await request(server()).post('/mcp-probe/closed').set('Authorization', bearer(k.key)).send({}),
          await request(server()).get('/mcp-keys').set('Authorization', bearer(k.key)),
          await whoami(`${k.key.slice(0, -1)}A`),
        ]) {
          bodies.push(JSON.stringify(res.body));
        }
      } finally {
        out.mockRestore();
        err.mockRestore();
      }
      // The capture worked (positive control), and saw neither the key, nor its secret part, nor its hash.
      expect(written.join('')).toContain('capture-marker-7f3a');
      for (const text of [written.join(''), ...bodies]) {
        expect(text).not.toContain(k.key.slice(3, 12));
        expect(text).not.toContain(sha256Hex(k.key));
      }
      expect(bodies).toHaveLength(4);
    });
  });

  // Wave 1 (docs/contracts/mcp-keys.md, "Talas 1"): one test per group with a valid body, checking the stored rows (not
  // the answer) changed; the read key and the closed neighbours; the audit mark; another property's rows.
  describe('wave 1: what a write key may change', () => {
    let w: Created;
    let r: Created;
    beforeEach(async () => {
      await fd.reset({ modules: ALL_MODULES, limits: { rooms: 20, users: 10 } });
      w = await makeKey('write');
      r = await makeKey('read');
    });

    function send(method: string, path: string, key: string, body: object = {}) {
      const s = request(server());
      const t = method === 'POST' ? s.post(path) : method === 'PUT' ? s.put(path) : method === 'PATCH' ? s.patch(path) : s.delete(path);
      return t.set('Authorization', bearer(key)).send(body);
    }

    // Mutation: drop @AllowApiKey from POST /unit-types, PATCH /unit-types/:id, POST /units or PATCH /units/:id and its
    // call answers 403 api_key_write_closed.
    it('units and unit types: a write key makes a type, renames it, makes a unit and deactivates it; a read key changes nothing', async () => {
      const readTry = await send('POST', '/unit-types', r.key, { code: 'RD', name: { sr: 'Čitač' }, capacity: 2 });
      expect([readTry.status, readTry.body.code]).toEqual([403, 'api_key_read_only']);
      expect(await fd.sql(`SELECT 1 FROM unit_type WHERE code = 'RD'`)).toEqual([]);

      const type = await send('POST', '/unit-types', w.key, { code: 'KEY', name: { sr: 'Iz ključa' }, capacity: 2 });
      expect(type.status).toBe(201);
      expect((await send('PATCH', `/unit-types/${type.body.id}`, w.key, { name: { sr: 'Preimenovan' } })).status).toBe(200);
      const unit = await send('POST', '/units', w.key, { name: 'K-1', unitTypeId: type.body.id });
      expect(unit.status).toBe(201);
      expect((await send('PATCH', `/units/${unit.body.id}`, w.key, { active: false })).status).toBe(200);

      const rows = await fd.sql<{ name: string; active: boolean; type_name: string; code: string }>(
        `SELECT u.name, u.active, t.name->>'sr' AS type_name, t.code FROM unit u JOIN unit_type t ON t.id = u.unit_type_id WHERE u.id = $1`,
        [unit.body.id],
      );
      expect(rows).toEqual([{ name: 'K-1', active: false, type_name: 'Preimenovan', code: 'KEY' }]);
    });

    // Mutation: drop @AllowApiKey from PUT /units/:id/cleanliness (403), the requestContext middleware in configureHttp,
    // or the via / apiKeyPrefix fields in AuditService.record (the key's row loses its mark), and this fails.
    it('cleanliness: a write key marks a unit dirty; its audit row is via mcp with the prefix, the session row is not marked', async () => {
      const { unitIds } = await fd.pricedType('DBL', 1);
      const byKey = await send('PUT', `/units/${unitIds[0]}/cleanliness`, w.key, { status: 'dirty' });
      expect(byKey.status).toBe(200);
      expect(await fd.sql(`SELECT cleanliness FROM unit WHERE id = $1`, [unitIds[0]])).toEqual([{ cleanliness: 'dirty' }]);
      const bySession = await fd.put(`/units/${unitIds[0]}/cleanliness`, { status: 'clean' }, fd.owner);
      expect(bySession.status).toBe(200);

      const owner = await ownerId();
      const rows = await fd.sql<{ actor_user_id: string; via: string | null; api_key_prefix: string | null; after: { cleanliness: string }; row: string }>(
        `SELECT actor_user_id, via, api_key_prefix, after, row_to_json(a)::text AS row FROM audit_log a WHERE action = 'housekeeping.cleanliness' ORDER BY id`,
      );
      expect(rows.map((x) => [x.actor_user_id, x.after.cleanliness, x.via, x.api_key_prefix])).toEqual([
        [owner, 'dirty', 'mcp', w.keyPrefix],
        [owner, 'clean', null, null],
      ]);
      // The prefix only: nothing of the key past it, and not its hash.
      expect(rows[0].row).not.toContain(w.key.slice(3, 12));
      expect(rows[0].row).not.toContain(sha256Hex(w.key));
      // The setup (sessions: keys, plan, type, units, prices) wrote unmarked rows; only the key's call is marked.
      expect((await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE via IS NULL`))[0].n).toBeGreaterThanOrEqual(5);
      expect(await fd.sql(`SELECT action FROM audit_log WHERE via IS NOT NULL AND action <> 'housekeeping.cleanliness'`)).toEqual([]);
    });

    // Mutation: drop @AllowApiKey from PATCH /rate-plans/:id, PUT /rate-plans/:id/days or POST /rate-plans and this fails.
    it('rates: a write key sets a plan discount and a day price, and makes a plan; the rows change', async () => {
      const { typeId, planId } = await fd.pricedType('DBL', 1);
      expect((await send('PATCH', `/rate-plans/${planId}`, w.key, { discount7Pct: 10 })).status).toBe(200);
      const days = await send('PUT', `/rate-plans/${planId}/days`, w.key, {
        scope: { kind: 'unit_type', id: typeId },
        from: '2026-12-01',
        to: '2026-12-03',
        priceMinor: 1_234_500,
      });
      expect(days.status).toBe(200);
      expect(await fd.sql(`SELECT discount_7_pct AS d FROM rate_plan WHERE id = $1`, [planId])).toEqual([{ d: 10 }]);
      const price = async (day: string) =>
        (await fd.sql<{ p: string }>(`SELECT price_minor::text AS p FROM rate_day WHERE rate_plan_id = $1 AND scope_id = $2 AND day = $3`, [planId, typeId, day]))[0]?.p;
      expect([await price('2026-11-30'), await price('2026-12-01')]).toEqual(['1000000', '1234500']);
      const made = await send('POST', '/rate-plans', w.key, { code: 'KEY', name: { sr: 'Iz ključa' } });
      expect(made.status).toBe(201);
      expect(await fd.sql(`SELECT 1 FROM rate_plan WHERE code = 'KEY'`)).toHaveLength(1);
    });

    // Rates are a tariff, not a bill ("Novac"): a booked night keeps the price it was sold at (stay_night.price_minor),
    // so a key changing day prices or the long-stay discount never changes a reservation already made. The key's own
    // booking afterwards, at the new price, is the positive control: the change was live.
    // Mutation: make RatesService (setDays or update) also rewrite stay_night of existing stays, or price the nights of
    // GET /reservations/:id from rate_day instead of stay_night, and this fails. Characterization test: it passes on the
    // code before the room assignment too (written, not mutation-run; no Docker on the machine that wrote it).
    it('rates changed by a key leave an existing reservation alone: its nights and total keep their price; a new booking gets the new one', async () => {
      const { typeId, planId } = await fd.pricedType('DBL', 2);
      const old = await fd.bookStay({ typeId, planId }, '2026-12-01', '2026-12-08');
      const nights = async (stayId: string) =>
        fd.sql<{ day: string; p: string }>(`SELECT day::text AS day, price_minor::text AS p FROM stay_night WHERE stay_id = $1 ORDER BY day`, [stayId]);
      const total = async (reservationId: string) =>
        (await request(server()).get(`/reservations/${reservationId}`).set('Authorization', bearer(r.key))).body.totalMinor as number;
      const before = await nights(old.stayId);
      expect(before).toHaveLength(7);
      expect(before.every((n) => n.p === '1000000')).toBe(true); // the oracle: pricedType's day price, no discount yet
      expect(await total(old.reservationId)).toBe(7_000_000);

      expect((await send('PATCH', `/rate-plans/${planId}`, w.key, { discount7Pct: 10 })).status).toBe(200);
      const days = await send('PUT', `/rate-plans/${planId}/days`, w.key, {
        scope: { kind: 'unit_type', id: typeId },
        from: '2026-11-25',
        to: '2026-12-15',
        priceMinor: 2_000_000,
      });
      expect(days.status).toBe(200);

      expect(await nights(old.stayId)).toEqual(before);
      expect(await total(old.reservationId)).toBe(7_000_000);
      expect(await fd.sql(`SELECT version FROM reservation WHERE id = $1`, [old.reservationId])).toEqual([{ version: old.version }]);

      const fresh = await send('POST', '/reservations', w.key, {
        source: 'front_desk',
        holder: DEFAULT_HOLDER,
        stays: [{ unitTypeId: typeId, arrival: '2026-12-01', departure: '2026-12-08', adults: 2, children: 0, ratePlanId: planId }],
      });
      expect(fresh.status).toBe(201);
      const [{ id: freshStay }] = await fd.sql<{ id: string }>(`SELECT id FROM stay WHERE reservation_id = $1`, [fresh.body.reservationId]);
      const after = await nights(freshStay);
      expect(after).toHaveLength(7);
      // The new day price (2 000 000) took effect, the 10 % discount may lower it; never the old 1 000 000.
      expect(after.filter((n) => Number(n.p) <= 1_000_000 || Number(n.p) > 2_000_000)).toEqual([]);
    });

    // Mutation: drop @AllowApiKey from POST /reservations or POST /reservations/:id/cancel and this fails.
    it('reservations: a write key books and cancels; the rows say so, made by the owner and marked via mcp', async () => {
      const { typeId, planId } = await fd.pricedType('DBL', 2);
      const booked = await send('POST', '/reservations', w.key, {
        source: 'front_desk',
        holder: DEFAULT_HOLDER,
        stays: [{ unitTypeId: typeId, arrival: '2026-11-10', departure: '2026-11-12', adults: 2, children: 0, ratePlanId: planId }],
      });
      expect(booked.status).toBe(201);
      const id = booked.body.reservationId as string;
      const [before] = await fd.sql<{ status: string; version: number; created_by: string }>(`SELECT status, version, created_by FROM reservation WHERE id = $1`, [id]);
      expect([before.status, before.created_by]).toEqual(['confirmed', await ownerId()]);

      const cancelled = await send('POST', `/reservations/${id}/cancel`, w.key, { version: before.version });
      expect(cancelled.status).toBe(200);
      expect(await fd.sql(`SELECT status FROM reservation WHERE id = $1`, [id])).toEqual([{ status: 'cancelled' }]);
      expect(
        await fd.sql(`SELECT action, via, api_key_prefix AS p FROM audit_log WHERE entity_id = $1 AND action IN ('reservation.create', 'reservation.cancel') ORDER BY id`, [id]),
      ).toEqual([
        { action: 'reservation.create', via: 'mcp', p: w.keyPrefix },
        { action: 'reservation.cancel', via: 'mcp', p: w.keyPrefix },
      ]);
    });

    // "MCP ne sme da dira novac" (owner decision): a key cancels only a reservation without money on it. The deposit is
    // taken by the front desk (a session) on the expected stay; a voided payment no longer counts.
    // Mutation: drop the byApiKey check in ReservationsService.cancel (the key's cancel answers 200 and the reservation,
    // its stay and the sold night change), or pass byApiKey: true for a session (the receptionist's cancel answers 409).
    it('cancel: a write key gets 409 api_key_reservation_has_payment on a reservation with a payment and changes nothing; a session cancels it; without money the key cancels', async () => {
      const { typeId, planId } = await fd.pricedType('DBL', 2);
      const paid = await fd.bookStay({ typeId, planId }, '2026-11-10', '2026-11-12');
      const deposit = await fd.post(`/stays/${paid.stayId}/folio/payments`, { method: 'cash', amountMinor: 100_000, key: 'dep-mcp-cancel-0001' });
      expect(deposit.status).toBe(201);
      const state = async (reservationId: string, stayId: string) => ({
        reservation: (await fd.sql(`SELECT status, version FROM reservation WHERE id = $1`, [reservationId]))[0],
        stay: (await fd.sql(`SELECT status FROM stay WHERE id = $1`, [stayId]))[0],
        sold: await fd.sql<{ day: string; sold: number }>(`SELECT day::text AS day, sold FROM inventory_day WHERE scope_id = $1 ORDER BY day`, [typeId]),
        payments: (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM payment`))[0].n,
      });
      const before = await state(paid.reservationId, paid.stayId);
      expect(before.reservation).toEqual({ status: 'confirmed', version: paid.version });
      expect(before.sold.filter((d) => d.sold > 0)).toHaveLength(2); // not vacuous: the nights are sold

      const byKey = await send('POST', `/reservations/${paid.reservationId}/cancel`, w.key, { version: paid.version });
      expect([byKey.status, byKey.body.code]).toEqual([409, 'api_key_reservation_has_payment']);
      expect(await state(paid.reservationId, paid.stayId)).toEqual(before);
      expect(await fd.sql(`SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = 'reservation.cancel'`, [paid.reservationId])).toEqual([]);

      // The front desk may: the same reservation, the same version, a session.
      const bySession = await fd.post(`/reservations/${paid.reservationId}/cancel`, { version: paid.version });
      expect(bySession.status).toBe(200);
      expect((await state(paid.reservationId, paid.stayId)).reservation).toEqual({ status: 'cancelled', version: paid.version + 1 });

      // Without money the key still cancels (wave 1 is unchanged otherwise).
      const free = await fd.bookStay({ typeId, planId }, '2026-11-20', '2026-11-21');
      const freeByKey = await send('POST', `/reservations/${free.reservationId}/cancel`, w.key, { version: free.version });
      expect(freeByKey.status).toBe(200);
      expect((await state(free.reservationId, free.stayId)).stay).toEqual({ status: 'cancelled' });
    });

    // The race behind the rule above: the key's cancel checks for payments under the reservation FOR UPDATE, so a cash
    // payment must take the reservation lock too, or it lands between the check and the commit and both succeed. The
    // cancel is held after its check (the type's inventory scope lock is taken by a side connection, and the cancel waits
    // for it when it gives the nights back); the payment starts meanwhile. The folio exists beforehand (a charge made it),
    // so the only lock the payment can wait on is the reservation's. Deterministic claim, checked while the cancel is
    // still held: the payment has NOT finished and waits on a lock (two waiters: the cancel and the payment). So the
    // payment can only commit after the cancel committed: the key's 200 was decided with no payment on the reservation.
    // A payment on a cancelled reservation is allowed (folio.e2e-spec.ts), so afterwards both answer 2xx, in that order.
    // Mutation: take the reservation FOR SHARE in FolioService.pay only for company_account again (the payment finishes
    // while the cancel is held: payDone is true and there is one waiter, so the expect inside the try fails).
    it('cancel by a key and a cash payment at once: the payment waits for the cancel, never lands between its check and its commit', async () => {
      const { typeId, planId } = await fd.pricedType('DBL', 2);
      const res = await fd.bookStay({ typeId, planId }, '2026-11-10', '2026-11-12');
      const charged = await fd.post(`/stays/${res.stayId}/folio/charges`, { kind: 'service', description: 'Mini bar', amountMinor: 5_000, key: 'chg-race-cancel-0001' });
      expect(charged.status).toBe(201);
      expect(await fd.sql(`SELECT 1 FROM folio WHERE stay_id = $1`, [res.stayId])).toHaveLength(1);
      const paymentsBefore = (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM payment`))[0].n;
      const gate = await fd.ta.testDb.pool.connect();
      const settle = (p: PromiseLike<request.Response>) =>
        Promise.resolve(p).then((r) => ({ status: r.status, code: r.body?.code as string | undefined }));
      let cancel: Promise<{ status: number; code?: string }> | undefined;
      let pay: Promise<{ status: number; code?: string }> | undefined;
      try {
        await gate.query('BEGIN');
        await gate.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [INVENTORY_SCOPE_LOCK_NS, `unit_type:${typeId}`]);
        const gatePid = (await gate.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        const waiting = async () =>
          (
            await fd.sql<{ n: number }>(
              `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pid <> $1 AND datname = current_database()`,
              [gatePid],
            )
          )[0].n;
        cancel = settle(send('POST', `/reservations/${res.reservationId}/cancel`, w.key, { version: res.version }));
        // The cancel is past its payment check and waits on the scope lock.
        for (let i = 0; i < 250 && (await waiting()) < 1; i += 1) await new Promise((r) => setTimeout(r, 20));
        expect(await waiting()).toBe(1);
        let payDone = false;
        pay = settle(fd.post(`/stays/${res.stayId}/folio/payments`, { method: 'cash', amountMinor: 100_000, key: 'pay-race-cancel-0001' }));
        void pay.then(() => (payDone = true));
        // With the lock the payment queues behind the cancel (two waiters); without it the payment finishes on its own.
        for (let i = 0; i < 250 && !payDone && (await waiting()) < 2; i += 1) await new Promise((r) => setTimeout(r, 20));
        // The claim, while the cancel is still held: the payment has not finished, nothing was paid, and it waits.
        expect([payDone, await waiting()]).toEqual([false, 2]);
        expect((await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM payment`))[0].n).toBe(paymentsBefore);
      } finally {
        await gate.query('COMMIT');
        gate.release();
      }
      const [cancelled, paid] = await Promise.all([cancel!, pay!]);
      // The cancel committed first with no payment on the reservation; the payment then went through (allowed).
      expect([cancelled, paid]).toEqual([{ status: 200, code: undefined }, { status: 201, code: undefined }]);
      expect((await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM payment`))[0].n).toBe(paymentsBefore + 1);
      expect(await fd.sql(`SELECT status FROM reservation WHERE id = $1`, [res.reservationId])).toEqual([{ status: 'cancelled' }]);
    });

    // Room assignment (docs/contracts/mcp-keys.md, "Dodela sobe"): an expected stay booked by type gets a unit of that
    // type. It writes stay.unit_id, the reservation version and an audit row, nothing of money: the deposit the front
    // desk took stays as it was, and so do the folio lines and the sold nights' prices. In-house moves stay closed.
    // Mutation: drop @AllowApiKey from POST /stays/:id/assign-unit (the key's call answers 403 api_key_write_closed), let
    // a read key through (its call stops being api_key_read_only), or open POST /stays/:id/move-unit, and this fails.
    it('assign unit: a read key gets api_key_read_only; a write key gives an expected stay its unit, the money rows do not move; move-unit stays closed', async () => {
      const { typeId, planId, unitIds } = await fd.pricedType('DBL', 2);
      const res = await fd.bookStay({ typeId, planId }, '2026-11-10', '2026-11-12');
      const deposit = await fd.post(`/stays/${res.stayId}/folio/payments`, { method: 'cash', amountMinor: 100_000, key: 'mcp-assign-dep' });
      expect(deposit.status).toBe(201);
      const money = async () => ({
        payments: await fd.sql<{ r: string }>(`SELECT row_to_json(p)::text AS r FROM payment p ORDER BY id`),
        lines: await fd.sql<{ r: string }>(`SELECT row_to_json(l)::text AS r FROM folio_line l ORDER BY id`),
        nights: await fd.sql<{ r: string }>(`SELECT row_to_json(n)::text AS r FROM stay_night n WHERE stay_id = $1 ORDER BY day`, [res.stayId]),
      });
      const before = await money();
      expect([before.payments.length, before.nights.length]).toEqual([1, 2]); // not vacuous: money is on the reservation
      const unitOf = async () => (await fd.sql<{ unit_id: string | null }>(`SELECT unit_id FROM stay WHERE id = $1`, [res.stayId]))[0].unit_id;
      expect(await unitOf()).toBeNull();
      const [{ version }] = await fd.sql<{ version: number }>(`SELECT version FROM reservation WHERE id = $1`, [res.reservationId]);
      const path = `/stays/${res.stayId}/assign-unit`;

      const byRead = await send('POST', path, r.key, { unitId: unitIds[1], version });
      expect([byRead.status, byRead.body.code]).toEqual([403, 'api_key_read_only']);
      expect(await unitOf()).toBeNull();

      const byKey = await send('POST', path, w.key, { unitId: unitIds[1], version });
      expect([byKey.status, byKey.body.unitId, byKey.body.version]).toEqual([200, unitIds[1], version + 1]);
      expect(await unitOf()).toBe(unitIds[1]);
      expect(await money()).toEqual(before);
      expect(await fd.sql(`SELECT via, api_key_prefix AS p FROM audit_log WHERE action = 'stay.assign_unit' AND entity_id = $1`, [res.stayId])).toEqual([
        { via: 'mcp', p: w.keyPrefix },
      ]);

      // A guest in the house changes unit through move-unit (a move row, a cleaning task, the room the POS finds the
      // guest by): closed to a key.
      const moved = await send('POST', `/stays/${res.stayId}/move-unit`, w.key, { unitId: unitIds[0], version: version + 1 });
      expect([moved.status, moved.body.code]).toEqual([403, 'api_key_write_closed']);
      expect(await unitOf()).toBe(unitIds[1]);
    });

    // "MCP ne sme da dira novac": every route that charges, pays, refunds, voids, corrects or documents a folio, bills a
    // company, checks a guest out (posts the nights) or closes the day refuses a write key in AuthGuard, before any
    // licence or body check. The list is also derived from the served routes, so a new money route fails here until listed.
    // Mutation: add @AllowApiKey to any W route below (e.g. POST /stays/:id/folio/payments): it answers 404/422 instead.
    it('a write key never reaches money: every money route is 403 api_key_write_closed (api_key_rejected where @RejectApiKey)', async () => {
      const MONEY: Record<string, 'api_key_write_closed' | 'api_key_rejected'> = {
        'POST /stays/:id/folio/charges': 'api_key_write_closed',
        'POST /folio-lines/:id/reverse': 'api_key_write_closed',
        'POST /stays/:id/folio/payments': 'api_key_write_closed',
        'POST /stays/:id/folio/refunds': 'api_key_write_closed',
        'POST /payments/:id/void': 'api_key_write_closed',
        'POST /stays/:id/folio/documents': 'api_key_write_closed',
        'POST /stays/:id/folio/company-invoice': 'api_key_rejected',
        'POST /documents/:id/sef': 'api_key_rejected',
        'POST /reservations/:id/card-link': 'api_key_rejected',
        'POST /business-day/close': 'api_key_write_closed',
        'POST /stays/:id/check-out': 'api_key_write_closed',
        'POST /pos/charges': 'api_key_write_closed',
        'POST /pos/charges/:key/void': 'api_key_write_closed',
      };
      const MONEY_PATH = /folio|payment|refund|business-day\/close|check-out$|\/pos\/charges|\/sef$|card-link$/;
      const found = served.filter((r) => !API_KEY_READ_METHODS.has(r.method) && MONEY_PATH.test(r.path)).map((r) => r.key);
      expect(found.sort()).toEqual(Object.keys(MONEY).sort());
      const wrong: string[] = [];
      for (const [route, code] of Object.entries(MONEY)) {
        const [method, path] = route.split(' ');
        const res = await send(method, path.replace(/:[A-Za-z0-9]+/g, ZERO_UUID), w.key, {});
        if (res.status !== 403 || res.body.code !== code) wrong.push(`${route}: ${res.status} ${res.body.code ?? ''}`);
      }
      expect(wrong).toEqual([]);
      // None of them is open to a key in the code either.
      expect(served.filter((r) => r.key in MONEY && r.allowApiKey).map((r) => r.key)).toEqual([]);
    });

    // companyId and guarantee touch billing (wave 2): a key may not send them at all, null included; a session still may.
    // Mutation: drop the req.apiKey check in ReservationsController.book, or a field from KEY_CLOSED_BOOK_FIELDS, or
    // test the value instead of the field's presence, and this fails.
    it('reservations: a key sending companyId or guarantee (even null) gets 403 api_key_field_closed and nothing is booked; a session books with them', async () => {
      const { typeId, planId } = await fd.pricedType('DBL', 3);
      const company = await fd.post('/companies', { name: 'Alfa d.o.o.', pib: '100002887' }, fd.owner);
      expect(company.status).toBe(201);
      const body = (extra: object) => ({
        source: 'front_desk',
        holder: DEFAULT_HOLDER,
        stays: [{ unitTypeId: typeId, arrival: '2026-11-10', departure: '2026-11-12', adults: 2, children: 0, ratePlanId: planId }],
        ...extra,
      });
      const reservations = async () => (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM reservation`))[0].n;

      const before = await reservations();
      const wrong: string[] = [];
      for (const extra of [{ companyId: company.body.id }, { companyId: null }, { guarantee: 'pay_at_hotel' }, { guarantee: null }]) {
        const res = await send('POST', '/reservations', w.key, body(extra));
        if (res.status !== 403 || res.body.code !== 'api_key_field_closed') wrong.push(`${JSON.stringify(extra)}: ${res.status} ${res.body.code}`);
      }
      expect(wrong).toEqual([]);
      expect(await reservations()).toBe(before);

      // Without those fields the key books (the refusal is the field, not the route).
      expect((await send('POST', '/reservations', w.key, body({}))).status).toBe(201);
      // The owner's session sends both, as before, and they are stored.
      const bySession = await fd.post('/reservations', body({ companyId: company.body.id, guarantee: 'pay_at_hotel' }), fd.owner);
      expect(bySession.status).toBe(201);
      expect(
        await fd.sql(`SELECT company_id, guarantee FROM reservation WHERE id = $1`, [bySession.body.reservationId]),
      ).toEqual([{ company_id: company.body.id, guarantee: 'pay_at_hotel' }]);
      expect(await reservations()).toBe(before + 2);
    });

    // Mutation: drop @AllowApiKey from PATCH /guests/:id (403), or add it to POST /guests, and this fails.
    // The board is read live for guests in house (the POS link charges by it), so a key may not send it, null included.
    // Mutation: drop refuseKeyFields from RatesController.update, or 'board' from its list, and this fails.
    it('rate plan board: a key sending board (even null) gets 403 api_key_field_closed and the plan is unchanged; without it the key edits; a session sets it', async () => {
      const { planId } = await fd.pricedType('DBL', 1);
      const plan = async () => (await fd.sql<{ board: string; d: number }>(`SELECT board, discount_7_pct AS d FROM rate_plan WHERE id = $1`, [planId]))[0];
      const before = await plan();
      for (const extra of [{ board: 'HB' }, { board: null }, { board: 'HB', discount7Pct: 15 }]) {
        const res = await send('PATCH', `/rate-plans/${planId}`, w.key, extra);
        expect([JSON.stringify(extra), res.status, res.body.code, res.body.details?.field]).toEqual([JSON.stringify(extra), 403, 'api_key_field_closed', 'board']);
      }
      expect(await plan()).toEqual(before);

      const edited = await send('PATCH', `/rate-plans/${planId}`, w.key, { name: { sr: 'Iz ključa' }, discount7Pct: 15 });
      expect(edited.status).toBe(200);
      expect(await plan()).toEqual({ board: before.board, d: 15 });

      const bySession = await fd.patch(`/rate-plans/${planId}`, { board: 'HB' }, fd.owner);
      expect(bySession.status).toBe(200);
      expect((await plan()).board).toBe('HB');
    });

    // The e-mail is where confirmations, card links and portal invitations go, so a key may not send it, null included.
    // Mutation: drop refuseKeyFields from GuestsController.update, or 'email' from its list, and this fails.
    it('guest email: a key sending email (even null) gets 403 api_key_field_closed and the email is unchanged; without it the key edits; a session changes it', async () => {
      const { typeId, planId } = await fd.pricedType('DBL', 1);
      const b = await fd.bookStay({ typeId, planId }, '2026-11-10', '2026-11-12');
      const [{ id: guestId }] = await fd.sql<{ id: string }>(`SELECT holder_guest_id AS id FROM reservation WHERE id = $1`, [b.reservationId]);
      const guest = async () => (await fd.sql<{ email: string | null; phone: string | null }>(`SELECT email::text AS email, phone FROM guest WHERE id = $1`, [guestId]))[0];
      expect((await guest()).email).toBe(DEFAULT_HOLDER.email);

      for (const extra of [{ email: 'drugi@example.com' }, { email: null }, { email: 'drugi@example.com', phone: '+381 60 1' }]) {
        const res = await send('PATCH', `/guests/${guestId}`, w.key, extra);
        expect([JSON.stringify(extra), res.status, res.body.code, res.body.details?.field]).toEqual([JSON.stringify(extra), 403, 'api_key_field_closed', 'email']);
      }
      expect(await guest()).toEqual({ email: DEFAULT_HOLDER.email, phone: null });

      const bySession = await fd.patch(`/guests/${guestId}`, { email: 'drugi@example.com' }, fd.owner);
      expect(bySession.status).toBe(200);
      expect((await guest()).email).toBe('drugi@example.com');
    });

    // Who reports a unit's guests to e-Turista (migration 0041): 'owner' takes them out of the hotel's reporting, so a key
    // may not send it, null included. Mutation: drop refuseKeyFields (or 'registrationParty') from UnitsController and this fails.
    it('unit registrationParty: a key sending it (even null) gets 403 api_key_field_closed on PATCH and POST; a session sets it', async () => {
      const { unitIds } = await fd.pricedType('DBL', 1);
      const party = async () => (await fd.sql<{ p: string }>(`SELECT registration_party AS p FROM unit WHERE id = $1`, [unitIds[0]]))[0].p;
      for (const extra of [{ registrationParty: 'owner' }, { registrationParty: null }, { registrationParty: 'owner', name: 'Iz ključa' }]) {
        const res = await send('PATCH', `/units/${unitIds[0]}`, w.key, extra);
        expect([JSON.stringify(extra), res.status, res.body.code, res.body.details?.field]).toEqual([JSON.stringify(extra), 403, 'api_key_field_closed', 'registrationParty']);
      }
      const made = await send('POST', '/units', w.key, { name: 'Ključ-1', registrationParty: 'owner' });
      expect([made.status, made.body.details?.field]).toEqual([403, 'registrationParty']);
      expect(await party()).toBe('operator');

      const bySession = await fd.patch(`/units/${unitIds[0]}`, { registrationParty: 'owner' }, fd.owner);
      expect([bySession.status, bySession.body.registrationParty]).toEqual([200, 'owner']);
      expect(await party()).toBe('owner');
    });

    // The e-Turista identity fields are personal data (docs/contracts/eturista.md): a key may not send any of them, null
    // included. One field per request with a valid value, so the refusal is the key rule and not validation.
    // Mutation: drop IDENTITY_FIELDS (or one of its names) from refuseKeyFields in GuestsController.update and this fails.
    it('guest identity: a key sending any identity field (even null) gets 403 api_key_field_closed naming it; the row is unchanged; its PATCH answer has no identity fields; a session sets them', async () => {
      const { typeId, planId } = await fd.pricedType('DBL', 1);
      const b = await fd.bookStay({ typeId, planId }, '2026-11-10', '2026-11-12');
      const [{ id: guestId }] = await fd.sql<{ id: string }>(`SELECT holder_guest_id AS id FROM reservation WHERE id = $1`, [b.reservationId]);
      const identity = async () =>
        (
          await fd.sql<Record<string, unknown>>(
            `SELECT sex, birth_date::text AS birth_date, citizenship, document_type, document_number_enc, document_last4, address FROM guest WHERE id = $1`,
            [guestId],
          )
        )[0];
      const empty = { sex: null, birth_date: null, citizenship: null, document_type: null, document_number_enc: null, document_last4: null, address: null };
      expect(await identity()).toEqual(empty);

      const wrong: string[] = [];
      for (const [field, value] of Object.entries(IDENTITY_SAMPLE)) {
        for (const extra of [{ [field]: value }, { [field]: null }, { phone: '+381 60 2', [field]: value }]) {
          const res = await send('PATCH', `/guests/${guestId}`, w.key, extra);
          if (res.status !== 403 || res.body.code !== 'api_key_field_closed' || res.body.details?.field !== field) {
            wrong.push(`${JSON.stringify(extra)}: ${res.status} ${res.body.code} ${res.body.details?.field}`);
          }
        }
      }
      expect(wrong).toEqual([]);
      expect(Object.keys(IDENTITY_SAMPLE)).toHaveLength(6);
      expect(await identity()).toEqual(empty);
      expect((await fd.sql(`SELECT phone FROM guest WHERE id = $1`, [guestId]))[0]).toEqual({ phone: null });

      // A session sets them (positive control); the key's own answer then still has none of them.
      expect((await fd.patch(`/guests/${guestId}`, IDENTITY_SAMPLE, fd.owner)).status).toBe(200);
      expect((await identity()).address).toBe(IDENTITY_SAMPLE.address);
      const byKey = await send('PATCH', `/guests/${guestId}`, w.key, { phone: '+381 60 3' });
      expect(byKey.status).toBe(200);
      expect(identityFields(byKey.body)).toEqual([]);
      for (const v of [IDENTITY_SAMPLE.documentNumber, IDENTITY_SAMPLE.address, IDENTITY_SAMPLE.birthDate]) expect(byKey.text).not.toContain(v);
    });

    // The holder of a booking goes through the guest field rules, but the identity fields are read only on PATCH /guests/:id;
    // refuseKeyFields sees only the top level of the body, so this is what keeps holder.documentNumber from a key.
    // Mutation: have book read the holder's identity fields (`identity` in parseGuestInput) and write them in its guest
    // insert (reservations.service.ts), and this fails.
    it('a key booking with identity fields on the holder: booked, and the new guest has none of them', async () => {
      const { typeId, planId } = await fd.pricedType('DBL', 1);
      const res = await send('POST', '/reservations', w.key, {
        source: 'front_desk',
        holder: { ...DEFAULT_HOLDER, ...IDENTITY_SAMPLE },
        stays: [{ unitTypeId: typeId, arrival: '2026-11-10', departure: '2026-11-12', adults: 2, children: 0, ratePlanId: planId }],
      });
      expect(res.status).toBe(201);
      expect(
        await fd.sql(
          `SELECT g.sex, g.birth_date, g.citizenship, g.document_type, g.document_number_enc, g.document_last4, g.address
             FROM reservation r JOIN guest g ON g.id = r.holder_guest_id WHERE r.id = $1`,
          [res.body.reservationId],
        ),
      ).toEqual([{ sex: null, birth_date: null, citizenship: null, document_type: null, document_number_enc: null, document_last4: null, address: null }]);
    });

    it('guests: a write key corrects a guest phone; making a guest stays closed', async () => {
      const { typeId, planId } = await fd.pricedType('DBL', 1);
      const b = await fd.bookStay({ typeId, planId }, '2026-11-10', '2026-11-12');
      const [{ id: guestId }] = await fd.sql<{ id: string }>(`SELECT holder_guest_id AS id FROM reservation WHERE id = $1`, [b.reservationId]);
      const res = await send('PATCH', `/guests/${guestId}`, w.key, { phone: '+381 60 123 4567' });
      expect(res.status).toBe(200);
      expect(await fd.sql(`SELECT phone FROM guest WHERE id = $1`, [guestId])).toEqual([{ phone: '+381 60 123 4567' }]);
      const create = await send('POST', '/guests', w.key, { firstName: 'Novi', lastName: 'Gost' });
      expect([create.status, create.body.code]).toEqual([403, 'api_key_write_closed']);
      expect(await fd.sql(`SELECT 1 FROM guest WHERE first_name = 'Novi'`)).toEqual([]);
    });

    // Mutation: drop @AllowApiKey from POST /site/pages or PUT /site/pages/:id, or add it to PUT /site/settings,
    // DELETE /site/pages/:id, POST /site/publish or POST /site/rollback, and this fails.
    it('site: a write key adds a page and renames it; settings, delete, publish and rollback stay closed', async () => {
      const page = await send('POST', '/site/pages', w.key, { slug: 'nasa-prica', title: { sr: 'Naša priča' } });
      expect(page.status).toBe(201);
      const [row] = await fd.sql<{ id: string; title: string }>(`SELECT id, title->>'sr' AS title FROM site_page WHERE slug = 'nasa-prica'`);
      expect(row.title).toBe('Naša priča');
      const renamed = await send('PUT', `/site/pages/${row.id}`, w.key, { slug: 'nasa-prica', title: { sr: 'O nama' } });
      expect(renamed.status).toBe(200);
      expect(await fd.sql(`SELECT title->>'sr' AS t FROM site_page WHERE id = $1`, [row.id])).toEqual([{ t: 'O nama' }]);
      for (const [method, path] of [['PUT', '/site/settings'], ['DELETE', `/site/pages/${row.id}`], ['POST', '/site/publish'], ['POST', '/site/rollback']]) {
        const res = await send(method, path, w.key, {});
        expect([method, path, res.status, res.body.code]).toEqual([method, path, 403, 'api_key_write_closed']);
      }
      expect(await fd.sql(`SELECT 1 FROM site_page WHERE id = $1`, [row.id])).toHaveLength(1);
    });

    // Wave 2 and the stay routes stay closed; a valid body, so the refusal is the key rule and not validation. The
    // audit count is the oracle (each of these writes one), and the same payment by a session is its positive control.
    // Mutation: put @AllowApiKey on POST /stays/:id/folio/payments, POST /business-day/close or any route below and this fails.
    it('closed neighbours (folio, payments, closing the day, quote, company, stay changes) answer 403 api_key_write_closed and change nothing', async () => {
      const { typeId, planId, unitIds } = await fd.pricedType('DBL', 2);
      const guest = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-04');
      const stayBody = { unitTypeId: typeId, arrival: '2026-11-10', departure: '2026-11-12', adults: 2, children: 0, ratePlanId: planId };
      const cases: Array<[string, string, object]> = [
        ['POST', `/stays/${guest.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: 'mcp-pay-wave1' }],
        ['POST', `/stays/${guest.stayId}/folio/refunds`, { method: 'cash', amountMinor: 1_000, key: 'mcp-ref-wave1' }],
        ['POST', `/stays/${guest.stayId}/folio/documents`, { kind: 'receipt', key: 'mcp-doc-wave1' }],
        ['POST', '/business-day/close', {}],
        ['POST', '/reservations/quote', { stays: [stayBody] }],
        ['POST', `/reservations/${guest.reservationId}/company`, { companyId: null, version: guest.version }],
        ['POST', `/reservations/${guest.reservationId}/note`, { note: 'Kasni dolazak', version: guest.version }],
        ['POST', `/stays/${guest.stayId}/check-out`, { version: guest.version }],
        ['POST', `/stays/${guest.stayId}/move-unit`, { unitId: unitIds[1], version: guest.version }],
        ['POST', `/stays/${guest.stayId}/change-dates`, { departure: '2026-11-05', version: guest.version }],
        ['POST', '/guests', { firstName: 'Novi', lastName: 'Gost' }],
      ];
      const audits = async () => (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log`))[0].n;
      const before = await audits();
      const wrong: string[] = [];
      for (const [method, path, body] of cases) {
        const res = await send(method, path, w.key, body);
        if (res.status !== 403 || res.body.code !== 'api_key_write_closed') wrong.push(`${method} ${path}: ${res.status} ${res.body.code}`);
      }
      expect(wrong).toEqual([]);
      expect(await audits()).toBe(before);
      expect(await fd.sql(`SELECT status FROM stay WHERE id = $1`, [guest.stayId])).toEqual([{ status: 'in_house' }]);
      // Positive control of the oracle: the same payment by a session is recorded.
      expect((await fd.post(`/stays/${guest.stayId}/folio/payments`, cases[0][2])).status).toBe(201);
      expect(await audits()).toBeGreaterThan(before);
    });

    // The property comes from the key's row; another property's ids are not found and its rows do not change.
    // Mutation: drop the property predicate from cancel, guests.update, setCleanliness, updateUnit, updateType or
    // the property predicates of assignUnit (stay lookup and reservation lock together) and this fails.
    it("another property's rows: a write key gets 404 on each open route and nothing changes there", async () => {
      await fd.withForeignProperty(async (foreign) => {
        const [{ id: foreignGuest }] = await fd.sql<{ id: string }>(`SELECT id FROM guest WHERE property_id = $1`, [foreign.propertyId]);
        const cases: Array<[string, string, object]> = [
          ['POST', `/reservations/${foreign.reservationId}/cancel`, { version: foreign.version }],
          ['PATCH', `/guests/${foreignGuest}`, { phone: '+381 11 000 000' }],
          ['PUT', `/units/${foreign.unitId}/cleanliness`, { status: 'dirty' }],
          ['PATCH', `/units/${foreign.unitId}`, { name: 'Oteta' }],
          ['PATCH', `/unit-types/${foreign.typeId}`, { capacity: 5 }],
        ];
        const wrong: string[] = [];
        for (const [method, path, body] of cases) {
          const res = await send(method, path, w.key, body);
          if (res.status !== 404) wrong.push(`${method} ${path}: ${res.status} ${res.body.code}`);
        }
        expect(wrong).toEqual([]);
        // The code, not only 404: the foreign unit has its own property predicate, so unit_not_found would hide a stay
        // lookup without one.
        const assign = await send('POST', `/stays/${foreign.stayId}/assign-unit`, w.key, { unitId: foreign.unitId, version: foreign.version });
        expect([assign.status, assign.body.code]).toEqual([404, 'stay_not_found']);
        expect(
          await fd.sql(
            `SELECT r.status, g.phone, u.name, u.cleanliness, t.capacity
               FROM reservation r, guest g, unit u, unit_type t
              WHERE r.id = $1 AND g.id = $2 AND u.id = $3 AND t.id = $4`,
            [foreign.reservationId, foreignGuest, foreign.unitId, foreign.typeId],
          ),
        ).toEqual([{ status: 'confirmed', phone: null, name: 'Tuđa jedinica', cleanliness: 'clean', capacity: 2 }]);
        expect(await fd.sql(`SELECT 1 FROM audit_log WHERE property_id = $1`, [foreign.propertyId])).toEqual([]);
      });
    });
  });

  // Wave 2 (docs/contracts/mcp-keys.md, "Talas 2"): the routes that carry no money. One test for the gate of every
  // route, one per group with a valid body (the stored rows change, the audit row is marked), one for the neighbours.
  describe('wave 2: housekeeping, maintenance, blocks, booking requests, companies, iCal resolving', () => {
    let w: Created;
    let r: Created;
    beforeEach(async () => {
      await fd.reset({ modules: ALL_MODULES, limits: { rooms: 20, users: 10 } });
      w = await makeKey('write');
      r = await makeKey('read');
    });

    function send(method: string, path: string, key: string, body: object = {}) {
      const s = request(server());
      const t = method === 'POST' ? s.post(path) : method === 'PUT' ? s.put(path) : method === 'PATCH' ? s.patch(path) : s.delete(path);
      return t.set('Authorization', bearer(key)).send(body);
    }
    const marked = async (action: string) =>
      fd.sql<{ via: string | null; api_key_prefix: string | null }>(`SELECT via, api_key_prefix FROM audit_log WHERE action = $1 ORDER BY id`, [action]);

    // Mutation: drop @AllowApiKey from any wave 2 handler and its write-key line answers api_key_write_closed; let a read
    // key through and its line stops being api_key_read_only.
    it('every wave 2 route: a read key gets api_key_read_only, a write key reaches the handler (no key code, no 401, no crash)', async () => {
      expect(WAVE_2).toHaveLength(15);
      const wrong: string[] = [];
      for (const route of WAVE_2) {
        const [method, template] = route.split(' ');
        const path = template.replace(/:[A-Za-z0-9]+/g, ZERO_UUID);
        const asRead = await send(method, path, r.key);
        if (asRead.status !== 403 || asRead.body.code !== 'api_key_read_only') wrong.push(`read ${route}: ${asRead.status} ${asRead.body.code}`);
        const asWrite = await send(method, path, w.key);
        if (asWrite.status === 401 || asWrite.status >= 500 || KEY_CODES.has(asWrite.body?.code ?? '')) wrong.push(`write ${route}: ${asWrite.status} ${asWrite.body?.code}`);
      }
      expect(wrong).toEqual([]);
    });

    // Mutation: drop @AllowApiKey from POST /housekeeping/tasks, .../assign or .../done and its call answers 403.
    it('housekeeping: a write key makes a task, gives it to a cleaner and marks it done; the rows and the audit say so', async () => {
      const { unitIds } = await fd.pricedType('DBL', 1);
      const cleaner = await fd.post('/cleaners', { name: 'Ana' }, fd.manager);
      expect(cleaner.status).toBe(201);
      const task = await send('POST', '/housekeeping/tasks', w.key, { unitId: unitIds[0], note: 'Iz ključa' });
      expect(task.status).toBe(201);
      expect((await send('POST', `/housekeeping/tasks/${task.body.id}/assign`, w.key, { cleanerId: cleaner.body.id })).status).toBe(200);
      expect(await fd.sql(`SELECT cleaner_id FROM housekeeping_task WHERE id = $1`, [task.body.id])).toEqual([{ cleaner_id: cleaner.body.id }]);
      expect((await send('POST', `/housekeeping/tasks/${task.body.id}/done`, w.key)).status).toBe(200);
      expect(await fd.sql(`SELECT status FROM housekeeping_task WHERE id = $1`, [task.body.id])).toEqual([{ status: 'done' }]);
      for (const action of ['housekeeping.task_created', 'housekeeping.task_assigned', 'housekeeping.task_done']) {
        expect([action, await marked(action)]).toEqual([action, [{ via: 'mcp', api_key_prefix: w.keyPrefix }]]);
      }
      // Assigning issued no link: rotating the cleaner's token stays for people only.
      expect((await send('POST', `/cleaners/${cleaner.body.id}/rotate`, w.key)).body.code).toBe('api_key_rejected');
    });

    // Mutation: drop @AllowApiKey from POST /maintenance/issues or POST /maintenance/issues/:id/status and this fails.
    it('maintenance: a write key reports an issue and changes its status', async () => {
      const { unitIds } = await fd.pricedType('DBL', 1);
      const issue = await send('POST', '/maintenance/issues', w.key, { key: 'mcp-issue-00001', unitId: unitIds[0], title: 'Curi slavina', severity: 'normal' });
      expect(issue.status).toBe(201);
      expect((await send('POST', `/maintenance/issues/${issue.body.id}/status`, w.key, { status: 'in_progress' })).status).toBe(200);
      expect(await fd.sql(`SELECT status FROM maintenance_issue WHERE id = $1`, [issue.body.id])).toEqual([{ status: 'in_progress' }]);
      expect(await marked('maintenance.issue_created')).toEqual([{ via: 'mcp', api_key_prefix: w.keyPrefix }]);
      expect(await marked('maintenance.issue_status')).toEqual([{ via: 'mcp', api_key_prefix: w.keyPrefix }]);
    });

    // Mutation: drop @AllowApiKey from POST /units/:unitId/blocks (403), or add it to the DELETE (the delete is 204 and
    // the row is gone), and this fails.
    it('unit blocks: a write key makes a block; deleting one stays closed and the row remains', async () => {
      const { unitIds } = await fd.pricedType('DBL', 1);
      const made = await send('POST', `/units/${unitIds[0]}/blocks`, w.key, { from: '2026-12-10', to: '2026-12-12', reason: 'other' });
      expect(made.status).toBe(201);
      expect(await fd.sql(`SELECT reason FROM unit_block WHERE id = $1`, [made.body.id])).toEqual([{ reason: 'other' }]);
      expect(await marked('unit_block.create')).toEqual([{ via: 'mcp', api_key_prefix: w.keyPrefix }]);
      const del = await send('DELETE', `/units/${unitIds[0]}/blocks/${made.body.id}`, w.key);
      expect([del.status, del.body.code]).toEqual([403, 'api_key_write_closed']);
      expect(await fd.sql(`SELECT 1 FROM unit_block WHERE id = $1`, [made.body.id])).toHaveLength(1);
      // Positive control: the owner's session removes it.
      expect((await fd.del(`/units/${unitIds[0]}/blocks/${made.body.id}`, fd.owner)).status).toBe(204);
    });

    // Mutation: drop @AllowApiKey from POST /companies, PUT /companies/:id or POST /companies/:id/deactivate and this fails.
    it('companies: a write key makes, changes and deactivates a company; the row follows and the audit is marked', async () => {
      const made = await send('POST', '/companies', w.key, { name: 'Alfa d.o.o.', pib: '100002887' });
      expect(made.status).toBe(201);
      expect((await send('PUT', `/companies/${made.body.id}`, w.key, { name: 'Alfa promet d.o.o.', pib: '100002887' })).status).toBe(200);
      expect(await fd.sql(`SELECT name, active FROM company WHERE id = $1`, [made.body.id])).toEqual([{ name: 'Alfa promet d.o.o.', active: true }]);
      expect((await send('POST', `/companies/${made.body.id}/deactivate`, w.key)).status).toBe(200);
      expect(await fd.sql(`SELECT active FROM company WHERE id = $1`, [made.body.id])).toEqual([{ active: false }]);
      for (const action of ['company.create', 'company.update', 'company.deactivate']) {
        expect([action, await marked(action)]).toEqual([action, [{ via: 'mcp', api_key_prefix: w.keyPrefix }]]);
      }
    });

    // A key confirms a booking request only with pay_at_hotel; card_link and bank_transfer are the same refusal as on
    // POST /reservations (403 api_key_field_closed, details.field guarantee), given before the request is looked up, so
    // an unknown id is enough to tell the refusal from the pass. A session keeps every guarantee.
    // Mutation: drop the guarantee check in BookingRequestsController.confirm, or test only for presence of the field
    // (pay_at_hotel refused too), and a line of this fails.
    it('booking request confirm: a key with card_link or bank_transfer gets api_key_field_closed; pay_at_hotel reaches the request; a session is untouched', async () => {
      const confirm = (key: string, guarantee: unknown) =>
        send('POST', `/booking-requests/${ZERO_UUID}/confirm`, key, { key: 'mcp-confirm-0001', guarantee, ratePlanId: ZERO_UUID });
      for (const guarantee of ['card_link', 'bank_transfer']) {
        const res = await confirm(w.key, guarantee);
        expect([guarantee, res.status, res.body.code, res.body.details?.field]).toEqual([guarantee, 403, 'api_key_field_closed', 'guarantee']);
      }
      // Same code and field as the refusal on POST /reservations.
      const booked = await send('POST', '/reservations', w.key, { guarantee: 'card_link' });
      expect([booked.status, booked.body.code, booked.body.details?.field]).toEqual([403, 'api_key_field_closed', 'guarantee']);
      // pay_at_hotel passes the key rule (the unknown request is then 404, not a key refusal).
      const ok = await confirm(w.key, 'pay_at_hotel');
      expect([ok.status === 403, ok.body.code === 'api_key_field_closed']).toEqual([false, false]);
      // A session sends card_link as before: not the key refusal.
      for (const guarantee of ['card_link', 'bank_transfer']) {
        const res = await fd.post(`/booking-requests/${ZERO_UUID}/confirm`, { key: 'mcp-confirm-0001', guarantee, ratePlanId: ZERO_UUID }, fd.owner);
        expect([guarantee, res.body.code === 'api_key_field_closed']).toEqual([guarantee, false]);
      }
      expect(await fd.sql(`SELECT 1 FROM audit_log WHERE via = 'mcp' AND action LIKE 'booking_request.%'`)).toEqual([]);
    });

    // SEF and payment terms are invoice settings: a key may not send them, null included; a PUT by a key (a full
    // description) keeps the stored values instead of resetting them to the defaults; a session sets and resets as before.
    // Mutation: drop refuseKeyFields from CompaniesController.create or update, or a name from KEY_CLOSED_COMPANY_FIELDS,
    // or ignore keepTerms in CompaniesService.update (sef_enabled falls to false, terms to 15), and this fails.
    it('companies: a key may not send sefEnabled or paymentTermsDays; its PUT keeps both; a session still changes them', async () => {
      const made = await fd.post('/companies', { name: 'Alfa d.o.o.', pib: '100002887', sefEnabled: true, paymentTermsDays: 45 }, fd.owner);
      expect(made.status).toBe(201);
      const id = made.body.id as string;
      const terms = async () => (await fd.sql<{ sef_enabled: boolean; payment_terms_days: number; name: string }>(`SELECT sef_enabled, payment_terms_days, name FROM company WHERE id = $1`, [id]))[0];
      expect(await terms()).toEqual({ sef_enabled: true, payment_terms_days: 45, name: 'Alfa d.o.o.' });

      const wrong: string[] = [];
      for (const extra of [{ sefEnabled: false }, { sefEnabled: null }, { paymentTermsDays: 0 }, { paymentTermsDays: null }, { sefEnabled: true, paymentTermsDays: 45 }]) {
        for (const [method, path, body] of [
          ['POST', '/companies', { name: 'Beta d.o.o.', country: 'DE', ...extra }],
          ['PUT', `/companies/${id}`, { name: 'Alfa d.o.o.', pib: '100002887', ...extra }],
        ] as Array<[string, string, object]>) {
          const res = await send(method, path, w.key, body);
          if (res.status !== 403 || res.body.code !== 'api_key_field_closed') wrong.push(`${method} ${JSON.stringify(extra)}: ${res.status} ${res.body.code}`);
        }
      }
      expect(wrong).toEqual([]);
      expect(await terms()).toEqual({ sef_enabled: true, payment_terms_days: 45, name: 'Alfa d.o.o.' });
      expect(await fd.sql(`SELECT 1 FROM company WHERE name = 'Beta d.o.o.'`)).toEqual([]);

      // A PUT by the key without those fields changes the name and leaves SEF and the terms as they were.
      expect((await send('PUT', `/companies/${id}`, w.key, { name: 'Alfa promet d.o.o.', pib: '100002887' })).status).toBe(200);
      expect(await terms()).toEqual({ sef_enabled: true, payment_terms_days: 45, name: 'Alfa promet d.o.o.' });
      // A POST by the key without them takes the defaults of a new company.
      const created = await send('POST', '/companies', w.key, { name: 'Gama d.o.o.', country: 'DE' });
      expect(created.status).toBe(201);
      expect(await fd.sql(`SELECT sef_enabled, payment_terms_days FROM company WHERE id = $1`, [created.body.id])).toEqual([{ sef_enabled: false, payment_terms_days: 15 }]);

      // Positive control: the owner's session changes both, and a session PUT without them still resets to the defaults.
      expect((await fd.put(`/companies/${id}`, { name: 'Alfa promet d.o.o.', pib: '100002887', sefEnabled: false, paymentTermsDays: 30 }, fd.owner)).status).toBe(200);
      expect(await terms()).toEqual({ sef_enabled: false, payment_terms_days: 30, name: 'Alfa promet d.o.o.' });
      expect((await fd.put(`/companies/${id}`, { name: 'Alfa promet d.o.o.', pib: '100002887' }, fd.owner)).status).toBe(200);
      expect(await terms()).toEqual({ sef_enabled: false, payment_terms_days: 15, name: 'Alfa promet d.o.o.' });
    });

    // `resolved` also removes the unit's block, which a person may have made: closed to a key, before any change. The
    // other statuses work for a key; a session resolves as before and the block goes.
    // Mutation: drop the status check from MaintenanceController.setStatus (the key's resolved is 200 and the block is
    // gone), or refuse every status (in_progress fails), and this fails.
    it('maintenance status: a key may not set resolved (403 api_key_field_closed, issue and block untouched); in_progress works; a session resolves and the block goes', async () => {
      const { unitIds } = await fd.pricedType('DBL', 1);
      const issue = await fd.post('/maintenance/issues', { key: 'mcp-issue-00002', unitId: unitIds[0], title: 'Klima', severity: 'high', outOfOrderUntil: '2026-11-20' });
      expect(issue.status).toBe(201);
      const state = async () => fd.sql<{ status: string; has_block: boolean }>(`SELECT status, block_id IS NOT NULL AS has_block FROM maintenance_issue WHERE id = $1`, [issue.body.id]);
      const blocks = async () => (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM unit_block WHERE unit_id = $1`, [unitIds[0]]))[0].n;
      expect(await state()).toEqual([{ status: 'open', has_block: true }]);
      expect(await blocks()).toBe(1);

      const audits = async () => (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log`))[0].n;
      const before = await audits();
      const refused = await send('POST', `/maintenance/issues/${issue.body.id}/status`, w.key, { status: 'resolved' });
      expect([refused.status, refused.body.code, refused.body.details?.field]).toEqual([403, 'api_key_field_closed', 'status']);
      expect(await state()).toEqual([{ status: 'open', has_block: true }]);
      expect(await blocks()).toBe(1);
      expect(await audits()).toBe(before);

      expect((await send('POST', `/maintenance/issues/${issue.body.id}/status`, w.key, { status: 'in_progress' })).status).toBe(200);
      expect(await state()).toEqual([{ status: 'in_progress', has_block: true }]);
      expect(await blocks()).toBe(1);

      expect((await fd.post(`/maintenance/issues/${issue.body.id}/status`, { status: 'resolved' }, fd.owner)).status).toBe(200);
      expect(await state()).toEqual([{ status: 'resolved', has_block: false }]);
      expect(await blocks()).toBe(0);
    });

    // Booking requests arrive from the hub; the request is handed to the installation's own request.new handler, as
    // test/booking-requests.e2e-spec.ts does.
    describe('booking requests and iCal, with the real flows', () => {
      const GUEST = { firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com', language: 'en' };
      let typeId: string;
      let planId: string;
      let unitIds: string[];

      beforeEach(async () => {
        ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 2));
      });

      async function receive(): Promise<string> {
        const propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
        const requestId = randomUUID();
        const msg: RequestNew = {
          id: randomUUID(),
          type: 'request.new',
          at: NOW.toISOString(),
          payload: {
            requestId,
            source: 'website',
            guest: GUEST,
            unitTypeId: typeId,
            arrival: '2026-11-10',
            departure: '2026-11-12',
            adults: 2,
            children: 0,
            note: 'Kasni dolazak',
            quotedTotalMinor: 2_000_000,
            receivedAt: NOW.toISOString(),
          },
        };
        const handler = fd.app.get(HubInboundRegistry).get('request.new');
        if (!handler) throw new Error('no request.new handler is registered');
        await fd.app.get<Db>(DB).transaction((tx) => handler(tx, propertyId, msg));
        return (await fd.sql<{ id: string }>(`SELECT id FROM booking_request WHERE hub_request_id = $1`, [requestId]))[0].id;
      }
      const requestRow = async (id: string) =>
        (await fd.sql<{ status: string; reservation_id: string | null; guarantee: string | null }>(`SELECT status, reservation_id, guarantee FROM booking_request WHERE id = $1`, [id]))[0];

      // Mutation: drop @AllowApiKey from confirm, offer-alternative or decline (403), the via mark from the audit row, or the
      // pay_at_hotel exception in the controller (confirm 403), and this fails.
      it('a write key confirms (pay_at_hotel), offers an alternative and declines; the rows, the guest mail and the audit via mcp say so', async () => {
        const toConfirm = await receive();
        const toOffer = await receive();
        const toDecline = await receive();

        const confirmed = await send('POST', `/booking-requests/${toConfirm}/confirm`, w.key, { key: 'mcp-confirm-0002', guarantee: 'pay_at_hotel', ratePlanId: planId });
        expect([confirmed.status, confirmed.body.status]).toEqual([200, 'confirmed']);
        const row = await requestRow(toConfirm);
        expect([row.status, row.guarantee, row.reservation_id === null]).toEqual(['confirmed', 'pay_at_hotel', false]);
        expect(await fd.sql(`SELECT status FROM reservation WHERE id = $1`, [row.reservation_id])).toEqual([{ status: 'confirmed' }]);

        const offered = await send('POST', `/booking-requests/${toOffer}/offer-alternative`, w.key, {
          key: 'mcp-offer-0002',
          message: 'Imamo slobodnu sobu nedelju dana kasnije.',
          arrival: '2026-11-17',
          departure: '2026-11-19',
        });
        expect([offered.status, offered.body.status]).toEqual([200, 'offered_alternative']);
        expect((await requestRow(toOffer)).status).toBe('offered_alternative');

        const declined = await send('POST', `/booking-requests/${toDecline}/decline`, w.key, { key: 'mcp-decline-0002', reason: 'Popunjeni smo.' });
        expect([declined.status, declined.body.status]).toEqual([200, 'declined']);
        expect((await requestRow(toDecline)).status).toBe('declined');

        for (const [action, id] of [['booking_request.confirmed', toConfirm], ['booking_request.offered_alternative', toOffer], ['booking_request.declined', toDecline]]) {
          expect([action, await fd.sql(`SELECT via, api_key_prefix FROM audit_log WHERE action = $1 AND entity_id = $2`, [action, id])]).toEqual([action, [{ via: 'mcp', api_key_prefix: w.keyPrefix }]]);
        }
        // The guest got the mail of the decline and of the offer (the outbox), as with a session.
        expect(await fd.sql(`SELECT recipient FROM outbox_message WHERE template = 'booking_request_declined'`)).toEqual([{ recipient: 'ana@example.com' }]);
        expect(await fd.sql(`SELECT recipient FROM outbox_message WHERE template = 'booking_request_alternative'`)).toEqual([{ recipient: 'ana@example.com' }]);
      });

      // The iCal pull runs through the real scheduler with a fake resolver and transport (no network), as in
      // test/ical-calendar.e2e-spec.ts.
      let calendar = '';
      const fakeRequest = (options: RequestOptions, cb: (res: IncomingMessage) => void) => {
        const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
        req.destroy = () => undefined;
        req.end = () => {
          (options.lookup as unknown as (host: string, opts: object, cb: (err: Error | null, address: unknown) => void) => void)(String(options.hostname), {}, (err) => {
            if (err) {
              req.emit('error', err);
              return;
            }
            cb(Object.assign(Readable.from([Buffer.from(calendar)]), { statusCode: 200, headers: {} }) as unknown as IncomingMessage);
          });
        };
        return req;
      };
      const cal = (events: Array<[string, string, string, string?]>) =>
        [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//test//EN',
          ...events.flatMap(([uid, from, to, status]) => [
            'BEGIN:VEVENT',
            `UID:${uid}`,
            `DTSTART;VALUE=DATE:${from.split('-').join('')}`,
            `DTEND;VALUE=DATE:${to.split('-').join('')}`,
            ...(status ? [`STATUS:${status}`] : []),
            'END:VEVENT',
          ]),
          'END:VCALENDAR',
          '',
        ].join('\r\n');
      const FEED_URL = 'https://cal.example.test/airbnb/SECRET-mcp-2.ics';
      async function feed(unitId: string): Promise<string> {
        fd.app.get(IcalFetcher).deps = {
          lookup: async () => [{ address: '93.184.216.34', family: 4 as const }],
          request: fakeRequest as unknown as typeof import('node:https').request,
        };
        // Making a feed is for a person only (a key gets api_key_rejected), so the session does it.
        const res = await fd.post('/ical/feeds', { unitId, direction: 'import', channel: 'airbnb', url: FEED_URL }, fd.manager);
        expect(res.status).toBe(201);
        return res.body.feed.id as string;
      }
      async function pull(events: Array<[string, string, string, string?]>): Promise<void> {
        calendar = cal(events);
        await fd.sql(`UPDATE ical_feed SET next_pull_at = '2000-01-01', lease_until = NULL`);
        expect((await fd.app.get(IcalSyncScheduler).runOnce()).pulled).toBe(1);
      }
      const keyOf = async (feedId: string, from: string) =>
        (await fd.sql<{ key: string }>(`SELECT key FROM ical_event WHERE feed_id = $1 AND night_from = $2::date`, [feedId, from]))[0].key;

      // Mutation: drop @AllowApiKey from POST /ical/feeds/:id/refresh (403), or the key's path to the pull, and this fails.
      it('iCal refresh: a write key pulls the feed now; the event and its block are stored (refresh writes no audit row of its own)', async () => {
        const feedId = await feed(unitIds[0]);
        calendar = cal([['a1', '2026-11-10', '2026-11-13']]);
        expect(await fd.sql(`SELECT 1 FROM ical_event WHERE feed_id = $1`, [feedId])).toEqual([]);
        const res = await send('POST', `/ical/feeds/${feedId}/refresh`, w.key);
        expect([res.status, res.body.id, res.body.status, res.body.activeEvents]).toEqual([200, feedId, 'ok', 1]);
        expect(await fd.sql(`SELECT 1 FROM ical_event WHERE feed_id = $1`, [feedId])).toHaveLength(1);
        expect((await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM unit_block WHERE unit_id = $1`, [unitIds[0]]))[0].n).toBe(1);
      });

      // Mutation: drop @AllowApiKey from POST /ical/events/:feedId/:key/convert, or the via mark, and this fails.
      it('iCal convert: a write key turns a channel block into a reservation; the row exists, made by the owner, audit via mcp', async () => {
        const feedId = await feed(unitIds[0]);
        await pull([['a1', '2026-11-10', '2026-11-13']]);
        const res = await send('POST', `/ical/events/${feedId}/${await keyOf(feedId, '2026-11-10')}/convert`, w.key, {
          holder: { firstName: 'Ana', lastName: 'Anić' },
          adults: 2,
          ratePlanId: planId,
        });
        expect(res.status).toBe(201);
        const id = res.body.reservationId as string;
        expect(await fd.sql(`SELECT status, source, created_by FROM reservation WHERE id = $1`, [id])).toEqual([{ status: 'confirmed', source: 'ota', created_by: await ownerId() }]);
        expect(await fd.sql(`SELECT via, api_key_prefix FROM audit_log WHERE action = 'reservation.create' AND entity_id = $1`, [id])).toEqual([{ via: 'mcp', api_key_prefix: w.keyPrefix }]);
      });

      // Mutation: drop @AllowApiKey from POST /ical/conflicts/:id/resolve, or the via mark, and this fails.
      it('iCal conflict resolve: a write key closes "cancelled on channel"; the conflict row is resolved, audit via mcp, the reservation untouched', async () => {
        const feedId = await feed(unitIds[0]);
        await pull([['a1', '2026-11-10', '2026-11-13']]);
        const converted = await fd.post(`/ical/events/${feedId}/${await keyOf(feedId, '2026-11-10')}/convert`, { holder: { firstName: 'Ana', lastName: 'Anić' }, adults: 2, ratePlanId: planId }, fd.owner);
        expect(converted.status).toBe(201);
        await pull([['a1', '2026-11-10', '2026-11-13', 'CANCELLED']]);
        const [conflict] = await fd.sql<{ id: string; kind: string }>(`SELECT id, kind FROM ical_conflict WHERE resolved_at IS NULL`);
        expect(conflict.kind).toBe('cancelled_on_channel');

        const res = await send('POST', `/ical/conflicts/${conflict.id}/resolve`, w.key);
        expect(res.status).toBe(204);
        expect(await fd.sql(`SELECT resolved_at IS NOT NULL AS resolved FROM ical_conflict WHERE id = $1`, [conflict.id])).toEqual([{ resolved: true }]);
        expect(await fd.sql(`SELECT via, api_key_prefix FROM audit_log WHERE action = 'ical.conflict_resolve' AND entity_id = $1`, [conflict.id])).toEqual([{ via: 'mcp', api_key_prefix: w.keyPrefix }]);
        expect(await fd.sql(`SELECT status FROM reservation WHERE id = $1`, [converted.body.reservationId])).toEqual([{ status: 'confirmed' }]);
      });
    });

    // Negative control: the money, fiscal, check-in and delete neighbours of these groups are still closed, and the
    // lasting-access neighbours still rejected; nothing changes. The audit count is the oracle.
    // Mutation: put @AllowApiKey on any route below (or drop @RejectApiKey from a rejected one) and its line fails.
    it('neighbours stay closed: blocks delete, feed change and delete, check-in, folio, closing the day, POS, public cleaning', async () => {
      const closed: Array<[string, string]> = [
        ['DELETE', `/units/${ZERO_UUID}/blocks/${ZERO_UUID}`],
        ['PATCH', `/ical/feeds/${ZERO_UUID}`],
        ['DELETE', `/ical/feeds/${ZERO_UUID}`],
        ['POST', `/stays/${ZERO_UUID}/check-in`],
        ['POST', `/stays/${ZERO_UUID}/check-out`],
        ['POST', `/stays/${ZERO_UUID}/folio/charges`],
        ['POST', `/stays/${ZERO_UUID}/folio/payments`],
        ['POST', `/stays/${ZERO_UUID}/folio/refunds`],
        ['POST', `/stays/${ZERO_UUID}/folio/documents`],
        ['POST', `/payments/${ZERO_UUID}/void`],
        ['POST', `/folio-lines/${ZERO_UUID}/reverse`],
        ['POST', '/business-day/close'],
        ['POST', '/pos/charges'],
        ['POST', `/public/cleaning/${ZERO_UUID}/tasks/${ZERO_UUID}/done`],
        ['POST', `/reservations/${ZERO_UUID}/company`],
      ];
      const rejected: Array<[string, string]> = [
        ['POST', '/ical/feeds'],
        ['POST', `/ical/feeds/${ZERO_UUID}/rotate`],
        ['POST', '/cleaners'],
        ['POST', `/stays/${ZERO_UUID}/folio/company-invoice`],
        ['POST', `/documents/${ZERO_UUID}/sef`],
      ];
      const audits = async () => (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log`))[0].n;
      const before = await audits();
      const wrong: string[] = [];
      for (const [method, path] of closed) {
        const res = await send(method, path, w.key);
        if (res.status !== 403 || res.body.code !== 'api_key_write_closed') wrong.push(`${method} ${path}: ${res.status} ${res.body.code}`);
      }
      for (const [method, path] of rejected) {
        const res = await send(method, path, w.key);
        if (res.status !== 403 || res.body.code !== 'api_key_rejected') wrong.push(`${method} ${path}: ${res.status} ${res.body.code}`);
      }
      expect(wrong).toEqual([]);
      expect(await audits()).toBe(before);
      // The production table agrees: none of the closed ones is in the open list.
      const open = new Set(served.filter((x) => x.allowApiKey).map((x) => x.key));
      expect(open.has('DELETE /units/:unitId/blocks/:blockId')).toBe(false);
      expect(open.has('PATCH /ical/feeds/:id')).toBe(false);
      expect(open.has('DELETE /ical/feeds/:id')).toBe(false);
    });
  });

  // Reading with a key must not hand out credentials: every R route, on a house with data, with real ids where the
  // path has them. Any field named like a credential, and any known secret value, fails the route.
  describe('what a read key can read', () => {
    // Mutation: add passwordHash (or the cleaner token) to any list view, e.g. GET /cleaners, and this fails naming the route.
    // Mutation: drop the requestContext apiKey check from viewOf (guests.service.ts) and this fails on GET /guests and
    // GET /reservations/:id, naming the identity fields.
    it('no read-ok route answers with a credential field, a known secret or a guest identity field', async () => {
      expect(forbiddenFields({ a: [{ passwordHash: 'x' }], b: { ok: 1 } })).toEqual(['$.a[0].passwordHash']); // positive control

      await fd.reset({ modules: ALL_MODULES, limits: { rooms: 20, users: 10 } });
      const { typeId, planId, unitIds } = await fd.pricedType('DBL', 3);
      const guest = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-04');
      const must = (what: string, res: { status: number; body: unknown }) => {
        if (res.status >= 300) throw new Error(`setup ${what}: ${res.status} ${JSON.stringify(res.body)}`);
        return res.body as Record<string, string>;
      };
      must('payment', await fd.post(`/stays/${guest.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: 'mcp-pay-00001' }));
      const doc = await fd.post(`/stays/${guest.stayId}/folio/documents`, { kind: 'receipt', key: 'mcp-doc-00001' });
      const cleaner = must('cleaner', await fd.post('/cleaners', { name: 'Ana' }, fd.manager));
      const device = must('pos device', await fd.post('/pos/devices', { name: 'Restoran' }, fd.manager));
      // The in-house guest carries e-Turista identity data (made-up values); a key must never read it back.
      const [{ id: holderId }] = await fd.sql<{ id: string }>(`SELECT holder_guest_id AS id FROM reservation WHERE id = $1`, [guest.reservationId]);
      must('identity', await fd.patch(`/guests/${holderId}`, IDENTITY_SAMPLE, fd.owner));
      const identityValues = [IDENTITY_SAMPLE.documentNumber, IDENTITY_SAMPLE.address, IDENTITY_SAMPLE.birthDate];
      // Positive control: a session reads the same guest with the identity fields, so their absence below is the key rule.
      const bySession = await fd.get(`/reservations/${guest.reservationId}`, fd.owner);
      expect(identityFields(bySession.body).length).toBeGreaterThanOrEqual(6);
      expect(bySession.text).toContain(IDENTITY_SAMPLE.address);
      const k = await makeKey('read');

      const [owner] = await fd.sql<{ password_hash: string; totp_secret: string }>(`SELECT password_hash, totp_secret FROM app_user WHERE role = 'owner'`);
      const secrets = [k.key.slice(3), sha256Hex(k.key), owner.password_hash, owner.totp_secret, cleaner.token, device.credential, fd.owner.split('=')[1]];
      expect(secrets.every((s) => typeof s === 'string' && s.length >= 16)).toBe(true);

      const range = 'from=2026-11-02&to=2026-11-05';
      const QUERY: Record<string, string> = {
        '/calendar': range,
        '/business-days': 'from=2026-11-01&to=2026-11-04',
        '/reports/occupancy': 'from=2026-11-02&to=2026-11-06',
        '/reports/revenue': range,
        '/reports/tourist-tax': range,
        '/reports/daily': range,
        '/rate-plans/:id/days': range,
      };
      const concrete = (path: string) =>
        path
          .replace(/^\/stays\/:id/, `/stays/${guest.stayId}`)
          .replace(/^\/reservations\/:id/, `/reservations/${guest.reservationId}`)
          .replace(/^\/folio-documents\/:id/, `/folio-documents/${doc.status === 201 ? (doc.body.id as string) : ZERO_UUID}`)
          .replace(/^\/rate-plans\/:id/, `/rate-plans/${planId}`)
          .replace(':token', cleaner.token)
          .replace(/:day\b/, '2026-11-02')
          .replace(/:[A-Za-z0-9]+/g, ZERO_UUID);

      const reads = served.filter((r) => TABLE.get(r.key) === 'R');
      const leaks: string[] = [];
      const answered: string[] = [];
      for (const r of reads) {
        const url = concrete(r.path) + (QUERY[r.path] ? `?${QUERY[r.path]}` : '');
        const res = await request(server()).get(url).set('Authorization', bearer(k.key));
        if (res.status !== 200) continue;
        answered.push(r.key);
        const fields = forbiddenFields(res.body);
        if (fields.length > 0) leaks.push(`${r.key}: ${fields.join(', ')}`);
        const text = typeof res.text === 'string' ? res.text : JSON.stringify(res.body);
        for (const [i, s] of secrets.entries()) if (text.includes(s)) leaks.push(`${r.key}: secret #${i}`);
        const identity = identityFields(res.body);
        if (identity.length > 0) leaks.push(`${r.key}: ${identity.join(', ')}`);
        for (const [i, s] of identityValues.entries()) if (text.includes(s)) leaks.push(`${r.key}: identity value #${i}`);
      }
      expect(leaks).toEqual([]);
      // Not vacuous: many read routes answered with data, and among them the ones that sit next to a secret.
      expect(answered.length).toBeGreaterThanOrEqual(20);
      expect(answered).toEqual(
        expect.arrayContaining(['GET /cleaners', 'GET /pos/devices', 'GET /guests', 'GET /reservations/:id', 'GET /stays/:id/folio', 'GET /public/cleaning/:token']),
      );
    });
  });

  // The same LicenceGuard runs after AuthGuard for a key: every read-ok route answers a key exactly as it answers the
  // owner's session, in each locked state. Public routes are left out (their answer does not depend on who calls).
  describe('licence states: a key gets the answers the owner gets', () => {
    const shift = async () => {
      fd.shiftLicence(400 * DAY_MS);
    };
    const suspend = async () => {
      fd.fake.setLicence({ subscription_status: 'suspended' });
      const licence = fd.app.get(LicenceService);
      await licence.heartbeat();
      await licence.idle();
    };
    const revoke = async () => {
      fd.fake.setRefusal({ status: 403, code: 'installation_revoked' });
      const licence = fd.app.get(LicenceService);
      await licence.heartbeat();
      await licence.idle();
      await licence.reload();
      fd.fake.setRefusal(null);
      fd.fake.setDown(true);
      await licence.heartbeat();
      await licence.idle();
    };
    const SCENARIOS: Array<{ name: string; mode: 'safe_mode' | 'hard_lock'; prepare: () => Promise<void>; refusal: string; min: number }> = [
      { name: 'EXPIRED, safe_mode', mode: 'safe_mode', prepare: shift, refusal: 'safe_mode_blocked', min: 1 },
      { name: 'EXPIRED, hard_lock', mode: 'hard_lock', prepare: shift, refusal: 'expired_hard_lock', min: 30 },
      { name: 'suspended subscription', mode: 'safe_mode', prepare: suspend, refusal: 'licence_suspended', min: 30 },
      { name: 'revoked installation', mode: 'safe_mode', prepare: revoke, refusal: 'licence_revoked', min: 30 },
    ];

    // Mutation: let AuthGuard skip LicenceGuard for a key (e.g. a key path that marks the route @Unlicensed) and this fails.
    it.each(SCENARIOS)('$name', async ({ mode, prepare, refusal, min }) => {
      await fd.reset({ modules: ALL_MODULES, limits: { rooms: 20, users: 10 }, expiry_mode: mode });
      const k = await makeKey('read');
      const w = await makeKey('write');
      await prepare();
      // The probe marked @AllowApiKey (reservation.create: blocked in every locked state) answers a write key as it
      // answers the owner's session.
      const ownerWrite = await fd.post('/mcp-probe/allowed', {}, fd.owner);
      const keyWrite = await request(server()).post('/mcp-probe/allowed').set('Authorization', bearer(w.key)).send({});
      expect([keyWrite.status, keyWrite.body.code]).toEqual([ownerWrite.status, ownerWrite.body.code]);
      expect([ownerWrite.status, LICENCE_CODES.has(ownerWrite.body.code)]).toEqual([403, true]);
      // Every open route (waves 1 and 2, room assignment) answers the write key as it answers the owner's session (empty body: the licence decides first).
      const openDiffer: string[] = [];
      let openLocked = 0;
      const open = served.filter((x) => TABLE.get(x.key) === 'A');
      for (const x of open) {
        const path = x.path.replace(/:[A-Za-z0-9]+/g, ZERO_UUID);
        const asOwner = await call(x.method, path, { cookie: fd.owner });
        const asKey = await call(x.method, path, { key: w.key });
        if (asOwner.status === 403 && LICENCE_CODES.has(asOwner.body?.code)) openLocked += 1;
        if (asOwner.status !== asKey.status || asOwner.body?.code !== asKey.body?.code) {
          openDiffer.push(`${x.key}: owner ${asOwner.status} ${asOwner.body?.code ?? ''}, key ${asKey.status} ${asKey.body?.code ?? ''}`);
        }
      }
      expect(openDiffer).toEqual([]);
      expect(open).toHaveLength(OPEN.length);
      expect(openLocked).toBeGreaterThanOrEqual(1);
      const differ: string[] = [];
      let refused = 0;
      const reads = served.filter((r) => TABLE.get(r.key) === 'R' && !r.isPublic);
      for (const r of reads) {
        const path = r.path.replace(/:day\b/, '2026-11-02').replace(/:[A-Za-z0-9]+/g, ZERO_UUID);
        const asOwner = await call('GET', path, { cookie: fd.owner });
        const asKey = await call('GET', path, { key: k.key });
        if (asOwner.status === 403 && asOwner.body.code === refusal) refused += 1;
        if (asOwner.status !== asKey.status || asOwner.body?.code !== asKey.body?.code) {
          differ.push(`${r.key}: owner ${asOwner.status} ${asOwner.body?.code ?? ''}, key ${asKey.status} ${asKey.body?.code ?? ''}`);
        }
      }
      // The one difference (owner decision 2026-12-27): under a suspension or revocation a session reads the guests in the
      // house (the board needs no id; the zero ids are not in the house, so the id reads answer alike), a key does not.
      // The second (owner decision D1, 2026-12-28): the open day (GET /business-day, business_day.status) is read by a
      // session under a lock, not by a key (SUSPENDED_SESSION_ONLY).
      // Mutation: drop the req.apiKey condition in LicenceGuard (the key's board answers 200), or the SUSPENDED_SESSION_ONLY
      // check (the key's GET /business-day answers 200): this list loses that line.
      const locked = refusal === 'licence_suspended' || refusal === 'licence_revoked';
      expect([...differ].sort()).toEqual(
        locked ? [`GET /business-day: owner 200 , key 403 ${refusal}`, `GET /front-desk/board: owner 200 , key 403 ${refusal}`] : [],
      );
      // Not vacuous: the state really locked routes, and only with licence codes.
      expect(refused).toBeGreaterThanOrEqual(min);
      expect(reads.length).toBeGreaterThanOrEqual(40);
      expect(LICENCE_CODES.has(refusal)).toBe(true);
    });
  });
});
