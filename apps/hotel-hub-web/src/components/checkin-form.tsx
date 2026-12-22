'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { HubApiError, hubFetch } from '@/lib/hub-api';
import { type PortalLang, TEXT } from '@/lib/portal-text';

interface GuestRow {
  firstName: string;
  lastName: string;
  birthDate: string;
  citizenship: string;
}

const EMPTY: GuestRow = { firstName: '', lastName: '', birthDate: '', citizenship: '' };

/** One key per check-in, kept for every retry (the hub answers a repeat with the first result). */
function newKey(): string {
  // crypto.randomUUID exists only in secure contexts; getRandomValues works on plain HTTP too.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The online check-in: the guests (at most the reservation's number), the
 * expected arrival time and the acceptance of the house rules. Sent once
 * through the /api/hub rewrite; the hub forwards it to the hotel and then
 * deletes it.
 */
export function CheckinForm({ token, lang, guestCount, submitted }: { token: string; lang: PortalLang; guestCount: number; submitted: boolean }) {
  const t = TEXT[lang];
  const [guests, setGuests] = useState<GuestRow[]>([{ ...EMPTY }]);
  const [arrivalTime, setArrivalTime] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(submitted ? t.alreadyDone : null);
  const key = useRef<string | null>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  // A refusal takes the focus, so keyboard and screen reader users land on it.
  useEffect(() => {
    if (error) alertRef.current?.focus();
  }, [error]);

  if (done) {
    return (
      <p className="portal-done" role="status">
        {done}
      </p>
    );
  }

  /** The hub's 422 field (e.g. guests.1.citizenship) in the guest's words. */
  function invalidField(field: unknown): string {
    if (field === 'guests') return t.tooMany(guestCount);
    if (field === 'arrivalTime') return `${t.invalid} ${t.arrivalTime}`;
    const m = typeof field === 'string' ? /^guests\.(\d+)\.(firstName|lastName|birthDate|citizenship)$/.exec(field) : null;
    return m ? `${t.invalid} ${t.guest(Number(m[1]) + 1)}: ${t[m[2] as 'firstName' | 'lastName' | 'birthDate' | 'citizenship']}` : t.invalid;
  }

  const edit = (i: number, patch: Partial<GuestRow>) => setGuests(guests.map((g, j) => (j === i ? { ...g, ...patch } : g)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (guests.some((g) => g.firstName.trim() === '' || g.lastName.trim() === '')) return setError(t.nameRequired);
    if (!accepted) return setError(t.rulesRequired);
    const body = {
      key: (key.current ??= newKey()),
      guests: guests.map((g) => ({
        firstName: g.firstName.trim(),
        lastName: g.lastName.trim(),
        ...(g.birthDate ? { birthDate: g.birthDate } : {}),
        ...(g.citizenship.trim() ? { citizenship: g.citizenship.trim().toUpperCase() } : {}),
      })),
      ...(arrivalTime ? { arrivalTime } : {}),
      rulesAccepted: true,
    };
    setBusy(true);
    try {
      await hubFetch(`/v1/portal/${encodeURIComponent(token)}/checkin`, { method: 'POST', body: JSON.stringify(body) });
      setDone(t.done);
    } catch (err) {
      if (!(err instanceof HubApiError)) setError(t.failed);
      else if (err.code === 'checkin_submitted') setDone(t.alreadyDone);
      else if (err.code === 'module_not_licensed') setError(t.unavailable);
      else if (err.status === 404) setError(t.gone);
      else if (err.status === 429) setError(t.busy);
      else if (err.status === 422) setError(invalidField(err.details?.field));
      else setError(t.failed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="portal-form" onSubmit={(e) => void submit(e)} noValidate>
      <h2>{t.title}</h2>
      {guests.map((g, i) => (
        <fieldset key={i}>
          <legend>{t.guest(i + 1)}</legend>
          <label className="portal-field">
            <span>{t.firstName}</span>
            <input type="text" autoComplete={i === 0 ? 'given-name' : 'off'} maxLength={100} required value={g.firstName} onChange={(e) => edit(i, { firstName: e.target.value })} />
          </label>
          <label className="portal-field">
            <span>{t.lastName}</span>
            <input type="text" autoComplete={i === 0 ? 'family-name' : 'off'} maxLength={100} required value={g.lastName} onChange={(e) => edit(i, { lastName: e.target.value })} />
          </label>
          <label className="portal-field">
            <span>{t.birthDate}</span>
            <input type="date" value={g.birthDate} onChange={(e) => edit(i, { birthDate: e.target.value })} />
          </label>
          <label className="portal-field">
            <span>{t.citizenship}</span>
            <input type="text" maxLength={2} autoCapitalize="characters" value={g.citizenship} onChange={(e) => edit(i, { citizenship: e.target.value })} />
          </label>
          {i > 0 && (
            <button type="button" onClick={() => setGuests(guests.filter((_, j) => j !== i))}>
              {t.removeGuest(i + 1)}
            </button>
          )}
        </fieldset>
      ))}
      {guests.length < guestCount && (
        <div className="portal-actions">
          <button type="button" onClick={() => setGuests([...guests, { ...EMPTY }])}>
            {t.addGuest}
          </button>
        </div>
      )}
      <label className="portal-field" style={{ marginTop: 16 }}>
        <span>{t.arrivalTime}</span>
        <input type="time" value={arrivalTime} onChange={(e) => setArrivalTime(e.target.value)} />
      </label>
      <label className="portal-check">
        <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
        <span>{t.acceptRules}</span>
      </label>
      {error && (
        <p className="portal-error" role="alert" tabIndex={-1} ref={alertRef}>
          {error}
        </p>
      )}
      <div className="portal-actions">
        <button type="submit" disabled={busy}>
          {busy ? t.sending : t.submit}
        </button>
      </div>
    </form>
  );
}
