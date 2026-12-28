import request from 'supertest';
import { LicenceService } from '../src/licensing/licence.service';
import { changedTables, fingerprint } from './db-fingerprint';
import { DAY_MS, DEFAULT_HOLDER, startFrontDesk, type FrontDesk } from './front-desk';

// After the licence expired, a change is refused AND NOTHING IS WRITTEN. The existing specs already show the refusal
// route by route (licence-states.e2e-spec.ts, with empty bodies and zero ids) and, for a few routes, five row counts
// (licence-expiry-flows.e2e-spec.ts). An empty body or a zero id writes nothing even when the guard lets it in, so
// those cannot tell a guard that works from a handler that fails on its own. Here every request has a body that WOULD
// succeed (it does, after the renewal below), and the whole database is compared before and after.
//
// Then the licence is renewed: a new signed licence from the Admin Panel, taken over by the heartbeat. The same
// requests work at once, with no restart (nothing here calls LicenceService.reload()), and each one writes.
//
// What the code does, found while writing this: the refusal is 403 with the code safe_mode_blocked (safe_mode) or
// expired_hard_lock (hard_lock). It is not 402 anywhere in the hotel API.
//
// Not in this table, by design of safe-mode.ts: payments, refunds, documents, check-out and closing the day are
// allowed after expiry in safe_mode (licence-expiry-flows.e2e-spec.ts), and the cleaner's rotate/deactivate too.
//
// The same house and the same requests are also run against a SUSPENDED subscription and a REVOKED installation, in both
// expiry modes (licence-states.e2e-spec.ts has those states with empty bodies and zero ids only; licence-revoked has five
// requests and four row counts). Every row but the line storno (see its row) is a class B route, so the refusal is
// licence_suspended or licence_revoked in either mode, and the way out is a signed active licence (suspended) or a signed 200 licence from the Admin Panel (revoked).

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
const URL_AIRBNB = 'https://cal.example.test/ical/writes-spec-airbnb.ics';
const URL_BOOKING = 'https://cal.example.test/ical/writes-spec-booking.ics';
const later = () => new Promise<void>((resolve) => setTimeout(resolve, 25)); // issued_at must be later in milliseconds

interface Row {
  label: string;
  send: () => PromiseLike<request.Response>;
  /** What the same request answers once the licence is renewed; null: not sent again (it would call out to the network). */
  renewed: number[] | null;
  /** An action in SUSPENDED_STILL_ALLOWED: under a suspended hard_lock licence the resolver refuses it (expired_hard_lock). */
  inHouse?: true;
}

describe.each([
  ['expired', 'safe_mode', 'safe_mode_blocked'],
  ['expired', 'hard_lock', 'expired_hard_lock'],
  ['suspended', 'safe_mode', 'licence_suspended'],
  ['suspended', 'hard_lock', 'licence_suspended'],
  ['revoked', 'safe_mode', 'licence_revoked'],
  ['revoked', 'hard_lock', 'licence_revoked'],
] as const)('changes after the licence is %s, expiry_mode %s (e2e)', (lock, expiryMode, refusal) => {
  let fd: FrontDesk;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterEach(() => {
    // The fake Admin Panel is shared by the tests of this block and a reset activates through it.
    fd.fake.setLicence({ subscription_status: 'active' });
    fd.fake.setRefusal(null);
    fd.fake.setDown(false);
  });
  afterAll(() => fd.close());

  const server = () => fd.app.getHttpServer();
  const must = (what: string, res: { status: number; body: unknown }, ...statuses: number[]) => {
    if (!statuses.includes(res.status)) throw new Error(`setup ${what}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  };

  /** A house with everything a change below needs, built while the licence is valid. */
  async function build(): Promise<Row[]> {
    fd.fake.setNow(null); // a previous test moved the Admin Panel's clock for its renewal
    await fd.reset({ modules: ALL_MODULES, limits: { rooms: 30, users: 10 }, expiry_mode: expiryMode });
    const { typeId, planId, unitIds } = await fd.pricedType('DBL', 6);
    const inHouse = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-04');
    const toCheckIn = await fd.bookStay({ typeId, planId, unitId: unitIds[1] }, '2026-11-02', '2026-11-03');
    const toCancel = await fd.bookStay({ typeId, planId, unitId: unitIds[2] }, '2026-11-05', '2026-11-06');
    must('prepayment', await fd.post(`/stays/${inHouse.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: 'wr-pay-00001' }), 201);
    const line = must('charge', await fd.post(`/stays/${inHouse.stayId}/folio/charges`, { kind: 'service', description: 'Mini bar', amountMinor: 5_000, key: 'wr-chg-00001' }), 201);
    must('vat rates', await fd.put('/settings/business', { vatRatesBp: [1000, 2000] }), 200);
    const device = must('pos device', await fd.post('/pos/devices', { name: 'Restoran' }, fd.manager), 201);
    must('ical feed', await fd.post('/ical/feeds', { unitId: unitIds[3], direction: 'import', channel: 'airbnb', url: URL_AIRBNB }, fd.manager), 201);
    const [feed] = await fd.sql<{ id: string }>('SELECT id FROM ical_feed');

    let n = 0;
    const key = (p: string) => `${p}-${String(++n).padStart(5, '0')}`;
    return [
      {
        label: 'POST /reservations',
        send: () =>
          fd.post('/reservations', {
            source: 'front_desk',
            holder: DEFAULT_HOLDER,
            stays: [{ unitTypeId: typeId, arrival: '2026-11-10', departure: '2026-11-11', adults: 2, children: 0, ratePlanId: planId }],
          }),
        renewed: [201],
      },
      { label: 'POST /stays/:id/check-in', send: () => fd.post(`/stays/${toCheckIn.stayId}/check-in`, { version: toCheckIn.version }), renewed: [200] },
      { label: 'POST /reservations/:id/cancel', send: () => fd.post(`/reservations/${toCancel.reservationId}/cancel`, { version: toCancel.version }), renewed: [200] },
      {
        label: 'POST /stays/:id/folio/charges',
        send: () => fd.post(`/stays/${inHouse.stayId}/folio/charges`, { kind: 'service', description: 'Minibar', amountMinor: 7_000, key: key('wr-chg') }),
        renewed: [201],
      },
      // A real line. Its route (folio.line.reverse) is class S since 2026-12-28, for the storno of a training line, and the
      // service refuses a real one with what the guard gives folio.correct; only a suspended hard_lock licence is refused
      // by the guard itself, by the resolver as for the other in-house actions (expired_hard_lock).
      {
        label: 'POST /folio-lines/:id/reverse',
        send: () => fd.post(`/folio-lines/${line.id}/reverse`, { reason: 'Pogrešan unos', key: key('wr-rev') }, fd.manager),
        renewed: [200, 201],
        inHouse: true,
      },
      { label: 'PUT /settings/business', send: () => fd.put('/settings/business', { noShowCharge: 'first_night' }), renewed: [200] },
      {
        label: 'PUT /rate-plans/:id/days',
        send: () => fd.put(`/rate-plans/${planId}/days`, { scope: { kind: 'unit_type', id: typeId }, from: '2026-12-01', to: '2026-12-02', priceMinor: 1 }),
        renewed: [200],
      },
      { label: 'POST /guests', send: () => fd.post('/guests', { firstName: 'Ana', lastName: 'Anić' }), renewed: [201] },
      { label: 'POST /units', send: () => fd.post('/units', { name: 'X-9', unitTypeId: typeId }, fd.manager), renewed: [201] },
      {
        label: 'POST /users',
        send: () => fd.post('/users', { email: 'novi-writes@hotel.test', name: 'Novi', role: 'receptionist', password: 'nova-lozinka-123' }, fd.owner),
        renewed: [201],
      },
      {
        label: 'POST /ical/feeds',
        send: () => fd.post('/ical/feeds', { unitId: unitIds[4], direction: 'import', channel: 'booking', url: URL_BOOKING }, fd.manager),
        renewed: [201],
      },
      { label: 'POST /ical/feeds/:id/refresh', send: () => fd.post(`/ical/feeds/${feed.id}/refresh`, {}, fd.manager), renewed: null },
      { label: 'POST /cleaners', send: () => fd.post('/cleaners', { name: 'Bojana' }, fd.owner), renewed: [201] },
      { label: 'POST /housekeeping/tasks', send: () => fd.post('/housekeeping/tasks', { unitId: unitIds[5], note: 'Zameniti zavesu' }, fd.manager), renewed: [201] },
      {
        label: 'POST /pos/charges (till)',
        send: () =>
          request(server())
            .post('/pos/charges')
            .set('X-Device-Id', device.id)
            .set('X-Device-Credential', device.credential)
            .send({ key: key('wr-bill'), stayId: inHouse.stayId, description: 'Večera', amount: 250_000, vatRateBp: 2000 }),
        renewed: [201],
      },
    ];
  }

  /** The licence goes into the state of this block: past its end, suspended by the Admin Panel, or revoked (then restarted, the Admin Panel down). */
  async function expire(): Promise<void> {
    const licence = fd.app.get(LicenceService);
    if (lock === 'expired') {
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence')).body).toMatchObject({ state: 'EXPIRED', expiryMode });
    } else if (lock === 'suspended') {
      fd.fake.setLicence({ subscription_status: 'suspended' });
      await licence.heartbeat();
      await licence.idle();
      expect((await fd.get('/licence')).body).toMatchObject({ state: 'EXPIRED', subscriptionStatus: 'suspended', expiryMode });
    } else {
      fd.fake.setRefusal({ status: 403, code: 'installation_revoked' });
      await licence.heartbeat();
      await licence.idle();
      await licence.reload();
      fd.fake.setRefusal(null);
      fd.fake.setDown(true);
      await licence.heartbeat();
      await licence.idle();
      // The signed licence still says VALID; only the stored revocation locks.
      expect((await fd.get('/licence')).body).toMatchObject({ state: 'VALID', subscriptionStatus: 'revoked', expiryMode });
    }
    await licence.idle();
  }

  /**
   * The way out of the state of this block, with no restart. Expired: the Admin Panel signs a new licence with its clock
   * caught up (as licence-lifecycle step 8). Suspended: a signed active licence. Revoked: the Admin Panel answers again
   * and the signed 200 licence it sends lifts the revocation (licence-revoked.e2e-spec.ts).
   */
  async function renew(): Promise<void> {
    await later();
    if (lock === 'expired') {
      fd.fake.setNow(new Date(Date.now() + 400 * DAY_MS));
      fd.fake.setLicence({});
    } else if (lock === 'suspended') {
      fd.fake.setLicence({ subscription_status: 'active' });
    } else {
      fd.fake.setRefusal(null);
      fd.fake.setDown(false);
    }
    const licence = fd.app.get(LicenceService);
    await licence.heartbeat();
    await licence.idle();
  }

  // Mutations: a handler that writes before the guard's answer is used (the audit line, an idempotency row, a counter);
  // a route that checks the licence after its write; SAFE_MODE_ALLOWED gaining one of these actions (the request
  // answers 2xx and "wrote" lists it); the guard not applying to a route that authenticates itself (the POS till).
  // Suspended and revoked: removing the LOCKING_SUBSCRIPTION_STATUSES branch or the isRevoked() branch of LicenceGuard
  // (a suspended licence would answer safe_mode_blocked or expired_hard_lock, a revoked one would be let in), or a row's
  // route losing its LicensedAction (the request answers 2xx and "wrote" names its table).
  it('every change is refused with the code of the mode, and not one table changes', async () => {
    const rows = await build();
    await expire();
    const before = await fingerprint(fd);

    const wrong: string[] = [];
    const wrote: string[] = [];
    let last = before;
    for (const row of rows) {
      const res = await row.send();
      const want = row.inHouse && lock === 'suspended' && expiryMode === 'hard_lock' ? 'expired_hard_lock' : refusal;
      if (!(res.status === 403 && res.body?.code === want)) wrong.push(`${row.label}: ${res.status} ${res.body?.code ?? ''}`);
      const now = await fingerprint(fd);
      const tables = changedTables(last, now);
      if (tables.length > 0) wrote.push(`${row.label}: ${tables.join(', ')}`);
      last = now;
    }
    expect(wrong).toEqual([]);
    expect(wrote).toEqual([]);
    await fd.app.get(LicenceService).idle();
    expect(changedTables(before, await fingerprint(fd))).toEqual([]);
  });

  // Mutations: the renewed licence not taken over until a restart (the first request after it is still refused); the
  // evaluation cached past the new licence; a request that is refused for another reason once the licence lets it in
  // (a wrong body here: the setup would have shown it, because the same body is what the second half sends).
  it('a renewal opens the same requests at once, without a restart, and each one writes', async () => {
    const rows = await build();
    await expire();
    for (const row of rows) expect([row.label, (await row.send()).status]).toEqual([row.label, 403]);

    await renew();
    expect((await fd.get('/licence')).body).toMatchObject({ state: 'VALID', expiryMode });

    const wrong: string[] = [];
    const silent: string[] = [];
    let last = await fingerprint(fd);
    for (const row of rows) {
      if (row.renewed === null) continue;
      const res = await row.send();
      if (!row.renewed.includes(res.status)) wrong.push(`${row.label}: wanted ${row.renewed.join('/')}, got ${res.status} ${res.body?.code ?? ''}`);
      const now = await fingerprint(fd);
      if (changedTables(last, now).length === 0) silent.push(row.label);
      last = now;
    }
    expect(wrong).toEqual([]);
    // Each request really wrote: the control that makes "nothing changed" above mean something.
    expect(silent).toEqual([]);
  });
});
