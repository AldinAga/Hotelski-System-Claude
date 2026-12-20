import type { SitePackage } from '@hotel/hub-protocol';
import type { Ui } from './i18n';

export type HeroLayout = 'full' | 'split' | 'framed';

/** What every block needs; built once per page by renderSite. Server-only (never passed to a client component). */
export interface Ctx {
  pkg: SitePackage;
  lang: string;
  t: Ui;
  bookingUrl: string;
  hero: HeroLayout;
  /** URL of a blob by its sha256. */
  media: (sha256: string) => string;
  /** Link to a page of this site (or of the preview). */
  link: (slug: string, lang?: string) => string;
}
