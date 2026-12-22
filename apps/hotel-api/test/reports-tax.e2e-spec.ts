import { DB, type Db } from '../src/db/tokens';
import { personNights, touristTaxCollected } from '../src/reports/tax.queries';
import { startFrontDesk, type FrontDesk } from './front-desk';
import { buildReportsFixture, withForeignProperty, type ReportsFixture } from './reports-fixture';

// Person-nights and the tourist tax collected (plan 2026-12-23-izvestaji.md, Task 4). Nothing writes a
// tourist_tax line yet (e-Turista is phase 1c), so the lines of the tax tests are inserted by SQL.

describe('reports: person-nights and tourist tax queries (e2e)', () => {
  let fd: FrontDesk;
  let fx: ReportsFixture;
  const db = () => fd.app.get<Db>(DB);
  const nights = (from: string, to: string, property = fx.propertyId) => personNights(db(), property, from, to);
  const tax = (from: string, to: string, property = fx.propertyId) => touristTaxCollected(db(), property, from, to);

  const folioOf = async (stayId: string) =>
    (await fd.sql<{ id: string }>(`SELECT id FROM folio WHERE stay_id = $1`, [stayId]))[0].id;
  /** A tourist_tax line (manual), or the correction of `reverses` when given. Returns its id. */
  async function taxLine(amountMinor: number, businessDate: string, reverses?: string): Promise<string> {
    const folioId = await folioOf(fx.s1.stayId);
    const [{ id }] = await fd.sql<{ id: string }>(
      `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type, reverses_line_id)
       VALUES ($1, $2, $3, 'Boravišna taksa', $4, NULL, $5::date, NULL, $6, $7) RETURNING id`,
      [fx.propertyId, folioId, reverses ? 'correction' : 'tourist_tax', amountMinor, businessDate, reverses ? 'reversal' : 'manual', reverses ?? null],
    );
    return id;
  }

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  describe('fixture as it is built', () => {
    beforeAll(async () => {
      fx = await buildReportsFixture(fd);
    });

    it('noći po osobi: 2 odrasle i 1 dete po danu za S1, S2 se ne broji jer je expected', async () => {
      const n = await nights('2026-11-02', '2026-11-04');
      expect(n).toEqual([
        { day: '2026-11-02', adultNights: 2, childNights: 1 },
        { day: '2026-11-03', adultNights: 2, childNights: 1 },
      ]);
      expect([n.reduce((a, d) => a + d.adultNights, 0), n.reduce((a, d) => a + d.childNights, 0)]).toEqual([4, 2]);
      // With S2 (expected, 11-04 -> 11-06) counted, 11-04 would show 4 adults.
      expect((await nights('2026-11-04', '2026-11-05'))[0]).toEqual({ day: '2026-11-04', adultNights: 2, childNights: 1 });
    });

    it('noć odlaska se ne broji', async () => {
      const n = await nights('2026-11-02', '2026-11-06');
      expect(n.map((d) => [d.day, d.adultNights, d.childNights])).toEqual([
        ['2026-11-02', 2, 1],
        ['2026-11-03', 2, 1],
        ['2026-11-04', 2, 1],
        ['2026-11-05', 0, 0], // S1 leaves that morning; S2 has not arrived
      ]);
    });

    it('boravak koji prelazi početak i kraj opsega se seče na opseg', async () => {
      // S1 is 11-02 -> 11-05: the range 11-03 .. 11-04 takes one night of it, no more.
      expect(await nights('2026-11-03', '2026-11-04')).toEqual([{ day: '2026-11-03', adultNights: 2, childNights: 1 }]);
    });

    it('bez ijedne tourist_tax linije collectedMinor je 0 za svaki dan, a ne greška', async () => {
      expect(await tax('2026-11-02', '2026-11-04')).toEqual([
        { day: '2026-11-02', collectedMinor: 0 },
        { day: '2026-11-03', collectedMinor: 0 },
      ]);
    });
  });

  describe('changes of the fixture', () => {
    beforeEach(async () => {
      fx = await buildReportsFixture(fd);
    });

    it('otkazan i no-show boravak se ne broji, odjavljen se broji', async () => {
      const total = async () => (await nights('2026-11-02', '2026-11-04')).map((d) => d.adultNights);
      expect(await total()).toEqual([2, 2]);
      for (const status of ['cancelled', 'no_show']) {
        await fd.sql(`UPDATE stay SET status = $1 WHERE id = $2`, [status, fx.s1.stayId]);
        expect(await total()).toEqual([0, 0]);
      }
      await fd.sql(`UPDATE stay SET status = 'checked_out' WHERE id = $1`, [fx.s1.stayId]);
      expect(await total()).toEqual([2, 2]);
    });

    it('naplaćena taksa: ispravka se oduzima na svoj dan, 11-03 je 30_000', async () => {
      await taxLine(30_000, '2026-11-03');
      const second = await taxLine(20_000, '2026-11-03');
      await taxLine(-20_000, '2026-11-03', second);
      expect(await tax('2026-11-02', '2026-11-04')).toEqual([
        { day: '2026-11-02', collectedMinor: 0 },
        { day: '2026-11-03', collectedMinor: 30_000 },
      ]);
    });

    it('ispravka sa kasnijim poslovnim datumom ne menja dan originala', async () => {
      const original = await taxLine(20_000, '2026-11-03');
      await taxLine(-20_000, '2026-11-04', original);
      expect(await tax('2026-11-03', '2026-11-05')).toEqual([
        { day: '2026-11-03', collectedMinor: 20_000 },
        { day: '2026-11-04', collectedMinor: -20_000 },
      ]);
    });

    it('tuđi objekat se ne računa', async () => {
      await taxLine(30_000, '2026-11-03');
      const before = JSON.stringify([await nights('2026-11-02', '2026-11-04'), await tax('2026-11-02', '2026-11-04')]);
      await withForeignProperty(fd, async (foreign) => {
        // The foreign stay (4 adults, 2 children, in house) and its tax line are there for its own id only.
        expect((await nights('2026-11-02', '2026-11-04', foreign)).map((d) => [d.adultNights, d.childNights])).toEqual([
          [4, 2],
          [4, 2],
        ]);
        expect((await tax('2026-11-02', '2026-11-04', foreign)).map((d) => d.collectedMinor)).toEqual([0, 7_777_777]);
        expect(JSON.stringify([await nights('2026-11-02', '2026-11-04'), await tax('2026-11-02', '2026-11-04')])).toBe(before);
      });
    });
  });
});
