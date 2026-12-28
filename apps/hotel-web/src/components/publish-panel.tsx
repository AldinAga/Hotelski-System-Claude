'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, send } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { publishMessage, type SiteVersions } from '@/lib/publish-messages';
import { useLicenceAccess } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';

/**
 * Publishing the site to the hub and its version history (plan Task 11).
 * Owner and manager publish and bring back an earlier version; everyone else
 * sees the history only.
 */
export function PublishPanel() {
  const role = useRole();
  const canPublish = role !== null && SETTINGS_ROLES.has(role);
  // Publish and rollback are class B; the history stays readable after expiry (site.view).
  const licence = useLicenceAccess();
  const readOnly = licence.mode !== 'full' || licence.lock !== null;
  const publishKey = useIdempotencyKey();
  const [data, setData] = useState<SiteVersions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<SiteVersions>('/site/versions'));
    } catch (err) {
      setError(publishMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: () => Promise<string>) {
    if (busy || readOnly) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
      await load();
    } catch (err) {
      setError(publishMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const publish = () =>
    run(async () => {
      // The same key on a retry after an error: the API answers with the version it already made.
      const { version } = await api<{ version: number }>('/site/publish', send('POST', { key: publishKey.key() }));
      publishKey.renew();
      return `Sajt je objavljen (verzija ${version}). Gosti ga vide za najviše minut.`;
    });

  const rollback = (version: number) => {
    if (!window.confirm(`Vratiti verziju ${version} na sajt? Sadašnja verzija ostaje u istoriji i može se vratiti.`)) return;
    void run(async () => {
      await api<{ version: number }>('/site/rollback', send('POST', { version }));
      return `Na sajtu je ponovo verzija ${version}.`;
    });
  };

  return (
    <section aria-labelledby="publish-title" className="stack">
      <h2 id="publish-title">Objava</h2>
      <p className="help">Objava šalje hubu sadašnji sadržaj sajta i fotografije koje hub još nema. Svaka objava je nova verzija.</p>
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
      {role !== null && !canPublish && <p className="muted">Sajt objavljuju i vraćaju vlasnik i menadžer.</p>}
      {canPublish && readOnly && <p className="muted">{`${licenceBlockedBy(licence.mode, licence.lock, licence.hardLock)}: objava i vraćanje verzije nisu mogući.`}</p>}
      {canPublish && (
        <div className="row">
          <button type="button" onClick={() => void publish()} disabled={busy || readOnly}>
            {busy ? 'Objavljivanje…' : 'Objavi'}
          </button>
        </div>
      )}
      <h3>Istorija verzija</h3>
      {!data && !error && <p className="muted">Učitavanje…</p>}
      {data && data.versions.length === 0 && <p className="muted">Sajt još nije objavljen.</p>}
      {data && data.versions.length > 0 && (
        <ul className="stack" aria-label="Verzije sajta">
          {data.versions.map((v) => (
            <li key={v.version} className="card row">
              <span>
                <strong>Verzija {v.version}</strong> · {formatDateTime(v.publishedAt)} · {v.publishedBy}
              </span>
              {v.version === data.live ? (
                <span className="badge">Trenutno na sajtu</span>
              ) : (
                canPublish && (
                  <button type="button" className="secondary" onClick={() => rollback(v.version)} disabled={busy || readOnly} aria-label={`Vrati ovu verziju (${v.version})`}>
                    Vrati ovu verziju
                  </button>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
