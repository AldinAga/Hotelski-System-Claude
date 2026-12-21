import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../../db/tokens';
import type { HeartbeatBody, HeartbeatContributor } from '../heartbeat-payload';
import { ServerErrors } from '../server-errors';

/** H17: a database that does not answer within this is "down". */
export const DB_PROBE_TIMEOUT_MS = 2_000;

/** Rejects when `work` takes longer than `ms`; the work itself is not cancelled. */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/**
 * Owns uptimeSec, services and errorCount (heartbeat-payload.ts FIELD_OWNER).
 *
 * errorCount (H15) counts what ServerErrors announces (HTTP 5xx and the process
 * monitors). It is in memory: a restart starts again at 0. A beat remembers how
 * many it reported and an acknowledged beat subtracts exactly that, so an error
 * that arrives while the beat is in flight is not lost.
 *
 * services (H17) carries only what is checked: db (SELECT 1 within 2 s) and
 * outbox (degraded while any message is failed). A check that cannot be made
 * leaves its key out instead of guessing.
 */
@Injectable()
export class TelemetryContributor implements HeartbeatContributor, OnModuleDestroy {
  readonly name = 'telemetry';
  private errors = 0;
  private reported = 0;
  private readonly unsubscribe: () => void;

  constructor(@Inject(DB) private readonly db: Pick<Db, 'execute'>) {
    this.unsubscribe = ServerErrors.on(() => {
      this.errors += 1;
    });
  }

  onModuleDestroy(): void {
    this.unsubscribe();
  }

  async fields(): Promise<Partial<HeartbeatBody>> {
    this.reported = this.errors;
    const services: Record<string, 'ok' | 'degraded' | 'down'> = {};
    const dbUp = await withDeadline(this.db.execute(sql`SELECT 1`), DB_PROBE_TIMEOUT_MS).then(
      () => true,
      () => false,
    );
    services.db = dbUp ? 'ok' : 'down';
    if (dbUp) {
      try {
        const res = await withDeadline(
          this.db.execute(sql`SELECT EXISTS (SELECT 1 FROM outbox_message WHERE status = 'failed') AS failed`),
          DB_PROBE_TIMEOUT_MS,
        );
        services.outbox = (res.rows[0] as { failed?: unknown } | undefined)?.failed === true ? 'degraded' : 'ok';
      } catch {
        // Not checked, so not reported.
      }
    }
    return { uptimeSec: Math.floor(process.uptime()), services, errorCount: this.reported };
  }

  async acknowledged(): Promise<void> {
    this.errors = Math.max(0, this.errors - this.reported);
    this.reported = 0;
  }
}
