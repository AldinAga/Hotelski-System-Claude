import { sql } from 'drizzle-orm';
import type { Queryable } from './occupancy.queries';
import { eachDay } from './report-range';
import { otherChargesRows } from './revenue.queries';

export interface PersonNightsDay {
  day: string;
  adultNights: number;
  childNights: number;
}

/**
 * Person-nights of the stays in house or checked out, per night of [from, to): adults and children
 * as booked (stay.adults, stay.children). The night of departure is not a night. A stay that is only
 * expected is not counted, nor one that was cancelled or never came. One row for every day of the
 * range, with zeros for a day without a guest. Pass `to` = the first day that is not posted yet.
 */
export async function personNights(q: Queryable, propertyId: string, from: string, to: string): Promise<PersonNightsDay[]> {
  const { rows } = await q.execute<{ day: string; adult_nights: number; child_nights: number }>(sql`
    SELECT d.day::date::text AS day, sum(s.adults)::int AS adult_nights, sum(s.children)::int AS child_nights
      FROM stay s
      CROSS JOIN LATERAL generate_series(
        greatest(s.arrival, ${from}::date), least(s.departure, ${to}::date) - 1, interval '1 day') AS d(day)
     WHERE s.property_id = ${propertyId} AND s.arrival < ${to}::date AND s.departure > ${from}::date
       AND s.status IN ('in_house', 'checked_out')
     GROUP BY 1
     ORDER BY 1`);
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return eachDay(from, to).map((day) => ({
    day,
    adultNights: byDay.get(day)?.adult_nights ?? 0,
    childNights: byDay.get(day)?.child_nights ?? 0,
  }));
}

/**
 * The tourist tax CHARGED: the tourist_tax lines booked on folios per business date, corrections
 * subtracted on their own day. A charge is not a payment: what the guest paid is a payment, not a line.
 * One row for every day of the range; 0 where nothing was booked (until e-Turista is built nothing
 * writes such a line, so every day is 0).
 */
export async function touristTaxCharged(
  q: Queryable,
  propertyId: string,
  from: string,
  to: string,
): Promise<Array<{ day: string; chargedMinor: number }>> {
  const lines = (await otherChargesRows(q, propertyId, from, to)).filter((l) => l.kind === 'tourist_tax');
  return eachDay(from, to).map((day) => ({
    day,
    chargedMinor: lines.filter((l) => l.day === day).reduce((acc, l) => acc + l.grossMinor, 0),
  }));
}
