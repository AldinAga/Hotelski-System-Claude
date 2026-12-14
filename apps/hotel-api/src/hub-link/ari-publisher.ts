import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AriDay } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';
import { localDate } from '../inventory/inventory.service';
import { HubOutbox } from './hub-outbox.service';

export const ARI_LOCK_KEY = 7_301_023;
/** The most days @hotel/hub-protocol takes in one ari.delta (ari.ts); a larger delta goes as several. */
export const ARI_DAYS_PER_MESSAGE = 20_000;

/** Splits `days` into messages of at most `max` days. */
export function chunks<T>(days: T[], max = ARI_DAYS_PER_MESSAGE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < days.length; i += max) out.push(days.slice(i, i + max));
  return out;
}

type ChangedDay = {
  scope_kind: 'unit_type' | 'unit';
  scope_id: string;
  scope_key: string;
  day: string;
  available: number;
  price_minor: string | null;
  closed: boolean;
  hash: string;
};

/**
 * ARI for the hub. tick() takes a snapshot of today..today+365 for every
 * active unit type and every active unit without a type, read from
 * inventory_day (a day without a row has the scope's full total) and the
 * online rate plan's rate_day, without writing to either. Days whose hash
 * differs from hub_ari_sent go to the hub as ari.delta with a new revision.
 * The hotel has no min_stay, cta or ctd yet (rates_advanced): 1, false, false.
 */
@Injectable()
export class AriPublisher {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly property: PropertyContext,
    private readonly outbox: HubOutbox,
    private readonly audit: AuditService,
  ) {}

  /**
   * PUT /hub/online-plan: the rate plan whose prices ARI carries (null: none).
   * An unknown plan is 404 rate_plan_not_found, an inactive one 422 rate_plan_inactive.
   */
  async setOnlinePlan(ratePlanId: string | null, actor: AuthUser): Promise<{ ratePlanId: string | null }> {
    const propertyId = await this.property.id();
    await this.db.transaction(async (tx) => {
      if (ratePlanId !== null) {
        const { rows } = await tx.execute<{ active: boolean }>(
          sql`SELECT active FROM rate_plan WHERE property_id = ${propertyId} AND id = ${ratePlanId}`,
        );
        if (!rows[0]) throw new DomainError('rate_plan_not_found', 'Cenovnik ne postoji.', 404);
        if (!rows[0].active) throw new DomainError('rate_plan_inactive', 'Cenovnik nije aktivan.', 422);
      }
      await tx.execute(sql`
        INSERT INTO property_settings (property_id, public_rate_plan_id) VALUES (${propertyId}, ${ratePlanId})
        ON CONFLICT (property_id) DO UPDATE SET public_rate_plan_id = EXCLUDED.public_rate_plan_id, updated_at = now()`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'hub.online_plan',
        entity: 'property_settings',
        entityId: propertyId,
        after: { ratePlanId },
      });
    });
    return { ratePlanId };
  }

  /**
   * The number of days queued for the hub; 0 when nothing changed or the installation is not paired.
   * `full` sends every day regardless of hub_ari_sent (HubLinkService does it on each connect): a
   * database restored from a backup has an older hub_ari_sent than what the hub holds.
   */
  async tick(full = false): Promise<number> {
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      // One tick at a time: two at once would both queue the same changed days.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${ARI_LOCK_KEY})`);
      // An inactive online plan sells nothing: no prices, as without a plan.
      const { rows: props } = await tx.execute<{ timezone: string; plan: string | null; paired: boolean }>(sql`
        SELECT p.timezone,
               (SELECT s.public_rate_plan_id FROM property_settings s
                  JOIN rate_plan rp ON rp.property_id = s.property_id AND rp.id = s.public_rate_plan_id AND rp.active
                 WHERE s.property_id = p.id) AS plan,
               EXISTS (SELECT 1 FROM hub_link WHERE property_id = p.id) AS paired
          FROM property p WHERE p.id = ${propertyId}`);
      const { timezone, plan, paired } = props[0];
      if (!paired) return 0;
      const today = localDate(this.clock(), timezone);

      await tx.execute(sql`DELETE FROM hub_ari_sent WHERE property_id = ${propertyId} AND day < ${today}::date`);
      const { rows } = await tx.execute<ChangedDay>(sql`
        WITH live AS (
          SELECT 'unit_type' AS kind, t.id,
                 (SELECT count(*)::int FROM unit u WHERE u.property_id = t.property_id AND u.unit_type_id = t.id AND u.active) AS total
            FROM unit_type t WHERE t.property_id = ${propertyId} AND t.active
          UNION ALL
          SELECT 'unit', u.id, 1 FROM unit u WHERE u.property_id = ${propertyId} AND u.unit_type_id IS NULL AND u.active
        ), scope AS (
          SELECT kind, id, total, true AS live FROM live
          UNION ALL
          -- Sent before but no longer for sale (deactivated, or a unit that got a type): closed at 0 on the hub.
          SELECT DISTINCT split_part(sent.scope_key, ':', 1), split_part(sent.scope_key, ':', 2)::uuid, 0, false
            FROM hub_ari_sent sent
           WHERE sent.property_id = ${propertyId}
             AND sent.scope_key NOT IN (SELECT kind || ':' || id FROM live)
        ), snap AS (
          SELECT s.kind, s.id, s.kind || ':' || s.id AS scope_key, d::date AS day,
                 CASE WHEN s.live THEN greatest(coalesce(i.total, s.total) - coalesce(i.sold, 0) - coalesce(i.blocked, 0), 0) ELSE 0 END AS available,
                 CASE WHEN s.live THEN r.price_minor END AS price_minor,
                 NOT s.live OR coalesce(r.closed, false) AS closed
            FROM scope s
           CROSS JOIN generate_series(${today}::date, ${today}::date + 365, interval '1 day') AS d
            LEFT JOIN inventory_day i
                   ON i.property_id = ${propertyId} AND i.scope_kind = s.kind AND i.scope_id = s.id AND i.day = d::date
            LEFT JOIN rate_day r
                   ON r.property_id = ${propertyId} AND r.rate_plan_id = ${plan}::uuid
                  AND r.scope_kind = s.kind AND r.scope_id = s.id AND r.day = d::date
        ), hashed AS (
          SELECT snap.*, md5(concat_ws('|', available, coalesce(price_minor::text, '-'), closed)) AS hash FROM snap
        )
        SELECT h.kind AS scope_kind, h.id AS scope_id, h.scope_key, h.day::text AS day, h.available,
               h.price_minor::text AS price_minor, h.closed, h.hash
          FROM hashed h
          LEFT JOIN hub_ari_sent sent ON sent.property_id = ${propertyId} AND sent.scope_key = h.scope_key AND sent.day = h.day
         WHERE ${full} OR sent.hash IS DISTINCT FROM h.hash
         ORDER BY h.scope_key, h.day`);

      for (const part of chunks(rows)) {
        // Never below the wall clock in ms: a restore that rolls the sequence back still outranks
        // every revision the hub already holds. setval keeps the next one strictly greater.
        const { rows: seq } = await tx.execute<{ revision: string }>(sql`
          SELECT setval('hub_ari_revision',
                        greatest(nextval('hub_ari_revision'), (extract(epoch FROM clock_timestamp()) * 1000)::bigint))::text AS revision`);
        const revision = Number(seq[0].revision);
        const days: AriDay[] = part.map((r) => ({
          scope: r.scope_kind === 'unit_type' ? { unitTypeId: r.scope_id } : { unitId: r.scope_id },
          date: r.day,
          available: r.available,
          priceMinor: r.price_minor === null ? null : Number(r.price_minor),
          minStay: 1,
          closed: r.closed,
          cta: false,
          ctd: false,
        }));
        const sent = part.map((r) => ({ scope_key: r.scope_key, day: r.day, hash: r.hash }));
        await tx.execute(sql`
          INSERT INTO hub_ari_sent (property_id, scope_key, day, hash, revision)
          SELECT ${propertyId}::uuid, x.scope_key, x.day, x.hash, ${revision}::bigint
            FROM jsonb_to_recordset(${JSON.stringify(sent)}::jsonb) AS x(scope_key text, day date, hash text)
          ON CONFLICT (property_id, scope_key, day) DO UPDATE SET hash = EXCLUDED.hash, revision = EXCLUDED.revision`);
        await this.outbox.enqueue(tx, propertyId, {
          id: randomUUID(),
          type: 'ari.delta',
          at: this.clock().toISOString(),
          payload: { revision, days },
        });
      }
      return rows.length;
    });
  }
}
