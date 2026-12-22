import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';
import { buildReportsFixture, type ReportsFixture } from './reports-fixture';

// The CSV export of the reports (plan 2026-12-23-izvestaji.md, Task 6): the same routes with
// ?format=csv. Format, protection against formulas, amounts only where the JSON has them, licence.

const OCC = '/reports/occupancy?from=2026-11-02&to=2026-11-06';
const REV = '/reports/revenue?from=2026-11-02&to=2026-11-05';
const TAX = '/reports/tourist-tax?from=2026-11-02&to=2026-11-05';
const DAILY = '/reports/daily?from=2026-11-02&to=2026-11-05';
const csv = (url: string) => `${url}&format=csv`;
const ALL = [OCC, REV, TAX, DAILY];

/** The cells of a CSV body: quotes removed, "" resolved, a line break inside quotes kept, BOM dropped. */
function parseCsv(body: string): string[][] {
  const text = body.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ';') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) throw new Error('csv does not end with CRLF');
  return rows;
}

describe('reports CSV export (e2e)', () => {
  let fd: FrontDesk;
  let fx: ReportsFixture;

  async function taxLine(amountMinor: number, businessDate: string): Promise<void> {
    const [{ id: folioId }] = await fd.sql<{ id: string }>(`SELECT id FROM folio WHERE stay_id = $1`, [fx.s1.stayId]);
    await fd.sql(
      `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type)
       VALUES ($1, $2, 'tourist_tax', 'Boravišna taksa', $3, NULL, $4::date, NULL, 'manual')`,
      [fx.propertyId, folioId, amountMinor, businessDate],
    );
  }

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  describe('format', () => {
    beforeAll(async () => {
      fx = await buildReportsFixture(fd);
      await taxLine(30_000, '2026-11-03');
    });

    it('occupancy: starts with a BOM, header as in the plan, rows end with CRLF, Content-Type text/csv; charset=utf-8', async () => {
      const res = await fd.get(csv(OCC));
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/csv; charset=utf-8/);
      const body = res.text;
      expect(body.startsWith('\uFEFF')).toBe(true);
      expect(body.endsWith('\r\n')).toBe(true);
      expect(body.replace(/\r\n/g, '').includes('\n')).toBe(false); // no bare line feed
      const lines = body.slice(1).split('\r\n');
      expect(lines[0]).toBe(
        '"Dan";"Jedinica u prodaji";"Van prodaje";"Vlasnik koristi";"Preko kanala";"Prodato";"Najavljeno";"Raspoloživo";"Popunjenost %";"Samo naše %"',
      );
      expect(lines[1]).toBe('"2026-11-02";3;0;1;1;1;0;2;100,00;50,00'); // owner_use takes one unit out of the 3
      expect(lines[3]).toBe('"2026-11-04";3;1;0;0;1;1;2;50,00;50,00'); // S2 is announced (expected), not sold
      expect(lines[5]).toBe(''); // the empty line between the two tables
      expect(lines[6]).toBe('"Jedinica";"Tip";"Prodato";"Najavljeno";"Van prodaje";"Vlasnik koristi";"Preko kanala";"Raspoloživo";"Popunjenost %"');
      expect(lines).toContain('"A-1";"Tip A";3;0;0;0;0;4;75,00');
      expect(lines).toContain('"A-2";"Tip A";0;0;1;1;0;2;0,00');
    });

    it('revenue: 1_666_666 of accommodation without VAT is 16666,66 and 2_110_000 gross in total is 21100,00', async () => {
      const rows = parseCsv((await fd.get(csv(REV), fd.manager)).text);
      const total = rows.find((r) => r[0] === 'Ukupno')!;
      expect(total[4]).toBe('16666,66'); // Smeštaj osnovica
      expect(total[8]).toBe('21100,00'); // Ukupno bruto
      expect(rows[0]).toEqual(['Period', 'Kompletan', 'Smeštaj bruto', 'Smeštaj PDV', 'Smeštaj osnovica', 'Ostalo bruto', 'Ostalo PDV', 'Ostalo osnovica', 'Ukupno bruto', 'Ukupno PDV', 'Ukupno osnovica']);
      expect(rows.find((r) => r[0] === 'Jedinica')).toEqual(['Jedinica', 'Smeštaj bruto', 'Smeštaj osnovica', 'Ostalo bruto', 'Ostalo osnovica', 'Ukupno bruto', 'Ukupno osnovica']);
    });

    it('every file has no-store, nosniff and an attachment name that holds only the kind and the dates', async () => {
      for (const [url, kind] of [
        [OCC, 'popunjenost'],
        [REV, 'prihod'],
        [TAX, 'taksa'],
        [DAILY, 'dani'],
      ] as const) {
        const res = await fd.get(csv(url), fd.manager);
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        const disposition = res.headers['content-disposition'];
        expect(disposition).toMatch(/^attachment; filename="izvestaj-[a-zšđčćž]+-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv"$/);
        expect(disposition).toContain(`izvestaj-${kind}-2026-11-02_`);
      }
    });

    it('the exported occupancy adds up: Raspoloživo = Jedinica u prodaji - Van prodaje - Vlasnik koristi, by day and by unit', async () => {
      const rows = parseCsv((await fd.get(csv(OCC))).text);
      const dayHeader = rows[0];
      const col = (header: string[], name: string) => header.indexOf(name);
      expect(dayHeader).toEqual(expect.arrayContaining(['Vlasnik koristi', 'Najavljeno']));
      const days = rows.slice(1, 5);
      for (const r of days) {
        const n = (name: string) => Number(r[col(dayHeader, name)]);
        expect(n('Jedinica u prodaji') - n('Van prodaje') - n('Vlasnik koristi')).toBe(n('Raspoloživo'));
      }
      // A non-zero owner column is in the file (the fixture has one owner night), so the check above is not 0 = 0 - 0.
      expect(days.some((r) => Number(r[col(dayHeader, 'Vlasnik koristi')]) > 0)).toBe(true);
      const unitHeader = rows.find((r) => r[0] === 'Jedinica')!;
      expect(unitHeader).toEqual(expect.arrayContaining(['Vlasnik koristi', 'Najavljeno']));
      const units = rows.slice(rows.indexOf(unitHeader) + 1);
      for (const r of units.filter((u) => u[0] !== 'Bez jedinice')) {
        const n = (name: string) => Number(r[col(unitHeader, name)]);
        expect(4 - n('Van prodaje') - n('Vlasnik koristi')).toBe(n('Raspoloživo')); // the range has 4 nights
      }
    });

    it('the CSV has the same numbers as the JSON for the same range', async () => {
      const json = (await fd.get(OCC)).body;
      const rows = parseCsv((await fd.get(csv(OCC))).text);
      expect(rows.slice(1, 1 + json.days.length)).toEqual(
        json.days.map((d: { day: string; total: number; outOfService: number; ownerUse: number; channel: number; sold: number; expected: number; available: number }) => [
          d.day,
          String(d.total),
          String(d.outOfService),
          String(d.ownerUse),
          String(d.channel),
          String(d.sold),
          String(d.expected),
          String(d.available),
          expect.stringMatching(/^\d+,\d{2}$/),
          expect.stringMatching(/^\d+,\d{2}$/),
        ]),
      );
      const revenue = (await fd.get(REV, fd.manager)).body;
      const revRows = parseCsv((await fd.get(csv(REV), fd.manager)).text);
      // Written apart from formatMinor on purpose, and with the sign kept for -1..-99 (Math.trunc(-5 / 100) is -0).
      const minor = (m: number) => `${m < 0 ? '-' : ''}${Math.floor(Math.abs(m) / 100)},${String(Math.abs(m) % 100).padStart(2, '0')}`;
      revenue.periods.forEach((p: { period: string; total: { grossMinor: number } }, i: number) => {
        expect([revRows[1 + i][0], revRows[1 + i][8]]).toEqual([p.period, minor(p.total.grossMinor)]);
      });
    });
  });

  describe('formula protection and amounts', () => {
    beforeEach(async () => {
      fx = await buildReportsFixture(fd);
    });

    const rename = (id: string, name: string) => fd.sql(`UPDATE unit SET name = $1 WHERE id = $2`, [name, id]);

    it('a unit named =HYPERLINK("http://x","y") comes out as \'=HYPERLINK(""http://x"",""y"") inside quotes', async () => {
      await rename(fx.a1, '=HYPERLINK("http://x","y")');
      const body = (await fd.get(csv(OCC))).text;
      expect(body).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
      expect(body).not.toContain(`"=HYPERLINK`);
    });

    it('names +cmd|\' /C calc\'!A0, -2+3, @SUM(1), tab then =1 and a space then =1 get the prefix in occupancy and revenue', async () => {
      for (const name of ["+cmd|' /C calc'!A0", '-2+3', '@SUM(1)', '\t=1', ' =1']) {
        await rename(fx.a1, name);
        const occ = parseCsv((await fd.get(csv(OCC))).text);
        expect(occ.map((r) => r[0])).toContain(`'${name}`);
        const rev = parseCsv((await fd.get(csv(REV), fd.manager)).text);
        expect(rev.map((r) => r[0])).toContain(`'${name}`);
      }
    });

    it('a carriage return at the start of a name is a line break flattened to a space and still gets the prefix, even when no formula follows', async () => {
      for (const [name, cellText] of [
        ['\r=1', "' =1"],
        ['\rabc', "' abc"],
        ['\r\n=1', "' =1"],
      ]) {
        await rename(fx.a1, name);
        const occ = parseCsv((await fd.get(csv(OCC))).text);
        expect([name, occ.map((r) => r[0]).includes(cellText)]).toEqual([name, true]);
      }
    });

    it('a name with a semicolon, a quote and a line break stays one cell in one row', async () => {
      await rename(fx.a1, 'A;"B"\nC');
      const rows = parseCsv((await fd.get(csv(OCC))).text);
      const row = rows.find((r) => r[0].startsWith('A;'))!;
      expect(row[0]).toBe('A;"B" C');
      // The unit section has its own header ("Jedinica", 9 columns), narrower than the day section.
      const unitHeader = rows.find((r) => r[0] === 'Jedinica')!;
      expect(row).toHaveLength(unitHeader.length);
    });

    it('the name of a type is protected like the name of a unit', async () => {
      await fd.sql(`UPDATE unit_type SET name = jsonb_build_object('sr', $1::text) WHERE id = $2`, ['=1+1', fx.typeId]);
      const rows = parseCsv((await fd.get(csv(OCC))).text);
      expect(rows.find((r) => r[0] === 'A-1')![1]).toBe("'=1+1");
    });

    it('a negative amount (a correction) is -1100,00: a number, no prefix, no quotes', async () => {
      const res = await fd.post(`/folio-lines/${fx.chargeLineId}/reverse`, { reason: 'Pogrešan unos', key: 'reports-csv-reverse-01' }, fd.manager);
      expect(res.status).toBe(201);
      const body = (await fd.get(csv(REV), fd.manager)).text;
      expect(body).toContain(';-1100,00;');
      expect(body).not.toContain(`'-1100,00`);
      expect(body).not.toContain('"-1100,00"');
    });

    it('receptionist: tourist-tax and daily CSV have no amount column and no amount', async () => {
      await taxLine(30_000, '2026-11-03');
      const tax = parseCsv((await fd.get(csv(TAX))).text);
      expect(tax[0]).toEqual(['Period', 'Noći odraslih', 'Noći dece']);
      expect(tax.every((r) => r.length === 3)).toBe(true);
      const daily = parseCsv((await fd.get(csv(DAILY))).text);
      expect(daily[0]).toEqual(['Dan', 'Način', 'Dolasci', 'Odlasci', 'U objektu', 'Nisu došli']);
      expect(daily.slice(1).every((r) => r.length === 6)).toBe(true);
    });

    it('manager: tourist-tax CSV has Zaduženo (a charge, not a payment), with 30000 minor as 300,00', async () => {
      await taxLine(30_000, '2026-11-03');
      const tax = parseCsv((await fd.get(csv(TAX), fd.manager)).text);
      expect(tax[0]).toEqual(['Period', 'Noći odraslih', 'Noći dece', 'Zaduženo']);
      expect(tax.find((r) => r[0] === '2026-11-03')).toEqual(['2026-11-03', '2', '1', '300,00']);
      const daily = parseCsv((await fd.get(csv(DAILY), fd.manager)).text);
      expect(daily[0].slice(0, 7)).toEqual(['Dan', 'Način', 'Dolasci', 'Odlasci', 'U objektu', 'Nisu došli', 'Smeštaj']);
      expect(daily[1][6]).toBe('10000,00');
    });
  });

  describe('access', () => {
    beforeAll(async () => {
      fx = await buildReportsFixture(fd);
    });

    it('receptionist: revenue CSV is 403 forbidden_role, occupancy CSV is 200', async () => {
      const revenue = await fd.get(csv(REV));
      expect([revenue.status, revenue.body.code]).toEqual([403, 'forbidden_role']);
      expect((await fd.get(csv(OCC))).status).toBe(200);
    });

    it('housekeeping is 403 on all four CSV, and a request without a session is 401', async () => {
      for (const url of ALL) {
        expect([url, (await fd.get(csv(url), fd.housekeeping)).status]).toEqual([url, 403]);
        expect([url, (await fd.get(csv(url), '')).status]).toEqual([url, 401]);
      }
    });

    it('format=xlsx is 422 validation_failed on all four, and format=json is the JSON answer', async () => {
      for (const url of ALL) {
        const res = await fd.get(`${url}&format=xlsx`, fd.manager);
        expect([url, res.status, res.body.code]).toEqual([url, 422, 'validation_failed']);
      }
      const json = await fd.get(`${OCC}&format=json`);
      expect([json.status, Array.isArray(json.body.days)]).toEqual([200, true]);
    });

    it('without hotel.folio: revenue CSV is 403 module_not_licensed', async () => {
      await fd.reset({ modules: ['hotel.core'] });
      const res = await fd.get(csv(REV), fd.manager);
      expect([res.status, res.body.code]).toEqual([403, 'module_not_licensed']);
      expect((await fd.get(csv(OCC), fd.manager)).status).toBe(200);
    });

    it('after expiry all four CSV are 200 (reading); without hotel.folio revenue stays 403 module_not_licensed', async () => {
      await fd.reset();
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
      for (const url of ALL) {
        const res = await fd.get(csv(url), fd.manager);
        expect([url, res.status, res.headers['content-type']?.startsWith('text/csv')]).toEqual([url, 200, true]);
      }
      await fd.reset({ modules: ['hotel.core'] });
      fd.shiftLicence(400 * DAY_MS);
      const res = await fd.get(csv(REV), fd.manager);
      expect([res.status, res.body.code]).toEqual([403, 'module_not_licensed']);
    });
  });
});
