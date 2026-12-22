import { sql } from 'drizzle-orm';
import type { Db } from '../db/tokens';
import { ratioBp } from './report-math';

/** The report queries only read: anything with `execute` will do (the database or a transaction). */
export type Queryable = Pick<Db, 'execute'>;

export interface OccupancyDay {
  day: string;
  /** Units for sale that day: inventory_day.total, or the active units when the day has no row. */
  total: number;
  /** Units out of sale for maintenance or another manual reason (not owner use, not a channel). */
  outOfService: number;
  /** Units the owner uses himself (unit_block reason 'owner_use'): out of sale, but reported on their own. */
  ownerUse: number;
  /** Nights taken by a channel (unit_block reason 'channel'): occupied, but not our reservations. */
  channel: number;
  /** Nights of stays that are in house or checked out: what was really sold. */
  sold: number;
  /** Nights announced by stays still 'expected' (not arrived): reported apart, never in sold or the ratios. */
  expected: number;
  available: number;
  /** (sold + channel) / available, basis points; null without available units. */
  occupancyBp: number | null;
  /** sold / available: our reservations only. */
  soldOnlyBp: number | null;
}

export interface OccupancyUnitRow {
  unitId: string | null;
  unitTypeId: string | null;
  name: string;
  typeName: string | null;
  soldNights: number;
  /** Nights announced by stays still 'expected' (not in soldNights). */
  expectedNights: number;
  outOfServiceNights: number;
  ownerUseNights: number;
  channelNights: number;
  availableNights: number;
  occupancyBp: number | null;
}

type DayRow = { day: string; total: number; sold: number; expected: number; out_of_service: number; owner_use: number; channel: number };
type UnitRow = {
  unit_id: string | null;
  unit_type_id: string | null;
  name: string;
  type_name: string | null;
  sold_nights: number;
  expected_nights: number;
  out_of_service_nights: number;
  owner_use_nights: number;
  channel_nights: number;
  available_nights: number;
};

/**
 * One row per day of [from, to). The ledger (inventory_day) gives total and the nights of all live stays;
 * the nights of stays still 'expected' are counted from stay and taken out of sold into `expected`. A day
 * without a ledger row counts the active units now (the rule of CalendarService). The reasons of a block
 * come only from unit_block: inventory_day.blocked does not tell them apart. `sold` is never below 0: stays
 * written around the ledger (SQL only) could announce more nights than it holds.
 */
export async function occupancyDays(q: Queryable, propertyId: string, from: string, to: string): Promise<OccupancyDay[]> {
  const { rows } = await q.execute<DayRow>(sql`
    WITH days AS (
      SELECT g.d::date AS day FROM generate_series(${from}::date, ${to}::date - 1, interval '1 day') AS g(d)
    ), active AS (
      SELECT CASE WHEN unit_type_id IS NULL THEN 'unit' ELSE 'unit_type' END AS scope_kind,
             COALESCE(unit_type_id, id) AS scope_id, count(*)::int AS units
        FROM unit
       WHERE property_id = ${propertyId} AND active
       GROUP BY 1, 2
    ), scopes AS (
      SELECT scope_kind, scope_id FROM active
      UNION
      SELECT scope_kind, scope_id FROM inventory_day
       WHERE property_id = ${propertyId} AND day >= ${from}::date AND day < ${to}::date
    ), ledger AS (
      SELECT d.day, COALESCE(sum(COALESCE(i.total, a.units, 0)), 0)::int AS total, COALESCE(sum(i.sold), 0)::int AS sold
        FROM days d
        CROSS JOIN scopes s
        LEFT JOIN active a ON a.scope_kind = s.scope_kind AND a.scope_id = s.scope_id
        LEFT JOIN inventory_day i
          ON i.property_id = ${propertyId} AND i.scope_kind = s.scope_kind AND i.scope_id = s.scope_id AND i.day = d.day
       GROUP BY d.day
    ), announced AS (
      SELECT d.day, count(*)::int AS n
        FROM days d
        JOIN stay s ON s.property_id = ${propertyId} AND s.status = 'expected' AND s.arrival <= d.day AND s.departure > d.day
       GROUP BY d.day
    ), blocks AS (
      SELECT d.day,
             count(*) FILTER (WHERE b.reason NOT IN ('channel', 'owner_use'))::int AS out_of_service,
             count(*) FILTER (WHERE b.reason = 'owner_use')::int AS owner_use,
             count(*) FILTER (WHERE b.reason = 'channel')::int AS channel
        FROM days d
        JOIN unit_block b ON b.property_id = ${propertyId} AND b.period @> d.day
        JOIN unit u ON u.property_id = b.property_id AND u.id = b.unit_id
       GROUP BY d.day
    )
    SELECT d.day::text AS day, COALESCE(l.total, 0) AS total, GREATEST(0, COALESCE(l.sold, 0) - COALESCE(a.n, 0)) AS sold,
           COALESCE(a.n, 0) AS expected,
           COALESCE(k.out_of_service, 0) AS out_of_service, COALESCE(k.owner_use, 0) AS owner_use,
           COALESCE(k.channel, 0) AS channel
      FROM days d
      LEFT JOIN ledger l ON l.day = d.day
      LEFT JOIN announced a ON a.day = d.day
      LEFT JOIN blocks k ON k.day = d.day
     ORDER BY d.day`);
  return rows.map((r) => ({
    day: r.day,
    ...withRatios({ total: r.total, outOfService: r.out_of_service, ownerUse: r.owner_use, channel: r.channel, sold: r.sold, expected: r.expected }),
  }));
}

function withRatios(r: Pick<OccupancyDay, 'total' | 'outOfService' | 'ownerUse' | 'channel' | 'sold' | 'expected'>): Omit<OccupancyDay, 'day'> {
  const available = r.total - r.outOfService - r.ownerUse;
  return { ...r, available, occupancyBp: ratioBp(r.sold + r.channel, available), soldOnlyBp: ratioBp(r.sold, available) };
}

/**
 * The whole range from the sums of its days, never from the average of their percentages:
 * every night weighs the same, whatever the number of units for sale that day.
 */
export function sumOccupancy(days: OccupancyDay[]): Omit<OccupancyDay, 'day'> {
  const sum = (pick: (d: OccupancyDay) => number) => days.reduce((acc, d) => acc + pick(d), 0);
  return withRatios({
    total: sum((d) => d.total),
    outOfService: sum((d) => d.outOfService),
    ownerUse: sum((d) => d.ownerUse),
    channel: sum((d) => d.channel),
    sold: sum((d) => d.sold),
    expected: sum((d) => d.expected),
  });
}

/**
 * One row per unit with nights in [from, to) (stays, blocks) and per active unit, then one row
 * "Bez jedinice" for each type with stays that have no unit yet. Sold nights (in house, checked out) and
 * announced nights ('expected') come from `stay`: the sums over the rows equal those of occupancyDays.
 *
 * availableNights does NOT come from inventory_day: it is (t - f) - out of service - owner use for the units
 * active NOW (0 for an inactive one). Its sum equals the daily `available` only while the number of active
 * units does not change inside the range. A unit deactivated or added in the middle makes the two differ
 * (the day keeps its past total, the unit row has the present state). The cause is that the schema keeps no
 * history of when a unit was active, so a past day cannot be rebuilt per unit; a caller must never show both sums as
 * reconciled. The test "jedinica deaktivirana usred opsega" pins the difference.
 */
export async function occupancyByUnit(q: Queryable, propertyId: string, from: string, to: string): Promise<OccupancyUnitRow[]> {
  const { rows } = await q.execute<UnitRow>(sql`
    WITH span AS (
      SELECT ${from}::date AS f, ${to}::date AS t
    ), nights AS (
      SELECT s.property_id, s.unit_id, s.unit_type_id, (s.status = 'expected') AS announced,
             (least(s.departure, sp.t) - greatest(s.arrival, sp.f))::int AS n
        FROM stay s CROSS JOIN span sp
       WHERE s.property_id = ${propertyId} AND s.status IN ('expected', 'in_house', 'checked_out')
         AND s.arrival < sp.t AND s.departure > sp.f
    ), sold AS (
      SELECT property_id, unit_id,
             COALESCE(sum(n) FILTER (WHERE NOT announced), 0)::int AS n,
             COALESCE(sum(n) FILTER (WHERE announced), 0)::int AS ex
        FROM nights WHERE unit_id IS NOT NULL GROUP BY property_id, unit_id
    ), cut AS (
      SELECT b.property_id, b.unit_id, b.reason, b.period * daterange(sp.f, sp.t) AS r
        FROM unit_block b CROSS JOIN span sp
       WHERE b.property_id = ${propertyId} AND b.period && daterange(sp.f, sp.t)
    ), blk AS (
      SELECT property_id, unit_id,
             COALESCE(sum(upper(r) - lower(r)) FILTER (WHERE reason NOT IN ('channel', 'owner_use')), 0)::int AS oos,
             COALESCE(sum(upper(r) - lower(r)) FILTER (WHERE reason = 'owner_use'), 0)::int AS own,
             COALESCE(sum(upper(r) - lower(r)) FILTER (WHERE reason = 'channel'), 0)::int AS ch
        FROM cut GROUP BY property_id, unit_id
    )
    SELECT * FROM (
      SELECT u.id AS unit_id, u.unit_type_id, u.name, t.name->>'sr' AS type_name,
             COALESCE(so.n, 0) AS sold_nights, COALESCE(so.ex, 0) AS expected_nights, COALESCE(bk.oos, 0) AS out_of_service_nights, COALESCE(bk.own, 0) AS owner_use_nights,
             COALESCE(bk.ch, 0) AS channel_nights,
             CASE WHEN u.active THEN (sp.t - sp.f) - COALESCE(bk.oos, 0) - COALESCE(bk.own, 0) ELSE 0 END AS available_nights
        FROM unit u
        CROSS JOIN span sp
        LEFT JOIN unit_type t ON t.property_id = u.property_id AND t.id = u.unit_type_id
        LEFT JOIN sold so ON so.property_id = u.property_id AND so.unit_id = u.id
        LEFT JOIN blk bk ON bk.property_id = u.property_id AND bk.unit_id = u.id
       WHERE u.property_id = ${propertyId} AND (u.active OR so.n > 0 OR so.ex > 0 OR bk.oos > 0 OR bk.own > 0 OR bk.ch > 0)
      UNION ALL
      SELECT NULL::uuid, n.unit_type_id, 'Bez jedinice', t.name->>'sr',
             COALESCE(sum(n.n) FILTER (WHERE NOT n.announced), 0)::int, COALESCE(sum(n.n) FILTER (WHERE n.announced), 0)::int, 0, 0, 0, 0
        FROM nights n
        LEFT JOIN unit_type t ON t.property_id = n.property_id AND t.id = n.unit_type_id
       WHERE n.unit_id IS NULL
       GROUP BY n.unit_type_id, t.name->>'sr'
    ) r
    ORDER BY (r.unit_id IS NULL), r.name, r.type_name`);
  return rows.map((r) => ({
    unitId: r.unit_id,
    unitTypeId: r.unit_type_id,
    name: r.name,
    typeName: r.type_name,
    soldNights: r.sold_nights,
    expectedNights: r.expected_nights,
    outOfServiceNights: r.out_of_service_nights,
    ownerUseNights: r.owner_use_nights,
    channelNights: r.channel_nights,
    availableNights: r.available_nights,
    occupancyBp: ratioBp(r.sold_nights + r.channel_nights, r.available_nights),
  }));
}
