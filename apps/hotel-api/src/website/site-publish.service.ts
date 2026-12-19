import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { parseSitePackage, ProtocolError, type SitePackage } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import { parseKey } from '../common/idempotency';
import { asBody, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';
import { MediaStore } from '../gallery/media-store';
import { HubOutbox } from '../hub-link/hub-outbox.service';
import { LICENSING_CONFIG, type LicensingConfig } from '../licensing/licensing.config';
import { hubUnavailable, uploadMissing } from './blob-uploader';
import { SiteContentService } from './site-content.service';

export interface SiteVersions {
  /** The version the hub was last told to serve; null before the first publish. */
  live: number | null;
  /** Newest first. */
  versions: Array<{ version: number; publishedAt: string; publishedBy: string }>;
}

const hubNotPaired = () => new DomainError('hub_not_paired', 'Instalacija još nije uparena sa hubom. Uparite je u podešavanjima.', 409);
const versionNotFound = () => new DomainError('version_not_found', 'Ta verzija sajta ne postoji.', 404);

/** Every image hash a package names, once. */
export function packageHashes(pkg: SitePackage): string[] {
  return [...new Set(Object.values(pkg.photos).flatMap((p) => Object.values(p.sizes).filter((h): h is string => typeof h === 'string')))];
}

/**
 * Publishing the website to the hub (plan Task 11). A publish builds the
 * package of the current content, checks it with the protocol's own parser
 * (so the hub never gets one it must refuse), uploads the images the hub lacks
 * and only then, in one transaction, stores the version and queues site.publish.
 * A failed upload leaves nothing behind: no version, no message.
 */
@Injectable()
export class SitePublishService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LICENSING_CONFIG) private readonly config: LicensingConfig,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly content: SiteContentService,
    private readonly outbox: HubOutbox,
    private readonly media: MediaStore,
  ) {}

  async publish(body: unknown, actor: AuthUser): Promise<{ version: number }> {
    const key = parseKey(asBody(body));
    const propertyId = await this.property.id();
    const done = await this.byKey(this.db, propertyId, key);
    if (done !== null) return { version: done };

    const { rows: links } = await this.db.execute<{ hub_url: string; credential_enc: string }>(sql`
      SELECT hub_url, credential_enc FROM hub_link WHERE property_id = ${propertyId}`);
    if (!links[0]) throw hubNotPaired();

    let pkg: SitePackage;
    try {
      pkg = parseSitePackage(await this.content.buildPackage(), 'package');
    } catch (err) {
      // e.g. package.property.address: the legal profile has no address yet.
      if (err instanceof ProtocolError) throw validationFailed(err.field);
      throw err;
    }

    const box = this.config.secretBox;
    if (!box) throw new DomainError('licensing_not_configured', 'Licenciranje na serveru nije podešeno.', 503);
    let credential: string;
    try {
      credential = box.open(links[0].credential_enc);
    } catch {
      throw hubUnavailable();
    }
    await uploadMissing(links[0].hub_url, credential, packageHashes(pkg), (sha) => this.media.get(sha));

    return this.db.transaction(async (tx) => {
      // The settings row is the site's lock (site-content.service.ts): publishes queue on it.
      await tx.execute(sql`SELECT 1 FROM site_settings WHERE property_id = ${propertyId} FOR UPDATE`);
      const again = await this.byKey(tx, propertyId, key);
      if (again !== null) return { version: again };
      const { rows } = await tx.execute<{ version: number }>(sql`
        INSERT INTO site_version (property_id, version, package, idempotency_key, published_by)
        VALUES (${propertyId},
                (SELECT coalesce(max(version), 0) + 1 FROM site_version WHERE property_id = ${propertyId}),
                ${JSON.stringify(pkg)}::jsonb, ${key}, ${actor.id})
        RETURNING version`);
      const version = rows[0].version;
      await tx.execute(sql`UPDATE site_settings SET live_version = ${version} WHERE property_id = ${propertyId}`);
      await this.outbox.enqueue(tx, propertyId, { id: randomUUID(), type: 'site.publish', at: new Date().toISOString(), payload: { version, package: pkg } });
      await this.audit.record(tx, { propertyId, actorUserId: actor.id, action: 'site.published', entity: 'site_version', entityId: String(version), after: { version } });
      return { version };
    });
  }

  /** Serves an earlier version again: the hub already has its package and images. */
  async rollback(body: unknown, actor: AuthUser): Promise<{ version: number }> {
    const version = asBody(body).version;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw validationFailed('version');
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows: settings } = await tx.execute<{ live_version: number | null }>(sql`
        SELECT live_version FROM site_settings WHERE property_id = ${propertyId} FOR UPDATE`);
      const { rows } = await tx.execute(sql`SELECT 1 FROM site_version WHERE property_id = ${propertyId} AND version = ${version}`);
      if (!rows[0]) throw versionNotFound();
      if (settings[0]?.live_version === version) return { version };
      await tx.execute(sql`UPDATE site_settings SET live_version = ${version} WHERE property_id = ${propertyId}`);
      await this.outbox.enqueue(tx, propertyId, { id: randomUUID(), type: 'site.rollback', at: new Date().toISOString(), payload: { version } });
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'site.rolled_back',
        entity: 'site_version',
        entityId: String(version),
        before: { version: settings[0]?.live_version ?? null },
        after: { version },
      });
      return { version };
    });
  }

  async versions(): Promise<SiteVersions> {
    const propertyId = await this.property.id();
    const { rows: settings } = await this.db.execute<{ live_version: number | null }>(sql`
      SELECT live_version FROM site_settings WHERE property_id = ${propertyId}`);
    const { rows } = await this.db.execute<{ version: number; published_at: Date; name: string }>(sql`
      SELECT v.version, v.published_at, u.name
        FROM site_version v JOIN app_user u ON u.id = v.published_by
       WHERE v.property_id = ${propertyId}
       ORDER BY v.version DESC`);
    return {
      live: settings[0]?.live_version ?? null,
      versions: rows.map((r) => ({ version: r.version, publishedAt: new Date(r.published_at).toISOString(), publishedBy: r.name })),
    };
  }

  private async byKey(db: Pick<Db, 'execute'>, propertyId: string, key: string): Promise<number | null> {
    const { rows } = await db.execute<{ version: number }>(sql`
      SELECT version FROM site_version WHERE property_id = ${propertyId} AND idempotency_key = ${key}`);
    return rows[0]?.version ?? null;
  }
}
