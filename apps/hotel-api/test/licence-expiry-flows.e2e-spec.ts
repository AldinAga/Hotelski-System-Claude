import { LicenceService } from '../src/licensing/licence.service';
import { changedTables, fingerprint } from './db-fingerprint';
import { DAY_MS, DEFAULT_HOLDER, startFrontDesk, type FrontDesk } from './front-desk';

// The route-by-route table (licence-states.e2e-spec.ts) only proves the guard lets a request in or refuses it.
// This spec runs the real work on one house after the licence expired: who is in the house leaves and pays,
// documents are issued and the day closes; nothing new is sold or changed, and nothing is written when refused.
describe('an expired licence in a running hotel (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterEach(() => {
    // The fake Admin Panel is shared; a suspension must not reach the next test.
    fd.fake.setLicence({ subscription_status: 'active' });
  });
  afterAll(() => fd.close());

  /** One guest in house from 2026-11-02 (the property's today) to `departure`; with `prepay` they have paid one night. */
  async function house(licence: Parameters<FrontDesk['reset']>[0], departure: string, prepay = true) {
    await fd.reset(licence);
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 3));
    const guest = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', departure);
    if (prepay) {
      const paid = await fd.post(`/stays/${guest.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: 'pay-before-0001' });
      expect(paid.status).toBe(201);
    }
    return guest;
  }
  const counts = () =>
    fd.sql<{ reservations: number; lines: number; payments: number; guests: number; units: number }>(
      `SELECT (SELECT count(*) FROM reservation)::int AS reservations, (SELECT count(*) FROM folio_line)::int AS lines,
              (SELECT count(*) FROM payment)::int AS payments, (SELECT count(*) FROM guest)::int AS guests,
              (SELECT count(*) FROM unit)::int AS units`,
    );
  const stayStatus = async (stayId: string) => (await fd.sql<{ status: string }>('SELECT status FROM stay WHERE id = $1', [stayId]))[0].status;

  it('safe_mode: new sales and changes are 403 safe_mode_blocked and write nothing', async () => {
    const guest = await house({ expiry_mode: 'safe_mode' }, '2026-11-03');
    const incoming = await fd.bookStay({ typeId, planId, unitId: unitIds[1] }, '2026-11-02', '2026-11-03');
    const before = await counts();
    fd.shiftLicence(400 * DAY_MS);
    expect((await fd.get('/licence')).body.state).toBe('EXPIRED');

    const blocked = {
      'POST /reservations': await fd.post('/reservations', {
        source: 'front_desk',
        holder: DEFAULT_HOLDER,
        stays: [{ unitTypeId: typeId, arrival: '2026-11-05', departure: '2026-11-06', adults: 2, children: 0, ratePlanId: planId }],
      }),
      'POST /stays/:id/check-in': await fd.post(`/stays/${incoming.stayId}/check-in`, { version: incoming.version }),
      'POST /reservations/:id/cancel': await fd.post(`/reservations/${incoming.reservationId}/cancel`, { version: incoming.version }),
      'POST /stays/:id/folio/charges': await fd.post(`/stays/${guest.stayId}/folio/charges`, {
        kind: 'service',
        description: 'Mini bar',
        amountMinor: 5_000,
        key: 'chg-after-expiry',
      }),
      'PUT /settings/business': await fd.put('/settings/business', { noShowCharge: 'none' }),
      'POST /guests': await fd.post('/guests', { firstName: 'Ana', lastName: 'Anić' }),
      'POST /units': await fd.post('/units', { name: 'X-9', unitTypeId: typeId }, fd.manager),
      'PUT /rate-plans/:id/days': await fd.put(`/rate-plans/${planId}/days`, {
        scope: { kind: 'unit_type', id: typeId },
        from: '2026-12-01',
        to: '2026-12-02',
        priceMinor: 1,
      }),
    };
    expect(Object.fromEntries(Object.entries(blocked).map(([route, res]) => [route, [res.status, res.body.code]]))).toEqual(
      Object.fromEntries(Object.keys(blocked).map((route) => [route, [403, 'safe_mode_blocked']])),
    );
    expect(await counts()).toEqual(before);
    expect(await stayStatus(incoming.stayId)).toBe('expected');
  });

  it('safe_mode: reading, payment, documents and check-out of the guest in the house still work', async () => {
    // Not prepaid: check-out needs a zero balance, so the guest settles exactly what the preview says after the expiry.
    const guest = await house({ expiry_mode: 'safe_mode' }, '2026-11-03', false);
    fd.shiftLicence(400 * DAY_MS);
    expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
    const reads = [
      '/guests',
      '/units',
      '/rate-plans',
      '/business-day',
      `/reservations/${guest.reservationId}`,
      `/stays/${guest.stayId}/folio`,
      `/stays/${guest.stayId}/check-out-preview`,
    ];
    for (const path of reads) expect([path, (await fd.get(path)).status]).toEqual([path, 200]);

    const before = (await counts())[0];
    const due = (await fd.get(`/stays/${guest.stayId}/check-out-preview`)).body.balanceMinor as number;
    expect(due).toBeGreaterThan(0);
    expect((await fd.post(`/stays/${guest.stayId}/folio/payments`, { method: 'cash', amountMinor: due, key: 'pay-after-0002' })).status).toBe(201);
    const receipt = await fd.post(`/stays/${guest.stayId}/folio/documents`, { kind: 'receipt', key: 'doc-after-0001' });
    expect(receipt.status).toBe(201);
    expect((await fd.get(`/folio-documents/${receipt.body.id}`)).status).toBe(200);
    expect((await counts())[0].payments).toBe(before.payments + 1);

    const out = await fd.post(`/stays/${guest.stayId}/check-out`, { version: guest.version });
    expect(out.status).toBe(200);
    expect(await stayStatus(guest.stayId)).not.toBe('in_house');
  });

  it('safe_mode: the day closes and posts the night', async () => {
    const guest = await house({ expiry_mode: 'safe_mode' }, '2026-11-04');
    fd.shiftLicence(400 * DAY_MS);
    const before = (await counts())[0];
    const res = await fd.post('/business-day/close', { day: '2026-11-02' });
    expect(res.status).toBe(200);
    expect((await counts())[0].lines).toBeGreaterThan(before.lines);
    expect(await stayStatus(guest.stayId)).toBe('in_house');
  });

  it('hard_lock: the same requests are 403 expired_hard_lock and the house stays as it was', async () => {
    const guest = await house({ expiry_mode: 'hard_lock' }, '2026-11-03');
    const before = await counts();
    const statusBefore = await stayStatus(guest.stayId);
    fd.shiftLicence(400 * DAY_MS);

    const answers = {
      'GET /guests': await fd.get('/guests'),
      'GET /stays/:id/folio': await fd.get(`/stays/${guest.stayId}/folio`),
      'GET /stays/:id/check-out-preview': await fd.get(`/stays/${guest.stayId}/check-out-preview`),
      'POST /stays/:id/folio/payments': await fd.post(`/stays/${guest.stayId}/folio/payments`, { method: 'cash', amountMinor: 5_000, key: 'pay-locked-0001' }),
      'POST /stays/:id/folio/documents': await fd.post(`/stays/${guest.stayId}/folio/documents`, { kind: 'receipt', key: 'doc-locked-0001' }),
      'POST /stays/:id/check-out': await fd.post(`/stays/${guest.stayId}/check-out`, { version: guest.version }),
      'POST /business-day/close': await fd.post('/business-day/close', { day: '2026-11-02' }),
    };
    expect(Object.fromEntries(Object.entries(answers).map(([route, res]) => [route, [res.status, res.body.code]]))).toEqual(
      Object.fromEntries(Object.keys(answers).map((route) => [route, [403, 'expired_hard_lock']])),
    );
    expect(await counts()).toEqual(before);
    expect(await stayStatus(guest.stayId)).toBe(statusBefore);
    // The screen that says why still answers.
    expect((await fd.get('/health')).status).toBe(200);
    expect((await fd.get('/licence')).body).toMatchObject({ state: 'EXPIRED', expiryMode: 'hard_lock' });
  });

  // A suspended subscription is not an expiry: reading is locked too (licence_suspended), and only the four in-house
  // actions keep what they had, decided by the expiry_mode (SUSPENDED_STILL_ALLOWED; the owner confirmed this on 2026-12-23,
  // docs/contracts/admin-panel.md). licence-states.e2e-spec.ts pins the codes with zero ids; licence-lifecycle step 3
  // sends empty bodies. Here the requests are real work on a house, as licence-revoked.e2e-spec.ts does for a revocation.
  describe('a suspended subscription', () => {
    /** The Admin Panel suspends the subscription; the next heartbeat brings the signed lease. */
    async function suspend(): Promise<void> {
      fd.fake.setLicence({ subscription_status: 'suspended' });
      const licence = fd.app.get(LicenceService);
      await licence.heartbeat();
      await licence.idle();
      expect((await fd.get('/licence')).body).toMatchObject({ state: 'EXPIRED', subscriptionStatus: 'suspended' });
    }
    const answer = (res: { status: number; body: { code?: string } }) => [res.status, res.body.code];

    // Mutations: LOCKING_SUBSCRIPTION_STATUSES emptied (reading answers 200 and the sales answer safe_mode_blocked);
    // SUSPENDED_STILL_ALLOWED losing check-out, folio.pay or folio.document (that request becomes licence_suspended);
    // a handler that writes before the guard answers (counts change).
    it('safe_mode: reading and new work are 403 licence_suspended and write nothing; check-out, payment and the document still work', async () => {
      // Not prepaid: check-out needs a zero balance, so the guest settles exactly what the preview says.
      const guest = await house({ expiry_mode: 'safe_mode' }, '2026-11-03', false);
      const incoming = await fd.bookStay({ typeId, planId, unitId: unitIds[1] }, '2026-11-02', '2026-11-03');
      // Control: before the suspension the same reads are plain 200s, so the refusal below is the licence.
      for (const path of ['/guests', `/stays/${incoming.stayId}/folio`]) expect([path, (await fd.get(path)).status]).toEqual([path, 200]);
      await suspend();
      const before = (await counts())[0];
      const quiet = await fingerprint(fd);
      expect(Object.keys(quiet).length).toBeGreaterThan(30); // not vacuous: the whole schema was read

      const refused = {
        'GET /guests': await fd.get('/guests'),
        // The arrival is not in the house: its folio stays locked (only the guest in the house is readable, 2026-12-27).
        'GET /stays/:id/folio': await fd.get(`/stays/${incoming.stayId}/folio`),
        // The closed days (business_day.view) stay locked; only the open day the close needs is readable (business_day.status).
        'GET /business-days': await fd.get('/business-days?from=2026-11-01&to=2026-11-04'),
        'POST /reservations': await fd.post('/reservations', {
          source: 'front_desk',
          holder: DEFAULT_HOLDER,
          stays: [{ unitTypeId: typeId, arrival: '2026-11-05', departure: '2026-11-06', adults: 2, children: 0, ratePlanId: planId }],
        }),
        'POST /stays/:id/check-in': await fd.post(`/stays/${incoming.stayId}/check-in`, { version: incoming.version }),
        'POST /stays/:id/folio/charges': await fd.post(`/stays/${guest.stayId}/folio/charges`, { kind: 'service', description: 'Mini bar', amountMinor: 5_000, key: 'chg-suspended-0001' }),
        'POST /guests': await fd.post('/guests', { firstName: 'Ana', lastName: 'Anić' }),
      };
      expect(Object.fromEntries(Object.entries(refused).map(([route, res]) => [route, answer(res)]))).toEqual(
        Object.fromEntries(Object.keys(refused).map((route) => [route, [403, 'licence_suspended']])),
      );
      expect((await counts())[0]).toEqual(before);
      expect(changedTables(quiet, await fingerprint(fd))).toEqual([]);
      expect(await stayStatus(incoming.stayId)).toBe('expected');

      const preview = await fd.get(`/stays/${guest.stayId}/check-out-preview`);
      expect(preview.status).toBe(200);
      const due = preview.body.balanceMinor as number;
      expect(due).toBeGreaterThan(0);
      expect((await fd.post(`/stays/${guest.stayId}/folio/payments`, { method: 'cash', amountMinor: due, key: 'pay-suspended-0002' })).status).toBe(201);
      const receipt = await fd.post(`/stays/${guest.stayId}/folio/documents`, { kind: 'receipt', key: 'doc-suspended-0001' });
      expect(receipt.status).toBe(201);
      // An issued document is a folio.view read: readable while the guest is in the house (owner decision 2026-12-27).
      expect((await fd.get(`/folio-documents/${receipt.body.id}`)).status).toBe(200);
      expect((await counts())[0].payments).toBe(before.payments + 1);
      expect((await fd.post(`/stays/${guest.stayId}/check-out`, { version: guest.version })).status).toBe(200);
      expect(await stayStatus(guest.stayId)).not.toBe('in_house');
      // After the check-out the guest is not in the house: the document and the folio lock again.
      expect(answer(await fd.get(`/folio-documents/${receipt.body.id}`))).toEqual([403, 'licence_suspended']);
      expect(answer(await fd.get(`/stays/${guest.stayId}/folio`))).toEqual([403, 'licence_suspended']);
    });

    // Owner decision of 2026-12-28 (L1): the open day the close sends is readable under a suspension (business_day.status
    // in SUSPENDED_STILL_ALLOWED), the closed days and their reports are not (business_day.view).
    // Mutations: business_day.close leaving SUSPENDED_STILL_ALLOWED (the close answers licence_suspended and no night is
    // posted); business_day.status leaving it (GET /business-day answers licence_suspended); business_day.view entering
    // it (GET /business-days answers 200).
    it('safe_mode: the open day is read, the day closes and posts the night of the guest who stays; the closed days stay locked', async () => {
      const guest = await house({ expiry_mode: 'safe_mode' }, '2026-11-04');
      expect((await fd.get('/business-day')).status).toBe(200); // control: readable before the suspension too
      await suspend();
      const before = (await counts())[0];
      const view = await fd.get('/business-day');
      expect(view.status).toBe(200);
      expect(view.body.day).toBe('2026-11-02');
      // No guest data in the view: blockers carry the reservation number and the unit only.
      expect(JSON.stringify(view.body)).not.toMatch(/firstName|lastName|email|phone/);
      expect(answer(await fd.get('/business-days?from=2026-11-01&to=2026-11-04'))).toEqual([403, 'licence_suspended']);
      expect((await fd.post('/business-day/close', { day: view.body.day })).status).toBe(200);
      expect((await counts())[0].lines).toBeGreaterThan(before.lines);
      expect(await stayStatus(guest.stayId)).toBe('in_house');
    });

    // What the open day shows under a suspension when a guest blocks the close: the reservation number and the unit,
    // never the guest (BusinessDayService.blockersOf). Mutation: a blocker carrying the holder (name, email) fails the
    // key list and the name check; business_day.status leaving SUSPENDED_STILL_ALLOWED fails the 200.
    it('safe_mode: a blocker of the open day is shown by number and unit only, without guest data', async () => {
      const guest = await house({ expiry_mode: 'safe_mode' }, '2026-11-03');
      expect((await fd.post('/business-day/close', { day: '2026-11-02' })).status).toBe(200);
      await fd.travel(new Date('2026-11-03T22:00:00Z'));
      await suspend();
      const view = await fd.get('/business-day');
      expect([view.status, view.body.day]).toEqual([200, '2026-11-03']);
      expect(view.body.blockers.map((b: { stayId: string }) => b.stayId)).toEqual([guest.stayId]);
      expect(Object.keys(view.body.blockers[0]).sort()).toEqual(['departure', 'number', 'reservationId', 'stayId', 'unitName']);
      const text = JSON.stringify(view.body);
      for (const value of [DEFAULT_HOLDER.firstName, DEFAULT_HOLDER.lastName, DEFAULT_HOLDER.email]) expect(text).not.toContain(value);
    });

    // Mutations: the guard returning before the resolver for the four actions (they would work in hard_lock); the
    // suspended branch answering licence_suspended for them (the code would not be expired_hard_lock).
    it('hard_lock: the four in-house actions are 403 expired_hard_lock, everything else licence_suspended, and the house stays as it was', async () => {
      const guest = await house({ expiry_mode: 'hard_lock' }, '2026-11-03');
      // Control: the licence is active, so the preview is a plain 200 and the refusal below is the licence.
      expect((await fd.get(`/stays/${guest.stayId}/check-out-preview`)).status).toBe(200);
      await suspend();
      const before = (await counts())[0];
      const quiet = await fingerprint(fd);
      const statusBefore = await stayStatus(guest.stayId);

      const lockedByMode = {
        'GET /stays/:id/check-out-preview': await fd.get(`/stays/${guest.stayId}/check-out-preview`),
        'POST /stays/:id/folio/payments': await fd.post(`/stays/${guest.stayId}/folio/payments`, { method: 'cash', amountMinor: 5_000, key: 'pay-suspended-0003' }),
        'POST /stays/:id/folio/documents': await fd.post(`/stays/${guest.stayId}/folio/documents`, { kind: 'receipt', key: 'doc-suspended-0002' }),
        'POST /stays/:id/check-out': await fd.post(`/stays/${guest.stayId}/check-out`, { version: guest.version }),
        'POST /business-day/close': await fd.post('/business-day/close', { day: '2026-11-02' }),
      };
      expect(Object.fromEntries(Object.entries(lockedByMode).map(([route, res]) => [route, answer(res)]))).toEqual(
        Object.fromEntries(Object.keys(lockedByMode).map((route) => [route, [403, 'expired_hard_lock']])),
      );
      expect(lockedByMode['POST /stays/:id/check-out'].body.details).toMatchObject({ licenceStatus: 'suspended' });
      expect(answer(await fd.get('/guests'))).toEqual([403, 'licence_suspended']);
      expect(answer(await fd.post('/guests', { firstName: 'Ana', lastName: 'Anić' }))).toEqual([403, 'licence_suspended']);
      expect((await counts())[0]).toEqual(before);
      expect(changedTables(quiet, await fingerprint(fd))).toEqual([]);
      expect(await stayStatus(guest.stayId)).toBe(statusBefore);
      // The screens that say why still answer.
      expect((await fd.get('/health')).status).toBe(200);
      expect((await fd.get('/licence')).body).toMatchObject({ state: 'EXPIRED', expiryMode: 'hard_lock', subscriptionStatus: 'suspended' });
    });
  });
});
