import { sql } from 'drizzle-orm';
import { vatOf } from '../src/folio/documents.service';
import { DB, type Db } from '../src/db/tokens';
import { occupancyDays, sumOccupancy } from '../src/reports/occupancy.queries';
import { perUnitMinor } from '../src/reports/report-math';
import { otherChargesRows, revenueRows, revenueRowsSql, splitRow, type RevenueRow } from '../src/reports/revenue.queries';
import { startFrontDesk, type FrontDesk } from './front-desk';
import { buildReportsFixture, withForeignProperty, type ReportsFixture } from './reports-fixture';

// Revenue, VAT, ADR and RevPAR over folio_line (plan 2026-12-23-izvestaji.md, Task 3). The expected numbers
// are worked out by hand from the fixture (see the plan): 1_000_000 x 2000 / 12000 = 166_666,67 -> 166_667.

const FROM = '2026-11-02';
const TO = '2026-11-05'; // 11-04 is the open business day and has no postings yet

const row = (r: Partial<RevenueRow>): RevenueRow => ({
  day: '2026-11-03',
  unitId: null,
  unitTypeId: null,
  kind: 'service',
  vatRateBp: 1000,
  noShow: false,
  grossMinor: 110_000,
  ...r,
});
const sum = (rows: RevenueRow[], pick: (r: RevenueRow) => number) => rows.reduce((acc, r) => acc + pick(r), 0);

describe('reports: revenue queries (e2e)', () => {
  let fd: FrontDesk;
  let fx: ReportsFixture;
  const db = () => fd.app.get<Db>(DB);
  const rows = (from = FROM, to = TO, property = fx.propertyId) => revenueRows(db(), property, from, to);

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  describe('fixture as it is built', () => {
    beforeAll(async () => {
      fx = await buildReportsFixture(fd);
    });

    it('bruto, PDV i osnovica po danu slažu se sa tabelom', async () => {
      const r = await rows();
      expect(r.map((x) => [x.day, x.kind, x.vatRateBp, x.grossMinor])).toEqual([
        ['2026-11-02', 'accommodation', 2000, 1_000_000],
        ['2026-11-03', 'accommodation', 2000, 1_000_000],
        ['2026-11-03', 'service', 1000, 110_000],
      ]);
      // 1_000_000 x 2000 / 12000 = 166_666,67 -> 166_667 (a VAT taken as gross x rate / 10000 would be 200_000).
      expect(r.map((x) => splitRow(x, true))).toEqual([
        { grossMinor: 1_000_000, vatMinor: 166_667, netMinor: 833_333, unrated: false },
        { grossMinor: 1_000_000, vatMinor: 166_667, netMinor: 833_333, unrated: false },
        { grossMinor: 110_000, vatMinor: 10_000, netMinor: 100_000, unrated: false },
      ]);
      const split = r.map((x) => splitRow(x, true));
      expect([sum(r, (x) => x.grossMinor), split.reduce((a, s) => a + s.vatMinor, 0), split.reduce((a, s) => a + s.netMinor, 0)]).toEqual([
        2_110_000, 343_334, 1_766_666,
      ]);
    });

    it('splitRow se poklapa sa vatOf za iste linije', () => {
      const samples = [
        { grossMinor: 3, vatRateBp: 2000, vat: 1, base: 2 },
        { grossMinor: 120_000, vatRateBp: 2000, vat: 20_000, base: 100_000 },
        { grossMinor: 1_000_000, vatRateBp: 1000, vat: 90_909, base: 909_091 },
      ];
      for (const s of samples) {
        const split = splitRow(row({ grossMinor: s.grossMinor, vatRateBp: s.vatRateBp }), true);
        expect([split.vatMinor, split.netMinor]).toEqual([s.vat, s.base]);
        const own = vatOf([{ amountMinor: s.grossMinor, vatRateBp: s.vatRateBp }], true);
        expect([own?.[0].vatMinor, own?.[0].baseMinor]).toEqual([s.vat, s.base]);
      }
    });

    it('ne-obveznik PDV-a: osnovica je jednaka bruto, PDV 0', () => {
      expect(splitRow(row({ grossMinor: 1_000_000, vatRateBp: 2000 }), false)).toEqual({
        grossMinor: 1_000_000,
        netMinor: 1_000_000,
        vatMinor: 0,
        unrated: false,
      });
    });

    it('obveznik sa linijom bez stope: grupa ostaje bruto i splitRow vraća unrated true', () => {
      expect(splitRow(row({ grossMinor: 5_000, vatRateBp: null }), true)).toEqual({
        grossMinor: 5_000,
        netMinor: 5_000,
        vatMinor: 0,
        unrated: true,
      });
      // Not a payer: no rate is no problem.
      expect(splitRow(row({ grossMinor: 5_000, vatRateBp: null }), false).unrated).toBe(false);
    });

    it('prihod po jedinici: A-1 ima 1_000_000 + 1_000_000 smeštaja i 110_000 usluge, red bez jedinice nema ništa', async () => {
      const r = await rows();
      const of = (unitId: string | null, kind: string) => sum(r.filter((x) => x.unitId === unitId && x.kind === kind), (x) => x.grossMinor);
      expect([of(fx.a1, 'accommodation'), of(fx.a1, 'service')]).toEqual([2_000_000, 110_000]);
      expect(r.filter((x) => x.unitId === null)).toEqual([]);
      expect(r.every((x) => x.unitTypeId === fx.typeId)).toBe(true);
    });

    it('zbir po jedinicama jednak je zbiru po danima na minor', async () => {
      const r = await rows();
      const net = (xs: RevenueRow[]) => xs.reduce((a, x) => a + splitRow(x, true).netMinor, 0);
      const byDay = [...new Set(r.map((x) => x.day))].map((d) => net(r.filter((x) => x.day === d)));
      const byUnit = [...new Set(r.map((x) => x.unitId))].map((u) => net(r.filter((x) => x.unitId === u)));
      expect([byDay.reduce((a, b) => a + b, 0), byUnit.reduce((a, b) => a + b, 0)]).toEqual([1_766_666, 1_766_666]);
    });

    it('ADR 833_333 i RevPAR 416_667 za [11-02, 11-04), a otvoreni dan 11-04 ne ulazi u imenilac', async () => {
      const through = '2026-11-04'; // the open business day: its nights are not posted yet
      const accommodation = (await rows(FROM, through)).filter((x) => x.kind === 'accommodation' && !x.noShow);
      const net = accommodation.reduce((a, x) => a + splitRow(x, true).netMinor, 0);
      const occupancy = sumOccupancy(await occupancyDays(db(), fx.propertyId, FROM, through));
      expect([net, occupancy.sold, occupancy.available]).toEqual([1_666_666, 2, 4]); // available: 3 - 1 owner_use, 3 - 1 maintenance
      expect(perUnitMinor(net, occupancy.sold)).toBe(833_333);
      expect(perUnitMinor(net, occupancy.available)).toBe(416_667); // 416_666,5 half away from zero
    });

    it('zbir roomRevenue iz business_day.report za zatvorene dane jednak je smeštaju (bruto) iz revenueRows', async () => {
      const closed = await fd.sql<{ room: string }>(
        `SELECT report->>'roomRevenueMinor' AS room FROM business_day
          WHERE property_id = $1 AND status = 'closed' AND day >= '2026-11-02' AND day < '2026-11-04' ORDER BY day`,
        [fx.propertyId],
      );
      expect(closed.map((c) => Number(c.room))).toEqual([1_000_000, 1_000_000]);
      const accommodation = (await rows(FROM, '2026-11-04')).filter((x) => x.kind === 'accommodation');
      expect(sum(accommodation, (x) => x.grossMinor)).toBe(2_000_000);
    });

    it('plan upita može da koristi folio_line_business_date_idx', async () => {
      // Shows that the index exists and serves the range, not that the planner always picks it.
      const plan = await db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL enable_seqscan = off`);
        const { rows: lines } = await tx.execute<{ 'QUERY PLAN': string }>(sql`EXPLAIN ${revenueRowsSql(fx.propertyId, FROM, TO)}`);
        return lines.map((l) => l['QUERY PLAN']).join('\n');
      });
      // The node of the index is followed by its condition, which holds the property and both ends of the range.
      expect(plan).toMatch(/folio_line_business_date_idx[^\n]*\n\s*Index Cond:[^\n]*property_id[^\n]*business_date[^\n]*business_date/);
    });

    it('tuđi objekat ne menja rezultat, a svoj ID vidi svoje linije', async () => {
      const before = JSON.stringify([await rows(), await otherChargesRows(db(), fx.propertyId, FROM, TO)]);
      await withForeignProperty(fd, async (foreign) => {
        expect((await rows(FROM, TO, foreign)).map((x) => [x.day, x.kind, x.grossMinor])).toEqual([['2026-11-02', 'accommodation', 9_999_999]]);
        expect(await otherChargesRows(db(), foreign, FROM, TO)).toEqual([{ day: '2026-11-03', kind: 'tourist_tax', grossMinor: 7_777_777 }]);
        expect(JSON.stringify([await rows(), await otherChargesRows(db(), fx.propertyId, FROM, TO)])).toBe(before);
      });
    });
  });

  describe('changes of the fixture', () => {
    beforeEach(async () => {
      fx = await buildReportsFixture(fd);
    });

    const reverseCharge = async () => {
      const res = await fd.post(`/folio-lines/${fx.chargeLineId}/reverse`, { reason: 'Pogrešan unos', key: 'reports-reverse-01' }, fd.manager);
      expect(res.status).toBe(201);
    };

    it('ispravka linije ulazi uz vrstu originala (service je 0 za opseg, smeštaj se ne menja, nema vrste correction)', async () => {
      await reverseCharge();
      const r = await rows();
      expect(r.map((x) => x.kind)).not.toContain('correction');
      expect(sum(r.filter((x) => x.kind === 'service'), (x) => x.grossMinor)).toBe(0);
      expect(sum(r.filter((x) => x.kind === 'accommodation'), (x) => x.grossMinor)).toBe(2_000_000);
      // The correction keeps the rate of the original, so the VAT nets out too.
      expect(sum(r.filter((x) => x.kind === 'service'), (x) => splitRow(x, true).vatMinor)).toBe(0);
    });

    it('ispravka sa kasnijim poslovnim datumom ulazi na svoj dan, ne na dan originala', async () => {
      await reverseCharge();
      const service = (await rows()).filter((x) => x.kind === 'service');
      expect(service.map((x) => [x.day, x.grossMinor, x.vatRateBp])).toEqual([
        ['2026-11-03', 110_000, 1000],
        ['2026-11-04', -110_000, 1000],
      ]);
      // The day of the original still shows its charge.
      expect(sum((await rows('2026-11-03', '2026-11-04')).filter((x) => x.kind === 'service'), (x) => x.grossMinor)).toBe(110_000);
    });

    it('no-show naknada nosi noShow true i ne ulazi u ADR', async () => {
      expect((await fd.put('/settings/business', { noShowCharge: 'first_night' })).status).toBe(200);
      expect((await fd.post('/business-day/close', { day: '2026-11-04' })).status).toBe(200);
      const r = await rows();
      expect(r.filter((x) => x.noShow)).toEqual([
        { day: '2026-11-04', unitId: null, unitTypeId: fx.typeId, kind: 'accommodation', vatRateBp: 2000, noShow: true, grossMinor: 1_000_000 },
      ]);
      const net = (xs: RevenueRow[]) => xs.reduce((a, x) => a + splitRow(x, true).netMinor, 0);
      const accommodation = r.filter((x) => x.kind === 'accommodation');
      const sold = sumOccupancy(await occupancyDays(db(), fx.propertyId, FROM, TO)).sold;
      expect(sold).toBe(3); // the no-show gave its nights back
      expect(perUnitMinor(net(accommodation.filter((x) => !x.noShow)), sold)).toBe(833_333);
      // With the no-show charge: (3 x 833_333 + 833_333) / 3 = 3_333_332 / 3 = 1_111_110,67, rounded up.
      expect(perUnitMinor(net(accommodation), sold)).toBe(1_111_111);
    });

    it('boravišna taksa i depozit nisu prihod', async () => {
      const [{ id: folioId }] = await fd.sql<{ id: string }>(`SELECT id FROM folio WHERE stay_id = $1`, [fx.s1.stayId]);
      await fd.sql(
        `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type)
         VALUES ($1, $2, 'tourist_tax', 'Taksa', 30000, NULL, '2026-11-03', NULL, 'manual'),
                ($1, $2, 'deposit', 'Depozit', 50000, NULL, '2026-11-03', NULL, 'manual')`,
        [fx.propertyId, folioId],
      );
      expect(sum(await rows(), (x) => x.grossMinor)).toBe(2_110_000); // as before
      expect(await otherChargesRows(db(), fx.propertyId, FROM, TO)).toEqual([
        { day: '2026-11-03', kind: 'deposit', grossMinor: 50_000 },
        { day: '2026-11-03', kind: 'tourist_tax', grossMinor: 30_000 },
      ]);
    });

    it('granice opsega: linija na poslovnom datumu from ulazi, na to ne ulazi (to je isključiv)', async () => {
      const [{ id: folioId }] = await fd.sql<{ id: string }>(`SELECT id FROM folio WHERE stay_id = $1`, [fx.s1.stayId]);
      for (const [day, amount] of [['2026-11-01', 1], ['2026-11-02', 20], ['2026-11-04', 300], ['2026-11-05', 4000]] as const) {
        await fd.sql(
          `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type)
           VALUES ($1, $2, 'fee', 'Granica', $3, 2000, $4::date, NULL, 'manual')`,
          [fx.propertyId, folioId, amount, day],
        );
      }
      const fees = (await rows(FROM, TO)).filter((x) => x.kind === 'fee');
      expect(fees.map((x) => [x.day, x.grossMinor])).toEqual([
        ['2026-11-02', 20], // the first day of the range is in
        ['2026-11-04', 300], // the last day before `to` is in
      ]); // 11-01 (before from) and 11-05 (exactly `to`) are out
    });

    it('no-show naknada koja je ispravljena ostaje no-show i sa stopom originala (izvor i stopa dolaze sa originala)', async () => {
      const [{ id: folioId }] = await fd.sql<{ id: string }>(`SELECT id FROM folio WHERE stay_id = $1`, [fx.s1.stayId]);
      const [{ id: original }] = await fd.sql<{ id: string }>(
        `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type)
         VALUES ($1, $2, 'fee', 'No-show', 4000, 2000, '2026-11-03', NULL, 'no_show') RETURNING id`,
        [fx.propertyId, folioId],
      );
      // The correction has its own source ('reversal') and no rate: both must be taken from the original.
      await fd.sql(
        `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type, reverses_line_id)
         VALUES ($1, $2, 'correction', 'Ispravka', -4000, NULL, '2026-11-04', NULL, 'reversal', $3)`,
        [fx.propertyId, folioId, original],
      );
      const fees = (await rows()).filter((x) => x.kind === 'fee');
      expect(fees.map((x) => [x.day, x.noShow, x.vatRateBp, x.grossMinor])).toEqual([
        ['2026-11-03', true, 2000, 4000],
        ['2026-11-04', true, 2000, -4000],
      ]);
    });

    it('storno neparnog iznosa: 3 minor pri 2000 bp je tačno pola, a ispravka mora da poništi PDV originala', async () => {
      const original = splitRow(row({ day: '2026-11-03', grossMinor: 3, vatRateBp: 2000 }), true);
      const reversal = splitRow(row({ day: '2026-11-04', grossMinor: -3, vatRateBp: 2000 }), true);
      expect([original.vatMinor, original.netMinor]).toEqual([1, 2]); // @platform/money rounds .5 up (Math.round)
      // The same Math.round gives -0 for -0.5, so a plain vatOf would leave 1 of VAT after the storno.
      expect([reversal.vatMinor, reversal.netMinor]).toEqual([-1, -2]);
      expect(original.vatMinor + reversal.vatMinor).toBe(0);
      expect(original.netMinor + reversal.netMinor).toBe(0);
    });

    it('izveštaj sabira PDV po grupi, dokument po stopi: razlika do 1 minor po grupi je poznata', () => {
      // Two groups of 3 minor at 2000 bp (two days): the report gives 1 + 1, one document with both lines gives round(0,5 x 2) = 1.
      const lines = [row({ day: '2026-11-02', grossMinor: 3, vatRateBp: 2000 }), row({ day: '2026-11-03', grossMinor: 3, vatRateBp: 2000 })];
      expect(lines.reduce((acc, l) => acc + splitRow(l, true).vatMinor, 0)).toBe(2);
      expect(vatOf(lines.map((l) => ({ amountMinor: l.grossMinor, vatRateBp: l.vatRateBp })), true)?.[0].vatMinor).toBe(1);
    });

    it('linija bez stope ostaje svoja grupa: vatRateBp null, splitRow je bruto i unrated', async () => {
      const [{ id: folioId }] = await fd.sql<{ id: string }>(`SELECT id FROM folio WHERE stay_id = $1`, [fx.s1.stayId]);
      await fd.sql(
        `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type)
         VALUES ($1, $2, 'fee', 'Bez stope', 5000, NULL, '2026-11-03', NULL, 'manual')`,
        [fx.propertyId, folioId],
      );
      const unrated = (await rows()).filter((x) => x.vatRateBp === null);
      expect(unrated.map((x) => [x.kind, x.grossMinor])).toEqual([['fee', 5_000]]);
      expect(splitRow(unrated[0], true)).toMatchObject({ grossMinor: 5_000, netMinor: 5_000, vatMinor: 0, unrated: true });
    });
  });
});
