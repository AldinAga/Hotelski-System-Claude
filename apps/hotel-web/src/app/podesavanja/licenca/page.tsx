'use client';

import { useEffect, useState } from 'react';
import { licenceSentence } from '@/components/licence-banner';
import { ApiError, api } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { LIMIT_NAMES, MODULE_NAMES, TELEMETRY_REFUSALS, messageFor, ownEntry } from '@/lib/messages';
import type { LicenceDetails } from '@/lib/types';

const STATE_LABEL: Record<LicenceDetails['state'], string> = {
  VALID: 'Važeća',
  GRACE: 'Istekla, rad bez ograničenja',
  EXPIRED: 'Istekla, sigurni režim',
  INVALID: 'Neispravna',
  NOT_ACTIVATED: 'Nije aktivirana',
};

const DAY_MS = 86_400_000;

/**
 * Copies where the clipboard API exists, and by selecting a hidden field where it
 * does not (the API is missing on plain HTTP, which is how the LAN staging runs).
 */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused (permissions): try the selection route below.
  }
  const previous = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  try {
    field.focus();
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previous?.focus?.();
  }
}

export default function LicencePage() {
  const [details, setDetails] = useState<LicenceDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);

  useEffect(() => {
    let live = true;
    api<LicenceDetails>('/licence/details')
      .then((d) => {
        if (live) setDetails(d);
      })
      .catch((err: unknown) => {
        if (!live) return;
        if (err instanceof ApiError && err.status === 403) setForbidden(true);
        else setError(messageFor(err));
      });
    return () => {
      live = false;
    };
  }, []);

  async function copyId(id: string) {
    setCopied((await copyText(id)) ? 'ok' : 'failed');
  }

  const lastContact = details?.lastContactAt ? Date.parse(details.lastContactAt) : NaN;
  const stale = !Number.isNaN(lastContact) && Date.now() - lastContact > DAY_MS;

  return (
    <main className="settings-page">
      <h1 tabIndex={-1}>Licenca</h1>
      {forbidden && <p className="muted">Licencu vide vlasnik i menadžer.</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!details && !error && !forbidden && <p role="status">Učitavanje…</p>}

      {details && (
        <>
          <section className="card stack" aria-label="Stanje licence">
            <p>
              <strong>{STATE_LABEL[details.state]}</strong>
            </p>
            <p>{licenceSentence(details)}</p>
            <dl>
              {details.validUntil && (
                <>
                  <dt>Važi do</dt>
                  <dd>{formatDate(details.validUntil)}</dd>
                </>
              )}
              {details.graceUntil && (
                <>
                  <dt>Rad bez ograničenja do</dt>
                  <dd>{formatDate(details.graceUntil)}</dd>
                </>
              )}
              <dt>Instalacija</dt>
              <dd>
                {details.installationId ? (
                  <>
                    <code>{details.installationId}</code>{' '}
                    <button type="button" aria-label="Kopiraj ID instalacije" onClick={() => void copyId(details.installationId!)}>
                      Kopiraj
                    </button>
                    {copied === 'ok' && <span role="status"> ID je kopiran.</span>}
                    {copied === 'failed' && <span role="status"> Kopiranje nije uspelo. Označite ID i kopirajte ga ručno.</span>}
                  </>
                ) : (
                  'nije dodeljen'
                )}
              </dd>
            </dl>
            {details.lastContactAt ? (
              <p>{`Poslednja veza sa Centralnim adminom: ${formatDateTime(details.lastContactAt)}`}</p>
            ) : (
              <p>Instalacija još nije razgovarala sa Centralnim adminom.</p>
            )}
            {stale && (
              <p role="status" aria-label="Upozorenje o vezi" className="warn">
                Poslednja veza je starija od 24 sata. Proverite da server ima pristup Centralnom adminu.
              </p>
            )}
            {details.telemetryRefusal && (
              <p role="status" aria-label="Upozorenje o izveštajima" className="warn">
                {`Centralni admin odbija izveštaje o radu ove instalacije (${ownEntry(TELEMETRY_REFUSALS, details.telemetryRefusal.code) ?? 'nepoznat razlog'}, od ${formatDateTime(details.telemetryRefusal.since)}). Licenca se i dalje obnavlja, ali podaci o radu ne stižu. Javite se administratoru servera.`}
              </p>
            )}
          </section>

          {details.update && (
            <section className="card stack" aria-label="Nova verzija">
              <p>
                <strong>{`Dostupna nova verzija ${details.update.version} (${details.update.channel})`}</strong>
              </p>
              {details.update.notes && <p>{details.update.notes}</p>}
              <p className="muted">Ažuriranje pokreće administrator servera.</p>
            </section>
          )}

          <section className="card stack" aria-label="Moduli i ograničenja">
            <h2>Moduli</h2>
            <ul aria-label="Moduli">
              {details.modules.map((key) => (
                <li key={key}>{ownEntry(MODULE_NAMES, key) ?? key}</li>
              ))}
            </ul>
            <h2>Ograničenja</h2>
            <table>
              <thead>
                <tr>
                  <th scope="col">Stavka</th>
                  <th scope="col">Dozvoljeno</th>
                  <th scope="col">Iskorišćeno</th>
                </tr>
              </thead>
              <tbody>
                {details.limits.map((l) => (
                  <tr key={l.key}>
                    <td>{ownEntry(LIMIT_NAMES, l.key) ?? l.key}</td>
                    <td>{l.limit === null ? 'bez ograničenja' : l.limit}</td>
                    <td>{l.used === null ? '–' : l.used}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </main>
  );
}
