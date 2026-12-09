import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
import { scrubError } from './scrub';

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
// 401 (clock skew, installation still pending, repeated nonce), 403 (revoked, may be restored) and 408 pass; other 4xx are final.
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([401, 403, 408, 429]);
const SPOOL_MAX_BYTES = 256 * 1024;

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
  ): Promise<void> {
    const queued = await this.db.execute<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM crash_report_outbox WHERE sent_at IS NULL AND refused_at IS NULL`,
    );
    if (Number(queued.rows[0]?.n ?? 0) >= MAX_QUEUED) return;
    await this.db.execute(sql`
      INSERT INTO crash_report_outbox (report_id, occurred_at, next_attempt_at, fingerprint, version, message, stack, context)
      VALUES (${reportId}::uuid, ${at.toISOString()}::timestamptz, ${at.toISOString()}::timestamptz, ${scrubbed.fingerprint}, ${APP_VERSION},
              ${scrubbed.message}, ${scrubbed.stack}, ${JSON.stringify(context)}::jsonb)
      ON CONFLICT (report_id) DO NOTHING`);
  }

  private spoolFile(): string {
    return join(process.env.HOTEL_CRASH_SPOOL_DIR ?? tmpdir(), 'hotel-crash-spool.jsonl');
  }

  /** Synchronous on purpose, best effort: it runs while the process is dying. Capped so a crash loop cannot fill the disk. */
  private spool(scrubbed: { message: string; stack: string; fingerprint: string }, kind: string, at: Date): void {
    try {
      const file = this.spoolFile();
      if (existsSync(file) && statSync(file).size > SPOOL_MAX_BYTES) return;
      appendFileSync(file, `${JSON.stringify({ reportId: randomUUID(), at: at.toISOString(), kind, ...scrubbed })}\n`);
    } catch {
      // Nothing else can be done while the process is ending.
    }
  }

  /** Queues what an earlier process spooled before it died. Idempotent: the report id is kept, a repeat is ignored. */
  private async importSpool(): Promise<void> {
    const file = this.spoolFile();
    if (!existsSync(file)) return;
    const taken = readFileSync(file);
    for (const line of taken.toString('utf8').split('\n')) {
      if (!line) continue;
      let r: { reportId: string; at: string; kind: string; message: string; stack: string; fingerprint: string };
      try {
        r = JSON.parse(line);
      } catch {
        continue; // a half-written last line
      }
      await this.enqueue(r, { kind: r.kind }, new Date(r.at), r.reportId);
    }
    // Keep what was appended while this ran.
    const rest = readFileSync(file).subarray(taken.length);
    if (rest.length > 0) writeFileSync(file, rest);
    else rmSync(file, { force: true });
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
        if (err instanceof ParentRefusal && !RETRYABLE_STATUSES.has(err.status)) {
          // The centre will never take this report (400, 404 from a pre-phase-3 centre, 413, 422): terminal, never resent, never counted as sent.
          await this.db.execute(sql`
            UPDATE crash_report_outbox SET refused_at = ${now.toISOString()}::timestamptz, refused_code = ${err.code.slice(0, 100)}, attempts = attempts + 1
             WHERE id = ${row.id}::bigint`);
          result.refused += 1;
          continue;
        }
        const next = new Date(now.getTime() + backoffMinutes(row.attempts + 1) * 60_000);
        await this.db.execute(sql`
          UPDATE crash_report_outbox SET attempts = attempts + 1, next_attempt_at = ${next.toISOString()}::timestamptz
           WHERE id = ${row.id}::bigint`);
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
