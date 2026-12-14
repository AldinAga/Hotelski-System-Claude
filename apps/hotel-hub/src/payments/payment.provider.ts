// The card payment gateway behind one interface (plan R1). Only the mock exists
// until the owner chooses a gateway (spec §12.3); a real one is a new class here
// and a name in paymentProviderFrom, the model and the protocol stay.

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export interface StartPayment {
  /** payment_link.id: the provider's order reference, unique across tenants (preflight N14). */
  linkId: string;
  /** From the link row the installation made; never from the guest. */
  amountMinor: number;
  currency: 'RSD';
  /** Where the provider sends the guest back. */
  returnUrl: string;
  language: string;
}

export type VerifiedCallback =
  | { ok: true; linkId: string; status: 'paid' | 'failed'; amountMinor: number; providerRef: string }
  | { ok: false };

export interface PaymentProvider {
  /** Lower-case name in POST /v1/payments/callback/:provider. */
  readonly name: string;
  start(p: StartPayment): Promise<{ redirectUrl: string }>;
  /** Checks the signature over the raw body first; anything unsigned or malformed is { ok: false }. */
  verifyCallback(req: { headers: Record<string, string | string[] | undefined>; rawBody: Buffer }): VerifiedCallback;
}
