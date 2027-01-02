'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import { messageFor } from '@/lib/messages';
import type { Guest, ReservationStay, StayGuest } from '@/lib/types';
import { STATUS_LABEL } from '@/lib/eturista-types';
import { GuestIdentityDialog, documentText } from './guest-identity-dialog';

/** Guests can be changed while the stay is waiting or in the house (the API refuses the rest). */
const EDITABLE = new Set(['expected', 'in_house']);

const fullName = (g: Pick<Guest, 'firstName' | 'lastName'>) => `${g.firstName} ${g.lastName}`;

type Contact = { firstName: string; lastName: string; email: string; phone: string };
export type GuestUpdate = Partial<Guest> & Pick<Guest, 'id'>;

const contactOf = (g: StayGuest): Contact => ({ firstName: g.firstName, lastName: g.lastName, email: g.email ?? '', phone: g.phone ?? '' });

/**
 * The guests of one stay: who they are, who holds the stay, add, remove, change the holder, correct a guest's
 * name, e-mail and phone (PATCH /guests/:id, the guest record itself: the change shows on every reservation of
 * that guest). The reservation can handle guest saves and guest-list requests across all its stays.
 * `eturista` (hotel.eturista in the licence, read by the page) adds the guests' e-Turista fields; without it they
 * are not shown at all.
 */
export function StayGuests({
  stay,
  readOnly,
  readOnlyReason,
  onChanged,
  onGuestListRequest,
  onGuestSaved,
  eturista = false,
}: {
  stay: ReservationStay;
  readOnly: boolean;
  readOnlyReason?: string;
  onChanged?: () => void;
  onGuestListRequest?: (request: () => Promise<StayGuest[]>) => Promise<void>;
  onGuestSaved?: (guest: GuestUpdate) => void;
  eturista?: boolean;
}) {
  const [localGuests, setLocalGuests] = useState<StayGuest[]>(stay.guests);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Guest[] | null>(null);
  const [fresh, setFresh] = useState({ firstName: '', lastName: '', email: '', phone: '' });
  /** The guest being corrected: `initial` is what the form opened with (the diff base), `form` what is typed. */
  const [editing, setEditing] = useState<{ id: string; initial: Contact; form: Contact } | null>(null);
  /** The guest whose e-Turista fields are open in the dialog. */
  const [identity, setIdentity] = useState<StayGuest | null>(null);
  const inFlight = useRef(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const editRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const managedByReservation = onGuestListRequest !== undefined;
  // When rendered on its own, the list also follows a refreshed stay.
  useEffect(() => {
    if (!managedByReservation) setLocalGuests(stay.guests);
  }, [managedByReservation, stay.guests]);

  const guests = managedByReservation ? stay.guests : localGuests;
  const capacity = stay.adults + stay.children;
  const full = guests.length >= capacity;
  const editable = EDITABLE.has(stay.status);

  async function once(action: () => Promise<void>) {
    if (readOnly || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const base = `/stays/${stay.id}/guests`;

  async function updateGuestList(path: string, options: RequestInit) {
    const request = () => api<StayGuest[]>(path, options);
    if (onGuestListRequest) await onGuestListRequest(request);
    else setLocalGuests(await request());
  }

  function guestSaved(saved: GuestUpdate) {
    if (onGuestSaved) onGuestSaved(saved);
    else setLocalGuests((list) => list.map((g) => g.id === saved.id ? { ...g, ...saved, isPrimary: g.isPrimary } : g));
  }

  function closeAdding() {
    setAdding(false);
    setQuery('');
    setFound(null);
    setFresh({ firstName: '', lastName: '', email: '', phone: '' });
    // The form is gone: keep the keyboard where the person was.
    requestAnimationFrame(() => addRef.current?.focus());
  }

  function search(e: FormEvent) {
    e.preventDefault();
    return once(async () => {
      setFound(await api<Guest[]>(`/guests?q=${encodeURIComponent(query.trim())}`));
    });
  }

  function addExisting(guestId: string) {
    return once(async () => {
      await updateGuestList(base, send('POST', { guestId }));
      closeAdding();
    });
  }

  function addNew(e: FormEvent) {
    e.preventDefault();
    const firstName = fresh.firstName.trim();
    const lastName = fresh.lastName.trim();
    if (!firstName || !lastName) {
      setError('Unesite ime i prezime gosta.');
      return;
    }
    const email = fresh.email.trim();
    const phone = fresh.phone.trim();
    return once(async () => {
      const guest = { firstName, lastName, ...(email ? { email } : {}), ...(phone ? { phone } : {}) };
      await updateGuestList(base, send('POST', { guest }));
      closeAdding();
    });
  }

  function remove(guestId: string) {
    return once(async () => {
      await updateGuestList(`${base}/${guestId}`, send('DELETE'));
    });
  }

  function startEdit(g: StayGuest) {
    if (adding) closeAdding();
    setNotice(null);
    setEditing({ id: g.id, initial: contactOf(g), form: contactOf(g) });
  }

  function closeEdit(guestId: string) {
    setEditing(null);
    requestAnimationFrame(() => editRefs.current[guestId]?.focus());
  }

  function saveEdit(e: FormEvent, g: StayGuest, form: Contact, initial: Contact) {
    e.preventDefault();
    const next = {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      email: form.email.trim(),
      phone: form.phone.trim(),
    };
    if (!next.firstName || !next.lastName) {
      setError('Unesite ime i prezime gosta.');
      return;
    }
    // Only what the person changed goes out, measured from the form as it opened: a list refreshed meanwhile (a
    // colleague's new e-mail) must not be overwritten by a field nobody touched here. An emptied field is null (clears).
    const was = initial;
    const patch: Record<string, string | null> = {};
    for (const k of ['firstName', 'lastName', 'email', 'phone'] as const) {
      if (next[k] !== was[k]) patch[k] = next[k] === '' ? null : next[k];
    }
    if (Object.keys(patch).length === 0) {
      closeEdit(g.id);
      return;
    }
    return once(async () => {
      const { id, firstName, lastName, email, phone } = await api<Guest>(`/guests/${g.id}`, send('PATCH', patch));
      guestSaved({ id, firstName, lastName, email, phone });
      closeEdit(g.id);
      setNotice('Podaci gosta su sačuvani.');
      onChanged?.();
    });
  }

  function makePrimary(guestId: string) {
    return once(async () => {
      await updateGuestList(`${base}/${guestId}/primary`, send('POST'));
    });
  }

  function identitySaved(saved: Guest) {
    const { id, sex, birthDate, citizenship, documentType, documentNumberSet, documentNumberLast4, address } = saved;
    guestSaved({ id, sex, birthDate, citizenship, documentType, documentNumberSet, documentNumberLast4, address });
    setIdentity(null);
  }

  const alreadyOn = new Set(guests.map((g) => g.id));
  const matches = found?.filter((g) => !alreadyOn.has(g.id)) ?? null;
  const off = busy || readOnly;

  return (
    <div className="stay-block">
      <h3 className="stay-subhead">{`Gosti (${guests.length} od ${capacity})`}</h3>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {guests.length === 0 ? (
        <p className="muted">Gosti još nisu uneti. Nosilac rezervacije se upisuje pri prijavi.</p>
      ) : (
        <ul className="list guests">
          {guests.map((g) => (
            <li key={g.id} aria-label={fullName(g)}>
              <div className="head">
                <span>
                  <strong>{fullName(g)}</strong>
                  {g.isPrimary && <span className="badge">Nosilac</span>}
                  {/* Status only, never the reference or a field value. A check-out report shows once one is owed. */}
                  {eturista && g.eturistaStatus && (
                    <span className={`badge et-${g.eturistaStatus}`}>{`e-Turista prijava: ${STATUS_LABEL[g.eturistaStatus]}`}</span>
                  )}
                  {eturista && g.eturistaOutStatus && g.eturistaOutStatus !== 'not_required' && (
                    <span className={`badge et-${g.eturistaOutStatus}`}>{`e-Turista odjava: ${STATUS_LABEL[g.eturistaOutStatus]}`}</span>
                  )}
                </span>
                {(editable || eturista) && (
                  <span className="stay-actions">
                    {editable && (
                    <button
                      type="button"
                      className="secondary"
                      ref={(el) => {
                        editRefs.current[g.id] = el;
                      }}
                      disabled={off || editing?.id === g.id}
                      aria-label={`Izmeni podatke: ${fullName(g)}`}
                      onClick={() => startEdit(g)}
                    >
                      Izmeni
                    </button>
                    )}
                    {/* Not tied to the stay's status: a guest who already left may still need the fields for e-Turista. */}
                    {eturista && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={off}
                      aria-label={`Podaci za e-Turistu: ${fullName(g)}`}
                      onClick={() => setIdentity(g)}
                    >
                      Podaci za e-Turistu
                    </button>
                    )}
                    {editable && !g.isPrimary && (
                      <>
                    <button
                      type="button"
                      className="secondary"
                      disabled={off}
                      aria-label={`Postavi kao nosioca: ${fullName(g)}`}
                      onClick={() => void makePrimary(g.id)}
                    >
                      Postavi kao nosioca
                    </button>
                    <button
                      type="button"
                      className="danger"
                      disabled={off}
                      aria-label={`Ukloni gosta ${fullName(g)}`}
                      onClick={() => void remove(g.id)}
                    >
                      Ukloni
                    </button>
                      </>
                    )}
                  </span>
                )}
              </div>
              {(g.email || g.phone) && <div className="muted">{[g.email, g.phone].filter(Boolean).join(' · ')}</div>}
              {eturista && g.documentNumberSet && <div className="muted">{`Dokument: ${documentText(g)}`}</div>}
              {editable && editing?.id === g.id && (
                <form
                  className="card stack"
                  aria-label={`Izmena gosta ${fullName(g)}`}
                  onSubmit={(e) => void saveEdit(e, g, editing.form, editing.initial)}
                >
                  <div className="row">
                    <label>
                      Ime
                      <input
                        value={editing.form.firstName}
                        autoComplete="off"
                        required
                        autoFocus
                        onChange={(e) => setEditing({ ...editing, form: { ...editing.form, firstName: e.target.value } })}
                      />
                    </label>
                    <label>
                      Prezime
                      <input
                        value={editing.form.lastName}
                        autoComplete="off"
                        required
                        onChange={(e) => setEditing({ ...editing, form: { ...editing.form, lastName: e.target.value } })}
                      />
                    </label>
                  </div>
                  <div className="row">
                    <label>
                      E-adresa
                      <input
                        type="email"
                        value={editing.form.email}
                        autoComplete="off"
                        onChange={(e) => setEditing({ ...editing, form: { ...editing.form, email: e.target.value } })}
                      />
                    </label>
                    <label>
                      Telefon
                      <input
                        type="tel"
                        value={editing.form.phone}
                        autoComplete="off"
                        onChange={(e) => setEditing({ ...editing, form: { ...editing.form, phone: e.target.value } })}
                      />
                    </label>
                  </div>
                  <p className="muted">Izmena važi za ovog gosta na svim rezervacijama.</p>
                  <div className="stay-actions">
                    <button type="submit" disabled={off}>
                      Sačuvaj
                    </button>
                    <button type="button" className="secondary" disabled={busy} onClick={() => closeEdit(g.id)}>
                      Odustani
                    </button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}

      {editable && !adding && (
        <div className="stay-actions">
          <button type="button" ref={addRef} className="secondary" disabled={off || full} onClick={() => { setEditing(null); setAdding(true); }}>
            Dodaj gosta
          </button>
          {full && <span className="muted">Boravak je pun: nema mesta za još jednog gosta.</span>}
        </div>
      )}

      {editable && adding && (
        <section className="card stack" aria-label="Dodavanje gosta">
          <form className="stack" onSubmit={(e) => void search(e)}>
            <label>
              Pretraga gostiju
              <input
                type="search"
                value={query}
                maxLength={100}
                placeholder="Ime, prezime, e-adresa ili telefon"
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div className="stay-actions">
              <button type="submit" className="secondary" disabled={off}>
                Traži
              </button>
            </div>
          </form>
          {matches !== null &&
            (matches.length === 0 ? (
              <p className="muted">Nema gostiju koji odgovaraju pretrazi.</p>
            ) : (
              <ul className="list guests" aria-label="Pronađeni gosti">
                {matches.map((g) => (
                  <li key={g.id} aria-label={fullName(g)}>
                    <div className="head">
                      <span>
                        <strong>{fullName(g)}</strong>
                        {(g.email || g.phone) && (
                          <span className="muted">{` ${[g.email, g.phone].filter(Boolean).join(' · ')}`}</span>
                        )}
                      </span>
                      <button
                        type="button"
                        disabled={off || full}
                        aria-label={`Dodaj gosta ${fullName(g)}`}
                        onClick={() => void addExisting(g.id)}
                      >
                        Dodaj
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ))}
          <form className="stack" onSubmit={(e) => void addNew(e)}>
            <strong>Novi gost</strong>
            <div className="row">
              <label>
                Ime
                <input
                  value={fresh.firstName}
                  autoComplete="off"
                  required
                  onChange={(e) => setFresh({ ...fresh, firstName: e.target.value })}
                />
              </label>
              <label>
                Prezime
                <input
                  value={fresh.lastName}
                  autoComplete="off"
                  required
                  onChange={(e) => setFresh({ ...fresh, lastName: e.target.value })}
                />
              </label>
            </div>
            <div className="row">
              <label>
                E-adresa
                <input
                  type="email"
                  value={fresh.email}
                  autoComplete="off"
                  onChange={(e) => setFresh({ ...fresh, email: e.target.value })}
                />
              </label>
              <label>
                Telefon
                <input
                  type="tel"
                  value={fresh.phone}
                  autoComplete="off"
                  onChange={(e) => setFresh({ ...fresh, phone: e.target.value })}
                />
              </label>
            </div>
            <div className="stay-actions">
              <button type="submit" disabled={off || full}>
                Dodaj novog gosta
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={closeAdding}>
                Zatvori
              </button>
            </div>
          </form>
        </section>
      )}

      {/* An invalid licence can remove the module while the open editor still has a draft to show. */}
      {identity && (eturista || readOnly) && (
        <GuestIdentityDialog
          guest={identity}
          readOnly={readOnly}
          readOnlyReason={readOnlyReason}
          onSaved={identitySaved}
          onClose={() => setIdentity(null)}
        />
      )}
    </div>
  );
}
