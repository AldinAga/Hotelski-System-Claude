import type { SiteBlock, SitePackage } from '@hotel/hub-protocol';
import { tr } from './i18n';

export interface SiteHead {
  /** For `<html lang>` (preflight N29). */
  lang: string;
  title: string;
  description: string;
  /** Absolute, under `siteUrl` (preflight N41). */
  canonical: string;
  /** One per language of the site plus `x-default` (Serbian). */
  alternates: Array<{ lang: string; href: string }>;
  jsonLd: object;
}

/** Path of a page inside the site: Serbian at the root, other languages under `/<lang>`. */
export function sitePath(lang: string, slug: string): string {
  return (lang === 'sr' ? '' : `/${lang}`) + (slug ? `/${slug}` : '');
}

/** Absolute URL of a page; the home page ends with `/`. */
export function pageUrl(siteUrl: string, lang: string, slug: string): string {
  return siteUrl.replace(/\/+$/, '') + (sitePath(lang, slug) || '/');
}

/** schema.org Hotel with only the fields the package has; nothing is invented. */
export function hotelJsonLd(pkg: SitePackage, siteUrl: string): object {
  const p = pkg.property;
  return {
    '@context': 'https://schema.org',
    '@type': 'Hotel',
    name: p.name,
    url: pageUrl(siteUrl, 'sr', ''),
    address: { '@type': 'PostalAddress', streetAddress: p.address, addressLocality: p.city },
    ...(p.phone ? { telephone: p.phone } : {}),
    ...(p.email ? { email: p.email } : {}),
    ...(p.geo ? { geo: { '@type': 'GeoCoordinates', latitude: p.geo.lat, longitude: p.geo.lng } } : {}),
  };
}

/** JSON for a `<script type="application/ld+json">`: `<` is escaped so text cannot close the script. */
export function jsonLdScript(data: object): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

function firstText(blocks: SiteBlock[], lang: string): string {
  for (const b of blocks) {
    if (b.hidden) continue;
    if (b.kind === 'hero' && b.subtitle) return tr(b.subtitle, lang);
    if ('text' in b && b.text) return tr(b.text, lang);
    if (b.kind === 'rooms' && b.intro) return tr(b.intro, lang);
  }
  return '';
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

export function buildHead(pkg: SitePackage, page: SitePackage['pages'][number], lang: string, siteUrl: string): SiteHead {
  const name = pkg.property.name;
  const hero = page.blocks.find((b) => b.kind === 'hero' && !b.hidden);
  const title = page.slug === '' ? (hero ? `${name} · ${tr(hero.title, lang)}` : name) : `${tr(page.title, lang)} · ${name}`;
  const alternates = pkg.languages.map((l) => ({ lang: l, href: pageUrl(siteUrl, l, page.slug) }));
  alternates.push({ lang: 'x-default', href: pageUrl(siteUrl, 'sr', page.slug) });
  return {
    lang,
    title,
    description: clip(firstText(page.blocks, lang), 160) || `${name}, ${pkg.property.city}`,
    canonical: pageUrl(siteUrl, lang, page.slug),
    alternates,
    jsonLd: hotelJsonLd(pkg, siteUrl),
  };
}
