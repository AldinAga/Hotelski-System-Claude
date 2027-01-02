import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { BusinessDayService } from '../business-day/business-day.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { asBody, isExclusionViolation, isUuid, optionalText, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';
import { EturistaService } from '../eturista/eturista.service';
import { HousekeepingService } from '../housekeeping/housekeeping.service';
import { ReservationsService, versionConflict, versionOf, type Actor } from '../reservations/reservations.service';

// Moving a guest who is in the house to another unit of the same type (recepcija gap, Task 2).
//
// Locks, in the global order of StayLifecycleService, never backwards:
//   0. the open business_day row FOR SHARE (BusinessDayService.lockOpen);
//   1. the reservation row FOR UPDATE, 1a. the stay row FOR UPDATE;
//   2. both unit rows FOR UPDATE in one statement ordered by id, so two moves A->B and B->A cannot deadlock.
// No inventory and no folio lock: the type does not change (inventory_day is untouched) and nothing is posted.
//
// stay.unit_id is always the current unit; stay_unit_move says where the stay was before and from which business day.

export interface MoveUnitResult {
  stayId: string;
  fromUnitId: string;
  toUnitId: string;
  effectiveDay: string;
  version: number;
  /** cleanliness of the target before the move; the screen warns on 'dirty', the move is not refused. */
  targetCleanliness: string;
}

const stayNotFound = () => new DomainError('stay_not_found', 'Boravak ne postoji.', 404);
const unitNotFound = (unitId: string) => new DomainError('unit_not_found', 'Jedinica ne postoji.', 404, { unitId });

@Injectable()
export class StayUnitMoveService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly days: BusinessDayService,
    private readonly reservations: ReservationsService,
    private readonly housekeeping: HousekeepingService,
    private readonly eturista: EturistaService,
  ) {}

  async move(stayId: string, body: unknown, actor: Actor): Promise<MoveUnitResult> {
    if (!isUuid(stayId)) throw stayNotFound();
    const b = asBody(body);
    if (typeof b.unitId !== 'string' || !isUuid(b.unitId)) throw validationFailed('unitId');
    const toUnitId = b.unitId.toLowerCase();
    const version = versionOf(b.version);
    const reason = optionalText(b, 'reason', 200) ?? null;
    const propertyId = await this.property.id();

    try {
      return await this.db.transaction(async (tx) => {
        const businessDate = await this.days.lockOpen(tx, propertyId, 'share');
        const { rows: found } = await tx.execute<{ reservation_id: string }>(
          sql`SELECT reservation_id FROM stay WHERE id = ${stayId} AND property_id = ${propertyId}`,
        );
        if (!found[0]) throw stayNotFound();
        const { rows: reservations } = await tx.execute<{ id: string; status: string; version: number }>(sql`
          SELECT id, status, version FROM reservation
           WHERE id = ${found[0].reservation_id} AND property_id = ${propertyId} FOR UPDATE`);
        const r = reservations[0];
        if (r.version !== version) throw versionConflict(r.version);
        const { rows: stays } = await tx.execute<{
          unit_type_id: string | null;
          unit_id: string | null;
          departure: string;
          status: string;
        }>(sql`
          SELECT unit_type_id, unit_id, departure::text AS departure, status
            FROM stay WHERE id = ${stayId} AND property_id = ${propertyId} FOR UPDATE`);
        const s = stays[0];
        if (s.status !== 'in_house' || !s.unit_id) {
          throw new DomainError('stay_not_in_house', 'Boravak nije u kući; jedinica se menja samo prijavljenom gostu.', 409, {
            status: s.status,
          });
        }
        if (r.status !== 'confirmed') {
          throw new DomainError('reservation_not_editable', 'Rezervacija nije potvrđena.', 409, { status: r.status });
        }
        const fromUnitId = s.unit_id;
        if (fromUnitId === toUnitId) throw new DomainError('unit_unchanged', 'Gost je već u toj jedinici.', 422, { unitId: toUnitId });

        const { rows: units } = await tx.execute<{ id: string; unit_type_id: string | null; active: boolean; cleanliness: string }>(sql`
          SELECT id, unit_type_id, active, cleanliness FROM unit
           WHERE property_id = ${propertyId} AND id IN (${fromUnitId}, ${toUnitId})
           ORDER BY id FOR UPDATE`);
        const target = units.find((u) => u.id === toUnitId);
        if (!target) throw unitNotFound(toUnitId);
        if (!target.active) throw new DomainError('unit_inactive', 'Jedinica je isključena.', 409, { unitId: toUnitId });
        if (s.unit_type_id === null || target.unit_type_id !== s.unit_type_id) {
          throw new DomainError('unit_type_mismatch', 'Jedinica nije tipa koji je rezervisan.', 422, {
            unitId: toUnitId,
            unitTypeId: s.unit_type_id,
          });
        }
        // Only the nights that remain: the ones already slept in the old unit do not matter to the new one.
        await this.reservations.assertNotBlocked(tx, propertyId, toUnitId, businessDate < s.departure ? businessDate : s.departure, s.departure);

        // The overlap constraint (stay_unit_no_overlap) is checked here, on the whole stay.
        await tx.execute(sql`UPDATE stay SET unit_id = ${toUnitId} WHERE id = ${stayId} AND property_id = ${propertyId}`);
        await tx.execute(sql`
          INSERT INTO stay_unit_move (property_id, stay_id, from_unit_id, to_unit_id, effective_day, reason, moved_by, moved_at)
          VALUES (${propertyId}, ${stayId}, ${fromUnitId}, ${toUnitId}, ${businessDate}::date, ${reason}, ${actor.id},
                  ${this.clock().toISOString()}::timestamptz)`);
        await this.housekeeping.onUnitVacated(tx, { propertyId, stayId, unitId: fromUnitId });
        // e-Turista: reports not yet sent follow the reporter of the new unit (owner or hotel); one UPDATE, never refuses.
        await this.eturista.onUnitMoved(tx, propertyId, stayId, fromUnitId, toUnitId);

        const next = r.version + 1;
        await tx.execute(sql`UPDATE reservation SET version = ${next} WHERE id = ${r.id} AND property_id = ${propertyId}`);
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'stay.move_unit',
          entity: 'stay',
          entityId: stayId,
          before: { unitId: fromUnitId, version: r.version },
          after: { unitId: toUnitId, version: next, effectiveDay: businessDate, reason },
        });
        return { stayId, fromUnitId, toUnitId, effectiveDay: businessDate, version: next, targetCleanliness: target.cleanliness };
      });
    } catch (err) {
      if (isExclusionViolation(err)) throw new DomainError('unit_taken', 'Jedinica je već zauzeta u tom periodu.', 409);
      throw err;
    }
  }
}
