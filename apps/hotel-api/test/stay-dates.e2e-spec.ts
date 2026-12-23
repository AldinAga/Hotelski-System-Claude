import { randomUUID } from 'node:crypto';
import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

// Changing the dates of a stay (GET /stays/:id/change-dates-preview, POST /stays/:id/change-dates).
// Every expectation is read from the database (stay_night, inventory_day, reservation, audit_log), not from the
// answer of the endpoint under test. The business day of the fixtures is 2026-11-02; a night costs 1_000_000.

describe('change the dates of a stay (e2e)', () => {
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

  const inHouse = (arrival: string, departure: string, unit = 0) => fd.inHouse({ typeId, planId, unitId: unitIds[unit] }, arrival, departure);
  const expected = (arrival: string, departure: string, unit = 0) => fd.bookStay({ typeId, planId, unitId: unitIds[unit] }, arrival, departure);
  const change = (stayId: string, body: object, cookie?: string) => fd.post(`/stays/${stayId}/change-dates`, body, cookie);
  const preview = (stayId: string, query: string, cookie?: string) => fd.get(`/stays/${stayId}/change-dates-preview?${query}`, cookie);
  const sold = async (day: string) =>
    (await fd.sql<{ sold: number }>(`SELECT sold FROM inventory_day WHERE scope_id = $1 AND day = $2`, [typeId, day]))[0]?.sold;
  const reservationVersion = async (stayId: string) =>
    (await fd.sql<{ version: number }>(`SELECT r.version FROM reservation r JOIN stay s ON s.reservation_id = r.id WHERE s.id = $1`, [stayId]))[0].version;
  const auditCount = async () =>
    (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'stay.change_dates'`))[0].n;
  /** Everything a change may touch, for "nothing changed" checks. */
  const snapshot = async (stayId: string) => ({
    stay: await fd.sql(`SELECT * FROM stay WHERE id = $1`, [stayId]),
    nights: await fd.stayNights(stayId),
    ledger: await fd.sql(`SELECT day::text AS day, sold, blocked FROM inventory_day WHERE scope_id = $1 ORDER BY day`, [typeId]),
    version: await reservationVersion(stayId),
    audits: await auditCount(),
  });
  /** The state after an evening close: `closed` closed (clock unchanged), `open` the open business day. */
  async function businessDays(closed: string, open: string) {
    await fd.sql(`UPDATE business_day SET status = 'closed', closed_at = now(), close_mode = 'manual', report = '{}' WHERE day = $1`, [closed]);
    await fd.sql(`INSERT INTO business_day (property_id, day, status, opened_at) SELECT id, $1::date, 'open', now() FROM property`, [open]);
  }

  it('extending an in-house stay by 2 nights: two new nights at the price list, sold + 1 for them, version + 1, audit with old and new departure', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    expect([await sold('2026-11-04'), await sold('2026-11-05')]).toEqual([undefined, undefined]);
    const res = await change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-06', version: s.version });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ stayId: s.stayId, arrival: '2026-11-02', departure: '2026-11-06', version: s.version + 1, deltaMinor: 2_000_000 });
    expect(await fd.stayNights(s.stayId)).toEqual(
      ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'].map((day) => ({ day, priceMinor: 1_000_000 })),
    );
    expect(await Promise.all(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'].map(sold))).toEqual([1, 1, 1, 1]);
    expect(await sold('2026-11-06')).toBeUndefined();
    expect(await fd.sql(`SELECT arrival::text AS a, departure::text AS d, status FROM stay WHERE id = $1`, [s.stayId])).toEqual([
      { a: '2026-11-02', d: '2026-11-06', status: 'in_house' },
    ]);
    expect(await reservationVersion(s.stayId)).toBe(s.version + 1);
    const audit = await fd.sql<{ before: Record<string, unknown>; after: Record<string, unknown> }>(
      `SELECT before, after FROM audit_log WHERE action = 'stay.change_dates' AND entity_id = $1`,
      [s.stayId],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].before).toMatchObject({ departure: '2026-11-04' });
    expect(audit[0].after).toMatchObject({ departure: '2026-11-06', deltaMinor: 2_000_000 });
  });

  it('the nights already agreed keep their price: the price list changed after booking, old nights untouched, new ones at the new price', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    const priced = await fd.put(`/rate-plans/${planId}/days`, {
      scope: { kind: 'unit_type', id: typeId },
      from: '2026-11-04',
      to: '2026-11-10',
      priceMinor: 2_500_000,
    });
    expect(priced.status).toBe(200);
    const res = await change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-05', version: s.version });
    expect(res.status).toBe(200);
    expect(await fd.stayNights(s.stayId)).toEqual([
      { day: '2026-11-02', priceMinor: 1_000_000 },
      { day: '2026-11-03', priceMinor: 1_000_000 },
      { day: '2026-11-04', priceMinor: 2_500_000 },
    ]);
    expect(res.body.deltaMinor).toBe(2_500_000);
  });

  it.each([
    ['price_missing', `DELETE FROM rate_day WHERE scope_id = $1 AND day >= '2026-11-04'`],
    ['closed', `UPDATE rate_day SET closed = true WHERE scope_id = $1 AND day = '2026-11-04'`],
  ])('extending onto a night that cannot be sold (%s): 422 and sold, stay_night and version stay as they were', async (code, statement) => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    await fd.sql(statement, [typeId]);
    const before = await snapshot(s.stayId);
    const res = await change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-05', version: s.version });
    expect([res.status, res.body.code]).toEqual([422, code]);
    expect(await snapshot(s.stayId)).toEqual(before);
  });

  it('extending when the type is sold out that night: 409 no_availability and nothing changes', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    await fd.sql(
      `INSERT INTO inventory_day (property_id, scope_kind, scope_id, day, total, sold, blocked)
       SELECT property_id, 'unit_type', id, '2026-11-04', 2, 2, 0 FROM unit_type WHERE id = $1`,
      [typeId],
    );
    const before = await snapshot(s.stayId);
    const res = await change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-05', version: s.version });
    expect([res.status, res.body.code, res.body.details]).toEqual([409, 'no_availability', { day: '2026-11-04' }]);
    expect(await snapshot(s.stayId)).toEqual(before);
  });

  it('extending into the next stay of the same unit: 409 unit_taken; into a block of the unit: 409 unit_blocked with the block', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    const next = await expected('2026-11-04', '2026-11-06');
    const before = await snapshot(s.stayId);
    const taken = await change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-05', version: s.version });
    expect([taken.status, taken.body.code]).toEqual([409, 'unit_taken']);
    expect(await snapshot(s.stayId)).toEqual(before);
    // Free the unit again, then block it on the night the stay would take.
    await fd.sql(`UPDATE stay SET status = 'cancelled' WHERE id = $1`, [next.stayId]);
    const block = await fd.post(`/units/${unitIds[0]}/blocks`, { from: '2026-11-04', to: '2026-11-05', reason: 'maintenance' }, fd.manager);
    expect(block.status).toBe(201);
    const afterBlock = await snapshot(s.stayId); // the block itself moved the ledger's blocked column
    const blocked = await change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-05', version: s.version });
    expect([blocked.status, blocked.body.code]).toEqual([409, 'unit_blocked']);
    expect(blocked.body.details).toMatchObject({ unitId: unitIds[0], blockId: block.body.id });
    expect(await snapshot(s.stayId)).toEqual(afterBlock);
  });

  it('shortening: the nights from the new departure disappear and sold goes down for them; below a posted night it is 409 nights_already_posted and nothing changes', async () => {
    const s = await inHouse('2026-11-02', '2026-11-05');
    const res = await change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-03', version: s.version });
    expect(res.status).toBe(200);
    expect(res.body.deltaMinor).toBe(-2_000_000);
    expect(await fd.stayNights(s.stayId)).toEqual([{ day: '2026-11-02', priceMinor: 1_000_000 }]);
    expect([await sold('2026-11-02'), await sold('2026-11-03'), await sold('2026-11-04')]).toEqual([1, 0, 0]);

    const p = await inHouse('2026-11-02', '2026-11-05', 1);
    await fd.sql(
      `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type)
       SELECT f.property_id, f.id, 'accommodation', 'Smeštaj', 1000000, 2000, '2026-11-02', '2026-11-03', 'night_audit'
         FROM folio f WHERE f.stay_id = $1`,
      [p.stayId],
    );
    const before = await snapshot(p.stayId);
    const refused = await change(p.stayId, { arrival: '2026-11-02', departure: '2026-11-03', version: p.version });
    expect([refused.status, refused.body.code]).toEqual([409, 'nights_already_posted']);
    expect(refused.body.details).toMatchObject({ nights: ['2026-11-03'] });
    expect(await snapshot(p.stayId)).toEqual(before);
    // Only the unposted night 2026-11-04 goes: allowed.
    const ok = await change(p.stayId, { arrival: '2026-11-02', departure: '2026-11-04', version: p.version });
    expect(ok.status).toBe(200);
    expect((await fd.stayNights(p.stayId)).map((n) => n.day)).toEqual(['2026-11-02', '2026-11-03']);
  });

  it('in house: a departure on the business day is allowed, the day before it is 422 departure_before_business_date', async () => {
    const s = await inHouse('2026-11-02', '2026-11-06');
    await businessDays('2026-11-02', '2026-11-04');
    const before = await snapshot(s.stayId);
    const early = await change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-03', version: s.version });
    expect([early.status, early.body.code]).toEqual([422, 'departure_before_business_date']);
    expect(await snapshot(s.stayId)).toEqual(before);
    const same = await change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-04', version: s.version });
    expect(same.status).toBe(200);
    expect((await fd.stayNights(s.stayId)).map((n) => n.day)).toEqual(['2026-11-02', '2026-11-03']);
    expect([await sold('2026-11-04'), await sold('2026-11-05')]).toEqual([0, 0]);
  });

  it('an expected stay moved by two days: sold moves from the old nights to the new ones, new prices, the old stay_night rows are gone', async () => {
    const b = await expected('2026-11-03', '2026-11-05');
    await fd.sql(`UPDATE rate_day SET price_minor = 2000000 WHERE scope_id = $1 AND day >= '2026-11-05'`, [typeId]);
    const res = await change(b.stayId, { arrival: '2026-11-05', departure: '2026-11-07', version: b.version });
    expect(res.status).toBe(200);
    expect(res.body.deltaMinor).toBe(2_000_000); // two new nights at 2_000_000 minus two old ones at 1_000_000
    expect(await fd.stayNights(b.stayId)).toEqual([
      { day: '2026-11-05', priceMinor: 2_000_000 },
      { day: '2026-11-06', priceMinor: 2_000_000 },
    ]);
    expect(await Promise.all(['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'].map(sold))).toEqual([0, 0, 1, 1]);
    expect(await fd.sql(`SELECT arrival::text AS a, departure::text AS d FROM stay WHERE id = $1`, [b.stayId])).toEqual([
      { a: '2026-11-05', d: '2026-11-07' },
    ]);
  });

  it('an expected stay whose arrival is moved to the business day can check in that day (before the change: 409 check_in_wrong_day)', async () => {
    const b = await expected('2026-11-03', '2026-11-05');
    const early = await fd.post(`/stays/${b.stayId}/check-in`, { version: b.version });
    expect([early.status, early.body.code]).toEqual([409, 'check_in_wrong_day']);
    const res = await change(b.stayId, { arrival: '2026-11-02', departure: '2026-11-05', version: b.version });
    expect(res.status).toBe(200);
    const checkIn = await fd.post(`/stays/${b.stayId}/check-in`, { version: res.body.version });
    expect(checkIn.status).toBe(200);
    expect(await fd.sql(`SELECT status FROM stay WHERE id = $1`, [b.stayId])).toEqual([{ status: 'in_house' }]);
  });

  it('in house the arrival cannot change (422 arrival_change_in_house); an expected arrival before the business day is 422 arrival_before_business_date', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    const b = await expected('2026-11-03', '2026-11-04', 1);
    const beforeS = await snapshot(s.stayId);
    const beforeB = await snapshot(b.stayId);
    const a = await change(s.stayId, { arrival: '2026-11-03', departure: '2026-11-04', version: s.version });
    expect([a.status, a.body.code]).toEqual([422, 'arrival_change_in_house']);
    const c = await change(b.stayId, { arrival: '2026-11-01', departure: '2026-11-04', version: b.version });
    expect([c.status, c.body.code]).toEqual([422, 'arrival_before_business_date']);
    expect(await snapshot(s.stayId)).toEqual(beforeS);
    expect(await snapshot(b.stayId)).toEqual(beforeB);
  });

  it('the sum of sold per type and day equals the count of stay_night per type and day after a series of changes', async () => {
    const a = await inHouse('2026-11-02', '2026-11-04');
    const b = await expected('2026-11-03', '2026-11-05', 1);
    const steps: Array<[string, object]> = [
      [a.stayId, { arrival: '2026-11-02', departure: '2026-11-06', version: a.version }],
      [b.stayId, { arrival: '2026-11-05', departure: '2026-11-07', version: b.version }],
    ];
    const first = await change(steps[0][0], steps[0][1]);
    const second = await change(steps[1][0], steps[1][1]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const third = await change(a.stayId, { arrival: '2026-11-02', departure: '2026-11-05', version: first.body.version });
    const fourth = await change(b.stayId, { arrival: '2026-11-04', departure: '2026-11-06', version: second.body.version });
    const fifth = await change(a.stayId, { arrival: '2026-11-02', departure: '2026-11-03', version: third.body.version });
    expect([third.status, fourth.status, fifth.status]).toEqual([200, 200, 200]);
    const ledger = await fd.sql<{ day: string; sold: number }>(
      `SELECT day::text AS day, sold FROM inventory_day WHERE scope_kind = 'unit_type' AND scope_id = $1 AND sold > 0 ORDER BY day`,
      [typeId],
    );
    const nights = await fd.sql<{ day: string; sold: number }>(
      `SELECT n.day::text AS day, count(*)::int AS sold FROM stay_night n JOIN stay s ON s.id = n.stay_id
        WHERE s.unit_type_id = $1 AND s.status IN ('expected', 'in_house') GROUP BY n.day ORDER BY n.day`,
      [typeId],
    );
    expect(nights.length).toBeGreaterThan(0);
    expect(ledger).toEqual(nights);
  });

  // The long-stay discount follows the length of the WHOLE stay, as when booking (quoteStay); the nights already
  // agreed keep their price. Mutation: price each added run on its own (the old code) and the added nights of the
  // first two cases come out at 1_000_000 instead of the discounted price; ignoring the whole length in the
  // 6-night case is covered by the third case staying undiscounted.
  it.each([
    ['7', '2026-11-10', '2026-11-15', '2026-11-17', 5, 900_000], // 5 -> 7 nights: 10% on the two added nights
    ['30', '2026-11-10', '2026-12-08', '2026-12-10', 28, 800_000], // 28 -> 30 nights: 20% on the two added nights
  ])('extending past the %s-night threshold prices the added nights by the whole stay; the agreed nights keep their price', async (_t, arrival, departure, newDeparture, oldCount, discounted) => {
    const b = await expected(arrival, departure);
    await fd.sql(`UPDATE rate_plan SET discount_7_pct = 10, discount_30_pct = 20 WHERE id = $1`, [planId]);
    const res = await change(b.stayId, { arrival, departure: newDeparture, version: b.version });
    expect(res.status).toBe(200);
    const nights = await fd.stayNights(b.stayId);
    expect(nights).toHaveLength(oldCount + 2);
    expect(nights.slice(0, oldCount).every((n) => n.priceMinor === 1_000_000)).toBe(true);
    expect(nights.slice(oldCount).map((n) => n.priceMinor)).toEqual([discounted, discounted]);
    expect(res.body.deltaMinor).toBe(2 * discounted);
  });

  it('extending to a stay below the threshold (5 -> 6 nights) adds a night at the plain price', async () => {
    const b = await expected('2026-11-10', '2026-11-15');
    await fd.sql(`UPDATE rate_plan SET discount_7_pct = 10, discount_30_pct = 20 WHERE id = $1`, [planId]);
    const res = await change(b.stayId, { arrival: '2026-11-10', departure: '2026-11-16', version: b.version });
    expect(res.status).toBe(200);
    expect((await fd.stayNights(b.stayId)).map((n) => n.priceMinor)).toEqual(Array(6).fill(1_000_000));
  });

  it('the preview shows what the change then does, and writes nothing', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    const before = await snapshot(s.stayId);
    const extend = await preview(s.stayId, 'arrival=2026-11-02&departure=2026-11-06');
    expect(extend.status).toBe(200);
    expect(extend.body).toEqual({
      businessDate: '2026-11-02',
      current: { arrival: '2026-11-02', departure: '2026-11-04' },
      proposed: { arrival: '2026-11-02', departure: '2026-11-06' },
      nightsToAdd: [
        { night: '2026-11-04', priceMinor: 1_000_000 },
        { night: '2026-11-05', priceMinor: 1_000_000 },
      ],
      nightsToRemove: [],
      postedNights: [],
      deltaMinor: 2_000_000,
    });
    const shorten = await preview(s.stayId, 'departure=2026-11-03');
    expect(shorten.body).toMatchObject({
      proposed: { arrival: '2026-11-02', departure: '2026-11-03' },
      nightsToAdd: [],
      nightsToRemove: ['2026-11-03'],
      postedNights: [],
      deltaMinor: -1_000_000,
    });
    expect(await snapshot(s.stayId)).toEqual(before);

    const done = await change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-06', version: s.version });
    expect(done.body.deltaMinor).toBe(extend.body.deltaMinor);
    expect((await fd.stayNights(s.stayId)).slice(2)).toEqual(extend.body.nightsToAdd.map((n: { night: string; priceMinor: number }) => ({ day: n.night, priceMinor: n.priceMinor })));
  });

  it('stays that cannot be edited: checked_out, cancelled and no_show are 409 stay_not_editable; an unconfirmed reservation 409 reservation_not_editable; a stale version 409 version_conflict', async () => {
    const big = await fd.pricedType('BIG', 4);
    const body = (version: number) => ({ arrival: '2026-11-02', departure: '2026-11-04', version });
    for (const [i, status] of (['checked_out', 'cancelled', 'no_show'] as const).entries()) {
      const b = await fd.bookStay({ typeId: big.typeId, planId: big.planId, unitId: big.unitIds[i] }, '2026-11-02', '2026-11-03');
      await fd.sql(`UPDATE stay SET status = $2 WHERE id = $1`, [b.stayId, status]);
      const res = await change(b.stayId, body(b.version));
      expect([status, res.status, res.body.code]).toEqual([status, 409, 'stay_not_editable']);
    }
    const r = await fd.bookStay({ typeId: big.typeId, planId: big.planId, unitId: big.unitIds[3] }, '2026-11-02', '2026-11-03');
    await fd.sql(`UPDATE reservation SET status = 'requested' WHERE id = $1`, [r.reservationId]);
    const requested = await change(r.stayId, body(r.version));
    expect([requested.status, requested.body.code]).toEqual([409, 'reservation_not_editable']);

    const s = await inHouse('2026-11-02', '2026-11-04');
    const stale = await change(s.stayId, body(s.version + 1));
    expect([stale.status, stale.body.code]).toEqual([409, 'version_conflict']);
  });

  it('two stays extended into the same unit at once: exactly one succeeds, the other is 409 unit_taken or no_availability', async () => {
    const a = await inHouse('2026-11-02', '2026-11-03');
    const b = await expected('2026-11-05', '2026-11-06');
    const results = await fd.raceUnderHeldDay(2, () => [
      change(a.stayId, { arrival: '2026-11-02', departure: '2026-11-05', version: a.version }),
      change(b.stayId, { arrival: '2026-11-04', departure: '2026-11-06', version: b.version }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(['unit_taken', 'no_availability']).toContain(loser.body.code);
    const overlap = await fd.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM stay x JOIN stay y ON x.unit_id = y.unit_id AND x.id < y.id
        WHERE x.status IN ('expected','in_house') AND y.status IN ('expected','in_house')
          AND daterange(x.arrival, x.departure) && daterange(y.arrival, y.departure)`,
    );
    expect(overlap[0].n).toBe(0);
  });

  it('an extension racing a check-out of the same stay: exactly one outcome, the other is 409 version_conflict or stay_not_editable', async () => {
    const s = await inHouse('2026-11-02', '2026-11-03');
    await fd.post(`/stays/${s.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: 'pay-dates-0001' });
    const [ext, out] = await fd.raceUnderHeldDay(2, () => [
      change(s.stayId, { arrival: '2026-11-02', departure: '2026-11-05', version: s.version }),
      fd.post(`/stays/${s.stayId}/check-out`, { version: s.version }),
    ]);
    expect([ext.status, out.status].sort()).toEqual([200, 409]);
    const loser = ext.status === 409 ? ext : out;
    expect(['version_conflict', 'stay_not_editable']).toContain(loser.body.code);
    const [row] = await fd.sql<{ status: string; departure: string }>(`SELECT status, departure::text AS departure FROM stay WHERE id = $1`, [s.stayId]);
    expect(row).toEqual(ext.status === 200 ? { status: 'in_house', departure: '2026-11-05' } : { status: 'checked_out', departure: '2026-11-03' });
    // sold agrees with the nights that remain
    const nights = await fd.stayNights(s.stayId);
    expect(await Promise.all(nights.map((n) => sold(n.day)))).toEqual(nights.map(() => 1));
  });

  it('housekeeping is 403 forbidden_role on both; safe mode is 403 safe_mode_blocked on both; without hotel.core 403 module_not_licensed', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    const body = { arrival: '2026-11-02', departure: '2026-11-05', version: s.version };
    const role = [
      await preview(s.stayId, 'departure=2026-11-05', fd.housekeeping),
      await change(s.stayId, body, fd.housekeeping),
    ];
    expect(role.map((r) => [r.status, r.body.code])).toEqual([
      [403, 'forbidden_role'],
      [403, 'forbidden_role'],
    ]);
    const before = await snapshot(s.stayId);

    fd.shiftLicence(400 * DAY_MS);
    const safe = [await preview(s.stayId, 'departure=2026-11-05'), await change(s.stayId, body)];
    expect(safe.map((r) => [r.status, r.body.code])).toEqual([
      [403, 'safe_mode_blocked'],
      [403, 'safe_mode_blocked'],
    ]);
    fd.shiftLicence(0);
    expect(await snapshot(s.stayId)).toEqual(before);

    await fd.reset({ modules: ['hotel.folio'] });
    const unlicensed = [await preview(randomUUID(), 'departure=2026-11-05'), await change(randomUUID(), body)];
    expect(unlicensed.map((r) => [r.status, r.body.code])).toEqual([
      [403, 'module_not_licensed'],
      [403, 'module_not_licensed'],
    ]);
  });

  it("another property's stay is 404 stay_not_found on both calls and its rows stay as they were", async () => {
    await fd.withForeignProperty(async (f) => {
      const read = async () => ({
        stay: await fd.sql(`SELECT * FROM stay WHERE id = $1`, [f.stayId]),
        nights: await fd.stayNights(f.stayId),
        ledger: await fd.sql(`SELECT * FROM inventory_day WHERE property_id = $1 ORDER BY day`, [f.propertyId]),
        reservation: await fd.sql(`SELECT * FROM reservation WHERE id = $1`, [f.reservationId]),
        audits: await fd.sql(`SELECT count(*)::int AS n FROM audit_log WHERE property_id = $1`, [f.propertyId]),
      });
      const before = await read();
      expect(before.nights).toHaveLength(2);
      const answers = [
        await preview(f.stayId, 'arrival=2026-11-02&departure=2026-11-06'),
        await change(f.stayId, { arrival: '2026-11-02', departure: '2026-11-06', version: f.version }),
        await change(f.stayId, { arrival: '2026-11-02', departure: '2026-11-03', version: f.version }),
      ];
      expect(answers.map((r) => [r.status, r.body.code])).toEqual([
        [404, 'stay_not_found'],
        [404, 'stay_not_found'],
        [404, 'stay_not_found'],
      ]);
      expect(await read()).toEqual(before);
    });
  });
});
