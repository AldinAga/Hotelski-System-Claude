'use client';

import { useRef, useState } from 'react';
import { api, navigation, send } from '@/lib/api';
import { useIdempotencyKey } from '@/lib/idempotency';
import { messageFor } from '@/lib/messages';
import type { FolioDocument } from '@/lib/types';

/**
 * "Izdaj fakturu": POST /stays/:id/folio/company-invoice with one key per intent
 * (a second click or a retry sends the same key, so no second number is spent).
 * The invoice opens as a document; it is not a fiscal receipt.
 */
export function CompanyInvoiceButton({
  stayId,
  disabled,
  onError,
}: {
  stayId: string;
  disabled: boolean;
  onError: (message: string) => void;
}) {
  const keys = useIdempotencyKey();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function issue() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const doc = await api<FolioDocument>(`/stays/${stayId}/folio/company-invoice`, send('POST', { key: keys.key() }));
      keys.renew();
      // Stays busy while the browser leaves the page: a second click must not issue a second invoice.
      navigation.go(`/dokumenti/${doc.id}`);
    } catch (err) {
      onError(messageFor(err));
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <button type="button" className="secondary" disabled={disabled || busy} onClick={() => void issue()}>
      Izdaj fakturu
    </button>
  );
}
