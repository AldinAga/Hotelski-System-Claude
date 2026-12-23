import { BackToTop } from '@hotel/site-themes';
import { notFound, redirect } from 'next/navigation';
import { HubApiError, hubFetch } from '@/lib/hub-api';
import { htmlLang } from '@/lib/lang';
import { BUTTON_STYLE, formatAmount, formatUntil, PAGE_STYLE, PAY_TEXT, payLang } from '../payment-text';

interface PaymentLinkView {
  status: 'pending' | 'paid' | 'failed' | 'expired' | 'cancelled';
  amountMinor: number;
  currency: 'RSD';
  reservationNumber: string;
  expiresAt: string;
  language: string;
  /** Set by the hub after a real licence expiry: the page reads, paying is closed. */
  licence?: 'expired';
}

/** The link by the guest's token; an unknown, foreign or unlicensed link is the 404 page. */
async function linkOf(token: string): Promise<PaymentLinkView> {
  try {
    return await hubFetch<PaymentLinkView>(`/v1/payments/links/${encodeURIComponent(token)}`);
  } catch (err) {
    if (err instanceof HubApiError && err.status === 404) notFound();
    throw err;
  }
}

// The guest's card payment page (Task 14). The amount is the hotel's, read
// from the hub; the button asks the hub to start the payment and follows the
// provider's address. Card details are typed only on the provider's page.
export default async function PaymentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await linkOf(token);
  const lang = payLang(link.language);
  const t = PAY_TEXT[lang];

  async function pay() {
    'use server';
    let redirectUrl: string;
    try {
      ({ redirectUrl } = await hubFetch<{ redirectUrl: string }>(`/v1/payments/links/${encodeURIComponent(token)}/start`, { method: 'POST' }));
    } catch (err) {
      // The licence expired or the hotel withdrew the link after the page loaded: back to the page, which now shows why.
      if (err instanceof HubApiError && (err.code === 'module_not_licensed' || err.code === 'link_cancelled')) {
        redirect(`/placanje/${encodeURIComponent(token)}`);
      }
      throw err;
    }
    redirect(redirectUrl);
  }

  const outcome = link.status !== 'pending' ? t[link.status] : link.licence === 'expired' ? t.unavailable : null;
  return (
    // The link's language, whatever ?lang= the address had (the provider returns without it).
    <main style={PAGE_STYLE} lang={htmlLang(lang)}>
      <h1>{t.title}</h1>
      <dl>
        <dt>{t.reservation}</dt>
        <dd>{link.reservationNumber}</dd>
        <dt>{t.amount}</dt>
        <dd>
          <strong>{formatAmount(link.amountMinor, lang)}</strong>
        </dd>
      </dl>
      {outcome ? (
        <p role="status">{outcome}</p>
      ) : (
        <form action={pay}>
          <p>
            {t.validUntil} {formatUntil(link.expiresAt, lang)}.
          </p>
          <button type="submit" style={BUTTON_STYLE}>
            {t.pay}
          </button>
        </form>
      )}
      <p>{t.cardData}</p>
      <BackToTop lang={lang} />
    </main>
  );
}
