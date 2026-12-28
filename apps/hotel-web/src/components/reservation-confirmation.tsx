'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { formatDay, formatRsd, nightsBetween, nightsLabel } from '@/lib/format';
import { TRAINING_MARK, typeLabel, type Reservation, type TrainingModeView, type UnitType } from '@/lib/types';

/**
 * "Štampaj potvrdu" is offered for a reservation that is not cancelled, and only on the full view: the in-house view
 * of a suspended licence has no note field (InHouseReservationView), so the confirmation would show less than it says.
 */
export function canPrintConfirmation(r: Reservation): boolean {
  return r.status !== 'cancelled' && 'note' in r;
}

/**
 * A one-page A4 confirmation of the booking, from GET /reservations/:id as the screen already has it: number, holder,
 * dates, room type and people, the note and the amount the screen shows. No card data, no e-mail or phone. The print
 * CSS (globals.css, @media print) prints only the article; the toolbar is .no-print.
 * shortcut: the property's name is not in the reservation view and the receptionist cannot read the legal profile, so
 * the confirmation has no hotel name; add it when a view every desk role can read carries it.
 */
export function ReservationConfirmation({
  reservation: r,
  types,
  onClose,
}: {
  reservation: Reservation;
  types: Map<string, UnitType>;
  onClose: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  // Training mode (as on the folio): a confirmation printed while staff practise says so; a failed read leaves it off.
  const [training, setTraining] = useState(false);
  useEffect(() => {
    let live = true;
    api<TrainingModeView>('/settings/training-mode')
      .then((t) => {
        if (live) setTraining(t.trainingMode);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const stays = r.stays.filter((s) => s.status !== 'cancelled' && s.status !== 'no_show');

  return (
    <main className="doc-page">
      <div className="doc-toolbar no-print">
        <button type="button" className="secondary" onClick={onClose}>
          ‹ Nazad
        </button>
        <button type="button" onClick={() => window.print()}>
          Štampaj
        </button>
      </div>
      <article className="doc doc--a4" aria-labelledby="confirmation-title">
        <header className="doc-header">
          <h1 id="confirmation-title" tabIndex={-1} ref={headingRef}>
            {`Potvrda rezervacije ${r.number}`}
          </h1>
          {training && <p className="doc-notice doc-training">{TRAINING_MARK}</p>}
        </header>
        <section className="doc-block" aria-label="Nosilac rezervacije">
          <p>
            <span className="doc-label">Nosilac</span> {`${r.holder.firstName} ${r.holder.lastName}`}
          </p>
        </section>
        {stays.map((s) => {
          const type = s.unitTypeId ? types.get(s.unitTypeId) : undefined;
          return (
            <section key={s.id} className="doc-block" aria-label={`Boravak ${formatDay(s.arrival)} – ${formatDay(s.departure)}`}>
              <p>
                <span className="doc-label">Dolazak</span> {formatDay(s.arrival)}
              </p>
              <p>
                <span className="doc-label">Odlazak</span> {`${formatDay(s.departure)} · ${nightsLabel(nightsBetween(s.arrival, s.departure))}`}
              </p>
              {type && (
                <p>
                  <span className="doc-label">Smeštaj</span> {typeLabel(type)}
                </p>
              )}
              <p>
                <span className="doc-label">Osobe</span> {`${s.adults} odr.${s.children ? ` + ${s.children} dece` : ''}`}
              </p>
            </section>
          );
        })}
        {r.note && (
          <section className="doc-block" aria-label="Napomena">
            <p>
              <span className="doc-label">Napomena</span>
            </p>
            <p className="pre-wrap">{r.note}</p>
          </section>
        )}
        <dl className="doc-totals">
          <div className="doc-due">
            <dt>Ukupno</dt>
            <dd>{formatRsd(stays.reduce((sum, s) => sum + s.totalMinor, 0))}</dd>
          </div>
        </dl>
      </article>
    </main>
  );
}
