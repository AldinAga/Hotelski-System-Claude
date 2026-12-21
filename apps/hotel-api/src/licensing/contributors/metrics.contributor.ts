import { Inject, Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { sql, type SQL } from 'drizzle-orm';
import { DB, type Db } from '../../db/tokens';
import type { HeartbeatBody, HeartbeatContributor } from '../heartbeat-payload';
import { LicenceService } from '../licence.service';

/** H16: each count may run this long (SET LOCAL statement_timeout), in a read-only transaction. */
export const METRIC_STATEMENT_TIMEOUT_MS = 2_000;

// Counts only (H10): never a name, e-mail, phone, folio line or user value. The
// keys are the agreed H16 list (a spec pins it); they become manifest metric_types with 0.2.0.
// "Today" is the property's own date, like the business day itself.
const COUNTS: Record<string, SQL> = {
  units_active: sql`SELECT count(*)::int AS n FROM unit WHERE active`,
  users_active: sql`SELECT count(*)::int AS n FROM app_user WHERE active`,
  stays_in_house: sql`SELECT count(*)::int AS n FROM stay WHERE status = 'in_house'`,
  arrivals_today: sql`SELECT count(*)::int AS n FROM stay s JOIN property p ON p.id = s.property_id
    WHERE s.status <> 'cancelled' AND s.arrival = (now() AT TIME ZONE p.timezone)::date`,
  // Days the open business day is behind the property's date; no open day: no value.
  business_day_lag_days: sql`SELECT max(greatest(0, (now() AT TIME ZONE p.timezone)::date - b.day))::int AS n
    FROM business_day b JOIN property p ON p.id = b.property_id WHERE b.status <> 'closed'`,
  outbox_failed: sql`SELECT count(*)::int AS n FROM outbox_message WHERE status = 'failed'`,
};

/**
 * Owns metrics. A metric that fails is left out and logged; the beat still goes.
 * LicenceService is looked up lazily because it depends on this contributor.
 */
@Injectable()
export class MetricsContributor implements HeartbeatContributor {
  readonly name = 'metrics';
  private readonly logger = new Logger(MetricsContributor.name);

  constructor(
    @Inject(DB) private readonly db: Pick<Db, 'transaction'>,
    private readonly moduleRef: ModuleRef,
  ) {}

  async fields(): Promise<Partial<HeartbeatBody>> {
    const metrics: Record<string, number | string> = {};
    const keys = Object.keys(COUNTS);
    const settled = await Promise.allSettled(keys.map((key) => this.count(COUNTS[key])));
    settled.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        if (result.value !== null) metrics[keys[i]] = result.value;
      } else this.logger.warn(`Metric ${keys[i]} left out: ${(result.reason as Error)?.message}`);
    });
    try {
      metrics.licence_state = this.moduleRef.get(LicenceService, { strict: false }).snapshot().state;
    } catch (err) {
      this.logger.warn(`Metric licence_state left out: ${(err as Error)?.message}`);
    }
    return Object.keys(metrics).length > 0 ? { metrics } : {};
  }

  private count(query: SQL): Promise<number | null> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION READ ONLY`);
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${METRIC_STATEMENT_TIMEOUT_MS}`));
      const res = await tx.execute(query);
      const n = (res.rows[0] as { n?: unknown } | undefined)?.n;
      if (n === null || n === undefined) return null; // NULL aggregate: no value, nothing to warn about
      if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error('no count');
      return n;
    });
  }
}
