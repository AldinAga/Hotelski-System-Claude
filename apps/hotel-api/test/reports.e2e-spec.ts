import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { ROLES } from '../src/auth/auth.guard';
import { CLOCK, type Clock } from '../src/common/clock';
import { PropertyContext } from '../src/common/property-context';
import { DB, type Db } from '../src/db/tokens';
import { LegalProfileService } from '../src/legal/legal-profile.service';
import { SAFE_MODE_ALLOWED } from '../src/licensing/safe-mode';
import { ReportsController } from '../src/reports/reports.controller';
import { ReportsService } from '../src/reports/reports.service';
import { createTestApp, type TestApp } from './app';
import { seedUser, sessionCookieFor } from './auth-helpers';
import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';
import { buildReportsFixture, FOREIGN_DAY_REVENUE, withForeignProperty, type ReportsFixture } from './reports-fixture';
import { discoverRoutes } from './routes';

// The report routes (plan 2026-12-23-izvestaji.md, Task 5): numbers of the shared fixture, roles
// (amounts only for the owner and the manager), licence (read only after expiry, module still checked),
// isolation from a second property, range checks. Expected numbers are worked out by hand from the
// fixture, see test/reports-occupancy.e2e-spec.ts, reports-revenue.e2e-spec.ts and reports-tax.e2e-spec.ts.

const OCC = '/reports/occupancy?from=2026-11-02&to=2026-11-06';
const REV = '/reports/revenue?from=2026-11-02&to=2026-11-05';
const TAX = '/reports/tourist-tax?from=2026-11-02&to=2026-11-05';
const DAILY = '/reports/daily?from=2026-11-02&to=2026-11-05';
const ALL = [OCC, REV, TAX, DAILY];

/** Every key of a JSON value, at any depth. */
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]);
  return [];
}

describe('reports routes (e2e)', () => {
  let fd: FrontDesk;
  let fx: ReportsFixture;

  /** A tourist_tax line (manual), or the correction of `reverses`. The app writes none yet (e-Turista is 1c). */
  async function taxLine(amountMinor: number, businessDate: string, reverses?: string): Promise<string> {
    const [{ id: folioId }] = await fd.sql<{ id: string }>(`SELECT id FROM folio WHERE stay_id = $1`, [fx.s1.stayId]);
    const [{ id }] = await fd.sql<{ id: string }>(
      `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type, reverses_line_id)
       VALUES ($1, $2, $3, 'Boravišna taksa', $4, NULL, $5::date, NULL, $6, $7) RETURNING id`,
      [fx.propertyId, folioId, reverses ? 'correction' : 'tourist_tax', amountMinor, businessDate, reverses ? 'reversal' : 'manual', reverses ?? null],
    );
    return id;
  }

  beforeAll(async () => {
    fd = await startFrontDesk();
    fx = await buildReportsFixture(fd);
    // 30_000 and 20_000 on 11-03, the second one reversed: charged 30_000.
    await taxLine(30_000, '2026-11-03');
    const second = await taxLine(20_000, '2026-11-03');
    await taxLine(-20_000, '2026-11-03', second);
  });
  afterAll(() => fd.close());

  describe('content', () => {
    it('occupancy: the answer matches the table of the plan (days, totals, units)', async () => {
      const res = await fd.get(OCC);
      expect(res.status).toBe(200);
      expect(res.body.days).toEqual([
        { day: '2026-11-02', total: 3, outOfService: 0, ownerUse: 1, channel: 1, sold: 1, expected: 0, available: 2, occupancyBp: 10000, soldOnlyBp: 5000 },
        { day: '2026-11-03', total: 3, outOfService: 1, ownerUse: 0, channel: 1, sold: 1, expected: 0, available: 2, occupancyBp: 10000, soldOnlyBp: 5000 },
        { day: '2026-11-04', total: 3, outOfService: 1, ownerUse: 0, channel: 0, sold: 1, expected: 1, available: 2, occupancyBp: 5000, soldOnlyBp: 5000 },
        { day: '2026-11-05', total: 3, outOfService: 0, ownerUse: 0, channel: 0, sold: 0, expected: 1, available: 3, occupancyBp: 0, soldOnlyBp: 0 },
      ]);
      expect(res.body.totals).toEqual({ total: 12, outOfService: 2, ownerUse: 1, channel: 2, sold: 3, expected: 2, available: 9, occupancyBp: 5556, soldOnlyBp: 3333 });
      const unit = (name: string) => res.body.units.find((u: { name: string }) => u.name === name);
      expect(unit('A-1')).toMatchObject({ soldNights: 3, availableNights: 4 });
      expect(unit('A-2')).toMatchObject({ outOfServiceNights: 1, ownerUseNights: 1, availableNights: 2, soldNights: 0 });
      expect(unit('B1')).toMatchObject({ channelNights: 2, outOfServiceNights: 1, availableNights: 3 });
      expect(unit('Bez jedinice')).toMatchObject({ soldNights: 0, expectedNights: 2 });
    });

    it('revenue: totals, ADR 833_333, RevPAR 416_667, throughDay 2026-11-04, the open day is not complete', async () => {
      const res = await fd.get(REV, fd.manager);
      expect(res.status).toBe(200);
      const b = res.body;
      expect(b).toMatchObject({ granularity: 'day', throughDay: '2026-11-04', currency: 'RSD', vatPayer: true, vatIncomplete: false, unratedGrossMinor: 0 });
      expect(b.totals).toMatchObject({
        total: { grossMinor: 2_110_000, vatMinor: 343_334, netMinor: 1_766_666 },
        soldNights: 2,
        availableNights: 4, // 11-02 and 11-03 only: 2 + 2, the owner's night and the maintenance night are not for sale
        adrMinor: 833_333,
        revparMinor: 416_667, // 1_666_666 / 4 = 416_666.5, half up
        noShowNetMinor: 0,
      });
      expect(b.notRevenue).toEqual({ touristTaxMinor: 30_000, depositMinor: 0 });
      expect(b.periods.map((p: { period: string; complete: boolean }) => [p.period, p.complete])).toEqual([
        ['2026-11-02', true],
        ['2026-11-03', true],
        ['2026-11-04', false],
      ]);
      expect(b.periods[0].accommodation).toEqual({ grossMinor: 1_000_000, vatMinor: 166_667, netMinor: 833_333 });
      expect(b.periods[1].other).toEqual({ grossMinor: 110_000, vatMinor: 10_000, netMinor: 100_000 });
      expect(b.kinds.service).toEqual({ grossMinor: 110_000, vatMinor: 10_000, netMinor: 100_000 });
      expect(b.kinds.pos).toEqual({ grossMinor: 0, vatMinor: 0, netMinor: 0 });
    });

    it('revenue by month: one period 2026-11-01 whose sum equals the sum of the days', async () => {
      const days = (await fd.get(REV, fd.manager)).body;
      const month = (await fd.get(`${REV}&granularity=month`, fd.manager)).body;
      expect(month.periods).toHaveLength(1);
      expect(month.periods[0]).toMatchObject({ period: '2026-11-01', complete: false });
      expect(month.periods[0].total).toEqual(days.totals.total);
      expect(month.periods[0].accommodation).toEqual({ grossMinor: 2_000_000, vatMinor: 333_334, netMinor: 1_666_666 });
    });

    it('revenue: the units match the queries and their sum equals the sum of the periods', async () => {
      const b = (await fd.get(REV, fd.manager)).body;
      const a1 = b.units.find((u: { name: string }) => u.name === 'A-1');
      expect(a1.accommodation.grossMinor).toBe(2_000_000);
      expect(a1.other.grossMinor).toBe(110_000);
      expect(b.units).toHaveLength(1); // nothing is booked on A-2, B1 or on a stay without a unit
      const sum = (rows: Array<{ total: { grossMinor: number; netMinor: number; vatMinor: number } }>, key: 'grossMinor' | 'netMinor' | 'vatMinor') =>
        rows.reduce((acc, r) => acc + r.total[key], 0);
      for (const key of ['grossMinor', 'netMinor', 'vatMinor'] as const) expect(sum(b.units, key)).toBe(sum(b.periods, key));
    });

    it('tourist-tax: person-nights and the amount charged on folios, throughDay 2026-11-04', async () => {
      const b = (await fd.get(TAX, fd.manager)).body;
      expect(b.throughDay).toBe('2026-11-04');
      expect(b.periods).toEqual([
        { period: '2026-11-02', adultNights: 2, childNights: 1, chargedMinor: 0 },
        { period: '2026-11-03', adultNights: 2, childNights: 1, chargedMinor: 30_000 },
        { period: '2026-11-04', adultNights: 0, childNights: 0, chargedMinor: 0 },
      ]);
      expect(b.totals).toEqual({ adultNights: 4, childNights: 2, chargedMinor: 30_000 });
    });

    it('daily: the two closed days with roomRevenueMinor 1_000_000 each', async () => {
      const rows = (await fd.get(DAILY, fd.manager)).body as Array<Record<string, unknown>>;
      expect(rows.map((r) => [r.day, r.mode, r.roomRevenueMinor])).toEqual([
        ['2026-11-02', 'manual', 1_000_000],
        ['2026-11-03', 'manual', 1_000_000],
      ]);
      expect(rows[0]).toEqual(expect.objectContaining({ arrivals: expect.any(Number), departures: expect.any(Number), inHouse: expect.any(Number), noShows: 0 }));
    });
  });

  describe('roles', () => {
    it('receptionist reads occupancy, tourist-tax and daily, but revenue is 403 forbidden_role', async () => {
      for (const url of [OCC, TAX, DAILY]) expect([url, (await fd.get(url)).status]).toEqual([url, 200]);
      const revenue = await fd.get(REV);
      expect([revenue.status, revenue.body.code]).toEqual([403, 'forbidden_role']);
    });

    it('receptionist gets tourist-tax without amounts: no chargedMinor key anywhere, nights 4 and 2', async () => {
      const b = (await fd.get(TAX)).body;
      expect(b.totals).toEqual({ adultNights: 4, childNights: 2 });
      expect('chargedMinor' in b.totals).toBe(false);
      for (const p of b.periods) expect('chargedMinor' in p).toBe(false);
      expect(keysOf(b).filter((k) => k.endsWith('Minor'))).toEqual([]);
    });

    it('receptionist gets daily without amounts, but with arrivals, departures, inHouse and noShows', async () => {
      const rows = (await fd.get(DAILY)).body as Array<Record<string, unknown>>;
      expect(rows).toHaveLength(2);
      for (const r of rows) {
        expect(Object.keys(r).sort()).toEqual(['arrivals', 'closedAt', 'day', 'departures', 'inHouse', 'mode', 'noShows']);
      }
    });

    it('occupancy has no field that ends in Minor, for any role', async () => {
      for (const cookie of [fd.owner, fd.manager, fd.receptionist]) {
        const res = await fd.get(OCC, cookie);
        expect(res.status).toBe(200);
        expect(keysOf(res.body).filter((k) => k.endsWith('Minor'))).toEqual([]);
      }
    });

    it('manager and owner get the same amounts in tourist-tax and daily', async () => {
      for (const url of [TAX, DAILY]) {
        const manager = await fd.get(url, fd.manager);
        const owner = await fd.get(url, fd.owner);
        expect(owner.body).toEqual(manager.body);
      }
      expect((await fd.get(TAX, fd.owner)).body.totals.chargedMinor).toBe(30_000);
      expect((await fd.get(DAILY, fd.owner)).body.map((r: { roomRevenueMinor: number }) => r.roomRevenueMinor)).toEqual([1_000_000, 1_000_000]);
    });

    it('the service builds no amounts for the receptionist: includeAmounts=false sends no query over folio_line', async () => {
      const seen: string[] = [];
      const dialect = new PgDialect();
      const real = fd.app.get<Db>(DB);
      // Records the text of every statement the service runs inside its transaction.
      const counting = {
        transaction: (fn: (tx: unknown) => Promise<unknown>, config: unknown) =>
          (real.transaction as (f: (tx: unknown) => Promise<unknown>, c: unknown) => Promise<unknown>)(
            (tx) =>
              fn(
                new Proxy(tx as object, {
                  get: (target, prop, receiver) =>
                    prop === 'execute'
                      ? (query: SQL) => {
                          seen.push(dialect.sqlToQuery(query).sql);
                          return (target as Db).execute(query);
                        }
                      : Reflect.get(target, prop, receiver),
                }),
              ),
            config,
          ),
      } as unknown as Db;
      const service = new ReportsService(counting, fd.app.get<Clock>(CLOCK), fd.app.get(PropertyContext), fd.app.get(LegalProfileService));
      const touching = () => seen.filter((s) => s.includes('folio_line')).length;

      const without = await service.touristTax('2026-11-02', '2026-11-05', undefined, false);
      expect(seen.length).toBeGreaterThan(0); // the wrapper does see the statements
      expect(touching()).toBe(0);
      expect('chargedMinor' in without.totals).toBe(false);

      const withAmounts = await service.touristTax('2026-11-02', '2026-11-05', undefined, true);
      expect(touching()).toBeGreaterThan(0); // positive control
      expect(withAmounts.totals.chargedMinor).toBe(30_000);
    });

    it('housekeeping is 403 forbidden_role on all four routes', async () => {
      for (const url of ALL) {
        const res = await fd.get(url, fd.housekeeping);
        expect([url, res.status, res.body.code]).toEqual([url, 403, 'forbidden_role']);
      }
    });

    it('manager and owner read all four', async () => {
      for (const cookie of [fd.manager, fd.owner]) for (const url of ALL) expect([url, (await fd.get(url, cookie)).status]).toEqual([url, 200]);
    });

    it('a request without a session is 401 on all four', async () => {
      for (const url of ALL) expect([url, (await fd.get(url, '')).status]).toEqual([url, 401]);
    });
  });

  describe('classification', () => {
    it('every route of ReportsController has @LicensedAction and @Roles on its handler, and none is unlicensed', () => {
      const routes = discoverRoutes(fd.app).filter((r) => r.path.startsWith('/reports/'));
      expect(routes.map((r) => `${r.method} ${r.path} ${r.annotated && !r.unlicensed ? `${r.module}:${r.action}` : 'UNCLASSIFIED'}`).sort()).toEqual([
        'GET /reports/daily hotel.folio:business_day.view',
        'GET /reports/occupancy hotel.core:report.occupancy',
        'GET /reports/revenue hotel.folio:report.revenue',
        'GET /reports/tourist-tax hotel.folio:report.tax',
      ]);
      const proto = ReportsController.prototype as unknown as Record<string, object>;
      const roles = (name: string) => Reflect.getMetadata(ROLES, proto[name]) as string[] | undefined;
      expect(roles('occupancy')).toEqual(['owner', 'manager', 'receptionist']);
      expect(roles('revenue')).toEqual(['owner', 'manager']);
      expect(roles('touristTax')).toEqual(['owner', 'manager', 'receptionist']);
      expect(roles('daily')).toEqual(['owner', 'manager', 'receptionist']);
    });

    it('SAFE_MODE_ALLOWED has exactly report.occupancy, report.revenue and report.tax among report.* actions', () => {
      expect([...SAFE_MODE_ALLOWED].filter((a) => a.startsWith('report.')).sort()).toEqual(['report.occupancy', 'report.revenue', 'report.tax']);
    });
  });

  describe('isolation and ranges', () => {
    it('a second property in the same database changes none of the four reports', async () => {
      const fetchAll = async () => JSON.stringify(await Promise.all(ALL.map(async (url) => (await fd.get(url, fd.manager)).body)));
      const before = await fetchAll(); // the property id is cached by now: no ORDER BY in PropertyContext
      await withForeignProperty(fd, async () => {
        expect(await fetchAll()).toBe(before);
      });
      expect(await fetchAll()).toBe(before);
    });

    it('the business days of a second property (a closed 2026-11-02 of 8_888_888, an open 2026-11-20) reach neither daily nor throughDay', async () => {
      // Mutations caught: deleting `property_id = ${propertyId} AND` from daily() in reports.service.ts puts a third row
      // (the foreign 2026-11-02, 8_888_888) into the list; deleting it from the open-day query in snapshot() makes the
      // open day 2026-11-20 (our rows were rewritten after the foreign ones, see the fixture), so throughDay is 2026-11-05.
      await withForeignProperty(fd, async () => {
        for (const cookie of [fd.manager, fd.receptionist]) {
          const rows = (await fd.get(DAILY, cookie)).body as Array<{ day: string; roomRevenueMinor?: number }>;
          expect(rows.map((r) => r.day)).toEqual(['2026-11-02', '2026-11-03']);
          expect(JSON.stringify(rows)).not.toContain(String(FOREIGN_DAY_REVENUE));
        }
        const managerRows = (await fd.get(DAILY, fd.manager)).body as Array<{ roomRevenueMinor: number }>;
        expect(managerRows.map((r) => r.roomRevenueMinor)).toEqual([1_000_000, 1_000_000]);
        for (const url of [REV, TAX]) {
          expect([url, (await fd.get(url, fd.manager)).body.throughDay]).toEqual([url, '2026-11-04']);
        }
      });
    });

    it('a second property in the same database changes none of the four CSV files either (owner, manager and receptionist)', async () => {
      const csvAll = async () =>
        JSON.stringify(
          await Promise.all(
            [fd.owner, fd.manager, fd.receptionist].flatMap((cookie) =>
              ALL.map(async (url) => {
                const res = await fd.get(`${url}&format=csv`, cookie);
                return [res.status, res.text];
              }),
            ),
          ),
        );
      const before = await csvAll();
      expect(before).toContain('Zaduženo'); // the owner's and the manager's tax file has the amount column
      await withForeignProperty(fd, async () => {
        const during = await csvAll();
        expect(during).toBe(before);
        // Its 9_999_999 and 7_777_777 and its names must not show in any file.
        expect(during).not.toMatch(/99999,99|77777,77|Tuđ/);
      });
    });

    it('the receptionist stays without amounts whatever the query says: includeAmounts=true and a foreign property_id change nothing', async () => {
      await withForeignProperty(fd, async (foreign) => {
        for (const extra of ['&includeAmounts=true', `&property_id=${foreign}`, `&includeAmounts=true&property_id=${foreign}&role=owner`]) {
          for (const url of [TAX, DAILY]) {
            const json = await fd.get(url + extra);
            expect([url + extra, json.status, keysOf(json.body).filter((k) => k.endsWith('Minor'))]).toEqual([url + extra, 200, []]);
            const csv = (await fd.get(`${url}${extra}&format=csv`)).text;
            expect(csv).not.toMatch(/Zaduženo|Smeštaj|Gotovina|cash/);
          }
          const revenue = await fd.get(REV + extra);
          expect([revenue.status, revenue.body.code]).toEqual([403, 'forbidden_role']);
        }
        // The same query for the manager is the manager's answer, not the foreign property's.
        const manager = await fd.get(`${TAX}&property_id=${foreign}`, fd.manager);
        expect(manager.body.totals.chargedMinor).toBe(30_000);
      });
    });

    it('JSON answers are not cacheable and vary by cookie (the role decides the amounts); the CSV too', async () => {
      for (const url of ALL) {
        for (const suffix of ['', '&format=csv']) {
          const res = await fd.get(url + suffix, fd.manager);
          expect([url + suffix, res.headers['cache-control'], res.headers['vary']]).toEqual([url + suffix, 'no-store', expect.stringMatching(/(^|,\s*)Cookie(,|$)/i)]);
        }
      }
    });

    it('a range of 367 days is 422 range_too_long on all four', async () => {
      for (const path of ['occupancy', 'revenue', 'tourist-tax', 'daily']) {
        const res = await fd.get(`/reports/${path}?from=2026-01-01&to=2027-01-03`, fd.manager);
        expect([path, res.status, res.body.code]).toEqual([path, 422, 'range_too_long']);
      }
      expect((await fd.get('/reports/occupancy?from=2026-01-01&to=2027-01-02', fd.manager)).status).toBe(200); // 366 days pass
    });

    it('granularity=week is 422 validation_failed on revenue and tourist-tax', async () => {
      for (const url of [`${REV}&granularity=week`, `${TAX}&granularity=week`]) {
        const res = await fd.get(url, fd.manager);
        expect([url, res.status, res.body.code]).toEqual([url, 422, 'validation_failed']);
      }
    });

    it('from without to is 422 validation_failed on all four', async () => {
      for (const path of ['occupancy', 'revenue', 'tourist-tax', 'daily']) {
        const res = await fd.get(`/reports/${path}?from=2026-11-02`, fd.manager);
        expect([path, res.status, res.body.code]).toEqual([path, 422, 'validation_failed']);
      }
    });
  });

  describe('ADR and RevPAR', () => {
    // Own data: the fixture is rebuilt and two accommodation lines are added by SQL (the app writes a no-show charge only
    // when the day it belongs to is closed, and no accommodation line on the open day). Each line would move the ADR if
    // the service let it into the numerator, so a mutation of either exclusion fails here.
    async function accommodationLine(source: 'no_show' | 'manual', amountMinor: number, businessDate: string, night: string): Promise<void> {
      const [{ id: folioId }] = await fd.sql<{ id: string }>(`SELECT id FROM folio WHERE stay_id = $1`, [fx.s1.stayId]);
      await fd.sql(
        `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type)
         VALUES ($1, $2, 'accommodation', 'Smeštaj', $3, 2000, $4::date, $5::date, $6)`,
        [fx.propertyId, folioId, amountMinor, businessDate, night, source],
      );
    }

    beforeAll(async () => {
      fx = await buildReportsFixture(fd);
    });

    it('a no-show charge is revenue (noShowNetMinor) but not in ADR or RevPAR', async () => {
      await accommodationLine('no_show', 400_000, '2026-11-03', '2026-10-30');
      const b = (await fd.get(REV, fd.manager)).body;
      expect(b.totals.noShowNetMinor).toBe(333_333);
      expect(b.totals.total.grossMinor).toBe(2_510_000); // 2_110_000 + 400_000: it is revenue
      expect([b.totals.adrMinor, b.totals.revparMinor]).toEqual([833_333, 416_667]);
    });

    it('the open day is out of the numerator and the denominator: a line posted on it changes totals, not ADR', async () => {
      // No dependence on the test above: the baseline is read here, before this test's own line, and the
      // total is expected to grow by exactly that line whatever other lines the database holds.
      const before = (await fd.get(REV, fd.manager)).body;
      await accommodationLine('manual', 500_000, '2026-11-04', '2026-11-04');
      const b = (await fd.get(REV, fd.manager)).body;
      expect(b.throughDay).toBe('2026-11-04');
      expect(b.totals.total.grossMinor).toBe(before.totals.total.grossMinor + 500_000);
      expect([before.totals.adrMinor, before.totals.revparMinor]).toEqual([833_333, 416_667]);
      expect([b.totals.soldNights, b.totals.availableNights]).toEqual([2, 4]);
      expect([b.totals.adrMinor, b.totals.revparMinor]).toEqual([833_333, 416_667]);
    });
  });

  describe('licence', () => {
    it('without hotel.folio: occupancy 200, revenue, tourist-tax and daily 403 module_not_licensed', async () => {
      await fd.reset({ modules: ['hotel.core'] });
      expect((await fd.get(OCC, fd.manager)).status).toBe(200);
      for (const url of [REV, TAX, DAILY]) {
        const res = await fd.get(url, fd.manager);
        expect([url, res.status, res.body.code]).toEqual([url, 403, 'module_not_licensed']);
      }
    });

    it('after expiry (safe mode) all four are readable: 200', async () => {
      await fd.reset();
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
      for (const url of ALL) {
        const res = await fd.get(url, fd.manager);
        expect([url, res.status, res.body.code]).toEqual([url, 200, undefined]);
      }
    });

    it('after expiry with expiry_mode hard_lock the licence itself refuses: all four, JSON and CSV, are 403 expired_hard_lock', async () => {
      // The "read only after expiry" rule is the safe_mode configuration of the licence; hard_lock is the other
      // value of the same field and the guard answers it before the safe-mode set is looked at.
      await fd.reset({ expiry_mode: 'hard_lock' });
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
      for (const url of ALL) {
        for (const suffix of ['', '&format=csv']) {
          const res = await fd.get(url + suffix, fd.manager);
          expect([url + suffix, res.status, res.body.code]).toEqual([url + suffix, 403, 'expired_hard_lock']);
        }
      }
    });

    it('after expiry without hotel.folio in the licence: revenue and tourist-tax stay 403 module_not_licensed', async () => {
      await fd.reset({ modules: ['hotel.core'] });
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get(OCC, fd.manager)).status).toBe(200);
      for (const url of [REV, TAX]) {
        const res = await fd.get(url, fd.manager);
        expect([url, res.status, res.body.code]).toEqual([url, 403, 'module_not_licensed']);
      }
    });

    it('expiry does not open writing: a folio charge is still 403 safe_mode_blocked', async () => {
      await fd.reset();
      fd.shiftLicence(400 * DAY_MS);
      const res = await fd.post('/stays/00000000-0000-4000-8000-000000000000/folio/charges', {}, fd.manager);
      expect([res.status, res.body.code]).toEqual([403, 'safe_mode_blocked']);
    });
  });

  describe('a read writes nothing', () => {
    it('on a new installation without an open day: the counts of audit_log, business_day and inventory_day stay, and throughDay is today', async () => {
      await fd.reset();
      const count = async () =>
        (
          await fd.sql<{ n: number }>(
            `SELECT (SELECT count(*) FROM audit_log)::int + (SELECT count(*) FROM business_day)::int * 1000 + (SELECT count(*) FROM inventory_day)::int * 1000000 AS n`,
          )
        )[0].n;
      const before = await count();
      const revenue = await fd.get('/reports/revenue?from=2026-11-02&to=2026-11-10', fd.owner);
      expect(revenue.status).toBe(200);
      expect(revenue.body.throughDay).toBe('2026-11-02'); // the clock is 2026-11-02T08:00Z: today at the property
      expect(revenue.body.periods[0].complete).toBe(false);
      for (const url of [OCC, TAX, DAILY]) expect((await fd.get(url, fd.owner)).status).toBe(200);
      expect(await count()).toBe(before);
      expect(await fd.sql(`SELECT 1 FROM business_day`)).toHaveLength(0);
    });
  });
});

// Not activated: an installation without a licence answers 403 not_activated to a signed-in user (the
// session check comes first, see test/auth.e2e-spec.ts). Its own app: the database is the worker's, so
// the app of the describe above is closed by now.
describe('reports routes without an activated licence (e2e)', () => {
  let ta: TestApp;

  beforeAll(async () => {
    ta = await createTestApp();
  });
  afterAll(async () => {
    await ta.app.close();
  });

  it('403 not_activated on all four for a signed-in user', async () => {
    const owner = await seedUser(ta.testDb, 'owner');
    const cookie = await sessionCookieFor(ta.app, owner.id);
    const supertest = (await import('supertest')).default;
    for (const url of ALL) {
      const res = await supertest(ta.app.getHttpServer()).get(url).set('Cookie', cookie);
      expect([url, res.status, res.body.code]).toEqual([url, 403, 'not_activated']);
    }
  });
});
