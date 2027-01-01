'use client';

import { useRef, useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import { DOCUMENT_TYPE_LABEL, SEX_LABEL } from '@/lib/eturista-types';
import { messageFor } from '@/lib/messages';
import type { Guest } from '@/lib/types';
import { Modal } from './modal';

type IdentityField = 'sex' | 'birthDate' | 'citizenship' | 'documentType' | 'address';
const FIELDS: IdentityField[] = ['sex', 'birthDate', 'citizenship', 'documentType', 'address'];

/** "Pasoš ••••1234": the API gives back only the last four characters (none for a number shorter than 8). */
export function documentText(g: Pick<Guest, 'documentType' | 'documentNumberSet' | 'documentNumberLast4'>): string {
  const type = g.documentType ? (DOCUMENT_TYPE_LABEL[g.documentType] ?? g.documentType) : null;
  const number = g.documentNumberLast4 ? `••••${g.documentNumberLast4}` : g.documentNumberSet ? 'broj je upisan' : null;
  return [type, number].filter(Boolean).join(' ') || 'nije upisan';
}

/**
 * The guest's e-Turista fields (PATCH /guests/:id), all optional (owner decision E2). Only changed fields are sent;
 * an emptied field is sent as null, which clears it. The document number is never shown or prefilled: it is sent
 * only when typed, and the old one is kept otherwise.
 */
export function GuestIdentityDialog({ guest, readOnly, readOnlyReason, onSaved, onClose }: {
  guest: Guest;
  readOnly: boolean;
  readOnlyReason?: string;
  onSaved: (g: Guest) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState<Record<IdentityField, string>>(() => ({
    sex: guest.sex ?? '',
    birthDate: guest.birthDate ?? '',
    citizenship: guest.citizenship ?? '',
    documentType: guest.documentType ?? '',
    address: guest.address ?? '',
  }));
  const [documentNumber, setDocumentNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const inFlight = useRef(false);
  const name = `${guest.firstName} ${guest.lastName}`;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (readOnly || inFlight.current) return;
    const changes: Record<string, string | null> = {};
    for (const f of FIELDS) {
      const value = (f === 'citizenship' ? form[f].trim().toUpperCase() : form[f].trim()) || null;
      if (value !== (guest[f] ?? null)) changes[f] = value;
    }
    const number = documentNumber.trim();
    if (number) changes.documentNumber = number;
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    await patch(changes);
  }

  async function patch(changes: Record<string, string | null>) {
    if (readOnly || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      onSaved(await api<Guest>(`/guests/${encodeURIComponent(guest.id)}`, send('PATCH', changes)));
    } catch (err) {
      setError(messageFor(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const set = (f: IdentityField) => (e: { target: { value: string } }) => setForm({ ...form, [f]: e.target.value });

  return (
    <Modal title={`Podaci za e-Turistu: ${name}`} onClose={onClose} busy={busy}>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        {readOnly && readOnlyReason && <p role="status" className="muted">{readOnlyReason}</p>}
        <p className="muted">Sva polja su opciona. Lista za e-Turistu navodi ona koja nedostaju.</p>
        <div className="row">
          <label>
            Pol
            <select value={form.sex} disabled={readOnly} onChange={set('sex')}>
              <option value="">Nije upisan</option>
              {Object.entries(SEX_LABEL).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Datum rođenja
            <input type="date" value={form.birthDate} disabled={readOnly} onChange={set('birthDate')} />
          </label>
          <label>
            Državljanstvo
            <input
              value={form.citizenship}
              disabled={readOnly}
              maxLength={2}
              autoComplete="off"
              aria-describedby={`cit-${guest.id}`}
              onChange={set('citizenship')}
            />
          </label>
        </div>
        <p id={`cit-${guest.id}`} className="muted">
          Dva slova oznake države, npr. RS, DE, IT.
        </p>
        <div className="row">
          <label>
            Vrsta dokumenta
            <select value={form.documentType} disabled={readOnly} onChange={set('documentType')}>
              <option value="">Nije upisana</option>
              {Object.entries(DOCUMENT_TYPE_LABEL).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Broj dokumenta
            <input
              value={documentNumber}
              disabled={readOnly}
              maxLength={50}
              autoComplete="off"
              aria-describedby={`doc-${guest.id}`}
              onChange={(e) => setDocumentNumber(e.target.value)}
            />
          </label>
        </div>
        <p id={`doc-${guest.id}`} className="muted">
          {guest.documentNumberSet
            ? `${guest.documentNumberLast4 ? `Upisan broj ••••${guest.documentNumberLast4}.` : 'Broj je upisan.'} Prazno polje zadržava upisan broj.`
            : 'Broj nije upisan.'}
        </p>
        {/* Owner decision W2: a stored number can be removed (PATCH documentNumber null), alone and after a confirmation. */}
        {guest.documentNumberSet &&
          (confirmRemove ? (
            <div className="stack" role="group" aria-label="Potvrda uklanjanja broja dokumenta">
              <p>Upisan broj dokumenta biće obrisan. Ovo se ne može vratiti.</p>
              <div className="row">
                <button type="button" className="danger" disabled={busy || readOnly} onClick={() => void patch({ documentNumber: null })}>
                  Da, ukloni broj
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => setConfirmRemove(false)}>
                  Ne
                </button>
              </div>
            </div>
          ) : (
            <div className="row">
              <button type="button" className="danger" disabled={busy || readOnly} onClick={() => setConfirmRemove(true)}>
                Ukloni broj dokumenta
              </button>
            </div>
          ))}
        <label>
          Adresa
          <input value={form.address} disabled={readOnly} maxLength={300} autoComplete="off" onChange={set('address')} />
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="row">
          <button type="submit" disabled={busy || readOnly}>
            Sačuvaj
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </form>
    </Modal>
  );
}
