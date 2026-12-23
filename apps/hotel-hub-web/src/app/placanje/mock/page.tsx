import { BackToTop } from '@hotel/site-themes';
import { notFound, redirect } from 'next/navigation';
import { HubApiError, hubFetch } from '@/lib/hub-api';
import { htmlLang } from '@/lib/lang';
import { BUTTON_STYLE, formatAmount, PAGE_STYLE, PAY_TEXT, payLang, safeReturn } from '../payment-text';

interface MockView {
  status: 'pending' | 'paid' | 'failed' | 'expired' | 'cancelled';
  amountMinor: number;
  reservationNumber: string;
  language: string;
}

// The mock provider's "payment page" (plan R1). It exists only when the hub
// runs HUB_PAYMENT_PROVIDER=mock: otherwise the hub answers 404 and so does
// this page. The buttons ask the hub to send the signed callback a real
// gateway would; the amount is the link's, never taken from this page.
export default async function MockProviderPage({ searchParams }: { searchParams: Promise<{ ref?: string; return?: string }> }) {
  const sp = await searchParams;
  const ref = sp.ref ?? '';
  let view: MockView;
  try {
    view = await hubFetch<MockView>(`/v1/payments/mock/${encodeURIComponent(ref)}`);
  } catch (err) {
    if (err instanceof HubApiError && err.status === 404) notFound();
    throw err;
  }
  const lang = payLang(view.language);
  const t = PAY_TEXT[lang];
  const back = safeReturn(sp.return);

  async function simulate(outcome: 'paid' | 'failed') {
    'use server';
    try {
      await hubFetch(`/v1/payments/mock/${encodeURIComponent(ref)}`, { method: 'POST', body: JSON.stringify({ outcome }) });
    } catch (err) {
      // A link that expired or was decided meanwhile: the payment page shows its state.
      if (!(err instanceof HubApiError) || err.status >= 500) throw err;
    }
    redirect(back);
  }

  return (
    <main style={PAGE_STYLE} lang={htmlLang(lang)}>
      <h1>{t.mockTitle}</h1>
      <p>{t.mockNote}</p>
      <p>
        {view.reservationNumber}: <strong>{formatAmount(view.amountMinor, lang)}</strong>
      </p>
      {view.status === 'pending' ? (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <form action={simulate.bind(null, 'paid')}>
            <button type="submit" style={BUTTON_STYLE}>
              {t.mockPay}
            </button>
          </form>
          <form action={simulate.bind(null, 'failed')}>
            <button type="submit" style={BUTTON_STYLE}>
              {t.mockFail}
            </button>
          </form>
        </div>
      ) : (
        <p role="status">{t[view.status]}</p>
      )}
      <BackToTop lang={lang} />
    </main>
  );
}
