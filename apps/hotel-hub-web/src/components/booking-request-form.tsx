'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { HubApiError, hubFetch } from '@/lib/hub-api';
import { type BookingLang, errorText, type Stay, TEXT } from '@/lib/booking-text';
import { TURNSTILE_ORIGIN } from '@/lib/csp';

/** The part of Cloudflare's Turnstile API the form uses (explicit rendering). */
interface Turnstile {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
}

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

/** How long the form waits for Turnstile's script before it tells the guest the check is not working. */
export const TURNSTILE_WAIT_MS = 15_000;

/**
 * Loads Turnstile's script once per page. A script tag left by an earlier
 * failed load is replaced; a script that never answers ends in a rejection
 * after TURNSTILE_WAIT_MS instead of a form that waits for ever.
 */
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  return new Promise((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>('script[data-turnstile]');
    if (script?.dataset.turnstile === 'failed') {
      script.remove();
      script = null;
    }
    if (!script) {
      script = document.createElement('script');
      script.src = `${TURNSTILE_ORIGIN}/turnstile/v0/api.js?render=explicit`;
      script.async = true;
      script.dataset.turnstile = 'loading';
      document.head.appendChild(script);
    }
    const s = script;
    const timer = setTimeout(() => reject(new Error('turnstile timeout')), TURNSTILE_WAIT_MS);
    s.addEventListener('load', () => {
      clearTimeout(timer);
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error('turnstile'));
    });
    s.addEventListener('error', () => {
      clearTimeout(timer);
      s.dataset.turnstile = 'failed';
      reject(new Error('turnstile'));
    });
  });
}

/** One idempotency key per opening of the form, kept for every retry. */
function newKey(): string {
  // crypto.randomUUID exists only in secure contexts; getRandomValues works on plain HTTP too.
  return 'bk-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The booking request for one unit type. Sent through the /api/hub rewrite;
 * the guest's data go only in the body. With Turnstile on, every send needs a
 * fresh token (the hub refuses a used one), so the widget is reset after each
 * attempt; the idempotency key stays, so a retry of a request that did arrive
 * gets the same answer.
 */
export function BookingRequestForm({
  publicKey,
  lang,
  stay,
  unitType,
  turnstileSiteKey,
  replyHours,
  source,
  onCancel,
}: {
  publicKey: string;
  lang: BookingLang;
  stay: Stay;
  unitType: { id: string; name: string };
  turnstileSiteKey: string | null;
  replyHours: number;
  source: 'website' | 'widget';
  onCancel: () => void;
}) {
  const t = TEXT[lang];
  const [key] = useState(newKey);
  const [guest, setGuest] = useState({ firstName: '', lastName: '', email: '', phone: '', note: '' });
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const sending = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => titleRef.current?.focus(), []);
  useEffect(() => {
    if (error) alertRef.current?.focus();
  }, [error]);

  useEffect(() => {
    if (!turnstileSiteKey) return;
    let gone = false;
    loadTurnstile()
      .then((ts) => {
        if (gone || !box.current) return;
        widget.current = ts.render(box.current, {
          sitekey: turnstileSiteKey,
          // The hub accepts only tokens solved for this action.
          action: 'booking_request',
          language: lang,
          callback: (tok: string) => setToken(tok),
          'expired-callback': () => setToken(null),
          'error-callback': () => setToken(null),
        });
      })
      .catch(() => setError(TEXT[lang].errors.captcha_unavailable));
    return () => {
      gone = true;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, [turnstileSiteKey, lang]);

  if (done) {
    return (
      <div className="bk-done" role="status">
        <p className="bk-done-title">{t.received(replyHours)}</p>
        <p>{t.receivedNote}</p>
      </div>
    );
  }

  const edit = (patch: Partial<typeof guest>) => setGuest({ ...guest, ...patch });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (sending.current) return; // a second click while the first is on its way
    setError(null);
    if (!guest.firstName.trim() || !guest.lastName.trim() || !guest.email.trim()) return setError(t.errors.required);
    if (turnstileSiteKey && !token) return setError(t.robot);
    sending.current = true;
    setBusy(true);
    const body = {
      key,
      source,
      guest: {
        firstName: guest.firstName.trim(),
        lastName: guest.lastName.trim(),
        email: guest.email.trim(),
        ...(guest.phone.trim() ? { phone: guest.phone.trim() } : {}),
      },
      unitTypeId: unitType.id,
      arrival: stay.arrival,
      departure: stay.departure,
      adults: stay.adults,
      children: stay.children,
      ...(guest.note.trim() ? { note: guest.note.trim() } : {}),
      language: lang,
      ...(token ? { turnstileToken: token } : {}),
    };
    try {
      await hubFetch(`/v1/public/${encodeURIComponent(publicKey)}/requests`, { method: 'POST', body: JSON.stringify(body) });
      setDone(true);
    } catch (err) {
      setError(errorText(t, err instanceof HubApiError ? err : null));
    } finally {
      sending.current = false;
      setBusy(false);
      // A token is good for one send: ask Turnstile for a new one.
      if (turnstileSiteKey) {
        setToken(null);
        if (widget.current) window.turnstile?.reset(widget.current);
      }
    }
  }

  return (
    <form className="bk-form" onSubmit={(e) => void submit(e)} noValidate aria-labelledby="bk-form-title">
      <h2 id="bk-form-title" tabIndex={-1} ref={titleRef}>
        {t.formTitle(unitType.name)}
      </h2>
      <div className="bk-grid">
        <label className="bk-field">
          <span>{t.firstName}</span>
          <input type="text" name="given-name" autoComplete="given-name" maxLength={100} required value={guest.firstName} onChange={(e) => edit({ firstName: e.target.value })} />
        </label>
        <label className="bk-field">
          <span>{t.lastName}</span>
          <input type="text" name="family-name" autoComplete="family-name" maxLength={100} required value={guest.lastName} onChange={(e) => edit({ lastName: e.target.value })} />
        </label>
        <label className="bk-field">
          <span>{t.email}</span>
          <input type="email" name="email" autoComplete="email" inputMode="email" maxLength={254} required value={guest.email} onChange={(e) => edit({ email: e.target.value })} />
        </label>
        <label className="bk-field">
          <span>{t.phone}</span>
          <input type="tel" name="tel" autoComplete="tel" maxLength={40} value={guest.phone} onChange={(e) => edit({ phone: e.target.value })} />
        </label>
      </div>
      <label className="bk-field">
        <span>{t.note}</span>
        <textarea rows={3} maxLength={2000} value={guest.note} onChange={(e) => edit({ note: e.target.value })} />
      </label>
      <p className="bk-muted bk-small">{t.notConfirmation}</p>
      {turnstileSiteKey && <div ref={box} className="bk-turnstile" />}
      {error && (
        <p className="bk-error" role="alert" tabIndex={-1} ref={alertRef}>
          {error}
        </p>
      )}
      <div className="bk-actions">
        <button type="submit" className="bk-primary" disabled={busy}>
          {busy ? t.sending : t.send}
        </button>
        <button type="button" onClick={onCancel}>
          {t.cancel}
        </button>
      </div>
    </form>
  );
}
