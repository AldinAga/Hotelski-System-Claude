import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { asBody, isUniqueViolation, isUuid, requireOneOf, validationFailed, type Body } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { constraintOf } from '../folio/folio.service';
import { InventoryService } from '../inventory/inventory.service';
import { UnitBlocksService } from '../inventory/unit-blocks.service';
import { LICENSING_CONFIG, type LicensingConfig } from '../licensing/licensing.config';
import { ICAL_STALE_MS } from './ical.constants';
import { checkIcalUrlShape } from './safe-fetch';

export const ICAL_MODULE = 'hotel.channels';

export const ICAL_CHANNELS = ['airbnb', 'booking', 'expedia', 'vrbo', 'other'] as const;
export type IcalChannel = (typeof ICAL_CHANNELS)[number];
export type IcalDirection = 'import' | 'export';

/**
 * Export (the hub serves the calendar) arrives with Tasks 7 and 8: until then the schema has it, but
 * creating and rotating are refused (409 ical_export_unavailable) and an export feed is never "ok".
 */
export const ICAL_EXPORT_ENABLED: boolean = false;

/** A new export token: `token` is shown once (in the export URL), only `hash` (sha256, hex) is stored. */
export function newExportToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token + 'x', 'utf8').digest('hex');
  return { token, hash };
}

export type IcalFeedStatus =
  | 'never'
  | 'ok'
  | 'stale'
  | 'failing'
  | 'paused'
  | 'unit_inactive'
  | 'hub_not_paired'
  | 'export_unavailable';

export interface IcalFeedView {
  id: string;
  unitId: string;
  unitName: string;
  direction: IcalDirection;
  channel: IcalChannel;
  enabled: boolean;
  /** Only the host of the import URL; the URL itself is a secret and is never returned. */
  urlHost: string | null;
  status: IcalFeedStatus;
  /** Last pull that returned a usable body (200 or 304); the "stale since" mark of the UI. */
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastErrorCode: string | null;
  consecutiveErrors: number;
  warnings: string[];
  activeEvents: number;
  nextPullAt: string | null;
  tokenRotatedAt: string | null;
}

type FeedRow = {
  id: string;
  unit_id: string;
  unit_name: string;
  unit_active: boolean;
  direction: IcalDirection;
  channel: IcalChannel;
  enabled: boolean;
  url_host: string | null;
  last_ok_at: Date | string | null;
  last_attempt_at: Date | string | null;
  last_error_code: string | null;
  consecutive_errors: number;
  warnings: string[];
  active_events: number;
  next_pull_at: Date | string | null;
  token_rotated_at: Date | string | null;
  hub_paired: boolean;
};

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

/** Status of a feed (owner decision 20.12.2026: a feed without a usable pull for ICAL_STALE_MS is "stale"). Pure. */
export function feedStatus(
  r: Pick<FeedRow, 'direction' | 'enabled' | 'unit_active' | 'hub_paired' | 'consecutive_errors' | 'last_ok_at' | 'last_attempt_at'>,
  now: Date,
): IcalFeedStatus {
  if (!r.enabled) return 'paused';
  if (!r.unit_active) return 'unit_inactive';
  if (r.direction === 'export') {
    if (!ICAL_EXPORT_ENABLED) return 'export_unavailable';
    return r.hub_paired ? 'ok' : 'hub_not_paired';
  }
  if (r.last_ok_at === null && r.last_attempt_at === null) return 'never';
  if (r.consecutive_errors > 0) return 'failing';
  if (r.last_ok_at === null) return 'never';
  return now.getTime() - new Date(r.last_ok_at).getTime() > ICAL_STALE_MS ? 'stale' : 'ok';
}

/**
 * The URL as the owner typed it. webcal:// is what calendar apps and some channels show: it means https://.
 * Returns the URL to store, or the code of the shape check that refused it (never the URL).
 */
export function normalizeFeedUrl(raw: string): { url: string } | { error: string } {
  const trimmed = raw.trim().replace(/^webcal:\/\//i, 'https://');
  const error = checkIcalUrlShape(trimmed);
  return error === null ? { url: trimmed } : { error };
}

const feedNotFound = () => new DomainError('ical_feed_not_found', 'Feed ne postoji.', 404);
const unitNotFound = () => new DomainError('unit_not_found', 'Jedinica ne postoji.', 404);
const exportUnavailable = () =>
  new DomainError('ical_export_unavailable', 'Izvoz kalendara još nije dostupan.', 409);
const hubNotPaired = () =>
  new DomainError('hub_not_paired', 'Instalacija nije povezana sa hubom; izvoz kalendara nije moguć.', 409);

const FEED_SELECT = sql`
  SELECT f.id, f.unit_id, u.name AS unit_name, u.active AS unit_active, f.direction, f.channel, f.enabled, f.url_host,
         f.last_ok_at, f.last_attempt_at, f.last_error_code, f.consecutive_errors, f.warnings,
         (SELECT count(*)::int FROM ical_event e WHERE e.property_id = f.property_id AND e.feed_id = f.id) AS active_events,
         f.next_pull_at, f.token_rotated_at,
         EXISTS (SELECT 1 FROM hub_link h WHERE h.property_id = f.property_id) AS hub_paired
    FROM ical_feed f
    JOIN unit u ON u.id = f.unit_id AND u.property_id = f.property_id`;

function exportUrl(publicBaseUrl: string, token: string): string {
  return `${publicBaseUrl.replace(/\/+$/, '')}/api/hub/v1/ical/${token}.ics`;
}

/**
 * iCal feeds (phase 4i, Task 4): the list, and the owner's changes to it.
 *
 * The import URL is a secret: it is sealed (SecretBox) and only its host is kept for display. It never
 * reaches a log, the audit log, a response or an error message; audit rows carry the host, the channel and
 * the unit. The export token is made here, shown once, and only its sha256 is stored. Pulling and
 * reconciling the calendar are Task 5; the hub messages for export are Task 7.
 */
@Injectable()
export class IcalFeedsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(LICENSING_CONFIG) private readonly config: LicensingConfig,
    private readonly property: PropertyContext,
    private readonly audit: AuditService,
    private readonly inventory: InventoryService,
    private readonly blocks: UnitBlocksService,
  ) {}

  async list(): Promise<IcalFeedView[]> {
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<FeedRow>(sql`
      ${FEED_SELECT} WHERE f.property_id = ${propertyId} ORDER BY u.name, f.direction, f.channel`);
    return rows.map((r) => this.view(r));
  }

  /** `{ unitId, direction, channel, url? }`: url is required for import and refused for export. */
  async create(actor: AuthUser, raw: unknown): Promise<{ feed: IcalFeedView; exportUrl?: string }> {
    const b = asBody(raw);
    const unitId = b.unitId;
    if (typeof unitId !== 'string' || !isUuid(unitId)) throw validationFailed('unitId');
    const direction = requireOneOf(b, 'direction', ['import', 'export'] as const);
    const channel = requireOneOf(b, 'channel', ICAL_CHANNELS);
    if (direction === 'export' && !ICAL_EXPORT_ENABLED) throw exportUnavailable();
    let url: string | null = null;
    if (direction === 'import') url = this.urlOf(b);
    else if (b.url !== undefined && b.url !== null) throw validationFailed('url', 'Izvoz nema adresu za uvoz.');
    let sealed: string | null = null;
    let urlHost: string | null = null;
    if (url !== null) {
      urlHost = new URL(url).hostname;
      sealed = this.seal(url);
    }
    const propertyId = await this.property.id();
    const now = this.clock();
    const minted = direction === 'export' ? newExportToken() : null;
    const token = minted === null ? null : minted.token;
    const tokenHash = minted === null ? null : minted.hash;

    try {
      return await this.db.transaction(async (tx) => {
        const { rows: u } = await tx.execute<{ active: boolean }>(
          sql`SELECT active FROM unit WHERE id = ${unitId} AND property_id = ${propertyId} FOR UPDATE`,
        );
        if (!u[0]) throw unitNotFound();
        if (!u[0].active) throw new DomainError('unit_inactive', 'Jedinica je isključena.', 409);
        let publicBase: string | null = null;
        if (direction === 'export') {
          const { rows: link } = await tx.execute<{ public_base_url: string }>(
            sql`SELECT public_base_url FROM hub_link WHERE property_id = ${propertyId}`,
          );
          if (!link[0]) throw hubNotPaired();
          publicBase = link[0].public_base_url;
        }
        const nowIso = now.toISOString();
        const { rows } = await tx.execute<{ id: string }>(sql`
          INSERT INTO ical_feed (property_id, unit_id, direction, channel, url_enc, url_host, token_hash,
                                 token_rotated_at, next_pull_at, created_at, updated_at)
          VALUES (${propertyId}, ${unitId}, ${direction}, ${channel}, ${sealed}, ${urlHost}, ${tokenHash},
                  ${tokenHash === null ? null : nowIso}::timestamptz,
                  ${direction === 'import' ? nowIso : null}::timestamptz, ${nowIso}::timestamptz, ${nowIso}::timestamptz)
          RETURNING id`);
        const id = rows[0].id;
        // Never the URL or the token: the audit log is readable by managers.
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'ical.feed_create',
          entity: 'ical_feed',
          entityId: id,
          after: { unitId, direction, channel, urlHost },
        });
        const feed = await this.one(tx, propertyId, id, now);
        return token !== null && publicBase !== null ? { feed, exportUrl: exportUrl(publicBase, token) } : { feed };
      });
    } catch (err) {
      if (isUniqueViolation(err) && constraintOf(err) === 'ical_feed_unit_dir_channel') {
        throw new DomainError('ical_feed_exists', 'Za ovu jedinicu i kanal već postoji feed.', 409);
      }
      throw err;
    }
  }

  /**
   * `{ enabled?, url? }`. A new URL keeps the events (the release rule of Task 2 applies to the new source
   * too) but forgets the old source's etag and errors, and is pulled at once. Disabling stops the pulls;
   * the blocks stay.
   */
  async update(actor: AuthUser, id: string, raw: unknown): Promise<IcalFeedView> {
    if (!isUuid(id)) throw feedNotFound();
    const b = asBody(raw);
    let enabled: boolean | undefined;
    if (b.enabled !== undefined) {
      if (typeof b.enabled !== 'boolean') throw validationFailed('enabled');
      enabled = b.enabled;
    }
    const url = b.url === undefined ? undefined : this.urlOf(b);
    if (enabled === undefined && url === undefined) throw validationFailed('enabled', 'Nema izmena.');
    const sealed = url === undefined ? null : this.seal(url);
    const urlHost = url === undefined ? null : new URL(url).hostname;
    const propertyId = await this.property.id();
    const now = this.clock();
    const nowIso = now.toISOString();

    return this.db.transaction(async (tx) => {
      const before = await this.lock(tx, propertyId, id);
      if (url !== undefined && before.direction !== 'import') throw validationFailed('url', 'Izvoz nema adresu za uvoz.');
      const nextEnabled = enabled ?? before.enabled;
      // A pull is due at once for a new URL and for the switch from off to on; on an already enabled feed
      // enabled:true changes nothing.
      const duePull = before.direction === 'import' && nextEnabled && (url !== undefined || (enabled === true && !before.enabled));
      if (url !== undefined) {
        // A new source starts clean: what the old one counted (empty pulls, missed events, a dirty body)
        // must not release nights on the first pull of the new one.
        await tx.execute(sql`
          UPDATE ical_feed SET url_enc = ${sealed}, url_host = ${urlHost}, etag = NULL, last_modified = NULL,
                 consecutive_errors = 0, last_error_code = NULL,
                 empty_streak = 0, first_empty_at = NULL, last_body_clean = true
           WHERE property_id = ${propertyId} AND id = ${id}`);
        await tx.execute(sql`
          UPDATE ical_event SET missing_count = 0, first_missing_at = NULL
           WHERE property_id = ${propertyId} AND feed_id = ${id}`);
      }
      await tx.execute(sql`
        UPDATE ical_feed SET enabled = ${nextEnabled}, updated_at = ${nowIso}::timestamptz,
               next_pull_at = ${before.direction === 'import' ? (!nextEnabled ? null : duePull ? nowIso : before.next_pull_at) : null}::timestamptz
         WHERE property_id = ${propertyId} AND id = ${id}`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'ical.feed_update',
        entity: 'ical_feed',
        entityId: id,
        before: { unitId: before.unit_id, channel: before.channel, enabled: before.enabled, urlHost: before.url_host },
        after: {
          unitId: before.unit_id,
          channel: before.channel,
          enabled: nextEnabled,
          urlHost: urlHost ?? before.url_host,
        },
      });
      return this.one(tx, propertyId, id, now);
    });
  }

  /**
   * Deleting an import is a deliberate release: its events go, and so do the nights only this channel held,
   * in the same transaction (UnitBlocksService.removeInTx; blocks that already ended stay as history).
   * A block shared with another channel stays, without this one in its link.
   */
  async remove(actor: AuthUser, id: string): Promise<void> {
    if (!isUuid(id)) throw feedNotFound();
    const propertyId = await this.property.id();
    // The unit of a feed never changes, so it can be read before the locks. Lock order (InventoryService):
    // the unit row, then the feed row, then (inside removeInTx) the scope locks and inventory_day. Two feeds
    // of one unit are deleted one after the other: the second decides on the links the first left.
    const { rows: pre } = await this.db.execute<{ unit_id: string }>(
      sql`SELECT unit_id FROM ical_feed WHERE property_id = ${propertyId} AND id = ${id}`,
    );
    if (!pre[0]) throw feedNotFound();
    const unitId = pre[0].unit_id;
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM unit WHERE id = ${unitId} AND property_id = ${propertyId} FOR UPDATE`);
      const f = await this.lock(tx, propertyId, id);
      if (f.direction === 'import') await this.releaseChannel(tx, actor, propertyId, f.unit_id, f.channel);
      await tx.execute(sql`DELETE FROM ical_feed WHERE property_id = ${propertyId} AND id = ${id}`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'ical.feed_delete',
        entity: 'ical_feed',
        entityId: id,
        before: { unitId: f.unit_id, direction: f.direction, channel: f.channel, urlHost: f.url_host },
      });
    });
  }

  /** A new export token: the hash replaces the old one (the old link stops working), the URL is shown once. */
  async rotate(actor: AuthUser, id: string): Promise<{ feed: IcalFeedView; exportUrl: string }> {
    if (!ICAL_EXPORT_ENABLED) throw exportUnavailable();
    if (!isUuid(id)) throw feedNotFound();
    const propertyId = await this.property.id();
    const now = this.clock();
    const { token, hash: tokenHash } = newExportToken();
    return this.db.transaction(async (tx) => {
      const f = await this.lock(tx, propertyId, id);
      if (f.direction !== 'export') throw new DomainError('ical_feed_not_export', 'Samo feed za izvoz ima token.', 409);
      const { rows: link } = await tx.execute<{ public_base_url: string }>(
        sql`SELECT public_base_url FROM hub_link WHERE property_id = ${propertyId}`,
      );
      if (!link[0]) throw hubNotPaired();
      await tx.execute(sql`
        UPDATE ical_feed SET token_hash = ${tokenHash}, token_rotated_at = ${now.toISOString()}::timestamptz,
               updated_at = ${now.toISOString()}::timestamptz
         WHERE property_id = ${propertyId} AND id = ${id}`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'ical.token_rotate',
        entity: 'ical_feed',
        entityId: id,
        after: { unitId: f.unit_id, channel: f.channel },
      });
      return { feed: await this.one(tx, propertyId, id, now), exportUrl: exportUrl(link[0].public_base_url, token) };
    });
  }

  private view(r: FeedRow, now: Date = this.clock()): IcalFeedView {
    return {
      id: r.id,
      unitId: r.unit_id,
      unitName: r.unit_name,
      direction: r.direction,
      channel: r.channel,
      enabled: r.enabled,
      urlHost: r.url_host,
      status: feedStatus(r, now),
      lastSuccessAt: iso(r.last_ok_at),
      lastAttemptAt: iso(r.last_attempt_at),
      lastErrorCode: r.last_error_code,
      consecutiveErrors: r.consecutive_errors,
      warnings: r.warnings,
      activeEvents: r.active_events,
      nextPullAt: iso(r.next_pull_at),
      tokenRotatedAt: iso(r.token_rotated_at),
    };
  }

  private async one(tx: Tx, propertyId: string, id: string, now: Date): Promise<IcalFeedView> {
    const { rows } = await tx.execute<FeedRow>(sql`${FEED_SELECT} WHERE f.property_id = ${propertyId} AND f.id = ${id}`);
    return this.view(rows[0], now);
  }

  /** The feed row, locked, with the fields the callers need. Never the sealed URL. */
  private async lock(tx: Tx, propertyId: string, id: string) {
    const { rows } = await tx.execute<{
      unit_id: string;
      direction: IcalDirection;
      channel: IcalChannel;
      enabled: boolean;
      url_host: string | null;
      next_pull_at: Date | string | null;
    }>(sql`
      SELECT unit_id, direction, channel, enabled, url_host, next_pull_at FROM ical_feed
       WHERE property_id = ${propertyId} AND id = ${id} FOR UPDATE`);
    if (!rows[0]) throw feedNotFound();
    return rows[0];
  }

  /** The URL of the body, normalised and shape-checked (no DNS: that is checked at every pull). */
  private urlOf(b: Body): string {
    const v = b.url;
    if (typeof v !== 'string') throw validationFailed('url');
    const checked = normalizeFeedUrl(v);
    if ('error' in checked) {
      // The code names the rule that failed; the message never repeats the URL.
      throw new DomainError('validation_failed', 'Adresa kalendara nije ispravna (potreban je https bez korisnika i porta).', 422, {
        field: 'url',
        reason: checked.error,
      });
    }
    return checked.url;
  }

  private seal(url: string): string {
    const box = this.config.secretBox;
    if (!box) throw new DomainError('licensing_not_configured', 'Licenciranje na serveru nije podešeno.', 503);
    return box.seal(url);
  }

  /** Gives back the nights of this channel's blocks: removes blocks it alone held, drops it from shared ones. */
  private async releaseChannel(tx: Tx, actor: AuthUser, propertyId: string, unitId: string, channel: IcalChannel): Promise<void> {
    const today = await this.inventory.today(tx, propertyId);
    const { rows } = await tx.execute<{ block_id: string; channels: string[] }>(sql`
      SELECT l.block_id, l.channels
        FROM ical_block_link l
        JOIN unit_block b ON b.property_id = l.property_id AND b.id = l.block_id
       WHERE l.property_id = ${propertyId} AND b.unit_id = ${unitId} AND ${channel} = ANY (l.channels)
         AND upper(b.period) > ${today}::date
       ORDER BY lower(b.period)
         FOR UPDATE OF l`);
    for (const l of rows) {
      if (l.channels.length === 1) {
        await this.blocks.removeInTx(tx, { kind: 'user', user: actor }, propertyId, unitId, l.block_id);
      } else {
        await tx.execute(sql`
          UPDATE ical_block_link SET channels = array_remove(channels, ${channel})
           WHERE property_id = ${propertyId} AND block_id = ${l.block_id}`);
      }
    }
  }
}
