import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { DomainError } from '../common/domain-error';
import { asBody, isExclusionViolation, isUuid } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { CLOCK, type Clock } from '../common/clock';
import { DB, type Db } from '../db/tokens';
import { InventoryService } from '../inventory/inventory.service';
import { lockExternalKey, ReservationsService, type BookResult } from '../reservations/reservations.service';
import { IcalReconciler, relinkConverted } from './ical-reconciler';

const KEY_RE = /^[0-9a-f]{64}$/;
const eventNotFound = () => new DomainError('ical_event_not_found', 'Događaj ne postoji.', 404);

/**
 * "Pretvori u rezervaciju" (phase 4i, Task 6, R10): a channel event of an import feed becomes a
 * reservation through ReservationsService (source ota, channel of the feed, externalId
 * ical:<feedId>:<key>). The unit and the nights come from the event, never from the body; the
 * arrival is max(event start, today). One transaction, in ReservationsService's lock order: the
 * (channel, externalId) advisory lock, the unit row and the unit's feeds (reconcileUnit), the scope
 * and days, then book. reconcileUnit skips the event, so its nights are given back before book
 * takes them; a refusal of book rolls everything back and the block stays.
 */
@Injectable()
export class IcalConvertService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly property: PropertyContext,
    private readonly inventory: InventoryService,
    private readonly reconciler: IcalReconciler,
    private readonly reservations: ReservationsService,
  ) {}

  async convert(actor: AuthUser, feedId: string, key: string, body: unknown): Promise<BookResult> {
    if (!isUuid(feedId) || !KEY_RE.test(key)) throw eventNotFound();
    const feed = feedId.toLowerCase();
    // Only these fields are taken from the body; dates, unit, source and channel are the event's.
    const b = asBody(body);
    const propertyId = await this.property.id();
    try {
      return await this.db.transaction(async (tx) => {
        const { rows: feeds } = await tx.execute<{ unit_id: string; channel: string }>(sql`
          SELECT unit_id, channel FROM ical_feed WHERE property_id = ${propertyId} AND id = ${feed} AND direction = 'import'`);
        const f = feeds[0];
        if (!f) throw eventNotFound();
        const externalId = `ical:${feed}:${key}`;

        await lockExternalKey(tx, propertyId, f.channel, externalId);
        await tx.execute(sql`SELECT 1 FROM unit WHERE id = ${f.unit_id} AND property_id = ${propertyId} FOR UPDATE`);
        await tx.execute(sql`SELECT 1 FROM ical_feed WHERE property_id = ${propertyId} AND id = ${feed} FOR UPDATE`);
        // Converted before: the same reservation, no block touched; 409 ical_reservation_cancelled when it was cancelled since.
        // An event released and seen again is a new row without the link: it gets it back while the
        // reservation is live, so the reconciler stops calling our own stay a conflict.
        const existing = await this.reservations.findExternal(tx, propertyId, { channel: f.channel, externalId });
        if (existing) {
          // A cancelled reservation is not an answer: 201 with it would tell the front desk the nights are held.
          // The event's nights are a block again; the same event cannot be converted twice (one externalId).
          const { rows: st } = await tx.execute<{ status: string }>(sql`
            SELECT status FROM reservation WHERE property_id = ${propertyId} AND id = ${existing.reservationId}`);
          if (st[0]?.status !== 'confirmed') {
            throw new DomainError(
              'ical_reservation_cancelled',
              'Ovaj događaj je već pretvoren u rezervaciju koja je otkazana; napravite novu rezervaciju ručno.',
              409,
              { reservationId: existing.reservationId },
            );
          }
          await relinkConverted(tx, propertyId, feed, this.clock().toISOString());
          return existing;
        }

        const { rows: events } = await tx.execute<{ from: string; to: string }>(sql`
          SELECT night_from::text AS "from", night_to::text AS "to"
            FROM ical_event WHERE property_id = ${propertyId} AND feed_id = ${feed} AND key = ${key}`);
        const e = events[0];
        if (!e) throw eventNotFound();
        // The first night book accepts: not before today, nor before the open business day (after an
        // evening close that is tomorrow); book refuses an earlier arrival.
        const today = await this.inventory.today(tx, propertyId);
        const { rows: open } = await tx.execute<{ day: string }>(sql`
          SELECT day::text AS day FROM business_day WHERE property_id = ${propertyId} AND status = 'open'`);
        const first = [e.from, today, open[0]?.day ?? today].reduce((a, c) => (c > a ? c : a));
        if (e.to <= first) throw new DomainError('ical_event_ended', 'Događaj je završen i ne može se pretvoriti u rezervaciju.', 409);

        await this.reconciler.reconcileUnit(tx, propertyId, f.unit_id, { skip: { feedId: feed, key } });
        const result = await this.reservations.bookWithin(
          tx,
          propertyId,
          {
            source: 'ota',
            channel: f.channel,
            externalId,
            holder: b.holder,
            note: b.note,
            stays: [
              {
                unitId: f.unit_id,
                arrival: first,
                departure: e.to,
                adults: b.adults,
                children: b.children,
                ratePlanId: b.ratePlanId,
              },
            ],
          },
          actor,
          // The channel has confirmed the stay to the guest; our total is not the channel's price.
          { skipConfirmation: true },
        );
        await tx.execute(sql`
          UPDATE ical_event SET reservation_id = ${result.reservationId}
           WHERE property_id = ${propertyId} AND feed_id = ${feed} AND key = ${key}`);
        return result;
      });
    } catch (err) {
      if (isExclusionViolation(err)) throw new DomainError('unit_taken', 'Jedinica je već zauzeta u tom periodu.', 409);
      throw err;
    }
  }
}
