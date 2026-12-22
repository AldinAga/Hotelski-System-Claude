import { rangeOf } from '../rates/rates.service';

/** The longest range one report request may cover, in days. */
export const REPORT_MAX_DAYS = 366;

const DAY_MS = 86_400_000;
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** `from` and `to` of a request as ISO dates, [from, to), 1..REPORT_MAX_DAYS days; 422 otherwise. */
export function reportRange(from: unknown, to: unknown): { from: string; to: string; days: number } {
  const r = rangeOf(from, to, REPORT_MAX_DAYS);
  return { ...r, days: (utc(r.to) - utc(r.from)) / DAY_MS };
}

/** The days of [from, to), UTC arithmetic like addDays (no time zone involved). */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = utc(from); t < utc(to); t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** The label of the period a day belongs to: the day itself, or the first day of its month. */
export function periodOf(day: string, granularity: 'day' | 'month'): string {
  return granularity === 'day' ? day : `${day.slice(0, 7)}-01`;
}
