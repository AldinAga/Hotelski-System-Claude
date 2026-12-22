import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BackToTop } from '@hotel/site-themes';
import { BookingApp } from '@/components/booking-app';
import { BOOKING_CSS } from '@/components/booking-css';
import { brandStyle } from '@/lib/brand-style';
import { type BookingConfig, bookingLang, type BookingLang, errorText, type Stay, TEXT } from '@/lib/booking-text';
import { hubBase } from '@/lib/hub-api';
import { htmlLang } from '@/lib/lang';
import { resolveSite, type ResolvedSite, SITE_CACHE_S, siteTag } from '@/lib/resolve-tenant';

type Query = Record<string, string | string[] | undefined>;

interface Props {
  params: Promise<{ publicKey: string }>;
  searchParams: Promise<Query>;
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KEY = /^[A-Za-z0-9_-]{1,100}$/;

/** 'YYYY-MM-DD' that exists in the calendar (2026-13-45 and 2027-02-30 do not). */
const realDay = (v: string) => DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/** The stay named in the link (?arrival=&departure=&adults=&children=); anything malformed is left out. */
function stayOf(q: Query): Partial<Stay> {
  const out: Partial<Stay> = {};
  const arrival = one(q.arrival);
  const departure = one(q.departure);
  if (arrival && realDay(arrival)) out.arrival = arrival;
  if (departure && realDay(departure)) out.departure = departure;
  for (const k of ['adults', 'children'] as const) {
    const v = one(q[k]);
    if (v && /^\d{1,2}$/.test(v)) out[k] = Number(v);
  }
  return out;
}

type Loaded = { config: BookingConfig } | { status: number; code: string | null };

/**
 * The booking settings, read on the server through the Next data cache (tag of
 * the key, SITE_CACHE_S): the hub sees hotel-hub-web's address here, so an
 * uncached call per visitor would spend every guest's share of the rate limit.
 */
async function loadConfig(publicKey: string): Promise<Loaded> {
  try {
    const res = await fetch(`${hubBase()}/v1/public/${encodeURIComponent(publicKey)}/config`, {
      next: { revalidate: SITE_CACHE_S, tags: [siteTag({ publicKey })] },
    });
    if (res.ok) return { config: (await res.json()) as BookingConfig };
    const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
    return { status: res.status, code: typeof body?.code === 'string' ? body.code : null };
  } catch {
    return { status: 0, code: null };
  }
}

async function siteOf(publicKey: string): Promise<ResolvedSite | null | undefined> {
  if (!KEY.test(publicKey)) return null;
  try {
    return await resolveSite({ publicKey });
  } catch {
    return undefined; // the hub does not answer: the page still works without the hotel's name and colours
  }
}

const nameOf = (site: ResolvedSite | null | undefined) => site?.propertyName ?? site?.live?.property.name ?? null;

/** The same page in the other language, keeping the stay and embed. */
function otherLanguageHref(publicKey: string, q: Query, lang: BookingLang): string {
  const next = new URLSearchParams();
  for (const k of ['arrival', 'departure', 'adults', 'children', 'embed']) {
    const v = one(q[k]);
    if (v) next.set(k, v);
  }
  next.set('lang', lang === 'sr' ? 'en' : 'sr');
  return `/b/${encodeURIComponent(publicKey)}?${next}`;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { publicKey } = await params;
  const t = TEXT[bookingLang(one((await searchParams).lang))];
  const name = nameOf(await siteOf(publicKey));
  // Never indexed (root layout); the title and description are for the tab and for links shared by guests.
  return { title: name ? `${t.title} | ${name}` : t.title, description: t.lead };
}

/**
 * The booking page (plan Task 12): /b/<publicKey>?lang=&arrival=&departure=
 * &adults=&children=&embed=1. Search, results and the request run in the
 * browser (BookingApp); the CSP with frame-ancestors comes from the middleware.
 */
export default async function BookingPage({ params, searchParams }: Props) {
  const { publicKey } = await params;
  const q = await searchParams;
  const lang = bookingLang(one(q.lang));
  const t = TEXT[lang];
  const embed = one(q.embed) === '1';

  const site = await siteOf(publicKey);
  if (site === null) notFound();
  // After a real licence expiry the hub's own answer closes booking: no config call, no form, the same message as a 403.
  const loaded: Loaded = site?.licence === 'expired' ? { status: 403, code: 'module_not_licensed' } : await loadConfig(publicKey);
  if ('status' in loaded && loaded.status === 404) notFound();

  const name = nameOf(site);
  const siteLink = !embed && site?.available && site.live ? site.siteUrl : null;

  return (
    <div className="bk" lang={htmlLang(lang)} style={brandStyle(site)} data-embed={embed ? '' : undefined}>
      <style>{BOOKING_CSS}</style>
      <header className="bk-top">
        {siteLink ? (
          <a className="bk-hotel" href={siteLink}>
            {name ?? t.backToSite}
          </a>
        ) : (
          <span className="bk-hotel">{name}</span>
        )}
        <a href={otherLanguageHref(publicKey, q, lang)} hrefLang={lang === 'sr' ? 'en' : 'sr-Latn'} lang={lang === 'sr' ? 'en' : 'sr-Latn'}>
          {t.otherLanguage}
        </a>
      </header>
      <main className="bk-main">
        <h1>{t.title}</h1>
        <p className="bk-lead">{t.lead}</p>
        {'config' in loaded ? (
          <BookingApp publicKey={publicKey} lang={lang} config={loaded.config} initial={stayOf(q)} embed={embed} />
        ) : (
          <p className="bk-error" role="alert">
            {errorText(t, { status: loaded.status, code: loaded.code, details: null }, true)}
          </p>
        )}
      </main>
      <BackToTop lang={lang} />
    </div>
  );
}
