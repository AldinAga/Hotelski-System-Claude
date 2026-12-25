import { createHash, randomBytes } from 'node:crypto';
import { Controller, Get, Logger, Post, Req } from '@nestjs/common';
import request from 'supertest';
import { AllowApiKey, API_KEY_READ_METHODS, type AuthRequest } from '../src/auth/auth.guard';
import { LicenceService } from '../src/licensing/licence.service';
import { LicensedAction } from '../src/licensing/licensed-action';
import { sessionCookieFor } from './auth-helpers';
import { DAY_MS, NOW, startFrontDesk, type FrontDesk } from './front-desk';
import { discoverRoutes, type RouteInfo } from './routes';

// Automation keys (MCP), docs/contracts/mcp-keys.md. The key is "Authorization: Bearer mk_<43>"; it acts as the
// owner who made it, inside the key's property, and only while that user is an active owner. Every route of the
// application is classified below by hand (R read-ok, X rejected for any key, W closed to keys because it writes);
// the classification is compared with the decorators the running app carries, then each class is called with a real
// read key and a real write key. A new route fails the first tests until it gets a row.
//
// Written without being run (no Docker on the machine that wrote it): CI is the first run.

jest.setTimeout(300_000);

type KeyClass = 'R' | 'X' | 'W';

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
X POST /users
X PATCH /users/:id
X POST /users/:id/reset-totp
X POST /mcp-keys
X GET /mcp-keys
X DELETE /mcp-keys/:id
R GET /booking-requests
R GET /booking-requests/count
W POST /booking-requests/:id/confirm
W POST /booking-requests/:id/offer-alternative
W POST /booking-requests/:id/decline
R GET /settings/online
X PUT /settings/online
X POST /settings/online/rotate-key
R GET /business-day
R GET /settings/business
X PUT /settings/business
W POST /business-day/close
R GET /business-days
R GET /business-days/:day
R GET /calendar
R GET /front-desk/board
R GET /companies
R GET /companies/:id
W POST /companies
W PUT /companies/:id
W POST /companies/:id/deactivate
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
W PATCH /guests/:id
W POST /stays/:id/guests
W DELETE /stays/:id/guests/:guestId
W POST /stays/:id/guests/:guestId/primary
X POST /cleaners
R GET /cleaners
X POST /cleaners/:id/rotate
X POST /cleaners/:id/deactivate
W POST /housekeeping/tasks/:id/assign
R GET /housekeeping/board
W PUT /units/:id/cleanliness
W POST /housekeeping/tasks
W POST /housekeeping/tasks/:id/done
R GET /public/cleaning/:token
W POST /public/cleaning/:token/tasks/:id/done
X POST /hub/pair
R GET /hub/status
W PUT /hub/online-plan
R GET /ical/conflicts
W POST /ical/conflicts/:id/resolve
W POST /ical/events/:feedId/:key/convert
R GET /ical/feeds
X POST /ical/feeds
W PATCH /ical/feeds/:id
W DELETE /ical/feeds/:id
W POST /ical/feeds/:id/refresh
X POST /ical/feeds/:id/rotate
W POST /units/:unitId/blocks
W DELETE /units/:unitId/blocks/:blockId
R GET /legal-profile
X PUT /legal-profile
R GET /reservations/:id/messages
W POST /messages/:id/resend
R GET /maintenance/issues
W POST /maintenance/issues
W POST /maintenance/issues/:id/status
R GET /reservations/:id/card-links
X POST /reservations/:id/card-link
R GET /pos/in-house
W POST /pos/charges
W POST /pos/charges/:key/void
X POST /pos/devices
R GET /pos/devices
X POST /pos/devices/:id/revoke
R GET /rate-plans
W POST /rate-plans
W PATCH /rate-plans/:id
R GET /rate-plans/:id/days
W PUT /rate-plans/:id/days
R GET /reports/occupancy
R GET /reports/revenue
R GET /reports/tourist-tax
R GET /reports/daily
W POST /reservations
W POST /reservations/quote
R GET /reservations
R GET /reservations/:id
W POST /reservations/:id/company
W POST /reservations/:id/cancel
W POST /stays/:id/assign-unit
W POST /stays/:id/move-unit
X POST /documents/:id/sef
X GET /documents/:id/sef
R GET /stays/:id/change-dates-preview
W POST /stays/:id/change-dates
W POST /stays/:id/check-in
R GET /stays/:id/check-out-preview
W POST /stays/:id/check-out
R GET /unit-types
W POST /unit-types
W PATCH /unit-types/:id
R GET /units
W POST /units
W PATCH /units/:id
R GET /site
R GET /site/preview-package
W PUT /site/settings
W POST /site/pages
W PUT /site/pages/:id
W DELETE /site/pages/:id
W PUT /site/pages/:id/blocks
W POST /site/publish
W POST /site/rollback
R GET /site/versions
`;

function parseTable(text: string): Map<string, KeyClass> {
  const table = new Map<string, KeyClass>();
  for (const line of text.trim().split('\n')) {
    const [cls, method, path] = line.trim().split(/\s+/);
    const key = `${method} ${path}`;
    if (!['R', 'X', 'W'].includes(cls) || !method || !path || table.has(key)) throw new Error(`bad table line: "${line}"`);
    table.set(key, cls as KeyClass);
  }
  return table;
}

const TABLE = parseTable(TABLE_TEXT);

/** What the decorators make of a route for a key: X if @RejectApiKey, else R for a reading method, else W. */
function classOf(r: RouteInfo): KeyClass {
  if (r.rejectApiKey) return 'X';
  return API_KEY_READ_METHODS.has(r.method) ? 'R' : 'W';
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

// Test-only routes: who AuthGuard says is calling, a closed write, and a write marked @AllowApiKey (no production
// route has one yet; that list is pinned empty below).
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
      expect(count('W')).toBeGreaterThanOrEqual(60);
    });

    // A route added without a row fails here, and so does a row whose route is gone.
    it('has a row for every route the app serves and no row for a route it does not', () => {
      const keys = new Set(served.map((r) => r.key));
      expect({
        unclassified: served.filter((r) => !TABLE.has(r.key)).map((r) => r.key).sort(),
        stale: [...TABLE.keys()].filter((k) => !keys.has(k)).sort(),
      }).toEqual({ unclassified: [], stale: [] });
    });

    // Mutation: drop @RejectApiKey from any X route (or add it to an R/W route) and this fails naming the route.
    it('agrees with the decorators: X exactly where @RejectApiKey is, R exactly for the other reading methods', () => {
      const disagree = served.filter((r) => TABLE.has(r.key) && TABLE.get(r.key) !== classOf(r)).map((r) => `${r.key}: table ${TABLE.get(r.key)}, code ${classOf(r)}`);
      expect(disagree).toEqual([]);
    });

    // This PR marks no production route for keys; marking one is a separate, approved step (docs/contracts/mcp-keys.md).
    // Mutation: put @AllowApiKey on any production handler and this fails naming it.
    it('no production route is @AllowApiKey (the probe is the positive control)', () => {
      expect(served.filter((r) => r.allowApiKey).map((r) => r.key)).toEqual([]);
      const probe = discoverRoutes(fd.app).filter(isProbe);
      expect(probe.filter((r) => r.allowApiKey).map((r) => `${r.method} ${r.path}`)).toEqual(['POST /mcp-probe/allowed']);
    });

    // Every category the contract names has at least one representative route on the rejected list.
    // Mutation: remove @RejectApiKey from UsersController (or any listed route) and its line fails.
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
    const wantFor = (cls: KeyClass, scope: 'read' | 'write'): string | null => (cls === 'X' ? 'api_key_rejected' : cls === 'W' ? (scope === 'read' ? 'api_key_read_only' : 'api_key_write_closed') : null);

    // Mutation: drop the read-only check, the closed-by-default check or the @RejectApiKey check in AuthGuard.byApiKey,
    // or let a valid key fall through to the cookie path (401): each makes rows of this sweep fail.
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
        else wrong.push(`${r.key} (R): wanted the handler, got ${res.status} ${code ?? ''}`);
      }
      expect(wrong).toEqual([]);
      // Not vacuous: both outcomes really happened, as often as the table says.
      expect(passed).toBe([...TABLE.values()].filter((c) => c === 'R').length);
      expect(refused).toBe(served.length - passed);
      expect(refused).toBeGreaterThanOrEqual(90);
    });

    // Positive control of the mechanism: only the marked probe write is open, and only to a write key.
    // Mutation: make AuthGuard ignore ALLOW_API_KEY (always closed) and the 201 fails; always open, and 'closed' fails.
    it('@AllowApiKey opens a write to a write key only; an unmarked write stays closed', async () => {
      const write = await makeKey('write');
      const read = await makeKey('read');
      const post = (path: string, key: string) => request(server()).post(path).set('Authorization', bearer(key)).send({});
      const allowed = await post('/mcp-probe/allowed', write.key);
      expect([allowed.status, allowed.body.ran, allowed.body.apiKey]).toEqual([201, true, { id: write.id, scope: 'write' }]);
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
      expect(res.body.apiKey).toEqual({ id: k.id, scope: 'read' });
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
    // Mutation: remove @RejectApiKey from UsersController and its lines answer read_only / write_closed instead of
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

  // Reading with a key must not hand out credentials: every R route, on a house with data, with real ids where the
  // path has them. Any field named like a credential, and any known secret value, fails the route.
  describe('what a read key can read', () => {
    // Mutation: add passwordHash (or the cleaner token) to any list view, e.g. GET /cleaners, and this fails naming the route.
    it('no read-ok route answers with a credential field or a known secret', async () => {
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
      // The one write a key can reach (the probe marked @AllowApiKey, reservation.create: blocked in every locked state)
      // answers a write key as it answers the owner's session.
      const ownerWrite = await fd.post('/mcp-probe/allowed', {}, fd.owner);
      const keyWrite = await request(server()).post('/mcp-probe/allowed').set('Authorization', bearer(w.key)).send({});
      expect([keyWrite.status, keyWrite.body.code]).toEqual([ownerWrite.status, ownerWrite.body.code]);
      expect([ownerWrite.status, LICENCE_CODES.has(ownerWrite.body.code)]).toEqual([403, true]);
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
      expect(differ).toEqual([]);
      // Not vacuous: the state really locked routes, and only with licence codes.
      expect(refused).toBeGreaterThanOrEqual(min);
      expect(reads.length).toBeGreaterThanOrEqual(40);
      expect(LICENCE_CODES.has(refusal)).toBe(true);
    });
  });
});
