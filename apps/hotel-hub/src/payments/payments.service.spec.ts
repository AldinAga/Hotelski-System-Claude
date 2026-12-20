import { createHmac } from 'node:crypto';
import { MOCK_SIGNATURE_HEADER, MockPaymentProvider, paymentProviderFrom } from './mock-payment.provider';

// The mock provider without a network or a database: its signature check is
// what the callback route trusts (plan R1).

const SECRET = 's'.repeat(40);
const REF = '3e9c8f4d-5a61-4c83-9d94-0e1f2a3b4c05';
const BODY = { ref: REF, status: 'paid' as const, amountMinor: 1_250_000, providerRef: 'mock-1' };

describe('MockPaymentProvider', () => {
  const mock = new MockPaymentProvider(SECRET);

  it('accepts its own signature over the exact raw body (HMAC-SHA256 hex in X-Mock-Signature)', () => {
    const cb = mock.signedCallback(BODY);
    // Independent oracle: the HMAC computed here, not by the provider.
    expect(cb.headers[MOCK_SIGNATURE_HEADER]).toBe(createHmac('sha256', SECRET).update(cb.rawBody).digest('hex'));
    expect(mock.verifyCallback(cb)).toEqual({ ok: true, linkId: REF, status: 'paid', amountMinor: 1_250_000, providerRef: 'mock-1' });
  });

  it('refuses a changed body, another secret, a missing or malformed signature', () => {
    const cb = mock.signedCallback(BODY);
    const changed = Buffer.from(cb.rawBody.toString('utf8').replace('1250000', '1250001'));
    expect(mock.verifyCallback({ headers: cb.headers, rawBody: changed })).toEqual({ ok: false });
    expect(new MockPaymentProvider('t'.repeat(40)).verifyCallback(cb)).toEqual({ ok: false });
    expect(mock.verifyCallback({ headers: {}, rawBody: cb.rawBody })).toEqual({ ok: false });
    expect(mock.verifyCallback({ headers: { [MOCK_SIGNATURE_HEADER]: 'abc' }, rawBody: cb.rawBody })).toEqual({ ok: false });
  });

  it('a correctly signed body of the wrong shape is refused (no float, no foreign ref)', () => {
    for (const body of [
      { ...BODY, amountMinor: 12.5 },
      { ...BODY, ref: 'not-a-uuid' },
      { ...BODY, status: 'authorized' },
      { ...BODY, providerRef: '' },
    ]) {
      const rawBody = Buffer.from(JSON.stringify(body));
      expect(mock.verifyCallback({ headers: { [MOCK_SIGNATURE_HEADER]: mock.sign(rawBody) }, rawBody })).toEqual({ ok: false });
    }
  });

  it('start sends the guest to the mock page with the link reference, back to the same path', async () => {
    const { redirectUrl } = await mock.start({ linkId: REF, amountMinor: 1, currency: 'RSD', returnUrl: 'https://hub.example/placanje/tok_abc', language: 'en' });
    const url = new URL(redirectUrl, 'https://hub.example');
    expect(url.pathname).toBe('/placanje/mock');
    expect(Object.fromEntries(url.searchParams)).toEqual({ ref: REF, return: '/placanje/tok_abc', lang: 'en' });
  });

  it('is on only with HUB_PAYMENT_PROVIDER=mock and a secret of 32+ characters (fail closed, never throws)', () => {
    expect(paymentProviderFrom({ HUB_PAYMENT_PROVIDER: 'mock', HUB_PAYMENT_MOCK_SECRET: SECRET })).toBeInstanceOf(MockPaymentProvider);
    expect(paymentProviderFrom({ HUB_PAYMENT_PROVIDER: 'mock', HUB_PAYMENT_MOCK_SECRET: '' })).toBeNull();
    expect(paymentProviderFrom({ HUB_PAYMENT_PROVIDER: 'mock', HUB_PAYMENT_MOCK_SECRET: 'short' })).toBeNull();
    expect(paymentProviderFrom({ HUB_PAYMENT_MOCK_SECRET: SECRET })).toBeNull();
    expect(paymentProviderFrom({ HUB_PAYMENT_PROVIDER: 'stripe', HUB_PAYMENT_MOCK_SECRET: SECRET })).toBeNull();
  });
});
