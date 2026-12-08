'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError, api, send } from '@/lib/api';
import { messageFor } from '@/lib/messages';
import type { Company, Folio, Reservation } from '@/lib/types';
import { useModules } from '@/lib/use-modules';

const EDITABLE = new Set(['requested', 'confirmed']);

const WARNING =
  'Na foliju ove rezervacije postoje plaćanja „Na račun firme“. Promena firme ne menja ta plaćanja ni izdate fakture. Pritisnite „Sačuvaj firmu“ još jednom da potvrdite.';

/** True when a stay's folio holds a company_account payment that is still in force. */
async function hasCompanyAccountPayments(r: Reservation): Promise<boolean> {
  // A failed read throws: the change is blocked (error shown) until the folio can be checked.
  const folios = await Promise.all(r.stays.map((s) => api<Folio>(`/stays/${s.id}/folio`)));
  return folios.some((f) => f.payments.some((p) => p.method === 'company_account' && p.amountMinor > 0 && p.voidedBy === null));
}

/**
 * The company a reservation is billed to (hotel.b2b): POST /reservations/:id/company.
 * Inactive companies are not offered (the API refuses them); the one already on the
 * reservation stays visible. Clearing or changing it while the folio has "Na račun firme"
 * payments asks twice, because the API does not block that.
 */
export function ReservationCompany({ reservation, readOnly, onChanged }: { reservation: Reservation; readOnly: boolean; onChanged: (text: string) => Promise<void> }) {
  const modules = useModules();
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const current = reservation.companyId ?? '';
  const [choice, setChoice] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const enabled = modules.has('hotel.b2b');

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api<Company[]>('/companies')
      .then((c) => {
        if (live) setCompanies(c);
      })
      .catch((err: unknown) => {
        if (live) setError(messageFor(err));
      });
    return () => {
      live = false;
    };
  }, [enabled]);

  useEffect(() => setChoice(current), [current]);

  if (!enabled) return null;
  const options = (companies ?? []).filter((c) => c.active || c.id === current);

  async function save() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      if (current !== '' && warning === null && (await hasCompanyAccountPayments(reservation))) {
        setWarning(WARNING);
        return;
      }
      await api(`/reservations/${reservation.id}/company`, send('POST', { companyId: choice === '' ? null : choice, version: reservation.version }));
      setWarning(null);
      await onChanged(choice === '' ? 'Firma je uklonjena sa rezervacije.' : 'Firma je dodeljena rezervaciji.');
    } catch (err) {
      setWarning(null);
      setError(messageFor(err));
      // The API keeps the firm: the select goes back to what the reservation really has.
      if (err instanceof ApiError && err.code === 'company_account_in_use') setChoice(current);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="card stack">
      <div className="row">
        <label>
          Firma
          <select
            value={choice}
            disabled={busy || readOnly || companies === null || !EDITABLE.has(reservation.status)}
            onChange={(e) => {
              setChoice(e.target.value);
              setWarning(null);
            }}
          >
            <option value="" disabled={companies === null}>
              {companies === null ? 'Učitavanje…' : 'Bez firme'}
            </option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.active ? c.name : `${c.name} (neaktivna)`}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={busy || readOnly || choice === current || !EDITABLE.has(reservation.status)} onClick={() => void save()}>
          Sačuvaj firmu
        </button>
      </div>
      {warning && (
        <p role="status" className="warn">
          {warning}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}
