import { FolioService } from '../src/folio/folio.service';
import { LicenceService } from '../src/licensing/licence.service';
import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

/** The id of a card link the hub reported paid (payFromHub takes the link id as its key). */
const CARD_LINK = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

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

  it('with training payments only (a voided one included) it can be switched on again', async () => {
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const s = await inHouse();
    expect((await pay(s.stayId, 'pay-only-0001', { receiptKind: 'fiscal' })).body.receiptKind).toBe('training');
    const voided = (await pay(s.stayId, 'pay-only-0002', { receiptKind: 'fiscal' })).body;
    expect((await fd.post(`/payments/${voided.id}/void`, { reason: 'obuka', key: 'void-only-001' }, fd.manager)).status).toBe(201);
    // A payment without a choice taken while training mode is on is a training payment too.
    // Mutation: start receiptKind at null instead of 'training' in FolioService.pay -> it is real, closes training mode and this fails.
    expect((await pay(s.stayId, 'pay-only-0003')).body.receiptKind).toBe('training');
    expect((await setMode(false, fd.owner)).status).toBe(200);
    // The void keeps the kind of what it voids.
    // Mutation: drop receiptKind: original.receipt_kind in voidPayment together with the o.receipt_kind fallback in
    // statusIn -> the void is real, 409 training_closed and this fails.
    const again = await setMode(true, fd.owner);
    expect([again.status, again.body]).toEqual([200, expect.objectContaining({ trainingMode: true, trainingAvailable: true })]);
  });

  it('a training refund of a training overpayment stays training; a real refund stays real (review finding 1)', async () => {
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const s = await inHouse();
    expect((await pay(s.stayId, 'pay-refund-001', { amountMinor: 3_000_000 })).body.receiptKind).toBe('training');
    const refund = (key: string, amountMinor: number) =>
      fd.post(`/stays/${s.stayId}/folio/refunds`, { method: 'cash', amountMinor, reason: 'preplata', key }, fd.manager);
    // Mutation: insert the refund with receiptKind NULL -> it is real, closes training mode and the checks below fail.
    const trainingRefund = await refund('ref-train-001', 500_000);
    expect([trainingRefund.status, trainingRefund.body.receiptKind]).toEqual([201, 'training']);
    expect((await setMode(false, fd.owner)).status).toBe(200);
    expect((await setMode(true, fd.owner)).status).toBe(200);

    // Training mode off, then real money: its refund is real.
    expect((await setMode(false, fd.owner)).status).toBe(200);
    expect((await pay(s.stayId, 'pay-refund-002', { amountMinor: 2_000_000 })).body.receiptKind).toBeNull();
    // Mutation: make the refund's receiptKind in FolioService.refund always 'training' -> this refund is training and this fails.
    const realRefund = await refund('ref-real-0001', 300_000);
    expect([realRefund.status, realRefund.body.receiptKind]).toEqual([201, null]);

    // The real turnover holds only the real payment and its refund; the training ones are apart.
    const close = await fd.post('/business-day/close', { day: '2026-11-02' }, fd.manager);
    expect(close.body.report.paymentsByMethodMinor).toEqual({ cash: 1_700_000 });
    expect(close.body.report.trainingPaymentsByMethod).toEqual({ cash: { count: 2, amountMinor: 2_500_000 } });
  });

  it('a real refund stops at the real credit: the training part of a credit is never paid out as real money', async () => {
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const s = await inHouse();
    expect((await pay(s.stayId, 'pay-rcap-0001', { amountMinor: 10_000 })).body.receiptKind).toBe('training');
    expect((await setMode(false, fd.owner)).status).toBe(200);
    expect((await pay(s.stayId, 'pay-rcap-0002', { amountMinor: 1 })).body.receiptKind).toBeNull();
    const refund = (key: string, amountMinor: number) =>
      fd.post(`/stays/${s.stayId}/folio/refunds`, { method: 'cash', amountMinor, reason: 'preplata', key }, fd.manager);
    const payments = () => fd.sql<{ amount_minor: string; receipt_kind: string | null }>('SELECT amount_minor::text, receipt_kind FROM payment ORDER BY created_at, id');
    const before = await payments();

    // The total credit is 10_001, the real credit 1.
    // Mutation: drop the realCreditMinor cap in FolioService.refund -> 201, a real refund of 10_001 and this fails.
    const tooMuch = await refund('ref-rcap-0001', 10_001);
    expect([tooMuch.status, tooMuch.body.code, tooMuch.body.details]).toEqual([422, 'refund_exceeds_real_credit', { creditMinor: 1 }]);
    expect(await payments()).toEqual(before);
    expect(await fd.sql(`SELECT 1 FROM audit_log WHERE action = 'folio.refund'`)).toEqual([]);

    const real = await refund('ref-rcap-0002', 1);
    expect([real.status, real.body.amountMinor, real.body.receiptKind]).toEqual([201, -1, null]);
    // No real credit left: the rest is training money and goes back as a training refund, up to the credit.
    // Mutation: refuse every refund once the folio has training money -> 422 and this fails.
    const training = await refund('ref-rcap-0003', 10_000);
    expect([training.status, training.body.amountMinor, training.body.receiptKind]).toEqual([201, -10_000, 'training']);
    expect((await fd.get(`/stays/${s.stayId}/folio`)).body.balanceMinor).toBe(0);
  });

  it('the first real payment (one taken outside training mode) closes training mode for good', async () => {
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const s = await inHouse();
    expect((await setMode(false, fd.owner)).status).toBe(200);
    // Outside training mode a payment without a choice is real (the hotel has no fiscal device: fiscal_document_id is
    // never written, so it cannot be the indicator).
    // Mutation: go back to "fiscal_document_id IS NOT NULL" alone in TrainingModeService.statusIn -> it stays open and this fails.
    expect((await pay(s.stayId, 'pay-closed-001')).body.receiptKind).toBeNull();
    expect((await mode()).body).toMatchObject({ trainingMode: false, trainingAvailable: false });
    // A stored flag left on (as before this rule) does not bring training mode back.
    await fd.sql(`UPDATE property_settings SET training_mode = true`);
    // Mutation: drop "&& available" in TrainingModeService.statusIn -> trainingMode stays true and this fails.
    expect((await mode()).body).toMatchObject({ trainingMode: false, trainingAvailable: false });
    // Mutation: drop the training_closed check in update() -> the owner switches it on again with 200 and this fails.
    const again = await setMode(true, fd.owner);
    expect([again.status, again.body.code]).toEqual([409, 'training_closed']);
    // The stored flag is still on, yet the document of the closed property is not marked.
    expect((await issue(s.stayId, 'receipt', 'doc-closed-001')).body.content.trainingMode).toBe(false);
    // Switching off is always allowed; switching on again never.
    expect((await setMode(false, fd.owner)).status).toBe(200);
    expect((await setMode(true, fd.owner)).status).toBe(409);
  });

  it('every document carries its receipt kind and the training mark it was issued with; a pro forma changes nothing', async () => {
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const s = await inHouse();
    expect((await pay(s.stayId, 'pay-docs-0001', { receiptKind: 'fiscal' })).status).toBe(201);
    const folioBefore = (await fd.get(`/stays/${s.stayId}/folio`)).body;

    // Mutation: leave trainingMode out of the content in DocumentsService.issueKind -> both checks below fail.
    const receipt = (await issue(s.stayId, 'receipt', 'doc-train-0001')).body;
    expect(receipt.content).toMatchObject({ receiptKind: 'non_fiscal', trainingMode: true });
    expect(receipt.content.title).toBeUndefined();
    // Mutation: drop the title or map proforma to 'non_fiscal' -> this fails.
    const proforma = (await issue(s.stayId, 'proforma', 'doc-train-0002')).body;
    expect(proforma.content).toMatchObject({ receiptKind: 'proforma', title: 'NIJE FISKALNI RAČUN', trainingMode: true });
    // Owner P2: training documents have their own series and leave the real N-/P- series untouched.
    // Mutation: drop the 'T-' prefix or the training column of the counter -> the numbers below are N-/P- and this fails.
    expect([receipt.number, proforma.number]).toEqual(['T-N-2026-000001', 'T-P-2026-000001']);

    // The pro forma of an open folio neither charges, takes money nor closes the folio.
    const folioAfter = (await fd.get(`/stays/${s.stayId}/folio`)).body;
    expect(folioAfter).toMatchObject({ status: 'open', balanceMinor: folioBefore.balanceMinor });
    expect([folioAfter.lines.length, folioAfter.payments.length]).toEqual([folioBefore.lines.length, folioBefore.payments.length]);

    // Switching off changes only what is issued afterwards; the snapshot keeps its mark.
    expect((await setMode(false, fd.owner)).status).toBe(200);
    expect((await fd.get(`/folio-documents/${receipt.id}`)).body.content.trainingMode).toBe(true);
    // A real document counts real money only, so it needs a real line here (the folio holds only a training payment).
    const parking = { kind: 'service', description: 'Parking', amountMinor: 30_000, key: 'chg-docs-00001' };
    expect((await fd.post(`/stays/${s.stayId}/folio/charges`, parking)).body.training).toBe(false);
    const real = (await issue(s.stayId, 'receipt', 'doc-train-0003')).body;
    expect(real.content).toMatchObject({ receiptKind: 'non_fiscal', trainingMode: false });
    expect(real.number).toBe('N-2026-000001');
    // Mutation: drop the receiptKind filter on the payments in DocumentsService.contentOf -> the training 10.000 counts
    // as paid (paidMinor 10.000, dueMinor 20.000) and this fails.
    expect(real.content).toMatchObject({ payments: [], totalMinor: 30_000, paidMinor: 0, dueMinor: 30_000 });
    // The training receipt issued before lists the training payment.
    expect(receipt.content.payments).toEqual([expect.objectContaining({ amountMinor: 10_000 })]);
  });

  it('the receipt choice at a payment: training in training mode; outside it no device, no fiscal receipt (P8); non_fiscal per P1', async () => {
    const s = await inHouse();
    expect((await setMode(true, fd.owner)).status).toBe(200);
    // Mutation: store the asked kind as it is (drop the 'training' mapping) -> 'fiscal' comes back and this fails.
    const training = await pay(s.stayId, 'pay-kind-00001', { receiptKind: 'fiscal' });
    expect([training.status, training.body.receiptKind]).toEqual([201, 'training']);
    const replay = await pay(s.stayId, 'pay-kind-00001', { receiptKind: 'fiscal' });
    expect([replay.status, replay.body.id, replay.body.receiptKind]).toEqual([200, training.body.id, 'training']);
    // P1: in training mode an obliged property may choose a non-fiscal receipt; it is a training payment too, so it
    // does not close training mode.
    // Mutation: return to trainingMode && complianceMode === 'optional' -> this payment is 409 and this fails.
    const nonFiscal = await pay(s.stayId, 'pay-kind-00002', { receiptKind: 'non_fiscal' });
    expect([nonFiscal.status, nonFiscal.body.receiptKind]).toEqual([201, 'training']);
    expect((await mode()).body.trainingMode).toBe(true);
    // Mutation: accept any string (drop requireOneOf) -> 'training' passes the CHECK, the payment is 201 and this fails.
    const bad = await pay(s.stayId, 'pay-kind-00003', { receiptKind: 'training' });
    expect([bad.status, bad.body.details]).toEqual([422, { field: 'receiptKind' }]);

    expect((await setMode(false, fd.owner)).status).toBe(200);
    const before = await fd.sql('SELECT 1 FROM payment');
    // Mutation: make fiscalAllowed always true -> this payment is 201 and this fails.
    const fiscal = await pay(s.stayId, 'pay-kind-00004', { receiptKind: 'fiscal' });
    expect([fiscal.status, fiscal.body.code]).toEqual([409, 'fiscal_device_missing']);
    // Outside training mode and not 'optional' (no legal profile): no non-fiscal receipt either.
    // Mutation: make nonFiscalAllowed always true -> this payment is 201 and this fails.
    const nonFiscalOff = await pay(s.stayId, 'pay-kind-00005', { receiptKind: 'non_fiscal' });
    expect([nonFiscalOff.status, nonFiscalOff.body.code]).toEqual([409, 'non_fiscal_not_allowed']);
    expect(await fd.sql('SELECT 1 FROM payment')).toHaveLength(before.length);
    const plain = await pay(s.stayId, 'pay-kind-00006');
    expect([plain.status, plain.body.receiptKind]).toEqual([201, null]);

    const folio = (await fd.get(`/stays/${s.stayId}/folio`)).body;
    expect(folio.payments.map((p: { receiptKind: string | null }) => p.receiptKind)).toEqual(['training', 'training', null]);
  });

  it('training turnover is in its own block of the day report and never in the real totals (owner P3, P7)', async () => {
    const s = await inHouse();
    expect((await setMode(true, fd.owner)).status).toBe(200);
    expect((await pay(s.stayId, 'pay-report-001', { receiptKind: 'fiscal' })).body.receiptKind).toBe('training');
    const voided = await pay(s.stayId, 'pay-report-002', { receiptKind: 'fiscal' });
    expect((await fd.post(`/payments/${voided.body.id}/void`, { reason: 'obuka', key: 'void-report-01' }, fd.manager)).status).toBe(201);
    // Outside training mode a payment without a choice is real, so it counts in the totals.
    expect((await setMode(false, fd.owner)).status).toBe(200);
    expect((await fd.post(`/stays/${s.stayId}/folio/payments`, { method: 'cash', amountMinor: 5_000, key: 'pay-report-003' })).status).toBe(201);

    const close = await fd.post('/business-day/close', { day: '2026-11-02' }, fd.manager);
    expect(close.status).toBe(200);
    // Mutation: put training rows into paymentsByMethodMinor in NightAuditService.money -> cash is 15.000 and this fails.
    expect(close.body.report.paymentsByMethodMinor).toEqual({ cash: 5_000 });
    // Mutation: drop trainingPaymentsByMethod from the report -> the block is missing and this fails.
    // 10.000 + 10.000 - 10.000 (the void) over three rows.
    const block = { cash: { count: 3, amountMinor: 10_000 } };
    expect(close.body.report.trainingPaymentsByMethod).toEqual(block);
    expect((await fd.get('/business-days/2026-11-02', fd.manager)).body.report.trainingPaymentsByMethod).toEqual(block);

    // The daily report and its CSV carry the same block apart from the Uplata columns.
    // Mutation: leave trainingPaymentsByMethod out of ReportsService.daily -> this fails.
    const daily = await fd.get('/reports/daily?from=2026-11-02&to=2026-11-03', fd.manager);
    expect(daily.body).toEqual([expect.objectContaining({ paymentsByMethodMinor: { cash: 5_000 }, trainingPaymentsByMethod: block })]);
    // Mutation: drop the training columns in dailyCsv -> the header lacks them and this fails.
    const csv = await fd.get('/reports/daily?from=2026-11-02&to=2026-11-03&format=csv', fd.manager);
    expect(csv.text).toContain('Probni promet cash (obuka, ne ulazi u zbir)');
    expect(csv.text).toContain('Probni promet cash broj');

    // The data stays, marked.
    const folio = (await fd.get(`/stays/${s.stayId}/folio`)).body;
    expect(folio.payments.map((p: { receiptKind: string | null }) => p.receiptKind)).toEqual(['training', 'training', 'training', null]);
  });

  it('charges made in training mode are marked, kept out of the real turnover and reports, and shown apart (0045)', async () => {
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const s = await inHouse(); // 2026-11-02 to 2026-11-04, 1.000.000 a night
    const charge = (key: string, description: string, amountMinor: number) =>
      fd.post(`/stays/${s.stayId}/folio/charges`, { kind: 'service', description, amountMinor, key });
    const reverse = (lineId: string, key: string) => fd.post(`/folio-lines/${lineId}/reverse`, { reason: 'obuka', key }, fd.manager);

    // Mutation: insert the manual charge without the training column (false) in FolioService.charge -> this fails.
    const trainingCharge = await charge('chg-train-0001', 'Parking (obuka)', 5_000);
    expect([trainingCharge.status, trainingCharge.body.training]).toEqual([201, true]);
    const trainingTax = await fd.post(`/stays/${s.stayId}/folio/charges`, {
      kind: 'tourist_tax',
      description: 'Boravišna taksa (obuka)',
      amountMinor: 2_000,
      key: 'chg-train-0002',
    });
    expect([trainingTax.status, trainingTax.body.training]).toEqual([201, true]);

    // The night closed in training mode is a training night (decision: the mode at the close).
    const first = await fd.post('/business-day/close', { day: '2026-11-02' }, fd.manager);
    expect(first.status).toBe(200);
    // Mutation: drop "l.training" from the grouping in NightAuditService.money (all lines real) -> 1.000.000 and 5.000 land
    // in roomRevenueMinor and chargesByKindMinor and this fails.
    expect(first.body.report.roomRevenueMinor).toBe(0);
    expect(first.body.report.chargesByKindMinor).toEqual({});
    // Mutation: pass false instead of the mode to postNight in NightAuditService.close -> the night is real and this fails.
    const trainingBlock = {
      accommodation: { count: 1, amountMinor: 1_000_000 },
      service: { count: 1, amountMinor: 5_000 },
      tourist_tax: { count: 1, amountMinor: 2_000 },
    };
    expect(first.body.report.trainingChargesByKind).toEqual(trainingBlock);

    // Training mode off: a new charge is real, the old lines keep their mark.
    await fd.travel(new Date('2026-11-03T08:00:00Z'));
    expect((await setMode(false, fd.owner)).status).toBe(200);
    const realCharge = await charge('chg-real-00001', 'Parking', 7_000);
    expect([realCharge.status, realCharge.body.training]).toEqual([201, false]);
    const lines = (await fd.get(`/stays/${s.stayId}/folio`)).body.lines as Array<{ id: string; kind: string; training: boolean }>;
    expect(lines.map((l) => [l.kind, l.training])).toEqual([
      ['service', true],
      ['tourist_tax', true],
      ['accommodation', true],
      ['service', false],
    ]);
    const trainingNight = lines[2].id;

    // A storno after the switch-off keeps the mark of the line it reverses.
    // Mutation: insert the correction with false (or the current mode) in FolioService.reverseLine -> this fails, and the
    // -5.000 lands in the real service total of the second close.
    const storno = await reverse(trainingCharge.body.id, 'rev-train-0001');
    expect([storno.status, storno.body.training]).toEqual([201, true]);

    // A real document never lists a training charge: refused while one is not reversed, and no number is taken.
    // Mutation: drop the training_charges_open check in DocumentsService.contentOf -> 201 and this fails.
    const refused = await issue(s.stayId, 'receipt', 'doc-mixed-0001');
    expect([refused.status, refused.body.code]).toEqual([409, 'training_charges_open']);
    expect(await fd.sql('SELECT 1 FROM folio_document')).toEqual([]);
    expect((await reverse(trainingNight, 'rev-train-0002')).body.training).toBe(true);
    expect((await reverse(trainingTax.body.id, 'rev-train-0003')).body.training).toBe(true);

    const second = await fd.post('/business-day/close', { day: '2026-11-03' }, fd.manager);
    expect(second.status).toBe(200);
    // Outside training mode the night and the charge are real, as before 0045.
    expect(second.body.report).toMatchObject({ roomRevenueMinor: 1_000_000, chargesByKindMinor: { accommodation: 1_000_000, service: 7_000 } });
    expect(second.body.report.trainingChargesByKind).toEqual({
      accommodation: { count: 1, amountMinor: -1_000_000 },
      service: { count: 1, amountMinor: -5_000 },
      tourist_tax: { count: 1, amountMinor: -2_000 },
    });
    expect((await fd.get('/business-days/2026-11-02', fd.manager)).body.report.trainingChargesByKind).toEqual(trainingBlock);

    // The reversed training pairs are left out of the real receipt; only the real lines are on it.
    // Mutation: list every line in contentOf (drop the training filter) -> four more lines and this fails.
    const receipt = await issue(s.stayId, 'receipt', 'doc-mixed-0002');
    expect(receipt.status).toBe(201);
    expect(receipt.body.number).toBe('N-2026-000001');
    expect(receipt.body.content.lines.map((l: { description: string }) => l.description)).toEqual(['Parking', 'Smeštaj 3.11.2026']);
    expect(receipt.body.content.totalMinor).toBe(1_007_000);

    // Revenue per day: the training day has no revenue at all.
    // Mutation: drop "AND NOT l.training" from revenueRowsSql -> 1.005.000 on 2026-11-02 and 2.000 on 2026-11-03, and this fails.
    const revenue = (await fd.get('/reports/revenue?from=2026-11-02&to=2026-11-04', fd.manager)).body;
    expect(revenue.periods.map((p: { period: string; total: { grossMinor: number } }) => [p.period, p.total.grossMinor])).toEqual([
      ['2026-11-02', 0],
      ['2026-11-03', 1_007_000],
    ]);

    // The tourist tax charged per day: none on the training day.
    // Mutation: drop "AND NOT l.training" from otherChargesRows -> 2.000 on 2026-11-02 and -2.000 on 2026-11-03, and this fails.
    const tax = (await fd.get('/reports/tourist-tax?from=2026-11-02&to=2026-11-04', fd.manager)).body;
    expect(tax.periods.map((p: { chargedMinor: number }) => p.chargedMinor)).toEqual([0, 0]);

    // The daily report and its CSV carry the training charges apart.
    // Mutation: leave trainingChargesByKind out of ReportsService.daily -> this fails.
    const daily = await fd.get('/reports/daily?from=2026-11-02&to=2026-11-04', fd.manager);
    expect(daily.body[0].trainingChargesByKind).toEqual(trainingBlock);
    expect(daily.body[0].chargesByKindMinor).toEqual({});
    // Mutation: drop the training charge columns in dailyCsv -> this fails.
    const csv = await fd.get('/reports/daily?from=2026-11-02&to=2026-11-04&format=csv', fd.manager);
    expect(csv.text).toContain('Probno zaduženje accommodation (obuka, ne ulazi u zbir)');
    expect(csv.text).toContain('Probno zaduženje service broj');
    // The receptionist gets no amounts, the training block neither.
    // Mutation: put trainingChargesByKind outside the includeAmounts gate in daily -> this fails.
    expect((await fd.get('/reports/daily?from=2026-11-02&to=2026-11-04')).body[0].trainingChargesByKind).toBeUndefined();
  });

  it('outside training mode real cash and the check-out wait for the training charges to be reversed; a paid card link does not', async () => {
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const s = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
    expect((await fd.post('/business-day/close', { day: '2026-11-02' }, fd.manager)).status).toBe(200); // a training night
    await fd.travel(new Date('2026-11-03T08:00:00Z'));
    expect((await setMode(false, fd.owner)).status).toBe(200);
    const checkOut = () => fd.post(`/stays/${s.stayId}/check-out`, { version: s.version });

    // Mutation: drop the hasOpenTrainingCharges check in FolioService.pay -> the cash is 201 and this fails.
    const cash = await pay(s.stayId, 'pay-mixed-0001', { amountMinor: 1_000_000 });
    expect([cash.status, cash.body.code]).toEqual([409, 'training_charges_open']);
    expect(await fd.sql('SELECT 1 FROM payment')).toEqual([]);
    // Mutation: drop the check in StayLifecycleService.checkOut -> 409 folio_balance_open instead and this fails.
    const refused = await checkOut();
    expect([refused.status, refused.body.code]).toEqual([409, 'training_charges_open']);

    // A card link the guest already paid is money taken: it is posted, never refused.
    // Mutation: add the training charges check to FolioService.payFromHub -> it throws and this fails.
    const pid = (await fd.sql<{ id: string }>('SELECT id FROM property'))[0].id;
    const card = await fd.ta.testDb.db.transaction((tx) =>
      fd.app.get(FolioService).payFromHub(tx, pid, s.stayId, { key: CARD_LINK, amountMinor: 1_000_000, reference: null }),
    );
    expect(card).toEqual(expect.any(String));

    // The storno of the training night (training too) frees both.
    const night = ((await fd.get(`/stays/${s.stayId}/folio`)).body.lines as Array<{ id: string; training: boolean }>)[0];
    expect(night.training).toBe(true);
    const storno = await fd.post(`/folio-lines/${night.id}/reverse`, { reason: 'obuka', key: 'rev-mixed-0001' }, fd.manager);
    expect([storno.status, storno.body.training]).toEqual([201, true]);
    const charge = (key: string, description: string, amountMinor: number) =>
      fd.post(`/stays/${s.stayId}/folio/charges`, { kind: 'service', description, amountMinor, key });
    expect((await charge('chg-mixed-0001', 'Smeštaj 2.11.2026', 1_000_000)).status).toBe(201); // settled by the card
    expect((await charge('chg-mixed-0002', 'Mini bar', 5_000)).status).toBe(201);
    const paid = await pay(s.stayId, 'pay-mixed-0002', { amountMinor: 5_000 });
    expect([paid.status, paid.body.receiptKind]).toEqual([201, null]);
    expect((await checkOut()).status).toBe(200);
  });

  // Owner rule of 2026-12-28: a training charge holds the payment and the check-out until it is reversed, so its storno
  // works wherever they do (folio.line.reverse in SAFE_MODE_ALLOWED and SUSPENDED_STILL_ALLOWED). The storno of a real
  // line stays refused with the code the guard gave it before (refusalFor 'folio.correct' in FolioService.reverseLine).
  // Mutations: drop folio.line.reverse from SAFE_MODE_ALLOWED (expired) or SUSPENDED_STILL_ALLOWED (suspended, revoked),
  // or put the route back on folio.correct -> the training storno is 403 and this fails; drop the realRefused check in
  // reverseLine -> the real storno is 201 and this fails; move it after the line lookup's 404 -> the unknown id is 404.
  it.each([
    ['expired (safe_mode)', 'safe_mode_blocked'],
    ['suspended', 'licence_suspended'],
    ['revoked', 'licence_revoked'],
  ] as const)('licence %s: the storno of a training line works, of a real line it is 403 %s and writes nothing', async (state, code) => {
    const s = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
    const charge = (key: string, description: string) =>
      fd.post(`/stays/${s.stayId}/folio/charges`, { kind: 'service', description, amountMinor: 5_000, key });
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const trainingLine = (await charge('chg-lock-00001', 'Obuka')).body;
    expect((await setMode(false, fd.owner)).status).toBe(200);
    const realLine = (await charge('chg-lock-00002', 'Mini bar')).body;
    expect([trainingLine.training, realLine.training]).toEqual([true, false]);

    const licence = fd.app.get(LicenceService);
    try {
      if (state === 'expired (safe_mode)') {
        fd.shiftLicence(400 * DAY_MS);
      } else if (state === 'suspended') {
        fd.fake.setLicence({ subscription_status: 'suspended' });
        await licence.heartbeat();
        await licence.idle();
      } else {
        // As licence-states.e2e-spec.ts: revoked, restarted, the Admin Panel down; the signed licence still says VALID.
        fd.fake.setRefusal({ status: 403, code: 'installation_revoked' });
        await licence.heartbeat();
        await licence.idle();
        await licence.reload();
        fd.fake.setRefusal(null);
        fd.fake.setDown(true);
        await licence.heartbeat();
        await licence.idle();
      }
      const reverse = (lineId: string, key: string) => fd.post(`/folio-lines/${lineId}/reverse`, { reason: 'obuka', key }, fd.manager);

      // Real money waits for the training charge (training_charges_open), whatever the licence.
      const early = await pay(s.stayId, 'pay-lock-00001', { amountMinor: 1_005_000 });
      expect([early.status, early.body.code]).toEqual([409, 'training_charges_open']);

      const real = await reverse(realLine.id, 'rev-lock-00001');
      expect([real.status, real.body.code, real.body.details]).toEqual([403, code, { module: 'hotel.folio', action: 'folio.correct' }]);
      // An unknown id answers the same refusal, not 404: a refused desk learns nothing about which lines exist.
      const none = await reverse('00000000-0000-4000-8000-000000000000', 'rev-lock-00002');
      expect([none.status, none.body.code]).toEqual([403, code]);
      expect(await fd.sql(`SELECT 1 FROM folio_line WHERE kind = 'correction'`)).toEqual([]);

      const storno = await reverse(trainingLine.id, 'rev-lock-00003');
      expect([storno.status, storno.body.training, storno.body.reversesLineId]).toEqual([201, true, trainingLine.id]);

      // The storno frees the folio: real money for the real line and the night, then the check-out.
      const paid = await pay(s.stayId, 'pay-lock-00002', { amountMinor: 1_005_000 });
      expect([paid.status, paid.body.receiptKind]).toEqual([201, null]);
      expect((await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version })).status).toBe(200);
    } finally {
      fd.fake.setLicence({ subscription_status: 'active' });
      fd.fake.setRefusal(null);
      fd.fake.setDown(false);
    }
  });

  it('a training payment does not settle a real night: check-out is refused although the total is 0, and writes nothing', async () => {
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const s = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
    expect((await pay(s.stayId, 'pay-split-0001', { amountMinor: 1_000_000 })).body.receiptKind).toBe('training');
    expect((await setMode(false, fd.owner)).status).toBe(200);
    // No training charge on the folio, so training_charges_open does not apply; check-out posts the night as real, and
    // the total (1_000_000 night - 1_000_000 training payment) is 0.
    // Mutation: compare the total (balanceMinor of balancesOf) with 0 in StayLifecycleService.checkOut, as before ->
    // the check-out is 200, the training cash settles the real night and this fails.
    const refused = await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version });
    expect([refused.status, refused.body.code, refused.body.details]).toEqual([
      409,
      'folio_balance_open',
      { balanceMinor: 1_000_000, trainingBalanceMinor: -1_000_000 },
    ]);
    // Rolled back: the night is not posted and the guest is still in the house.
    expect((await fd.get(`/stays/${s.stayId}/folio`)).body.lines).toEqual([]);
    expect(await fd.sql(`SELECT status FROM stay WHERE id = $1`, [s.stayId])).toEqual([{ status: 'in_house' }]);

    // Real money for the real night: the real part is settled, the training payment is still a training credit.
    expect((await pay(s.stayId, 'pay-split-0002', { amountMinor: 1_000_000 })).body.receiptKind).toBeNull();
    // Mutation: drop the trainingBalanceMinor check in StayLifecycleService.checkOut -> the check-out is 200 with the
    // training credit left on a closed folio and this fails.
    const credit = await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version });
    expect([credit.status, credit.body.code, credit.body.details]).toEqual([409, 'training_balance_open', { trainingBalanceMinor: -1_000_000 }]);

    // The training payment is voided (a training void); then the stay leaves.
    const training =((await fd.get(`/stays/${s.stayId}/folio`)).body.payments as Array<{ id: string; receiptKind: string | null }>).find(
      (p) => p.receiptKind === 'training',
    )!;
    expect((await fd.post(`/payments/${training.id}/void`, { reason: 'obuka', key: 'void-split-001' }, fd.manager)).status).toBe(201);
    expect((await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version })).status).toBe(200);
  });

  it('a real line charged before training mode is not settled by a training payment in training mode either', async () => {
    const s = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
    const charged = await fd.post(`/stays/${s.stayId}/folio/charges`, { kind: 'service', description: 'Mini bar', amountMinor: 5_000, key: 'chg-split-0001' });
    expect([charged.status, charged.body.training]).toEqual([201, false]);
    expect((await setMode(true, fd.owner)).status).toBe(200);
    // In training mode the night check-out posts is a training night; the training payment covers it and the real line.
    expect((await pay(s.stayId, 'pay-split-0003', { amountMinor: 1_005_000 })).body.receiptKind).toBe('training');
    // Mutation: compare the total with 0 in StayLifecycleService.checkOut -> the total is 0, the check-out is 200 and this fails.
    const refused = await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version });
    expect([refused.status, refused.body.code, refused.body.details]).toEqual([
      409,
      'folio_balance_open',
      { balanceMinor: 5_000, trainingBalanceMinor: -5_000 },
    ]);
    expect(await fd.sql(`SELECT status FROM stay WHERE id = $1`, [s.stayId])).toEqual([{ status: 'in_house' }]);
  });

  it('the nights check-out posts in training mode are training nights', async () => {
    expect((await setMode(true, fd.owner)).status).toBe(200);
    const s = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
    expect((await pay(s.stayId, 'pay-co-000001', { amountMinor: 1_000_000 })).body.receiptKind).toBe('training');
    expect((await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version })).status).toBe(200);
    // Mutation: pass false instead of the mode to postNight in StayLifecycleService.checkOut -> the night is real and this fails.
    const lines = (await fd.get(`/stays/${s.stayId}/folio`)).body.lines as Array<{ kind: string; sourceType: string; training: boolean }>;
    expect(lines.map((l) => [l.kind, l.sourceType, l.training])).toEqual([['accommodation', 'check_out', true]]);
  });
});
