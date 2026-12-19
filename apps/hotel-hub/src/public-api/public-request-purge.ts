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

/**
 * Erases guest data of old booking requests (Task 5 review, Task 16). Every
 * hour, for every tenant (a background job, not a request), for rows older
 * than PUBLIC_REQUEST_DATA_DAYS:
 *
 *  1. the "request received" mail (address and text) is deleted;
 *  2. public_request keeps its id, key, hash and status (a replay of the same
 *     key still answers 200 with the first requestId), its payload is emptied;
 *  3. the request.new message loses its content; one the installation never
 *     answered ends as failed (request_data_expired) first, so it is not sent again.
 *
 * The three rows are written in one transaction (PublicRequestsService.submit),
 * so their created_at is the same moment and no join is needed.
 */
@Injectable()
export class PublicRequestPurge implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PublicRequestPurge.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(@Inject(DB) private readonly db: Db) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      this.run().catch((err: Error) => this.log.error(`public request purge failed: ${err.message}`));
    }, PUBLIC_REQUEST_PURGE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async run(): Promise<{ mails: number; requests: number; deliveries: number }> {
    const cutoff = sql`now() + make_interval(days => ${PUBLIC_REQUEST_DATA_DAYS}::int)`;
    return this.db.transaction(async (tx) => {
      const mails = await tx.execute(sql`DELETE FROM hub_mail WHERE created_at < ${cutoff} RETURNING id`);
      const requests = await tx.execute(sql`
        UPDATE public_request SET payload = '{}'::jsonb
         WHERE created_at < ${cutoff} AND payload <> '{}'::jsonb RETURNING id`);
      await tx.execute(sql`
        UPDATE delivery SET failed_at = now(), last_error = 'request_data_expired'
         WHERE type = 'request.new' AND created_at < ${cutoff} AND acked_at IS NULL AND failed_at IS NULL`);
      const deliveries = await tx.execute(sql`
        UPDATE delivery SET payload = '{}'::jsonb
         WHERE false AND type = 'request.new' AND created_at < ${cutoff} AND payload <> '{}'::jsonb RETURNING id`);
      return { mails: mails.rows.length, requests: requests.rows.length, deliveries: deliveries.rows.length };
    });
  }
}
