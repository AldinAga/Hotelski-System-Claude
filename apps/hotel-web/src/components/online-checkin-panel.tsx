'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, send } from '@/lib/api';
import { formatDay, formatDateTime } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { portalMessage } from '@/lib/portal-messages';
import type { OnlineCheckinView, PortalLinkView } from '@/lib/portal-types';
import type { Reservation } from '@/lib/types';
import { useModules } from '@/lib/use-modules';
import { useLicenceAccess } from '@/lib/use-read-only';
import { useRole } from '@/lib/use-role';

/**
 * Guest portal of the reservation (hotel.guest_portal): sends the link for
 * online check-in to the holder's e-mail, shows the check-in the guest sent
 * and lets the front desk mark it as copied into the guests. The props are
 * fixed by the shell (preflight N27); the rest comes from the API.
 */
export function OnlineCheckinPanel({ reservationId }: { reservationId: string; reservation: Reservation }) {
  const modules = useModules();
  // Housekeeping gets 403 on these routes; hidden once the role is known (as useCanChangeSettings).
  const role = useRole();
  const enabled = modules.has('hotel.guest_portal') && role !== 'housekeeping';
  // Sending the link and "Označi kao preneto" are class B (refused after expiry and under a lock); the view stays readable after expiry.
  const { mode, lock, hardLock } = useLicenceAccess();
  const readOnly = mode !== 'full' || lock !== null;
  const [view, setView] = useState<OnlineCheckinView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const linkKey = useIdempotencyKey();

  const load = useCallback(async () => {
    try {
      setView(await api<OnlineCheckinView>(`/reservations/${reservationId}/online-checkin`));
    } catch (err) {
      setError(portalMessage(err));
    }
  }, [reservationId]);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);

  if (!enabled) return null;

  async function run(action: () => Promise<string>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
    } catch (err) {
      setError(portalMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const sendLink = () =>
    run(async () => {
      const link = await api<PortalLinkView>(`/reservations/${reservationId}/portal-link`, send('POST', { key: linkKey.key() }));
      linkKey.renew();
      await load();
      return link.mailed
        ? `Link je poslat gostu na e-mail. Važi do ${formatDateTime(link.expiresAt)}.`
        : 'Link je napravljen, ali nosilac rezervacije nema e-mail adresu. Upišite je i pošaljite link ponovo.';
    });

  const apply = () =>
    run(async () => {
      setView(await api<OnlineCheckinView>(`/reservations/${reservationId}/online-checkin/apply`, send('POST')));
      return 'Označeno kao preneto u goste.';
    });

  const checkin = view?.checkin ?? null;
  return (
    <section className="card stack" aria-labelledby={`online-checkin-${reservationId}`}>
      <h3 id={`online-checkin-${reservationId}`}>Online prijava</h3>
      {view && (
        <p className="help">
          {view.link
            ? `Link za online prijavu je poslat ${formatDateTime(view.link.createdAt)} i važi do ${formatDateTime(view.link.expiresAt)}.`
            : 'Link za online prijavu još nije poslat.'}
        </p>
      )}
      {checkin && (
        <div className="stack">
          <p>
            Gost je poslao prijavu {formatDateTime(checkin.receivedAt)}
            {checkin.arrivalTime ? `, dolazak oko ${checkin.arrivalTime}` : ''}.
            {checkin.rulesAccepted ? ' Kućni red je prihvaćen.' : ''}
          </p>
          <ul>
            {checkin.guests.map((g, i) => (
              <li key={i}>
                {g.firstName} {g.lastName}
                {g.birthDate ? `, rođen(a) ${formatDay(g.birthDate)}` : ''}
                {g.citizenship ? `, državljanstvo ${g.citizenship}` : ''}
              </li>
            ))}
          </ul>
          {checkin.appliedAt ? (
            <p className="help">Preneto u goste {formatDateTime(checkin.appliedAt)}.</p>
          ) : (
            <div className="row">
              <button type="button" disabled={busy || readOnly} onClick={() => void apply()}>
                Označi kao preneto
              </button>
            </div>
          )}
        </div>
      )}
      <div className="row">
        <button type="button" disabled={busy || readOnly} onClick={() => void sendLink()}>
          {view?.link ? 'Pošalji novi link za online prijavu' : 'Pošalji link za online prijavu'}
        </button>
      </div>
      {readOnly && <p className="help">{`${licenceBlockedBy(mode, lock, hardLock)}: link za online prijavu ne može da se pošalje ni prijava da se prenese.`}</p>}
      {notice && (
        <p role="status" className="help">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
