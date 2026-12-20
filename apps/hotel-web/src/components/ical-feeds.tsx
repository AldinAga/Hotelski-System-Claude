'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, send } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import {
  CHANNEL_LABELS,
  DELAY_NOTE,
  DELETE_WARNING,
  DIRECTION_LABELS,
  EXPORT_LATER_HELP,
  FAILURE_LABELS,
  STALE_WARNING,
  STATUS_LABELS,
  WARNING_LABELS,
  icalErrorMessage,
} from '@/lib/ical-messages';
import { ICAL_MODULE, ICAL_ROLES, showsStale, type IcalCreated, type IcalFeed } from '@/lib/ical-types';
import type { Unit } from '@/lib/types';
import { useModules } from '@/lib/use-modules';
import { useLicenceMode } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { IcalChannelGuide } from './ical-channel-guide';
import { IcalExportLink } from './ical-export-link';
import { IcalFeedForm } from './ical-feed-form';
import { Modal } from './modal';

type Dialog =
  | { kind: 'create' }
  | { kind: 'address'; feed: IcalFeed }
  | { kind: 'delete'; feed: IcalFeed }
  // The only place an export link lives; closing the dialog drops it.
  | { kind: 'export'; title: string; url: string };

const label = (f: IcalFeed) => `${f.unitName}, ${CHANNEL_LABELS[f.channel]}`;

function DeleteDialog({ feed, onClose, onDeleted }: { feed: IcalFeed; onClose: () => void; onDeleted: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/ical/feeds/${feed.id}`, send('DELETE'));
      await onDeleted();
    } catch (err) {
      setError(icalErrorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={`Obriši feed: ${label(feed)}`} onClose={onClose} busy={busy}>
      <div className="stack">
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <p>{DELETE_WARNING}</p>
        <div className="row">
          <button type="button" className="danger" disabled={busy} onClick={() => void confirm()}>
            Obriši feed
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </div>
    </Modal>
  );
}

function FeedStatus({ feed }: { feed: IcalFeed }) {
  const stale = showsStale(feed, Date.now());
  const neverWorked = feed.status === 'failing' && feed.lastSuccessAt === null;
  return (
    <>
      <p>
        <span className="badge">{STATUS_LABELS[feed.status]}</span>
        {feed.status === 'export_unavailable' && <span className="muted"> {EXPORT_LATER_HELP}</span>}
      </p>
      {feed.direction === 'import' && (
        <p className="muted">
          {feed.lastSuccessAt
            ? `Poslednja uspešna sinhronizacija: ${formatDateTime(feed.lastSuccessAt)}`
            : neverWorked
              ? 'Još nije uspelo nijedno povlačenje.'
              : 'Još nema uspešne sinhronizacije.'}
          {` · Aktivnih događaja: ${feed.activeEvents}`}
        </p>
      )}
      {stale && feed.lastSuccessAt && (
        <p className="warn">
          {`Zastarelo od ${formatDateTime(feed.lastSuccessAt)}. ${STALE_WARNING}`}
        </p>
      )}
      {feed.lastErrorCode && (
        <p className="error">{`Poslednja greška: ${FAILURE_LABELS[feed.lastErrorCode] ?? feed.lastErrorCode}.`}</p>
      )}
      {feed.warnings.length > 0 && (
        <ul className="help">
          {feed.warnings.map((w) => (
            <li key={w}>{WARNING_LABELS[w] ?? w}</li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * iCal feeds of the units (module hotel.channels): owner, manager and receptionist see the list and can pull a
 * feed now; adding, pausing, changing the address and deleting are owner and manager. Export is not available
 * yet, so there is nothing here that would make an export token.
 */
export function IcalFeeds() {
  const role = useRole();
  const modules = useModules();
  const mode = useLicenceMode();
  const [feeds, setFeeds] = useState<IcalFeed[] | null>(null);
  const [units, setUnits] = useState<Unit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const allowed = role !== null && ICAL_ROLES.has(role) && modules.has(ICAL_MODULE);
  const manage = role !== null && SETTINGS_ROLES.has(role);

  const load = useCallback(async () => {
    try {
      setFeeds(await api<IcalFeed[]>('/ical/feeds'));
      setError(null);
    } catch (err) {
      setError(icalErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  useEffect(() => {
    if (allowed && manage) void api<Unit[]>('/units').then(setUnits).catch(() => setUnits([]));
  }, [allowed, manage]);

  if (role !== null && modules.ready && !allowed) {
    return <p className="muted">iCal kalendari nisu uključeni u licencu ili ih ova uloga ne vidi.</p>;
  }
  if (!allowed) return <p className="muted">Učitavanje…</p>;

  const replace = (next: IcalFeed) => setFeeds((all) => all && all.map((f) => (f.id === next.id ? next : f)));

  async function run(feed: IcalFeed, action: () => Promise<void>) {
    if (working) return;
    setWorking(feed.id);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(icalErrorMessage(err));
    } finally {
      setWorking(null);
    }
  }

  const refresh = (feed: IcalFeed) =>
    run(feed, async () => {
      replace(await api<IcalFeed>(`/ical/feeds/${feed.id}/refresh`, send('POST')));
      setNotice(`Osvežen je feed: ${label(feed)}.`);
    });

  const togglePause = (feed: IcalFeed) =>
    run(feed, async () => {
      replace(await api<IcalFeed>(`/ical/feeds/${feed.id}`, send('PATCH', { enabled: !feed.enabled })));
    });

  return (
    <section aria-labelledby="ical-title" className="stack">
      <div className="head-row">
        <h2 id="ical-title">iCal feed-ovi</h2>
        {manage && (
          <button type="button" disabled={mode !== 'full'} onClick={() => setDialog({ kind: 'create' })}>
            Dodaj feed
          </button>
        )}
      </div>
      <p className="help">
        Rezervacije sa Booking.com-a, Airbnb-a i drugih kanala zatvaraju noći jedinice i kod nas. Svaka jedinica ima svoj feed po kanalu.
      </p>
      <p className="warn">{DELAY_NOTE}</p>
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
      {!feeds && !error && <p className="muted">Učitavanje…</p>}
      {feeds && feeds.length === 0 && <p className="muted">Još nema iCal feed-ova.</p>}
      {feeds && feeds.length > 0 && (
        <ul className="cleaner-list">
          {feeds.map((f) => (
            <li key={f.id} className="card">
              <div>
                <strong>{f.unitName}</strong>
                <span className="muted">{` · ${CHANNEL_LABELS[f.channel]} · ${DIRECTION_LABELS[f.direction]}`}</span>
              </div>
              {f.direction === 'import' && f.urlHost && <p className="muted">{`Adresa: ${f.urlHost}`}</p>}
              <FeedStatus feed={f} />
              <div className="row">
                {f.direction === 'import' && (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`Osveži sada: ${label(f)}`}
                    disabled={!f.enabled || working !== null || mode !== 'full'}
                    onClick={() => void refresh(f)}
                  >
                    Osveži sada
                  </button>
                )}
                {manage && f.direction === 'import' && (
                  <>
                    <button
                      type="button"
                      className="secondary"
                      aria-label={`${f.enabled ? 'Pauziraj' : 'Nastavi'}: ${label(f)}`}
                      disabled={mode !== 'full' || working !== null}
                      onClick={() => void togglePause(f)}
                    >
                      {f.enabled ? 'Pauziraj' : 'Nastavi'}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      aria-label={`Promeni adresu: ${label(f)}`}
                      disabled={mode !== 'full'}
                      onClick={() => setDialog({ kind: 'address', feed: f })}
                    >
                      Promeni adresu
                    </button>
                  </>
                )}
                {manage && (
                  <button
                    type="button"
                    className="danger"
                    aria-label={`Obriši: ${label(f)}`}
                    disabled={mode !== 'full'}
                    onClick={() => setDialog({ kind: 'delete', feed: f })}
                  >
                    Obriši
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <IcalChannelGuide />
      {(dialog?.kind === 'create' || dialog?.kind === 'address') && (
        <IcalFeedForm
          units={units}
          feed={dialog.kind === 'address' ? dialog.feed : undefined}
          onClose={() => setDialog(null)}
          onDone={async (created: IcalCreated | null) => {
            // An export feed is not offered yet; if the API ever answers with a link, it is shown once.
            if (created?.exportUrl) setDialog({ kind: 'export', title: `Link za izvoz: ${label(created.feed)}`, url: created.exportUrl });
            else setDialog(null);
            // A paused feed is not pulled by a new address (hotel-api: the pull is due only for an enabled feed).
            const paused = dialog.kind === 'address' && !dialog.feed.enabled;
            setNotice(
              created
                ? 'Feed je dodat. Prvo povlačenje kreće odmah.'
                : paused
                  ? 'Adresa je sačuvana. Feed je pauziran; povlačenje kreće kad ga nastavite.'
                  : 'Adresa je sačuvana. Povlačenje kreće odmah.',
            );
            await load();
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          feed={dialog.feed}
          onClose={() => setDialog(null)}
          onDeleted={async () => {
            setNotice(`Feed je obrisan: ${label(dialog.feed)}.`);
            setDialog(null);
            await load();
          }}
        />
      )}
      {dialog?.kind === 'export' && <IcalExportLink title={dialog.title} url={dialog.url} onClose={() => setDialog(null)} />}
    </section>
  );
}
