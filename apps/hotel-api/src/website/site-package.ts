import type { Localized, SiteBlock, SitePackage, SiteTheme } from '@hotel/hub-protocol';

/** Everything buildSitePackage reads, as the service loads it. */
export type SiteSource = {
  settings: {
    theme: SiteTheme;
    colors: { primary: string; accent: string };
    fonts: { heading: string; body: string };
    logoPhotoId: string | null;
    languages: string[];
  };
  /** Licence limit website_languages: undefined when the licence lacks the key, null when unlimited. */
  languageLimit: number | null | undefined;
  property: { name: string; address: string | null; city: string | null; phone: string | null; email: string | null };
  /** In page order; blocks in their order, hidden ones included. */
  pages: Array<{ slug: string; title: Localized; blocks: SiteBlock[] }>;
  /** Active unit types. */
  unitTypes: Array<{ id: string; name: Localized; description: Localized | null; capacity: number }>;
  /** The whole gallery in its order, drafts included. */
  photos: Array<{
    id: string;
    caption: Localized;
    category: string;
    unitTypeId: string | null;
    width: number;
    height: number;
    variants: Array<{ size: number; sha256: string }>;
  }>;
};

export function buildSitePackage(_input: SiteSource): SitePackage {
  throw new Error('not implemented');
}
