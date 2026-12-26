import { ActivationService } from '../src/licensing/activation.service';
import { LicenceService, renewalDue, type LicenceSnapshot } from '../src/licensing/licence.service';
import { LicenceStore } from '../src/licensing/licence.store';
import { LICENSING_CONFIG, type LicensingConfig } from '../src/licensing/licensing.config';
import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

// The whole life of one licence on one running hotel, in the order the Admin Panel's own lifecycle spec walks it:
// activation, renewal, suspension, reactivation, cancellation, revocation, expiry (safe_mode, then hard_lock), and a
// renewal that reopens an expired house. Real signed licences: the fake Admin Panel signs with the real SDK and the
// hotel verifies, stores and evaluates them through LicenceService and LicenceStore on a real database.
//
// licence-states.e2e-spec.ts holds every route against every state; this spec holds a few representative routes of
// each class against every state IN SEQUENCE, in one database, so it also covers what happens BETWEEN states: which
// signed licence moves the state, that nothing needs a restart, that a restart changes nothing, and what survives.
// The tests depend on each other (one house walks through all of them); a failure in an early one makes the later
// ones fail too, read the first.
//
// Routes: O = @Unlicensed (health, licence screen, details, auth/me). R = a read of a class S route (guest.view,
// unit.view). W = new work, class B (POST /guests, PUT /settings/business). H = what the guest in the house needs
// (folio.pay, folio.document, business_day.close, stay.check_out), probed with a zero id so nothing is written: "let
// through" means the handler answered (no licence refusal, not 401, no 5xx), as in licence-states.
//
// NOT ASSERTED, on purpose: stay.check_out (and the other three H actions) under suspension, cancellation and
// revocation stays as it was by the owner's confirmed decision of 2026-12-23 (docs/contracts/admin-panel.md). Check-out is not touched under those
// three at all. The other three H actions are pinned there as CURRENT BEHAVIOUR only (they equal what
// licence-states.e2e-spec.ts and licence-revoked.e2e-spec.ts already pin); a decision of the owner changes these
// lines together with those specs.

jest.setTimeout(300_000);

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
const LIMITS = { rooms: 20, users: 10 };
const NO_ID = '00000000-0000-4000-8000-000000000000';
/** Where the Admin Panel's clock and the hotel's licence clock stand from the renewal on: 20 days ahead of the real one. */
const OFFSET = 20 * DAY_MS;

/** The 403 codes LicenceGuard answers with. Anything else means the licence let the request in. */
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
const refusedByLicence = (res: Res) => res.status === 403 && LICENCE_CODES.has(res.body?.code ?? '');
const later = () => new Promise<void>((resolve) => setTimeout(resolve, 25)); // issued_at must be later in milliseconds

describe('the lifecycle of a licence on one hotel (e2e)', () => {
  let fd: FrontDesk;
  let stayId: string;
  let guestNo = 0;
  let payNo = 0;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterEach(() => {
    fd.fake.setRefusal(null);
    fd.fake.setDown(false);
    fd.fake.setLicenceFault(null);
  });
  afterAll(async () => {
    await fd.close();
  });

  const service = () => fd.app.get(LicenceService);
  const store = () => fd.app.get(LicenceStore);
  const stored = async () => (await store().get())!;
  const licenceFetches = () => fd.fake.requests.filter((r) => r.method === 'GET' && r.path.startsWith('/v1/license')).length;
  const guests = async () => (await fd.sql<{ n: number }>('SELECT count(*)::int AS n FROM guest'))[0].n;
  const payments = async () => (await fd.sql<{ n: number }>('SELECT count(*)::int AS n FROM payment'))[0].n;
  const licenceBody = async () => (await fd.get('/licence', fd.owner)).body;
  const detailsBody = async () => (await fd.get('/licence/details', fd.owner)).body;

  /** Both clocks move: the Admin Panel's (issued_at of what it signs next) and the hotel's licence clock. */
  async function warp(ms: number): Promise<void> {
    await later();
    fd.fake.setNow(new Date(Date.now() + ms));
    fd.shiftLicence(ms);
  }

  /** The Admin Panel signs a new licence (revision + 1), and the next heartbeat announces and fetches it. */
  async function signed(patch: Parameters<FrontDesk['fake']['setLicence']>[0]): Promise<void> {
    await later();
    fd.fake.setLicence(patch);
    await service().heartbeat();
    await service().idle();
  }

  /** Lets the memory writes of the evaluations so far reach the database. */
  async function settled(): Promise<void> {
    await licenceBody();
    await service().idle();
  }

  /**
   * A restart: the app's service forgets everything and reads the database again, and a second service built from the
   * same store and config (as a new process would) agrees with it. Returns what both say, for the caller to compare.
   */
  async function restarted(): Promise<LicenceSnapshot> {
    await settled();
    await service().reload();
    const fresh = new LicenceService(store(), fd.app.get(LICENSING_CONFIG) as LicensingConfig);
    await fresh.reload();
    const snapshot = fresh.snapshot();
    expect(fresh.isRevoked()).toBe(service().isRevoked());
    expect(snapshot).toMatchObject({
      state: service().snapshot().state,
      subscriptionStatus: service().snapshot().subscriptionStatus,
      expiryMode: service().snapshot().expiryMode,
    });
    await fresh.idle();
    return snapshot;
  }

  /** What the licence screen and GET /licence/details say, which must be the same story. */
  async function screen(want: { state: string; subscriptionStatus: string; expiryMode: string }): Promise<void> {
    expect(await licenceBody()).toMatchObject({ activated: true, ...want });
    expect(await detailsBody()).toMatchObject(want);
  }

  /** Class O: always answers, whatever the licence says. */
  async function openRoutesAnswer(): Promise<void> {
    for (const path of ['/health', '/licence', '/licence/details', '/auth/me']) {
      const res = await fd.get(path, fd.owner);
      expect([path, res.status]).toEqual([path, 200]);
    }
  }

  type Want = string | null;
  /** `null`: the licence lets it through. A code: 403 with exactly that code. */
  function check(label: string, res: Res, want: Want, success?: (res: Res) => boolean): void {
    if (want === null) {
      const letThrough = !refusedByLicence(res) && res.status !== 401 && res.status < 500;
      expect([label, letThrough, success ? success(res) : true]).toEqual([label, true, true]);
    } else {
      expect([label, res.status, res.body?.code]).toEqual([label, 403, want]);
    }
  }
  const is2xx = (res: Res) => res.status >= 200 && res.status < 300;
  const is200 = (res: Res) => res.status === 200;

  /**
   * One representative of each class against `want`. house: the three H actions that are not check-out; checkOut: that
   * one, or 'skip' where it is left as it was by the owner's decision. R must be 200 and W must be 2xx where the licence lets them in.
   */
  async function routes(want: { read: Want; work: Want; house: Want; checkOut: Want | 'skip' }): Promise<void> {
    await openRoutesAnswer();
    check('GET /guests', await fd.get('/guests', fd.owner), want.read, is200);
    check('GET /units', await fd.get('/units', fd.owner), want.read, is200);
    const before = await guests();
    guestNo += 1;
    check(
      'POST /guests',
      await fd.post('/guests', { firstName: `Gost${String.fromCharCode(64 + guestNo)}`, lastName: 'Ciklus' }, fd.owner),
      want.work,
      is2xx,
    );
    check('PUT /settings/business', await fd.put('/settings/business', { noShowCharge: 'none' }, fd.owner), want.work, is2xx);
    expect(await guests()).toBe(want.work === null ? before + 1 : before);
    check('POST /stays/:id/folio/payments', await fd.post(`/stays/${NO_ID}/folio/payments`, {}, fd.owner), want.house);
    check('POST /stays/:id/folio/documents', await fd.post(`/stays/${NO_ID}/folio/documents`, {}, fd.owner), want.house);
    check('POST /business-day/close', await fd.post('/business-day/close', {}, fd.owner), want.house);
    if (want.checkOut !== 'skip') check('POST /stays/:id/check-out', await fd.post(`/stays/${NO_ID}/check-out`, {}, fd.owner), want.checkOut);
  }

  const ALLOWED = { read: null, work: null, house: null, checkOut: null } as const;
  /** Suspended and cancelled: everything licensed is locked except the CURRENT BEHAVIOUR of the three H actions; check-out is not asserted. */
  const LOCKED = (code: 'licence_suspended' | 'licence_revoked', house: Want) => ({ read: code, work: code, house, checkOut: 'skip' as const });

  /** A real payment on the guest in the house, after the licence let it through. */
  async function pay(amountMinor: number): Promise<void> {
    payNo += 1;
    const before = await payments();
    const res = await fd.post(`/stays/${stayId}/folio/payments`, { method: 'cash', amountMinor, key: `pay-flow-000${payNo}` });
    expect([res.status, res.body?.code]).toEqual([201, undefined]);
    expect(await payments()).toBe(before + 1);
  }

  // ---- 1. activation by code --------------------------------------------------------------------------------------
  // Mutations: activation storing the licence without its key chain / memory (the evaluation after a restart is
  // INVALID or stale); modules or limits not read from the signed payload; a second activation consuming the code.
  it('1 activation: a code activates the installation, the signed licence is VALID with its modules and limits, a second code is 409', async () => {
    await fd.reset({ modules: ALL_MODULES, limits: LIMITS, expiry_mode: 'safe_mode' });
    const row = await stored();
    expect(row.envelope.payload).toMatchObject({ revision: 1, subscription_status: 'active', product: 'hotel', expiry_mode: 'safe_mode' });
    expect(row.revokedAt).toBeNull();
    expect(row.memory.highestRevision).toBeGreaterThanOrEqual(1);

    await screen({ state: 'VALID', subscriptionStatus: 'active', expiryMode: 'safe_mode' });
    const body = await licenceBody();
    expect(body).toMatchObject({ modules: ALL_MODULES, limits: LIMITS, daysLeft: 30, expiryWarning: null });
    expect(body.renewal).toBeUndefined();
    const details = await detailsBody();
    expect(details.installationId).toBe(row.installationId);
    expect(details.limits).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'rooms', limit: 20 }), expect.objectContaining({ key: 'users', limit: 10 })]),
    );

    // The house the rest of the file works on: one guest in house, two nights, nothing paid yet.
    const { typeId, planId, unitIds } = await fd.pricedType('DBL', 2);
    ({ stayId } = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-04'));

    await routes(ALLOWED);
    await pay(1_000_000);

    const code = fd.fake.issueCode({ licence: { modules: ALL_MODULES, limits: LIMITS, expiry_mode: 'safe_mode' } });
    await expect(fd.app.get(ActivationService).activate(code)).rejects.toMatchObject({ code: 'already_activated', status: 409 });
    expect((await stored()).installationId).toBe(row.installationId);
    await screen({ state: 'VALID', subscriptionStatus: 'active', expiryMode: 'safe_mode' });
  });

  // ---- 2. renewal -------------------------------------------------------------------------------------------------
  // Mutations: heartbeat renewing (or fetching) before half the span is gone; renewalDue never true (the lease runs out
  // unasked); saveLicence keeping the old term; the evaluation after the fetch not using the new valid_until.
  it('2 renewal: no fetch before half the lease is gone; past half the heartbeat fetches, the new revision has a later term', async () => {
    const first = (await stored()).envelope.payload;
    const fetchesBefore = licenceFetches();
    await service().heartbeat();
    await service().idle();
    expect(licenceFetches()).toBe(fetchesBefore); // day 0: not due, nothing announced

    await warp(OFFSET);
    // 20 of 30 days gone: still VALID, the 14-day warning shows, and renewal is due.
    expect(await licenceBody()).toMatchObject({ state: 'VALID', daysLeft: 10, expiryWarning: 14 });
    expect(renewalDue(first, new Date(Date.now() + OFFSET))).toBe(true);

    await service().heartbeat();
    await service().idle();
    expect(licenceFetches()).toBe(fetchesBefore + 1);

    const renewed = await stored();
    expect(renewed.envelope.payload.revision).toBe(first.revision + 1);
    expect(Date.parse(renewed.envelope.payload.issued_at)).toBeGreaterThan(Date.parse(first.issued_at));
    expect(Date.parse(renewed.envelope.payload.valid_until)).toBeGreaterThan(Date.parse(first.valid_until) + 19 * DAY_MS);
    expect(renewed.memory.highestRevision).toBe(first.revision + 1);
    expect(Date.parse(renewed.memory.highestNow as string) - Date.now()).toBeGreaterThan(19 * DAY_MS); // the watermark follows the licence clock
    expect(service().snapshot().renewal).toMatchObject({ ok: true });
    expect((await detailsBody()).renewal).toBeUndefined(); // the screen shows a renewal only when it failed

    await screen({ state: 'VALID', subscriptionStatus: 'active', expiryMode: 'safe_mode' });
    expect(await licenceBody()).toMatchObject({ daysLeft: 30, expiryWarning: null });
    await routes(ALLOWED);
    expect((await restarted()).state).toBe('VALID');
    await routes(ALLOWED);
  });

  // ---- 3. suspension ----------------------------------------------------------------------------------------------
  // Mutations: the guard not checking LOCKING_SUBSCRIPTION_STATUSES (a suspended licence has valid dates, so the
  // library's EXPIRED would answer safe_mode_blocked for work and let reading through); the snapshot not carrying
  // subscription_status; a failed heartbeat changing the state; the suspension not stored (restart opens the house).
  it('3 suspension: a signed suspended licence locks reading and new work at once (licence_suspended), through a restart and an outage', async () => {
    const before = await stored();
    await warp(OFFSET);
    await signed({ subscription_status: 'suspended' });

    const row = await stored();
    expect(row.envelope.payload).toMatchObject({ revision: before.envelope.payload.revision + 1, subscription_status: 'suspended' });
    expect(Date.parse(row.envelope.payload.valid_until)).toBeGreaterThan(Date.now() + OFFSET); // the dates are still good: it is the status
    expect(Date.parse(row.memory.highestNow as string)).toBeGreaterThanOrEqual(Date.parse(before.memory.highestNow as string)); // never lowered
    expect(row.memory.highestRevision).toBe(row.envelope.payload.revision);

    await screen({ state: 'EXPIRED', subscriptionStatus: 'suspended', expiryMode: 'safe_mode' });
    // house: CURRENT BEHAVIOUR (safe_mode lets the three H actions through, as licence-states.e2e-spec.ts pins). Check-out not asserted.
    await routes(LOCKED('licence_suspended', null));
    expect((await restarted()).subscriptionStatus).toBe('suspended');
    await routes(LOCKED('licence_suspended', null));

    // The Admin Panel is down: the held licence keeps its state, it is not "relaxed" by silence.
    fd.fake.setDown(true);
    await service().heartbeat();
    await service().idle();
    await screen({ state: 'EXPIRED', subscriptionStatus: 'suspended', expiryMode: 'safe_mode' });
    await routes(LOCKED('licence_suspended', null));
  });

  // ---- 4. reactivation --------------------------------------------------------------------------------------------
  // Mutations: a licence evaluation cached past a new licence (cache not dropped by saveLicence: the house stays locked
  // up to 60 s); reactivation needing a reload; saveLicence refusing the higher revision; the stored memory of the
  // suspended licence (EXPIRED, highestNow) locking the active one (clock_rollback).
  it('4 reactivation: a signed active licence opens everything at once, without a restart, and it stays open after one', async () => {
    const suspended = await stored();
    await warp(OFFSET);
    await signed({ subscription_status: 'active' });
    expect((await stored()).envelope.payload.revision).toBe(suspended.envelope.payload.revision + 1);

    await screen({ state: 'VALID', subscriptionStatus: 'active', expiryMode: 'safe_mode' });
    await routes(ALLOWED);
    await pay(100_000);
    expect((await restarted()).state).toBe('VALID');
    await routes(ALLOWED);
  });

  // ---- 5. cancellation --------------------------------------------------------------------------------------------
  // Mutations: 'cancelled' missing from LOCKING_SUBSCRIPTION_STATUSES (reading would stay open); the guard comparing
  // only 'suspended'; a cancelled licence that cannot be undone by a later signed active one.
  it('5 cancellation: cancelled locks like suspended, and a later signed active licence still reopens it', async () => {
    await warp(OFFSET);
    await signed({ subscription_status: 'cancelled' });
    await screen({ state: 'EXPIRED', subscriptionStatus: 'cancelled', expiryMode: 'safe_mode' });
    await routes(LOCKED('licence_suspended', null)); // house: CURRENT BEHAVIOUR as above
    expect((await restarted()).subscriptionStatus).toBe('cancelled');
    await routes(LOCKED('licence_suspended', null));

    await warp(OFFSET);
    await signed({ subscription_status: 'active' });
    await screen({ state: 'VALID', subscriptionStatus: 'active', expiryMode: 'safe_mode' });
    await routes(ALLOWED);
  });

  // ---- 6. revocation ----------------------------------------------------------------------------------------------
  // Mutations: noteRevocation not stored (a restart opens the house); isRevoked missing from the guard (the signed
  // licence is still VALID, so only the stored revocation can lock); the revocation lifted by a failed or tampered
  // licence, by an outage or by the heartbeat alone; saveLicence not clearing revoked_at; the snapshot not saying
  // 'revoked'. licence-revoked.e2e-spec.ts has the full set of conditions and real payloads; this is the lifecycle.
  it('6 revocation: 403 installation_revoked locks reading and work although the signed licence is VALID; only a signed licence lifts it', async () => {
    fd.fake.setRefusal({ status: 403, code: 'installation_revoked' });
    await service().heartbeat();
    await service().idle();
    expect(service().isRevoked()).toBe(true);
    expect((await stored()).revokedAt).not.toBeNull();

    // The signed licence still says VALID; the screen says revoked.
    await screen({ state: 'VALID', subscriptionStatus: 'revoked', expiryMode: 'safe_mode' });
    await routes(LOCKED('licence_revoked', null)); // house: CURRENT BEHAVIOUR (licence-revoked.e2e-spec.ts); check-out not asserted

    // A restart with the Admin Panel down: still revoked, in the database and in a service started afresh.
    fd.fake.setRefusal(null);
    fd.fake.setDown(true);
    expect((await restarted()).subscriptionStatus).toBe('revoked');
    await service().heartbeat();
    await service().idle();
    expect(service().isRevoked()).toBe(true);
    await routes(LOCKED('licence_revoked', null));

    // The Admin Panel answers again but its licence fails verification: a renewal that is no renewal lifts nothing.
    fd.fake.setDown(false);
    fd.fake.setLicenceFault('bad_signature');
    await service().heartbeat();
    await service().idle();
    expect(service().isRevoked()).toBe(true);
    expect((await stored()).revokedAt).not.toBeNull();
    await routes(LOCKED('licence_revoked', null));
    fd.fake.setLicenceFault(null);

    // A good signed licence (a new revision) lifts it, in memory and in the database, at once.
    const revisionBefore = (await stored()).envelope.payload.revision;
    await warp(OFFSET);
    await signed({});
    expect(service().isRevoked()).toBe(false);
    expect((await stored()).revokedAt).toBeNull();
    expect((await stored()).envelope.payload.revision).toBe(revisionBefore + 1);
    await screen({ state: 'VALID', subscriptionStatus: 'active', expiryMode: 'safe_mode' });
    await routes(ALLOWED);
    expect((await restarted()).subscriptionStatus).toBe('active');
    expect(service().isRevoked()).toBe(false);
    await routes(ALLOWED);
  });

  // ---- 7. expiry --------------------------------------------------------------------------------------------------
  // Mutations (safe_mode): SAFE_MODE_ALLOWED losing guest.view/unit.view (reading answers safe_mode_blocked) or gaining
  // guest.manage / settings.manage (work passes); the guard returning before the resolver for H actions; highestNow not
  // stored at expiry (a restart plus a set-back clock would revive the licence, licence-clock-rollback.e2e-spec.ts).
  // Mutations (hard_lock): the resolver ignoring expiry_mode; the H actions bypassing the resolver (the in-house
  // actions would pass under hard_lock, which is what "expired_hard_lock" for them pins); an expiry_mode change in a
  // renewed licence not taken over.
  it('7a expiry, safe_mode: reading and the guest in the house still work, new work is safe_mode_blocked, through a restart', async () => {
    fd.shiftLicence(400 * DAY_MS);
    await screen({ state: 'EXPIRED', subscriptionStatus: 'active', expiryMode: 'safe_mode' });
    await routes({ read: null, work: 'safe_mode_blocked', house: null, checkOut: null });
    await pay(500_000); // the guest in the house still pays after expiry

    // The watermark stopped at grace_until (+1 ms): an expired licence stays expired, and it is stored.
    await settled();
    const row = await stored();
    expect(Date.parse(row.memory.highestNow as string)).toBeLessThanOrEqual(Date.parse(row.envelope.payload.grace_until) + 1);
    expect(Date.parse(row.memory.highestNow as string) - Date.now()).toBeGreaterThan(56 * DAY_MS);

    expect((await restarted()).state).toBe('EXPIRED');
    await routes({ read: null, work: 'safe_mode_blocked', house: null, checkOut: null });
  });

  it('7b expiry, hard_lock: a renewed licence with expiry_mode hard_lock locks everything but the open routes, through a restart', async () => {
    await later();
    fd.fake.setNow(new Date(Date.now() + OFFSET)); // the Admin Panel's clock stays where it was; only the hotel's has run on
    await signed({ expiry_mode: 'hard_lock' });
    expect((await stored()).envelope.payload.expiry_mode).toBe('hard_lock');

    await screen({ state: 'EXPIRED', subscriptionStatus: 'active', expiryMode: 'hard_lock' });
    const paymentsBefore = await payments();
    await routes({ read: 'expired_hard_lock', work: 'expired_hard_lock', house: 'expired_hard_lock', checkOut: 'expired_hard_lock' });
    expect(await payments()).toBe(paymentsBefore);

    expect((await restarted()).expiryMode).toBe('hard_lock');
    await routes({ read: 'expired_hard_lock', work: 'expired_hard_lock', house: 'expired_hard_lock', checkOut: 'expired_hard_lock' });
  });

  it('8 renewal after expiry: a signed licence from the Admin Panel (its clock caught up) reopens the house without a restart', async () => {
    await later();
    fd.fake.setNow(new Date(Date.now() + 400 * DAY_MS));
    await signed({ expiry_mode: 'safe_mode' });

    await screen({ state: 'VALID', subscriptionStatus: 'active', expiryMode: 'safe_mode' });
    expect(Date.parse((await stored()).envelope.payload.valid_until)).toBeGreaterThan(Date.now() + 420 * DAY_MS);
    await routes(ALLOWED);
    await pay(100_000);
    expect((await restarted()).state).toBe('VALID');
    await routes(ALLOWED);
  });
});
