import { Inject, Injectable } from '@nestjs/common';
import type { AriDay, AriDelta } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import { DB, type Db, type Tx } from '../db/tokens';
import { NackError } from '../sync/handlers';

export type AriReason = 'min_stay' | 'closed' | 'cta' | 'ctd' | 'sold_out';

export interface AriSearchResult {
  unitTypeId: string;
  /** Units free on every night (0 when a night is unknown). */
  available: number;
  /** Sum of the nights' prices; null when a night has no price. */
  totalMinor: number | null;
  /** Minimum stay of the arrival day (preflight N11). */
  minStay: number | null;
  /** Why the stay cannot be requested; null when it can. */
  reason: null | AriReason;
}

export interface AriQuery {
  /** YYYY-MM-DD; departure after arrival. */
  arrival: string;
  departure: string;
  // Not used here: ARI carries no capacity. The public API (Task 5) checks
  // guests against the unit types of settings.public.
  adults: number;
  children: number;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const scopeKey = (s: AriDay['scope']) => ('unitTypeId' in s ? `unit_type:${s.unitTypeId}` : `unit:${s.unitId}`);

/** Each tenant's ARI (ari_day). Every query is filtered by the tenantId of the credential or public key. */
@Injectable()
export class AriStore {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The ari.delta handler: writes each day unless the stored one has the same or a newer revision. */
  async apply(tx: Tx, tenantId: string, msg: AriDelta): Promise<void> {
    const seen = new Set<string>();
    const rows = msg.payload.days.map((d, i) => {
      const key = scopeKey(d.scope);
      // Postgres refuses to upsert one row twice in a statement; a resend could never pass.
      if (seen.has(`${key}|${d.date}`)) throw new NackError('duplicate_day', `payload.days.${i}`);
      seen.add(`${key}|${d.date}`);
      return { scope_key: key, day: d.date, available: d.available, price_minor: d.priceMinor, min_stay: d.minStay, closed: d.closed, cta: d.cta, ctd: d.ctd };
    });
    await tx.execute(sql`
      INSERT INTO ari_day (tenant_id, scope_key, day, available, price_minor, min_stay, closed, cta, ctd, revision)
      SELECT ${tenantId}::uuid, x.scope_key, x.day, x.available, x.price_minor, x.min_stay, x.closed, x.cta, x.ctd, ${msg.payload.revision}::bigint
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS x(scope_key text, day date, available int, price_minor bigint, min_stay int, closed boolean, cta boolean, ctd boolean)
      ON CONFLICT (tenant_id, scope_key, day) DO UPDATE
         SET available = EXCLUDED.available, price_minor = EXCLUDED.price_minor, min_stay = EXCLUDED.min_stay,
             closed = EXCLUDED.closed, cta = EXCLUDED.cta, ctd = EXCLUDED.ctd,
             revision = EXCLUDED.revision, received_at = now()
       WHERE ari_day.revision < EXCLUDED.revision`);
  }

  /** The stay [arrival, departure) for every unit type of the tenant; a unit without a type is not sold online. */
  async search(tenantId: string, q: AriQuery): Promise<AriSearchResult[]> {
    if (!DATE.test(q.arrival) || !DATE.test(q.departure) || q.arrival >= q.departure) {
      throw new TypeError(`ari: invalid stay [${q.arrival}, ${q.departure})`);
    }
    const { rows } = await this.db.execute<{
      scope_key: string;
      nights_known: number;
      nights: number;
      available: number;
      closed: boolean;
      total: string | null;
      min_stay: number | null;
      cta: boolean | null;
      ctd: boolean | null;
    }>(sql`
      WITH stay AS (
        SELECT scope_key, count(*)::int AS nights_known, min(available) AS available, bool_or(closed) AS closed,
               CASE WHEN count(price_minor) = count(*) THEN sum(price_minor)::text END AS total
          FROM ari_day
         WHERE tenant_id = ${tenantId} AND scope_key LIKE 'unit_type:%'
           AND day >= ${q.arrival}::date AND day < ${q.departure}::date
         GROUP BY scope_key
      )
      SELECT s.*, (${q.departure}::date - ${q.arrival}::date) AS nights, a.min_stay, a.cta, d.ctd
        FROM stay s
        LEFT JOIN ari_day a ON a.tenant_id = ${tenantId} AND a.scope_key = s.scope_key AND a.day = ${q.arrival}::date
        LEFT JOIN ari_day d ON d.tenant_id = ${tenantId} AND d.scope_key = s.scope_key AND d.day = ${q.departure}::date
       ORDER BY s.scope_key`);
    return rows.map((r) => {
      const complete = r.nights_known === r.nights;
      const reason: AriSearchResult['reason'] = r.closed
        ? 'closed'
        : !complete || r.available < 1
          ? 'sold_out'
          : r.cta
            ? 'cta'
            : r.ctd
              ? 'ctd'
              : r.min_stay !== null && r.nights < r.min_stay
                ? 'min_stay'
                : null;
      return {
        unitTypeId: r.scope_key.slice('unit_type:'.length),
        available: complete ? r.available : 0,
        totalMinor: complete && r.total !== null ? Number(r.total) : null,
        minStay: r.min_stay,
        reason,
      };
    });
  }

  /** When the tenant's ARI last changed here; null when it never arrived. */
  async freshness(tenantId: string): Promise<Date | null> {
    const { rows } = await this.db.execute<{ at: Date | string | null }>(
      sql`SELECT max(received_at) AS at FROM ari_day WHERE tenant_id = ${tenantId}`,
    );
    const at = rows[0]?.at;
    return at === null || at === undefined ? null : new Date(at);
  }
}
