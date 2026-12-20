import { NextResponse, type NextRequest } from 'next/server';
import { bookingCsp } from './lib/csp';
import { LANG_HEADER, pageLang } from './lib/lang';
import { HUB_SEGMENTS, hostOf, isSlug, type ResolvedSite, resolveSite, type SiteKey, siteTag } from './lib/resolve-tenant';
import { unavailableHtml } from './lib/unavailable-page';

// Three jobs, before any page renders:
//
// 1. The page language goes into a request header the root layout can read (a
//    header sent by the client is always overwritten). Hub pages (booking,
//    payment, portal) carry it in `?lang=`; a site page in its path: /en/...
//    on the hotel's own domain, /_t/<slug>/en/... on the hub's address.
// 2. A site whose hotel lacks hotel.website answers 503 "Sajt je privremeno
//    nedostupan." with noindex (plan Task 11). An App Router page cannot set
//    its status, so the answer is made here.
// 3. The booking page /b/<key> gets its CSP here (next.config.ts leaves it
//    out): with ?embed=1 the tenant's allowedOrigins and verified domain may
//    frame it (the widget's iframe calls the API from this origin, so CORS does
//    not protect it); without, or when the hub does not answer, nobody may.

/** Answers of the hub kept per site; shortcut: per process and not dropped by /internal/revalidate, so a licence or settings change shows within RESOLVE_MS; a shared cache when hotel-hub-web runs more than one process. */
export const RESOLVE_MS = 60_000;
const resolved = new Map<string, { site: ResolvedSite | null; at: number }>();

/** The site named by `key`; null when the hub knows none, undefined when the hub does not answer. */
async function cachedSite(key: SiteKey): Promise<ResolvedSite | null | undefined> {
  const tag = siteTag(key);
  const held = resolved.get(tag);
  if (held && Date.now() - held.at < RESOLVE_MS) return held.site;
  let site: ResolvedSite | null;
  try {
    site = await resolveSite(key);
  } catch {
    return undefined;
  }
  if (resolved.size > 10_000) resolved.clear();
  resolved.set(tag, { site, at: Date.now() });
  return site;
}

async function isUnavailable(key: SiteKey): Promise<boolean> {
  const site = await cachedSite(key);
  // The hub does not answer: the page itself shows the error. An unknown site is the page's 404.
  return site !== undefined && site !== null && !site.available;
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

/** The booking page's public key, when the path is /b/<key>. */
function bookingKey(req: NextRequest): string | null {
  const segments = req.nextUrl.pathname.split('/').filter(Boolean);
  if (segments[0]?.toLowerCase() !== 'b' || segments[1] === undefined) return null;
  try {
    const key = decodeURIComponent(segments[1]);
    return /^[A-Za-z0-9_-]{1,100}$/.test(key) ? key : '';
  } catch {
    return '';
  }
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
  const res = NextResponse.next({ request: { headers } });

  const key = bookingKey(req);
  if (key !== null) {
    const embed = req.nextUrl.searchParams.get('embed') === '1';
    // Without embed=1 nobody frames the page, so the hub is not asked.
    const found = embed && key !== '' ? await cachedSite({ publicKey: key }) : undefined;
    res.headers.set('Content-Security-Policy', bookingCsp(Boolean(found), found?.frameAncestors ?? []));
    if (!found) res.headers.set('X-Frame-Options', 'DENY');
  }
  return res;
}

export const config = { matcher: ['/((?!api/|_next/|favicon.ico).*)'] };
