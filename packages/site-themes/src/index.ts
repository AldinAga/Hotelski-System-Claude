import type { ReactNode } from 'react';
import type { SitePackage } from '@hotel/hub-protocol';

export { BACK_TO_TOP_CSS, BackToTop } from './back-to-top';

/** How a page of the site is rendered (filled by Task 9; preflight N17, N29, N41). */
export interface RenderSiteOptions {
  lang: string;
  /** Path inside the site, e.g. '' or 'kontakt'. */
  path: string;
  /** Where blobs are served: `${mediaBase}/${sha256}`. */
  mediaBase: string;
  /** The editor's preview (no analytics, links stay inside the preview). */
  preview: boolean;
  /** The booking page of the tenant; '#' in the preview. */
  bookingUrl: string;
  /** Absolute origin and base path of the site, for canonical and hreflang. */
  siteUrl: string;
}

export interface RenderedSite {
  head: { lang: string; title: string; description?: string; canonical?: string; alternates?: Record<string, string> };
  body: ReactNode;
}

/** Renders one page of a published package. Task 9 writes the themes. */
export function renderSite(_pkg: SitePackage, _opts: RenderSiteOptions): RenderedSite {
  throw new Error('not_implemented');
}
