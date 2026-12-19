import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../db/tokens';

export const PUBLIC_REQUEST_PURGE_INTERVAL_MS = 60 * 60_000;
/**
 * A guest's booking request keeps its personal data (name, e-mail, phone,
 * note) on the hub this many days after it arrived, then it is erased. The
 * installation has it by then (or the request expired long before: 24 h).
 * Documented in docs/contracts/hub-public-api.md and hub-protocol.md.
 */
export const PUBLIC_REQUEST_DATA_DAYS = 30;
/** request_hash of an erased request: no request hashes to it, so its key answers 409 from then on. */
const ERASED = 'erased';

/**
 * Erases guest data of old booking requests (Task 5 review, Task 16). Every
 * hour, for every tenant (a background job, not a request), for rows older
 * than PUBLIC_REQUEST_DATA_DAYS:
 *
 *  1. the "request received" mail (address and text) is deleted;
 *  2. public_request keeps its id, key and status; payload and request_hash
 *     are erased, so the same key sent again answers 409 idempotency_key_reused
 *     (a retry 30 days later is a new request with a new key);
 *  3. the request.new message loses its content; one the installation never
 *     answered ends as failed (request_data_expired) first, so it is not sent again.
 *
 * The three rows are written in one transaction (PublicRequestsService.submit),
 * so their created_at is the same moment and no join is needed.
 *
 * shortcut: one transaction over every old row and no index on created_at
 * (full scans of public_request, hub_mail and delivery each hour); add batches
 * and created_at indexes when the hub holds enough requests for it to matter.
 */
@Injectable()
export class PublicRequestPurge implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PublicRequestPurge.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationBootstrap(): Promise<void> {
    const tick = () => this.run().catch((err: Error) => this.log.error(`public request purge failed: ${err.message}`));
    // Once at start as well (a hub restarted more often than hourly would otherwise never purge). Awaited, so
    // init ends after it: a run still going after init deadlocked with the e2e specs' TRUNCATE (run 50543916120).
    await tick();
    this.timer = setInterval(tick, PUBLIC_REQUEST_PURGE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async run(): Promise<{ mails: number; requests: number; deliveries: number }> {
    const cutoff = sql`now() - make_interval(days => ${PUBLIC_REQUEST_DATA_DAYS}::int)`;
    return this.db.transaction(async (tx) => {
      const mails = await tx.execute(sql`DELETE FROM hub_mail WHERE created_at < ${cutoff} RETURNING id`);
      // The hash is unsalted over name, e-mail, phone and note: personal data too, so it goes with the payload.
      const requests = await tx.execute(sql`
        UPDATE public_request SET payload = '{}'::jsonb, request_hash = ${ERASED}
         WHERE created_at < ${cutoff} AND (payload <> '{}'::jsonb OR request_hash <> ${ERASED}) RETURNING id`);
      await tx.execute(sql`
        UPDATE delivery SET failed_at = now(), last_error = 'request_data_expired'
         WHERE type = 'request.new' AND created_at < ${cutoff} AND acked_at IS NULL AND failed_at IS NULL`);
      const deliveries = await tx.execute(sql`
        UPDATE delivery SET payload = '{}'::jsonb
         WHERE type = 'request.new' AND created_at < ${cutoff} AND payload <> '{}'::jsonb RETURNING id`);
      return { mails: mails.rows.length, requests: requests.rows.length, deliveries: deliveries.rows.length };
    });
  }
}
