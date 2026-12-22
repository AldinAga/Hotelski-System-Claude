import type { SitePackage } from '@hotel/hub-protocol';
import { hubBase } from './hub-api';

// Which hotel a request is for (plan Task 11). Server side only: it sends
// HUB_INTERNAL_TOKEN to the hub's internal routes. The hub decides the tenant
// from what is asked here (a verified domain, a slug, a public key); nothing
// the visitor sends beyond the Host and the path takes part.

/** How a site is named: its own domain (Host), /_t/<slug> on the hub's address, or the booking page's public key. */
export type SiteKey = { host: string } | { slug: string } | { publicKey: string };

export interface ResolvedSite {
  tenantId: string;
  slug: string;
  /** False without hotel.website (or with the tenant suspended): "Sajt je privremeno nedostupan." */
  available: boolean;
  /** Set by the hub after a real licence expiry: the site reads, booking is closed. */
  licence?: 'expired';
  live: SitePackage | null;
  siteUrl: string;
  bookingUrl: string | null;
  /** Origins that may frame the booking page with embed=1: the tenant's allowedOrigins and verified domain. */
  frameAncestors: string[];
  /** The hotel's name, null when the installation did not send it. */
  propertyName: string | null;
}

/** Path segments that are the hub's own pages, never a site page (docs/contracts/hub-protocol.md). */
export const HUB_SEGMENTS = new Set(['b', 'media', 'api', 'internal', 'placanje', 'portal', '_t', '_next', 'widget.js']);
/** Lifetime of a cached answer; publish and rollback drop it sooner (POST /internal/revalidate). */
export const SITE_CACHE_S = 60;

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SHA256 = /^[0-9a-f]{64}$/;
const LANG = /^[a-z]{2}$/;

/** The cache tag of a site; the hub sends these to /internal/revalidate. */
export function siteTag(key: SiteKey): string {
  if ('host' in key) return `site:host:${key.host}`;
  if ('slug' in key) return `site:slug:${key.slug}`;
  return `site:key:${key.publicKey}`;
}

/** The Host header as the hub compares it: lower case, without the port. */
export function hostOf(raw: string | null | undefined): string | null {
  const host = (raw ?? '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
  return host === '' ? null : host;
}

export const isSlug = (s: string | undefined): s is string => typeof s === 'string' && SLUG.test(s);
export const isSha256 = (s: string | undefined): s is string => typeof s === 'string' && SHA256.test(s);

function query(key: SiteKey): string {
  const [name, value] = Object.entries(key)[0] as [string, string];
  return `${name}=${encodeURIComponent(value)}`;
}

function internalHeaders(): Record<string, string> {
  return { authorization: `Bearer ${process.env.HUB_INTERNAL_TOKEN ?? ''}` };
}

/** The site named by `key`, or null when the hub knows no such site. Answers are cached SITE_CACHE_S per site. */
export async function resolveSite(key: SiteKey): Promise<ResolvedSite | null> {
  const res = await fetch(`${hubBase()}/v1/sites/resolve?${query(key)}`, {
    headers: internalHeaders(),
    next: { revalidate: SITE_CACHE_S, tags: [siteTag(key)] },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`hub answered ${res.status} to resolve`);
  return (await res.json()) as ResolvedSite;
}

/** An image of the site named by `key`, straight from the hub (which serves only that tenant's own). */
export async function fetchMedia(key: { host: string } | { slug: string }, sha: string): Promise<Response> {
  if (!isSha256(sha)) return new Response(null, { status: 404 });
  const res = await fetch(`${hubBase()}/v1/sites/media/${sha}?${query(key)}`, { headers: internalHeaders(), cache: 'no-store' });
  if (!res.ok) return new Response(null, { status: res.status === 404 ? 404 : 502 });
  return new Response(res.body, {
    status: 200,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/octet-stream',
      // Content-addressed: the bytes behind a hash never change.
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
}

/**
 * The language and page slug of a site path (the segments after the site's base).
 * A first segment of two letters is a language (no page slug has two letters);
 * Serbian is at the root. Null for a path no page can have.
 */
export function sitePage(segments: string[]): { lang: string; slug: string } | null {
  const rest = [...segments];
  const lang = rest[0] !== undefined && LANG.test(rest[0]) ? rest.shift()! : 'sr';
  if (lang === 'sr' && segments[0] === 'sr') return null; // Serbian has no prefix: /sr/... is not a page
  if (rest.length > 1) return null;
  return { lang, slug: rest[0] ?? '' };
}
