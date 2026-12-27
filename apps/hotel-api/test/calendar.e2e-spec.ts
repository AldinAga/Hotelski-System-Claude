import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ActivationService } from '../src/licensing/activation.service';
import { CentralAdminClient } from '../src/licensing/central-admin.client';
import { LicenceService } from '../src/licensing/licence.service';
import { parseRootKeySet } from '../src/licensing/licensing.config';
import { SecretBox } from '../src/licensing/secret-box';
import { createTestApp, type TestApp } from './app';
import { seedUser, sessionCookieFor } from './auth-helpers';
import { startFakeCentralAdmin, type FakeCentralAdmin } from './fake-central-admin';

// 09:00 in Belgrade on 2 Nov 2026: "today" for the property is 2026-11-02.
const NOW = new Date('2026-11-02T08:00:00Z');
const DAY_MS = 86_400_000;

describe('front-desk calendar (e2e)', () => {
  let fake: FakeCentralAdmin;
  let ta: TestApp;
  let app: INestApplication;
  let manager: string;
  let receptionist: string;
  let now = NOW;
  let licenceShiftMs = 0;

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    ta = await createTestApp({
      clock: () => now,
      licensing: {
        client: new CentralAdminClient({ baseUrl: fake.url, allowHttp: true }),
        rootKeySet: parseRootKeySet(JSON.stringify(fake.rootKeySet)),
        secretBox: new SecretBox(randomBytes(32)),
        now: () => new Date(Date.now() + licenceShiftMs),
      },
    });
    app = ta.app;
  });
  beforeEach(async () => {
    now = NOW;
    licenceShiftMs = 0;
    await ta.reset();
    await activate({});
    manager = await sessionCookieFor(app, (await seedUser(ta.testDb, 'manager')).id);
    receptionist = await sessionCookieFor(app, (await seedUser(ta.testDb, 'receptionist')).id);
  });
  afterAll(async () => {
    await app.close();
    await fake.close();
  });

  async function activate(licence: Record<string, unknown>): Promise<void> {
    await app.get(ActivationService).activate(fake.issueCode({ licence: { limits: { rooms: 20, users: 10 }, ...licence } }));
    await app.get(LicenceService).reload();
  }

  const server = () => app.getHttpServer();
  const post = (path: string, body: object, cookie = manager) =>
    request(server()).post(path).set('Cookie', cookie).send(body);
  const patch = (path: string, body: object, cookie = manager) =>
    request(server()).patch(path).set('Cookie', cookie).send(body);
  const put = (path: string, body: object, cookie = manager) =>
    request(server()).put(path).set('Cookie', cookie).send(body);
  const get = (path: string, cookie = receptionist) => request(server()).get(path).set('Cookie', cookie);

  async function createType(code: string): Promise<string> {
    const res = await post('/unit-types', { code, name: { sr: `Tip ${code}` }, capacity: 3 });
    expect(res.status).toBe(201);
    return res.body.id;
  }

  async function createUnit(name: string, unitTypeId: string | null): Promise<string> {
    const res = await post('/units', { name, unitTypeId });
    expect(res.status).toBe(201);
    return res.body.id;
  }

  async function createPlan(): Promise<string> {
    const res = await post('/rate-plans', { code: 'BAR', name: { sr: 'Osnovna cena' } });
    expect(res.status).toBe(201);
    return res.body.id;
  }

  /** A type with `units` units, priced for the whole test horizon. */
  async function pricedType(code: string, units: number, plan: string) {
    const typeId = await createType(code);
    const unitIds: string[] = [];
    for (let i = 1; i <= units; i++) unitIds.push(await createUnit(`${code}-${i}`, typeId));
    const res = await put(`/rate-plans/${plan}/days`, {
      scope: { kind: 'unit_type', id: typeId },
      from: '2026-11-01',
      to: '2028-03-01',
      priceMinor: 1_000_000,
    });
    expect(res.status).toBe(200);
    return { typeId, unitIds };
  }

  const holder = { firstName: 'Petar', lastName: 'Petrović', email: 'petar@example.com' };

  async function book(
    plan: string,
    target: { unitTypeId?: string; unitId?: string },
    arrival: string,
    departure: string,
  ) {
    const res = await post(
      '/reservations',
      { source: 'front_desk', holder, stays: [{ ...target, arrival, departure, adults: 2, ratePlanId: plan }] },
      receptionist,
    );
    expect(res.status).toBe(201);
    return res.body as { reservationId: string; number: string };
  }

  async function count(table: 'inventory_day' | 'audit_log'): Promise<number> {
    const { rows } = await ta.testDb.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
    return rows[0].n;
  }

  const calendar = (from: string, to: string, cookie = receptionist) => get(`/calendar?from=${from}&to=${to}`, cookie);

  it('a stay across the range boundary is in the range with its real dates (not clipped)', async () => {
    const plan = await createPlan();
    const dbl = await pricedType('DBL', 2, plan);
    const r = await book(plan, { unitId: dbl.unitIds[0] }, '2026-11-10', '2026-11-20');

    const res = await calendar('2026-11-12', '2026-11-15');
    expect(res.status).toBe(200);
    expect(res.body.days).toEqual(['2026-11-12', '2026-11-13', '2026-11-14']);
    const row = res.body.units.find((u: { id: string }) => u.id === dbl.unitIds[0]);
    expect(row.bars).toEqual([
      expect.objectContaining({
        kind: 'stay',
        reservationId: r.reservationId,
        number: r.number,
        guest: 'Petar Petrović',
        arrival: '2026-11-10',
        departure: '2026-11-20',
        status: 'expected',
      }),
    ]);
    expect(row.bars[0].stayId).toEqual(expect.any(String));
    // A stay arriving on the first day of the range says so (the screen draws no "continues" edge).
    const r2 = await book(plan, { unitId: dbl.unitIds[1] }, '2026-11-12', '2026-11-14');
    const again = await calendar('2026-11-12', '2026-11-15');
    expect(again.body.units.find((u: { id: string }) => u.id === dbl.unitIds[1]).bars).toEqual([
      expect.objectContaining({ reservationId: r2.reservationId, arrival: '2026-11-12', departure: '2026-11-14' }),
    ]);
    // A stay that ends the day the range starts is not in it (departure is exclusive).
    const after = await calendar('2026-11-20', '2026-11-22');
    expect(after.body.units.find((u: { id: string }) => u.id === dbl.unitIds[0]).bars).toEqual([]);
  });

  it('an unassigned stay is in unassigned, not in units, with its real dates and the reservation version', async () => {
    const plan = await createPlan();
    const dbl = await pricedType('DBL', 2, plan);
    const r = await book(plan, { unitTypeId: dbl.typeId }, '2026-11-10', '2026-11-20');

    const res = await calendar('2026-11-12', '2026-11-15');
    expect(res.body.unassigned).toEqual([
      {
        stayId: expect.any(String),
        reservationId: r.reservationId,
        number: r.number,
        guest: 'Petar Petrović',
        unitTypeId: dbl.typeId,
        arrival: '2026-11-10',
        departure: '2026-11-20',
        version: 1,
      },
    ]);
    for (const u of res.body.units) expect(u.bars).toEqual([]);

    // The version follows the reservation: a stale screen posts an old one and gets version_conflict.
    const stay = res.body.unassigned[0];
    expect((await post(`/stays/${stay.stayId}/assign-unit`, { unitId: dbl.unitIds[1], version: stay.version }, receptionist)).status).toBe(200);
    const stale = await post(`/stays/${stay.stayId}/assign-unit`, { unitId: dbl.unitIds[0], version: stay.version }, receptionist);
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('version_conflict');
  });

  it('free for a day without an inventory_day row is the number of active units of the type', async () => {
    const plan = await createPlan();
    const dbl = await pricedType('DBL', 3, plan);
    const inactive = await createUnit('DBL-old', dbl.typeId);
    expect((await patch(`/units/${inactive}`, { active: false })).status).toBe(200);
    const solo = await createUnit('Studio', null);
    const soloOff = await createUnit('Studio-off', null);
    expect((await patch(`/units/${soloOff}`, { active: false })).status).toBe(200);
    expect(await count('inventory_day')).toBe(0);

    const res = await calendar('2026-11-10', '2026-11-13');
    expect(res.status).toBe(200);
    const typed = res.body.availability.find((a: { scope: { id: string } }) => a.scope.id === dbl.typeId);
    expect(typed).toEqual({ scope: { kind: 'unit_type', id: dbl.typeId }, label: 'Tip DBL', free: [3, 3, 3] });
    const untyped = res.body.availability.find((a: { scope: { id: string } }) => a.scope.id === solo);
    expect(untyped).toEqual({ scope: { kind: 'unit', id: solo }, label: 'Studio', free: [1, 1, 1] });
    expect(res.body.availability.some((a: { scope: { id: string } }) => a.scope.id === soloOff)).toBe(false);
    // Inactive units are not rows of the calendar.
    const ids = res.body.units.map((u: { id: string }) => u.id);
    expect(ids).toEqual(expect.arrayContaining([...dbl.unitIds, solo]));
    expect(ids).not.toContain(inactive);
    expect(ids).not.toContain(soloOff);
    expect(res.body.units.find((u: { id: string }) => u.id === solo)).toEqual(
      expect.objectContaining({ name: 'Studio', unitTypeId: null, cleanliness: 'clean', bars: [] }),
    );
  });

  it('free counts sold and blocked nights from the ledger and leaves other days at the total', async () => {
    const plan = await createPlan();
    const dbl = await pricedType('DBL', 3, plan);
    await book(plan, { unitTypeId: dbl.typeId }, '2026-11-10', '2026-11-12');
    await book(plan, { unitTypeId: dbl.typeId }, '2026-11-11', '2026-11-13');
    expect((await post(`/units/${dbl.unitIds[2]}/blocks`, { from: '2026-11-11', to: '2026-11-12', reason: 'maintenance' })).status).toBe(201);

    const res = await calendar('2026-11-09', '2026-11-14');
    const typed = res.body.availability.find((a: { scope: { id: string } }) => a.scope.id === dbl.typeId);
    // 09: no row (3); 10: 1 sold; 11: 2 sold + 1 blocked; 12: 1 sold; 13: no row (3).
    expect(typed.free).toEqual([3, 2, 0, 2, 3]);
  });

  it('a block shows as a bar with its real dates; a cancelled stay is not shown', async () => {
    const plan = await createPlan();
    const dbl = await pricedType('DBL', 2, plan);
    const blk = await post(`/units/${dbl.unitIds[0]}/blocks`, { from: '2026-11-05', to: '2026-11-12', reason: 'owner_use' });
    expect(blk.status).toBe(201);
    const r = await book(plan, { unitId: dbl.unitIds[1] }, '2026-11-10', '2026-11-12');
    expect((await post(`/reservations/${r.reservationId}/cancel`, { version: 1 }, receptionist)).status).toBe(200);

    const res = await calendar('2026-11-08', '2026-11-11');
    const blocked = res.body.units.find((u: { id: string }) => u.id === dbl.unitIds[0]);
    expect(blocked.bars).toEqual([
      { kind: 'block', blockId: blk.body.id, from: '2026-11-05', to: '2026-11-12', reason: 'owner_use' },
    ]);
    const other = res.body.units.find((u: { id: string }) => u.id === dbl.unitIds[1]);
    expect(other.bars).toEqual([]);
    expect(res.body.unassigned).toEqual([]);
  });

  describe('range', () => {
    it('62 days is fine, 63 days is 422', async () => {
      expect((await calendar('2026-11-02', '2027-01-03')).status).toBe(200);
      const res = await calendar('2026-11-02', '2027-01-04');
      expect(res.status).toBe(422);
    });

    it('missing, malformed or empty ranges are 422', async () => {
      for (const path of [
        '/calendar',
        '/calendar?from=2026-11-02',
        '/calendar?from=2026-11-xx&to=2026-11-05',
        '/calendar?from=2026-02-30&to=2026-03-05',
        '/calendar?from=2026-11-05&to=2026-11-05',
        '/calendar?from=2026-11-05&to=2026-11-02',
      ]) {
        const res = await get(path);
        expect([path, res.status]).toEqual([path, 422]);
      }
    });
  });

  it('GET writes nothing: no inventory_day and no audit rows', async () => {
    const plan = await createPlan();
    const dbl = await pricedType('DBL', 2, plan);
    await createUnit('Studio', null);
    await book(plan, { unitTypeId: dbl.typeId }, '2026-11-10', '2026-11-12');
    const days = await count('inventory_day');
    const audit = await count('audit_log');
    expect(days).toBeGreaterThan(0);

    // Far from the booked nights: the days have no row and must stay without.
    const res = await calendar('2027-03-01', '2027-04-01');
    expect(res.status).toBe(200);
    expect(await count('inventory_day')).toBe(days);
    expect(await count('audit_log')).toBe(audit);
  });

  describe('moved stays (stay_unit_move)', () => {
    // The fixtures write stay.unit_id and stay_unit_move directly: the calendar only reads them, and the
    // command that writes them (POST /stays/:id/move-unit) has its own spec. effective_day is the business day
    // the guest first slept in the new unit, so the old unit holds [arrival, effective_day).
    const query = async <T>(text: string, params: unknown[] = []): Promise<T[]> =>
      (await ta.testDb.pool.query(text, params)).rows as T[];

    /** One stay on unit 0 of a DBL type (3 units), booked 2026-11-10..16, then moved along `steps` (unit index, effective day). */
    async function movedStay(steps: Array<{ to: number; day: string }>) {
      const plan = await createPlan();
      const dbl = await pricedType('DBL', 3, plan);
      const r = await book(plan, { unitId: dbl.unitIds[0] }, '2026-11-10', '2026-11-16');
      const [{ id: stayId }] = await query<{ id: string }>(`SELECT id FROM stay WHERE reservation_id = $1`, [r.reservationId]);
      const [{ id: propertyId }] = await query<{ id: string }>(`SELECT id FROM property`);
      let from = dbl.unitIds[0];
      for (const [i, step] of steps.entries()) {
        const to = dbl.unitIds[step.to];
        await query(
          `INSERT INTO stay_unit_move (property_id, stay_id, from_unit_id, to_unit_id, effective_day, moved_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [propertyId, stayId, from, to, step.day, new Date(NOW.getTime() + i * 1000).toISOString()],
        );
        from = to;
      }
      await query(`UPDATE stay SET unit_id = $1 WHERE id = $2`, [from, stayId]);
      return { plan, dbl, r, stayId, propertyId };
    }
    const barsOn = (body: { units: Array<{ id: string; bars: unknown[] }> }, unitId: string) =>
      body.units.find((u) => u.id === unitId)?.bars as Array<Record<string, unknown>>;

    it('a moved stay is a bar per unit: [arrival, move day) movedOut on the old one, [move day, departure) on the new one', async () => {
      // Mutation: build no segments (push the plain bar on stay.unit_id only) -> the old unit has no bar and the first expectation fails.
      const { dbl, r, stayId } = await movedStay([{ to: 1, day: '2026-11-13' }]);
      const res = await calendar('2026-11-08', '2026-11-20');
      const common = {
        kind: 'stay',
        stayId,
        reservationId: r.reservationId,
        number: r.number,
        guest: 'Petar Petrović',
        arrival: '2026-11-10',
        departure: '2026-11-16',
        status: 'expected',
        unitTypeId: dbl.typeId,
        version: 1,
      };
      expect(barsOn(res.body, dbl.unitIds[0])).toEqual([
        { ...common, segment: { from: '2026-11-10', to: '2026-11-13' }, movedOut: true },
      ]);
      const current = barsOn(res.body, dbl.unitIds[1]);
      expect(current).toEqual([{ ...common, segment: { from: '2026-11-13', to: '2026-11-16' } }]);
      expect(current[0]).not.toHaveProperty('movedOut');
      expect(barsOn(res.body, dbl.unitIds[2])).toEqual([]);
    });

    it('a move on the arrival day leaves the old unit without a bar (segment of no length)', async () => {
      // Mutation: keep zero-length segments (drop the "start < end" test) -> the old unit gets a bar [10, 10) and this fails.
      const { dbl, stayId } = await movedStay([{ to: 1, day: '2026-11-10' }]);
      const res = await calendar('2026-11-08', '2026-11-20');
      expect(barsOn(res.body, dbl.unitIds[0])).toEqual([]);
      expect(barsOn(res.body, dbl.unitIds[1])).toEqual([
        expect.objectContaining({ stayId, arrival: '2026-11-10', departure: '2026-11-16', segment: { from: '2026-11-10', to: '2026-11-16' } }),
      ]);
    });

    it('a move on the departure day leaves the new unit without a bar and the old one with the whole stay, movedOut', async () => {
      // Mutation: keep the zero-length last segment (drop the "start < departure" test) -> the new unit gets a bar [16, 16) and this fails.
      const { dbl, stayId } = await movedStay([{ to: 1, day: '2026-11-16' }]);
      const res = await calendar('2026-11-08', '2026-11-20');
      expect(barsOn(res.body, dbl.unitIds[0])).toEqual([
        expect.objectContaining({ stayId, arrival: '2026-11-10', departure: '2026-11-16', segment: { from: '2026-11-10', to: '2026-11-16' }, movedOut: true }),
      ]);
      expect(barsOn(res.body, dbl.unitIds[1])).toEqual([]);
    });

    it('two moves make three segments and the middle unit holds only its own nights', async () => {
      // Mutation: end every segment at the stay's departure (or start the next at arrival) -> the middle unit's nights are wrong and this fails.
      const { dbl, stayId } = await movedStay([
        { to: 1, day: '2026-11-12' },
        { to: 2, day: '2026-11-14' },
      ]);
      const res = await calendar('2026-11-08', '2026-11-20');
      const segmentOf = (unit: number) => barsOn(res.body, dbl.unitIds[unit]).map((b) => [b.stayId, b.segment, b.movedOut]);
      expect(segmentOf(0)).toEqual([[stayId, { from: '2026-11-10', to: '2026-11-12' }, true]]);
      expect(segmentOf(1)).toEqual([[stayId, { from: '2026-11-12', to: '2026-11-14' }, true]]);
      expect(segmentOf(2)).toEqual([[stayId, { from: '2026-11-14', to: '2026-11-16' }, undefined]]);
    });

    it('a stay that was never moved keeps the old shape: no segment and no movedOut', async () => {
      // Mutation: always add segment (even without a move) -> not.toHaveProperty('segment') fails.
      const plan = await createPlan();
      const dbl = await pricedType('DBL', 2, plan);
      await book(plan, { unitId: dbl.unitIds[0] }, '2026-11-10', '2026-11-16');
      const [bar] = barsOn((await calendar('2026-11-08', '2026-11-20')).body, dbl.unitIds[0]);
      expect(bar).toMatchObject({ kind: 'stay', arrival: '2026-11-10', departure: '2026-11-16' });
      expect(bar).not.toHaveProperty('segment');
      expect(bar).not.toHaveProperty('movedOut');
    });

    it('an assigned bar carries the unit type and the reservation version; housekeeping gets version null and no reservation id', async () => {
      // Mutation: send version without the guestDetails check (or drop unit_type_id from the bar) -> the housekeeping or the type expectation fails.
      const plan = await createPlan();
      const dbl = await pricedType('DBL', 2, plan);
      const r = await book(plan, { unitId: dbl.unitIds[0] }, '2026-11-10', '2026-11-12');
      await query(`UPDATE reservation SET version = 7 WHERE id = $1`, [r.reservationId]);
      const hk = await sessionCookieFor(app, (await seedUser(ta.testDb, 'housekeeping')).id);

      const [desk] = barsOn((await calendar('2026-11-08', '2026-11-20')).body, dbl.unitIds[0]);
      expect(desk).toMatchObject({ unitTypeId: dbl.typeId, version: 7, reservationId: r.reservationId });
      const [seen] = barsOn((await calendar('2026-11-08', '2026-11-20', hk)).body, dbl.unitIds[0]);
      expect(seen).toMatchObject({ unitTypeId: dbl.typeId, version: null, reservationId: null });
    });

    it('housekeeping sees every segment as occupied, with no name, number, reservation or version', async () => {
      // Mutation: copy guest/number/version into the segments without the guestDetails check -> the null expectations and the JSON scan fail.
      const { dbl, stayId } = await movedStay([{ to: 1, day: '2026-11-13' }]);
      const hk = await sessionCookieFor(app, (await seedUser(ta.testDb, 'housekeeping')).id);
      const res = await calendar('2026-11-08', '2026-11-20', hk);
      expect(res.status).toBe(200);
      const hidden = { stayId, reservationId: null, number: null, guest: null, version: null };
      expect(barsOn(res.body, dbl.unitIds[0])).toEqual([
        expect.objectContaining({ ...hidden, segment: { from: '2026-11-10', to: '2026-11-13' }, movedOut: true }),
      ]);
      expect(barsOn(res.body, dbl.unitIds[1])).toEqual([
        expect.objectContaining({ ...hidden, segment: { from: '2026-11-13', to: '2026-11-16' } }),
      ]);
      expect(JSON.stringify(res.body)).not.toMatch(/Petrovi|R-\d{4}/);
    });

    it('GET writes nothing for a moved stay: no inventory_day, audit or stay_unit_move changes and the stay is unchanged', async () => {
      // Mutation: make the read write something (e.g. UPDATE stay.unit_id from the last move) -> a count or the stay row differs (a write in the read-only transaction throws, also failing).
      const { stayId } = await movedStay([{ to: 1, day: '2026-11-13' }]);
      const before = {
        days: await count('inventory_day'),
        audit: await count('audit_log'),
        moves: await query(`SELECT * FROM stay_unit_move ORDER BY id`),
        stay: await query(`SELECT * FROM stay WHERE id = $1`, [stayId]),
      };
      expect(before.moves).toHaveLength(1);
      expect((await calendar('2026-11-08', '2026-11-20')).status).toBe(200);
      expect(await count('inventory_day')).toBe(before.days);
      expect(await count('audit_log')).toBe(before.audit);
      expect(await query(`SELECT * FROM stay_unit_move ORDER BY id`)).toEqual(before.moves);
      expect(await query(`SELECT * FROM stay WHERE id = $1`, [stayId])).toEqual(before.stay);
    });

    it('without hotel.channels a channel block next to a moved stay has no events and gets no segment', async () => {
      // Mutation: give channel blocks the segment fields or the moved stay's data -> the block toEqual fails.
      await ta.reset();
      await activate({ modules: ['hotel.core', 'hotel.folio'] });
      manager = await sessionCookieFor(app, (await seedUser(ta.testDb, 'manager')).id);
      receptionist = await sessionCookieFor(app, (await seedUser(ta.testDb, 'receptionist')).id);
      const { dbl, propertyId } = await movedStay([{ to: 1, day: '2026-11-13' }]);
      const [{ id: blockId }] = await query<{ id: string }>(
        `INSERT INTO unit_block (property_id, unit_id, period, reason, created_by)
         VALUES ($1, $2, daterange('2026-11-16', '2026-11-20'), 'channel', NULL) RETURNING id`,
        [propertyId, dbl.unitIds[1]],
      );
      const res = await calendar('2026-11-08', '2026-11-22');
      const bars = barsOn(res.body, dbl.unitIds[1]);
      expect(bars.map((b) => b.kind)).toEqual(['stay', 'block']);
      expect(bars[1]).toEqual({ kind: 'block', blockId, from: '2026-11-16', to: '2026-11-20', reason: 'channel', channels: [], events: [] });
    });

    it('isolation: a stay_unit_move row of another property that names this stay does not split it', async () => {
      // Mutation: remove m.property_id from the move query in CalendarService -> the poisoned row is read and the stay is drawn as two segments.
      // The composite foreign keys make such a row impossible in normal use, so the test switches them off for its own connection
      // (session_replication_role = replica, needs the test database user to be a superuser) and removes the row afterwards.
      const plan = await createPlan();
      const dbl = await pricedType('DBL', 2, plan);
      const r = await book(plan, { unitId: dbl.unitIds[1] }, '2026-11-10', '2026-11-16');
      const [{ id: stayId }] = await query<{ id: string }>(`SELECT id FROM stay WHERE reservation_id = $1`, [r.reservationId]);
      const client = await ta.testDb.pool.connect();
      const otherProperty = randomUUID();
      try {
        await client.query(`SET session_replication_role = replica`);
        await client.query(
          `INSERT INTO stay_unit_move (property_id, stay_id, from_unit_id, to_unit_id, effective_day, moved_at)
           VALUES ($1, $2, $3, $4, '2026-11-13', $5)`,
          [otherProperty, stayId, dbl.unitIds[0], dbl.unitIds[1], NOW.toISOString()],
        );
        const res = await calendar('2026-11-08', '2026-11-20');
        expect(barsOn(res.body, dbl.unitIds[0])).toEqual([]);
        const bars = barsOn(res.body, dbl.unitIds[1]);
        expect(bars).toHaveLength(1);
        expect(bars[0]).not.toHaveProperty('segment');
        expect(bars[0]).not.toHaveProperty('movedOut');
      } finally {
        try {
          await client.query(`DELETE FROM stay_unit_move WHERE property_id = $1`, [otherProperty]);
        } finally {
          await client.query(`SET session_replication_role = DEFAULT`);
          client.release();
        }
      }
    });
  });

  describe('access', () => {
    it('every signed-in role reads it; anonymous is 401', async () => {
      const hk = await sessionCookieFor(app, (await seedUser(ta.testDb, 'housekeeping')).id);
      for (const cookie of [manager, receptionist, hk]) {
        expect((await calendar('2026-11-02', '2026-11-05', cookie)).status).toBe(200);
      }
      expect((await request(server()).get('/calendar?from=2026-11-02&to=2026-11-05')).status).toBe(401);
    });

    it('housekeeping sees occupancy but no guest name, reservation number or reservation link', async () => {
      const plan = await createPlan();
      const dbl = await pricedType('DBL', 2, plan);
      const assigned = await book(plan, { unitId: dbl.unitIds[0] }, '2026-11-03', '2026-11-05');
      const loose = await book(plan, { unitTypeId: dbl.typeId }, '2026-11-03', '2026-11-04');
      const hk = await sessionCookieFor(app, (await seedUser(ta.testDb, 'housekeeping')).id);

      // Control: the front desk gets the details for the same range.
      const desk = await calendar('2026-11-02', '2026-11-06');
      const deskBar = desk.body.units.find((u: { id: string }) => u.id === dbl.unitIds[0]).bars[0];
      expect(deskBar).toMatchObject({ reservationId: assigned.reservationId, number: assigned.number, guest: 'Petar Petrović' });
      expect(desk.body.unassigned[0]).toMatchObject({ reservationId: loose.reservationId, number: loose.number });

      const res = await calendar('2026-11-02', '2026-11-06', hk);
      expect(res.status).toBe(200);
      const bar = res.body.units.find((u: { id: string }) => u.id === dbl.unitIds[0]).bars[0];
      expect(bar).toEqual({
        kind: 'stay',
        stayId: expect.any(String),
        reservationId: null,
        number: null,
        guest: null,
        arrival: '2026-11-03',
        departure: '2026-11-05',
        status: 'expected',
        unitTypeId: dbl.typeId,
        version: null,
      });
      expect(res.body.unassigned).toEqual([
        {
          stayId: expect.any(String),
          reservationId: null,
          number: null,
          guest: null,
          unitTypeId: dbl.typeId,
          arrival: '2026-11-03',
          departure: '2026-11-04',
          version: null,
        },
      ]);
      expect(JSON.stringify(res.body)).not.toMatch(/Petrovi|R-\d{4}/);
    });

    it('works in safe mode', async () => {
      await ta.reset();
      await activate({ expiry_mode: 'safe_mode' });
      // Past valid_until and grace_until on both clocks.
      now = new Date(NOW.getTime() + 400 * DAY_MS);
      licenceShiftMs = 400 * DAY_MS;
      manager = await sessionCookieFor(app, (await seedUser(ta.testDb, 'manager')).id);
      receptionist = await sessionCookieFor(app, (await seedUser(ta.testDb, 'receptionist')).id);
      const blocked = await post('/units', { name: 'X', unitTypeId: null });
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('safe_mode_blocked');
      const res = await calendar('2026-11-02', '2026-11-05');
      expect(res.status).toBe(200);
    });
  });
});
