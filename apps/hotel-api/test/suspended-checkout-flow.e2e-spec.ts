import request from 'supertest';
import { LicenceService } from '../src/licensing/licence.service';
import { DEFAULT_HOLDER, startFrontDesk, type FrontDesk } from './front-desk';

// A suspended subscription (safe_mode) and one front desk. Owner decisions: 2026-12-23, check-out, payment, documents
// and the day close of the guests in the house keep working (SUSPENDED_STILL_ALLOWED); 2026-12-27, "Recepcija sme da
// vidi goste radi odjave": the reads the check-out screens make are open for a guest in the house and nothing else
// (SUSPENDED_IN_HOUSE_READ, routes marked @InHouseRead, InHouseGate; docs/contracts/admin-panel.md).
// licence-expiry-flows.e2e-spec.ts proves the four actions answer 2xx. This spec walks the screen's flow: every value a
// step sends comes from a route the licence lets through, and every read that is not about a guest in the house stays
// 403 licence_suspended.
describe('a suspended subscription: the front desk finds the guest in the house, lets them pay and leave (e2e)', () => {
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
  const answers = (all: Record<string, { status: number; body: { code?: string } }>) =>
    Object.fromEntries(Object.entries(all).map(([route, res]) => [route, answer(res)]));
  const every = (all: Record<string, unknown>, want: unknown[]) => Object.fromEntries(Object.keys(all).map((route) => [route, want]));
  const counts = async () =>
    (
      await fd.sql<{ lines: number; payments: number; reservations: number }>(
        `SELECT (SELECT count(*) FROM folio_line)::int AS lines, (SELECT count(*) FROM payment)::int AS payments,
                (SELECT count(*) FROM reservation)::int AS reservations`,
      )
    )[0];
  const stayStatus = async (stayId: string) => (await fd.sql<{ status: string }>('SELECT status FROM stay WHERE id = $1', [stayId]))[0].status;
  /** An automation key of the owner, made while the licence is active (making one is locked under a suspension). */
  async function readKey(): Promise<string> {
    const res = await fd.post('/mcp-keys', { name: 'Ključ za čitanje', scope: 'read' }, fd.owner);
    expect(res.status).toBe(201);
    return res.body.key as string;
  }
  const withKey = (path: string, key: string) => request(fd.app.getHttpServer()).get(path).set('Authorization', `Bearer ${key}`);

  // Mutations (written, not run here): SUSPENDED_STILL_ALLOWED losing stay.check_out, folio.pay, folio.document,
  // business_day.status or business_day.close (that step answers licence_suspended); the guard's @InHouseRead branch removed (step 0's
  // in-house reads answer licence_suspended); InHouseGate.stay / .reservation / .document passing every id, i.e. the
  // guard not checking in_house (the arrival's reads, and the folio and receipt after the check-out, answer 200);
  // FrontDeskService.board ignoring inHouseOnly (arrivals is not empty); business_day.view, guest.view, unit.view or
  // calendar.view opened under a suspension (the locked list answers 200).
  it('safe_mode: the guest in the house is read, pays, gets the receipt and leaves; every other read stays 403 licence_suspended', async () => {
    await fd.reset({ expiry_mode: 'safe_mode' });
    const { typeId, planId, unitIds } = await fd.pricedType('DBL', 3);
    // Leaves on the open day's next morning and has paid nothing; the other guest stays, so the close has a night to post.
    const leaving = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
    const staying = await fd.inHouse({ typeId, planId, unitId: unitIds[1] }, '2026-11-02', '2026-11-04');
    // Arrives today and is not checked in: not in the house, so nothing of it opens.
    const arriving = await fd.bookStay({ typeId, planId, unitId: unitIds[2] }, '2026-11-02', '2026-11-03');
    // Controls: before the suspension these reads are plain 200s, and the board lists the arrival.
    for (const path of [`/reservations/${arriving.reservationId}`, `/stays/${arriving.stayId}/folio`, '/business-day', '/reservations']) {
      expect([path, (await fd.get(path)).status]).toEqual([path, 200]);
    }
    const open = (await fd.get('/front-desk/board')).body;
    expect(open.arrivals.map((s: { stayId: string }) => s.stayId)).toEqual([arriving.stayId]);
    // Mutation: FrontDeskBoard without arrivalsHidden, or the controller always passing a code (undefined or a code here).
    expect(open.arrivalsHidden).toBeNull();
    await suspend();
    const before = await counts();

    // Step 0, the reads the reception screens make before they offer the four actions:
    // - the front desk board (components/front-desk-board.tsx) is how the stay is found: only the guests in the house;
    // - ReservationDetail.load (components/reservation-detail.tsx) awaits GET /reservations/:id, which gives the stays
    //   and the version the check-out sends (the unit lists and the business day it also reads are caught there);
    // - FolioView.read (components/folio-view.tsx) awaits GET /stays/:id/folio and reads the documents list.
    const board = await fd.get('/front-desk/board');
    expect(board.status).toBe(200);
    expect(board.body.arrivals).toEqual([]);
    expect(board.body.overdueArrivals).toEqual([]);
    // Mutation: the board not returning arrivalsHidden, or the controller passing null (undefined or null here).
    expect(board.body.arrivalsHidden).toBe('licence_suspended');
    const listed = [...board.body.departures, ...board.body.inHouse] as Array<{ stayId: string; reservationId: string; version: number }>;
    expect(listed.map((s) => s.stayId).sort()).toEqual([leaving.stayId, staying.stayId].sort());
    const reservation = await fd.get(`/reservations/${leaving.reservationId}`);
    expect(reservation.status).toBe(200);
    expect(reservation.body.version).toBe(leaving.version);
    expect((await fd.get(`/stays/${leaving.stayId}/folio`)).status).toBe(200);
    expect((await fd.get(`/stays/${leaving.stayId}/folio/documents`)).body).toEqual([]);

    // Everything else stays locked: the arrival (not in the house), the lists, the search, the calendar, the day, a new booking.
    const locked = {
      'GET /reservations/:id (arrival)': await fd.get(`/reservations/${arriving.reservationId}`),
      'GET /stays/:id/folio (arrival)': await fd.get(`/stays/${arriving.stayId}/folio`),
      'GET /stays/:id/folio/documents (arrival)': await fd.get(`/stays/${arriving.stayId}/folio/documents`),
      'GET /reservations/:id (unknown id)': await fd.get('/reservations/00000000-0000-4000-8000-000000000000'),
      'GET /reservations': await fd.get('/reservations'),
      'GET /reservations?q=': await fd.get(`/reservations?q=${encodeURIComponent('Petrović')}`),
      'GET /calendar': await fd.get('/calendar?from=2026-11-01&to=2026-11-08'),
      // The closed days and their reports (business_day.view); the open day (business_day.status) is step 5.
      'GET /business-days': await fd.get('/business-days?from=2026-11-01&to=2026-11-04'),
      'GET /guests': await fd.get('/guests'),
      'GET /units': await fd.get('/units'),
      'POST /reservations': await fd.post('/reservations', {
        source: 'front_desk',
        holder: { firstName: 'Nova', lastName: 'Rezervacija' },
        stays: [{ unitTypeId: typeId, arrival: '2026-11-05', departure: '2026-11-06', adults: 2, children: 0, ratePlanId: planId }],
      }),
    };
    expect(answers(locked)).toEqual(every(locked, [403, 'licence_suspended']));
    // The same refusal as the guard's, with its details: the screen cannot tell "not in the house" from "locked".
    expect(locked['GET /reservations/:id (arrival)'].body.details).toEqual({ module: 'hotel.core', action: 'reservation.view' });
    expect(await counts()).toEqual(before);

    // Step 1, GET /stays/:id/check-out-preview (stay.check_out): the amount and the open day.
    const preview = await fd.get(`/stays/${leaving.stayId}/check-out-preview`);
    expect(preview.status).toBe(200);
    expect(preview.body.businessDate).toBe('2026-11-02');
    const due = preview.body.balanceMinor as number;
    expect(due).toBeGreaterThan(0);

    // Step 2, POST /stays/:id/folio/payments (folio.pay): amount from the preview, key made by the client.
    const paid = await fd.post(`/stays/${leaving.stayId}/folio/payments`, { method: 'cash', amountMinor: due, key: 'pay-susp-flow-0001' });
    expect(paid.status).toBe(201);
    expect((await counts()).payments).toBe(before.payments + 1);
    expect((await fd.get(`/stays/${leaving.stayId}/check-out-preview`)).body.balanceMinor).toBe(0);
    expect((await fd.get(`/stays/${leaving.stayId}/folio`)).body.payments).toHaveLength(1);

    // Step 3, POST /stays/:id/folio/documents (folio.document), then the /dokumenti/:id page (components/document-view.tsx)
    // reads GET /folio-documents/:id: open while the guest is in the house.
    const receipt = await fd.post(`/stays/${leaving.stayId}/folio/documents`, { kind: 'receipt', key: 'doc-susp-flow-0001' });
    expect(receipt.status).toBe(201);
    const shown = await fd.get(`/folio-documents/${receipt.body.id}`);
    expect([shown.status, shown.body.number]).toEqual([200, receipt.body.number]);
    expect((await fd.get(`/stays/${leaving.stayId}/folio/documents`)).body.map((d: { id: string }) => d.id)).toEqual([receipt.body.id]);

    // Step 4, POST /stays/:id/check-out (stay.check_out) with the version of step 0: no 409 detour any more.
    const out = await fd.post(`/stays/${leaving.stayId}/check-out`, { version: reservation.body.version });
    expect(out.status).toBe(200);
    expect(await stayStatus(leaving.stayId)).toBe('checked_out');
    // Gone from the house, so gone from the reads too (known limit: the screen's re-read after the check-out is 403).
    const after = {
      'GET /reservations/:id': await fd.get(`/reservations/${leaving.reservationId}`),
      'GET /stays/:id/folio': await fd.get(`/stays/${leaving.stayId}/folio`),
      'GET /folio-documents/:id': await fd.get(`/folio-documents/${receipt.body.id}`),
    };
    expect(answers(after)).toEqual(every(after, [403, 'licence_suspended']));

    // Step 5, GET /business-day (business_day.status, owner decision 2026-12-28) is what the web's day screen
    // (app/poslovni-dan/page.tsx) reads before it offers the close: the open day, its blockers and counts, no guest
    // data. Then POST /business-day/close (business_day.close) with that day posts the night of the guest who stays
    // (the line count is the evidence).
    const day = await fd.get('/business-day');
    expect(day.status).toBe(200);
    expect([day.body.day, day.body.blockers]).toEqual([preview.body.businessDate, []]);
    expect(JSON.stringify(day.body)).not.toMatch(/firstName|lastName|email|phone/);
    const linesBefore = (await counts()).lines;
    const closed = await fd.post('/business-day/close', { day: day.body.day });
    expect(closed.status).toBe(200);
    expect(closed.body.alreadyClosed).toBe(false);
    expect((await counts()).lines).toBeGreaterThan(linesBefore);
    expect(await stayStatus(staying.stayId)).toBe('in_house');
    expect((await counts()).reservations).toBe(before.reservations);
  });

  // Was it.skip ("known limit, owner 2026-12-23, no API widening"); the owner's decision of 2026-12-27 opened it.
  // Mutation: drop @InHouseRead from GET /front-desk/board or GET /reservations/:id (403 licence_suspended here).
  it('the front desk finds the in-house stay and its version under a suspension', async () => {
    await fd.reset({ expiry_mode: 'safe_mode' });
    const { typeId, planId, unitIds } = await fd.pricedType('DBL', 1);
    const guest = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
    await suspend();
    const board = await fd.get('/front-desk/board');
    expect(board.status).toBe(200);
    const row = [...board.body.departures, ...board.body.inHouse].find((s: { stayId: string }) => s.stayId === guest.stayId);
    expect(row).toMatchObject({ reservationId: guest.reservationId, version: guest.version });
    expect((await fd.get(`/reservations/${guest.reservationId}`)).body.version).toBe(guest.version);
  });

  // "Gosti u kući": a reservation with one stay in the house and one still to arrive shows only the stay in the house
  // (with its guests and dates) and only its amount; with an active licence both. Mutation: return the service's view
  // unfiltered in ReservationsController.get under licenceInHouseOnly (two stays and the full total come back).
  it('a reservation with a stay in the house and an arrival: under a suspension only the stay in the house is returned', async () => {
    await fd.reset({ expiry_mode: 'safe_mode' });
    const { planId, unitIds } = await fd.pricedType('DBL', 2);
    const booked = await fd.post('/reservations', {
      source: 'front_desk',
      holder: DEFAULT_HOLDER,
      stays: [
        { unitId: unitIds[0], arrival: '2026-11-02', departure: '2026-11-03', adults: 2, children: 0, ratePlanId: planId },
        { unitId: unitIds[1], arrival: '2026-11-05', departure: '2026-11-07', adults: 1, children: 0, ratePlanId: planId },
      ],
    });
    expect(booked.status).toBe(201);
    const id = booked.body.reservationId as string;
    const read = async () => (await fd.get(`/reservations/${id}`)).body as { version: number; totalMinor: number; stays: Array<{ id: string; status: string; arrival: string; totalMinor: number }> };
    const first = (await read()).stays.find((s) => s.arrival === '2026-11-02')!;
    expect((await fd.post(`/stays/${first.id}/check-in`, { version: (await read()).version })).status).toBe(200);
    const open = await read();
    expect(open.stays.map((s) => s.status).sort()).toEqual(['expected', 'in_house']);
    expect(open.totalMinor).toBeGreaterThan(first.totalMinor);

    await suspend();
    const locked = await fd.get(`/reservations/${id}`);
    expect(locked.status).toBe(200);
    expect(locked.body.stays.map((s: { id: string; status: string }) => [s.id, s.status])).toEqual([[first.id, 'in_house']]);
    expect(locked.body.totalMinor).toBe(first.totalMinor);
    expect(JSON.stringify(locked.body)).not.toContain('2026-11-05');
    expect(locked.body.version).toBe(open.version);
  });

  // Of the people on it, the locked view keeps only what the check-out shows: the names (and language) of the holder and
  // of the stay's guests. Checked: the holder's e-mail and phone, the reservation note, and on the stay guests e-mail,
  // phone, note and the e-Turista identity fields (sex, birthDate, citizenship, documentType, documentNumberSet,
  // documentNumberLast4, address). Mutation: return the in-house stays without inHouseViewOf's field cut (holder.email,
  // holder.phone and note come back), or keep any identity or contact field on a stay guest (the key lists differ).
  it('under a suspension GET /reservations/:id leaves out contact data, notes and identity data; with an active licence they are there', async () => {
    await fd.reset({ expiry_mode: 'safe_mode' });
    const { planId, unitIds } = await fd.pricedType('DBL', 1);
    const booked = await fd.post('/reservations', {
      source: 'front_desk',
      holder: { firstName: 'Mila', lastName: 'Milić', email: 'mila@example.com', phone: '+381601234567' },
      note: 'Kasni dolazak, napomena recepcije',
      stays: [{ unitId: unitIds[0], arrival: '2026-11-02', departure: '2026-11-03', adults: 1, children: 0, ratePlanId: planId }],
    });
    expect(booked.status).toBe(201);
    const id = booked.body.reservationId as string;
    const before = (await fd.get(`/reservations/${id}`)).body;
    expect((await fd.post(`/stays/${before.stays[0].id}/check-in`, { version: before.version })).status).toBe(200);
    // Control: with an active licence the session gets them.
    const open = (await fd.get(`/reservations/${id}`)).body;
    expect([open.holder.email, open.holder.phone, open.note]).toEqual(['mila@example.com', '+381601234567', 'Kasni dolazak, napomena recepcije']);
    expect(typeof open.propertyName).toBe('string');

    await suspend();
    const locked = await fd.get(`/reservations/${id}`);
    expect(locked.status).toBe(200);
    expect(Object.keys(locked.body.holder).sort()).toEqual(['firstName', 'id', 'language', 'lastName']);
    expect(locked.body).not.toHaveProperty('note');
    // Mutation: drop propertyName from inHouseViewOf's cut and the in-house view carries it.
    expect(locked.body).not.toHaveProperty('propertyName');
    for (const g of locked.body.stays[0].guests as Array<Record<string, unknown>>) {
      expect(Object.keys(g).sort()).toEqual(['firstName', 'id', 'isPrimary', 'language', 'lastName']);
    }
    const text = JSON.stringify(locked.body);
    for (const secret of ['mila@example.com', '+381601234567', 'Kasni dolazak']) expect([secret, text.includes(secret)]).toEqual([secret, false]);
    expect([locked.body.holder.firstName, locked.body.version]).toEqual(['Mila', open.version]);
  });

  // Who else asks. The role guard runs before the licence guard, so housekeeping never reaches the in-house reads
  // (forbidden_role, as with an active licence) and its own board is licence_suspended. An automation key gets nothing
  // new: the same reads of the same guest are licence_suspended for it.
  // Owner decision D1 (2026-12-28): the open day is for the person at the desk; an automation key gets nothing new under a
  // lock (licence_suspended), while it reads the day with an active licence. mcp-keys.e2e-spec.ts ("a key gets the answers
  // the owner gets") covers the revocation the same way. Mutation: drop the SUSPENDED_SESSION_ONLY check in LicenceGuard
  // (the key's GET /business-day answers 200 under the suspension).
  it('an automation key reads GET /business-day with an active licence, not under a suspension; the session still does', async () => {
    await fd.reset({ expiry_mode: 'safe_mode' });
    const key = await readKey();
    expect((await withKey('/business-day', key)).status).toBe(200); // control: a key outside a lock is unchanged
    await suspend();
    const byKey = await withKey('/business-day', key);
    expect([byKey.status, byKey.body.code]).toEqual([403, 'licence_suspended']);
    expect((await fd.get('/business-day')).status).toBe(200);
  });

  // Mutation: drop the req.apiKey condition in LicenceGuard (the key's three reads answer 200), or open hk.view under a
  // suspension (GET /housekeeping/board answers 200).
  it('housekeeping and an automation key do not get the in-house reads', async () => {
    await fd.reset({ expiry_mode: 'safe_mode', modules: ['hotel.core', 'hotel.folio', 'hotel.housekeeping'] });
    const { typeId, planId, unitIds } = await fd.pricedType('DBL', 1);
    const guest = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
    const key = await readKey();
    // Control: with an active licence the key reads the guest and housekeeping its board.
    expect((await withKey(`/reservations/${guest.reservationId}`, key)).status).toBe(200);
    expect((await fd.get('/housekeeping/board', fd.housekeeping)).status).toBe(200);
    await suspend();

    const housekeeping = {
      'GET /front-desk/board': await fd.get('/front-desk/board', fd.housekeeping),
      'GET /reservations/:id': await fd.get(`/reservations/${guest.reservationId}`, fd.housekeeping),
      'GET /stays/:id/folio': await fd.get(`/stays/${guest.stayId}/folio`, fd.housekeeping),
    };
    expect(answers(housekeeping)).toEqual(every(housekeeping, [403, 'forbidden_role']));
    expect(answer(await fd.get('/housekeeping/board', fd.housekeeping))).toEqual([403, 'licence_suspended']);

    const byKey = {
      'GET /front-desk/board': await withKey('/front-desk/board', key),
      'GET /reservations/:id': await withKey(`/reservations/${guest.reservationId}`, key),
      'GET /stays/:id/folio': await withKey(`/stays/${guest.stayId}/folio`, key),
    };
    expect(answers(byKey)).toEqual(every(byKey, [403, 'licence_suspended']));
    // The receptionist's session reads the same guest: the refusals above are who asks, not the guest.
    expect((await fd.get(`/reservations/${guest.reservationId}`)).status).toBe(200);
  });
});
