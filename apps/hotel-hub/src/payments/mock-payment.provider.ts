import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentProvider, StartPayment, VerifiedCallback } from './payment.provider';

// A stand-in gateway for staging and tests (plan R1). Its "payment page" is
// hotel-hub-web /placanje/mock, which asks the hub to simulate the gateway's
// callback (PaymentsService.simulate). The callback body is JSON
// { ref, status, amountMinor, providerRef }, signed with HMAC-SHA256 under
// HUB_PAYMENT_MOCK_SECRET in the X-Mock-Signature header (hex). No card data
// exists anywhere in this flow.

export const MOCK_SIGNATURE_HEADER = 'x-mock-signature';
/** Shorter secrets are refused: the mock then stays off (fail closed). */
export const MOCK_SECRET_MIN_LENGTH = 32;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface MockCallbackBody {
  ref: string;
  status: 'paid' | 'failed';
  amountMinor: number;
  providerRef: string;
}

export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';

  constructor(private readonly secret: string) {
    if (secret.length < MOCK_SECRET_MIN_LENGTH) throw new Error('MockPaymentProvider: the secret is too short');
  }

  async start(p: StartPayment): Promise<{ redirectUrl: string }> {
    // Relative: the mock page lives on hotel-hub-web, the origin the guest is on. Only the path goes back.
    const back = new URL(p.returnUrl, 'http://hub.invalid').pathname;
    const q = new URLSearchParams({ ref: p.linkId, return: back, lang: p.language });
    return { redirectUrl: `/placanje/mock?${q.toString()}` };
  }

  /** The signature of a raw body (hex). */
  sign(rawBody: Buffer): string {
    return createHmac('sha256', this.secret).update(rawBody).digest('hex');
  }

  /** A signed callback as the gateway would send it. */
  signedCallback(body: MockCallbackBody): { headers: Record<string, string>; rawBody: Buffer } {
    const rawBody = Buffer.from(JSON.stringify(body), 'utf8');
    return { headers: { [MOCK_SIGNATURE_HEADER]: this.sign(rawBody), 'content-type': 'application/json' }, rawBody };
  }

  // shortcut: no replay window, a signature is valid as long as the link's state allows it; add a signed timestamp before a real gateway.
  verifyCallback(req: { headers: Record<string, string | string[] | undefined>; rawBody: Buffer }): VerifiedCallback {
    const header = req.headers[MOCK_SIGNATURE_HEADER];
    const given = typeof header === 'string' && /^[0-9a-f]{64}$/.test(header) ? Buffer.from(header, 'hex') : null;
    const expected = Buffer.from(this.sign(req.rawBody), 'hex');
    // Constant time; the length is fixed (32 bytes) once the header has the right shape.
    if (!given || given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false };

    let body: unknown;
    try {
      body = JSON.parse(req.rawBody.toString('utf8'));
    } catch {
      return { ok: false };
    }
    const b = (body ?? {}) as Record<string, unknown>;
    if (typeof b.ref !== 'string' || !UUID.test(b.ref)) return { ok: false };
    if (b.status !== 'paid' && b.status !== 'failed') return { ok: false };
    if (typeof b.amountMinor !== 'number' || !Number.isSafeInteger(b.amountMinor) || b.amountMinor < 0) return { ok: false };
    if (typeof b.providerRef !== 'string' || b.providerRef.length < 1 || b.providerRef.length > 200) return { ok: false };
    return { ok: true, linkId: b.ref, status: b.status, amountMinor: b.amountMinor, providerRef: b.providerRef };
  }
}

/**
 * The configured provider, or null (card payments off). Fail closed: only an
 * explicit HUB_PAYMENT_PROVIDER=mock with a secret of at least 32 characters
 * turns the mock on; anything else is null, never a throw (the container must
 * not exit).
 */
export function paymentProviderFrom(env: Record<string, string | undefined>): PaymentProvider | null {
  if ((env.HUB_PAYMENT_PROVIDER ?? '').trim() !== 'mock') return null;
  const secret = env.HUB_PAYMENT_MOCK_SECRET ?? '';
  return secret.length >= MOCK_SECRET_MIN_LENGTH ? new MockPaymentProvider(secret) : null;
}
