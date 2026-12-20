'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, send } from '@/lib/api';
import { STALE_WARNING, conflictText, feedProblemText, icalErrorMessage } from '@/lib/ical-messages';
import { RESOLVABLE_KIND, type IcalConflict, type IcalFeed } from '@/lib/ical-types';
import type { LicenceMode } from '@/lib/use-read-only';

export interface IcalConflictsBannerProps {
  /** The role may see iCal and the licence has hotel.channels: without it there is no banner at all. */
  enabled: boolean;
  /** Safe mode or no licence: the list is read, nothing is closed. */
  mode: LicenceMode;
  /** Changes when the calendar was read again (after a conversion, an assign), so the banner follows. */
  reloadKey: number;
}

/**
 * The calendar's iCal warnings (phase 4i, Task 9): open conflicts (a possible double booking, "Otkazano na
 * kanalu?") and feeds that are stale or failing. Not role="alert": the page has its own alert and status.
 */
export function IcalConflictsBanner({ enabled, mode, reloadKey }: IcalConflictsBannerProps) {
  const [conflicts, setConflicts] = useState<IcalConflict[]>([]);
  const [feeds, setFeeds] = useState<IcalFeed[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);

  const load = useCallback(async () => {
    // A failed read leaves the banner as it was: the calendar itself still works.
    const [c, f] = await Promise.allSettled([
      api<IcalConflict[]>('/ical/conflicts?status=open'),
      api<IcalFeed[]>('/ical/feeds'),
    ]);
    if (c.status === 'fulfilled') setConflicts(c.value);
    if (f.status === 'fulfilled') setFeeds(f.value);
  }, []);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, reloadKey, load]);

  if (!enabled) return null;
  const now = Date.now();
  const problems = feeds.flatMap((f) => {
    const text = feedProblemText(f, now);
    return text ? [{ id: f.id, text }] : [];
  });
  if (conflicts.length === 0 && problems.length === 0 && !error) return null;

  async function resolve(c: IcalConflict) {
    if (working) return;
    setWorking(c.id);
    setError(null);
    try {
      await api(`/ical/conflicts/${c.id}/resolve`, send('POST'));
      await load();
    } catch (err) {
      setError(icalErrorMessage(err));
    } finally {
      setWorking(null);
    }
  }

  return (
    <section className="warn stack" aria-label="Upozorenja iCal kalendara">
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {conflicts.length > 0 && (
        <ul className="ical-banner-list">
          {conflicts.map((c) => (
            <li key={c.id}>
              <span>{conflictText(c)}</span>
              {c.reservationId && (
                <>
                  {' '}
                  <a href={`/rezervacije/${c.reservationId}`}>Otvori rezervaciju</a>
                </>
              )}
              {c.kind === RESOLVABLE_KIND && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`Zatvori stavku: ${c.unitName}${c.reservationNumber ? `, ${c.reservationNumber}` : ''}`}
                    disabled={mode !== 'full' || working !== null}
                    onClick={() => void resolve(c)}
                  >
                    Zatvori stavku
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {problems.length > 0 && (
        <>
          <ul className="ical-banner-list">
            {problems.map((p) => (
              <li key={p.id}>{p.text}</li>
            ))}
          </ul>
          <p className="help">{STALE_WARNING}</p>
        </>
      )}
    </section>
  );
}
