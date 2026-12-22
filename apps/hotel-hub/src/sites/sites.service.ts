import { createHash, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { SitePackage, SitePublish, SiteRollback } from '@hotel/hub-protocol';
import { type SQL, sql } from 'drizzle-orm';
import { DB, type Db, type Tx } from '../db/tokens';
import { DomainError } from '../domain-error';
import { grants, TenantLicenceService } from '../licensing/tenant-licence.service';
import { NackError } from '../sync/handlers';
import { BlobStore, imageType } from './blob-store';

// Hotel websites on the hub (plan Task 11): images the installation uploads,
// the versions it publishes, and what hotel-hub-web asks to serve a site.
//
// The tenant always comes from the installation's credential (uploads,
// site.publish, site.rollback) or, for hotel-hub-web, from the site's verified
// domain, its slug or its public key, never from a field the visitor chooses.

export const WEBSITE_MODULE = 'hotel.website';
/** Hashes per POST /v1/sync/blobs/missing (64 hex each stays far under the 100 kB JSON limit). */
export const MISSING_MAX = 1000;
/** hotel-hub-web is told to drop its cache this long after a publish or rollback (after the commit). */
export const REVALIDATE_DELAY_MS = 1_000;

const SHA256 = /^[0-9a-f]{64}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** How hotel-hub-web names a site: the Host of a verified domain, the /_t/<slug> path, or a public key (booking page). */
export type SiteKey = { host: string } | { slug: string } | { publicKey: string };

export interface ResolvedSite {
  tenantId: string;
  slug: string;
  /** The tenant is active (or really expired: read only) with hotel.website; otherwise the site shows "temporarily unavailable". */
  available: boolean;
  /** Only after a real licence expiry: reading stays open, booking is closed. */
  licence?: 'expired';
  /** The live version's package; null when unavailable or never published. */
  live: SitePackage | null;
  /** Absolute base of the site's pages, for canonical and hreflang. */
  siteUrl: string;
  /** The tenant's booking page, or null without a public key. */
  bookingUrl: string | null;
  /**
   * Who may frame the booking page (/b/<key>?embed=1, plan Task 12): the tenant's allowedOrigins and its
   * verified domain (the same rule as the public API's CORS). Empty before settings.public.
   */
  frameAncestors: string[];
  /** The hotel's name from settings.public; null when the installation did not send it. */
  propertyName: string | null;
}

export const notFound = () => new DomainError('not_found', 'Nije pronađeno.', 404);
export const unauthorized = () => new DomainError('unauthorized', 'Pristup nije dozvoljen.', 401);
const invalid = (field: string, message = `Neispravna vrednost polja "${field}".`) => new DomainError('validation_failed', message, 422, { field });

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** `Authorization: Bearer <HUB_INTERNAL_TOKEN>`; an unset or blank token lets nobody in. Constant time. */
export function internalTokenOk(authorization: string | undefined, token = process.env.HUB_INTERNAL_TOKEN ?? ''): boolean {
  const m = /^Bearer (\S+)$/.exec(authorization ?? '');
  return token.trim() !== '' && m !== null && timingSafeEqual(digest(m[1]), digest(token.trim()));
}

/** The one site key of a query (?host=, ?slug= or ?publicKey=), or null. A host loses its port and its case. */
export function siteKeyOf(q: Record<string, unknown>): SiteKey | null {
  const given = (['host', 'slug', 'publicKey'] as const).filter((k) => q[k] !== undefined);
  if (given.length !== 1) return null;
  const v = q[given[0]];
  if (typeof v !== 'string') return null;
  if (given[0] === 'host') {
    const host = v.toLowerCase().replace(/:\d+$/, '');
    return HOST.test(host) ? { host } : null;
  }
  if (given[0] === 'slug') return SLUG.test(v) ? { slug: v } : null;
  return v.length > 0 && v.length <= 100 ? { publicKey: v } : null;
}

function tenantWhere(key: SiteKey): SQL {
  // A domain serves a site only once DNS shows it points here (DomainsService).
  if ('host' in key) return sql`t.domain = ${key.host} AND t.domain_verified_at IS NOT NULL`;
  if ('slug' in key) return sql`t.slug = ${key.slug}`;
  return sql`t.public_key = ${key.publicKey}`;
}

function publicBase(): string {
  return ((process.env.HUB_PUBLIC_URL ?? '').trim() || 'http://localhost:4211').replace(/\/+$/, '');
}

function shaList(hashes: string[]): string {
  // Every entry matched SHA256, so the array literal needs no escaping.
  return `{${hashes.join(',')}}`;
}

@Injectable()
export class SitesService {
  private readonly log = new Logger(SitesService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly blobs: BlobStore,
    private readonly licence: TenantLicenceService,
  ) {}

  // ---- uploads (the installation's credential) ----

  /** POST /v1/sync/blobs/missing: which of `hashes` this tenant has not uploaded (another tenant's copy does not count). */
  async missing(tenantId: string, body: unknown): Promise<{ missing: string[] }> {
    const hashes = (body as { hashes?: unknown } | null)?.hashes;
    if (!Array.isArray(hashes) || hashes.length > MISSING_MAX) throw invalid('hashes');
    hashes.forEach((h, i) => {
      if (typeof h !== 'string' || !SHA256.test(h)) throw invalid(`hashes.${i}`);
    });
    const wanted = [...new Set(hashes as string[])];
    if (wanted.length === 0) return { missing: [] };
    const { rows } = await this.db.execute<{ sha256: string }>(sql`
      SELECT sha256 FROM tenant_blob WHERE tenant_id = ${tenantId} AND sha256 = ANY(${shaList(wanted)}::text[])`);
    const have = new Set(rows.map((r) => r.sha256));
    return { missing: wanted.filter((h) => !have.has(h)) };
  }

  /** PUT /v1/sync/blobs/:sha256: the body must hash to the path and be a WebP, JPEG or PNG image. */
  async storeBlob(tenantId: string, sha: string, body: unknown): Promise<void> {
    if (!SHA256.test(sha)) throw notFound();
    if (!Buffer.isBuffer(body) || body.length === 0) throw invalid('body');
    if (createHash('sha256').update(body).digest('hex') !== sha) {
      throw new DomainError('hash_mismatch', 'SHA-256 slike nije jednak imenu u putanji.', 422);
    }
    const type = imageType(body);
    if (!type) throw invalid('body', 'Telo nije WebP, JPEG ni PNG slika.');
    // The file first: a row never names a file that is not there.
    await this.blobs.put(sha, body);
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO blob (sha256, content_type, bytes) VALUES (${sha}, ${type}, ${body.length}) ON CONFLICT DO NOTHING`);
      await tx.execute(sql`INSERT INTO tenant_blob (tenant_id, sha256) VALUES (${tenantId}, ${sha}) ON CONFLICT DO NOTHING`);
    });
  }

  // ---- messages from the installation (inside SyncService's transaction) ----

  /** site.publish: every image hash must be one this tenant uploaded; then the version is stored and served. */
  async publish(tx: Tx, tenantId: string, msg: SitePublish): Promise<void> {
    const { version, package: pkg } = msg.payload;
    const fields = new Map<string, string>();
    for (const [id, photo] of Object.entries(pkg.photos)) {
      for (const [size, sha] of Object.entries(photo.sizes)) {
        if (sha && !fields.has(sha)) fields.set(sha, `payload.package.photos.${id}.sizes.${size}`);
      }
    }
    if (fields.size > 0) {
      const { rows } = await tx.execute<{ sha256: string }>(sql`
        SELECT sha256 FROM tenant_blob WHERE tenant_id = ${tenantId} AND sha256 = ANY(${shaList([...fields.keys()])}::text[])`);
      const have = new Set(rows.map((r) => r.sha256));
      for (const [sha, field] of fields) if (!have.has(sha)) throw new NackError('blob_missing', field);
    }
    // The same number again (an installation restored from a backup) replaces it: the last one received counts.
    await tx.execute(sql`
      INSERT INTO site_version (tenant_id, version, package) VALUES (${tenantId}, ${version}, ${JSON.stringify(pkg)}::jsonb)
      ON CONFLICT (tenant_id, version) DO UPDATE SET package = EXCLUDED.package, received_at = now()`);
    await tx.execute(sql`UPDATE tenant SET live_version = ${version} WHERE id = ${tenantId}`);
    await this.revalidateLater(tx, tenantId);
  }

  /** site.rollback: serve an earlier version of this tenant again; one the hub does not have is refused. */
  async rollback(tx: Tx, tenantId: string, msg: SiteRollback): Promise<void> {
    const { rows } = await tx.execute(sql`
      UPDATE tenant t SET live_version = ${msg.payload.version}
       WHERE t.id = ${tenantId}
         AND EXISTS (SELECT 1 FROM site_version v WHERE v.tenant_id = t.id AND v.version = ${msg.payload.version})
      RETURNING t.id`);
    if (rows.length === 0) throw new NackError('version_not_found', 'payload.version');
    await this.revalidateLater(tx, tenantId);
  }

  // ---- hotel-hub-web (HUB_INTERNAL_TOKEN) ----

  async resolve(key: SiteKey): Promise<ResolvedSite> {
    const { rows } = await this.db.execute<{
      id: string;
      slug: string;
      public_key: string | null;
      package: SitePackage | null;
      verified_domain: string | null;
      origins: string[] | null;
      property_name: string | null;
    }>(sql`
      SELECT t.id, t.slug, t.public_key,
             (SELECT v.package FROM site_version v WHERE v.tenant_id = t.id AND v.version = t.live_version) AS package,
             CASE WHEN t.domain_verified_at IS NOT NULL THEN t.domain END AS verified_domain,
             s.payload->'allowedOrigins' AS origins, s.payload->>'propertyName' AS property_name
        FROM tenant t LEFT JOIN tenant_settings s ON s.tenant_id = t.id
       WHERE ${tenantWhere(key)}`);
    const t = rows[0];
    if (!t) throw notFound();
    // Reading the live site stays open after a real expiry ("Čitanje ostaje"); publishing and uploads arrive as sync frames and blobs, both write.
    const answer = await this.licence.modules(t.id);
    const available = grants(answer, WEBSITE_MODULE, 'read');
    const base = publicBase();
    return {
      tenantId: t.id,
      slug: t.slug,
      available,
      // After a real expiry the site reads on, but nothing new can be booked: the booking page says so instead of failing.
      ...(answer.status === 'expired' ? { licence: 'expired' as const } : {}),
      live: available ? t.package : null,
      siteUrl: 'host' in key ? `https://${key.host}` : `${base}/_t/${t.slug}`,
      bookingUrl: t.public_key ? `${base}/b/${encodeURIComponent(t.public_key)}` : null,
      frameAncestors: [...new Set([...(t.origins ?? []), ...(t.verified_domain ? [`https://${t.verified_domain}`] : [])])],
      propertyName: t.property_name,
    };
  }

  /**
   * An image of the site named by `key`, only when that tenant uploaded it and is active (or really expired) with hotel.website.
   * hotel-hub-web asks for images without resolve (its middleware skips /media), so the licence is checked here.
   */
  async media(key: SiteKey, sha: string): Promise<{ type: string; data: Buffer }> {
    if (!SHA256.test(sha)) throw notFound();
    const { rows } = await this.db.execute<{ tenant_id: string; content_type: string }>(sql`
      SELECT t.id AS tenant_id, b.content_type
        FROM tenant t
        JOIN tenant_blob tb ON tb.tenant_id = t.id AND tb.sha256 = ${sha}
        JOIN blob b ON b.sha256 = tb.sha256
       WHERE ${tenantWhere(key)}`);
    if (!rows[0]) throw notFound();
    if (!grants(await this.licence.modules(rows[0].tenant_id), WEBSITE_MODULE, 'read')) throw notFound();
    const data = await this.blobs.get(sha);
    if (!data) throw notFound();
    return { type: rows[0].content_type, data };
  }

  /**
   * Tells hotel-hub-web (HUB_WEB_INTERNAL_URL) to drop its cached copy of this site. Never throws: a failure
   * here would leave the message unacked and resent for ever. shortcut: the handler runs inside the transaction
   * that records the message and has no after-commit hook, so the call waits REVALIDATE_DELAY_MS; the cache's own
   * 60 s lifetime covers a slower commit or a lost call.
   */
  private async revalidateLater(tx: Tx, tenantId: string): Promise<void> {
    const url = (process.env.HUB_WEB_INTERNAL_URL ?? '').trim().replace(/\/+$/, '');
    const token = (process.env.HUB_INTERNAL_TOKEN ?? '').trim();
    if (!url || !token) return;
    const { rows } = await tx.execute<{ slug: string; domain: string | null; public_key: string | null }>(sql`
      SELECT slug, domain, public_key FROM tenant WHERE id = ${tenantId}`);
    const t = rows[0];
    const tags = [`site:slug:${t.slug}`, ...(t.domain ? [`site:host:${t.domain}`] : []), ...(t.public_key ? [`site:key:${t.public_key}`] : [])];
    const timer = setTimeout(() => {
      fetch(`${url}/internal/revalidate`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ tags }),
        signal: AbortSignal.timeout(5_000),
      })
        .then((res) => {
          if (!res.ok) this.log.warn(`tenant ${tenantId}: hotel-hub-web answered ${res.status} to revalidate`);
        })
        .catch((err: Error) => this.log.warn(`tenant ${tenantId}: revalidate failed (${err.name})`));
    }, REVALIDATE_DELAY_MS);
    timer.unref();
  }
}
