'use client';

import { useEffect, useRef, useState } from 'react';
import { BookingRequestForm } from '@/components/booking-request-form';
import { BookingResults } from '@/components/booking-results';
import { BookingSearch } from '@/components/booking-search';
import { type BookingConfig, type BookingLang, errorText, type SearchResult, type Stay, TEXT, typeName } from '@/lib/booking-text';
import { HubApiError, hubFetch } from '@/lib/hub-api';

/** The message the widget (widget.js) reads to size its iframe: the height only. */
export const HEIGHT_MESSAGE = 'hotel-booking:height';

/** Inside the widget's iframe: tells the page around it how tall the booking page is. */
function useEmbedHeight(embed: boolean) {
  useEffect(() => {
    if (!embed || window.parent === window) return;
    const root = document.querySelector<HTMLElement>('.bk');
    if (!root) return;
    const post = () => window.parent.postMessage({ type: HEIGHT_MESSAGE, height: Math.ceil(root.getBoundingClientRect().height) }, '*');
    post();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(post);
    observer.observe(root);
    return () => observer.disconnect();
  }, [embed]);
}

/** A stay from the link the hotel can take: dates in order, at least one adult, no more guests than config.maxGuests. */
const validStay = (s: Partial<Stay>, maxGuests: number): s is Stay =>
  typeof s.arrival === 'string' &&
  typeof s.departure === 'string' &&
  s.departure > s.arrival &&
  typeof s.adults === 'number' &&
  s.adults >= 1 &&
  s.adults + (s.children ?? 0) <= maxGuests;

/**
 * Search, results and the request form of the booking page. Search and send go
 * from the browser through /api/hub, so the hub's rate limit counts each guest,
 * not hotel-hub-web.
 */
export function BookingApp({
  publicKey,
  lang,
  config,
  initial,
  embed,
}: {
  publicKey: string;
  lang: BookingLang;
  config: BookingConfig;
  initial: Partial<Stay>;
  embed: boolean;
}) {
  const t = TEXT[lang];
  const [stay, setStay] = useState<Stay | null>(null);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const started = useRef(false);
  const alertRef = useRef<HTMLParagraphElement>(null);
  // A refusal takes the focus, so keyboard and screen reader users land on it (as in the request form).
  useEffect(() => {
    if (error) alertRef.current?.focus();
  }, [error]);
  useEmbedHeight(embed);

  async function search(next: Stay) {
    setBusy(true);
    setError(null);
    setChosen(null);
    const q = new URLSearchParams({ arrival: next.arrival, departure: next.departure, adults: String(next.adults), children: String(next.children) });
    try {
      const res = await hubFetch<{ results: SearchResult[] }>(`/v1/public/${encodeURIComponent(publicKey)}/availability?${q}`);
      setStay(next);
      setResults(res.results);
    } catch (err) {
      setResults(null);
      setError(errorText(t, err instanceof HubApiError ? err : null, true));
    } finally {
      setBusy(false);
    }
  }

  // Dates in the link (the site's booking button, the widget) search at once.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (validStay(initial, config.maxGuests)) void search({ ...initial, children: initial.children ?? 0 });
  }, []);

  const type = chosen ? config.unitTypes.find((u) => u.id === chosen) : undefined;

  return (
    <>
      <BookingSearch lang={lang} maxGuests={config.maxGuests} initial={initial} busy={busy} onSearch={(s) => void search(s)} />
      {error && (
        <p className="bk-error" role="alert" tabIndex={-1} ref={alertRef}>
          {error}
        </p>
      )}
      {stay && results && !type && <BookingResults lang={lang} config={config} stay={stay} results={results} onChoose={setChosen} />}
      {stay && type && (
        <BookingRequestForm
          key={type.id}
          publicKey={publicKey}
          lang={lang}
          stay={stay}
          unitType={{ id: type.id, name: typeName(type.name, lang) }}
          turnstileSiteKey={config.turnstileSiteKey}
          replyHours={config.requestReplyHours}
          source={embed ? 'widget' : 'website'}
          onCancel={() => setChosen(null)}
        />
      )}
    </>
  );
}
