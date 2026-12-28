import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { Readable } from 'node:stream';
import { BusinessDayService } from '../src/business-day/business-day.service';
import { NightAuditScheduler } from '../src/business-day/night-audit.scheduler';
import { PropertyContext } from '../src/common/property-context';
import { IcalFetcher, IcalSyncScheduler } from '../src/ical/ical-sync.scheduler';
import { ActivationService } from '../src/licensing/activation.service';
import { LicenceService } from '../src/licensing/licence.service';
import { LicenceStore } from '../src/licensing/licence.store';
import { LICENSING_CONFIG, type LicensingConfig } from '../src/licensing/licensing.config';
import { sessionCookieFor } from './auth-helpers';
import { DAY_MS, DEFAULT_HOLDER, startFrontDesk, type FrontDesk } from './front-desk';

// A REVOKED installation through the whole application, on a running house. licence-states.e2e-spec.ts already
// holds the route-by-route table for "revoked, safe_mode" and "revoked, hard_lock" (after a restart, Admin Panel
// down) and one test of lifting the revocation by a signed licence. This spec adds what that one does not run:
//  - real requests with real payloads (not zero ids and empty bodies), refused with nothing written, and the SAME
//    requests succeeding once the revocation is lifted (so a refusal is the licence, not a bad payload);
//  - the four in-house actions (check-out, payment, document, closing the day) as work on a house, for a signed
//    licence that is still VALID and for one that has expired in safe_mode, and their refusal in expired hard_lock;
//  - the revocation surviving a restart under every kind of "not a new signed licence" answer;
//  - the ways the revocation ends (signed 200 licence, a new installation row) and the ways it does not;
//  - @Unlicensed routes, the iCal job and the automatic night audit under revocation.
// The signed licence in the database stays VALID throughout; only the stored revocation locks the routes.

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
const withModules = (expiry_mode: 'safe_mode' | 'hard_lock') => ({ modules: ALL_MODULES, expiry_mode });

/** The 403 codes LicenceGuard answers with. */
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

type Res = { status: number; body: { code?: string } };
type Answer = [number, string | undefined];
const answer = (res: Res): Answer => [res.status, res.body?.code];
const licenceRefused = (res: Res) => res.status === 403 && LICENCE_CODES.has(res.body?.code ?? '');
const everyoneAnswers = (result: Record<string, Answer>, want: Answer) =>
  Object.fromEntries(Object.keys(result).map((key) => [key, want]));

jest.setTimeout(300_000);

describe('a revoked installation across the application (e2e)', () => {
  let fd: FrontDesk;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterEach(() => {
    // The fake Admin Panel is shared by every test and activation goes through it.
    fd.fake.setRefusal(null);
    fd.fake.setDown(false);
    fd.fake.setLicenceFault(null);
  });
  afterAll(async () => {
    await fd.close();
  });

  const licence = () => fd.app.get(LicenceService);
  /** The Admin Panel refuses the installation (403 installation_revoked on the heartbeat): the revocation is stored. */
  async function revoke(): Promise<void> {
    fd.fake.setRefusal({ status: 403, code: 'installation_revoked' });
    await licence().heartbeat();
    await licence().idle();
    expect(licence().isRevoked()).toBe(true);
  }
  /** The Admin Panel answers normally again: the heartbeat fetches the licence at once and that signed 200 lifts it. */
  async function admitAgain(): Promise<void> {
    fd.fake.setRefusal(null);
    fd.fake.setDown(false);
    fd.fake.setLicenceFault(null);
    await licence().heartbeat();
    await licence().idle();
  }
  const revokedAt = async () =>
    (await fd.sql<{ revoked_at: Date | null }>('SELECT revoked_at FROM installation_licence'))[0].revoked_at;
  /** A service as a restarted process would build it: nothing in memory, everything read from the database. */
  async function freshService(): Promise<LicenceService> {
    const service = new LicenceService(fd.app.get(LicenceStore), fd.app.get(LICENSING_CONFIG) as LicensingConfig);
    await service.reload();
    return service;
  }
  const counts = async () =>
    (
      await fd.sql<{ reservations: number; lines: number; payments: number; guests: number; stays_in_house: number }>(
        `SELECT (SELECT count(*) FROM reservation)::int AS reservations, (SELECT count(*) FROM folio_line)::int AS lines,
                (SELECT count(*) FROM payment)::int AS payments, (SELECT count(*) FROM guest)::int AS guests,
                (SELECT count(*) FROM stay WHERE status = 'in_house')::int AS stays_in_house`,
      )
    )[0];
  const stayStatus = async (stayId: string) => (await fd.sql<{ status: string }>('SELECT status FROM stay WHERE id = $1', [stayId]))[0].status;

  /** A licensed hotel with one guest in house (11-02 to 11-03, nothing paid) and one booking that arrives today. */
  async function scene(licence: Parameters<FrontDesk['reset']>[0], departure = '2026-11-03') {
    await fd.reset(licence);
    const { typeId, planId, unitIds } = await fd.pricedType('DBL', 3);
    const guest = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', departure);
    const incoming = await fd.bookStay({ typeId, planId, unitId: unitIds[1] }, '2026-11-02', '2026-11-03');
    const reads: Record<string, string> = {
      'GET /guests': '/guests',
      'GET /units': '/units',
      'GET /rate-plans': '/rate-plans',
      // The closed days (business_day.view); the open day the close needs (GET /business-day, business_day.status) stays
      // readable under a revocation (owner decision 2026-12-28), see "the day closes" below.
      'GET /business-days': '/business-days?from=2026-11-01&to=2026-11-04',
      'GET /reservations': '/reservations',
      // The arrival, not the guest in the house: those two stay readable under a revocation (owner decision 2026-12-27).
      'GET /reservations/:id': `/reservations/${incoming.reservationId}`,
      'GET /stays/:id/folio': `/stays/${incoming.stayId}/folio`,
      'GET /cleaners': '/cleaners',
      'GET /hub/status': '/hub/status',
      'GET /booking-requests': '/booking-requests',
    };
    // These are plain 200s on a licensed hotel; the others only must not be refused by the licence.
    const reading200 = ['GET /guests', 'GET /units', 'GET /rate-plans', 'GET /business-days', 'GET /reservations/:id', 'GET /stays/:id/folio'];
    const readAll = async (): Promise<Record<string, Answer>> => {
      const out: Record<string, Answer> = {};
      // The role guard runs before the licence guard: /cleaners and /hub/status are for owner and manager, so they are read as the manager.
      const asManager = new Set(['GET /cleaners', 'GET /hub/status']);
      for (const [key, path] of Object.entries(reads)) out[key] = answer(await fd.get(path, asManager.has(key) ? fd.manager : undefined));
      return out;
    };
    // New work, with payloads that succeed on a licensed hotel.
    const actAll = async (): Promise<Record<string, Answer>> => {
      const out: Record<string, Answer> = {};
      const run = async (key: string, res: PromiseLike<Res>) => {
        out[key] = answer(await res);
      };
      await run(
        'POST /reservations',
        fd.post('/reservations', {
          source: 'front_desk',
          holder: DEFAULT_HOLDER,
          stays: [{ unitTypeId: typeId, arrival: '2026-11-05', departure: '2026-11-06', adults: 2, children: 0, ratePlanId: planId }],
        }),
      );
      await run('POST /stays/:id/check-in', fd.post(`/stays/${incoming.stayId}/check-in`, { version: incoming.version }));
      await run(
        'POST /stays/:id/folio/charges',
        fd.post(`/stays/${guest.stayId}/folio/charges`, { kind: 'service', description: 'Mini bar', amountMinor: 5_000, key: 'chg-revoked-0001' }),
      );
      await run('PUT /settings/business', fd.put('/settings/business', { noShowCharge: 'none' }));
      await run('POST /guests', fd.post('/guests', { firstName: 'Ana', lastName: 'Anić' }));
      return out;
    };
    return { typeId, planId, unitIds, guest, incoming, readAll, actAll, reading200 };
  }

  describe('reading and new work, signed licence still VALID', () => {
    // Mutations that fail this: guard without the isRevoked branch (reads come back 200); the branch limited to
    // non-GET (reads); revocation checked after the resolver only for expired licences (VALID lets everything in).
    it('every read and every new action is 403 licence_revoked and writes nothing', async () => {
      const s = await scene(withModules('safe_mode'));
      expect((await fd.get('/licence')).body).toMatchObject({ state: 'VALID', subscriptionStatus: 'active' });
      const before = await counts();

      await revoke();
      const reads = await s.readAll();
      const acts = await s.actAll();

      expect(reads).toEqual(everyoneAnswers(reads, [403, 'licence_revoked']));
      expect(acts).toEqual(everyoneAnswers(acts, [403, 'licence_revoked']));
      expect(Object.keys(reads)).toHaveLength(10);
      expect(Object.keys(acts)).toHaveLength(5);
      expect(await counts()).toEqual(before);
      expect(await stayStatus(s.incoming.stayId)).toBe('expected');
      // The licence in the database is untouched: it is the stored revocation that locks, not a bad licence.
      expect((await fd.get('/licence')).body).toMatchObject({ state: 'VALID', activated: true, subscriptionStatus: 'revoked' });
    });

    // The refusal above must be the licence and not the payloads: the same requests work on the same house once the
    // Admin Panel admits the installation again. Mutations: saveLicence not clearing revoked_at; the in-memory
    // record not cleared after a fetched licence; a lift on the heartbeat alone (see the persistence tests).
    it('the same requests work after a signed licence arrives, at once and after a restart', async () => {
      const s = await scene(withModules('safe_mode'));
      await revoke();
      expect(Object.values(await s.actAll()).map(([status]) => status)).toEqual([403, 403, 403, 403, 403]);
      const stored = await revokedAt();
      expect(stored).not.toBeNull();

      await admitAgain();
      expect(licence().isRevoked()).toBe(false);
      expect(await revokedAt()).toBeNull();
      expect((await fd.get('/licence')).body).toMatchObject({ state: 'VALID', subscriptionStatus: 'active' });

      const reads = await s.readAll();
      const acts = await s.actAll();
      expect(Object.entries(reads).filter(([, [status, code]]) => licenceRefused({ status, body: { code } }) || status >= 500)).toEqual([]);
      for (const key of s.reading200) expect([key, reads[key]]).toEqual([key, [200, undefined]]);
      expect(Object.entries(acts).filter(([, [status]]) => status < 200 || status >= 300)).toEqual([]);
      expect((await counts()).reservations).toBeGreaterThan(2);
      expect(await stayStatus(s.incoming.stayId)).toBe('in_house');

      // A restart does not bring the revocation back.
      await licence().reload();
      expect(licence().isRevoked()).toBe(false);
      expect((await freshService()).isRevoked()).toBe(false);
      expect((await fd.get('/guests')).status).toBe(200);
    });
  });

  describe('the guest in the house under revocation', () => {
    const ROWS = [
      { name: 'safe_mode, signed licence still VALID', mode: 'safe_mode' as const, expired: false },
      { name: 'safe_mode, signed licence expired', mode: 'safe_mode' as const, expired: true },
      { name: 'hard_lock, signed licence still VALID', mode: 'hard_lock' as const, expired: false },
      { name: 'hard_lock, signed licence expired', mode: 'hard_lock' as const, expired: true },
    ];
    // Where these four actions work: everywhere except an EXPIRED hard_lock licence (guard: revoked does not stop them,
    // the resolver still does). Everything else, reading too, is licence_revoked, which also beats safe mode's reading.
    describe.each(ROWS)('$name', ({ mode, expired }) => {
      const locked = mode === 'hard_lock' && expired;

      /** Revoked, then (for the expired rows) the signed licence runs out. The Admin Panel is down, as it usually is then. */
      async function arrange(depart: string, prepay: boolean) {
        const s = await scene(withModules(mode), depart);
        if (prepay) {
          const paid = await fd.post(`/stays/${s.guest.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: 'pay-before-0001' });
          expect(paid.status).toBe(201);
        }
        await revoke();
        fd.fake.setRefusal(null);
        fd.fake.setDown(true);
        await licence().reload();
        if (expired) fd.shiftLicence(400 * DAY_MS);
        const shown = (await fd.get('/licence')).body;
        expect(shown).toMatchObject({ state: expired ? 'EXPIRED' : 'VALID', subscriptionStatus: 'revoked', expiryMode: mode });
        return s;
      }

      // Mutations: SUSPENDED_STILL_ALLOWED losing an action (that action becomes licence_revoked); the guard
      // returning before the resolver for these actions (hard_lock + expired would be let through); the revoked branch
      // placed after the resolver (reading would answer expired_hard_lock or work in safe mode).
      if (!locked) {
        // Mutation (2026-12-27): InHouseGate passing every id (the arrival's reservation and folio answer 200, and the
        // folio and the document after the check-out), or the guard's @InHouseRead branch removed (the guest's reads 403).
        it('check-out, payment of the exact balance and the document work; only the guest in the house is readable, until the check-out', async () => {
          const s = await arrange('2026-11-03', false);
          expect((await fd.get(`/stays/${s.guest.stayId}/folio`)).status).toBe(200);
          expect((await fd.get(`/reservations/${s.guest.reservationId}`)).status).toBe(200);
          expect((await fd.get(`/stays/${s.incoming.stayId}/folio`)).body.code).toBe('licence_revoked');
          expect((await fd.get(`/reservations/${s.incoming.reservationId}`)).body.code).toBe('licence_revoked');
          expect((await fd.get('/reservations')).body.code).toBe('licence_revoked');
          expect((await fd.get('/guests')).body.code).toBe('licence_revoked');
          const board = await fd.get('/front-desk/board');
          // Mutation: arrivalsHidden missing, null, or a fixed 'licence_suspended' (the third value differs).
          expect([board.status, board.body.arrivals, board.body.arrivalsHidden]).toEqual([200, [], 'licence_revoked']);

          const preview = await fd.get(`/stays/${s.guest.stayId}/check-out-preview`);
          expect(preview.status).toBe(200);
          const due = preview.body.balanceMinor as number;
          expect(due).toBeGreaterThan(0);
          const before = await counts();
          expect((await fd.post(`/stays/${s.guest.stayId}/folio/payments`, { method: 'cash', amountMinor: due, key: 'pay-revoked-0002' })).status).toBe(201);
          const receipt = await fd.post(`/stays/${s.guest.stayId}/folio/documents`, { kind: 'receipt', key: 'doc-revoked-0001' });
          expect(receipt.status).toBe(201);
          // An issued document is a folio.view read: readable while the guest is in the house.
          expect((await fd.get(`/folio-documents/${receipt.body.id}`)).status).toBe(200);
          expect((await counts()).payments).toBe(before.payments + 1);

          const out = await fd.post(`/stays/${s.guest.stayId}/check-out`, { version: s.guest.version });
          expect(out.status).toBe(200);
          expect(await stayStatus(s.guest.stayId)).not.toBe('in_house');
          expect((await fd.get(`/folio-documents/${receipt.body.id}`)).body.code).toBe('licence_revoked');
          expect((await fd.get(`/stays/${s.guest.stayId}/folio`)).body.code).toBe('licence_revoked');
          expect((await counts()).stays_in_house).toBe(before.stays_in_house - 1);
          // New work stays refused for the rest of the house.
          expect(answer(await fd.post(`/stays/${s.incoming.stayId}/check-in`, { version: s.incoming.version }))).toEqual([403, 'licence_revoked']);
          expect(await stayStatus(s.incoming.stayId)).toBe('expected');
        });

        // Mutation: business_day.status leaving SUSPENDED_STILL_ALLOWED (GET /business-day answers licence_revoked).
        it('the open day is read and the day closes and posts the night of the guest who stays', async () => {
          const s = await arrange('2026-11-04', true);
          const before = await counts();
          const view = await fd.get('/business-day');
          expect([view.status, view.body.day]).toEqual([200, '2026-11-02']);
          const res = await fd.post('/business-day/close', { day: view.body.day });
          expect(res.status).toBe(200);
          expect((await counts()).lines).toBeGreaterThan(before.lines);
          expect(await stayStatus(s.guest.stayId)).toBe('in_house');
        });
      } else {
        it('the four actions are 403 expired_hard_lock, everything else licence_revoked, and the house stays as it was', async () => {
          const s = await arrange('2026-11-03', true);
          const before = await counts();
          const refused = {
            'POST /stays/:id/folio/payments': await fd.post(`/stays/${s.guest.stayId}/folio/payments`, { method: 'cash', amountMinor: 5_000, key: 'pay-locked-0003' }),
            'POST /stays/:id/folio/documents': await fd.post(`/stays/${s.guest.stayId}/folio/documents`, { kind: 'receipt', key: 'doc-locked-0001' }),
            'POST /stays/:id/check-out': await fd.post(`/stays/${s.guest.stayId}/check-out`, { version: s.guest.version }),
            'GET /stays/:id/check-out-preview': await fd.get(`/stays/${s.guest.stayId}/check-out-preview`),
            'POST /business-day/close': await fd.post('/business-day/close', { day: '2026-11-02' }),
          };
          const answers = Object.fromEntries(Object.entries(refused).map(([route, res]) => [route, answer(res)]));
          expect(answers).toEqual(everyoneAnswers(answers, [403, 'expired_hard_lock']));
          // Not the expiry: the revocation comes first for everything the four actions do not cover.
          expect(answer(await fd.get('/guests'))).toEqual([403, 'licence_revoked']);
          expect(answer(await fd.post('/guests', { firstName: 'Ana', lastName: 'Anić' }))).toEqual([403, 'licence_revoked']);
          expect(await counts()).toEqual(before);
          expect(await stayStatus(s.guest.stayId)).toBe('in_house');
          // The screens that say why still answer.
          expect((await fd.get('/health')).status).toBe(200);
          expect((await fd.get('/licence')).body).toMatchObject({ state: 'EXPIRED', expiryMode: 'hard_lock', subscriptionStatus: 'revoked' });
        });
      }

      if (expired && mode === 'safe_mode') {
        // Plain expiry in safe mode still reads (licence-expiry-flows); revoked + expired does not.
        it('safe mode reading does not survive the revocation', async () => {
          await arrange('2026-11-03', true);
          for (const path of ['/guests', '/units', '/rate-plans', '/business-days?from=2026-11-01&to=2026-11-04']) {
            expect([path, answer(await fd.get(path))]).toEqual([path, [403, 'licence_revoked']]);
          }
        });
      }
    });
  });

  describe('the revocation survives a restart and is lifted only by a signed licence', () => {
    // After the revocation every row restarts the service (memory dropped, state read from the database) and lets the
    // Admin Panel answer in a way that is NOT a new signed licence. Mutations: markRevoked not awaited / not written;
    // reload() not reading revoked_at; noteRevocation accepting any 403, or clearing on any non-revoked answer;
    // a lift when the heartbeat alone succeeds (the two fetch rows); a lift on a licence that fails verification.
    const CONDITIONS: Array<[string, () => void]> = [
      ['the Admin Panel is down (503)', () => fd.fake.setDown(true)],
      ['every call answers 500', () => fd.fake.setRefusal({ status: 500, code: 'internal_error' })],
      ['every call answers 429', () => fd.fake.setRefusal({ status: 429, code: 'rate_limited' })],
      ['every call answers another 403 code', () => fd.fake.setRefusal({ status: 403, code: 'forbidden_something' })],
      ['the heartbeat is answered 200 but the licence fetch is 503', () => fd.fake.setLicenceFault('unavailable')],
      ['the heartbeat is answered 200 but the fetched licence has a broken signature', () => fd.fake.setLicenceFault('bad_signature')],
    ];

    it.each(CONDITIONS)('%s: still revoked, in memory, in the database and for a service started afresh', async (_name, condition) => {
      await fd.reset(withModules('safe_mode'));
      await revoke();
      const stored = await revokedAt();
      expect(stored).not.toBeNull();

      fd.fake.setRefusal(null);
      condition();
      for (let round = 0; round < 2; round += 1) {
        await licence().reload();
        await licence().heartbeat();
        await licence().idle();
      }

      expect(licence().isRevoked()).toBe(true);
      expect(await revokedAt()).toEqual(stored);
      expect(answer(await fd.get('/guests'))).toEqual([403, 'licence_revoked']);
      expect((await fd.get('/licence')).body).toMatchObject({ state: 'VALID', subscriptionStatus: 'revoked' });
      const restarted = await freshService();
      expect(restarted.isRevoked()).toBe(true);
      expect(restarted.snapshot()).toMatchObject({ state: 'VALID', subscriptionStatus: 'revoked' });
      await restarted.idle();
    });

    it('revoked while the Admin Panel is down, and admitted when it answers again (lifted once, not before)', async () => {
      await fd.reset(withModules('safe_mode'));
      await revoke();
      fd.fake.setRefusal(null);
      fd.fake.setDown(true);
      await licence().reload();
      await licence().heartbeat();
      await licence().idle();
      expect(answer(await fd.get('/guests'))).toEqual([403, 'licence_revoked']);

      await admitAgain();
      expect(answer(await fd.get('/guests'))).toEqual([200, undefined]);
      expect(await revokedAt()).toBeNull();
      await licence().reload();
      expect(licence().isRevoked()).toBe(false);
      expect((await freshService()).isRevoked()).toBe(false);
    });

    it('a repeated revocation keeps the first time', async () => {
      await fd.reset(withModules('safe_mode'));
      await revoke();
      const first = await revokedAt();
      await licence().reload();
      await revoke();
      expect(await revokedAt()).toEqual(first);
    });

    // There is no API path to a second activation: the row exists, so the code is not even spent. The only way to a
    // new row is an operator deleting the old one, and the new row must not inherit the revocation.
    it('activation while the revoked row exists is 409 already_activated and keeps the revocation; a new row is not revoked', async () => {
      await fd.reset(withModules('safe_mode'));
      await revoke();
      fd.fake.setRefusal(null);
      const code = () => fd.fake.issueCode({ licence: { modules: ALL_MODULES, limits: { rooms: 20, users: 10 }, expiry_mode: 'safe_mode' } });
      await expect(fd.app.get(ActivationService).activate(code())).rejects.toMatchObject({ code: 'already_activated', status: 409 });
      await licence().reload();
      expect(licence().isRevoked()).toBe(true);
      expect(answer(await fd.get('/guests'))).toEqual([403, 'licence_revoked']);

      await fd.sql('DELETE FROM installation_licence');
      await licence().reload();
      expect(answer(await fd.get('/guests'))).toEqual([403, 'not_activated']);
      await fd.app.get(ActivationService).activate(code());
      await licence().reload();
      expect(licence().isRevoked()).toBe(false);
      expect(await revokedAt()).toBeNull();
      expect(answer(await fd.get('/guests'))).toEqual([200, undefined]);
    });
  });

  describe('routes that need no licence', () => {
    // Mutation: the revoked branch placed before the @Unlicensed return, or in a global filter (the licence screen
    // and login would be refused and the owner could not even see why).
    it('health, the licence screen, auth and setup still answer; the screen says revoked', async () => {
      await scene(withModules('safe_mode'));
      await revoke();
      const throwaway = await sessionCookieFor(fd.app, fd.managerId);
      const open = {
        'GET /health': await fd.get('/health', fd.owner),
        'GET /licence': await fd.get('/licence', fd.owner),
        'GET /licence/details': await fd.get('/licence/details', fd.owner),
        'GET /auth/config': await fd.get('/auth/config', fd.owner),
        'GET /auth/me': await fd.get('/auth/me', fd.owner),
        'GET /setup/status': await fd.get('/setup/status', fd.owner),
        'POST /auth/login': await fd.post('/auth/login', { email: 'nobody@example.com', password: 'not-a-password-1' }, fd.owner),
        'POST /auth/logout': await fd.post('/auth/logout', {}, throwaway),
      };
      const refused = Object.entries(open).filter(([, res]) => licenceRefused(res) || res.status >= 500).map(([key, res]) => `${key} ${res.status}`);
      expect(refused).toEqual([]);
      for (const key of ['GET /health', 'GET /licence', 'GET /licence/details', 'GET /auth/config', 'GET /auth/me']) {
        expect([key, open[key as keyof typeof open].status]).toEqual([key, 200]);
      }
      // Setup is finished in this hotel, so the setup routes answer 410 setup_done: the setup answer, not the licence's.
      expect([open['GET /setup/status'].status, open['GET /setup/status'].body.code]).toEqual([410, 'setup_done']);
      expect(open['GET /licence'].body).toMatchObject({ activated: true, state: 'VALID', subscriptionStatus: 'revoked' });
      expect(open['GET /licence/details'].body).toMatchObject({ state: 'VALID', subscriptionStatus: 'revoked' });
    });
  });

  describe('background jobs', () => {
    const URL_FEED = 'https://cal.example.test/airbnb/SECRET-feed-path-5be21c.ics';
    type LookupHook = (host: string, opts: object, cb: (err: Error | null, address: unknown, family?: number) => void) => void;
    type RequestFn = typeof import('node:https').request;

    it('the iCal job pulls nothing while the installation is revoked and pulls again when it is admitted', async () => {
      await fd.reset(withModules('safe_mode'));
      let pulls = 0;
      const fakeRequest = (options: RequestOptions, cb: (res: IncomingMessage) => void) => {
        const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
        req.destroy = () => undefined;
        req.end = () => {
          (options.lookup as unknown as LookupHook)(String(options.hostname), {}, (err) => {
            if (err) {
              req.emit('error', err);
              return;
            }
            pulls += 1;
            const body = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nEND:VCALENDAR\r\n';
            cb(Object.assign(Readable.from([Buffer.from(body)]), { statusCode: 200, headers: {} }) as unknown as IncomingMessage);
          });
        };
        return req;
      };
      const fetcher = fd.app.get(IcalFetcher);
      fetcher.deps = {
        lookup: async () => [{ address: '93.184.216.34', family: 4 as const }],
        request: fakeRequest as unknown as RequestFn,
      };
      try {
        const unit = await fd.post('/units', { name: 'Apartman 7' }, fd.manager);
        expect(unit.status).toBe(201);
        const feed = await fd.post('/ical/feeds', { unitId: unit.body.id, direction: 'import', channel: 'airbnb', url: URL_FEED }, fd.manager);
        expect(feed.status).toBe(201);
        const due = () => fd.sql(`UPDATE ical_feed SET next_pull_at = '2000-01-01', lease_until = NULL`);
        const job = fd.app.get(IcalSyncScheduler);

        await due();
        await revoke();
        expect(await job.runOnce()).toEqual({ pulled: 0, reconciled: 0, exported: 0 });
        expect(pulls).toBe(0);
        expect(await fd.sql(`SELECT 1 FROM ical_feed WHERE last_attempt_at IS NOT NULL`)).toHaveLength(0);
        // The manual refresh is a licensed route: refused at the guard.
        expect(answer(await fd.post(`/ical/feeds/${feed.body.feed.id}/refresh`, {}, fd.manager))).toEqual([403, 'licence_revoked']);

        await admitAgain();
        await due();
        expect(await job.runOnce()).toMatchObject({ pulled: 1 });
        expect(pulls).toBe(1);
      } finally {
        fetcher.deps = {};
      }
    });

    // FINDING, pinned as it is: NightAuditScheduler.run() asks only the resolver for business_day.close and never
    // looks at isRevoked(). A revoked installation with a VALID signed licence therefore still closes the day by
    // itself, which matches the manual route (business_day.close is allowed under revocation) but is not written down
    // anywhere. With an expired hard_lock licence the resolver turns it off, as for the manual route.
    describe('the automatic night audit (NightAuditScheduler.runOnce)', () => {
      const prepare = async (mode: 'safe_mode' | 'hard_lock') => {
        await fd.reset(withModules(mode));
        expect((await fd.put('/settings/business', { autoCloseTime: '03:00' })).status).toBeLessThan(300);
        const pid = await fd.app.get(PropertyContext).id();
        await fd.ta.testDb.db.transaction((tx) => fd.app.get(BusinessDayService).lockOpen(tx, pid, 'share'));
        await revoke();
        fd.fake.setRefusal(null);
        fd.fake.setDown(true);
        await licence().reload();
        await fd.travel(new Date('2026-11-03T02:00:00Z')); // 03:00 in Belgrade: the open day 2026-11-02 is due (fresh sessions)
      };
      const openDays = () => fd.sql<{ day: string }>(`SELECT day::text AS day FROM business_day WHERE status = 'open'`);

      it('revoked, signed licence VALID: it still closes the day (finding)', async () => {
        await prepare('safe_mode');
        expect(await fd.app.get(NightAuditScheduler).runOnce()).toBe('closed');
        expect(await openDays()).not.toContainEqual({ day: '2026-11-02' });
        expect(await fd.sql(`SELECT status FROM business_day WHERE day = '2026-11-02'`)).toEqual([{ status: 'closed' }]);
      });

      it('revoked, expired hard_lock: it is off, like the manual close', async () => {
        await prepare('hard_lock');
        fd.shiftLicence(400 * DAY_MS);
        expect(await fd.app.get(NightAuditScheduler).runOnce()).toBe('disabled');
        expect(await openDays()).toEqual([{ day: '2026-11-02' }]);
        expect(answer(await fd.post('/business-day/close', { day: '2026-11-02' }, fd.owner))).toEqual([403, 'expired_hard_lock']);
      });
    });
  });
});
