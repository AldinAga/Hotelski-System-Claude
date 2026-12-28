'use client';

import { useRef, useState } from 'react';
import { api, send } from '@/lib/api';
import { messageFor } from '@/lib/messages';
import type { Reservation } from '@/lib/types';

const EDITABLE = new Set(['requested', 'confirmed']);
export const NOTE_MAX = 2000;

/**
 * The reservation note and "Izmeni napomenu": POST /reservations/:id/note with the version this screen read; the page
 * is read again after a save. The in-house view (suspended licence) has no note field: nothing is shown then.
 */
export function ReservationNote({
  reservation,
  readOnly,
  onChanged,
}: {
  reservation: Reservation;
  readOnly: boolean;
  onChanged: (text: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  if (!('note' in reservation)) return null;
  const editable = EDITABLE.has(reservation.status);

  async function save(text: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await api(`/reservations/${reservation.id}/note`, send('POST', { note: text, version: reservation.version }));
      setDraft(null);
      await onChanged(text.trim() === '' ? 'Napomena je obrisana.' : 'Napomena je sačuvana.');
    } catch (err) {
      setError(messageFor(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (draft === null) {
    return (
      <>
        {reservation.note && <div className="pre-wrap">{reservation.note}</div>}
        {editable && (
          <div className="row">
            <button type="button" className="secondary" disabled={readOnly} onClick={() => setDraft(reservation.note ?? '')}>
              Izmeni napomenu
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="stack">
      <label>
        Napomena
        <textarea value={draft} maxLength={NOTE_MAX} rows={4} onChange={(e) => setDraft(e.target.value)} disabled={busy} aria-describedby="note-count" />
      </label>
      <span id="note-count" className="muted">{`${draft.length} / ${NOTE_MAX}`}</span>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="row">
        <button type="button" disabled={busy || readOnly || draft.length > NOTE_MAX} onClick={() => void save(draft)}>
          Snimi
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            setDraft(null);
            setError(null);
          }}
        >
          Otkaži
        </button>
      </div>
    </div>
  );
}
