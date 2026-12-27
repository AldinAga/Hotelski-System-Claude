import { startFrontDesk, type FrontDesk } from './front-desk';

// Training mode and the pro forma (docs/contracts/proforma-and-test-mode.md, migration 0043).
describe('training mode, receipt kinds and the pro forma (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  beforeEach(async () => {
    await fd.reset();
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 2));
  });
  afterAll(() => fd.close());

  const inHouse = () => fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-04');
  const mode = (cookie?: string) => fd.get('/settings/training-mode', cookie);
  const setMode = (enabled: unknown, cookie: string) => fd.put('/settings/training-mode', { enabled }, cookie);
  const pay = (stayId: string, key: string, extra: object = {}) =>
    fd.post(`/stays/${stayId}/folio/payments`, { method: 'cash', amountMinor: 10_000, key, ...extra });
  const issue = (stayId: string, kind: 'receipt' | 'proforma', key: string) => fd.post(`/stays/${stayId}/folio/documents`, { kind, key });
  const audits = () =>
    fd.sql<{ before: unknown; after: unknown }>(`SELECT before, after FROM audit_log WHERE action = 'training_mode.update' ORDER BY id`);

  it('only the owner switches it, the front desk reads it, and every change is audited', async () => {
    expect((await mode()).body).toEqual({ trainingMode: false, trainingAvailable: true, complianceMode: null, canChooseNonFiscal: false });
    // Mutation: widen @Roles('owner') on the PUT to ('owner', 'manager') -> the manager's valid request is 200 and this fails.
    const refused = [];
    for (const cookie of [fd.manager, fd.receptionist]) {
      const res = await setMode(true, cookie);
      refused.push([res.status, res.body.code]);
    }
    expect(refused).toEqual([[403, 'forbidden_role'], [403, 'forbidden_role']]);
    expect((await mode(fd.owner)).body.trainingMode).toBe(false);
    expect(await audits()).toEqual([]);

    const on = await setMode(true, fd.owner);
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ trainingMode: true, trainingAvailable: true });
    expect((await mode(fd.receptionist)).body.trainingMode).toBe(true);
    expect((await setMode(false, fd.owner)).body.trainingMode).toBe(false);
    expect(await audits()).toEqual([
      { before: { trainingMode: false }, after: { trainingMode: true } },
      { before: { trainingMode: true }, after: { trainingMode: false } },
    ]);
  });

  it('the PUT takes only a boolean enabled: 422 naming the field, nothing stored', async () => {
    // Mutation: accept any truthy value (enabled = Boolean(raw.enabled)) -> 'true' and 1 are stored and this fails.
    const seen = [];
    for (const value of ['true', 1, null, undefined]) {
      const res = await setMode(value, fd.owner);
      seen.push({ value, status: res.status, details: res.body.details });
    }
    expect(seen).toEqual(['true', 1, null, undefined].map((value) => ({ value, status: 422, details: { field: 'enabled' } })));
    expect((await mode()).body.trainingMode).toBe(false);
    expect(await audits()).toEqual([]);
  });

  it('the first real fiscal document closes training mode for good', async () => {
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const s = await inHouse();
    expect((await pay(s.stayId, 'pay-closed-001')).status).toBe(201);
    // Hotel has no fiscal provider yet: a real fiscal document is a payment row that carries its number.
    await fd.sql(`
      INSERT INTO payment (property_id, folio_id, method, amount_minor, business_date, idempotency_key, request_hash, fiscal_document_id)
      SELECT property_id, folio_id, 'cash', 500, business_date, 'pay-fiscal-0001', 'proba', 'PFR-PROBA-1' FROM payment LIMIT 1`);

    // Mutation: drop "&& available" in TrainingModeService.statusIn -> trainingMode stays true and this fails.
    expect((await mode()).body).toMatchObject({ trainingMode: false, trainingAvailable: false });
    // Mutation: drop the training_closed check in update() -> the owner switches it on again with 200 and this fails.
    const again = await setMode(true, fd.owner);
    expect([again.status, again.body.code]).toEqual([409, 'training_closed']);
    expect((await setMode(false, fd.owner)).status).toBe(200);
    // The stored flag was still on before the last PUT, yet the document of the closed property is not marked.
    expect((await issue(s.stayId, 'receipt', 'doc-closed-001')).body.content.trainingMode).toBe(false);
  });

  it('every document carries its receipt kind and the training mark it was issued with; a pro forma changes nothing', async () => {
    const s = await inHouse();
    expect((await pay(s.stayId, 'pay-docs-0001')).status).toBe(201);
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const folioBefore = (await fd.get(`/stays/${s.stayId}/folio`)).body;

    // Mutation: leave trainingMode out of the content in DocumentsService.issueKind -> both checks below fail.
    const receipt = (await issue(s.stayId, 'receipt', 'doc-train-0001')).body;
    expect(receipt.content).toMatchObject({ receiptKind: 'non_fiscal', trainingMode: true });
    expect(receipt.content.title).toBeUndefined();
    // Mutation: drop the title or map proforma to 'non_fiscal' -> this fails.
    const proforma = (await issue(s.stayId, 'proforma', 'doc-train-0002')).body;
    expect(proforma.content).toMatchObject({ receiptKind: 'proforma', title: 'NIJE FISKALNI RAČUN', trainingMode: true });

    // The pro forma of an open folio neither charges, takes money nor closes the folio.
    const folioAfter = (await fd.get(`/stays/${s.stayId}/folio`)).body;
    expect(folioAfter).toMatchObject({ status: 'open', balanceMinor: folioBefore.balanceMinor });
    expect([folioAfter.lines.length, folioAfter.payments.length]).toEqual([folioBefore.lines.length, folioBefore.payments.length]);

    // Switching off changes only what is issued afterwards; the snapshot keeps its mark.
    expect((await setMode(false, fd.owner)).status).toBe(200);
    expect((await fd.get(`/folio-documents/${receipt.id}`)).body.content.trainingMode).toBe(true);
    expect((await issue(s.stayId, 'receipt', 'doc-train-0003')).body.content).toMatchObject({ receiptKind: 'non_fiscal', trainingMode: false });
  });

  it('the receipt choice at a payment: training receipt in training mode, non_fiscal refused unless allowed', async () => {
    const s = await inHouse();
    const plain = await pay(s.stayId, 'pay-kind-00001');
    expect([plain.status, plain.body.receiptKind]).toEqual([201, null]);
    const fiscal = await pay(s.stayId, 'pay-kind-00002', { receiptKind: 'fiscal' });
    expect([fiscal.status, fiscal.body.receiptKind]).toEqual([201, 'fiscal']);

    expect((await setMode(true, fd.owner)).status).toBe(200);
    // Mutation: store the asked kind as it is (drop the 'training' mapping) -> 'fiscal' comes back and this fails.
    const training = await pay(s.stayId, 'pay-kind-00003', { receiptKind: 'fiscal' });
    expect([training.status, training.body.receiptKind]).toEqual([201, 'training']);
    const replay = await pay(s.stayId, 'pay-kind-00003', { receiptKind: 'fiscal' });
    expect([replay.status, replay.body.id, replay.body.receiptKind]).toEqual([200, training.body.id, 'training']);

    // Training mode alone is not enough: the legal profile is not 'optional' (stricter rule of the fiscal contract).
    // Mutation: make nonFiscalAllowed return trainingMode alone -> this payment is 201 and this fails.
    const before = await fd.sql('SELECT 1 FROM payment');
    const nonFiscal = await pay(s.stayId, 'pay-kind-00004', { receiptKind: 'non_fiscal' });
    expect([nonFiscal.status, nonFiscal.body.code]).toEqual([409, 'non_fiscal_not_allowed']);
    expect(await fd.sql('SELECT 1 FROM payment')).toHaveLength(before.length);

    // Mutation: accept any string (drop requireOneOf) -> the CHECK on payment.receipt_kind answers 500 and this fails.
    const bad = await pay(s.stayId, 'pay-kind-00005', { receiptKind: 'training' });
    expect([bad.status, bad.body.details]).toEqual([422, { field: 'receiptKind' }]);

    const folio = (await fd.get(`/stays/${s.stayId}/folio`)).body;
    expect(folio.payments.map((p: { receiptKind: string | null }) => p.receiptKind)).toEqual([null, 'fiscal', 'training']);
  });
});
