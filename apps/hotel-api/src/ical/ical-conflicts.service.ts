import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { isUuid, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';

export type IcalConflictKind = 'stay' | 'type_full' | 'manual_block' | 'channels_overlap' | 'cancelled_on_channel' | 'rrule_ignored';

/** One open conflict of GET /ical/conflicts. */
export interface IcalConflictView {
  id: string;
  feedId: string;
  unitId: string;
  unitName: string;
  channel: string;
  kind: IcalConflictKind;
  /** First night and first free night, like an event. */
  nightFrom: string;
  nightTo: string;
  stayId: string | null;
  reservationId: string | null;
  reservationNumber: string | null;
  detectedAt: string;
}

type ConflictRow = {
  id: string;
  feed_id: string;
  unit_id: string;
  unit_name: string;
  channel: string;
  kind: IcalConflictKind;
  night_from: string;
  night_to: string;
  stay_id: string | null;
  reservation_id: string | null;
  reservation_number: string | null;
  detected_at: Date | string;
};

const conflictNotFound = () => new DomainError('ical_conflict_not_found', 'Stavka ne postoji.', 404);

/**
 * iCal conflicts for the front desk (phase 4i, Task 9). The reconciler opens and closes the kinds stay,
 * type_full, manual_block and channels_overlap by itself on every tick, and the sync closes rrule_ignored (an event with a RRULE we do not expand) when the RRULE or the event is gone,
 * so only cancelled_on_channel
 * ("Otkazano na kanalu?", Task 6) is closed by a person: the channel no longer has the booking we
 * converted, and the front desk decides (cancel our reservation on its own page, or keep it).
 */
@Injectable()
export class IcalConflictsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly property: PropertyContext,
    private readonly audit: AuditService,
  ) {}

  /** `status` is only `open` (the default): resolved conflicts are history, not work. */
  async list(status: unknown): Promise<IcalConflictView[]> {
    if (status !== undefined && status !== 'open') throw validationFailed('status');
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<ConflictRow>(sql`
      SELECT c.id, c.feed_id, c.unit_id, u.name AS unit_name, f.channel, c.kind,
             c.night_from::text AS night_from, c.night_to::text AS night_to,
             c.stay_id, c.reservation_id, r.number AS reservation_number, c.detected_at
        FROM ical_conflict c
        JOIN ical_feed f ON f.property_id = c.property_id AND f.id = c.feed_id
        JOIN unit u ON u.property_id = c.property_id AND u.id = c.unit_id
        LEFT JOIN reservation r ON r.property_id = c.property_id AND r.id = c.reservation_id
       WHERE c.property_id = ${propertyId} AND c.resolved_at IS NULL
       ORDER BY c.night_from, u.name, c.id`);
    return rows.map((r) => ({
      id: r.id,
      feedId: r.feed_id,
      unitId: r.unit_id,
      unitName: r.unit_name,
      channel: r.channel,
      kind: r.kind,
      nightFrom: r.night_from,
      nightTo: r.night_to,
      stayId: r.stay_id,
      reservationId: r.reservation_id,
      reservationNumber: r.reservation_number,
      detectedAt: new Date(r.detected_at).toISOString(),
    }));
  }

  /** Closes a cancelled_on_channel item. A second call changes nothing; the other kinds are 409. */
  async resolve(actor: AuthUser, id: string): Promise<void> {
    if (!isUuid(id)) throw conflictNotFound();
    const propertyId = await this.property.id();
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ kind: IcalConflictKind; resolved: boolean; unit_id: string; reservation_id: string | null }>(sql`
        SELECT kind, resolved_at IS NOT NULL AS resolved, unit_id, reservation_id
          FROM ical_conflict WHERE property_id = ${propertyId} AND id = ${id} FOR UPDATE`);
      const c = rows[0];
      if (!c) throw conflictNotFound();
      if (c.kind !== 'cancelled_on_channel') {
        throw new DomainError(
          'ical_conflict_automatic',
          'Ovu stavku zatvara sinhronizacija sama kad se uzrok ukloni.',
          409,
          { kind: c.kind },
        );
      }
      if (c.resolved) return;
      await tx.execute(sql`
        UPDATE ical_conflict SET resolved_at = ${this.clock().toISOString()}::timestamptz
         WHERE property_id = ${propertyId} AND id = ${id}`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'ical.conflict_resolve',
        entity: 'ical_conflict',
        entityId: id,
        after: { kind: c.kind, unitId: c.unit_id, reservationId: c.reservation_id },
      });
    });
  }
}
