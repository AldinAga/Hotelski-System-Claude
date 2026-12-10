import type { Localized, SiteBlock, SitePackage, SitePhoto, SiteTheme } from '@hotel/hub-protocol';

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

const LANGUAGE = /^[a-z]{2}$/;

/** sr first, then as many of the others as the licence allows (a missing key allows sr only, preflight N04). */
export function packageLanguages(languages: readonly string[], limit: number | null | undefined): string[] {
  const all = ['sr', ...languages.filter((l) => l !== 'sr')];
  return limit === null ? all : all.slice(0, Math.max(1, limit ?? 1));
}

/**
 * The hub protocol's length limits (packages/hub-protocol site.ts) for text that other modules
 * store with wider limits (unit type names, category names, phone): the package cuts it, so it always parses.
 */
const MAX = { name: 200, address: 300, city: 100, phone: 40, email: 254, roomName: 200, roomText: 5000, caption: 500, category: 100, pageTitle: 300 };

/** At most `max` characters; never ends up blank, since the input is trimmed text. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  // A lone high surrogate (half an emoji) is not valid JSON text for jsonb, so it goes too.
  return (/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head).trimEnd();
}

/** Text in every package language: its own, else EN, else SR; a language with none of them is left out (never ''). */
function pick(text: Localized | null | undefined, languages: readonly string[], max = Infinity): Localized {
  const out: Localized = {};
  for (const l of languages) {
    const t = text?.[l] ?? text?.en ?? text?.sr;
    if (t) out[l] = cut(t, max);
  }
  return out;
}

function isLocalized(v: object): v is Localized {
  return Object.entries(v).every(([k, t]) => LANGUAGE.test(k) && typeof t === 'string');
}

/** Applies `pick` to every localized text inside a block (titles, texts, items). */
function localize(v: unknown, languages: readonly string[]): unknown {
  if (Array.isArray(v)) return v.map((x) => localize(x, languages));
  if (typeof v !== 'object' || v === null) return v;
  if (isLocalized(v)) return pick(v, languages);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, localize(x, languages)]));
}

/** The block with its texts localized and every reference to a photo outside the package dropped. */
function block(b: SiteBlock, languages: readonly string[], has: (id: string) => boolean): SiteBlock {
  const out = localize(b, languages) as SiteBlock;
  if ('photo' in out && out.photo !== undefined && !has(out.photo)) delete out.photo;
  if (out.kind === 'gallery') out.photos = out.photos.filter(has);
  if (out.kind === 'offers') {
    for (const item of out.items) if (item.photo !== undefined && !has(item.photo)) delete item.photo;
  }
  return out;
}

/**
 * The package the hub serves (spec §6.1). Name, address, contact and rooms come
 * from the property's settings, never from blocks; hidden blocks and photos
 * without an SR caption (drafts) stay out; untranslated text falls back to EN,
 * then SR. A pure function: the same source always gives the same package.
 */
export function buildSitePackage(input: SiteSource): SitePackage {
  const languages = packageLanguages(input.settings.languages, input.languageLimit);
  const photos: Record<string, SitePhoto> = {};
  for (const p of input.photos) {
    if (!p.caption.sr) continue;
    photos[p.id] = {
      caption: pick(p.caption, languages, MAX.caption),
      sizes: Object.fromEntries(p.variants.map((v) => [String(v.size), v.sha256])) as SitePhoto['sizes'],
      category: cut(p.category, MAX.category),
      width: p.width,
      height: p.height,
    };
  }
  const has = (id: string) => Object.prototype.hasOwnProperty.call(photos, id);
  const { settings, property } = input;

  return {
    theme: settings.theme,
    brand: {
      ...(settings.logoPhotoId !== null && has(settings.logoPhotoId) ? { logo: settings.logoPhotoId } : {}),
      colors: { ...settings.colors },
      fonts: { ...settings.fonts },
    },
    languages,
    defaultLanguage: 'sr',
    pages: input.pages.map((page) => ({
      slug: page.slug,
      title: pick(page.title, languages, MAX.pageTitle),
      blocks: page.blocks.filter((b) => !b.hidden).map((b) => block(b, languages, has)),
    })),
    // shortcut: a legal profile without address or city gives '' here, which the hub refuses; publishing (Task 11) must ask for them first.
    property: {
      name: cut(property.name, MAX.name),
      address: cut(property.address ?? '', MAX.address),
      city: cut(property.city ?? '', MAX.city),
      ...(property.phone ? { phone: cut(property.phone, MAX.phone) } : {}),
      ...(property.email ? { email: cut(property.email, MAX.email) } : {}),
    },
    rooms: input.unitTypes.map((t) => ({
      unitTypeId: t.id,
      name: pick(t.name, languages, MAX.roomName),
      description: pick(t.description, languages, MAX.roomText),
      capacity: t.capacity,
      photos: input.photos.filter((p) => p.unitTypeId === t.id && has(p.id)).map((p) => p.id),
    })),
    photos,
  };
}
