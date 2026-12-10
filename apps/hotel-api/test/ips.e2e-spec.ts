import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

// GET /reservations/:id/ips-qr (Task 13): the NBS IPS QR for paying a
// reservation by bank transfer. The account 840-955845-10 is an NBS example
// (840000000095584510, valid control digits).
describe('IPS QR (e2e)', () => {
  let fd: FrontDesk;
  let reservationId: string;
  let stayId: string;
  let number: string;

  const profile = (bankAccount: string | null) =>
    fd.put('/legal-profile', {
      kind: 'legal_entity', legalName: 'Hotel Tara d.o.o.', taxId: '100002887', registryId: '07036540',
      address: 'Glavna 1', city: 'Beograd', bankAccount,
    });
  const qr = (query = '', cookie?: string) => fd.get(`/reservations/${reservationId}/ips-qr${query}`, cookie);

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  beforeEach(async () => {
    await fd.reset();
    const { typeId, planId } = await fd.pricedType('DBL', 1); // 10.000,00 RSD a night
    ({ reservationId, stayId } = await fd.bookStay({ typeId, planId }, '2026-11-02', '2026-11-04'));
    number = (await fd.get(`/reservations/${reservationId}`)).body.number as string;
  });
  afterAll(() => fd.close());

  it('the amount is the nights minus what was paid; the text carries account, name, amount and reference', async () => {
    expect((await profile('840-955845-10')).status).toBe(200);
    const paid = await fd.post(`/stays/${stayId}/folio/payments`, { method: 'cash', amountMinor: 300_000, key: 'ips-pay-0001' });
    expect(paid.status).toBe(201);

    const res = await qr();
    expect(res.status).toBe(200);
    const reference = `00${number.replace(/\D/g, '')}`;
    expect(number).toMatch(/^R-\d{4}-\d{6}$/);
    expect(res.body).toEqual({
      payload:
        `K:PR|V:01|C:1|R:840000000095584510|N:Hotel Tara d.o.o.|I:RSD17000,00|SF:221|S:Uplata za rezervaciju ${number}|RO:${reference}`,
      amountMinor: 1_700_000,
      account: '840000000095584510',
      reference,
    });
  });

  it('an amount in the query replaces the balance and must be positive', async () => {
    await profile('840-955845-10');
    const res = await qr('?amountMinor=5000');
    expect(res.status).toBe(200);
    expect(res.body.amountMinor).toBe(5000);
    expect(res.body.payload).toContain('|I:RSD50,00|');
    for (const bad of ['0', '-5', '12.5', 'abc']) {
      const r = await qr(`?amountMinor=${bad}`);
      expect([bad, r.status, r.body.code]).toEqual([bad, 422, 'validation_failed']);
    }
  });

  it('a paid reservation has nothing due: 409 nothing_due', async () => {
    await profile('840-955845-10');
    await fd.post(`/stays/${stayId}/folio/payments`, { method: 'transfer', amountMinor: 2_000_000, key: 'ips-pay-full1' });
    const res = await qr();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('nothing_due');
  });

  it('without an account: 409 bank_account_missing', async () => {
    await profile(null);
    const res = await qr();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('bank_account_missing');
  });

  it('an account with wrong control digits: 409 bank_account_invalid', async () => {
    expect((await profile('840-955845-11')).status).toBe(200);
    const res = await qr();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('bank_account_invalid');
  });

  it('an unknown reservation: 404', async () => {
    await profile('840-955845-10');
    const res = await fd.get('/reservations/00000000-0000-4000-8000-000000000000/ips-qr');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('reservation_not_found');
  });

  it('housekeeping: 403; owner, manager and receptionist: 200', async () => {
    await profile('840-955845-10');
    expect((await qr('', fd.housekeeping)).status).toBe(403);
    for (const cookie of [fd.owner, fd.manager, fd.receptionist]) expect((await qr('', cookie)).status).toBe(200);
  });

  it('safe mode: 200 (ips.view is allowed after the licence expires)', async () => {
    await profile('840-955845-10');
    fd.shiftLicence(400 * DAY_MS);
    expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
    const res = await qr();
    expect(res.status).toBe(200);
    expect(res.body.amountMinor).toBe(2_000_000);
  });
});
