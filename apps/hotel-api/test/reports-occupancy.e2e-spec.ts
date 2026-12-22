import { randomUUID } from 'node:crypto';
import { DB, type Db } from '../src/db/tokens';
import { occupancyByUnit, occupancyDays, sumOccupancy } from '../src/reports/occupancy.queries';
import { startFrontDesk, type FrontDesk } from './front-desk';
import { buildReportsFixture, withForeignProperty, type ReportsFixture } from './reports-fixture';

// Occupancy over inventory_day, unit_block and stay (plan 2026-12-23-izvestaji.md, Task 2). The expected
// numbers are worked out by hand from the fixture (see the plan), not taken from the code under test.

const FROM = '2026-11-02';
const TO = '2026-11-06';

describe('reports: occupancy queries (e2e)', () => {
  let fd: FrontDesk;
  let fx: ReportsFixture;
  const db = () => fd.app.get<Db>(DB);
  const days = (from = FROM, to = TO, property = fx.propertyId) => occupancyDays(db(), property, from, to);
  const units = (from = FROM, to = TO, property = fx.propertyId) => occupancyByUnit(db(), property, from, to);

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  describe('fixture as it is built', () => {
    beforeAll(async () => {
      fx = await buildReportsFixture(fd);
    });

    it('dnevni redovi se slažu sa tabelom iz plana', async () => {
      expect(await days()).toEqual([
        { day: '2026-11-02', total: 3, outOfService: 0, ownerUse: 1, channel: 1, sold: 1, expected: 0, available: 2, occupancyBp: 10000, soldOnlyBp: 5000 },
        { day: '2026-11-03', total: 3, outOfService: 1, ownerUse: 0, channel: 1, sold: 1, expected: 0, available: 2, occupancyBp: 10000, soldOnlyBp: 5000 },
        { day: '2026-11-04', total: 3, outOfService: 1, ownerUse: 0, channel: 0, sold: 1, expected: 1, available: 2, occupancyBp: 5000, soldOnlyBp: 5000 },
        { day: '2026-11-05', total: 3, outOfService: 0, ownerUse: 0, channel: 0, sold: 0, expected: 1, available: 3, occupancyBp: 0, soldOnlyBp: 0 },
      ]);
    });

    it('zbir za opseg je 3 prodate i 2 najavljene noći, 9 raspoloživih, 5556 bp (zbir brojilaca, ne prosek procenata)', async () => {
      const d = await days();
      expect(sumOccupancy(d)).toEqual({ total: 12, outOfService: 2, ownerUse: 1, channel: 2, sold: 3, expected: 2, available: 9, occupancyBp: 5556, soldOnlyBp: 3333 });
      const average = Math.round(d.reduce((acc, r) => acc + (r.occupancyBp ?? 0), 0) / d.length);
      expect(average).toBe(6250); // the wrong formula gives this, not 5556
    });

    it('maintenance i other smanjuju available kao outOfService, owner_use kao ownerUse, channel ga ne smanjuje', async () => {
      const [first, second, third] = await days();
      expect([first.outOfService, first.ownerUse, first.channel, first.available]).toEqual([0, 1, 1, 2]); // owner_use: 3 - 1
      expect([second.outOfService, second.ownerUse, second.channel, second.available]).toEqual([1, 0, 1, 2]); // maintenance: 3 - 1, not 3 - 2
      expect([third.outOfService, third.ownerUse, third.channel, third.available]).toEqual([1, 0, 0, 2]); // reason other
    });

    it('channel + outOfService + ownerUse je jednako inventory_day.blocked na svakom redu', async () => {
      const ledger = await fd.sql<{ day: string; blocked: number }>(
        `SELECT day::text AS day, sum(blocked)::int AS blocked FROM inventory_day WHERE property_id = $1 GROUP BY day ORDER BY day`,
        [fx.propertyId],
      );
      expect(ledger).toHaveLength(4);
      expect((await days()).map((d) => ({ day: d.day, blocked: d.channel + d.outOfService + d.ownerUse }))).toEqual(ledger);
    });

    it('sold je broj noći boravaka u kući ili odjavljenih, a expected broj noći najavljenih', async () => {
      const nights = async (statuses: string) =>
        (
          await fd.sql<{ n: number }>(
            `SELECT count(s.id)::int AS n
               FROM generate_series('2026-11-02'::date, '2026-11-05'::date, interval '1 day') AS g(d)
               LEFT JOIN stay s ON s.property_id = $1 AND s.status = ANY(string_to_array($2, ','))
                               AND s.arrival <= g.d AND s.departure > g.d
              GROUP BY g.d ORDER BY g.d`,
            [fx.propertyId, statuses],
          )
        ).map((r) => r.n);
      expect(await nights('in_house,checked_out')).toEqual([1, 1, 1, 0]);
      expect(await nights('expected')).toEqual([0, 0, 1, 1]);
      const d = await days();
      expect(d.map((x) => x.sold)).toEqual([1, 1, 1, 0]);
      expect(d.map((x) => x.expected)).toEqual([0, 0, 1, 1]); // S2 is announced, not sold
    });

    it('noć odlaska nije prodata noć', async () => {
      const [{ departure }] = await fd.sql<{ departure: string }>(`SELECT departure::text AS departure FROM stay WHERE id = $1`, [fx.s1.stayId]);
      expect(departure).toBe('2026-11-05');
      // 11-05 holds only S2 (11-04 -> 11-06, expected): S1 left that morning, so nothing is sold.
      const [night] = await days('2026-11-05', '2026-11-06');
      expect([night.sold, night.expected]).toEqual([0, 1]);
    });

    it('dan bez reda u inventory_day ima total aktivnih jedinica i sold 0', async () => {
      const d = await days('2026-12-01', '2026-12-03');
      expect(d.map((r) => [r.day, r.total, r.sold, r.available])).toEqual([
        ['2026-12-01', 3, 0, 3],
        ['2026-12-02', 3, 0, 3],
      ]);
    });

    it('po jedinici: A-1 prodato 3, A-2 maintenance 1 i owner_use 1, B1 other 1 i kanal 2, "Bez jedinice" 2 najavljene', async () => {
      expect(await units()).toEqual([
        { unitId: fx.a1, unitTypeId: fx.typeId, name: 'A-1', typeName: 'Tip A', soldNights: 3, expectedNights: 0, outOfServiceNights: 0, ownerUseNights: 0, channelNights: 0, availableNights: 4, occupancyBp: 7500 },
        { unitId: fx.a2, unitTypeId: fx.typeId, name: 'A-2', typeName: 'Tip A', soldNights: 0, expectedNights: 0, outOfServiceNights: 1, ownerUseNights: 1, channelNights: 0, availableNights: 2, occupancyBp: 0 },
        { unitId: fx.b1, unitTypeId: null, name: 'B1', typeName: null, soldNights: 0, expectedNights: 0, outOfServiceNights: 1, ownerUseNights: 0, channelNights: 2, availableNights: 3, occupancyBp: 6667 },
        { unitId: null, unitTypeId: fx.typeId, name: 'Bez jedinice', typeName: 'Tip A', soldNights: 0, expectedNights: 2, outOfServiceNights: 0, ownerUseNights: 0, channelNights: 0, availableNights: 0, occupancyBp: null },
      ]);
    });

    it('po jedinici: period koji seče boravak i blokove uzima samo noći unutar sebe (oba kraja)', async () => {
      const cells = async (from: string, to: string) =>
        (await units(from, to)).map((r) => [r.name, r.soldNights, r.expectedNights, r.outOfServiceNights, r.ownerUseNights, r.channelNights, r.availableNights]);
      // One night in the middle: S1 (11-02 -> 11-05) gives 1, maintenance (11-03 -> 11-04) 1, channel (11-02 -> 11-04) 1;
      // S2 arrives on 11-04 (not before the end of the range): no "Bez jedinice" row.
      expect(await cells('2026-11-03', '2026-11-04')).toEqual([
        ['A-1', 1, 0, 0, 0, 0, 1],
        ['A-2', 0, 0, 1, 0, 0, 0],
        ['B1', 0, 0, 0, 0, 1, 1],
      ]);
      // The range starts before everything: only the first night of S1, the owner_use night and the first channel night fit.
      expect(await cells('2026-11-01', '2026-11-03')).toEqual([
        ['A-1', 1, 0, 0, 0, 0, 2],
        ['A-2', 0, 0, 0, 1, 0, 1],
        ['B1', 0, 0, 0, 0, 1, 2],
      ]);
      // The range starts where the maintenance block and the channel block end (their last night is 11-03): they give nothing.
      expect(await cells('2026-11-04', '2026-11-05')).toEqual([
        ['A-1', 1, 0, 0, 0, 0, 1],
        ['A-2', 0, 0, 0, 0, 0, 1],
        ['B1', 0, 0, 1, 0, 0, 0],
        ['Bez jedinice', 0, 1, 0, 0, 0, 0],
      ]);
    });

    it('po jedinici: za periode koji seku boravak i blokove zbir po jedinicama jednak je zbiru po danima (svih šest veličina)', async () => {
      const sums = async (from: string, to: string) => {
        const r = sumOccupancy(await days(from, to));
        const byUnit = await units(from, to);
        const s = (pick: (x: (typeof byUnit)[number]) => number) => byUnit.reduce((acc, x) => acc + pick(x), 0);
        return {
          perDay: [r.sold, r.expected, r.channel, r.outOfService, r.ownerUse, r.available],
          perUnit: [s((x) => x.soldNights), s((x) => x.expectedNights), s((x) => x.channelNights), s((x) => x.outOfServiceNights), s((x) => x.ownerUseNights), s((x) => x.availableNights)],
        };
      };
      // sold, expected, channel, outOfService, ownerUse, available (worked out by hand from the fixture)
      const middle = await sums('2026-11-03', '2026-11-04');
      expect(middle.perDay).toEqual([1, 0, 1, 1, 0, 2]);
      expect(middle.perUnit).toEqual(middle.perDay);
      const before = await sums('2026-11-01', '2026-11-03'); // 11-01 has no ledger row: 3 active units
      expect(before.perDay).toEqual([1, 0, 1, 0, 1, 5]);
      expect(before.perUnit).toEqual(before.perDay);
      const after = await sums('2026-11-04', '2026-11-05');
      expect(after.perDay).toEqual([1, 1, 0, 1, 0, 2]);
      expect(after.perUnit).toEqual(after.perDay);
    });

    it('po jedinici: zbir prodatih, najavljenih i raspoloživih noći jednak je zbiru po danima', async () => {
      const byUnit = await units();
      const sum = (pick: (r: (typeof byUnit)[number]) => number) => byUnit.reduce((acc, r) => acc + pick(r), 0);
      const range = sumOccupancy(await days());
      expect([sum((r) => r.soldNights), sum((r) => r.expectedNights), sum((r) => r.availableNights)]).toEqual([3, 2, 9]);
      expect([range.sold, range.expected, range.available]).toEqual([3, 2, 9]);
    });

    it('raspoložive noći po jedinici i po danu daju isti broj za isti mesec dok se broj aktivnih jedinica u mesecu ne menja', async () => {
      const [from, to] = ['2026-11-01', '2026-12-01'];
      const range = sumOccupancy(await days(from, to));
      // 3 units x 30 nights, minus maintenance 1, other 1 and owner_use 1.
      expect(range.available).toBe(87);
      expect((await units(from, to)).reduce((acc, r) => acc + r.availableNights, 0)).toBe(87);
    });

    it('drugi propertyId daje nule: svaki upit ima property_id', async () => {
      const stranger = randomUUID();
      expect((await days(FROM, TO, stranger)).map((d) => [d.total, d.sold, d.outOfService, d.channel])).toEqual([
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ]);
      expect(await units(FROM, TO, stranger)).toEqual([]);
    });

    it('tuđi objekat ne menja rezultat (ni jedan upit ne gubi property_id na tabeli ili spoju)', async () => {
      const beforeDays = await days();
      const beforeUnits = await units();
      await withForeignProperty(fd, async (foreign) => {
        // The foreign data is there and counted for the foreign id: 3 sold, 1 channel on its two days.
        const own = await days(FROM, '2026-11-04', foreign);
        expect(own.map((d) => [d.total, d.sold, d.channel])).toEqual([
          [5, 3, 1],
          [5, 3, 1],
        ]);
        expect(JSON.stringify(await days())).toBe(JSON.stringify(beforeDays));
        expect(JSON.stringify(await units())).toBe(JSON.stringify(beforeUnits));
        // The foreign stay without a unit (announced, foreign type) is its own "Bez jedinice" row and never ours:
        // without s.property_id in the `nights` CTE it would show up here as a second row for another type.
        expect((await units(FROM, TO, foreign)).find((r) => r.unitId === null)).toMatchObject({ unitTypeId: expect.any(String), expectedNights: 2 });
        const bez = (await units()).filter((r) => r.unitId === null);
        expect(bez).toHaveLength(1);
        expect(bez[0]).toMatchObject({ unitTypeId: fx.typeId, expectedNights: 2, soldNights: 0 });
        // A foreign stay that is only announced is counted for the foreign id and never for ours.
        await fd.sql(`UPDATE stay SET status = 'expected' WHERE property_id = $1`, [foreign]);
        expect((await days(FROM, '2026-11-04', foreign)).map((d) => d.expected)).toEqual([2, 2]);
        expect(JSON.stringify(await days())).toBe(JSON.stringify(beforeDays));
        expect(JSON.stringify(await units())).toBe(JSON.stringify(beforeUnits));
      });
    });
  });

  describe('changes of the fixture', () => {
    beforeEach(async () => {
      fx = await buildReportsFixture(fd);
    });

    it('jedinica deaktivirana usred opsega: po danu 9 raspoloživih noći, po jedinici 7 (po jedinici se broji samo sadašnje stanje)', async () => {
      // Direct SQL: the API refuses to deactivate a unit while its block is not over. The ledger keeps each
      // day as it was (total 3), the per-unit row of the inactive unit has no available nights at all.
      await fd.sql(`UPDATE unit SET active = false WHERE id = $1`, [fx.a2]);
      const perDay = sumOccupancy(await days()).available;
      const perUnit = (await units()).map((r) => [r.name, r.availableNights]);
      expect(perDay).toBe(9);
      expect(perUnit).toEqual([['A-1', 4], ['A-2', 0], ['B1', 3], ['Bez jedinice', 0]]); // 4 + 0 + 3
      // The documented difference: the schema keeps no history of when a unit was active, so the per-unit rows
      // count today's state for the whole range and cannot match the ledger days. The service must not show both as one number.
      const unitSum = perUnit.reduce((acc, [, n]) => acc + (n as number), 0);
      expect(unitSum).toBe(7);
      expect(unitSum).not.toBe(perDay);
    });

    it('sold nikad nije ispod 0: više najavljenih noći nego što knjiga drži (SQL) daje 0, ne negativan broj', async () => {
      // The ledger is emptied while S1 (in house) and S2 (announced) stay: 0 - 1 would be -1 on 11-02..11-05.
      await fd.sql(`UPDATE inventory_day SET sold = 0 WHERE property_id = $1`, [fx.propertyId]);
      const d = await days();
      expect(d.map((x) => x.expected)).toEqual([0, 0, 1, 1]);
      expect(d.map((x) => x.sold)).toEqual([0, 0, 0, 0]);
      expect(d.every((x) => x.occupancyBp === null || x.occupancyBp >= 0)).toBe(true);
    });

    it('najavljen boravak sa dodeljenom jedinicom: soldNights 0, expectedNights 3 (S1 pre prijave)', async () => {
      // Direct SQL: S1 is back to "announced" (before check-in); the ledger still counts it as a live stay.
      await fd.sql(`UPDATE stay SET status = 'expected' WHERE id = $1`, [fx.s1.stayId]);
      expect((await units()).find((r) => r.unitId === fx.a1)).toMatchObject({ soldNights: 0, expectedNights: 3 });
      expect((await days()).map((d) => [d.sold, d.expected])).toEqual([[0, 1], [0, 1], [0, 2], [0, 1]]);
      expect((await units()).find((r) => r.unitId === null)).toMatchObject({ soldNights: 0, expectedNights: 2 });
    });

    it('otkazan boravak ne ulazi ni u sold ni u expected (otkaži S2: 11-04 i 11-05 gube najavu)', async () => {
      expect((await days()).map((d) => d.expected)).toEqual([0, 0, 1, 1]);
      const res = await fd.post(`/reservations/${fx.s2.reservationId}/cancel`, { version: fx.s2.version }, fd.manager);
      expect(res.status).toBe(200);
      expect((await days()).map((d) => [d.sold, d.expected])).toEqual([[1, 0], [1, 0], [1, 0], [0, 0]]);
      expect((await units()).find((r) => r.unitId === null)).toBeUndefined();
    });

    it('no-show ne ulazi ni u sold ni u expected (zatvaranje dana 11-04 prevodi S2 u no_show)', async () => {
      expect((await fd.post('/business-day/close', { day: '2026-11-04' })).status).toBe(200);
      const [{ status }] = await fd.sql<{ status: string }>(`SELECT status FROM stay WHERE id = $1`, [fx.s2.stayId]);
      expect(status).toBe('no_show');
      expect((await days()).map((d) => [d.sold, d.expected])).toEqual([[1, 0], [1, 0], [1, 0], [0, 0]]);
      expect(sumOccupancy(await days()).sold).toBe((await units()).reduce((acc, r) => acc + r.soldNights, 0));
    });

    it('odjavljen boravak se broji kao prodat (i po danima i po jedinici)', async () => {
      // Direct SQL: the status alone is under test, the ledger stays as it is.
      await fd.sql(`UPDATE stay SET status = 'checked_out' WHERE id = $1`, [fx.s1.stayId]);
      expect((await days()).map((d) => d.sold)).toEqual([1, 1, 1, 0]);
      expect((await units()).find((r) => r.unitId === fx.a1)).toMatchObject({ soldNights: 3, expectedNights: 0 });
    });

    it('deaktivirana jedinica sa istorijom: red postoji, availableNights 0, occupancyBp null', async () => {
      // Direct SQL: the API refuses to deactivate a unit while its block is not over.
      await fd.sql(`UPDATE unit SET active = false WHERE id = $1`, [fx.a2]);
      const row = (await units()).find((r) => r.unitId === fx.a2);
      expect(row).toMatchObject({ name: 'A-2', outOfServiceNights: 1, soldNights: 0, availableNights: 0, occupancyBp: null });
    });
  });
});
