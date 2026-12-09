import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, lstatSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../../common/clock';
import { DB, type Db } from '../../db/tokens';
import { ParentRefusal, ParentUnavailable } from '../central-admin.client';
import { APP_VERSION, LicenceService } from '../licence.service';
import { ServerErrors, type ServerErrorEvent } from '../server-errors';
import { MAX_MESSAGE, MAX_STACK, scrubError } from './scrub';

// Crash reports to the Centralni admin (H10, H21). A listener on ServerErrors scrubs
// the error and queues it in crash_report_outbox; a sender loop posts what is due.
// A crash loop must not starve the heartbeat or fill the disk: identical errors are
// folded for 10 minutes, at most 20 reports go out per minute (CA allows 30), the
// queue is capped, and rows are deleted after 7 days whether sent or not.

export const TICK_MS = 30_000;
export const DEDUPE_WINDOW_MS = 10 * 60_000;
export const MAX_SENDS_PER_MINUTE = 20;
export const MAX_QUEUED = 1000;
export const RETENTION_MS = 7 * 24 * 60 * 60_000;
const CLEANUP_EVERY_MS = 24 * 60 * 60_000;
const BACKOFF_MINUTES = [1, 5, 30] as const;
const HOURLY_MINUTES = 60;
const SEEN_SOFT_LIMIT = 1000;
// 401 (clock skew, installation still pending, repeated nonce), 403 (revoked, may be restored) and 408 pass; 400, 413 and 422 are final.
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([401, 403, 408, 429]);
// 404: the centre has no crash route yet (hotel upgraded before the centre). It is waited for, not given up on:
// one try every 6 hours, until the 7 day retention removes the report.
const CENTRE_BEHIND_STATUS = 404;
const CENTRE_BEHIND_MINUTES = 6 * 60;
const SPOOL_MAX_BYTES = 256 * 1024;
const SPOOL_FILE_MODE = 0o600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SPOOL_KIND = /^[a-z_]{1,40}$/;

type Spooled = { reportId: string; at: string; kind: string; message: string; stack: string; fingerprint: string };

function lstatOrNull(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

/** A spool line the queue can take, or null: whatever is wrong with a line is decided here, not by a failing insert. */
function parseSpoolLine(line: string): Spooled | null {
  let r: unknown;
  try {
    r = JSON.parse(line);
  } catch {
    return null; // a half-written last line
  }
  if (typeof r !== 'object' || r === null || Array.isArray(r)) return null;
  const { reportId, at, kind, message, stack, fingerprint } = r as Record<string, unknown>;
  if (typeof reportId !== 'string' || !UUID.test(reportId)) return null;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return null;
  const year = new Date(at).getUTCFullYear();
  if (year < 2000 || year > 2200) return null;
  if (typeof kind !== 'string' || !SPOOL_KIND.test(kind)) return null;
  for (const text of [message, stack, fingerprint]) if (typeof text !== 'string' || text.includes('\u0000')) return null;
  if ((message as string).length > MAX_MESSAGE || (stack as string).length > MAX_STACK) return null;
  return { reportId, at, kind, message: message as string, stack: stack as string, fingerprint: fingerprint as string };
}

/** Minutes to wait after the nth failed attempt: 1, 5, 30, then hourly. */
export function backoffMinutes(attempts: number): number {
  return BACKOFF_MINUTES[attempts - 1] ?? HOURLY_MINUTES;
}

export interface SendResult {
  sent: number;
  refused: number;
  retried: number;
}

type DueRow = {
  id: string;
  report_id: string;
  occurred_at: Date | string;
  version: string;
  message: string;
  stack: string | null;
  context: Record<string, unknown>;
  attempts: number;
};

@Injectable()
export class CrashReporter implements OnModuleDestroy {
  private readonly log = new Logger('CrashReporter');
  private unsubscribe: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<SendResult> | null = null;
  private lastCleanup = 0;
  /** fingerprint -> when it was last queued. In memory: a restart may report one crash again. */
  private readonly seen = new Map<string, number>();
  /** When each recent send was attempted (milliseconds), for the per-minute cap. */
  private sendTimes: number[] = [];
  private readonly pending = new Set<Promise<void>>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    // Looked up when needed: LicensingModule imports this module, so injecting LicenceService would be a cycle.
    private readonly moduleRef: ModuleRef,
  ) {}

  /** HOTEL_CRASH_REPORTS=false is read at every use: it switches listener and sender off without a restart. */
  private enabled(): boolean {
    return process.env.HOTEL_CRASH_REPORTS !== 'false';
  }

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = ServerErrors.on((event) => this.onError(event));
    this.timer = setInterval(() => {
      this.runOnce().catch((err: unknown) => this.log.error(`crash report run failed: ${err instanceof Error ? err.name : 'error'}`));
    }, TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  onModuleDestroy(): void {
    this.stop();
  }

  /** Resolves when every error announced so far is queued (or dropped). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }

  /** Forgets the dedupe window and the send count; for tests that share one reporter. */
  forgetRecent(): void {
    this.seen.clear();
    this.sendTimes = [];
    this.lastCleanup = 0;
  }

  private onError(event: ServerErrorEvent): void {
    if (!this.enabled()) return;
    const now = this.clock().getTime();
    const scrubbed = scrubError(event.error);
    if (event.kind !== 'http_5xx') {
      // The process is about to end: a database write would never finish. Spool to a file now, queue it at the next start.
      this.spool(scrubbed, event.kind, new Date(now));
      return;
    }
    const last =this.seen.get(scrubbed.fingerprint);
    if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return;
    this.seen.set(scrubbed.fingerprint, now);
    if (this.seen.size > SEEN_SOFT_LIMIT) {
      for (const [fingerprint, at] of this.seen) if (now - at >= DEDUPE_WINDOW_MS) this.seen.delete(fingerprint);
      // Still over the limit (a flood of distinct errors): drop the oldest, so the map stays bounded.
      if (this.seen.size > SEEN_SOFT_LIMIT) this.seen.delete(this.seen.keys().next().value as string);
    }
    const context = { kind: event.kind, ...(event.route ? { route: event.route } : {}) };
    const task: Promise<void> = this.enqueue(scrubbed, context, new Date(now))
      .then((queued) => {
        if (!queued) this.log.warn(`crash report dropped: the queue is full (${MAX_QUEUED})`);
      })
      .catch((err: unknown) => {
        // Not queued (database down): the same error must be tried again, not folded away for 10 minutes.
        this.seen.delete(scrubbed.fingerprint);
        this.log.warn(`crash report not queued: ${err instanceof Error ? err.name : 'error'}`);
      })
      .finally(() => {
        this.pending.delete(task);
      });
    this.pending.add(task);
  }

  private async enqueue(
    scrubbed: { message: string; stack: string; fingerprint: string },
    context: Record<string, unknown>,
    at: Date,
    reportId: string = randomUUID(),
  ): Promise<boolean> {
    const queued = await this.db.execute<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM crash_report_outbox WHERE sent_at IS NULL AND refused_at IS NULL`,
    );
    if (Number(queued.rows[0]?.n ?? 0) >= MAX_QUEUED) return false;
    await this.db.execute(sql`
      INSERT INTO crash_report_outbox (report_id, occurred_at, next_attempt_at, fingerprint, version, message, stack, context)
      VALUES (${reportId}::uuid, ${at.toISOString()}::timestamptz, ${at.toISOString()}::timestamptz, ${scrubbed.fingerprint}, ${APP_VERSION},
              ${scrubbed.message}, ${scrubbed.stack}, ${JSON.stringify(context)}::jsonb)
      ON CONFLICT (report_id) DO NOTHING`);
    return true;
  }

  /**
   * HOTEL_CRASH_SPOOL_DIR should name a private directory that survives a container being recreated
   * (the hosted compose mounts a volume there). The default, the system temp directory, is for development only.
   */
  private spoolFile(): string {
    return join(process.env.HOTEL_CRASH_SPOOL_DIR ?? tmpdir(), 'hotel-crash-spool.jsonl');
  }

  /**
   * Synchronous on purpose, best effort: it runs while the process is dying. Capped so a crash loop cannot fill the disk.
   * Created private (0600) and never through a symbolic link.
   */
  private spool(scrubbed: { message: string; stack: string; fingerprint: string }, kind: string, at: Date): void {
    try {
      const file = this.spoolFile();
      if (existsSync(file) && statSync(file).size > SPOOL_MAX_BYTES) return;
      // openSync, not appendFileSync: only here can the flags be numbers (O_NOFOLLOW refuses a link, and is 0 on Windows).
      const fd = openSync(file, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), SPOOL_FILE_MODE);
      try {
        writeSync(fd, `${JSON.stringify({ reportId: randomUUID(), at: at.toISOString(), kind, ...scrubbed })}\n`);
      } finally {
        closeSync(fd);
      }
    } catch {
      // Nothing else can be done while the process is ending.
    }
  }

  /**
   * Queues what an earlier process spooled before it died. Idempotent: the report id is kept, a repeat is ignored.
   * A line that cannot be a report is dropped and never blocks the lines after it. A good line the database
   * would not take stays in the file for the next run.
   */
  private async importSpool(): Promise<void> {
    const file = this.spoolFile();
    const stat = lstatOrNull(file);
    if (!stat) return; // no spool file
    if (stat.isSymbolicLink()) {
      rmSync(file, { force: true }); // removes the link, not what it points to
      this.log.warn('crash spool was a symbolic link: removed, not read');
      return;
    }
    const taken = readFileSync(file);
    const keep: string[] = [];
    let dropped = 0;
    let full = 0;
    let failure: unknown = null;
    for (const line of taken.toString('utf8').split('\n')) {
      if (!line) continue;
      const r = parseSpoolLine(line);
      if (!r) {
        dropped += 1;
        continue;
      }
      try {
        if (!(await this.enqueue(r, { kind: r.kind }, new Date(r.at), r.reportId))) full += 1;
      } catch (err) {
        keep.push(line);
        failure = err;
      }
    }
    // Keep what was appended while this ran.
    const rest = readFileSync(file).subarray(taken.length);
    const remaining = Buffer.concat([Buffer.from(keep.map((l) => `${l}\n`).join(''), 'utf8'), rest]);
    if (remaining.length > 0) writeFileSync(file, remaining, { mode: SPOOL_FILE_MODE });
    else rmSync(file, { force: true });
    if (dropped > 0) this.log.warn(`crash spool: ${dropped} line(s) that are not reports were dropped`);
    if (full > 0) this.log.warn(`crash spool: ${full} report(s) dropped, the queue is full (${MAX_QUEUED})`);
    if (failure) throw failure;
  }

  /** Sends the due reports, within the per-minute cap. A run in progress is joined, not doubled. */
  runOnce(): Promise<SendResult> {
    if (!this.running) {
      this.running = this.send().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  /** Deletes reports older than 7 days, sent or not. Returns how many. */
  async cleanup(now: Date = this.clock()): Promise<number> {
    const cutoff = new Date(now.getTime() - RETENTION_MS).toISOString();
    const gone = await this.db.execute(sql`DELETE FROM crash_report_outbox WHERE created_at < ${cutoff}::timestamptz RETURNING id`);
    return gone.rows.length;
  }

  private async send(): Promise<SendResult> {
    const result: SendResult = { sent: 0, refused: 0, retried: 0 };
    if (!this.enabled()) return result;
    await this.idle();
    const now = this.clock();
    if (now.getTime() - this.lastCleanup >= CLEANUP_EVERY_MS) {
      this.lastCleanup = now.getTime();
      await this.cleanup(now);
    }
    await this.importSpool().catch((err: unknown) => this.log.warn(`crash spool not imported: ${err instanceof Error ? err.name : 'error'}`));
    const signed = this.moduleRef.get(LicenceService, { strict: false }).auth();
    if (!signed) return result;
    this.sendTimes = this.sendTimes.filter((t) => now.getTime() - t < 60_000);
    const budget = MAX_SENDS_PER_MINUTE - this.sendTimes.length;
    if (budget <= 0) return result;

    const due = await this.db.execute<DueRow>(sql`
      SELECT id::text AS id, report_id::text AS report_id, occurred_at, version, message, stack, context, attempts
        FROM crash_report_outbox
       WHERE sent_at IS NULL AND refused_at IS NULL AND next_attempt_at <= ${now.toISOString()}::timestamptz
       ORDER BY id
       LIMIT ${budget}`);
    for (const row of due.rows) {
      this.sendTimes.push(now.getTime());
      try {
        await signed.client.crashReport(signed.auth, {
          product: 'hotel',
          version: row.version,
          occurredAt: new Date(row.occurred_at).toISOString(),
          message: row.message,
          ...(row.stack ? { stack: row.stack } : {}),
          context: row.context,
          reportId: row.report_id,
        });
        await this.db.execute(sql`UPDATE crash_report_outbox SET sent_at = ${now.toISOString()}::timestamptz, attempts = attempts + 1 WHERE id = ${row.id}::bigint`);
        result.sent += 1;
      } catch (err) {
        const behind = err instanceof ParentRefusal && err.status === CENTRE_BEHIND_STATUS;
        if (err instanceof ParentRefusal && !behind && !RETRYABLE_STATUSES.has(err.status)) {
          // The centre will never take this report (400, 413, 422): terminal, never resent, never counted as sent.
          await this.db.execute(sql`
            UPDATE crash_report_outbox SET refused_at = ${now.toISOString()}::timestamptz, refused_code = ${err.code.slice(0, 100)}, attempts = attempts + 1
             WHERE id = ${row.id}::bigint`);
          result.refused += 1;
          continue;
        }
        const waitMinutes = behind ? CENTRE_BEHIND_MINUTES : backoffMinutes(row.attempts + 1);
        if (behind && row.attempts === 0) this.log.warn('The centre has no crash report route yet (404): reports wait for its upgrade');
        const next = new Date(now.getTime() + waitMinutes * 60_000);
        await this.db.execute(sql`
          UPDATE crash_report_outbox SET attempts = attempts + 1, next_attempt_at = ${next.toISOString()}::timestamptz
           WHERE id = ${row.id}::bigint`);
        // The whole centre is behind, not this one row: the backlog waits too, instead of one 404 per tick for each row.
        if (behind) {
          await this.db.execute(sql`
            UPDATE crash_report_outbox SET next_attempt_at = ${next.toISOString()}::timestamptz
             WHERE sent_at IS NULL AND refused_at IS NULL AND next_attempt_at < ${next.toISOString()}::timestamptz`);
        }
        result.retried += 1;
        if (!(err instanceof ParentRefusal || err instanceof ParentUnavailable)) {
          this.log.warn(`crash report send failed: ${err instanceof Error ? err.name : 'error'}`);
        }
        // The centre is down or throttling: the rest waits for the next tick instead of hammering it.
        break;
      }
    }
    return result;
  }
}
