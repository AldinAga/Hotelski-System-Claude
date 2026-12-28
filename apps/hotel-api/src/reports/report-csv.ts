import { toCsv, type CsvCell } from './csv';
import type { Money3 } from './revenue.queries';
import type { DailyRow, OccupancyReport, RevenuePeriod, RevenueReport, TouristTaxReport } from './reports.service';

// Rows of the reports as CSV (plan 2026-12-23-izvestaji.md, Task 6). Text goes through the formula
// guard of toCsv; money, counts and percentages are typed cells, so a negative amount is a number and
// not text. Columns that carry amounts exist only when the report carries them (the receptionist's
// answer has none: the column is not there, not empty).

const text = (v: string): CsvCell => ({ k: 'text', v });
const minor = (v: number): CsvCell => ({ k: 'minor', v });
const int = (v: number): CsvCell => ({ k: 'int', v });
const bp = (v: number | null): CsvCell => ({ k: 'bp', v });

type Part = [header: string[], rows: CsvCell[][]];

/** Several tables in one file, one empty line between them; the BOM is written once, at the start. */
function parts(...tables: Part[]): string {
  return tables.map(([header, rows], i) => (i === 0 ? toCsv(header, rows) : `\r\n${toCsv(header, rows).slice(1)}`)).join('');
}

export function occupancyCsv(r: OccupancyReport): string {
  const days: Part = [
    ['Dan', 'Jedinica u prodaji', 'Van prodaje', 'Vlasnik koristi', 'Preko kanala', 'Prodato', 'Najavljeno', 'Raspoloživo', 'Popunjenost %', 'Samo naše %'],
    r.days.map((d) => [
      text(d.day),
      int(d.total),
      int(d.outOfService),
      int(d.ownerUse),
      int(d.channel),
      int(d.sold),
      int(d.expected),
      int(d.available),
      bp(d.occupancyBp),
      bp(d.soldOnlyBp),
    ]),
  ];
  const units: Part = [
    ['Jedinica', 'Tip', 'Prodato', 'Najavljeno', 'Van prodaje', 'Vlasnik koristi', 'Preko kanala', 'Raspoloživo', 'Popunjenost %'],
    r.units.map((u) => [
      text(u.name),
      text(u.typeName ?? ''),
      int(u.soldNights),
      int(u.expectedNights),
      int(u.outOfServiceNights),
      int(u.ownerUseNights),
      int(u.channelNights),
      int(u.availableNights),
      bp(u.occupancyBp),
    ]),
  ];
  return parts(days, units);
}

export function revenueCsv(r: RevenueReport): string {
  const three = (m: { grossMinor: number; vatMinor: number; netMinor: number }) => [minor(m.grossMinor), minor(m.vatMinor), minor(m.netMinor)];
  const complete = (ok: boolean) => text(ok ? 'da' : 'ne');
  const sumOf = (pick: (p: RevenuePeriod) => Money3): Money3 =>
    r.periods.reduce(
      (s, p) => ({ grossMinor: s.grossMinor + pick(p).grossMinor, vatMinor: s.vatMinor + pick(p).vatMinor, netMinor: s.netMinor + pick(p).netMinor }),
      { grossMinor: 0, vatMinor: 0, netMinor: 0 },
    );
  const accommodation = sumOf((p) => p.accommodation);
  const other = sumOf((p) => p.other);
  const periods: Part = [
    ['Period', 'Kompletan', 'Smeštaj bruto', 'Smeštaj PDV', 'Smeštaj osnovica', 'Ostalo bruto', 'Ostalo PDV', 'Ostalo osnovica', 'Ukupno bruto', 'Ukupno PDV', 'Ukupno osnovica'],
    [
      ...r.periods.map((p) => [text(p.period), complete(p.complete), ...three(p.accommodation), ...three(p.other), ...three(p.total)]),
      [text('Ukupno'), complete(r.periods.every((p) => p.complete)), ...three(accommodation), ...three(other), ...three(r.totals.total)],
    ],
  ];
  const units: Part = [
    ['Jedinica', 'Smeštaj bruto', 'Smeštaj osnovica', 'Ostalo bruto', 'Ostalo osnovica', 'Ukupno bruto', 'Ukupno osnovica'],
    r.units.map((u) => [
      text(u.name),
      minor(u.accommodation.grossMinor),
      minor(u.accommodation.netMinor),
      minor(u.other.grossMinor),
      minor(u.other.netMinor),
      minor(u.total.grossMinor),
      minor(u.total.netMinor),
    ]),
  ];
  return parts(periods, units);
}

export function touristTaxCsv(r: TouristTaxReport): string {
  const amounts = r.totals.chargedMinor !== undefined;
  const row = (label: string, t: { adultNights: number; childNights: number; chargedMinor?: number }): CsvCell[] => [
    text(label),
    int(t.adultNights),
    int(t.childNights),
    ...(amounts ? [minor(t.chargedMinor ?? 0)] : []),
  ];
  return toCsv(
    ['Period', 'Noći odraslih', 'Noći dece', ...(amounts ? ['Zaduženo'] : [])],
    [...r.periods.map((p) => row(p.period, p)), row('Ukupno', r.totals)],
  );
}

const MODE = { manual: 'ručno', auto: 'automatski' } as const;

/** `amounts`: the rows carry the amount fields (owner, manager); without them the columns are not there. */
export function dailyCsv(rows: DailyRow[], amounts: boolean): string {
  const union = (pick: (r: DailyRow) => Record<string, number> | undefined) =>
    [...new Set(rows.flatMap((r) => Object.keys(pick(r) ?? {})))].sort();
  const kinds = amounts ? union((r) => r.chargesByKindMinor) : [];
  const methods = amounts ? union((r) => r.paymentsByMethodMinor) : [];
  // Training turnover in its own columns, only when some day had it; never part of the Uplata columns (owner P3).
  const training = amounts ? [...new Set(rows.flatMap((r) => Object.keys(r.trainingPaymentsByMethod ?? {})))].sort() : [];
  const trainingKinds = amounts ? [...new Set(rows.flatMap((r) => Object.keys(r.trainingChargesByKind ?? {})))].sort() : [];
  const header = [
    'Dan',
    'Način',
    'Dolasci',
    'Odlasci',
    'U objektu',
    'Nisu došli',
    ...(amounts ? ['Smeštaj', ...kinds.map((k) => `Zaduženje ${k}`), ...methods.map((m) => `Uplata ${m}`)] : []),
    ...training.flatMap((m) => [`Probni promet ${m} broj`, `Probni promet ${m} (obuka, ne ulazi u zbir)`]),
    ...trainingKinds.flatMap((k) => [`Probno zaduženje ${k} broj`, `Probno zaduženje ${k} (obuka, ne ulazi u zbir)`]),
  ];
  return toCsv(
    header,
    rows.map((r) => [
      text(r.day),
      text(MODE[r.mode]),
      int(r.arrivals),
      int(r.departures),
      int(r.inHouse),
      int(r.noShows),
      ...(amounts
        ? [
            minor(r.roomRevenueMinor ?? 0),
            ...kinds.map((k) => minor(r.chargesByKindMinor?.[k] ?? 0)),
            ...methods.map((m) => minor(r.paymentsByMethodMinor?.[m] ?? 0)),
          ]
        : []),
      ...training.flatMap((m) => [int(r.trainingPaymentsByMethod?.[m]?.count ?? 0), minor(r.trainingPaymentsByMethod?.[m]?.amountMinor ?? 0)]),
      ...trainingKinds.flatMap((k) => [int(r.trainingChargesByKind?.[k]?.count ?? 0), minor(r.trainingChargesByKind?.[k]?.amountMinor ?? 0)]),
    ]),
  );
}
