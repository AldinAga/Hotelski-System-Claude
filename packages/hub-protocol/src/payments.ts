import { BIG, type Envelope, int, language, moment, type Obj, oneOf, sha256, str, uuid } from './envelope';

/**
 * Hotel → hub: a card payment link. The hotel keeps the token and sends only
 * its sha256; the guest's link carries the token (Task 14).
 */
export type CardLinkCreate = Envelope<
  'card_link.create',
  {
    linkId: string;
    tokenHash: string;
    reservationNumber: string;
    amountMinor: number;
    currency: 'RSD';
    expiresAt: string;
    language: string;
  }
>;

/**
 * Hotel → hub: withdraw a pending link (its fixed amount no longer fits the
 * stay, the reservation was cancelled, or its stay became a no-show). The hub cancels it only while
 * pending; a paid link stays paid. On the
 * link's own stream, so it always follows its card_link.create.
 */
export type CardLinkCancel = Envelope<
  'card_link.cancel',
  {
    linkId: string;
    reason: CardLinkCancelReason;
  }
>;

export const CARD_LINK_CANCEL_REASONS = ['stay_dates_changed', 'reservation_cancelled', 'no_show'] as const;
export type CardLinkCancelReason = (typeof CARD_LINK_CANCEL_REASONS)[number];

/** Hub → hotel: how the payment page ended. */
export type PaymentResult = Envelope<
  'payment.result',
  {
    linkId: string;
    status: 'paid' | 'failed' | 'expired';
    amountMinor: number;
    providerRef: string | null;
    at: string;
  }
>;

export function cardLinkCreatePayload(p: Obj): CardLinkCreate['payload'] {
  return {
    linkId: uuid(p.linkId, 'payload.linkId'),
    tokenHash: sha256(p.tokenHash, 'payload.tokenHash'),
    reservationNumber: str(p.reservationNumber, 'payload.reservationNumber', 40),
    amountMinor: int(p.amountMinor, 'payload.amountMinor', 1, BIG),
    currency: oneOf(p.currency, 'payload.currency', ['RSD'] as const),
    expiresAt: moment(p.expiresAt, 'payload.expiresAt'),
    language: language(p.language, 'payload.language'),
  };
}

export function cardLinkCancelPayload(p: Obj): CardLinkCancel['payload'] {
  return {
    linkId: uuid(p.linkId, 'payload.linkId'),
    reason: oneOf(p.reason, 'payload.reason', CARD_LINK_CANCEL_REASONS),
  };
}

export function paymentResultPayload(p: Obj): PaymentResult['payload'] {
  return {
    linkId: uuid(p.linkId, 'payload.linkId'),
    status: oneOf(p.status, 'payload.status', ['paid', 'failed', 'expired'] as const),
    amountMinor: int(p.amountMinor, 'payload.amountMinor', 0, BIG),
    providerRef: p.providerRef === null ? null : str(p.providerRef, 'payload.providerRef', 200),
    at: moment(p.at, 'payload.at'),
  };
}
