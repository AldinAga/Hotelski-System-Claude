import { NextResponse, type NextRequest } from 'next/server';
import { LANG_HEADER, pageLang } from './lib/lang';
import { HUB_SEGMENTS, hostOf, isSlug, resolveSite, type SiteKey, siteTag } from './lib/resolve-tenant';
import { unavailableHtml } from './lib/unavailable-page';

// Two jobs, before any page renders:
//
// 1. The page language goes into a request header the root layout can read (a
//    header sent by the client is always overwritten). Hub pages (booking,
//    payment, portal) carry it in `?lang=`; a site page in its path: /en/...
//    on the hotel's own domain, /_t/<slug>/en/... on the hub's address.
// 2. A site whose hotel lacks hotel.website answers 503 "Sajt je privremeno
//    nedostupan." with noindex (plan Task 11). An App Router page cannot set
//    its status, so the answer is made here.

/** Availability answers kept per site; shortcut: per process and not dropped by /internal/revalidate, so a licence change shows within AVAILABILITY_MS; a shared cache when hotel-hub-web runs more than one process. */
export const AVAILABILITY_MS = 60_000;
const availability = new Map<string, { available: boolean; at: number }>();

async function isUnavailable(key: SiteKey): Promise<boolean> {
  const tag = siteTag(key);
  const held = availability.get(tag);
  if (held && Date.now() - held.at < AVAILABILITY_MS) return !held.available;
  let site;
  try {
    site = await resolveSite(key);
  } catch {
    return false; // the hub does not answer: the page itself shows the error
  }
  // An unknown site is the page's 404, not "unavailable".
  const available = site === null || site.available;
  if (availability.size > 10_000) availability.clear();
  availability.set(tag, { available, at: Date.now() });
  return !available;
}

/** The site a path belongs to and its segments inside the site; null for the hub's own pages. */
function siteOf(req: NextRequest): { key: SiteKey; rest: string[] } | null {
  const segments = req.nextUrl.pathname.split('/').filter(Boolean);
  if (segments[0] === '_t') {
    return isSlug(segments[1]) ? { key: { slug: segments[1] }, rest: segments.slice(2) } : null;
  }
  if (segments[0] !== undefined && HUB_SEGMENTS.has(segments[0])) return null;
  const host = hostOf(req.headers.get('host') ?? req.nextUrl.host);
  return host ? { key: { host }, rest: segments } : null;
}

export async function middleware(req: NextRequest) {
  const site = siteOf(req);
  const pathLang = site && site.rest[0] && /^[a-z]{2}$/.test(site.rest[0]) ? site.rest[0] : site ? 'sr' : null;
  const lang = pathLang ?? pageLang(req.nextUrl.searchParams.get('lang'));

  // Images of a site (/_t/<slug>/media/<sha>) are not pages.
  if (site && site.rest[0] !== 'media' && (await isUnavailable(site.key))) {
    return new NextResponse(unavailableHtml(lang), {
      status: 503,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
        'retry-after': '3600',
      },
    });
  }
  const headers = new Headers(req.headers);
  headers.set(LANG_HEADER, lang);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ['/((?!api/|_next/|favicon.ico).*)'] };
