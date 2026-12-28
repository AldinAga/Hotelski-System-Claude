'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError, api, send } from '@/lib/api';
import { addDays, formatDay, formatRsd } from '@/lib/format';
import { messageFor } from '@/lib/messages';
import type { ChangeDatesPreview, Reservation, ReservationStay } from '@/lib/types';
import type { LicenceLock, LicenceMode } from '@/lib/use-read-only';

interface Props {
  stay: ReservationStay;
  reservation: Reservation;
  /** The open business day (YYYY-MM-DD), or null while it is not known. */
  businessDate: string | null;
  /** Changing dates is a reservation.update: only a full licence may do it (safe mode and no licence are read only). */
  licence: LicenceMode;
  /** A suspension or a revocation refuses reservation.update too, even while a revoked licence is still VALID (mode full). */
  lock?: LicenceLock;
  /** Called after the change (with the text to show) or after a refusal that means the page is out of date. */
  onChanged: (notice?: string) => void | Promise<void>;
}

/**
 * "Promeni datume" of one stay: an expected stay may move both dates, a guest in the house only the departure.
 * The preview says which nights come and go and what that does to the price; Potvrdi sends exactly the dates
 * the preview was made for, with the version of the reservation this screen read.
 */
export function StayDatesPanel({ stay, reservation, businessDate, licence, lock = null, onChanged }: Props) {
  const inHouse = stay.status === 'in_house';
  const [open, setOpen] = useState(false);
  const [arrival, setArrival] = useState(stay.arrival);
  const [departure, setDeparture] = useState(stay.departure);
  const [preview, setPreview] = useState<ChangeDatesPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // State updates land after the next click can already fire; the ref closes that gap.
  const inFlight = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      headingRef.current?.focus();
    } else if (wasOpen.current) {
      wasOpen.current = false;
      openRef.current?.focus();
    }
  }, [open]);

  // The page was read again (new dates of this stay): the fields and any old result start over.
  useEffect(() => {
    setArrival(stay.arrival);
    setDeparture(stay.departure);
    setPreview(null);
  }, [stay.arrival, stay.departure]);

  const editable = (stay.status === 'expected' || stay.status === 'in_house') && reservation.status === 'confirmed';
  if (!editable && !error) return null;

  const usable = licence === 'full' && lock === null;
  const valid = arrival !== '' && departure !== '' && departure > arrival;
  const unchanged = arrival === stay.arrival && departure === stay.departure;
  // The API refuses a departure of a guest in the house before the open business day (422 departure_before_business_date).
  const dayAfterArrival = arrival ? addDays(arrival, 1) : undefined;
  const departureMin =
    inHouse && businessDate && (!dayAfterArrival || businessDate > dayAfterArrival) ? businessDate : dayAfterArrival;

  async function once(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  /** Any refusal drops the result on screen (it may be out of date); a 409 also means the page is, so it is read again. */
  async function refused(err: unknown) {
    setPreview(null);
    setError(
      err instanceof ApiError && err.code === 'stay_not_editable'
        ? 'Datumi ovog boravka se ne mogu menjati. Osvežite prikaz.'
        : messageFor(err),
    );
    if (err instanceof ApiError && err.status === 409) await onChanged();
  }

  function edit(change: () => void) {
    change();
    setPreview(null);
    setError(null);
  }

  function close() {
    setOpen(false);
    setPreview(null);
    setError(null);
    setArrival(stay.arrival);
    setDeparture(stay.departure);
  }

  function showPreview() {
    return once(async () => {
      setPreview(null);
      try {
        const query = new URLSearchParams(inHouse ? { departure } : { arrival, departure });
        setPreview(await api<ChangeDatesPreview>(`/stays/${stay.id}/change-dates-preview?${query.toString()}`));
      } catch (err) {
        await refused(err);
      }
    });
  }

  function confirm() {
    if (!preview) return Promise.resolve();
    const { proposed } = preview;
    return once(async () => {
      try {
        await api(
          `/stays/${stay.id}/change-dates`,
          send('POST', { arrival: proposed.arrival, departure: proposed.departure, version: reservation.version }),
        );
        setOpen(false);
        setPreview(null);
        await onChanged('Datumi boravka su promenjeni.');
      } catch (err) {
        await refused(err);
      }
    });
  }

  const headingId = `dates-${stay.id}`;
  return (
    <div className="stay-block">
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {editable && !open && (
        <div className="stay-actions">
          <button type="button" ref={openRef} disabled={busy || !usable} onClick={() => setOpen(true)}>
            Promeni datume
          </button>
        </div>
      )}
      {editable && open && (
        <section className="card stack" aria-labelledby={headingId}>
          <h4 id={headingId} tabIndex={-1} ref={headingRef} className="stay-subhead">
            Promena datuma
          </h4>
          <div className="row">
            {inHouse ? (
              <p className="muted">{`Gost je prijavljen, dolazak ${formatDay(stay.arrival)} se ne menja.`}</p>
            ) : (
              <label>
                Dolazak
                <input
                  type="date"
                  value={arrival}
                  min={businessDate ?? undefined}
                  disabled={busy || !usable}
                  onChange={(e) => edit(() => setArrival(e.target.value))}
                />
              </label>
            )}
            <label>
              Odlazak
              <input
                type="date"
                value={departure}
                min={departureMin}
                disabled={busy || !usable}
                onChange={(e) => edit(() => setDeparture(e.target.value))}
              />
            </label>
          </div>
          {preview && (
            <div className="stack" aria-live="polite">
              {preview.nightsToAdd.length > 0 && (
                <div>
                  <div>Noći koje se dodaju</div>
                  <table className="nights">
                    <tbody>
                      {preview.nightsToAdd.map((n) => (
                        <tr key={n.night}>
                          <td>{formatDay(n.night)}</td>
                          <td className="num">{formatRsd(n.priceMinor)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="muted">Nove noći se računaju po današnjem cenovniku, ostale zadržavaju dogovorenu cenu.</div>
                </div>
              )}
              {preview.nightsToRemove.length > 0 && <div>{`Noći koje se uklanjaju: ${preview.nightsToRemove.map(formatDay).join(', ')}.`}</div>}
              {preview.nightsToAdd.length === 0 && preview.nightsToRemove.length === 0 && <div className="muted">Nijedna noć se ne menja.</div>}
              {preview.postedNights.length > 0 && (
                <div className="warn">{`Smeštaj za noći ${preview.postedNights.map(formatDay).join(', ')} je već knjižen na folio, pa se one ne mogu ukloniti.`}</div>
              )}
              <strong>{`Razlika u ceni: ${formatRsd(preview.deltaMinor)}`}</strong>
            </div>
          )}
          <div className="stay-actions">
            {!preview && (
              <button type="button" disabled={busy || !usable || !valid || unchanged} onClick={() => void showPreview()}>
                Pregled
              </button>
            )}
            {preview && (
              <button type="button" disabled={busy || !usable || preview.postedNights.length > 0} onClick={() => void confirm()}>
                Potvrdi
              </button>
            )}
            <button type="button" className="secondary" disabled={busy} onClick={close}>
              Odustani
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
