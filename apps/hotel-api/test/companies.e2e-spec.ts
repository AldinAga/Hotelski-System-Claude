import type request from 'supertest';
import { DAY_MS, DEFAULT_HOLDER, startFrontDesk, type FrontDesk } from './front-desk';

const WITH_MODULE = { modules: ['hotel.core', 'hotel.folio', 'hotel.b2b'] };
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';
const PIB_1 = '100002887';
const PIB_2 = '104052135';
const PIB_BAD_CHECK_DIGIT = '100002888';

describe('companies (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];
  let keys = 0;
  const key = () => `co-key-${String(++keys).padStart(5, '0')}`;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  async function setUp(licence?: Parameters<FrontDesk['reset']>[0]): Promise<void> {
    await fd.reset(licence);
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 3));
  }

  const company = (over: object = {}, cookie = fd.owner) =>
    fd.post('/companies', { name: 'Alfa d.o.o.', pib: PIB_1, ...over }, cookie);

  /** Books one stay (arrival today, one night) on unit `unit`; the company is sent only when given. */
  async function book(
    companyId: string | undefined,
    unit = 0,
  ): Promise<{ res: request.Response; reservationId?: string; stayId?: string; version?: number }> {
    const res = await fd.post('/reservations', {
      source: 'front_desk',
      holder: DEFAULT_HOLDER,
      ...(companyId !== undefined ? { companyId } : {}),
      stays: [{ unitId: unitIds[unit], arrival: '2026-11-02', departure: '2026-11-03', adults: 2, ratePlanId: planId }],
    });
    if (res.status !== 201) return { res };
    const [row] = await fd.sql<{ stay_id: string; version: number }>(
      `SELECT s.id AS stay_id, r.version FROM reservation r JOIN stay s ON s.reservation_id = r.id WHERE r.id = $1`,
      [res.body.reservationId],
    );
    return { res, reservationId: res.body.reservationId as string, stayId: row.stay_id, version: row.version };
  }

  async function checkIn(b: { stayId: string; version: number }) {
    const res = await fd.post(`/stays/${b.stayId}/check-in`, { version: b.version });
    expect(res.status).toBe(200);
    return res.body.version as number;
  }

  const folio = async (stayId: string) => (await fd.get(`/stays/${stayId}/folio`)).body;
  const companyIdOf = async (reservationId: string) =>
    (await fd.sql<{ company_id: string | null }>('SELECT company_id FROM reservation WHERE id = $1', [reservationId]))[0].company_id;

  describe('with hotel.b2b', () => {
    beforeEach(() => setUp(WITH_MODULE));

    it('a PIB with a wrong check digit is 422 validation_failed naming pib; nothing is saved', async () => {
      const res = await company({ pib: PIB_BAD_CHECK_DIGIT });
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ code: 'validation_failed', details: { field: 'pib' } });
      expect(await fd.sql('SELECT 1 FROM company')).toHaveLength(0);
    });

    it('the same PIB twice is 409 company_duplicate, on create and on PUT; the first stays', async () => {
      const first = await company();
      expect(first.status).toBe(201);
      expect(first.body).toMatchObject({ name: 'Alfa d.o.o.', pib: PIB_1, country: 'RS', paymentTermsDays: 15, active: true });

      const dup = await company({ name: 'Druga firma' });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('company_duplicate');

      const other = await company({ name: 'Beta d.o.o.', pib: PIB_2 });
      expect(other.status).toBe(201);
      const clash = await fd.put(`/companies/${other.body.id}`, { name: 'Beta d.o.o.', pib: PIB_1 }, fd.owner);
      expect(clash.status).toBe(409);
      expect(clash.body.code).toBe('company_duplicate');
      expect((await fd.get(`/companies/${other.body.id}`)).body.pib).toBe(PIB_2);
      expect(await fd.sql('SELECT 1 FROM company')).toHaveLength(2);
    });

    it('a foreign company without PIB is 201, and two of them are allowed', async () => {
      const a = await company({ name: 'Beta GmbH', country: 'de', pib: undefined });
      expect(a.status).toBe(201);
      expect(a.body).toMatchObject({ country: 'DE', pib: null });
      expect((await company({ name: 'Gamma Ltd', country: 'GB', pib: undefined })).status).toBe(201);
    });

    it('a domestic company without PIB is 422', async () => {
      for (const body of [{ pib: undefined }, { pib: '  ' }, { pib: undefined, country: 'RS' }]) {
        const res = await company(body);
        expect(res.status).toBe(422);
        expect(res.body.details).toEqual({ field: 'pib' });
      }
    });

    it('PUT replaces the description and is audited; deactivate is idempotent', async () => {
      const made = await company();
      const put = await fd.put(
        `/companies/${made.body.id}`,
        { name: 'Alfa Nova d.o.o.', pib: PIB_1, paymentTermsDays: 30, sefEnabled: true, email: 'racuni@alfa.example' },
        fd.manager,
      );
      expect(put.status).toBe(200);
      expect(put.body).toMatchObject({ name: 'Alfa Nova d.o.o.', paymentTermsDays: 30, sefEnabled: true });
      expect((await fd.post(`/companies/${made.body.id}/deactivate`, {}, fd.manager)).body.active).toBe(false);
      expect((await fd.post(`/companies/${made.body.id}/deactivate`, {}, fd.manager)).status).toBe(200);
      const audit = await fd.sql<{ action: string }>(`SELECT action FROM audit_log WHERE entity = 'company' ORDER BY id`);
      expect(audit.map((a) => a.action)).toEqual(['company.create', 'company.update', 'company.deactivate']);
      expect((await fd.get(`/companies/${ZERO_UUID}`)).status).toBe(404);
    });

    it('roles: the receptionist reads but cannot change; housekeeping reads nothing', async () => {
      const made = await company();
      expect((await fd.get('/companies', fd.receptionist)).body).toHaveLength(1);
      expect((await fd.get(`/companies/${made.body.id}`, fd.receptionist)).status).toBe(200);
      const writes = [
        await company({ name: 'X', pib: PIB_2 }, fd.receptionist),
        await fd.put(`/companies/${made.body.id}`, { name: 'X', pib: PIB_1 }, fd.receptionist),
        await fd.post(`/companies/${made.body.id}/deactivate`, {}, fd.receptionist),
        await fd.get('/companies', fd.housekeeping),
        await company({ name: 'X', pib: PIB_2 }, fd.housekeeping),
      ];
      expect(writes.map((r) => [r.status, r.body.code])).toEqual(Array(5).fill([403, 'forbidden_role']));
      expect((await fd.get(`/companies/${made.body.id}`)).body.active).toBe(true);
    });

    it('a reservation with companyId keeps the link and shows it', async () => {
      const c = (await company()).body.id as string;
      const b = await book(c);
      expect(b.res.status).toBe(201);
      expect(await companyIdOf(b.reservationId!)).toBe(c);
      expect((await fd.get(`/reservations/${b.reservationId}`)).body.companyId).toBe(c);
      const plain = await book(undefined, 1);
      expect((await fd.get(`/reservations/${plain.reservationId}`)).body.companyId).toBeNull();
      // Garbage and unknown ids are refused, and no reservation is made for them.
      expect((await book('not-a-uuid', 2)).res.status).toBe(422);
      const unknown = await book(ZERO_UUID, 2);
      expect([unknown.res.status, unknown.res.body.code]).toEqual([404, 'company_not_found']);
      expect(await fd.sql('SELECT 1 FROM reservation')).toHaveLength(2);
    });

    it('POST /reservations/:id/company sets and clears the company, with the version', async () => {
      const c = (await company()).body.id as string;
      const b = await book(undefined);
      const set = await fd.post(`/reservations/${b.reservationId}/company`, { companyId: c, version: b.version });
      expect(set.status).toBe(200);
      expect(set.body).toEqual({ id: b.reservationId, companyId: c, version: b.version! + 1 });
      expect(await companyIdOf(b.reservationId!)).toBe(c);

      const stale = await fd.post(`/reservations/${b.reservationId}/company`, { companyId: null, version: b.version });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('version_conflict');

      const cleared = await fd.post(`/reservations/${b.reservationId}/company`, { companyId: null, version: b.version! + 1 });
      expect(cleared.status).toBe(200);
      expect(await companyIdOf(b.reservationId!)).toBeNull();
      expect((await fd.post(`/reservations/${b.reservationId}/company`, { version: b.version! + 2 })).status).toBe(422);
    });

    it('company_account without a company on the reservation is 422 no_company and nothing is paid', async () => {
      const b = await book(undefined);
      const res = await fd.post(`/stays/${b.stayId}/folio/payments`, { method: 'company_account', amountMinor: 1_000_000, key: key() });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('no_company');
      expect(await fd.sql('SELECT 1 FROM payment')).toHaveLength(0);
    });

    it('company_account with a company closes the balance and check-out passes', async () => {
      const c = (await company()).body.id as string;
      const b = await book(c);
      const version = await checkIn({ stayId: b.stayId!, version: b.version! });
      // The night is posted by check-out (or the night audit); the account payment is taken first, as at the desk.
      expect((await folio(b.stayId!)).unpostedNights).toEqual([{ night: '2026-11-02', priceMinor: 1_000_000 }]);

      const paid = await fd.post(`/stays/${b.stayId}/folio/payments`, { method: 'company_account', amountMinor: 1_000_000, key: key() });
      expect(paid.status).toBe(201);
      expect(paid.body).toMatchObject({ method: 'company_account', amountMinor: 1_000_000 });
      expect((await folio(b.stayId!)).paymentsMinor).toBe(1_000_000);

      const out = await fd.post(`/stays/${b.stayId}/check-out`, { version });
      expect(out.status).toBe(200);
      expect(await folio(b.stayId!)).toMatchObject({ status: 'closed', chargesMinor: 1_000_000, paymentsMinor: 1_000_000, balanceMinor: 0 });
    });

    it('a company_account payment can be voided; a refund cannot use company_account', async () => {
      const c = (await company()).body.id as string;
      const b = await book(c);
      const paid = await fd.post(`/stays/${b.stayId}/folio/payments`, { method: 'company_account', amountMinor: 500_000, key: key() });
      expect(paid.status).toBe(201);
      const refund = await fd.post(
        `/stays/${b.stayId}/folio/refunds`,
        { method: 'company_account', amountMinor: 1, reason: 'test', key: key() },
        fd.manager,
      );
      expect(refund.status).toBe(422);
      expect(refund.body.details).toEqual({ field: 'method' });
      const voided = await fd.post(`/payments/${paid.body.id}/void`, { reason: 'greška', key: key() }, fd.manager);
      expect(voided.status).toBe(201);
      expect((await folio(b.stayId!)).paymentsMinor).toBe(0);
    });

    it('the company cannot be changed or cleared while a company_account payment stands; same company is a no-op; a void frees it', async () => {
      const c = (await company()).body.id as string;
      const other = (await company({ name: 'Beta d.o.o.', pib: PIB_2 })).body.id as string;
      const b = await book(c);
      const paid = await fd.post(`/stays/${b.stayId}/folio/payments`, { method: 'company_account', amountMinor: 500_000, key: key() });
      expect(paid.status).toBe(201);

      const change = await fd.post(`/reservations/${b.reservationId}/company`, { companyId: other, version: b.version });
      expect([change.status, change.body.code]).toEqual([409, 'company_account_in_use']);
      const clear = await fd.post(`/reservations/${b.reservationId}/company`, { companyId: null, version: b.version });
      expect([clear.status, clear.body.code]).toEqual([409, 'company_account_in_use']);
      expect(await companyIdOf(b.reservationId!)).toBe(c);
      // Setting the same company changes nothing, so it stays allowed.
      expect((await fd.post(`/reservations/${b.reservationId}/company`, { companyId: c, version: b.version })).status).toBe(200);

      expect((await fd.post(`/payments/${paid.body.id}/void`, { reason: 'greška', key: key() }, fd.manager)).status).toBe(201);
      const freed = await fd.post(`/reservations/${b.reservationId}/company`, { companyId: other, version: b.version! + 1 });
      expect(freed.status).toBe(200);
      expect(await companyIdOf(b.reservationId!)).toBe(other);
    });

    it('a deactivated company cannot be given to a new reservation; the old ones keep it', async () => {
      const c = (await company()).body.id as string;
      const old = await book(c, 0);
      const open = await book(undefined, 1);
      expect((await fd.post(`/companies/${c}/deactivate`, {}, fd.owner)).status).toBe(200);

      const fresh = await book(c, 2);
      expect([fresh.res.status, fresh.res.body.code]).toEqual([409, 'company_inactive']);
      const set = await fd.post(`/reservations/${open.reservationId}/company`, { companyId: c, version: open.version });
      expect([set.status, set.body.code]).toEqual([409, 'company_inactive']);
      expect(await companyIdOf(open.reservationId!)).toBeNull();

      expect(await companyIdOf(old.reservationId!)).toBe(c);
      expect((await fd.get(`/reservations/${old.reservationId}`)).body.companyId).toBe(c);
      const paid = await fd.post(`/stays/${old.stayId}/folio/payments`, { method: 'company_account', amountMinor: 1_000_000, key: key() });
      expect(paid.status).toBe(201);
    });

    it('in safe mode the list is readable and every change is blocked', async () => {
      const c = (await company()).body.id as string;
      const b = await book(undefined);
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/companies', fd.owner)).status).toBe(200);
      expect((await fd.get(`/companies/${c}`, fd.owner)).status).toBe(200);
      const blocked = [
        await company({ name: 'Nova', pib: PIB_2 }),
        await fd.put(`/companies/${c}`, { name: 'Alfa', pib: PIB_1 }, fd.owner),
        await fd.post(`/companies/${c}/deactivate`, {}, fd.owner),
        await fd.post(`/reservations/${b.reservationId}/company`, { companyId: c, version: b.version }, fd.owner),
      ];
      expect(blocked.map((r) => [r.status, r.body.code])).toEqual(Array(4).fill([403, 'safe_mode_blocked']));
    });

    // Orchestrator ruling (lic1b): in safe mode the guests in the house leave and pay, on the company's account too.
    it('in safe mode a company_account payment and the check-out pass; a new reservation is 403 safe_mode_blocked', async () => {
      const c = (await company()).body.id as string;
      const b = await book(c);
      const version = await checkIn({ stayId: b.stayId!, version: b.version! });
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence', fd.owner)).body.state).toBe('EXPIRED');

      const paid = await fd.post(`/stays/${b.stayId}/folio/payments`, { method: 'company_account', amountMinor: 1_000_000, key: key() });
      expect([paid.status, paid.body.method]).toEqual([201, 'company_account']);
      expect((await fd.post(`/stays/${b.stayId}/check-out`, { version })).status).toBe(200);

      const fresh = await book(undefined, 1);
      expect([fresh.res.status, fresh.res.body.code]).toEqual([403, 'safe_mode_blocked']);
      expect(await fd.sql('SELECT 1 FROM reservation')).toHaveLength(1);
    });

    it('under hard_lock the same company_account payment is 403 expired_hard_lock: no new path', async () => {
      await setUp({ ...WITH_MODULE, expiry_mode: 'hard_lock' });
      const c = (await company()).body.id as string;
      const b = await book(c);
      fd.shiftLicence(400 * DAY_MS);
      const refused = await fd.post(`/stays/${b.stayId}/folio/payments`, { method: 'company_account', amountMinor: 1_000_000, key: key() });
      expect([refused.status, refused.body.code]).toEqual([403, 'expired_hard_lock']);
      expect(await fd.sql('SELECT 1 FROM payment')).toHaveLength(0);
    });
  });

  describe('without hotel.b2b', () => {
    beforeEach(() => setUp());

    it('companyId on a booking is 403 module_not_licensed and no reservation is made; plain bookings work', async () => {
      const res = await book(ZERO_UUID);
      expect([res.res.status, res.res.body.code]).toEqual([403, 'module_not_licensed']);
      expect(await fd.sql('SELECT 1 FROM reservation')).toHaveLength(0);
      expect((await book(undefined)).res.status).toBe(201);
    });

    it('every company route is 403 module_not_licensed, and so is changing a reservation company', async () => {
      const b = await book(undefined);
      const answers = [
        await fd.get('/companies', fd.owner),
        await fd.get(`/companies/${ZERO_UUID}`, fd.owner),
        await company(),
        await fd.put(`/companies/${ZERO_UUID}`, { name: 'X', pib: PIB_1 }, fd.owner),
        await fd.post(`/companies/${ZERO_UUID}/deactivate`, {}, fd.owner),
        await fd.post(`/reservations/${b.reservationId}/company`, { companyId: null, version: b.version }, fd.owner),
      ];
      expect(answers.map((r) => [r.status, r.body.code])).toEqual(Array(6).fill([403, 'module_not_licensed']));
    });

    it('an open stay that already has a company keeps working: the view and check-out; a company_account payment is 403 module_not_licensed', async () => {
      const b = await book(undefined);
      const [{ id: propertyId }] = await fd.sql<{ id: string }>('SELECT id FROM property');
      const [{ id: companyId }] = await fd.sql<{ id: string }>(
        `INSERT INTO company (property_id, name, pib) VALUES ($1, 'Alfa d.o.o.', $2) RETURNING id`,
        [propertyId, PIB_1],
      );
      await fd.sql('UPDATE reservation SET company_id = $1 WHERE id = $2', [companyId, b.reservationId]);
      const version = await checkIn({ stayId: b.stayId!, version: b.version! });

      expect((await fd.get(`/reservations/${b.reservationId}`)).body.companyId).toBe(companyId);
      const refused = await fd.post(`/stays/${b.stayId}/folio/payments`, { method: 'company_account', amountMinor: 1_000_000, key: key() });
      expect([refused.status, refused.body.code]).toEqual([403, 'module_not_licensed']);
      expect(await fd.sql('SELECT 1 FROM payment')).toHaveLength(0);
      const cash = await fd.post(`/stays/${b.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: key() });
      expect(cash.status).toBe(201);
      expect((await fd.post(`/stays/${b.stayId}/check-out`, { version })).status).toBe(200);
    });
  });
});
