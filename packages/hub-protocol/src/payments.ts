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

export function paymentResultPayload(p: Obj): PaymentResult['payload'] {
  return {
    linkId: uuid(p.linkId, 'payload.linkId'),
    status: oneOf(p.status, 'payload.status', ['paid', 'failed', 'expired'] as const),
    amountMinor: int(p.amountMinor, 'payload.amountMinor', 0, BIG),
    providerRef: p.providerRef === null ? null : str(p.providerRef, 'payload.providerRef', 200),
    at: moment(p.at, 'payload.at'),
  };
}
