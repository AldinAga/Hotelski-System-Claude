import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BackToTop } from '@hotel/site-themes';
import { CheckinForm } from '@/components/checkin-form';
import { GuideView } from '@/components/guide-view';
import { PORTAL_CSS } from '@/components/portal-css';
import { HubApiError, hubFetch } from '@/lib/hub-api';
import { portalLang, type PortalView, TEXT } from '@/lib/portal-text';

interface Props {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}

const langOf = async (searchParams: Props['searchParams']) => {
  const raw = (await searchParams).lang;
  return portalLang(Array.isArray(raw) ? raw[0] : raw);
};

// The token is in the path: no referrer leaves this page, and it is never indexed (root layout).
export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  return { title: TEXT[await langOf(searchParams)].title, referrer: 'no-referrer' };
}

/**
 * The guest portal (plan Task 15): /portal/<token>?lang=sr|en from the hotel's
 * mail. Unknown, revoked and expired links are the same 404 the hub gives.
 */
export default async function PortalPage({ params, searchParams }: Props) {
  const { token } = await params;
  const lang = await langOf(searchParams);
  let view: PortalView;
  try {
    view = await hubFetch<PortalView>(`/v1/portal/${encodeURIComponent(token)}`);
  } catch (err) {
    if (err instanceof HubApiError && err.status === 404) notFound();
    throw err;
  }
  return (
    <div className="portal">
      <style>{PORTAL_CSS}</style>
      <main className="portal-inner">
        <h1 tabIndex={-1}>{TEXT[lang].title}</h1>
        <GuideView view={view} lang={lang} />
        {view.licence === 'expired' && !view.submitted ? (
          <p role="status">{TEXT[lang].unavailable}</p>
        ) : (
          <CheckinForm token={token} lang={lang} guestCount={view.guestCount} submitted={view.submitted} />
        )}
      </main>
      <BackToTop lang={lang} />
    </div>
  );
}
