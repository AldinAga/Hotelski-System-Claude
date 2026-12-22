import { sql, type SQL } from 'drizzle-orm';
import { vatOf } from '../folio/documents.service';
import type { Queryable } from './occupancy.queries';
import { safeMinor } from './report-math';

export type RevenueKind = 'accommodation' | 'service' | 'fee' | 'pos';

export interface RevenueRow {
  day: string;
  unitId: string | null;
  unitTypeId: string | null;
  kind: RevenueKind;
  vatRateBp: number | null;
  /** The charge of a guest who never came (folio_line.source_type 'no_show'): revenue, but not a night sold. */
  noShow: boolean;
  /** What stands on the folio lines: with VAT. */
  grossMinor: number;
}

export interface Money3 {
  grossMinor: number;
  netMinor: number;
  vatMinor: number;
}

type RevenueSqlRow = {
  day: string;
  unit_id: string | null;
  unit_type_id: string | null;
  kind: RevenueKind;
  vat_rate_bp: number | null;
  no_show: boolean;
  gross: string;
};

/**
 * The query of revenueRows, alone, so a test can EXPLAIN it. A correction line counts with the kind,
 * the rate and the source of the line it reverses (never as a kind of its own) and on its own business date.
 */
export function revenueRowsSql(propertyId: string, from: string, to: string): SQL {
  return sql`
    SELECT l.business_date::text AS day, s.unit_id, COALESCE(u.unit_type_id, s.unit_type_id) AS unit_type_id,
           COALESCE(o.kind, l.kind) AS kind,
           CASE WHEN o.id IS NULL THEN l.vat_rate_bp ELSE o.vat_rate_bp END AS vat_rate_bp,
           (COALESCE(o.source_type, l.source_type) = 'no_show') AS no_show,
           sum(l.amount_minor)::text AS gross
      FROM folio_line l
      LEFT JOIN folio_line o ON o.property_id = l.property_id AND o.id = l.reverses_line_id
      JOIN folio f ON f.property_id = l.property_id AND f.id = l.folio_id
      JOIN stay s ON s.property_id = f.property_id AND s.id = f.stay_id
      LEFT JOIN unit u ON u.property_id = s.property_id AND u.id = s.unit_id
     WHERE l.property_id = ${propertyId} AND l.business_date >= ${from}::date AND l.business_date < ${to}::date
       AND COALESCE(o.kind, l.kind) IN ('accommodation', 'service', 'fee', 'pos')
     GROUP BY 1, 2, 3, 4, 5, 6
     ORDER BY 1, 4, 5, 2, 3, 6`;
}

/** The revenue groups of [from, to) by business date: (day, unit, kind, rate, no-show), with VAT in the amount. */
export async function revenueRows(q: Queryable, propertyId: string, from: string, to: string): Promise<RevenueRow[]> {
  const { rows } = await q.execute<RevenueSqlRow>(revenueRowsSql(propertyId, from, to));
  return rows.map((r) => ({
    day: r.day,
    unitId: r.unit_id,
    unitTypeId: r.unit_type_id,
    kind: r.kind,
    vatRateBp: r.vat_rate_bp,
    noShow: r.no_show,
    grossMinor: safeMinor(r.gross),
  }));
}

/**
 * Gross, net and VAT of one group, the VAT taken out once by vatOf (the rule of the documents).
 * Not a VAT payer: net = gross. A payer's group without a rate stays gross and is `unrated`.
 * A negative group (a storno on a later day than its original) is split as the mirror of its absolute
 * value: vatOf rounds half up with Math.round, so -3 at 2000 bp would give VAT -0 and the storno would
 * leave 1 minor of the original's VAT standing.
 */
export function splitRow(row: RevenueRow, vatPayer: boolean): Money3 & { unrated: boolean } {
  const split = vatOf([{ amountMinor: Math.abs(row.grossMinor), vatRateBp: row.vatRateBp }], vatPayer);
  if (!split) return { grossMinor: row.grossMinor, netMinor: row.grossMinor, vatMinor: 0, unrated: vatPayer && row.vatRateBp === null };
  const { baseMinor, vatMinor } = split[0];
  // 0 - x, not -x: a negated 0 is -0, which prints and compares as a different number.
  return row.grossMinor < 0
    ? { grossMinor: row.grossMinor, netMinor: 0 - baseMinor, vatMinor: 0 - vatMinor, unrated: false }
    : { grossMinor: row.grossMinor, netMinor: baseMinor, vatMinor, unrated: false };
}

/** What is booked on folios but is not revenue of the property: tourist tax and deposits, by business date, with corrections. */
export async function otherChargesRows(
  q: Queryable,
  propertyId: string,
  from: string,
  to: string,
): Promise<Array<{ day: string; kind: 'tourist_tax' | 'deposit'; grossMinor: number }>> {
  const { rows } = await q.execute<{ day: string; kind: 'tourist_tax' | 'deposit'; gross: string }>(sql`
    SELECT l.business_date::text AS day, COALESCE(o.kind, l.kind) AS kind, sum(l.amount_minor)::text AS gross
      FROM folio_line l
      LEFT JOIN folio_line o ON o.property_id = l.property_id AND o.id = l.reverses_line_id
     WHERE l.property_id = ${propertyId} AND l.business_date >= ${from}::date AND l.business_date < ${to}::date
       AND COALESCE(o.kind, l.kind) IN ('tourist_tax', 'deposit')
     GROUP BY 1, 2
     ORDER BY 1, 2`);
  return rows.map((r) => ({ day: r.day, kind: r.kind, grossMinor: safeMinor(r.gross) }));
}
