import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

const WITH_MODULE = { modules: ['hotel.core', 'hotel.folio', 'hotel.b2b'] };
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';
const PIB_1 = '100002887';

const addDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

describe('company invoice and SEF (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];
  let keys = 0;
  const key = () => `inv-key-${String(++keys).padStart(5, '0')}`;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  async function setUp(licence?: Parameters<FrontDesk['reset']>[0]): Promise<void> {
    await fd.reset(licence);
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 3));
  }

  const makeCompany = async (over: object = {}): Promise<string> => {
    const res = await fd.post('/companies', { name: 'Alfa d.o.o.', pib: PIB_1, address: 'Glavna 1', city: 'Beograd', paymentTermsDays: 30, ...over }, fd.owner);
    expect(res.status).toBe(201);
    return res.body.id as string;
  };

  /** An in-house stay on unit `unit` with one charged service line; the reservation belongs to `companyId` when given. */
  async function stayOf(companyId: string | null, unit = 0): Promise<{ stayId: string; reservationId: string; version: number }> {
    const s = await fd.inHouse({ typeId, planId, unitId: unitIds[unit] }, '2026-11-02', '2026-11-03');
    if (companyId) await fd.sql('UPDATE reservation SET company_id = $1 WHERE id = $2', [companyId, s.reservationId]);
    const charge = await fd.post(`/stays/${s.stayId}/folio/charges`, { kind: 'service', description: 'Mini bar', amountMinor: 40_000, key: key() });
    expect(charge.status).toBe(201);
    return s;
  }

  const invoice = (stayId: string, k = key(), cookie?: string) => fd.post(`/stays/${stayId}/folio/company-invoice`, { key: k }, cookie);
  const counters = () => fd.sql<{ kind: string; year: number; last: number }>(`SELECT kind, year, last FROM document_counter ORDER BY kind, year`);

  describe('with hotel.b2b', () => {
    beforeEach(() => setUp(WITH_MODULE));

    it('a reservation without a company is 422 no_company and nothing is written', async () => {
      const s = await stayOf(null);
      const res = await invoice(s.stayId);
      expect([res.status, res.body.code]).toEqual([422, 'no_company']);
      expect(await fd.sql('SELECT 1 FROM folio_document')).toHaveLength(0);
      expect(await counters()).toEqual([]);
    });

    it('the invoice carries a snapshot of the company; changing the company later does not change it', async () => {
      const companyId = await makeCompany();
      const s = await stayOf(companyId);
      const res = await invoice(s.stayId);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ kind: 'company_invoice', number: 'F-2026-000001' });
      expect(res.body.content).toMatchObject({
        kind: 'company_invoice',
        number: 'F-2026-000001',
        notice: 'Ovo nije fiskalni račun.',
        totalMinor: 40_000,
        company: { id: companyId, name: 'Alfa d.o.o.', pib: PIB_1, address: 'Glavna 1', city: 'Beograd', country: 'RS', paymentTermsDays: 30 },
      });
      expect(res.body.content.company.dueDate).toBe(addDays(res.body.content.businessDate, 30));

      const put = await fd.put(`/companies/${companyId}`, { name: 'Alfa Nova d.o.o.', pib: PIB_1, address: 'Druga 2', paymentTermsDays: 5 }, fd.owner);
      expect(put.status).toBe(200);
      const again = await fd.get(`/folio-documents/${res.body.id}`);
      expect(again.body).toEqual(res.body);
      expect(again.body.content.company.name).toBe('Alfa d.o.o.');
      await expect(fd.sql(`UPDATE folio_document SET content = '{}'::jsonb WHERE id = $1`, [res.body.id])).rejects.toThrow(/append_only/);
      // The next invoice sees the new data.
      const next = await invoice(s.stayId);
      expect(next.body.content.company).toMatchObject({ name: 'Alfa Nova d.o.o.', address: 'Druga 2', paymentTermsDays: 5 });
      expect(next.body.number).toBe('F-2026-000002');
    });

    it('the same key returns the same document with 200 and takes no number', async () => {
      const s = await stayOf(await makeCompany());
      const k = key();
      const first = await invoice(s.stayId, k);
      const second = await invoice(s.stayId, k);
      expect([first.status, second.status]).toEqual([201, 200]);
      expect(second.body).toEqual(first.body);
      expect(await fd.sql('SELECT 1 FROM folio_document')).toHaveLength(1);
      expect(await counters()).toEqual([{ kind: 'company_invoice', year: 2026, last: 1 }]);
      // The key of an invoice cannot be reused for a receipt; receipts keep their own numbers.
      const clash = await fd.post(`/stays/${s.stayId}/folio/documents`, { kind: 'receipt', key: k });
      expect([clash.status, clash.body.code]).toEqual([409, 'idempotency_key_reused']);
      const receipt = await fd.post(`/stays/${s.stayId}/folio/documents`, { kind: 'receipt', key: key() });
      expect(receipt.body.number).toBe('N-2026-000001');
    });

    it('a folio without lines is 409 document_empty', async () => {
      const companyId = await makeCompany();
      const s = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
      await fd.sql('UPDATE reservation SET company_id = $1 WHERE id = $2', [companyId, s.reservationId]);
      const res = await invoice(s.stayId);
      expect([res.status, res.body.code]).toEqual([409, 'document_empty']);
      expect(await counters()).toEqual([]);
    });

    it('lines that net to zero (a charge and its correction) are 409 document_empty and take no number', async () => {
      const companyId = await makeCompany();
      const s = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
      await fd.sql('UPDATE reservation SET company_id = $1 WHERE id = $2', [companyId, s.reservationId]);
      const line = await fd.post(`/stays/${s.stayId}/folio/charges`, { kind: 'service', description: 'Mini bar', amountMinor: 40_000, key: key() });
      expect((await fd.post(`/folio-lines/${line.body.id}/reverse`, { reason: 'Greška', key: key() }, fd.manager)).status).toBe(201);
      const res = await invoice(s.stayId);
      expect([res.status, res.body.code]).toEqual([409, 'document_empty']);
      expect(await counters()).toEqual([]);
      expect(await fd.sql('SELECT 1 FROM folio_document')).toHaveLength(0);
      // The refused attempt took no number: the next positive invoice is F-<year>-000001.
      expect((await fd.post(`/stays/${s.stayId}/folio/charges`, { kind: 'service', description: 'Doručak', amountMinor: 25_000, key: key() })).status).toBe(201);
      const next = await invoice(s.stayId);
      expect([next.status, next.body.number, next.body.content.totalMinor]).toEqual([201, 'F-2026-000001', 25_000]);
      expect(await counters()).toEqual([{ kind: 'company_invoice', year: 2026, last: 1 }]);
    });

    it('what was settled to the company account is owed on the invoice; other payments stay paid', async () => {
      const company = await makeCompany();
      const a = await stayOf(company, 0); // 40 000 service + the night of 1 000 000
      expect((await fd.post(`/stays/${a.stayId}/folio/payments`, { method: 'company_account', amountMinor: 1_040_000, key: key() })).status).toBe(201);
      expect((await fd.post(`/stays/${a.stayId}/check-out`, { version: a.version })).status).toBe(200);
      const full = await invoice(a.stayId);
      expect(full.status).toBe(201);
      expect(full.body.content).toMatchObject({ totalMinor: 1_040_000, paidMinor: 0, dueMinor: 1_040_000, payments: [] });

      const b = await stayOf(company, 1);
      expect((await fd.post(`/stays/${b.stayId}/folio/payments`, { method: 'cash', amountMinor: 400_000, key: key() })).status).toBe(201);
      expect((await fd.post(`/stays/${b.stayId}/folio/payments`, { method: 'company_account', amountMinor: 640_000, key: key() })).status).toBe(201);
      expect((await fd.post(`/stays/${b.stayId}/check-out`, { version: b.version })).status).toBe(200);
      const partial = await invoice(b.stayId);
      expect(partial.body.content).toMatchObject({ totalMinor: 1_040_000, paidMinor: 400_000, dueMinor: 640_000 });
      expect(partial.body.content.payments.map((p: { method: string }) => p.method)).toEqual(['cash']);
      // A receipt keeps counting every payment.
      const receipt = await fd.post(`/stays/${b.stayId}/folio/documents`, { kind: 'receipt', key: key() });
      expect(receipt.body.content).toMatchObject({ paidMinor: 1_040_000, dueMinor: 0 });
    });

    it('two issues at once with different keys get consecutive numbers without gaps', async () => {
      const companyId = await makeCompany();
      const a = await stayOf(companyId, 0);
      const b = await stayOf(companyId, 1);
      // The counter row must exist first: on a missing row the INSERT ... ON CONFLICT alone would already serialise the two.
      expect((await invoice((await stayOf(companyId, 2)).stayId)).body.number).toBe('F-2026-000001');
      const results = await fd.raceUnderHeldDay(2, () => [invoice(a.stayId), invoice(b.stayId)]);
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect(results.map((r) => r.body.number).sort()).toEqual(['F-2026-000002', 'F-2026-000003']);
      expect(await counters()).toEqual([{ kind: 'company_invoice', year: 2026, last: 3 }]);
      expect(await fd.sql('SELECT 1 FROM folio_document')).toHaveLength(3);
    });

    it('roles: receptionist issues, housekeeping does not; unknown stay is 404', async () => {
      const s = await stayOf(await makeCompany());
      const denied = await invoice(s.stayId, key(), fd.housekeeping);
      expect([denied.status, denied.body.code]).toEqual([403, 'forbidden_role']);
      expect((await invoice(s.stayId, key(), fd.receptionist)).status).toBe(201);
      expect((await invoice(ZERO_UUID)).status).toBe(404);
    });

    it('SEF with the Noop provider: status failed, the reason, and the attempts grow', async () => {
      const s = await stayOf(await makeCompany({ sefEnabled: true }));
      const doc = (await invoice(s.stayId)).body;
      expect((await fd.get(`/documents/${doc.id}/sef`, fd.owner)).status).toBe(404);

      const first = await fd.post(`/documents/${doc.id}/sef`, {}, fd.owner);
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ documentId: doc.id, status: 'failed', reason: 'SEF nije konfigurisan.', externalId: null, attempts: 1 });
      const second = await fd.post(`/documents/${doc.id}/sef`, {}, fd.manager);
      expect(second.body).toMatchObject({ status: 'failed', attempts: 2 });
      expect(new Date(second.body.lastAttemptAt).getTime()).toBeGreaterThanOrEqual(new Date(first.body.lastAttemptAt).getTime());

      const read = await fd.get(`/documents/${doc.id}/sef`, fd.receptionist);
      expect(read.body).toMatchObject({ status: 'failed', reason: 'SEF nije konfigurisan.', attempts: 2 });
      expect(await fd.sql('SELECT 1 FROM sef_submission')).toHaveLength(1);

      const denied = await fd.post(`/documents/${doc.id}/sef`, {}, fd.receptionist);
      expect([denied.status, denied.body.code]).toEqual([403, 'forbidden_role']);
      expect((await fd.post(`/documents/${ZERO_UUID}/sef`, {}, fd.owner)).status).toBe(404);
      // A receipt is not a company invoice.
      const receipt = await fd.post(`/stays/${s.stayId}/folio/documents`, { kind: 'receipt', key: key() });
      const refused = await fd.post(`/documents/${receipt.body.id}/sef`, {}, fd.owner);
      expect([refused.status, refused.body.code]).toEqual([422, 'not_company_invoice']);
    });

    it('an invoice issued in training mode is T-F-, never goes to SEF, also after training mode is off (owner P2, P4)', async () => {
      expect((await fd.put('/settings/training-mode', { enabled: true }, fd.owner)).status).toBe(200);
      const s = await stayOf(await makeCompany({ sefEnabled: true }));
      const doc = (await invoice(s.stayId)).body;
      expect(doc.number).toBe('T-F-2026-000001');
      expect((await fd.put('/settings/training-mode', { enabled: false }, fd.owner)).status).toBe(200);
      // Mutation: drop the trainingMode check in SefService.submit -> the Noop provider answers 200 failed and this fails.
      const res = await fd.post(`/documents/${doc.id}/sef`, {}, fd.owner);
      expect([res.status, res.body.code]).toEqual([409, 'sef_training_document']);
      expect(await fd.sql('SELECT 1 FROM sef_submission')).toHaveLength(0);
    });

    it('a company without sef_enabled is 409 sef_not_enabled and no attempt is stored', async () => {
      const s = await stayOf(await makeCompany({ sefEnabled: false }));
      const doc = (await invoice(s.stayId)).body;
      const res = await fd.post(`/documents/${doc.id}/sef`, {}, fd.owner);
      expect([res.status, res.body.code]).toEqual([409, 'sef_not_enabled']);
      expect(await fd.sql('SELECT 1 FROM sef_submission')).toHaveLength(0);
    });

    it('in safe mode issuing and submitting are blocked, reading the SEF status is not', async () => {
      const s = await stayOf(await makeCompany({ sefEnabled: true }));
      const doc = (await invoice(s.stayId)).body;
      fd.shiftLicence(400 * DAY_MS);
      const blocked = [await invoice(s.stayId, key(), fd.owner), await fd.post(`/documents/${doc.id}/sef`, {}, fd.owner)];
      expect(blocked.map((r) => [r.status, r.body.code])).toEqual(Array(2).fill([403, 'safe_mode_blocked']));
      expect((await fd.get(`/documents/${doc.id}/sef`, fd.owner)).status).toBe(404); // reachable: the module answers, nothing was submitted
    });
  });

  describe('without hotel.b2b', () => {
    beforeEach(() => setUp());

    it('the invoice and SEF routes are 403 module_not_licensed', async () => {
      const s = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
      const answers = [
        await invoice(s.stayId, key(), fd.owner),
        await fd.post(`/documents/${ZERO_UUID}/sef`, {}, fd.owner),
        await fd.get(`/documents/${ZERO_UUID}/sef`, fd.owner),
      ];
      expect(answers.map((r) => [r.status, r.body.code])).toEqual(Array(3).fill([403, 'module_not_licensed']));
      expect(await fd.sql('SELECT 1 FROM folio_document')).toHaveLength(0);
    });
  });
});
