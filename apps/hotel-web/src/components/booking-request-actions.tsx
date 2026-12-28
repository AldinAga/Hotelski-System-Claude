'use client';

import { useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import { useIdempotencyKey } from '@/lib/idempotency';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { GUARANTEE_LABELS, requestsMessage } from '@/lib/requests-messages';
import type { BookingRequestView, Guarantee } from '@/lib/requests-types';
import type { RatePlan } from '@/lib/types';
import { useLicenceAccess } from '@/lib/use-read-only';
import { SelectField, TextField } from './form-fields';

interface Props {
  requestId: string;
  /** From the online booking settings: the only guarantees a confirm may choose. */
  guaranteeOptions: Guarantee[];
  ratePlans: RatePlan[];
  /** The online plan (the price the guest saw): chosen first when it is active. */
  publicRatePlanId?: string | null;
  /** After a decision, with the request as decided: the list reads the requests again. */
  onDone: (decided: BookingRequestView) => void;
}

/**
 * Potvrdi / Ponudi drugo / Odbij for one new request. Each decision keeps its
 * request key until it succeeds, so a second click or a retry after a lost
 * answer is the same decision on the API.
 */
export function BookingRequestActions({ requestId, guaranteeOptions, ratePlans, publicRatePlanId, onDone }: Props) {
  const plans = ratePlans.filter((p) => p.active);
  const [guarantee, setGuarantee] = useState<Guarantee | ''>(guaranteeOptions.length === 1 ? guaranteeOptions[0] : '');
  const [planId, setPlanId] = useState((plans.find((p) => p.id === publicRatePlanId) ?? plans[0])?.id ?? '');
  const [offer, setOffer] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const keys = { confirm: useIdempotencyKey(), offer: useIdempotencyKey(), decline: useIdempotencyKey() };
  // Every decision is request.decide (class B); the queue stays readable after expiry (request.view).
  const licence = useLicenceAccess();
  const readOnly = licence.mode !== 'full' || licence.lock !== null;

  async function decide(e: FormEvent, action: keyof typeof keys, body: object) {
    e.preventDefault();
    if (busy || readOnly) return;
    setBusy(true);
    setError(null);
    try {
      const path = action === 'offer' ? 'offer-alternative' : action;
      const decided = await api<BookingRequestView>(`/booking-requests/${requestId}/${path}`, send('POST', { key: keys[action].key(), ...body }));
      keys[action].renew();
      onDone(decided);
    } catch (err) {
      setError(requestsMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const name = (id: string) => `${id}-${requestId}`;
  return (
    <div className="stack">
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {readOnly && <p className="muted">{`${licenceBlockedBy(licence.mode, licence.lock, licence.hardLock)}: zahtev ne može da se potvrdi, odbije ni da se ponudi drugo.`}</p>}
      <form className="stack" onSubmit={(e) => void decide(e, 'confirm', { guarantee, ratePlanId: planId })}>
        <fieldset>
          <legend>Garancija</legend>
          {guaranteeOptions.map((g) => (
            <label key={g} className="choice">
              <input
                type="radio"
                name={name('guarantee')}
                value={g}
                checked={guarantee === g}
                onChange={() => setGuarantee(g)}
              />
              {GUARANTEE_LABELS[g]}
            </label>
          ))}
        </fieldset>
        <SelectField
          id={name('plan')}
          label="Cenovnik"
          value={planId}
          onChange={setPlanId}
          options={plans.map((p) => ({ value: p.id, label: `${p.code} — ${p.name.sr}` }))}
        />
        <div className="row">
          <button type="submit" disabled={busy || readOnly || guarantee === '' || planId === ''}>
            Potvrdi
          </button>
        </div>
      </form>
      <details>
        <summary>Ponudi drugo</summary>
        <form className="stack" onSubmit={(e) => void decide(e, 'offer', { message: offer.trim() })}>
          <TextField id={name('offer')} label="Predlog gostu" help="Npr. drugi datumi ili druga soba." value={offer} onChange={setOffer} maxLength={2000} />
          <div className="row">
            <button type="submit" disabled={busy || readOnly || !offer.trim()}>
              Pošalji predlog
            </button>
          </div>
        </form>
      </details>
      <details>
        <summary>Odbij</summary>
        <form className="stack" onSubmit={(e) => void decide(e, 'decline', { reason: reason.trim() })}>
          <TextField id={name('reason')} label="Razlog (gost ga dobija mejlom)" value={reason} onChange={setReason} maxLength={2000} />
          <div className="row">
            <button type="submit" className="danger" disabled={busy || readOnly || !reason.trim()}>
              Odbij zahtev
            </button>
          </div>
        </form>
      </details>
    </div>
  );
}
