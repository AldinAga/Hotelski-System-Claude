'use client';

import { useEffect, useState } from 'react';
import { api, send } from '@/lib/api';
import { CARD_LINK_TEXT as T, type CardLink } from '@/lib/card-link-messages';
import { formatDateTime, formatRsd } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { messageFor } from '@/lib/messages';
import type { Reservation } from '@/lib/types';
import { useModules } from '@/lib/use-modules';
import { useLicenceAccess } from '@/lib/use-read-only';

/**
 * The card payment link of a reservation (hotel.card_payments). The link goes
 * to the guest by e-mail; the amount is what the guest owes (the API counts
 * it), valid 48 hours. Shows the latest link's status; after a failure or an
 * expiry it offers a new link, since a failed link does not confirm the
 * guarantee. A reservation with several stays books the payment on its first
 * live stay. The props are fixed by the shell (preflight N27).
 */
export function CardLinkButton({ reservationId, reservation }: { reservationId: string; reservation: Reservation }) {
  const modules = useModules();
  const enabled = modules.has('hotel.card_payments');
  // card_link.create is refused after expiry and under a lock; the list (card_link.view) stays readable after expiry.
  const { mode, lock, hardLock } = useLicenceAccess();
  const readOnly = mode !== 'full' || lock !== null;
  const [links, setLinks] = useState<CardLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const idem = useIdempotencyKey();

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api<CardLink[]>(`/reservations/${reservationId}/card-links`).then(
      (list) => live && setLinks(list),
      (err: unknown) => live && setError(messageFor(err)),
    );
    return () => {
      live = false;
    };
  }, [enabled, reservationId]);

  if (!enabled) return null;

  async function sendLink() {
    setBusy(true);
    setError(null);
    try {
      const stay = reservation.stays.find((s) => s.status !== 'cancelled') ?? reservation.stays[0];
      const body = { key: idem.key(), expiresInHours: 48, ...(reservation.stays.length > 1 && stay ? { stayId: stay.id } : {}) };
      const link = await api<CardLink>(`/reservations/${reservationId}/card-link`, send('POST', body));
      idem.renew();
      setLinks((prev) => [link, ...(prev ?? []).filter((l) => l.id !== link.id)]);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const first = links?.[0] ?? null;
  // A pending link past its deadline is over, even before the hub's expired arrives (the API sees it the same way).
  const latest = first?.status === 'pending' && Date.parse(first.expiresAt) <= Date.now() ? { ...first, status: 'expired' as const } : first;
  const failed = latest?.status === 'failed' || latest?.status === 'expired';
  return (
    <div className="card stack">
      <strong>{T.heading}</strong>
      {latest?.status === 'pending' && (
        <p role="status">
          {T.pending} ({formatRsd(latest.amountMinor)}, važi do {formatDateTime(latest.expiresAt)}).
        </p>
      )}
      {latest?.status === 'paid' && (
        <p role="status">
          {T.paid}: {formatRsd(latest.amountMinor)}.{latest.problem ? ` ${T[latest.problem]}` : ''}
        </p>
      )}
      {/* A paid link with a problem stays on screen after a newer link was sent: the new one is payable, the old money is not settled. */}
      {(links ?? [])
        .filter((l) => l !== first && l.status === 'paid' && l.problem)
        .map((l) => (
          <p key={l.id} role="status">
            {T.paid}: {formatRsd(l.amountMinor)}. {T[l.problem!]}
          </p>
        ))}
      {latest && failed && (
        <p role="status">
          {T[latest.status as 'failed' | 'expired']} {T.noGuarantee}
        </p>
      )}
      {links !== null && (latest === null || failed) && (
        <div className="row">
          <button
            type="button"
            disabled={busy || readOnly}
            aria-describedby={readOnly ? `card-link-locked-${reservationId}` : undefined}
            onClick={() => void sendLink()}
          >
            {latest === null ? T.send : T.resend}
          </button>
        </div>
      )}
      {readOnly && (
        <p id={`card-link-locked-${reservationId}`} className="help">
          {`${licenceBlockedBy(mode, lock, hardLock)}: link za plaćanje karticom ne može da se pošalje.`}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}
