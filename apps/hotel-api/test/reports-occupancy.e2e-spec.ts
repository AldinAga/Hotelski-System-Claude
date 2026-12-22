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
        { day: '2026-11-02', total: 3, outOfService: 0, ownerUse: 1, channel: 1, sold: 1, available: 2, occupancyBp: 10000, soldOnlyBp: 5000 },
        { day: '2026-11-03', total: 3, outOfService: 1, ownerUse: 0, channel: 1, sold: 1, available: 2, occupancyBp: 10000, soldOnlyBp: 5000 },
        { day: '2026-11-04', total: 3, outOfService: 1, ownerUse: 0, channel: 0, sold: 2, available: 2, occupancyBp: 10000, soldOnlyBp: 10000 },
        { day: '2026-11-05', total: 3, outOfService: 0, ownerUse: 0, channel: 0, sold: 1, available: 3, occupancyBp: 3333, soldOnlyBp: 3333 },
      ]);
    });

    it('zbir za opseg je 5 prodatih, 9 raspoloživih, 7778 bp (zbir brojilaca, ne prosek procenata)', async () => {
      const d = await days();
      expect(sumOccupancy(d)).toEqual({ total: 12, outOfService: 2, ownerUse: 1, channel: 2, sold: 5, available: 9, occupancyBp: 7778, soldOnlyBp: 5556 });
      const average = Math.round(d.reduce((acc, r) => acc + (r.occupancyBp ?? 0), 0) / d.length);
      expect(average).toBe(8333); // the wrong formula gives this, not 7778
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

    it('sold je jednako broju noći živih boravaka u opsegu', async () => {
      const nights = await fd.sql<{ day: string; n: number }>(
        `SELECT g.d::date::text AS day, count(s.id)::int AS n
           FROM generate_series('2026-11-02'::date, '2026-11-05'::date, interval '1 day') AS g(d)
           LEFT JOIN stay s ON s.property_id = $1 AND s.status IN ('expected', 'in_house', 'checked_out')
                           AND s.arrival <= g.d AND s.departure > g.d
          GROUP BY 1 ORDER BY 1`,
        [fx.propertyId],
      );
      expect(nights.map((r) => r.n)).toEqual([1, 1, 2, 1]);
      expect((await days()).map((d) => d.sold)).toEqual(nights.map((r) => r.n));
    });

    it('noć odlaska nije prodata noć', async () => {
      const [{ departure }] = await fd.sql<{ departure: string }>(`SELECT departure::text AS departure FROM stay WHERE id = $1`, [fx.s1.stayId]);
      expect(departure).toBe('2026-11-05');
      // 11-05 holds only S2 (11-04 -> 11-06): S1 left that morning.
      expect((await days('2026-11-05', '2026-11-06'))[0].sold).toBe(1);
    });

    it('dan bez reda u inventory_day ima total aktivnih jedinica i sold 0', async () => {
      const d = await days('2026-12-01', '2026-12-03');
      expect(d.map((r) => [r.day, r.total, r.sold, r.available])).toEqual([
        ['2026-12-01', 3, 0, 3],
        ['2026-12-02', 3, 0, 3],
      ]);
    });

    it('po jedinici: A-1 prodato 3, A-2 maintenance 1 i owner_use 1, B1 other 1 i kanal 2, "Bez jedinice" 2', async () => {
      expect(await units()).toEqual([
        { unitId: fx.a1, unitTypeId: fx.typeId, name: 'A-1', typeName: 'Tip A', soldNights: 3, outOfServiceNights: 0, ownerUseNights: 0, channelNights: 0, availableNights: 4, occupancyBp: 7500 },
        { unitId: fx.a2, unitTypeId: fx.typeId, name: 'A-2', typeName: 'Tip A', soldNights: 0, outOfServiceNights: 1, ownerUseNights: 1, channelNights: 0, availableNights: 2, occupancyBp: 0 },
        { unitId: fx.b1, unitTypeId: null, name: 'B1', typeName: null, soldNights: 0, outOfServiceNights: 1, ownerUseNights: 0, channelNights: 2, availableNights: 3, occupancyBp: 6667 },
        { unitId: null, unitTypeId: fx.typeId, name: 'Bez jedinice', typeName: 'Tip A', soldNights: 2, outOfServiceNights: 0, ownerUseNights: 0, channelNights: 0, availableNights: 0, occupancyBp: null },
      ]);
    });

    it('po jedinici: period koji seče boravak i blokove uzima samo noći unutar sebe (oba kraja)', async () => {
      const cells = async (from: string, to: string) =>
        (await units(from, to)).map((r) => [r.name, r.soldNights, r.outOfServiceNights, r.ownerUseNights, r.channelNights, r.availableNights]);
      // One night in the middle: S1 (11-02 -> 11-05) gives 1, maintenance (11-03 -> 11-04) 1, channel (11-02 -> 11-04) 1;
      // S2 arrives on 11-04 (not before the end of the range): no "Bez jedinice" row.
      expect(await cells('2026-11-03', '2026-11-04')).toEqual([
        ['A-1', 1, 0, 0, 0, 1],
        ['A-2', 0, 1, 0, 0, 0],
        ['B1', 0, 0, 0, 1, 1],
      ]);
      // The range starts before everything: only the first night of S1, the owner_use night and the first channel night fit.
      expect(await cells('2026-11-01', '2026-11-03')).toEqual([
        ['A-1', 1, 0, 0, 0, 2],
        ['A-2', 0, 0, 1, 0, 1],
        ['B1', 0, 0, 0, 1, 2],
      ]);
      // The range starts where the maintenance block and the channel block end (their last night is 11-03): they give nothing.
      expect(await cells('2026-11-04', '2026-11-05')).toEqual([
        ['A-1', 1, 0, 0, 0, 1],
        ['A-2', 0, 0, 0, 0, 1],
        ['B1', 0, 1, 0, 0, 0],
        ['Bez jedinice', 1, 0, 0, 0, 0],
      ]);
    });

    it('po jedinici: zbir prodatih noći jednak je zbiru po danima', async () => {
      const byUnit = (await units()).reduce((acc, r) => acc + r.soldNights, 0);
      expect(byUnit).toBe(5);
      expect(byUnit).toBe(sumOccupancy(await days()).sold);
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
      });
    });
  });

  describe('changes of the fixture', () => {
    beforeEach(async () => {
      fx = await buildReportsFixture(fd);
    });

    it('otkazan boravak ne ulazi u sold (otkaži S2: 11-04 pada na 1)', async () => {
      const res = await fd.post(`/reservations/${fx.s2.reservationId}/cancel`, { version: fx.s2.version }, fd.manager);
      expect(res.status).toBe(200);
      expect((await days()).map((d) => d.sold)).toEqual([1, 1, 1, 0]);
      expect((await units()).find((r) => r.unitId === null)).toBeUndefined();
    });

    it('no-show ne ulazi u sold (zatvaranje dana 11-04 prevodi S2 u no_show)', async () => {
      expect((await fd.post('/business-day/close', { day: '2026-11-04' })).status).toBe(200);
      const [{ status }] = await fd.sql<{ status: string }>(`SELECT status FROM stay WHERE id = $1`, [fx.s2.stayId]);
      expect(status).toBe('no_show');
      expect((await days()).map((d) => d.sold)).toEqual([1, 1, 1, 0]);
      expect(sumOccupancy(await days()).sold).toBe((await units()).reduce((acc, r) => acc + r.soldNights, 0));
    });

    it('deaktivirana jedinica sa istorijom: red postoji, availableNights 0, occupancyBp null', async () => {
      // Direct SQL: the API refuses to deactivate a unit while its block is not over.
      await fd.sql(`UPDATE unit SET active = false WHERE id = $1`, [fx.a2]);
      const row = (await units()).find((r) => r.unitId === fx.a2);
      expect(row).toMatchObject({ name: 'A-2', outOfServiceNights: 1, soldNights: 0, availableNights: 0, occupancyBp: null });
    });
  });
});
