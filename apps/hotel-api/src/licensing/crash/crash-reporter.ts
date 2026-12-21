import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  writeSync,
  type Stats,
} from 'node:fs';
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
/** Sent and refused rows kept besides the queue; older ones go before the 7 day retention when there are more. */
export const MAX_KEPT_DONE = 5000;
const OFF_VALUES: ReadonlySet<string> = new Set(['false', '0', 'off', 'no']);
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

  /** HOTEL_CRASH_REPORTS is read at every use: false, 0, off or no (any case) switch listener and sender off without a restart. */
  private enabled(): boolean {
    return !OFF_VALUES.has((process.env.HOTEL_CRASH_REPORTS ?? '').trim().toLowerCase());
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
    const last = this.seen.get(scrubbed.fingerprint);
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

  /** Count and insert under one transaction-scoped advisory lock: concurrent errors cannot push the queue past the cap. */
  private async enqueue(
    scrubbed: { message: string; stack: string; fingerprint: string },
    context: Record<string, unknown>,
    at: Date,
    reportId: string = randomUUID(),
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('hotel:crash_report_outbox'))`);
      const queued = await tx.execute<{ n: string }>(
        sql`SELECT count(*)::text AS n FROM crash_report_outbox WHERE sent_at IS NULL AND refused_at IS NULL`,
      );
      if (Number(queued.rows[0]?.n ?? 0) >= MAX_QUEUED) return false;
      // MAX_QUEUED counts only unsent rows: without this a busy week of sent reports would grow the table unbounded.
      await tx.execute(sql`
        DELETE FROM crash_report_outbox WHERE id IN (
          SELECT id FROM crash_report_outbox WHERE sent_at IS NOT NULL OR refused_at IS NOT NULL ORDER BY id DESC OFFSET ${MAX_KEPT_DONE})`);
      await tx.execute(sql`
        INSERT INTO crash_report_outbox (report_id, occurred_at, next_attempt_at, fingerprint, version, message, stack, context)
        VALUES (${reportId}::uuid, ${at.toISOString()}::timestamptz, ${at.toISOString()}::timestamptz, ${scrubbed.fingerprint}, ${APP_VERSION},
                ${scrubbed.message}, ${scrubbed.stack}, ${JSON.stringify(context)}::jsonb)
        ON CONFLICT (report_id) DO NOTHING`);
      return true;
    });
  }

  /**
   * The spool path, or null when its directory is not safe. HOTEL_CRASH_SPOOL_DIR names a directory that survives
   * a container being recreated (the hosted compose mounts a volume there); it must be a real directory owned by
   * this process user and not writable by others. Without it the default is a private (0700) directory of this
   * user under the temp directory, never the shared temp directory itself.
   */
  private spoolFile(): string | null {
    const configured = process.env.HOTEL_CRASH_SPOOL_DIR;
    const dir = configured ?? join(tmpdir(), `hotel-crash-spool-${process.getuid?.() ?? 'user'}`);
    if (!configured) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatOrNull(dir);
    const uid = process.getuid?.();
    // Windows has no uid and no POSIX mode: only the directory check applies there.
    const badMode = uid !== undefined && (st ? (st.mode & (configured ? 0o022 : 0o077)) !== 0 || st.uid !== uid : true);
    if (!st || !st.isDirectory() || badMode) {
      this.log.warn('crash spool directory is not a private directory of this user: nothing is spooled or read');
      return null;
    }
    return join(dir, 'hotel-crash-spool.jsonl');
  }

  /**
   * Synchronous on purpose, best effort: it runs while the process is dying. Capped so a crash loop cannot fill the disk.
   * Created private (0600) and never through a symbolic link. A failure is logged (without the report), never silent.
   */
  private spool(scrubbed: { message: string; stack: string; fingerprint: string }, kind: string, at: Date): void {
    try {
      const file = this.spoolFile();
      if (!file) return;
      if (existsSync(file) && statSync(file).size > SPOOL_MAX_BYTES) return;
      // openSync, not appendFileSync: only here can the flags be numbers (O_NOFOLLOW refuses a link, and is 0 on Windows).
      const fd = openSync(file, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), SPOOL_FILE_MODE);
      try {
        writeSync(fd, `${JSON.stringify({ reportId: randomUUID(), at: at.toISOString(), kind, ...scrubbed })}\n`);
      } finally {
        closeSync(fd);
      }
    } catch (err) {
      this.log.warn(`crash report not spooled (the spool is not writable): ${(err as { code?: unknown })?.code ?? 'error'}`);
    }
  }

  /** Reads the whole spool through one descriptor opened without following a link, and checked to be a plain file. */
  private readSpool(file: string): { fd: number; data: Buffer } | null {
    let fd: number;
    try {
      fd = openSync(file, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'ENOENT') return null;
      if (code === 'EISDIR') {
        this.log.warn('crash spool is not a plain file: not read');
        return null;
      }
      if (code === 'ELOOP' || lstatOrNull(file)?.isSymbolicLink()) {
        rmSync(file, { force: true }); // removes the link, not what it points to
        this.log.warn('crash spool was a symbolic link: removed, not read');
        return null;
      }
      throw err;
    }
    const st = fstatSync(fd);
    if (!st.isFile()) {
      closeSync(fd);
      this.log.warn('crash spool is not a plain file: not read');
      return null;
    }
    const data = Buffer.alloc(st.size);
    let read = 0;
    while (read < st.size) {
      const n = readSync(fd, data, read, st.size - read, read);
      if (n === 0) break;
      read += n;
    }
    return { fd, data: data.subarray(0, read) };
  }

  /**
   * Queues what an earlier process spooled before it died. Idempotent: the report id is kept, a repeat is ignored.
   * A line that cannot be a report is dropped and never blocks the lines after it. A good line the database
   * would not take stays in the file for the next run.
   */
  private async importSpool(): Promise<void> {
    const file = this.spoolFile();
    if (!file) return;
    const opened = this.readSpool(file);
    if (!opened) return; // no spool file, or one that is not read
    const { fd, data: taken } = opened;
    try {
      await this.importLines(fd, file, taken);
    } finally {
      closeSync(fd);
    }
  }

  /** Drops spool files older than the 7 day retention, whether reports are on or off. */
  private expireSpool(now: Date): void {
    const file = this.spoolFile();
    const st = file ? lstatOrNull(file) : null;
    if (file && st && now.getTime() - st.mtimeMs > RETENTION_MS) {
      rmSync(file, { force: true });
      this.log.warn('crash spool older than 7 days: removed');
    }
  }

  private async importLines(fd: number, file: string, taken: Buffer): Promise<void> {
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
    // Keep what was appended while this ran; read and rewrite through the same descriptor, never by path.
    const size = fstatSync(fd).size;
    const rest = Buffer.alloc(Math.max(0, size - taken.length));
    if (rest.length > 0) readSync(fd, rest, 0, rest.length, taken.length);
    const remaining = Buffer.concat([Buffer.from(keep.map((l) => `${l}\n`).join(''), 'utf8'), rest]);
    if (remaining.length > 0) {
      ftruncateSync(fd, 0);
      writeSync(fd, remaining, 0, remaining.length, 0);
    } else {
      rmSync(file, { force: true });
    }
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
    await this.idle();
    const now = this.clock();
    // The 7 day retention holds whether reports are on or off: HOTEL_CRASH_REPORTS=false must not keep rows for ever.
    if (now.getTime() - this.lastCleanup >= CLEANUP_EVERY_MS) {
      this.lastCleanup = now.getTime();
      await this.cleanup(now);
      try {
        this.expireSpool(now);
      } catch (err) {
        this.log.warn(`crash spool not checked: ${(err as { code?: unknown })?.code ?? 'error'}`);
      }
    }
    if (!this.enabled()) return result;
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
        // A 404 is the centre being behind whatever its body: a proxy or an old server answers without our code.
        const behind = (err instanceof ParentRefusal || err instanceof ParentUnavailable) && err.status === CENTRE_BEHIND_STATUS;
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
