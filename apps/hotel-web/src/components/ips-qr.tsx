'use client';

import QRCode from 'qrcode';
import { useState } from 'react';
import { api } from '@/lib/api';
import { formatRsd } from '@/lib/format';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { messageFor } from '@/lib/messages';
import type { Reservation } from '@/lib/types';
import { useModules } from '@/lib/use-modules';
import { useLicenceAccess } from '@/lib/use-read-only';

interface IpsQrView {
  payload: string;
  amountMinor: number;
  account: string;
  /** RO: model 00 and the reservation number without dashes. */
  reference: string;
}

/**
 * NBS IPS QR for paying the reservation's balance by bank transfer (hotel.folio):
 * GET /reservations/:id/ips-qr, drawn here with qrcode. The payment is then
 * recorded by hand on the folio; nothing here confirms it. The folio API does
 * not take method ips_qr yet (PAY_METHODS), so the hint says "Virman".
 * The props are fixed by the shell (preflight N27). A suspended or revoked licence locks the route (403), so the
 * button is disabled with the reason instead of offering a click that only fails.
 */
export function IpsQr({ reservationId }: { reservationId: string; reservation: Reservation }) {
  const modules = useModules();
  const { mode, lock, hardLock } = useLicenceAccess();
  const [qr, setQr] = useState<{ view: IpsQrView; src: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!modules.has('hotel.folio')) return null;

  async function show() {
    setBusy(true);
    setError(null);
    try {
      const view = await api<IpsQrView>(`/reservations/${reservationId}/ips-qr`);
      const svg = await QRCode.toString(view.payload, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
      setQr({ view, src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` });
    } catch (err) {
      setQr(null);
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const poziv = qr ? qr.view.reference.slice(2) : '';
  return (
    <div className="card stack">
      <div className="row">
        <button
          type="button"
          disabled={busy || lock !== null}
          aria-describedby={lock ? `ips-qr-locked-${reservationId}` : undefined}
          onClick={() => void show()}
        >
          IPS QR
        </button>
      </div>
      {lock && (
        <p id={`ips-qr-locked-${reservationId}`} className="help">
          {`${licenceBlockedBy(mode, lock, hardLock)}: IPS QR nije dostupan.`}
        </p>
      )}
      {qr && (
        <figure className="stack">
          <img
            className="qr"
            src={qr.src}
            width={220}
            height={220}
            alt={`NBS IPS QR za uplatu ${formatRsd(qr.view.amountMinor)}, poziv na broj ${poziv} (model 00)`}
          />
          <figcaption className="help">
            NBS IPS QR · {formatRsd(qr.view.amountMinor)} · račun {qr.view.account} · model 00, poziv na broj {poziv}
          </figcaption>
          <p className="help">Kada uplata stigne na račun, upišite je na foliju boravka kao plaćanje „Virman“.</p>
        </figure>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}
