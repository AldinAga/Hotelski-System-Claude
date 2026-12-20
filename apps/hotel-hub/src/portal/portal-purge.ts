import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../db/tokens';
import { errorSummary } from '../domain-error';
import { DeliveryService } from '../sync/delivery.service';

export const PORTAL_PURGE_INTERVAL_MS = 10 * 60_000;
/**
 * A check-in the installation never answered (it never connected again) is
 * deleted anyway this many days after departure: guest data (names, birth
 * dates, citizenship) never stays on the hub without limit. Documented in
 * docs/contracts/hub-protocol.md.
 */
export const PORTAL_DATA_MAX_DAYS_AFTER_DEPARTURE = 30;

/**
 * Keeps the hub free of guest data (plan Task 15, Review Focus 5). Every 10
 * minutes, for every tenant (a background job, not a request: each row is then
 * handled with its own tenant_id):
 *
 *  1. a check-in the installation acked (or nacked) loses its content: the
 *     delivery is emptied (DeliveryService.purge) and the submission deleted.
 *     One that waits for an answer stays, so it is sent again on reconnect,
 *     but at most PORTAL_DATA_MAX_DAYS_AFTER_DEPARTURE days after departure;
 *  2. a portal that was revoked, expired or whose departure has passed is
 *     deleted once no check-in of it is still on its way.
 */
@Injectable()
export class PortalPurge implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PortalPurge.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly deliveries: DeliveryService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      this.run().catch((err: unknown) => this.log.error(`portal purge failed: ${errorSummary(err)}`));
    }, PORTAL_PURGE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async run(): Promise<{ submissions: number; portals: number }> {
    const { rows } = await this.db.execute<{ tenant_id: string; id: string; delivery_id: string; stale: boolean }>(sql`
      SELECT s.tenant_id, s.id, s.delivery_id, (d.acked_at IS NULL AND d.failed_at IS NULL) AS stale
        FROM portal_submission s
        JOIN delivery d ON d.tenant_id = s.tenant_id AND d.id = s.delivery_id
        JOIN portal p ON p.tenant_id = s.tenant_id AND p.id = s.portal_id
       WHERE d.acked_at IS NOT NULL OR d.failed_at IS NOT NULL
          OR p.departure < current_date - ${PORTAL_DATA_MAX_DAYS_AFTER_DEPARTURE}::int`);
    for (const r of rows) {
      await this.db.transaction(async (tx) => {
        if (r.stale) {
          // Never answered: the delivery ends as failed (no longer sent) so purge can empty it.
          await tx.execute(sql`
            UPDATE delivery SET failed_at = now(), last_error = 'portal_data_expired'
             WHERE tenant_id = ${r.tenant_id} AND id = ${r.delivery_id} AND acked_at IS NULL AND failed_at IS NULL`);
        }
        await this.deliveries.purge(tx, r.tenant_id, r.delivery_id);
        await tx.execute(sql`DELETE FROM portal_submission WHERE tenant_id = ${r.tenant_id} AND id = ${r.id}`);
      });
    }
    const { rows: portals } = await this.db.execute(sql`
      DELETE FROM portal p
       WHERE (p.revoked_at IS NOT NULL OR p.expires_at <= now() OR p.departure < current_date)
         AND NOT EXISTS (SELECT 1 FROM portal_submission s WHERE s.tenant_id = p.tenant_id AND s.portal_id = p.id)
      RETURNING p.id`);
    return { submissions: rows.length, portals: portals.length };
  }
}
