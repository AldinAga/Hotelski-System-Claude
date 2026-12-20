import type { IcalEvent } from './ical-parse';
import {
  ICAL_EMPTY_CONFIRM_PULLS,
  ICAL_RELEASE_AFTER_MISSES,
  ICAL_RELEASE_MIN_MINUTES,
} from './ical.constants';

export interface StoredEvent {
  key: string;
  from: string;
  to: string;
  inLastBody: boolean;
  missingCount: number;
  firstMissingAt: string | null;
}

export interface FeedCounters {
  emptyStreak: number;
  firstEmptyAt: string | null;
  /** Čistoća poslednjeg 200 tela; 304 je nasleđuje (odluka: 304 nikad ne postaje „čistiji" od tela koje ponavlja). Početno true. */
  lastBodyClean: boolean;
}

export type PullOutcome =
  | { kind: 'body'; events: IcalEvent[]; clean: boolean } // clean false: bad_event_skipped u ovom telu
  | { kind: 'not_modified' } // 304: isto telo kao poslednji 200
  | { kind: 'failed' }; // greška, istek, not_icalendar, truncated, too_many_events

const minutesSince = (iso: string, now: Date): number => (now.getTime() - Date.parse(iso)) / 60_000;

/**
 * Pravilo oslobađanja (R3). Čista funkcija: prethodno stanje + ishod povlačenja daju novo stanje
 * i ključeve koje treba osloboditi. Oslobađanje se nikad ne zasniva na jednom povlačenju.
 */
export function applyPull(
  prev: StoredEvent[],
  counters: FeedCounters,
  outcome: PullOutcome,
  now: Date,
  today: string,
): { next: StoredEvent[]; released: string[]; counters: FeedCounters } {
  if (outcome.kind === 'failed') return { next: prev, released: [], counters };

  const clean = outcome.kind === 'not_modified' ? counters.lastBodyClean : outcome.clean;
  const reset = { emptyStreak: 0, firstEmptyAt: null, lastBodyClean: clean };
  const body: IcalEvent[] =
    outcome.kind === 'not_modified'
      ? prev
          .filter((e) => e.inLastBody)
          .map((e) => ({ key: e.key, from: e.from, to: e.to, cancelled: false }))
      : outcome.events;

  // Prirodan istek: završeni događaji ispadaju bez oslobađanja.
  const live = prev.filter((e) => e.to > today);
  const nowIso = now.toISOString();
  const released: string[] = [];

  const cancelled = new Set(body.filter((e) => e.cancelled).map((e) => e.key));
  const active = new Map<string, IcalEvent>();
  for (const e of body) if (!e.cancelled && e.to > today) active.set(e.key, e);

  const map = new Map<string, StoredEvent>();
  for (const e of live) {
    if (cancelled.has(e.key) && !active.has(e.key)) released.push(e.key);
    else map.set(e.key, e);
  }
  for (const e of active.values()) {
    map.set(e.key, {
      key: e.key,
      from: e.from,
      to: e.to,
      inLastBody: true,
      missingCount: 0,
      firstMissingAt: null,
    });
  }

  const absent = [...map.values()].filter((e) => !active.has(e.key));
  let nextCounters: FeedCounters = { ...counters, lastBodyClean: clean };

  if (absent.length === 0) {
    // Neispravno telo bez izostanaka ne dokazuje da feed nije prazan: brojač praznih ostaje kakav jeste.
    if (clean) nextCounters = reset;
  } else if (clean) {
    if (active.size === 0) {
      // Prazno telo dok smo imali buduće događaje: moguć privremen prazan feed kanala.
      const streak = counters.emptyStreak + 1;
      const firstEmptyAt = counters.firstEmptyAt ?? nowIso;
      const confirmed =
        streak >= ICAL_EMPTY_CONFIRM_PULLS && minutesSince(firstEmptyAt, now) >= ICAL_RELEASE_MIN_MINUTES;
      for (const e of absent) {
        if (confirmed) {
          released.push(e.key);
          map.delete(e.key);
        } else {
          map.set(e.key, { ...e, inLastBody: false });
        }
      }
      nextCounters = confirmed ? reset : { emptyStreak: streak, firstEmptyAt, lastBodyClean: clean };
    } else {
      nextCounters = reset;
      for (const e of absent) {
        const missingCount = e.missingCount + 1;
        const firstMissingAt = e.firstMissingAt ?? nowIso;
        if (missingCount >= ICAL_RELEASE_AFTER_MISSES && minutesSince(firstMissingAt, now) >= ICAL_RELEASE_MIN_MINUTES) {
          released.push(e.key);
          map.delete(e.key);
        } else {
          map.set(e.key, { ...e, inLastBody: false, missingCount, firstMissingAt });
        }
      }
    }
  }
  // clean === false: izostanke ne brojimo i ne dirimo brojače (neispravan događaj je možda baš taj).
  // ODLUKA: CANCELLED u takvom telu ipak oslobađa odmah (događaj je izričito otkazan, ne izostao).

  return { next: [...map.values()], released, counters: nextCounters };
}
