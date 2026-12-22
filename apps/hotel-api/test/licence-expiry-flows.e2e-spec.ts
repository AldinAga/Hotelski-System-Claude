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
});
