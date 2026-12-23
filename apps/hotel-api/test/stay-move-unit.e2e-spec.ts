import { randomUUID } from 'node:crypto';
import { DAY_MS, NOW, startFrontDesk, type FrontDesk } from './front-desk';

// Moving an in-house guest to another unit of the same type (POST /stays/:id/move-unit).
// Every expectation is read from the database (stay, stay_unit_move, inventory_day, unit, housekeeping_task,
// audit_log), not from the answer of the endpoint under test. The business day of the fixtures is 2026-11-02.
//
// Mutations this file is written to catch (each one must fail the named test; none has been run, CI is the check):
//   (a) remove the unit type check in StayUnitMoveService          -> 'another type: ...'
//   (b) remove the onUnitVacated call                              -> 'with hotel.housekeeping: ...'
//   (c) check the block over the whole stay, not [businessDate, departure) -> 'a block in the nights already slept: ...'
//   (d) remove property_id from the unit lookup                    -> "another property's unit ..." (answers 422, not 404)
//   (e) remove property_id from the stay lookup                    -> "another property's stay ..."
//   (f) remove @LicensedAction, or give it an action that safe mode allows (stay.check_out)
//                                                                  -> 'safe mode and hard_lock block the move: ...'
//   (g) give @LicensedAction another module (hotel.folio)          -> 'without hotel.core: ...'
//   (h) drop @Roles('owner', 'manager', 'receptionist')            -> 'housekeeping is 403 forbidden_role'

const WITH_HOUSEKEEPING = { modules: ['hotel.core', 'hotel.folio', 'hotel.housekeeping'] };

describe('move an in-house guest to another unit (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];
  let payments = 0;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  async function setUp(licence?: Parameters<FrontDesk['reset']>[0]): Promise<void> {
    await fd.reset(licence);
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 4));
  }
  beforeEach(() => setUp());

  const inHouse = (arrival: string, departure: string, unit = 0) => fd.inHouse({ typeId, planId, unitId: unitIds[unit] }, arrival, departure);
  const move = (stayId: string, body: object, cookie?: string) => fd.post(`/stays/${stayId}/move-unit`, body, cookie);
  const stayUnit = async (stayId: string) => (await fd.sql<{ unit_id: string }>(`SELECT unit_id FROM stay WHERE id = $1`, [stayId]))[0].unit_id;
  const moves = (stayId: string) =>
    fd.sql<{ from_unit_id: string; to_unit_id: string; effective_day: string; reason: string | null; moved_by: string | null }>(
      `SELECT from_unit_id, to_unit_id, effective_day::text AS effective_day, reason, moved_by FROM stay_unit_move
        WHERE stay_id = $1 ORDER BY moved_at, id`,
      [stayId],
    );
  const reservationVersion = async (stayId: string) =>
    (await fd.sql<{ version: number }>(`SELECT r.version FROM reservation r JOIN stay s ON s.reservation_id = r.id WHERE s.id = $1`, [stayId]))[0].version;
  const cleanliness = async (unitId: string) => (await fd.sql<{ cleanliness: string }>(`SELECT cleanliness FROM unit WHERE id = $1`, [unitId]))[0].cleanliness;
  const tasks = () =>
    fd.sql<{ unit_id: string; stay_id: string | null; kind: string; status: string }>(
      `SELECT unit_id, stay_id, kind, status FROM housekeeping_task ORDER BY kind, unit_id`,
    );
  /** Everything a move may touch, for "nothing changed" checks. */
  const snapshot = async (stayId: string) => ({
    stay: await fd.sql(`SELECT * FROM stay WHERE id = $1`, [stayId]),
    moves: await fd.sql(`SELECT * FROM stay_unit_move ORDER BY id`),
    ledger: await fd.sql(`SELECT day::text AS day, sold, blocked FROM inventory_day WHERE scope_id = $1 ORDER BY day`, [typeId]),
    version: await reservationVersion(stayId),
    audits: (await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'stay.move_unit'`))[0].n,
    units: await fd.sql(`SELECT id, cleanliness FROM unit ORDER BY id`),
    tasks: await fd.sql(`SELECT * FROM housekeeping_task ORDER BY id`),
  });
  /** The state after an evening close: `closed` closed, `open` the open business day. */
  async function businessDays(closed: string, open: string) {
    await fd.sql(`UPDATE business_day SET status = 'closed', closed_at = now(), close_mode = 'manual', report = '{}' WHERE day = $1`, [closed]);
    await fd.sql(`INSERT INTO business_day (property_id, day, status, opened_at) SELECT id, $1::date, 'open', now() FROM property`, [open]);
  }
  const block = (unitId: string, from: string, to: string) =>
    fd.sql(
      `INSERT INTO unit_block (property_id, unit_id, period, reason, created_by)
       SELECT property_id, id, daterange($2::date, $3::date, '[)'), 'maintenance', $4 FROM unit WHERE id = $1`,
      [unitId, from, to, fd.managerId],
    );

  it('the move: stay.unit_id is the new unit, one stay_unit_move row (from, to, effective_day = business day, reason, who), version + 1, audit stay.move_unit', async () => {
    const s = await inHouse('2026-11-02', '2026-11-05');
    expect(await moves(s.stayId)).toEqual([]);
    const res = await move(s.stayId, { unitId: unitIds[1], version: s.version, reason: 'Buka u sobi' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      stayId: s.stayId,
      fromUnitId: unitIds[0],
      toUnitId: unitIds[1],
      effectiveDay: '2026-11-02',
      version: s.version + 1,
      targetCleanliness: 'clean',
    });
    expect(await stayUnit(s.stayId)).toBe(unitIds[1]);
    const rows = await moves(s.stayId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ from_unit_id: unitIds[0], to_unit_id: unitIds[1], effective_day: '2026-11-02', reason: 'Buka u sobi' });
    expect(rows[0].moved_by).not.toBeNull();
    expect(await reservationVersion(s.stayId)).toBe(s.version + 1);
    const audit = await fd.sql<{ before: Record<string, unknown>; after: Record<string, unknown> }>(
      `SELECT before, after FROM audit_log WHERE action = 'stay.move_unit' AND entity_id = $1`,
      [s.stayId],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].before).toMatchObject({ unitId: unitIds[0] });
    expect(audit[0].after).toMatchObject({ unitId: unitIds[1], effectiveDay: '2026-11-02', reason: 'Buka u sobi' });
  });

  it('inventory_day is the same after the move (same type), and the reservation shows the new unit (what the POS in-house search reads)', async () => {
    const s = await inHouse('2026-11-02', '2026-11-05');
    const ledger = () => fd.sql(`SELECT day::text AS day, total, sold, blocked FROM inventory_day WHERE scope_id = $1 ORDER BY day`, [typeId]);
    const before = await ledger();
    expect(before.length).toBeGreaterThan(0);
    expect((await move(s.stayId, { unitId: unitIds[1], version: s.version })).status).toBe(200);
    expect(await ledger()).toEqual(before);
    const reservation = await fd.get(`/reservations/${s.reservationId}`);
    expect(reservation.status).toBe(200);
    expect(reservation.body.stays.map((x: { unitId: string }) => x.unitId)).toEqual([unitIds[1]]);
  });

  it('another type: 422 unit_type_mismatch, stay.unit_id and stay_unit_move as they were', async () => {
    const big = await fd.pricedType('BIG', 1);
    const s = await inHouse('2026-11-02', '2026-11-04');
    const before = await snapshot(s.stayId);
    const res = await move(s.stayId, { unitId: big.unitIds[0], version: s.version });
    expect([res.status, res.body.code]).toEqual([422, 'unit_type_mismatch']);
    expect(await snapshot(s.stayId)).toEqual(before);
  });

  it('the same unit is 422 unit_unchanged, an inactive one 409 unit_inactive, a missing one 404 unit_not_found; nothing changes', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    await fd.sql(`UPDATE unit SET active = false WHERE id = $1`, [unitIds[2]]);
    const before = await snapshot(s.stayId);
    const answers = [
      await move(s.stayId, { unitId: unitIds[0], version: s.version }),
      await move(s.stayId, { unitId: unitIds[2], version: s.version }),
      await move(s.stayId, { unitId: randomUUID(), version: s.version }),
    ];
    expect(answers.map((r) => [r.status, r.body.code])).toEqual([
      [422, 'unit_unchanged'],
      [409, 'unit_inactive'],
      [404, 'unit_not_found'],
    ]);
    expect(await snapshot(s.stayId)).toEqual(before);
  });

  it('the target is taken by another stay in the house: 409 unit_taken and nothing changes', async () => {
    const a = await inHouse('2026-11-02', '2026-11-05', 0);
    await inHouse('2026-11-02', '2026-11-05', 1);
    const before = await snapshot(a.stayId);
    const res = await move(a.stayId, { unitId: unitIds[1], version: a.version });
    expect([res.status, res.body.code]).toEqual([409, 'unit_taken']);
    expect(await snapshot(a.stayId)).toEqual(before);
  });

  it('a block in the nights already slept does not stop the move; a block in the nights that remain is 409 unit_blocked', async () => {
    const past = await inHouse('2026-11-02', '2026-11-06', 0);
    const future = await inHouse('2026-11-02', '2026-11-06', 1);
    await block(unitIds[2], '2026-11-02', '2026-11-04'); // nights 02 and 03: over by the time of the move
    await block(unitIds[3], '2026-11-05', '2026-11-06'); // night 05: still ahead
    await businessDays('2026-11-02', '2026-11-04');

    const beforeFuture = await snapshot(future.stayId);
    const refused = await move(future.stayId, { unitId: unitIds[3], version: future.version });
    expect([refused.status, refused.body.code]).toEqual([409, 'unit_blocked']);
    expect(refused.body.details).toMatchObject({ unitId: unitIds[3] });
    expect(await snapshot(future.stayId)).toEqual(beforeFuture);

    const ok = await move(past.stayId, { unitId: unitIds[2], version: past.version });
    expect(ok.status).toBe(200);
    expect(ok.body.effectiveDay).toBe('2026-11-04');
    expect(await stayUnit(past.stayId)).toBe(unitIds[2]);
    expect((await moves(past.stayId)).map((m) => m.effective_day)).toEqual(['2026-11-04']);
  });

  it('a stay that is only expected is 409 stay_not_in_house; assign-unit on a stay in the house is 409 stay_in_house_use_move; assign-unit on an expected one is still 200', async () => {
    const expected = await fd.bookStay({ typeId, planId }, '2026-11-03', '2026-11-05');
    const house = await inHouse('2026-11-02', '2026-11-04');
    const beforeExpected = await snapshot(expected.stayId);
    const beforeHouse = await snapshot(house.stayId);

    const notInHouse = await move(expected.stayId, { unitId: unitIds[1], version: expected.version });
    expect([notInHouse.status, notInHouse.body.code]).toEqual([409, 'stay_not_in_house']);
    const useMove = await fd.post(`/stays/${house.stayId}/assign-unit`, { unitId: unitIds[1], version: house.version });
    expect([useMove.status, useMove.body.code]).toEqual([409, 'stay_in_house_use_move']);
    expect(await snapshot(expected.stayId)).toEqual(beforeExpected);
    expect(await snapshot(house.stayId)).toEqual(beforeHouse);

    const assigned = await fd.post(`/stays/${expected.stayId}/assign-unit`, { unitId: unitIds[1], version: expected.version });
    expect(assigned.status).toBe(200);
    expect(await stayUnit(expected.stayId)).toBe(unitIds[1]);
  });

  it('with hotel.housekeeping: the old unit is dirty with exactly one open manual task of the stay; check-out later makes a checkout task for the new unit, so both exist', async () => {
    await setUp(WITH_HOUSEKEEPING);
    const s = await inHouse('2026-11-02', '2026-11-03');
    expect(await tasks()).toEqual([]);
    const res = await move(s.stayId, { unitId: unitIds[1], version: s.version });
    expect(res.status).toBe(200);
    expect(await cleanliness(unitIds[0])).toBe('dirty');
    expect(await cleanliness(unitIds[1])).toBe('clean');
    expect(await tasks()).toEqual([{ unit_id: unitIds[0], stay_id: s.stayId, kind: 'manual', status: 'open' }]);

    payments += 1;
    const paid = await fd.post(`/stays/${s.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: `mv-pay-${String(payments).padStart(5, '0')}` });
    expect(paid.status).toBe(201);
    const out = await fd.post(`/stays/${s.stayId}/check-out`, { version: res.body.version });
    expect(out.status).toBe(200);
    expect(await tasks()).toEqual([
      { unit_id: unitIds[1], stay_id: s.stayId, kind: 'checkout', status: 'open' },
      { unit_id: unitIds[0], stay_id: s.stayId, kind: 'manual', status: 'open' },
    ]);
    expect(await cleanliness(unitIds[1])).toBe('dirty');
  });

  it('without hotel.housekeeping: the unit keeps its cleanliness, no task, the move is 200', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    const res = await move(s.stayId, { unitId: unitIds[1], version: s.version });
    expect(res.status).toBe(200);
    expect(await cleanliness(unitIds[0])).toBe('clean');
    expect(await tasks()).toEqual([]);
    expect(await stayUnit(s.stayId)).toBe(unitIds[1]);
  });

  it('two moves on one day, A to B to C: two rows in order, stay.unit_id is C, version + 2', async () => {
    const s = await inHouse('2026-11-02', '2026-11-05');
    const first = await move(s.stayId, { unitId: unitIds[1], version: s.version });
    // moves() orders by moved_at; the harness clock stands still, so two moves would share one moved_at and the id (random uuid) would decide the order.
    // Mutation: remove this line and the test fails about every other run.
    fd.setNow(new Date(NOW.getTime() + 1000));
    const second = await move(s.stayId, { unitId: unitIds[2], version: first.body.version });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect((await moves(s.stayId)).map((m) => [m.from_unit_id, m.to_unit_id, m.effective_day])).toEqual([
      [unitIds[0], unitIds[1], '2026-11-02'],
      [unitIds[1], unitIds[2], '2026-11-02'],
    ]);
    expect(await stayUnit(s.stayId)).toBe(unitIds[2]);
    expect(await reservationVersion(s.stayId)).toBe(s.version + 2);
  });

  it('a dirty target is allowed: the move is 200 and the answer says targetCleanliness dirty', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    await fd.sql(`UPDATE unit SET cleanliness = 'dirty' WHERE id = $1`, [unitIds[1]]);
    const res = await move(s.stayId, { unitId: unitIds[1], version: s.version });
    expect(res.status).toBe(200);
    expect(res.body.targetCleanliness).toBe('dirty');
    expect(await stayUnit(s.stayId)).toBe(unitIds[1]);
  });

  it('a stale version is 409 version_conflict; a body without unitId, or with a wrong one, is 422 validation_failed; nothing changes', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    const before = await snapshot(s.stayId);
    const answers = [
      await move(s.stayId, { unitId: unitIds[1], version: s.version + 1 }),
      await move(s.stayId, { version: s.version }),
      await move(s.stayId, { unitId: 'not-a-uuid', version: s.version }),
      await move(s.stayId, { unitId: unitIds[1] }),
    ];
    expect(answers.map((r) => [r.status, r.body.code])).toEqual([
      [409, 'version_conflict'],
      [422, 'validation_failed'],
      [422, 'validation_failed'],
      [422, 'validation_failed'],
    ]);
    expect(await snapshot(s.stayId)).toEqual(before);
  });

  it('two stays moved onto the same free unit at once: exactly one succeeds, the other is 409 unit_taken', async () => {
    const a = await inHouse('2026-11-02', '2026-11-04', 0);
    const b = await inHouse('2026-11-02', '2026-11-04', 1);
    const results = await fd.raceUnderHeldDay(2, () => [
      move(a.stayId, { unitId: unitIds[2], version: a.version }),
      move(b.stayId, { unitId: unitIds[2], version: b.version }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe('unit_taken');
    const onTarget = await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM stay WHERE unit_id = $1 AND status = 'in_house'`, [unitIds[2]]);
    expect(onTarget[0].n).toBe(1);
    expect((await fd.sql<{ n: number }>(`SELECT count(*)::int AS n FROM stay_unit_move`))[0].n).toBe(1);
  });

  it('housekeeping is 403 forbidden_role', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    const before = await snapshot(s.stayId);
    const res = await move(s.stayId, { unitId: unitIds[1], version: s.version }, fd.housekeeping);
    expect([res.status, res.body.code]).toEqual([403, 'forbidden_role']);
    expect(await snapshot(s.stayId)).toEqual(before);
  });

  it('safe mode and hard_lock block the move: 403 safe_mode_blocked and 403 expired_hard_lock, the house stays as it was', async () => {
    const s = await inHouse('2026-11-02', '2026-11-04');
    const before = await snapshot(s.stayId);
    fd.shiftLicence(400 * DAY_MS);
    const safe = await move(s.stayId, { unitId: unitIds[1], version: s.version });
    expect([safe.status, safe.body.code]).toEqual([403, 'safe_mode_blocked']);
    fd.shiftLicence(0);
    expect(await snapshot(s.stayId)).toEqual(before);

    await setUp({ expiry_mode: 'hard_lock' });
    const h = await inHouse('2026-11-02', '2026-11-04');
    const beforeLocked = await snapshot(h.stayId);
    fd.shiftLicence(400 * DAY_MS);
    const locked = await move(h.stayId, { unitId: unitIds[1], version: h.version });
    expect([locked.status, locked.body.code]).toEqual([403, 'expired_hard_lock']);
    fd.shiftLicence(0);
    expect(await snapshot(h.stayId)).toEqual(beforeLocked);
  });

  it('without hotel.core: 403 module_not_licensed', async () => {
    await fd.reset({ modules: ['hotel.folio'] });
    const res = await move(randomUUID(), { unitId: randomUUID(), version: 1 });
    expect([res.status, res.body.code]).toEqual([403, 'module_not_licensed']);
  });

  it("another property's stay and unit are 404 and its rows stay as they were", async () => {
    const own = await inHouse('2026-11-02', '2026-11-04');
    await fd.withForeignProperty(async (f) => {
      // A second unit and one move of the other property, so that stay_unit_move has a foreign row to protect.
      const [other] = await fd.sql<{ id: string }>(
        `INSERT INTO unit (property_id, name, unit_type_id) VALUES ($1, 'Tuđa jedinica 2', $2) RETURNING id`,
        [f.propertyId, f.typeId],
      );
      await fd.sql(
        `INSERT INTO stay_unit_move (property_id, stay_id, from_unit_id, to_unit_id, effective_day, moved_at)
         VALUES ($1, $2, $3, $4, '2026-11-02', '2026-11-02T08:00:00Z')`,
        [f.propertyId, f.stayId, f.unitId, other.id],
      );
      const read = async () => ({
        stay: await fd.sql(`SELECT * FROM stay WHERE id = $1`, [f.stayId]),
        nights: await fd.stayNights(f.stayId),
        ledger: await fd.sql(`SELECT * FROM inventory_day WHERE property_id = $1 ORDER BY day`, [f.propertyId]),
        moves: await fd.sql(`SELECT * FROM stay_unit_move WHERE property_id = $1 ORDER BY id`, [f.propertyId]),
        reservation: await fd.sql(`SELECT * FROM reservation WHERE id = $1`, [f.reservationId]),
        units: await fd.sql(`SELECT id, cleanliness, active FROM unit WHERE property_id = $1 ORDER BY id`, [f.propertyId]),
        audits: await fd.sql(`SELECT count(*)::int AS n FROM audit_log WHERE property_id = $1`, [f.propertyId]),
      });
      const foreignBefore = await read();
      expect(foreignBefore.moves).toHaveLength(1);
      const ownBefore = await snapshot(own.stayId);

      const answers = [
        // a foreign stay, with its own unit, with another unit of its property, and with a local unit
        await move(f.stayId, { unitId: other.id, version: f.version }),
        await move(f.stayId, { unitId: unitIds[1], version: f.version }),
        // a local stay onto a foreign unit: the foreign unit has the other type, so without the property predicate
        // this would be 422 unit_type_mismatch, not 404
        await move(own.stayId, { unitId: f.unitId, version: own.version }),
        await move(own.stayId, { unitId: other.id, version: own.version }),
      ];
      expect(answers.map((r) => [r.status, r.body.code])).toEqual([
        [404, 'stay_not_found'],
        [404, 'stay_not_found'],
        [404, 'unit_not_found'],
        [404, 'unit_not_found'],
      ]);
      expect(await read()).toEqual(foreignBefore);
      expect(await snapshot(own.stayId)).toEqual(ownBefore);
      // The foreign move never shows up for this property: no stay_unit_move row of this stay, none with a local unit.
      expect(await moves(own.stayId)).toEqual([]);
    });
  });
});
