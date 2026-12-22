'use client';

import { formatDay } from '@/lib/format';
import { csvName, formatBp, reportPath, type OccupancyReport as Report, type ReportQuery } from '@/lib/reports';
import { ReportCard, ReportTable } from './report-card';

/** Occupancy per day and per unit. No amounts in it, so every role that sees the card sees all of it. */
export function OccupancyReport({ query }: { query: ReportQuery }) {
  return (
    <ReportCard<Report>
      id="occupancy"
      title="Popunjenost"
      path={reportPath('occupancy', query)}
      csvPath={reportPath('occupancy', query, 'csv')}
      csvFile={csvName('popunjenost', query)}
    >
      {(r) => (
        <>
          <ReportTable caption="Popunjenost po danima">
            <thead>
              <tr>
                <th scope="col">Dan</th>
                <th scope="col" className="num">Jedinica u prodaji</th>
                <th scope="col" className="num">Van prodaje</th>
                <th scope="col" className="num">Vlasnik koristi</th>
                <th scope="col" className="num">Preko kanala</th>
                <th scope="col" className="num">Prodato</th>
                <th scope="col" className="num">Najavljeno</th>
                <th scope="col" className="num">Raspoloživo</th>
                <th scope="col" className="num">Popunjenost</th>
                <th scope="col" className="num">Samo naše</th>
              </tr>
            </thead>
            <tbody>
              {r.days.map((d) => (
                <tr key={d.day}>
                  <th scope="row">{formatDay(d.day)}</th>
                  <td className="num">{d.total}</td>
                  <td className="num">{d.outOfService}</td>
                  <td className="num">{d.ownerUse}</td>
                  <td className="num">{d.channel}</td>
                  <td className="num">{d.sold}</td>
                  <td className="num">{d.expected}</td>
                  <td className="num">{d.available}</td>
                  <td className="num">{formatBp(d.occupancyBp)}</td>
                  <td className="num">{formatBp(d.soldOnlyBp)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Ukupno</th>
                <td className="num">{r.totals.total}</td>
                <td className="num">{r.totals.outOfService}</td>
                <td className="num">{r.totals.ownerUse}</td>
                <td className="num">{r.totals.channel}</td>
                <td className="num">{r.totals.sold}</td>
                <td className="num">{r.totals.expected}</td>
                <td className="num">{r.totals.available}</td>
                <td className="num">{formatBp(r.totals.occupancyBp)}</td>
                <td className="num">{formatBp(r.totals.soldOnlyBp)}</td>
              </tr>
            </tfoot>
          </ReportTable>
          <p className="muted">
            Za ceo opseg se sabiraju noći, ne prosek dnevnih procenata. Noć koju je prodao kanal računa se kao zauzeta. „Samo naše“ računa samo naše rezervacije. „Najavljeno“ su noći
            gostiju koji još nisu stigli: nisu prodate i nisu u procentima. „Van prodaje“ (kvar, ručni blok) i „Vlasnik koristi“ ne ulaze u raspoložive noći.
          </p>
          <ReportTable caption="Popunjenost po jedinicama">
            <thead>
              <tr>
                <th scope="col">Jedinica</th>
                <th scope="col">Tip</th>
                <th scope="col" className="num">Prodato</th>
                <th scope="col" className="num">Najavljeno</th>
                <th scope="col" className="num">Van prodaje</th>
                <th scope="col" className="num">Vlasnik koristi</th>
                <th scope="col" className="num">Preko kanala</th>
                <th scope="col" className="num">Raspoloživo</th>
                <th scope="col" className="num">Popunjenost</th>
              </tr>
            </thead>
            <tbody>
              {r.units.map((u) => (
                <tr key={u.unitId ?? `type:${u.unitTypeId}`}>
                  <th scope="row">{u.name}</th>
                  <td>{u.typeName ?? '–'}</td>
                  <td className="num">{u.soldNights}</td>
                  <td className="num">{u.expectedNights}</td>
                  <td className="num">{u.outOfServiceNights}</td>
                  <td className="num">{u.ownerUseNights}</td>
                  <td className="num">{u.channelNights}</td>
                  <td className="num">{u.availableNights}</td>
                  <td className="num">{formatBp(u.occupancyBp)}</td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        </>
      )}
    </ReportCard>
  );
}
