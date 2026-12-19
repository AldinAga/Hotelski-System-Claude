'use client';

import { type FormEvent, useState } from 'react';
import type { BookingLang, Stay } from '@/lib/booking-text';
import { TEXT } from '@/lib/booking-text';

/** Today on the guest's device, YYYY-MM-DD (the hub checks the day in Belgrade). */
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

/**
 * The dates and the party. Only what the search needs goes into the query
 * string of the API call; nothing about the guest.
 */
export function BookingSearch({
  lang,
  maxGuests,
  initial,
  busy,
  onSearch,
}: {
  lang: BookingLang;
  maxGuests: number;
  initial: Partial<Stay>;
  busy: boolean;
  onSearch: (stay: Stay) => void;
}) {
  const t = TEXT[lang];
  const [arrival, setArrival] = useState(initial.arrival ?? '');
  const [departure, setDeparture] = useState(initial.departure ?? '');
  const [adults, setAdults] = useState(Math.min(Math.max(initial.adults ?? 2, 1), maxGuests));
  const [children, setChildren] = useState(Math.min(Math.max(initial.children ?? 0, 0), maxGuests - 1));
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!arrival || !departure || departure <= arrival) return setError(t.errors.dates);
    setError(null);
    onSearch({ arrival, departure, adults, children: Math.min(children, maxGuests - adults) });
  }

  return (
    <form className="bk-search" onSubmit={submit} noValidate aria-label={t.search}>
      <label className="bk-field">
        <span>{t.arrival}</span>
        <input type="date" required min={today()} value={arrival} onChange={(e) => setArrival(e.target.value)} />
      </label>
      <label className="bk-field">
        <span>{t.departure}</span>
        <input type="date" required min={arrival || today()} value={departure} onChange={(e) => setDeparture(e.target.value)} />
      </label>
      <label className="bk-field">
        <span>{t.adults}</span>
        <select value={adults} onChange={(e) => setAdults(Number(e.target.value))}>
          {range(1, maxGuests).map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label className="bk-field">
        <span>{t.children}</span>
        <select value={children} onChange={(e) => setChildren(Number(e.target.value))}>
          {range(0, Math.max(0, maxGuests - adults)).map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="bk-primary" disabled={busy}>
        {busy ? t.searching : t.search}
      </button>
      {error && (
        <p className="bk-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
