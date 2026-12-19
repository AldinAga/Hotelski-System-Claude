import type { Metadata } from 'next';
import { renderSite, type RenderedSite } from '@hotel/site-themes';
import { resolveSite, type ResolvedSite, sitePage, type SiteKey } from './resolve-tenant';

// One page of a hotel's site, for both ways a site is reached (plan Task 11):
// its own domain (app/[[...path]]) and /_t/<slug> on the hub's address
// (app/_t/[slug]/[[...path]]). The two differ only in the key and in where the
// site's images are served.

export interface LoadedSite {
  site: ResolvedSite;
  rendered: RenderedSite;
}

/**
 * The rendered page, or null when there is nothing to show at this path (no such
 * site, page or language, or a site that has never been published). An
 * unavailable site never gets here: the middleware answers 503 first.
 */
export async function loadSitePage(key: SiteKey, segments: string[], mediaBase: string): Promise<LoadedSite | null> {
  const where = sitePage(segments);
  if (!where) return null;
  const site = await resolveSite(key);
  if (!site?.available || !site.live) return null;
  const rendered = renderSite(site.live, {
    lang: where.lang,
    path: where.slug,
    mediaBase,
    bookingUrl: site.bookingUrl ?? '#',
    siteUrl: site.siteUrl,
  });
  return rendered ? { site, rendered } : null;
}

/** Title, description, canonical, hreflang and indexing of a site page. */
export function siteMetadata(loaded: LoadedSite): Metadata {
  const { head } = loaded.rendered;
  return {
    title: head.title,
    description: head.description,
    alternates: {
      canonical: head.canonical,
      languages: Object.fromEntries(head.alternates.map((a) => [a.lang, a.href])),
    },
    robots: { index: true, follow: true },
    openGraph: { title: head.title, description: head.description, url: head.canonical, type: 'website' },
  };
}
