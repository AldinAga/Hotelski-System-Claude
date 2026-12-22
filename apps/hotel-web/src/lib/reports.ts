// Shapes of the report answers (hotel-api reports/reports.service.ts) and the small helpers the
// "Izveštaji" screen shares. Amounts and percentages come from the server; nothing here adds up money
// or works out a business day. A field of an amount (a key that ends in Minor) is absent from the
// answer for a role that may not see it: the screens test for the key, never for 0.

import { ApiError } from './api';
import { addDays, formatAmountInput, isDay, nightsBetween } from './format';
import type { UserRole } from './use-role';

/** The longest range one request may cover (REPORT_MAX_DAYS in hotel-api). */
export const REPORT_MAX_DAYS = 366;

export type Granularity = 'day' | 'month';

export interface OccupancyDay {
  day: string;
  total: number;
  outOfService: number;
  ownerUse: number;
  channel: number;
  sold: number;
  /** Nights of stays still announced (not arrived): apart from sold and from the ratios. */
  expected: number;
  available: number;
  occupancyBp: number | null;
  soldOnlyBp: number | null;
}

export interface OccupancyUnit {
  unitId: string | null;
  unitTypeId: string | null;
  name: string;
  typeName: string | null;
  soldNights: number;
  expectedNights: number;
  outOfServiceNights: number;
  ownerUseNights: number;
  channelNights: number;
  availableNights: number;
  occupancyBp: number | null;
}

export interface OccupancyReport {
  from: string;
  to: string;
  days: OccupancyDay[];
  totals: Omit<OccupancyDay, 'day'>;
  units: OccupancyUnit[];
}

export interface Money3 {
  grossMinor: number;
  netMinor: number;
  vatMinor: number;
}

export interface RevenuePeriod {
  period: string;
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
  throughDay: string;
  currency: string;
  vatPayer: boolean;
  vatIncomplete: boolean;
  unratedGrossMinor: number;
  periods: RevenuePeriod[];
  units: RevenueUnit[];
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
  /** chargedMinor: the tourist tax booked on folios (a charge, not what guests paid). */
  periods: Array<{ period: string; adultNights: number; childNights: number; chargedMinor?: number }>;
  totals: { adultNights: number; childNights: number; chargedMinor?: number };
}

/** The range and grouping a report was asked for; the CSV download repeats exactly this. */
export interface ReportQuery {
  from: string;
  /** Exclusive, like the API's `to`. */
  to: string;
  granularity: Granularity;
}

export interface ReportsVisible {
  occupancy: boolean;
  revenue: boolean;
  tax: boolean;
  /** The amount columns (money): owner and manager only. */
  amounts: boolean;
}

/**
 * Which reports a role sees, as @Roles and the modules in hotel-api decide: the occupancy needs hotel.core,
 * the revenue (owner, manager) and the person-nights (all three) need hotel.folio. Nothing is visible while the
 * role is unknown; the API refuses what it must either way.
 */
export function reportsVisible(role: UserRole | null, modules: { has(key: string): boolean }): ReportsVisible {
  const front = role === 'owner' || role === 'manager' || role === 'receptionist';
  const amounts = role === 'owner' || role === 'manager';
  return {
    occupancy: front && modules.has('hotel.core'),
    revenue: amounts && modules.has('hotel.folio'),
    tax: front && modules.has('hotel.folio'),
    amounts,
  };
}

/** Basis points as the screen shows them: 6364 → "63,64 %", null → "–" (no units for sale, nothing to divide by). */
export function formatBp(bp: number | null): string {
  if (bp === null) return '–';
  return `${Math.floor(bp / 100)},${String(bp % 100).padStart(2, '0')} %`;
}

/** Minor units without the currency ("21.100,00"): the table caption names the currency once. */
export const formatMoney = formatAmountInput;

/** Why the chosen range cannot be asked for, or null when it can. `last` is the last day shown (inclusive). */
export function rangeProblem(from: string, last: string): string | null {
  if (!isDay(from) || !isDay(last)) return 'Unesite oba datuma.';
  if (last < from) return 'Datum „Do“ ne može biti pre datuma „Od“.';
  if (nightsBetween(from, addDays(last, 1)) > REPORT_MAX_DAYS) return `Opseg može imati najviše ${REPORT_MAX_DAYS} dana.`;
  return null;
}

export function reportPath(kind: 'occupancy' | 'revenue' | 'tourist-tax', q: ReportQuery, format?: 'csv'): string {
  const params = new URLSearchParams({ from: q.from, to: q.to });
  if (kind !== 'occupancy') params.set('granularity', q.granularity);
  if (format) params.set('format', format);
  return `/reports/${kind}?${params.toString()}`;
}

/** Where a finished CSV goes; behind an object so tests can replace it (as `navigation` in api.ts). */
export const files = {
  save(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};

/**
 * Fetches the CSV at `path` (same /api route as every call) and hands it to the browser as `filename`. A
 * refusal (403 module_not_licensed, forbidden_role, 422 ...) throws an ApiError and saves nothing: no empty file.
 */
export async function downloadCsv(path: string, filename: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { headers: { accept: 'text/csv' }, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network_error', '', null);
  }
  if (!res.ok) {
    let body: Record<string, unknown> = {};
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const details = typeof body.details === 'object' && body.details !== null && !Array.isArray(body.details) ? (body.details as Record<string, unknown>) : null;
    throw new ApiError(res.status, typeof body.code === 'string' ? body.code : `http_${res.status}`, typeof body.message === 'string' ? body.message : '', details);
  }
  files.save(await res.blob(), filename);
}

/** The name the CSV is saved under: the kind and the first and last day, nothing a user typed. */
export function csvName(kind: 'popunjenost' | 'prihod' | 'taksa', q: ReportQuery): string {
  return `izvestaj-${kind}-${q.from}_${q.to}.csv`;
}
