import {
  arr,
  bool,
  type Envelope,
  fail,
  int,
  localized,
  type Localized,
  language,
  type Obj,
  obj,
  oneOf,
  optLocalized,
  optStr,
  record,
  sha256,
  str,
  uuid,
} from './envelope';

export const SITE_THEMES = ['grand', 'atelier', 'retreat'] as const;
export type SiteTheme = (typeof SITE_THEMES)[number];

export const PHOTO_SIZES = ['480', '960', '1600', '2400'] as const;
export type PhotoSize = (typeof PHOTO_SIZES)[number];

/**
 * One photo of the gallery. `sizes` maps a width to the sha256 of its WebP file
 * (the hub serves blobs by hash). A size wider than the original is not made,
 * so the map holds only the sizes that exist (preflight N11).
 */
export interface SitePhoto {
  caption: Localized;
  sizes: Partial<Record<PhotoSize, string>>;
  category: string;
  width: number;
  height: number;
}

interface BlockBase {
  /** Stable within the page; the editor and anchors use it. */
  id: string;
  hidden: boolean;
}

/** A photo reference is a key of SitePackage.photos. */
export type PhotoId = string;

export type SiteBlock =
  | (BlockBase & { kind: 'hero'; title: Localized; subtitle?: Localized; photo?: PhotoId })
  | (BlockBase & { kind: 'story'; title: Localized; text: Localized; photo?: PhotoId })
  | (BlockBase & { kind: 'rooms'; title: Localized; intro?: Localized })
  | (BlockBase & { kind: 'gallery'; title: Localized; photos: PhotoId[] })
  | (BlockBase & { kind: 'restaurant'; title: Localized; text: Localized; photo?: PhotoId })
  | (BlockBase & { kind: 'offers'; title: Localized; items: Array<{ title: Localized; text: Localized; photo?: PhotoId }> })
  | (BlockBase & { kind: 'testimonials'; title: Localized; items: Array<{ quote: Localized; author: string }> })
  | (BlockBase & { kind: 'location'; title: Localized; text?: Localized })
  | (BlockBase & { kind: 'faq'; title: Localized; items: Array<{ question: Localized; answer: Localized }> })
  | (BlockBase & { kind: 'text'; title?: Localized; text: Localized });

export const BLOCK_KINDS = ['hero', 'story', 'rooms', 'gallery', 'restaurant', 'offers', 'testimonials', 'location', 'faq', 'text'] as const;
export type SiteBlockKind = (typeof BLOCK_KINDS)[number];

/**
 * Everything a theme needs to render the site, in one immutable package per
 * published version. Language fallback (EN → SR) is already applied by the
 * hotel when the package is built. The booking link is not in the package: the
 * hub builds it from the tenant's public key (preflight N17).
 */
export interface SitePackage {
  theme: SiteTheme;
  brand: {
    /** A key of `photos` (preflight N11). */
    logo?: PhotoId;
    colors: { primary: string; accent: string };
    fonts: { heading: string; body: string };
  };
  languages: string[];
  defaultLanguage: 'sr';
  pages: Array<{ slug: string; title: Localized; blocks: SiteBlock[] }>;
  property: {
    name: string;
    address: string;
    city: string;
    phone?: string;
    email?: string;
    geo?: { lat: number; lng: number };
  };
  rooms: Array<{ unitTypeId: string; name: Localized; description: Localized; capacity: number; photos: PhotoId[] }>;
  photos: Record<PhotoId, SitePhoto>;
}

/** Hotel → hub: publish this version. Every hash in `photos` was uploaded before (Task 11). */
export type SitePublish = Envelope<'site.publish', { version: number; package: SitePackage }>;
/** Hotel → hub: serve an earlier published version again. */
export type SiteRollback = Envelope<'site.rollback', { version: number }>;

const COLOR = /^#[0-9a-fA-F]{6}$/;
const SLUG = /^(|[a-z0-9]+(-[a-z0-9]+)*)$/;

function color(v: unknown, field: string): string {
  if (typeof v !== 'string' || !COLOR.test(v)) fail(field, `${field} must be a colour #rrggbb`);
  return v;
}

function finite(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(field, `${field} must be a number from ${min} to ${max}`);
  return v;
}

function photoRef(v: unknown, field: string): PhotoId {
  return str(v, field, 100);
}

function optPhoto(o: Obj, field: string): { photo?: PhotoId } {
  return o.photo === undefined ? {} : { photo: photoRef(o.photo, field) };
}

function block(v: unknown, field: string): SiteBlock {
  const o = obj(v, field);
  const base = { id: str(o.id, `${field}.id`, 100), hidden: bool(o.hidden, `${field}.hidden`) };
  const kind = oneOf(o.kind, `${field}.kind`, BLOCK_KINDS);
  const title = () => localized(o.title, `${field}.title`, 300);
  const text = () => localized(o.text, `${field}.text`, 20_000);
  const items = <T>(each: (item: Obj, f: string) => T) => arr(o.items, `${field}.items`, (item, f) => each(obj(item, f), f), 100);
  switch (kind) {
    case 'hero':
      return { ...base, kind, title: title(), ...optLocalized(o, 'subtitle', `${field}.subtitle`, 500), ...optPhoto(o, `${field}.photo`) };
    case 'story':
    case 'restaurant':
      return { ...base, kind, title: title(), text: text(), ...optPhoto(o, `${field}.photo`) };
    case 'rooms':
      return { ...base, kind, title: title(), ...optLocalized(o, 'intro', `${field}.intro`, 2000) };
    case 'gallery':
      return { ...base, kind, title: title(), photos: arr(o.photos, `${field}.photos`, photoRef, 500) };
    case 'offers':
      return {
        ...base,
        kind,
        title: title(),
        items: items((i, f) => ({ title: localized(i.title, `${f}.title`, 300), text: localized(i.text, `${f}.text`, 5000), ...optPhoto(i, `${f}.photo`) })),
      };
    case 'testimonials':
      return { ...base, kind, title: title(), items: items((i, f) => ({ quote: localized(i.quote, `${f}.quote`, 2000), author: str(i.author, `${f}.author`, 200) })) };
    case 'location':
      return { ...base, kind, title: title(), ...optLocalized(o, 'text', `${field}.text`, 5000) };
    case 'faq':
      return {
        ...base,
        kind,
        title: title(),
        items: items((i, f) => ({ question: localized(i.question, `${f}.question`, 500), answer: localized(i.answer, `${f}.answer`, 5000) })),
      };
    case 'text':
      return { ...base, kind, ...optLocalized(o, 'title', `${field}.title`, 300), text: text() };
  }
}

function photo(v: unknown, field: string): SitePhoto {
  const o = obj(v, field);
  const sizes = record(o.sizes, `${field}.sizes`, (h, f) => sha256(h, f), PHOTO_SIZES.length);
  for (const k of Object.keys(sizes)) oneOf(k, `${field}.sizes.${k}`, PHOTO_SIZES);
  if (Object.keys(sizes).length === 0) fail(`${field}.sizes`, `${field}.sizes needs at least one size`);
  return {
    caption: localized(o.caption, `${field}.caption`, 500),
    sizes,
    category: str(o.category, `${field}.category`, 100),
    width: int(o.width, `${field}.width`, 1),
    height: int(o.height, `${field}.height`, 1),
  };
}

export function sitePackage(v: unknown, field: string): SitePackage {
  const o = obj(v, field);
  const brand = obj(o.brand, `${field}.brand`);
  const colors = obj(brand.colors, `${field}.brand.colors`);
  const fonts = obj(brand.fonts, `${field}.brand.fonts`);
  const property = obj(o.property, `${field}.property`);
  const photos = record(o.photos, `${field}.photos`, photo, 2000);
  const known = (id: string, f: string) => {
    if (!Object.prototype.hasOwnProperty.call(photos, id)) fail(f, `${f} names a photo that is not in the package`);
  };

  const pkg: SitePackage = {
    theme: oneOf(o.theme, `${field}.theme`, SITE_THEMES),
    brand: {
      ...(brand.logo === undefined ? {} : { logo: photoRef(brand.logo, `${field}.brand.logo`) }),
      colors: { primary: color(colors.primary, `${field}.brand.colors.primary`), accent: color(colors.accent, `${field}.brand.colors.accent`) },
      fonts: { heading: str(fonts.heading, `${field}.brand.fonts.heading`, 100), body: str(fonts.body, `${field}.brand.fonts.body`, 100) },
    },
    languages: arr(o.languages, `${field}.languages`, language, 20),
    defaultLanguage: oneOf(o.defaultLanguage, `${field}.defaultLanguage`, ['sr'] as const),
    pages: arr(
      o.pages,
      `${field}.pages`,
      (p, f) => {
        const page = obj(p, f);
        const slug = typeof page.slug === 'string' && SLUG.test(page.slug) && page.slug.length <= 100 ? page.slug : fail(`${f}.slug`, `${f}.slug must be lowercase words joined by -`);
        return { slug, title: localized(page.title, `${f}.title`, 300), blocks: arr(page.blocks, `${f}.blocks`, block, 100) };
      },
      50,
    ),
    property: {
      name: str(property.name, `${field}.property.name`, 200),
      address: str(property.address, `${field}.property.address`, 300),
      city: str(property.city, `${field}.property.city`, 100),
      ...optStr(property, 'phone', `${field}.property.phone`, 40),
      ...optStr(property, 'email', `${field}.property.email`, 254),
      ...(property.geo === undefined
        ? {}
        : (() => {
            const g = obj(property.geo, `${field}.property.geo`);
            return { geo: { lat: finite(g.lat, `${field}.property.geo.lat`, -90, 90), lng: finite(g.lng, `${field}.property.geo.lng`, -180, 180) } };
          })()),
    },
    rooms: arr(
      o.rooms,
      `${field}.rooms`,
      (r, f) => {
        const room = obj(r, f);
        return {
          unitTypeId: uuid(room.unitTypeId, `${f}.unitTypeId`),
          name: localized(room.name, `${f}.name`, 200),
          description: localized(room.description, `${f}.description`, 5000),
          capacity: int(room.capacity, `${f}.capacity`, 1),
          photos: arr(room.photos, `${f}.photos`, photoRef, 100),
        };
      },
      500,
    ),
    photos,
  };

  // Every photo reference resolves inside the package.
  if (pkg.brand.logo !== undefined) known(pkg.brand.logo, `${field}.brand.logo`);
  pkg.rooms.forEach((r, i) => r.photos.forEach((id, j) => known(id, `${field}.rooms.${i}.photos.${j}`)));
  pkg.pages.forEach((page, i) =>
    page.blocks.forEach((b, j) => {
      const at = `${field}.pages.${i}.blocks.${j}`;
      if ('photo' in b && b.photo !== undefined) known(b.photo, `${at}.photo`);
      if (b.kind === 'gallery') b.photos.forEach((id, k) => known(id, `${at}.photos.${k}`));
      if (b.kind === 'offers') b.items.forEach((item, k) => item.photo !== undefined && known(item.photo, `${at}.items.${k}.photo`));
    }),
  );
  if (!pkg.languages.includes('sr')) fail(`${field}.languages`, `${field}.languages must include sr`);
  return pkg;
}

export function sitePublishPayload(p: Obj): SitePublish['payload'] {
  return { version: int(p.version, 'payload.version', 1), package: sitePackage(p.package, 'payload.package') };
}

export function siteRollbackPayload(p: Obj): SiteRollback['payload'] {
  return { version: int(p.version, 'payload.version', 1) };
}
