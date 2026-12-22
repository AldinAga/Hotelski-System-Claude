'use client';

import { addDays, formatDay } from '@/lib/format';
import {
  csvName,
  formatMoney,
  reportPath,
  type Money3,
  type ReportQuery,
  type RevenueReport as Report,
} from '@/lib/reports';
import { ReportCard, ReportTable } from './report-card';

const money = (m: Money3) => [m.grossMinor, m.netMinor];

/** A period is a day or a month, as the answer groups it; `YYYY-MM-01` of a month is shown as the month. */
function periodLabel(period: string, granularity: Report['granularity']): string {
  return granularity === 'month' ? `${period.slice(5, 7)}.${period.slice(0, 4)}.` : formatDay(period);
}

/**
 * Revenue per period and per unit, each amount twice: with VAT (as it stands on the folio) and without it. Only
 * the owner and the manager get this card (the route is theirs). ADR and RevPAR come from the server.
 */
export function RevenueReport({ query }: { query: ReportQuery }) {
  return (
    <ReportCard<Report>
      id="revenue"
      title="Prihod"
      path={reportPath('revenue', query)}
      csvPath={reportPath('revenue', query, 'csv')}
      csvFile={csvName('prihod', query)}
    >
      {(r) => {
        const lastClosed = r.throughDay > r.from ? addDays(r.throughDay, -1) : null;
        const open = r.periods.some((p) => !p.complete);
        return (
          <>
            <p role="status" className={open ? 'warn' : 'muted'}>
              {lastClosed
                ? `Prihod je prikazan do dana ${formatDay(lastClosed)} (dan koji nije zatvoren nije u zbiru ADR i RevPAR).`
                : 'Nijedan dan izabranog opsega još nije zatvoren, pa ADR i RevPAR nisu izračunati.'}
            </p>
            {r.vatIncomplete && (
              <p role="status" className="warn">
                {`Neke stavke nemaju PDV stopu i prikazane su sa PDV-om i u koloni „bez PDV-a“: ${formatMoney(r.unratedGrossMinor)} ${r.currency}.`}
              </p>
            )}
            {!r.vatPayer && <p className="muted">Objekat nije obveznik PDV-a: iznosi sa PDV-om i bez PDV-a su isti.</p>}

            <dl className="report-figures">
              <div>
                <dt>Prodate noći</dt>
                <dd>{r.totals.soldNights}</dd>
              </div>
              <div>
                <dt>Raspoložive noći</dt>
                <dd>{r.totals.availableNights}</dd>
              </div>
              <div>
                <dt>ADR (prosečna cena noći, bez PDV-a)</dt>
                <dd className="num">{r.totals.adrMinor === null ? '–' : formatMoney(r.totals.adrMinor)}</dd>
              </div>
              <div>
                <dt>RevPAR (prihod po raspoloživoj noći, bez PDV-a)</dt>
                <dd className="num">{r.totals.revparMinor === null ? '–' : formatMoney(r.totals.revparMinor)}</dd>
              </div>
            </dl>

            <ReportTable caption={`Prihod po ${r.granularity === 'month' ? 'mesecima' : 'danima'}, iznosi u ${r.currency}`}>
              <thead>
                <tr>
                  <th scope="col">Period</th>
                  <th scope="col">Stanje</th>
                  <th scope="col" className="num">Smeštaj sa PDV-om</th>
                  <th scope="col" className="num">Smeštaj bez PDV-a</th>
                  <th scope="col" className="num">Ostalo sa PDV-om</th>
                  <th scope="col" className="num">Ostalo bez PDV-a</th>
                  <th scope="col" className="num">Ukupno sa PDV-om</th>
                  <th scope="col" className="num">PDV</th>
                  <th scope="col" className="num">Ukupno bez PDV-a</th>
                </tr>
              </thead>
              <tbody>
                {r.periods.map((p) => {
                  const [accGross, accNet] = money(p.accommodation);
                  const [otherGross, otherNet] = money(p.other);
                  return (
                    <tr key={p.period}>
                      <th scope="row">{periodLabel(p.period, r.granularity)}</th>
                      <td>{p.complete ? 'Zatvoreno' : 'Delimično: dan nije zatvoren'}</td>
                      <td className="num">{formatMoney(accGross)}</td>
                      <td className="num">{formatMoney(accNet)}</td>
                      <td className="num">{formatMoney(otherGross)}</td>
                      <td className="num">{formatMoney(otherNet)}</td>
                      <td className="num">{formatMoney(p.total.grossMinor)}</td>
                      <td className="num">{formatMoney(p.total.vatMinor)}</td>
                      <td className="num">{formatMoney(p.total.netMinor)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Ukupno</th>
                  <td colSpan={5} />
                  <td className="num">{formatMoney(r.totals.total.grossMinor)}</td>
                  <td className="num">{formatMoney(r.totals.total.vatMinor)}</td>
                  <td className="num">{formatMoney(r.totals.total.netMinor)}</td>
                </tr>
              </tfoot>
            </ReportTable>

            <ReportTable caption={`Prihod po jedinicama, iznosi u ${r.currency}`}>
              <thead>
                <tr>
                  <th scope="col">Jedinica</th>
                  <th scope="col" className="num">Smeštaj sa PDV-om</th>
                  <th scope="col" className="num">Smeštaj bez PDV-a</th>
                  <th scope="col" className="num">Ostalo sa PDV-om</th>
                  <th scope="col" className="num">Ostalo bez PDV-a</th>
                  <th scope="col" className="num">Ukupno sa PDV-om</th>
                  <th scope="col" className="num">Ukupno bez PDV-a</th>
                </tr>
              </thead>
              <tbody>
                {r.units.map((u) => (
                  <tr key={u.unitId ?? `type:${u.unitTypeId}`}>
                    <th scope="row">{u.name}</th>
                    <td className="num">{formatMoney(u.accommodation.grossMinor)}</td>
                    <td className="num">{formatMoney(u.accommodation.netMinor)}</td>
                    <td className="num">{formatMoney(u.other.grossMinor)}</td>
                    <td className="num">{formatMoney(u.other.netMinor)}</td>
                    <td className="num">{formatMoney(u.total.grossMinor)}</td>
                    <td className="num">{formatMoney(u.total.netMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </ReportTable>

            <p className="muted">
              {`Boravišna taksa (${formatMoney(r.notRevenue.touristTaxMinor)} ${r.currency}) i depoziti (${formatMoney(r.notRevenue.depositMinor)} ${r.currency}) nisu prihod objekta i nisu u zbiru. `}
              {r.totals.noShowNetMinor !== 0 && `Naknade za goste koji nisu došli (${formatMoney(r.totals.noShowNetMinor)} ${r.currency} bez PDV-a) jesu prihod, ali ne ulaze u ADR i RevPAR. `}
              PDV se izdvaja jednom po grupi (dan, jedinica, vrsta, stopa), pa zbir može da se razlikuje od zbira pojedinačnih računa za nekoliko para.
            </p>
          </>
        );
      }}
    </ReportCard>
  );
}
