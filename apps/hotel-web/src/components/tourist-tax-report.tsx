'use client';

import { formatDay } from '@/lib/format';
import { csvName, formatMoney, reportPath, type ReportQuery, type TouristTaxReport as Report } from '@/lib/reports';
import { ReportCard, ReportTable } from './report-card';

function periodLabel(period: string, granularity: Report['granularity']): string {
  return granularity === 'month' ? `${period.slice(5, 7)}.${period.slice(0, 4)}.` : formatDay(period);
}

/**
 * Person-nights (adults and children as booked) and the tourist tax booked on folios. The "Zaduženo" column
 * is there only for the owner and the manager: for the others the answer has no such field, so there is nothing to hide.
 */
export function TouristTaxReport({ query }: { query: ReportQuery }) {
  return (
    <ReportCard<Report>
      id="tourist-tax"
      title="Noćenja i boravišna taksa"
      path={reportPath('tourist-tax', query)}
      csvPath={reportPath('tourist-tax', query, 'csv')}
      csvFile={csvName('taksa', query)}
    >
      {(r) => {
        const amounts = r.totals.chargedMinor !== undefined;
        return (
          <>
            <ReportTable caption={`Noćenja po ${r.granularity === 'month' ? 'mesecima' : 'danima'}`}>
              <thead>
                <tr>
                  <th scope="col">Period</th>
                  <th scope="col" className="num">Noći odraslih</th>
                  <th scope="col" className="num">Noći dece</th>
                  {amounts && (
                    <th scope="col" className="num">Zaduženo</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {r.periods.map((p) => (
                  <tr key={p.period}>
                    <th scope="row">{periodLabel(p.period, r.granularity)}</th>
                    <td className="num">{p.adultNights}</td>
                    <td className="num">{p.childNights}</td>
                    {amounts && <td className="num">{formatMoney(p.chargedMinor ?? 0)}</td>}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Ukupno</th>
                  <td className="num">{r.totals.adultNights}</td>
                  <td className="num">{r.totals.childNights}</td>
                  {amounts && <td className="num">{formatMoney(r.totals.chargedMinor ?? 0)}</td>}
                </tr>
              </tfoot>
            </ReportTable>
            <p className="muted">
              Noći se broje do prvog dana koji nije proknjižen, za goste koji su prijavljeni ili odjavljeni, onako kako su rezervisani. „Zaduženo“ je boravišna taksa knjižena na folijima, ne ono što su gosti platili. Do e-Turiste (1c) taksa se ne knjiži automatski;
              prikazano je ono što je ručno uneto.
            </p>
          </>
        );
      }}
    </ReportCard>
  );
}
