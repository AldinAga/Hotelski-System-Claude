import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

// GET /front-desk/board: arrivals, overdue arrivals, departures and guests in the house (hotel.core, reservation.view).
// The business day of the fixtures is 2026-11-02 (the property's "today"); no writing call opens a business day
// unless a test says so. Expectations come from the database or from constants of the test, never from the board.

interface Row {
  stayId: string;
  reservationId: string;
  number: string;
  guest: string;
  unitId: string | null;
  unitName: string | null;
  unitTypeId: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  status: string;
  reservationStatus: string;
  version: number;
}
interface Board {
  day: string;
  arrivals: Row[];
  overdueArrivals: Row[];
  departures: Row[];
  inHouse: Row[];
  truncated: boolean;
  arrivalsHidden: 'licence_suspended' | 'licence_revoked' | null;
}

describe('front desk board (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  beforeEach(async () => {
    await fd.reset();
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 4));
  });
  afterAll(() => fd.close());

  const inHouse = (arrival: string, departure: string, unit = 0) => fd.inHouse({ typeId, planId, unitId: unitIds[unit] }, arrival, departure);
  const expected = (arrival: string, departure: string, unit?: number) =>
    fd.bookStay({ typeId, planId, unitId: unit === undefined ? undefined : unitIds[unit] }, arrival, departure);
  const board = async (query = '', cookie?: string) => fd.get(`/front-desk/board${query}`, cookie);
  const ids = (rows: Row[]) => rows.map((r) => r.stayId);
  const everyId = (b: Board) => [b.arrivals, b.overdueArrivals, b.departures, b.inHouse].flatMap(ids);
  /** Everything a read could write by mistake. */
  const writes = async () => ({
    audit: await fd.sql(`SELECT count(*)::int AS n FROM audit_log`),
    ledger: await fd.sql(`SELECT * FROM inventory_day ORDER BY scope_id, day`),
    days: await fd.sql(`SELECT * FROM business_day ORDER BY day`),
    stays: await fd.sql(`SELECT * FROM stay ORDER BY id`),
    nights: await fd.sql(`SELECT * FROM stay_night ORDER BY stay_id, day`),
  });

  it('arrivals: only expected stays arriving on the asked day; a late arrival is in overdueArrivals, not in arrivals', async () => {
    const today = await expected('2026-11-02', '2026-11-04', 0);
    const tomorrow = await expected('2026-11-03', '2026-11-05', 1);
    const first = (await board('?day=2026-11-02')).body as Board;
    expect([ids(first.arrivals), ids(first.overdueArrivals)]).toEqual([[today.stayId], []]);
    const second = (await board('?day=2026-11-03')).body as Board;
    expect([ids(second.arrivals), ids(second.overdueArrivals)]).toEqual([[tomorrow.stayId], [today.stayId]]);
    expect(second.departures).toEqual([]);
    expect(second.inHouse).toEqual([]);
  });

  it('departures: in house with departure <= day; inHouse: departure after the day; no stay is in both', async () => {
    const leaves = await inHouse('2026-11-02', '2026-11-03', 0);
    const stays = await inHouse('2026-11-02', '2026-11-05', 1);
    const onDay = (await board('?day=2026-11-03')).body as Board;
    expect([ids(onDay.departures), ids(onDay.inHouse)]).toEqual([[leaves.stayId], [stays.stayId]]);
    const later = (await board('?day=2026-11-04')).body as Board; // departure < day still counts: the guest did not leave yet
    expect([ids(later.departures), ids(later.inHouse)]).toEqual([[leaves.stayId], [stays.stayId]]);
    const at = (await board('?day=2026-11-05')).body as Board;
    expect([ids(at.departures).sort(), ids(at.inHouse)]).toEqual([[leaves.stayId, stays.stayId].sort(), []]);
    for (const b of [onDay, later, at]) {
      const all = everyId(b);
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it('a cancelled, no_show and checked_out stay is in no list (an expected stay of the same day is: the lists are not empty by accident)', async () => {
    const live = await expected('2026-11-02', '2026-11-04', 0);
    const cancelled = await expected('2026-11-02', '2026-11-04', 1);
    expect((await fd.post(`/reservations/${cancelled.reservationId}/cancel`, { version: cancelled.version })).status).toBe(200);
    const noShow = await expected('2026-11-02', '2026-11-04', 2);
    await fd.sql(`UPDATE stay SET status = 'no_show' WHERE id = $1`, [noShow.stayId]);
    const gone = await inHouse('2026-11-02', '2026-11-03', 3);
    await fd.sql(`UPDATE stay SET status = 'checked_out' WHERE id = $1`, [gone.stayId]);
    for (const day of ['2026-11-02', '2026-11-03', '2026-11-04']) {
      const b = (await board(`?day=${day}`)).body as Board;
      const all = everyId(b);
      expect(all).not.toContain(cancelled.stayId);
      expect(all).not.toContain(noShow.stayId);
      expect(all).not.toContain(gone.stayId);
    }
    expect(ids(((await board('?day=2026-11-02')).body as Board).arrivals)).toEqual([live.stayId]);
  });

  it('without day: the open business day; without an open day: the property\'s today (and nothing is opened)', async () => {
    const before = (await board()).body as Board;
    expect(before.day).toBe('2026-11-02');
    expect(await fd.sql(`SELECT 1 FROM business_day`)).toEqual([]);
    // Check-in opens the day of today (11-02); the board is read from the open day 11-05, so the open day moves after the check-in.
    const s = await inHouse('2026-11-02', '2026-11-05', 0);
    await fd.sql(`UPDATE business_day SET status = 'closed', closed_at = now(), close_mode = 'manual', report = '{}' WHERE status = 'open'`);
    await fd.sql(`INSERT INTO business_day (property_id, day, status, opened_at) SELECT id, '2026-11-05'::date, 'open', now() FROM property`);
    const open = (await board()).body as Board;
    expect(open.day).toBe('2026-11-05');
    expect(ids(open.departures)).toEqual([s.stayId]); // read from the open day 11-05, not from today 11-02
  });

  it('a row carries the version of the reservation, the name of the unit and the name of the guest; a stay without a unit has unitName null', async () => {
    const assigned = await expected('2026-11-02', '2026-11-04', 0);
    const open = await expected('2026-11-02', '2026-11-03');
    const b = (await board('?day=2026-11-02')).body as Board;
    const [unit] = await fd.sql<{ name: string }>(`SELECT name FROM unit WHERE id = $1`, [unitIds[0]]);
    const [res] = await fd.sql<{ number: string; version: number }>(`SELECT number, version FROM reservation WHERE id = $1`, [assigned.reservationId]);
    const [res2] = await fd.sql<{ number: string; version: number }>(`SELECT number, version FROM reservation WHERE id = $1`, [open.reservationId]);
    expect(b.arrivals).toEqual([
      {
        stayId: assigned.stayId,
        reservationId: assigned.reservationId,
        number: res.number,
        guest: 'Petar Petrović',
        unitId: unitIds[0],
        unitName: unit.name,
        unitTypeId: typeId,
        arrival: '2026-11-02',
        departure: '2026-11-04',
        adults: 2,
        children: 0,
        status: 'expected',
        reservationStatus: 'confirmed',
        version: res.version,
      },
      expect.objectContaining({ stayId: open.stayId, number: res2.number, unitId: null, unitName: null, unitTypeId: typeId, version: res2.version }),
    ]);
  });

  it('sorted by unit name, then number; a stay without a unit comes last', async () => {
    await expected('2026-11-02', '2026-11-03', 2);
    await expected('2026-11-02', '2026-11-03', 0);
    await expected('2026-11-02', '2026-11-03');
    await expected('2026-11-02', '2026-11-03', 1);
    const b = (await board('?day=2026-11-02')).body as Board;
    const names = (
      await fd.sql<{ name: string }>(`SELECT name FROM unit WHERE id = ANY($1::uuid[]) ORDER BY name COLLATE "C"`, [[unitIds[0], unitIds[1], unitIds[2]]])
    ).map((u) => u.name);
    expect(b.arrivals.map((r) => r.unitName)).toEqual([...names, null]);
  });

  it('a day that is not a date is 422 validation_failed with field day', async () => {
    const bad = ['2026-13-45', '2026-02-30', 'abc', '', '%202026-11-02', '2026-11-02%20', '2026-11-02&day=2026-11-03'];
    const answers = await Promise.all(bad.map((day) => board(`?day=${day}`)));
    expect(answers.map((r) => [r.status, r.body.code, r.body.details?.field])).toEqual(bad.map(() => [422, 'validation_failed', 'day']));
  });

  it('501 stays in one list: the list has 500 rows and truncated is true; with 500 it is false', async () => {
    const [{ id: guestId }] = await fd.sql<{ id: string }>(
      `INSERT INTO guest (property_id, first_name, last_name) SELECT id, 'Masovni', 'Gost' FROM property RETURNING id`,
    );
    await fd.sql(
      `WITH r AS (
         INSERT INTO reservation (property_id, number, source, holder_guest_id, status)
         SELECT p.id, 'R-2026-' || lpad((800000 + g)::text, 6, '0'), 'front_desk', $1::uuid, 'confirmed'
           FROM property p, generate_series(1, 501) g
         RETURNING id, property_id)
       INSERT INTO stay (property_id, reservation_id, unit_type_id, arrival, departure, adults, children, rate_plan_id, status)
       SELECT r.property_id, r.id, $2::uuid, '2026-11-02', '2026-11-03', 1, 0, $3::uuid, 'expected' FROM r`,
      [guestId, typeId, planId],
    );
    const full = (await board('?day=2026-11-02')).body as Board;
    expect(full.arrivals).toHaveLength(500);
    expect(full.truncated).toBe(true);
    await fd.sql(
      `DELETE FROM stay WHERE id = (SELECT s.id FROM stay s JOIN reservation r ON r.id = s.reservation_id ORDER BY r.number DESC LIMIT 1)`,
    );
    const exact = (await board('?day=2026-11-02')).body as Board;
    expect(exact.arrivals).toHaveLength(500);
    expect(exact.truncated).toBe(false);
  });

  it('a GET writes nothing: no audit, inventory_day, business_day, stay or stay_night change', async () => {
    await inHouse('2026-11-02', '2026-11-04', 0);
    await expected('2026-11-02', '2026-11-03', 1);
    const before = await writes();
    expect((await board()).status).toBe(200);
    expect((await board('?day=2026-11-03')).status).toBe(200);
    expect(await writes()).toEqual(before);
  });

  it('roles: housekeeping 403 forbidden_role; receptionist, manager and owner 200', async () => {
    await expected('2026-11-02', '2026-11-03', 0);
    const answers = [fd.housekeeping, fd.receptionist, fd.manager, fd.owner].map((cookie) => board('?day=2026-11-02', cookie));
    const got = await Promise.all(answers);
    expect(got.map((r) => r.status)).toEqual([403, 200, 200, 200]);
    expect(got[0].body.code).toBe('forbidden_role');
    expect(got[0].body.arrivals).toBeUndefined(); // the refusal carries no list
  });

  it('licence: safe mode still reads (reservation.view is in SAFE_MODE_ALLOWED); hard_lock is 403 expired_hard_lock; without hotel.core 403 module_not_licensed', async () => {
    const s = await expected('2026-11-02', '2026-11-03', 0);
    fd.shiftLicence(400 * DAY_MS);
    const safe = await board('?day=2026-11-02');
    expect(safe.status).toBe(200);
    expect(ids((safe.body as Board).arrivals)).toEqual([s.stayId]);
    fd.shiftLicence(0);

    await fd.reset({ expiry_mode: 'hard_lock' });
    fd.shiftLicence(400 * DAY_MS);
    const locked = await board('?day=2026-11-02');
    expect([locked.status, locked.body.code]).toEqual([403, 'expired_hard_lock']);
    expect(locked.body.arrivals).toBeUndefined();
    fd.shiftLicence(0);

    await fd.reset({ modules: ['hotel.folio'] });
    const unlicensed = await board('?day=2026-11-02');
    expect([unlicensed.status, unlicensed.body.code]).toEqual([403, 'module_not_licensed']);
    expect(unlicensed.body.details).toMatchObject({ module: 'hotel.core' });
  });

  // Isolation. Mutation (CI, then git revert): remove `s.property_id = ${propertyId}` from the WHERE of the board query;
  // the foreign in-house stay (2026-11-02..2026-11-04, unit "Tuđa jedinica", guest "Tuđ Gost") then appears in inHouse
  // for day 11-02 and in departures for day 11-04, and this test fails on `everyId(...)` and on the name check.
  it("another property's stays are in no list on any day, and its rows stay as they were", async () => {
    const mine = await inHouse('2026-11-02', '2026-11-04', 0);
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
      const day2 = (await board('?day=2026-11-02')).body as Board;
      const day4 = (await board('?day=2026-11-04')).body as Board;
      expect(ids(day2.inHouse)).toEqual([mine.stayId]); // control: my own stay is listed, so the lists are not empty
      expect(ids(day4.departures)).toEqual([mine.stayId]);
      for (const b of [day2, day4]) {
        expect(everyId(b)).not.toContain(f.stayId);
        const text = JSON.stringify(b);
        for (const leaked of [f.stayId, f.reservationId, f.unitId, f.typeId, 'R-2026-999999', 'Tuđ', 'Tuđa']) expect(text).not.toContain(leaked);
      }
      expect(await read()).toEqual(before);
    });
  });

  // Time zone of the default day. The fixture clock is 08:00Z everywhere else, where the UTC date and the property's
  // date agree, so only an instant near midnight UTC tells the zones apart.
  // Mutation: in defaultDay, replace `localDate(this.clock(), rows[0].timezone)` with the UTC date
  // (`this.clock().toISOString().slice(0, 10)`); the Belgrade case then answers 2026-11-30 and fails on `day` and on the lists.
  it('without day and without an open business day: the day is the property\'s local date, not the UTC date (UTC+1 is already tomorrow, UTC-5 is not)', async () => {
    const utcDay = await expected('2026-11-30', '2026-12-02', 0);
    const localDay = await expected('2026-12-01', '2026-12-03', 1);
    await fd.travel(new Date('2026-11-30T23:30:00Z')); // 2026-12-01 00:30 in Europe/Belgrade
    expect(await fd.sql(`SELECT 1 FROM business_day`)).toEqual([]);
    const belgrade = (await board()).body as Board;
    expect(belgrade.day).toBe('2026-12-01');
    expect([ids(belgrade.arrivals), ids(belgrade.overdueArrivals)]).toEqual([[localDay.stayId], [utcDay.stayId]]);

    await fd.sql(`UPDATE property SET timezone = 'America/New_York'`); // 2026-11-30 18:30 there
    const newYork = (await board()).body as Board;
    expect(newYork.day).toBe('2026-11-30');
    expect([ids(newYork.arrivals), ids(newYork.overdueArrivals)]).toEqual([[utcDay.stayId], []]);
    expect(await fd.sql(`SELECT 1 FROM business_day`)).toEqual([]); // reading opened nothing
  });

  // Property scope of defaultDay and of the lists, with no ?day= (the existing isolation test always asks for a day).
  // Mutation 1: remove `property_id = ${propertyId} AND` from the business_day query of defaultDay; the foreign open day
  // 2026-11-10 is then the default day and this test fails on `day`.
  // Mutation 2: remove `WHERE id = ${propertyId}` from the property query of defaultDay (the property row of the test
  // is rewritten after the foreign one, so a plain scan reads the foreign row first); the second test fails on `day`.
  it("another property's open business day and rows do not decide the default day or the lists of this property", async () => {
    const mine = await inHouse('2026-11-02', '2026-11-04', 0);
    await fd.withForeignProperty(async (f) => {
      await fd.sql(`INSERT INTO business_day (property_id, day, status, opened_at) VALUES ($1, '2026-11-10', 'open', now())`, [f.propertyId]);
      try {
        const b = (await board()).body as Board; // the clock says 2026-11-02, mine has no open day
        expect(b.day).toBe('2026-11-02');
        expect(ids(b.inHouse)).toEqual([mine.stayId]); // control: the lists are not empty
        expect(everyId(b)).not.toContain(f.stayId);
        expect(JSON.stringify(b)).not.toContain('Tuđ');
      } finally {
        await fd.sql(`DELETE FROM business_day WHERE property_id = $1`, [f.propertyId]); // withForeignProperty does not clean this table
      }
    });
  });

  it("the default day takes the time zone of this property, not of another one", async () => {
    const stay = await expected('2026-11-30', '2026-12-02', 0);
    await fd.travel(new Date('2026-11-30T23:30:00Z'));
    await fd.withForeignProperty(async () => {
      // The other property keeps the default Europe/Belgrade (2026-12-01 now); this one is rewritten after it, in New York (2026-11-30).
      await fd.sql(`UPDATE property SET timezone = 'America/New_York' WHERE timezone = 'Europe/Belgrade' AND name <> 'Drugi objekat'`);
      const b = (await board()).body as Board;
      expect(b.day).toBe('2026-11-30');
      expect(ids(b.arrivals)).toEqual([stay.stayId]);
    });
  });
});
