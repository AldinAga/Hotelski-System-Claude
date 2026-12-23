'use client';

import { useEffect, useState } from 'react';
import { isRevoked, isRevokedHardLock, isSuspended, licenceSentence } from '@/components/licence-banner';
import { ApiError, api } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { renewalFailureText } from '@/lib/licence-texts';
import { LIMIT_NAMES, MODULE_NAMES, messageFor, ownEntry, telemetryRefusalText } from '@/lib/messages';
import type { LicenceDetails } from '@/lib/types';

const STATE_LABEL: Record<LicenceDetails['state'], string> = {
  VALID: 'Aktivna',
  GRACE: 'U periodu odlaganja',
  EXPIRED: 'Istekla',
  INVALID: 'Neispravna',
  NOT_ACTIVATED: 'Nije aktivirana',
};

/** What is locked right now, in plain words; follows SAFE_MODE_TEXT and the guard (no evaluation or hard_lock: everything). */
function lockedText(d: Pick<LicenceDetails, 'state' | 'expiryMode' | 'subscriptionStatus'>): string {
  if (isRevoked(d) || isSuspended(d)) {
    return isRevokedHardLock(d) || (isSuspended(d) && d.expiryMode !== 'safe_mode')
      ? 'Sve je zaključano: ne rade ni pregled ni radnje, ni odjava ni naplata.'
      : 'Zaključani su pregled i nove radnje. Odjava, naplata, računi i zatvaranje dana su na serveru dozvoljeni, ali se neki ekrani možda neće otvoriti dok se pretplata ne obnovi.';
  }
  switch (d.state) {
    case 'VALID':
    case 'GRACE':
      return 'Ništa nije zaključano.';
    case 'EXPIRED':
      return d.expiryMode === 'safe_mode'
        ? 'Nove rezervacije, prijave gostiju, zaduženja, izmene podešavanja, čišćenje, održavanje, rad sa firmama, izmene sajta i iCal sinhronizacija su zaključani. Pregled, odjava, naplata, računi i zatvaranje dana rade.'
        : 'Sve je zaključano: ne rade ni pregled ni radnje.';
    default:
      return 'Sve je zaključano dok licenca ne bude aktivirana i ispravna.';
  }
}

/** Without an activation there is no heartbeat, so nothing is fetched by itself: the code from the Central Admin comes first. */
function renewalText(state: LicenceDetails['state']): string {
  return state === 'NOT_ACTIVATED'
    ? 'Licenca se prvo aktivira kodom iz Centralnog admina; za kod se javite podršci dobavljača sistema. Tek posle aktivacije hotel sam preuzima obnove.'
    : 'Za obnovu licence javite se podršci dobavljača sistema. Kad je licenca obnovljena, hotel je preuzima sam pri sledećoj proveri sa Centralnim adminom.';
}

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
        if (err instanceof ApiError && err.status === 403 && err.code === 'forbidden_role') setForbidden(true);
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
    <main className="settings-page licence-page">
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
              <strong>{isRevoked(details) ? 'Opozvana' : isSuspended(details) ? 'Suspendovana' : STATE_LABEL[details.state]}</strong>
            </p>
            <p>{licenceSentence(details)}</p>
            <h2>Šta je trenutno zaključano</h2>
            <p>{lockedText(details)}</p>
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
            {details.renewal && !details.renewal.ok && (
              // A group, not a live region, so this page has no live region of its own (the one-live-region rule). The
              // banner announces a failed renewal only in some states; for revoked, INVALID and a VALID licence without
              // a warning it does not, so this text is then read only by whoever reaches it.
              <p role="group" aria-label="Upozorenje o obnovi licence" className="warn">
                {renewalFailureText(details.renewal).trim()}
              </p>
            )}
            {stale && (
              <p role="group" aria-label="Upozorenje o vezi" className="warn">
                Poslednja veza je starija od 24 sata. Proverite da server ima pristup Centralnom adminu.
              </p>
            )}
            {details.telemetryRefusal && (
              <p role="group" aria-label="Upozorenje o izveštajima" className="warn">
                {`${telemetryRefusalText(details.telemetryRefusal.code)} Od ${formatDateTime(details.telemetryRefusal.since)}. Licenca se i dalje obnavlja, ali podaci o radu ne stižu. Javite se administratoru servera.`}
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
            <div className="licence-table">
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
            </div>
          </section>

          <section className="card stack" aria-labelledby="licence-renewal">
            <h2 id="licence-renewal">Kako se licenca obnavlja</h2>
            <p>{renewalText(details.state)}</p>
          </section>
        </>
      )}
    </main>
  );
}
