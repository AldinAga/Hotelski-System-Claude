import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../common/clock';
import { requireOneOf } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { localDate } from '../inventory/inventory.service';
import { LegalProfileService } from '../legal/legal-profile.service';
import type { AuditReport } from '../business-day/night-audit.service';
import {
  occupancyByUnit,
  occupancyDays,
  sumOccupancy,
  type OccupancyDay,
  type OccupancyUnitRow,
} from './occupancy.queries';
import { perUnitMinor } from './report-math';
import { eachDay, periodOf, reportRange } from './report-range';
import { otherChargesRows, revenueRows, splitRow, type Money3, type RevenueKind } from './revenue.queries';
import { personNights, touristTaxCharged } from './tax.queries';

// The reports (docs/superpowers/plans/2026-12-23-izvestaji.md). Every report reads in one
// repeatable-read, read-only transaction with a statement timeout, so all numbers of an answer come from
// one snapshot and a slow read cannot hold a pooled connection for long. Nothing here writes, locks or
// opens a business day. Amounts (money) are built only when the caller says `includeAmounts`: the
// controller derives it from the role, this service never reads the role itself.

export type Granularity = 'day' | 'month';

export interface OccupancyReport {
  from: string;
  to: string;
  days: OccupancyDay[];
  totals: Omit<OccupancyDay, 'day'>;
  units: OccupancyUnitRow[];
}

export interface RevenuePeriod {
  period: string;
  /** False while the period still contains the open business day or a day after it: its nights are not all posted. */
  complete: boolean;
  accommodation: Money3;
  other: Money3;
  total: Money3;
}

export interface RevenueUnit {
  unitId: string | null;
  unitTypeId: string | null;
  name: string;
  accommodation: Money3;
  other: Money3;
  total: Money3;
}

export interface RevenueReport {
  from: string;
  to: string;
  granularity: Granularity;
  /** min(to, open business day): ADR and RevPAR count the nights of [from, throughDay) only. */
  throughDay: string;
  currency: string;
  vatPayer: boolean;
  vatIncomplete: boolean;
  unratedGrossMinor: number;
  periods: RevenuePeriod[];
  units: RevenueUnit[];
  kinds: Record<RevenueKind, Money3>;
  totals: {
    total: Money3;
    noShowNetMinor: number;
    soldNights: number;
    availableNights: number;
    adrMinor: number | null;
    revparMinor: number | null;
  };
  notRevenue: { touristTaxMinor: number; depositMinor: number };
}

export interface TouristTaxReport {
  from: string;
  to: string;
  granularity: Granularity;
  throughDay: string;
  /** chargedMinor (booked on folios, not what guests paid) exists only with includeAmounts: for the others the key is absent, not 0 or null. */
  periods: Array<{ period: string; adultNights: number; childNights: number; chargedMinor?: number }>;
  totals: { adultNights: number; childNights: number; chargedMinor?: number };
}

export interface DailyRow {
  day: string;
  mode: 'manual' | 'auto';
  closedAt: string;
  arrivals: number;
  departures: number;
  inHouse: number;
  noShows: number;
  roomRevenueMinor?: number;
  chargesByKindMinor?: Record<string, number>;
  /** Training charges by kind (0045), apart from the real totals; amounts only. */
  trainingChargesByKind?: Record<string, { count: number; amountMinor: number }>;
  paymentsByMethodMinor?: Record<string, number>;
  /** Training turnover apart from the real totals (owner P3); amounts only, like the fields above. */
  trainingPaymentsByMethod?: Record<string, { count: number; amountMinor: number }>;
}

interface Snapshot {
  tx: Tx;
  propertyId: string;
  currency: string;
  /** The open business day, or the property's today when none was opened (read only: nothing is opened here). */
  openDay: string;
}

/** The query value `granularity`: absent is 'day'; anything else than day or month is 422. */
export function parseGranularity(raw: unknown): Granularity {
  return requireOneOf({ granularity: raw ?? 'day' }, 'granularity', ['day', 'month'] as const);
}

const zero = (): Money3 => ({ grossMinor: 0, netMinor: 0, vatMinor: 0 });
function add(to: Money3, m: Money3): void {
  to.grossMinor += m.grossMinor;
  to.netMinor += m.netMinor;
  to.vatMinor += m.vatMinor;
}
const sumGross = (rows: Array<{ kind: string; grossMinor: number }>, kind: string) =>
  rows.filter((r) => r.kind === kind).reduce((acc, r) => acc + r.grossMinor, 0);

@Injectable()
export class ReportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly property: PropertyContext,
    private readonly legal: LegalProfileService,
  ) {}

  async occupancy(rawFrom: unknown, rawTo: unknown): Promise<OccupancyReport> {
    const { from, to } = reportRange(rawFrom, rawTo);
    return this.snapshot(async ({ tx, propertyId }) => {
      const days = await occupancyDays(tx, propertyId, from, to);
      return { from, to, days, totals: sumOccupancy(days), units: await occupancyByUnit(tx, propertyId, from, to) };
    });
  }

  async revenue(rawFrom: unknown, rawTo: unknown, rawGranularity: unknown): Promise<RevenueReport> {
    const { from, to } = reportRange(rawFrom, rawTo);
    const granularity = parseGranularity(rawGranularity);
    return this.snapshot(async ({ tx, propertyId, currency, openDay }) => {
      const throughDay = to < openDay ? to : openDay;
      const vatPayer = (await this.legal.getIn(tx, propertyId)).vatPayer;
      const rows = await revenueRows(tx, propertyId, from, to);
      const other = await otherChargesRows(tx, propertyId, from, to);
      // The nights that count for ADR and RevPAR: only days whose nights were posted by a close.
      const nights = sumOccupancy(throughDay > from ? await occupancyDays(tx, propertyId, from, throughDay) : []);
      const { rows: unitNames } = await tx.execute<{ id: string; name: string }>(sql`
        SELECT id, name FROM unit WHERE property_id = ${propertyId}`);
      const names = new Map(unitNames.map((u) => [u.id, u.name]));

      const periods = new Map<string, RevenuePeriod>();
      const lastDayOf = new Map<string, string>();
      for (const day of eachDay(from, to)) {
        const period = periodOf(day, granularity);
        if (!periods.has(period)) periods.set(period, { period, complete: false, accommodation: zero(), other: zero(), total: zero() });
        lastDayOf.set(period, day);
      }
      for (const [period, last] of lastDayOf) periods.get(period)!.complete = last < openDay;

      const units = new Map<string, RevenueUnit>();
      const kinds: Record<RevenueKind, Money3> = { accommodation: zero(), service: zero(), fee: zero(), pos: zero() };
      const total = zero();
      let unrated = 0;
      let noShowNet = 0;
      let adrNet = 0;
      for (const row of rows) {
        const split = splitRow(row, vatPayer);
        const m: Money3 = { grossMinor: split.grossMinor, netMinor: split.netMinor, vatMinor: split.vatMinor };
        if (split.unrated) unrated += m.grossMinor;
        const bucket = row.kind === 'accommodation' ? 'accommodation' : 'other';
        const period = periods.get(periodOf(row.day, granularity))!;
        add(period[bucket], m);
        add(period.total, m);
        const key = row.unitId ?? `type:${row.unitTypeId}`;
        let unit = units.get(key);
        if (!unit) {
          unit = {
            unitId: row.unitId,
            unitTypeId: row.unitTypeId,
            name: (row.unitId && names.get(row.unitId)) || 'Bez jedinice',
            accommodation: zero(),
            other: zero(),
            total: zero(),
          };
          units.set(key, unit);
        }
        add(unit[bucket], m);
        add(unit.total, m);
        add(kinds[row.kind], m);
        add(total, m);
        if (row.noShow) noShowNet += m.netMinor;
        else if (row.kind === 'accommodation' && row.day < throughDay) adrNet += m.netMinor;
      }
      return {
        from,
        to,
        granularity,
        throughDay,
        currency,
        vatPayer,
        vatIncomplete: unrated > 0,
        unratedGrossMinor: unrated,
        periods: [...periods.values()],
        units: [...units.values()].sort(
          (a, b) => Number(a.unitId === null) - Number(b.unitId === null) || a.name.localeCompare(b.name, 'sr'),
        ),
        kinds,
        totals: {
          total,
          noShowNetMinor: noShowNet,
          soldNights: nights.sold,
          availableNights: nights.available,
          adrMinor: perUnitMinor(adrNet, nights.sold),
          revparMinor: perUnitMinor(adrNet, nights.available),
        },
        notRevenue: { touristTaxMinor: sumGross(other, 'tourist_tax'), depositMinor: sumGross(other, 'deposit') },
      };
    });
  }

  async touristTax(rawFrom: unknown, rawTo: unknown, rawGranularity: unknown, includeAmounts: boolean): Promise<TouristTaxReport> {
    const { from, to } = reportRange(rawFrom, rawTo);
    const granularity = parseGranularity(rawGranularity);
    return this.snapshot(async ({ tx, propertyId, openDay }) => {
      const throughDay = to < openDay ? to : openDay;
      const nights = new Map((throughDay > from ? await personNights(tx, propertyId, from, throughDay) : []).map((n) => [n.day, n]));
      // The money is read only for those who may see it: a missing filter below cannot leak what is never asked.
      const charged = new Map(
        (includeAmounts ? await touristTaxCharged(tx, propertyId, from, to) : []).map((c) => [c.day, c.chargedMinor]),
      );
      const fresh = () => ({ adultNights: 0, childNights: 0, ...(includeAmounts ? { chargedMinor: 0 } : {}) });
      const periods = new Map<string, TouristTaxReport['periods'][number]>();
      const totals: TouristTaxReport['totals'] = fresh();
      for (const day of eachDay(from, to)) {
        const period = periodOf(day, granularity);
        if (!periods.has(period)) periods.set(period, { period, ...fresh() });
        const p = periods.get(period)!;
        const n = nights.get(day);
        for (const t of [p, totals]) {
          t.adultNights += n?.adultNights ?? 0;
          t.childNights += n?.childNights ?? 0;
          if (includeAmounts) t.chargedMinor = (t.chargedMinor ?? 0) + (charged.get(day) ?? 0);
        }
      }
      return { from, to, granularity, throughDay, periods: [...periods.values()], totals };
    });
  }

  /**
   * The closed days of [from, to) with the counts of their stored report; the amounts only with `includeAmounts`,
   * the same rule as GET /business-days (owner, manager), but in this report's own row shape (one row per day with the report's counts).
   */
  async daily(rawFrom: unknown, rawTo: unknown, includeAmounts: boolean): Promise<DailyRow[]> {
    const { from, to } = reportRange(rawFrom, rawTo);
    return this.snapshot(async ({ tx, propertyId }) => {
      const { rows } = await tx.execute<{ day: string; closed_at: string | Date; close_mode: 'manual' | 'auto'; report: AuditReport }>(sql`
        SELECT day::text AS day, closed_at, close_mode, report FROM business_day
         WHERE property_id = ${propertyId} AND status = 'closed'
           AND day >= ${from}::date AND day < ${to}::date
         ORDER BY day`);
      return rows.map((r) => ({
        day: r.day,
        mode: r.close_mode,
        closedAt: new Date(r.closed_at).toISOString(),
        arrivals: r.report.arrivals,
        departures: r.report.departures,
        inHouse: r.report.inHouse,
        noShows: r.report.noShows.length,
        ...(includeAmounts
          ? {
              roomRevenueMinor: r.report.roomRevenueMinor,
              chargesByKindMinor: r.report.chargesByKindMinor,
              ...(r.report.trainingChargesByKind ? { trainingChargesByKind: r.report.trainingChargesByKind } : {}),
              paymentsByMethodMinor: r.report.paymentsByMethodMinor,
              ...(r.report.trainingPaymentsByMethod ? { trainingPaymentsByMethod: r.report.trainingPaymentsByMethod } : {}),
            }
          : {}),
      }));
    });
  }

  /** The only place that knows about the transaction, its isolation and the timeout. */
  private async snapshot<T>(read: (s: Snapshot) => Promise<T>): Promise<T> {
    const propertyId = await this.property.id();
    return this.db.transaction(
      async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '15s'`);
        const { rows: props } = await tx.execute<{ currency: string; timezone: string }>(sql`
          SELECT currency, timezone FROM property WHERE id = ${propertyId}`);
        const { rows: open } = await tx.execute<{ day: string }>(sql`
          SELECT day::text AS day FROM business_day WHERE property_id = ${propertyId} AND status = 'open'`);
        const openDay = open[0]?.day ?? localDate(this.clock(), props[0].timezone);
        return read({ tx, propertyId, currency: props[0].currency.trim(), openDay });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
