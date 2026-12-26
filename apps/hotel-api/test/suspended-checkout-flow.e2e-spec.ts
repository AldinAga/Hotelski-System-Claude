import { LicenceService } from '../src/licensing/licence.service';
import { startFrontDesk, type FrontDesk } from './front-desk';

// A suspended subscription (safe_mode) and one front desk that knows only the stay ids from before the suspension.
// The owner's decision of 2026-12-23 (docs/contracts/admin-panel.md): check-out, payment, documents and the day close of
// the guests in the house keep working (SUSPENDED_STILL_ALLOWED), reading does not, and the API is not widened.
// licence-expiry-flows.e2e-spec.ts proves the four actions answer 2xx. This spec proves where each one gets its
// inputs from: every value a step sends comes from an allowed route, never from a locked read, and it records which
// reads the reception screens make first (all locked, so the web flow cannot reach the four actions; see the todo).
describe('a suspended subscription: the front desk lets the guest pay and leave without a locked read (e2e)', () => {
  let fd: FrontDesk;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterEach(() => {
    // The fake Admin Panel is shared; a suspension must not reach the next test.
    fd.fake.setLicence({ subscription_status: 'active' });
  });
  afterAll(() => fd.close());

  /** The Admin Panel suspends the subscription; the next heartbeat brings the signed lease. */
  async function suspend(): Promise<void> {
    fd.fake.setLicence({ subscription_status: 'suspended' });
    const licence = fd.app.get(LicenceService);
    await licence.heartbeat();
    await licence.idle();
    expect((await fd.get('/licence')).body).toMatchObject({ state: 'EXPIRED', subscriptionStatus: 'suspended' });
  }
  const answer = (res: { status: number; body: { code?: string } }) => [res.status, res.body.code];
  const counts = async () =>
    (
      await fd.sql<{ lines: number; payments: number }>(
        `SELECT (SELECT count(*) FROM folio_line)::int AS lines, (SELECT count(*) FROM payment)::int AS payments`,
      )
    )[0];
  const stayStatus = async (stayId: string) => (await fd.sql<{ status: string }>('SELECT status FROM stay WHERE id = $1', [stayId]))[0].status;

  // Mutations (written, not run here): SUSPENDED_STILL_ALLOWED losing stay.check_out (preview and check-out become
  // licence_suspended), folio.pay (the payment), folio.document (the receipt) or business_day.close (the close, and the
  // staying guest's night is not posted); folio.view, reservation.view or business_day.view entering it (the locked
  // reads below answer 200); check-out-preview moved to a view action (step 1 is licence_suspended); version added to
  // the preview (step 1's not.toHaveProperty fails: then step 4 no longer needs the 409 and this spec is updated).
  it('safe_mode: preview, payment, receipt, check-out and the day close pass; every read the screens make first is 403 licence_suspended', async () => {
    await fd.reset({ expiry_mode: 'safe_mode' });
    const { typeId, planId, unitIds } = await fd.pricedType('DBL', 3);
    // Leaves on the open day's next morning and has paid nothing; the other guest stays, so the close has a night to post.
    const leaving = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
    const staying = await fd.inHouse({ typeId, planId, unitId: unitIds[1] }, '2026-11-02', '2026-11-04');
    // Control: before the suspension these reads are plain 200s, so the refusals below are the licence.
    for (const path of [`/reservations/${leaving.reservationId}`, `/stays/${leaving.stayId}/folio`, '/business-day']) {
      expect([path, (await fd.get(path)).status]).toEqual([path, 200]);
    }
    await suspend();
    const before = await counts();

    // Step 0, the reads the reception screens make before they offer any of the four actions:
    // - ReservationDetail.load (components/reservation-detail.tsx) awaits GET /reservations/:id; without it StayActions
    //   (the check-out button) never renders, and the check-out body's version comes only from that read;
    // - FolioView.read (components/folio-view.tsx) awaits GET /stays/:id/folio; the pay dialog opens only after it
    //   succeeds (openDialog -> refresh), and FolioActions (pay and document buttons) render only once it has a folio;
    // - the business day page (app/poslovni-dan/page.tsx) awaits GET /business-day for the day it sends and shows no
    //   close button without it (pinned in page.test.tsx);
    // - the front desk board and the calendar (app/kalendar/page.tsx: GET /calendar, calendar.view) are how a stay
    //   is found at all.
    const locked = {
      'GET /reservations/:id': await fd.get(`/reservations/${leaving.reservationId}`),
      'GET /stays/:id/folio': await fd.get(`/stays/${leaving.stayId}/folio`),
      'GET /stays/:id/folio/documents': await fd.get(`/stays/${leaving.stayId}/folio/documents`),
      'GET /business-day': await fd.get('/business-day'),
      'GET /front-desk/board': await fd.get('/front-desk/board'),
      'GET /calendar': await fd.get('/calendar?from=2026-11-01&to=2026-11-08'),
    };
    expect(Object.fromEntries(Object.entries(locked).map(([route, res]) => [route, answer(res)]))).toEqual(
      Object.fromEntries(Object.keys(locked).map((route) => [route, [403, 'licence_suspended']])),
    );
    expect(await counts()).toEqual(before);

    // Step 1, GET /stays/:id/check-out-preview (stay.check_out): passes. It is the one read left, and it gives the
    // amount (balanceMinor) and the open day (businessDate) without a locked read. It does not give the version.
    const preview = await fd.get(`/stays/${leaving.stayId}/check-out-preview`);
    expect(preview.status).toBe(200);
    expect(preview.body.businessDate).toBe('2026-11-02');
    const due = preview.body.balanceMinor as number;
    expect(due).toBeGreaterThan(0);
    expect(preview.body).not.toHaveProperty('version');

    // Step 2, POST /stays/:id/folio/payments (folio.pay): passes. Amount from the preview, key made by the client.
    const paid = await fd.post(`/stays/${leaving.stayId}/folio/payments`, { method: 'cash', amountMinor: due, key: 'pay-susp-flow-0001' });
    expect(paid.status).toBe(201);
    expect((await counts()).payments).toBe(before.payments + 1);
    expect((await fd.get(`/stays/${leaving.stayId}/check-out-preview`)).body.balanceMinor).toBe(0);

    // Step 3, POST /stays/:id/folio/documents (folio.document): passes, and its answer is the whole document. That
    // answer is the only copy the client gets: GET /folio-documents/:id is folio.view, locked, and the web's
    // /dokumenti/:id page reads exactly that (components/document-view.tsx), so the issued receipt cannot be shown.
    const receipt = await fd.post(`/stays/${leaving.stayId}/folio/documents`, { kind: 'receipt', key: 'doc-susp-flow-0001' });
    expect(receipt.status).toBe(201);
    expect(receipt.body).toMatchObject({ kind: 'receipt', number: expect.any(String), content: expect.any(Object) });
    expect(answer(await fd.get(`/folio-documents/${receipt.body.id}`))).toEqual([403, 'licence_suspended']);

    // Step 4, POST /stays/:id/check-out (stay.check_out): passes, but it needs the reservation's version, which only
    // the locked GET /reservations/:id gives. The API's own way out is the 409: a wrong version answers version_conflict
    // with the current one (oracle: the version this test held from before the suspension).
    const guessed = await fd.post(`/stays/${leaving.stayId}/check-out`, { version: leaving.version + 100 });
    expect(answer(guessed)).toEqual([409, 'version_conflict']);
    expect(guessed.body.details.version).toBe(leaving.version);
    expect(await stayStatus(leaving.stayId)).toBe('in_house');
    const out = await fd.post(`/stays/${leaving.stayId}/check-out`, { version: guessed.body.details.version });
    expect(out.status).toBe(200);
    expect(await stayStatus(leaving.stayId)).toBe('checked_out');

    // Step 5, POST /business-day/close (business_day.close): passes with the day from the preview, and posts the
    // night of the guest who stays (the line count is the evidence, not the status alone).
    const linesBefore = (await counts()).lines;
    const closed = await fd.post('/business-day/close', { day: preview.body.businessDate });
    expect(closed.status).toBe(200);
    expect(closed.body.alreadyClosed).toBe(false);
    expect((await counts()).lines).toBeGreaterThan(linesBefore);
    expect(await stayStatus(staying.stayId)).toBe('in_house');
    // Still locked after the work: nothing above opened a read.
    expect(answer(await fd.get('/business-day'))).toEqual([403, 'licence_suspended']);
  });

  // Known limit, accepted by the owner on 2026-12-23 ("bez širenja API-ja"): the server lets the four actions through,
  // but no reception screen can reach them, because each first awaits a read locked above (step 0) and the stay itself
  // cannot be found (calendar and board are locked). A change needs the owner's decision; options are in the A11 report.
  // The body is the API half of the wanted flow: an in-house list and the version without a locked read.
  it.skip('known limit (owner 2026-12-23, no API widening): the front desk finds the in-house stay and its version under a suspension', async () => {
    await fd.reset({ expiry_mode: 'safe_mode' });
    const { typeId, planId, unitIds } = await fd.pricedType('DBL', 1);
    const guest = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
    await suspend();
    // Today both are licence_suspended (board) or absent (version), which is why this is skipped.
    const board = await fd.get('/front-desk/board');
    expect(board.status).toBe(200);
    expect((await fd.get(`/stays/${guest.stayId}/check-out-preview`)).body.version).toBe(guest.version);
  });
});
