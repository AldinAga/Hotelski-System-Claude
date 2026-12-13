import type { Localized, SiteBlock, SiteTheme } from '@hotel/hub-protocol';

/** Shapes of GET /site (hotel-api src/website/site-content.service.ts). */

export type { Localized, SiteBlock, SiteTheme };
export type BlockKind = SiteBlock['kind'];

export interface SitePage {
  id: string;
  slug: string;
  title: Localized;
  position: number;
  isHome: boolean;
  blocks: SiteBlock[];
}

export interface SiteSettings {
  theme: SiteTheme;
  colors: { primary: string; accent: string };
  fonts: { heading: string; body: string };
  logoPhotoId: string | null;
  languages: string[];
  domain: string | null;
}

export interface SiteView extends SiteSettings {
  version: number;
  pages: SitePage[];
}

/** The languages the editor writes in (plan: SR and EN in phase 3). */
export const EDIT_LANGUAGES = ['sr', 'en'] as const;
export type EditLanguage = (typeof EDIT_LANGUAGES)[number];

/** A new block of `kind`, with the keys the hub protocol requires and no text. */
export function newBlock(kind: BlockKind, id: string): SiteBlock {
  const base = { id, hidden: false };
  switch (kind) {
    case 'hero':
    case 'rooms':
    case 'location':
      return { ...base, kind, title: {} };
    case 'story':
    case 'restaurant':
      return { ...base, kind, title: {}, text: {} };
    case 'gallery':
      return { ...base, kind, title: {}, photos: [] };
    case 'offers':
    case 'testimonials':
    case 'faq':
      return { ...base, kind, title: {}, items: [] } as SiteBlock;
    case 'text':
      return { ...base, kind, text: {} };
  }
}

const isLocalized = (v: unknown): v is Localized =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');

/** Text in a language without the empty entries: the protocol refuses `{ sr: '' }`. */
function cleanText(t: Localized): Localized {
  return Object.fromEntries(Object.entries(t).filter(([, s]) => s.trim() !== ''));
}

function cleanObject(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === null || v === '') continue; // an absent photo is left out, never null
    if (Array.isArray(v)) out[k] = v.map((x) => (typeof x === 'object' && x !== null ? cleanObject(x as Record<string, unknown>) : x));
    else if (isLocalized(v)) out[k] = cleanText(v);
    else out[k] = v;
  }
  return out;
}

/** A block as PUT /site/pages/:id/blocks takes it. */
export function cleanBlock(b: SiteBlock): SiteBlock {
  return cleanObject(b as unknown as Record<string, unknown>) as unknown as SiteBlock;
}

/** Paths of the texts a block holds: `title`, `items.0.quote`, … */
function texts(o: Record<string, unknown>, prefix = ''): Array<[string, Localized]> {
  const out: Array<[string, Localized]> = [];
  for (const [k, v] of Object.entries(o)) {
    if (k === 'id') continue;
    if (isLocalized(v)) out.push([prefix + k, v]);
    else if (Array.isArray(v)) v.forEach((x, i) => typeof x === 'object' && x !== null && out.push(...texts(x as Record<string, unknown>, `${prefix}${k}.${i}.`)));
  }
  return out;
}

/** The texts written in Serbian but not in `lang` (the site shows the Serbian text there). */
export function untranslated(b: SiteBlock, lang: string): string[] {
  if (lang === 'sr') return [];
  return texts(b as unknown as Record<string, unknown>)
    .filter(([, t]) => (t.sr ?? '').trim() !== '' && (t[lang] ?? '').trim() === '')
    .map(([path]) => path);
}
