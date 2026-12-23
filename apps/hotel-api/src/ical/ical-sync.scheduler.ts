import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { createAccessResolver } from '@platform/licensing';
import { sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { isUuid } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { InventoryService } from '../inventory/inventory.service';
import { LicenceService } from '../licensing/licence.service';
import { LICENSING_CONFIG, type LicensingConfig } from '../licensing/licensing.config';
import { SAFE_MODE_ALLOWED } from '../licensing/safe-mode';
import { ICAL_MODULE, IcalFeedsService, type IcalFeedView } from './ical-feeds.service';
import { parseIcal, type IcalEvent } from './ical-parse';
import { IcalReconciler, pgArray, relinkConverted } from './ical-reconciler';
import { applyPull, type FeedCounters, type PullOutcome, type StoredEvent } from './ical-release';
import {
  ICAL_BACKOFF_MINUTES,
  ICAL_PULL_MINUTES,
  ICAL_REFRESH_MIN_SECONDS,
  ICAL_TICK_MS,
} from './ical.constants';
import { safeGetIcal, type LookupAll, type SafeGetResult } from './safe-fetch';

/** How long a claimed feed stays claimed (a pull is at most ICAL_TIMEOUT_MS). */
export const ICAL_LEASE_MS = 2 * 60_000;
/** Import feeds claimed and pulled together (each pull is bounded by ICAL_TIMEOUT_MS, so is its batch). */
export const ICAL_PULL_BATCH = 3;
/** No new batch starts after this much of a tick; the rest is due again at the next tick (a batch can still run ICAL_TIMEOUT_MS). */
export const ICAL_TICK_BUDGET_MS = 30_000;
/** Most feeds pulled in one tick: a backlog of many feeds clears in a few ticks, not one per minute per two feeds. */
export const ICAL_MAX_PULLS_PER_TICK = 30;
const RETRY_AFTER_MAX_SECONDS = 24 * 3600;

export type IcalTickResult = { pulled: number; reconciled: number; exported: number };

/**
 * The network side of a pull. A provider so that tests replace the resolver and the transport
 * (deps) and every pull still goes through safeGetIcal with its address checks.
 */
@Injectable()
export class IcalFetcher {
  deps: { lookup?: LookupAll; request?: typeof import('node:https').request } = {};

  get(url: string, cond: { etag: string | null; lastModified: string | null }): Promise<SafeGetResult> {
    return safeGetIcal(url, cond, this.deps);
  }
}

type Leased = { id: string; unit_id: string; url_enc: string; etag: string | null; last_modified: string | null };

type Classified =
  | { kind: 'failed'; code: string; retryAfterSeconds?: number }
  | { kind: 'not_modified' }
  | { kind: 'body'; events: IcalEvent[]; clean: boolean; warnings: string[]; etag: string | null; lastModified: string | null };

type LockedFeed = {
  url_enc: string | null;
  enabled: boolean;
  consecutive_errors: number;
  empty_streak: number;
  first_empty_at: Date | string | null;
  last_body_clean: boolean;
  etag: string | null;
  last_modified: string | null;
  warnings: string[];
};

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());
const nullable = (xs: Array<string | null>): string[] => xs.map((x) => (x === null ? 'NULL' : x));

const feedNotFound = () => new DomainError('ical_feed_not_found', 'Feed ne postoji.', 404);

/**
 * The iCal sync job (phase 4i, Task 5). Every ICAL_TICK_MS: (1) the licence (hotel.channels,
 * ical.refresh) must allow it (owner decision 3, 20.12.2026: an
 * expired licence stops every pull, the manual refresh too; the blocks stay); (2) due import feeds of active units are claimed (lease) in batches of ICAL_PULL_BATCH
 * until the tick's budget or ICAL_MAX_PULLS_PER_TICK, pulled outside any transaction and applied in one short transaction
 * (release rule, events, counters, IcalReconciler); (3) units whose stays or manual blocks changed
 * are reconciled; (4) export is Task 7. Only start-services.ts starts it; tests call runOnce.
 *
 * The import URL is opened from its SecretBox seal only for the request and never reaches a log, an
 * error or the database in clear; logs carry the feed id, a code and a count.
 */
@Injectable()
export class IcalSyncScheduler implements OnModuleDestroy {
  private readonly log = new Logger('IcalSyncScheduler');
  private readonly resolve = createAccessResolver({ safeModeAllowed: SAFE_MODE_ALLOWED });
  private timer: NodeJS.Timeout | null = null;
  /** The tick in flight: an overlapping call joins it. Feeds are claimed by lease, so other callers cannot pull twice. */
  private running: Promise<IcalTickResult> | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(LICENSING_CONFIG) private readonly config: LicensingConfig,
    private readonly property: PropertyContext,
    private readonly licence: LicenceService,
    private readonly inventory: InventoryService,
    private readonly reconciler: IcalReconciler,
    private readonly feeds: IcalFeedsService,
    private readonly fetcher: IcalFetcher,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.runOnce().catch((err: unknown) => this.log.error(`ical tick failed (${err instanceof Error ? err.name : 'error'})`));
    }, ICAL_TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  onModuleDestroy(): void {
    this.stop();
  }

  runOnce(now: Date = this.clock()): Promise<IcalTickResult> {
    if (!this.running) {
      this.running = this.run(now).finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  /**
   * POST /ical/feeds/:id/refresh: the same pull now. 404 for an unknown or export feed, 409
   * ical_feed_paused, 409 ical_pull_in_progress while a lease holds it, 429 ical_refresh_too_soon
   * within ICAL_REFRESH_MIN_SECONDS of the last attempt. 403 licence_expired_refresh when the licence
   * does not allow ical.refresh (expired in safe mode or hard lock, no hotel.channels, not activated):
   * owner decision 20.12.2026, an expired licence stops every pull, the manual one too, and the blocks
   * stay. The route's guard refuses first (ical.refresh is not in SAFE_MODE_ALLOWED); this check is
   * for any other caller of the service.
   */
  async refreshNow(feedId: string): Promise<IcalFeedView> {
    if (!this.pullsAllowed()) {
      throw new DomainError(
        'licence_expired_refresh',
        'Licenca je istekla ili iCal modul nije u licenci; osvežavanje nije moguće. Postojeće blokade ostaju.',
        403,
      );
    }
    if (!isUuid(feedId)) throw feedNotFound();
    const propertyId = await this.property.id();
    const now = this.clock();
    const leased = await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<
        Leased & {
          direction: string;
          enabled: boolean;
          lease_until: Date | string | null;
          last_attempt_at: Date | string | null;
          next_pull_at: Date | string | null;
          consecutive_errors: number;
        }
      >(sql`
        SELECT id, unit_id, url_enc, etag, last_modified, direction, enabled, lease_until, last_attempt_at,
               next_pull_at, consecutive_errors
          FROM ical_feed WHERE property_id = ${propertyId} AND id = ${feedId} FOR UPDATE`);
      const f = rows[0];
      if (!f || f.direction !== 'import') throw feedNotFound();
      if (!f.enabled) throw new DomainError('ical_feed_paused', 'Feed je pauziran.', 409);
      if (f.lease_until !== null && new Date(f.lease_until).getTime() > now.getTime()) {
        throw new DomainError('ical_pull_in_progress', 'Povlačenje ovog feed-a je u toku.', 409);
      }
      if (f.last_attempt_at !== null) {
        let wait = ICAL_REFRESH_MIN_SECONDS - Math.floor((now.getTime() - new Date(f.last_attempt_at).getTime()) / 1000);
        // After an error the backoff (or the channel's Retry-After) holds for the manual refresh too.
        if (f.consecutive_errors > 0 && f.next_pull_at !== null) {
          wait = Math.max(wait, Math.ceil((new Date(f.next_pull_at).getTime() - now.getTime()) / 1000));
        }
        if (wait > 0) {
          throw new DomainError('ical_refresh_too_soon', 'Feed je upravo osvežen; pokušajte ponovo za kratko vreme.', 429, {
            retryAfterSeconds: wait,
          });
        }
      }
      await tx.execute(sql`
        UPDATE ical_feed SET lease_until = ${new Date(now.getTime() + ICAL_LEASE_MS).toISOString()}::timestamptz
         WHERE property_id = ${propertyId} AND id = ${feedId}`);
      return { id: f.id, unit_id: f.unit_id, url_enc: f.url_enc, etag: f.etag, last_modified: f.last_modified };
    });
    await this.pullOne(propertyId, leased, now);
    const view = (await this.feeds.list()).find((v) => v.id === feedId);
    if (!view) throw feedNotFound(); // deleted while it was pulled
    return view;
  }

  /** Whether the licence allows pulling at all: the same resolver as the route guard, for the job and the manual refresh. */
  private pullsAllowed(): boolean {
    // A revoked installation still evaluates VALID (the signed licence is untouched), so the guard's rule is not enough.
    if (this.licence.isRevoked()) return false;
    const evaluation = this.licence.evaluation();
    const decision = evaluation ? this.resolve(evaluation, { module: ICAL_MODULE, action: 'ical.refresh' }) : null;
    return decision !== null && decision.allowed;
  }

  private async run(now: Date): Promise<IcalTickResult> {
    const result: IcalTickResult = { pulled: 0, reconciled: 0, exported: 0 };
    // Owner decision 3: an expired licence (safe mode, hard lock) or a missing hotel.channels stops the job; the blocks stay.
    if (!this.pullsAllowed()) return result;
    let propertyId: string;
    try {
      propertyId = await this.property.id();
    } catch (err) {
      if (err instanceof DomainError) return result; // property_missing: setup not finished
      throw err;
    }

    const nowIso = now.toISOString();
    const started = Date.now(); // the wall clock: the tick's budget is real time, not the licence clock
    const done = new Set<string>();
    const claimed: string[] = []; // a feed is pulled once per tick, even when its lease was released unchanged (URL changed during the pull)
    while (result.pulled < ICAL_MAX_PULLS_PER_TICK && Date.now() - started < ICAL_TICK_BUDGET_MS) {
      const take = Math.min(ICAL_PULL_BATCH, ICAL_MAX_PULLS_PER_TICK - result.pulled);
      const { rows: due } = await this.db.execute<Leased>(sql`
        UPDATE ical_feed f SET lease_until = ${new Date(now.getTime() + ICAL_LEASE_MS).toISOString()}::timestamptz
         WHERE f.property_id = ${propertyId} AND f.id IN (
           SELECT id FROM ical_feed
            WHERE property_id = ${propertyId} AND direction = 'import' AND enabled
              AND next_pull_at <= ${nowIso}::timestamptz
              AND (lease_until IS NULL OR lease_until <= ${nowIso}::timestamptz)
              AND id <> ALL(${pgArray(claimed)}::uuid[])
              AND unit_id IN (SELECT id FROM unit WHERE property_id = ${propertyId} AND active)
            ORDER BY next_pull_at, id
            LIMIT ${take}
              FOR UPDATE SKIP LOCKED)
        RETURNING f.id, f.unit_id, f.url_enc, f.etag, f.last_modified`);
      if (due.length === 0) break;
      // pullOne never throws: a failed feed is recorded and backs off, so it is not due again in this tick.
      await Promise.all(due.map((feed) => this.pullOne(propertyId, feed, now)));
      for (const feed of due) {
        done.add(feed.unit_id);
        claimed.push(feed.id);
      }
      result.pulled += due.length;
    }
    // A stay cancelled or a manual block removed: the night closes at this tick, not at the next pull.
    const { rows: units } = await this.db.execute<{ unit_id: string }>(sql`
      SELECT DISTINCT unit_id FROM ical_feed WHERE property_id = ${propertyId} AND direction = 'import' ORDER BY unit_id`);
    for (const { unit_id: unitId } of units) {
      if (done.has(unitId)) continue;
      try {
        if (!(await this.db.transaction((tx) => this.reconciler.needsReconcile(tx, propertyId, unitId)))) continue;
        const r = await this.db.transaction((tx) => this.reconciler.reconcileUnit(tx, propertyId, unitId));
        if (r.changed) result.reconciled++;
      } catch (err) {
        this.log.error(`ical unit ${unitId}: reconcile_failed (${codeOf(err)})`);
      }
    }
    return result;
  }

  /** One claimed feed: request outside any transaction, then one transaction that applies it. */
  private async pullOne(propertyId: string, feed: Leased, now: Date): Promise<void> {
    let c: Classified;
    try {
      c = await this.fetchAndParse(propertyId, feed);
    } catch (err) {
      c = { kind: 'failed', code: 'pull_failed' };
      this.log.error(`ical feed ${feed.id}: pull_failed (${codeOf(err)})`);
    }
    try {
      const n = await this.apply(propertyId, feed, c, now);
      if (c.kind === 'failed') this.log.warn(`ical feed ${feed.id}: ${c.code}`);
      else this.log.log(`ical feed ${feed.id}: ${c.kind === 'body' ? 'ok' : 'not_modified'}, ${n} events`);
    } catch (err) {
      this.log.error(`ical feed ${feed.id}: apply_failed (${codeOf(err)})`);
      // The pull counts as an error, in its own small transaction, so the feed backs off instead of
      // being pulled again at every tick.
      await this.recordFailure(propertyId, feed.id, 'apply_failed', undefined, now).catch(() => undefined);
    }
  }

  private async fetchAndParse(propertyId: string, feed: Leased): Promise<Classified> {
    const url = this.open(feed.url_enc);
    if (url === null) return { kind: 'failed', code: 'secret_unavailable' };
    const res = await this.fetcher.get(url, { etag: feed.etag, lastModified: feed.last_modified });
    if (!res.ok) return { kind: 'failed', code: res.error, retryAfterSeconds: res.retryAfterSeconds };
    if (res.status === 304) {
      // 304 without a conditional request is not "the same body": nothing to compare it with.
      if (feed.etag === null && feed.last_modified === null) return { kind: 'failed', code: 'http_status' };
      return { kind: 'not_modified' };
    }
    const { rows } = await this.db.execute<{ timezone: string }>(sql`SELECT timezone FROM property WHERE id = ${propertyId}`);
    const parsed = parseIcal(res.body, { timezone: rows[0].timezone });
    if (!parsed.ok) return { kind: 'failed', code: parsed.error };
    return {
      kind: 'body',
      events: parsed.events,
      clean: !parsed.warnings.includes('bad_event_skipped'),
      warnings: [...parsed.warnings].sort(),
      etag: res.etag,
      lastModified: res.lastModified,
    };
  }

  /** The URL in clear, or null when it cannot be opened (no key, a changed key): never an exception text. */
  private open(sealed: string): string | null {
    try {
      return this.config.secretBox?.open(sealed) ?? null;
    } catch {
      return null;
    }
  }

  /** Returns the number of events the feed holds after the pull. */
  private async apply(propertyId: string, feed: Leased, c: Classified, now: Date): Promise<number> {
    const nowIso = now.toISOString();
    return this.db.transaction(async (tx) => {
      // Lock order: the unit row, then the feed row (the reconciler then takes the unit's feeds, scope and days).
      await tx.execute(sql`SELECT 1 FROM unit WHERE id = ${feed.unit_id} AND property_id = ${propertyId} FOR UPDATE`);
      const { rows } = await tx.execute<LockedFeed>(sql`
        SELECT url_enc, enabled, consecutive_errors, empty_streak, first_empty_at, last_body_clean, etag, last_modified, warnings
          FROM ical_feed WHERE property_id = ${propertyId} AND id = ${feed.id} FOR UPDATE`);
      const f = rows[0];
      if (!f) return 0; // deleted during the pull
      if (!f.enabled) {
        // Paused during the pull: the body is dropped, nothing is applied and next_pull_at is left as the pause found it.
        await tx.execute(sql`UPDATE ical_feed SET lease_until = NULL WHERE property_id = ${propertyId} AND id = ${feed.id}`);
        return 0;
      }
      if (f.url_enc !== feed.url_enc) {
        // A new URL arrived during the pull: this body belongs to the old source. Pulled again at once.
        await tx.execute(sql`UPDATE ical_feed SET lease_until = NULL WHERE property_id = ${propertyId} AND id = ${feed.id}`);
        return 0;
      }
      if (c.kind === 'failed') {
        await this.failureUpdate(tx, propertyId, feed.id, f.consecutive_errors, c.code, c.retryAfterSeconds, now);
        return 0;
      }

      const today = await this.inventory.today(tx, propertyId);
      const { rows: stored } = await tx.execute<{
        key: string;
        from: string;
        to: string;
        in_last_body: boolean;
        missing_count: number;
        first_missing_at: Date | string | null;
      }>(sql`
        SELECT key, night_from::text AS "from", night_to::text AS "to", in_last_body, missing_count, first_missing_at
          FROM ical_event WHERE property_id = ${propertyId} AND feed_id = ${feed.id}`);
      const prev: StoredEvent[] = stored.map((e) => ({
        key: e.key,
        from: e.from,
        to: e.to,
        inLastBody: e.in_last_body,
        missingCount: e.missing_count,
        firstMissingAt: iso(e.first_missing_at),
      }));
      const counters: FeedCounters = {
        emptyStreak: f.empty_streak,
        firstEmptyAt: iso(f.first_empty_at),
        lastBodyClean: f.last_body_clean,
      };
      const outcome: PullOutcome = c.kind === 'not_modified' ? { kind: 'not_modified' } : { kind: 'body', events: c.events, clean: c.clean };
      const r = applyPull(prev, counters, outcome, now, today);

      // A released event converted into a live reservation (Task 6): the reservation is never cancelled
      // by a channel (R10); the front desk sees "Otkazano na kanalu?" until it resolves the conflict.
      // Only released keys: an event that simply ended drops out of next without one.
      if (r.released.length > 0) {
        await tx.execute(sql`
          INSERT INTO ical_conflict (property_id, unit_id, feed_id, night_from, night_to, kind, reservation_id, detected_at)
          SELECT e.property_id, ${feed.unit_id}, e.feed_id, e.night_from, e.night_to, 'cancelled_on_channel', e.reservation_id,
                 ${nowIso}::timestamptz
            FROM ical_event e
            JOIN reservation res ON res.property_id = e.property_id AND res.id = e.reservation_id
           WHERE e.property_id = ${propertyId} AND e.feed_id = ${feed.id}
             AND e.key = ANY(${pgArray(r.released)}::text[]) AND res.status = 'confirmed'
          ON CONFLICT DO NOTHING`);
      }
      // Upsert, never delete and insert: reservation_id (Task 6) and first_seen_at stay on the row.
      await tx.execute(sql`
        DELETE FROM ical_event
         WHERE property_id = ${propertyId} AND feed_id = ${feed.id}
           AND NOT (key = ANY(${pgArray(r.next.map((e) => e.key))}::text[]))`);
      if (r.next.length > 0) {
        await tx.execute(sql`
          INSERT INTO ical_event (property_id, feed_id, key, night_from, night_to, in_last_body, missing_count, first_missing_at,
                                  first_seen_at, last_seen_at)
          SELECT ${propertyId}::uuid, ${feed.id}::uuid, x.k, x.f::date, x.t::date, x.b, x.m, x.fm, ${nowIso}::timestamptz, ${nowIso}::timestamptz
            FROM unnest(${pgArray(r.next.map((e) => e.key))}::text[], ${pgArray(r.next.map((e) => e.from))}::text[],
                        ${pgArray(r.next.map((e) => e.to))}::text[], ${pgArray(r.next.map((e) => (e.inLastBody ? 't' : 'f')))}::boolean[],
                        ${pgArray(r.next.map((e) => String(e.missingCount)))}::int[],
                        ${pgArray(nullable(r.next.map((e) => e.firstMissingAt)))}::timestamptz[]) AS x(k, f, t, b, m, fm)
          ON CONFLICT (property_id, feed_id, key) DO UPDATE SET
            night_from = EXCLUDED.night_from, night_to = EXCLUDED.night_to, in_last_body = EXCLUDED.in_last_body,
            missing_count = EXCLUDED.missing_count, first_missing_at = EXCLUDED.first_missing_at,
            last_seen_at = CASE WHEN EXCLUDED.in_last_body THEN EXCLUDED.last_seen_at ELSE ical_event.last_seen_at END`);
      }

      // RRULE we do not expand (R9): the first occurrence is blocked as before, the front desk also gets an open
      // rrule_ignored conflict per event, closed here when the RRULE, the event or its nights are gone. A 304 is the
      // same body, so it only closes the ones that ended. Not a reconciler kind: it never touches blocks.
      const nextKeys = new Set(r.next.map((e) => e.key));
      const recurring = c.kind === 'body' ? c.events.filter((e) => e.recurring === true && !e.cancelled && nextKeys.has(e.key)) : [];
      const recFrom = pgArray(recurring.map((e) => e.from));
      const recTo = pgArray(recurring.map((e) => e.to));
      await tx.execute(sql`
        UPDATE ical_conflict SET resolved_at = ${nowIso}::timestamptz
         WHERE property_id = ${propertyId} AND feed_id = ${feed.id} AND kind = 'rrule_ignored' AND resolved_at IS NULL
           AND (night_to <= ${today}::date
                OR (${c.kind === 'body'}::boolean AND (night_from, night_to) NOT IN (
                      SELECT x.f::date, x.t::date FROM unnest(${recFrom}::text[], ${recTo}::text[]) AS x(f, t))))`);
      if (recurring.length > 0) {
        await tx.execute(sql`
          INSERT INTO ical_conflict (property_id, unit_id, feed_id, night_from, night_to, kind, detected_at)
          SELECT ${propertyId}::uuid, ${feed.unit_id}::uuid, ${feed.id}::uuid, x.f::date, x.t::date, 'rrule_ignored', ${nowIso}::timestamptz
            FROM unnest(${recFrom}::text[], ${recTo}::text[]) AS x(f, t)
          ON CONFLICT DO NOTHING`);
      }

      // The validators of a body are kept only with a clean, applied body: a login page or a body with
      // a skipped event must not earn an endless 304.
      const body = c.kind === 'body';
      let etag = f.etag;
      let lastModified = f.last_modified;
      let warnings = f.warnings;
      if (c.kind === 'body') {
        etag = c.clean ? c.etag : null;
        lastModified = c.clean ? c.lastModified : null;
        warnings = c.warnings;
      }
      await tx.execute(sql`
        UPDATE ical_feed SET
          last_ok_at = ${nowIso}::timestamptz, last_attempt_at = ${nowIso}::timestamptz,
          last_outcome = ${body ? 'ok' : 'not_modified'}, last_error_code = NULL, consecutive_errors = 0,
          warnings = ${pgArray(warnings)}::text[],
          empty_streak = ${r.counters.emptyStreak}, first_empty_at = ${r.counters.firstEmptyAt}::timestamptz,
          last_body_clean = ${r.counters.lastBodyClean},
          etag = ${etag}, last_modified = ${lastModified},
          next_pull_at = ${new Date(now.getTime() + ICAL_PULL_MINUTES * 60_000).toISOString()}::timestamptz,
          lease_until = NULL, updated_at = ${nowIso}::timestamptz
         WHERE property_id = ${propertyId} AND id = ${feed.id}`);

      await relinkConverted(tx, propertyId, feed.id, nowIso);
      await this.reconciler.reconcileUnit(tx, propertyId, feed.unit_id);
      return r.next.length;
    });
  }

  private async recordFailure(propertyId: string, feedId: string, code: string, retryAfterSeconds: number | undefined, now: Date) {
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ consecutive_errors: number }>(sql`
        SELECT consecutive_errors FROM ical_feed WHERE property_id = ${propertyId} AND id = ${feedId} FOR UPDATE`);
      if (rows[0]) await this.failureUpdate(tx, propertyId, feedId, rows[0].consecutive_errors, code, retryAfterSeconds, now);
    });
  }

  /** A failed pull: the events and blocks stay (R3, owner decision 2), last_ok_at does not move, the feed backs off. */
  private async failureUpdate(
    tx: Tx,
    propertyId: string,
    feedId: string,
    errorsBefore: number,
    code: string,
    retryAfterSeconds: number | undefined,
    now: Date,
  ): Promise<void> {
    const errors = errorsBefore + 1;
    const backoffMs = ICAL_BACKOFF_MINUTES[Math.min(errors - 1, ICAL_BACKOFF_MINUTES.length - 1)] * 60_000;
    const retryMs = Math.min(retryAfterSeconds ?? 0, RETRY_AFTER_MAX_SECONDS) * 1000;
    const nowIso = now.toISOString();
    await tx.execute(sql`
      UPDATE ical_feed SET
        consecutive_errors = ${errors}, last_error_code = ${code}, last_outcome = 'failed',
        last_attempt_at = ${nowIso}::timestamptz, etag = NULL, last_modified = NULL,
        next_pull_at = ${new Date(now.getTime() + Math.max(backoffMs, retryMs)).toISOString()}::timestamptz,
        lease_until = NULL, updated_at = ${nowIso}::timestamptz
       WHERE property_id = ${propertyId} AND id = ${feedId}`);
  }
}

/** A code for the log, never an error text (a driver message can carry values). */
function codeOf(err: unknown): string {
  if (err instanceof DomainError) return err.code;
  return err instanceof Error ? err.name : 'error';
}
