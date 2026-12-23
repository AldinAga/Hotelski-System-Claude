import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { CardLinkCancel } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import { BusinessDayService } from '../business-day/business-day.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { asBody, isExclusionViolation, isUuid, requireDate } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { HubOutbox } from '../hub-link/hub-outbox.service';
import { InventoryService } from '../inventory/inventory.service';
import { MAX_STAY_NIGHTS, validateStayDates, type StayDatesReason } from '../reservations/stay-dates';
import {
  ReservationsService,
  scopeOfStay,
  versionConflict,
  versionOf,
  type Actor,
  type StayStatus,
} from '../reservations/reservations.service';
import { addDays, daysOf } from './stay-lifecycle.service';

// Changing the arrival and/or departure of a stay (recepcija gap, Task 1).
//
// Locks, in the global order of StayLifecycleService, never backwards:
//   0. the open business_day row FOR SHARE (BusinessDayService.lockOpen);
//   1. the reservation row FOR UPDATE, 1a. the stay row FOR UPDATE;
//   2. the unit row FOR UPDATE (a stay with a unit), before its block and overlap checks;
//   3-4. the scope advisory lock and the inventory_day rows, through InventoryService.take,
//      the nights of one stay in day order.
//   5. the card_link rows of the reservation (the voiding UPDATE), after the reservation: payment.result and link
//      issuing take reservation, then card_link, in the same order (a reversed order deadlocks).
// No folio lock: the command only reads folio lines (posted nights).
//
// The preview is a GET and writes nothing: no lockOpen, no inventory_day rows, no audit.

export interface ChangeDatesPreview {
  businessDate: string;
  current: { arrival: string; departure: string };
  proposed: { arrival: string; departure: string };
  /** Nights priced today on the stay's plan; the nights it already has keep their agreed price. */
  nightsToAdd: Array<{ night: string; priceMinor: number }>;
  /** stay_night rows that go. */
  nightsToRemove: string[];
  /** nightsToRemove that already carry an accommodation line on the folio; not empty = refused. */
  postedNights: string[];
  /** Price of nightsToAdd minus the agreed price of nightsToRemove. */
  deltaMinor: number;
}

type StayRow = {
  id: string;
  reservation_id: string;
  unit_type_id: string | null;
  unit_id: string | null;
  rate_plan_id: string;
  arrival: string;
  departure: string;
  status: StayStatus;
};
type Range = { from: string; to: string };

const stayNotFound = () => new DomainError('stay_not_found', 'Boravak ne postoji.', 404);

/** Below every possible arrival: validateStayDates then never answers arrival_in_past (an in-house arrival is in the past). */
const NO_FLOOR = '1970-01-01';

const DATE_MESSAGES: Record<StayDatesReason, string> = {
  bad_date: 'Neispravan datum.',
  departure_not_after_arrival: 'Datum odlaska mora biti posle datuma dolaska.',
  arrival_in_past: 'Datum dolaska ne može biti u prošlosti.',
  too_long: `Boravak može trajati najviše ${MAX_STAY_NIGHTS} noći.`,
};

/** Runs of consecutive days (input ascending) as [from, to) ranges. */
function rangesOf(days: string[]): Range[] {
  const out: Range[] = [];
  for (const day of days) {
    const last = out[out.length - 1];
    if (last && last.to === day) last.to = addDays(day, 1);
    else out.push({ from: day, to: addDays(day, 1) });
  }
  return out;
}

/** A date from a query string or body: absent or empty keeps the stay's own. */
function optionalDate(raw: Record<string, unknown>, field: 'arrival' | 'departure'): string | undefined {
  if (raw[field] === undefined || raw[field] === '') return undefined;
  return requireDate(raw, field);
}

@Injectable()
export class StayDatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly days: BusinessDayService,
    private readonly inventory: InventoryService,
    private readonly reservations: ReservationsService,
    private readonly hub: HubOutbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** What change would do now, without doing it: reads only. A missing arrival or departure keeps the stay's own. */
  async preview(stayId: string, query: { arrival?: unknown; departure?: unknown }): Promise<ChangeDatesPreview> {
    if (!isUuid(stayId)) throw stayNotFound();
    const wanted = { arrival: optionalDate(query, 'arrival'), departure: optionalDate(query, 'departure') };
    const propertyId = await this.property.id();
    return this.db.transaction(
      async (tx) => {
        const s = await this.readStay(tx, propertyId, stayId);
        const { rows: res } = await tx.execute<{ status: string }>(
          sql`SELECT status FROM reservation WHERE id = ${s.reservation_id} AND property_id = ${propertyId}`,
        );
        const { rows: open } = await tx.execute<{ day: string }>(sql`
          SELECT day::text AS day FROM business_day WHERE property_id = ${propertyId} AND status = 'open'`);
        const businessDate = open[0]?.day ?? (await this.inventory.today(tx, propertyId));
        const { preview } = await this.evaluate(
          tx, propertyId, s, res[0].status, businessDate, wanted.arrival ?? s.arrival, wanted.departure ?? s.departure,
        );
        return preview;
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async change(
    stayId: string,
    body: unknown,
    actor: Actor,
  ): Promise<{ stayId: string; arrival: string; departure: string; version: number; deltaMinor: number }> {
    if (!isUuid(stayId)) throw stayNotFound();
    const b = asBody(body);
    const version = versionOf(b.version);
    const wanted = { arrival: optionalDate(b, 'arrival'), departure: optionalDate(b, 'departure') };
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
        const s = await this.readStay(tx, propertyId, stayId, true);

        const arrival = wanted.arrival ?? s.arrival;
        const departure = wanted.departure ?? s.departure;
        const { preview, add, remove } = await this.evaluate(tx, propertyId, s, r.status, businessDate, arrival, departure);
        if (arrival === s.arrival && departure === s.departure) {
          throw new DomainError('dates_unchanged', 'Datumi su isti kao pre.', 422);
        }
        if (preview.postedNights.length > 0) {
          throw new DomainError('nights_already_posted', 'Za neke noći je smeštaj već knjižen na folio.', 409, {
            nights: preview.postedNights,
          });
        }

        if (s.unit_id) {
          await tx.execute(sql`SELECT id FROM unit WHERE id = ${s.unit_id} AND property_id = ${propertyId} FOR UPDATE`);
          for (const range of add) {
            const { rows: blocks } = await tx.execute<{ id: string }>(sql`
              SELECT id FROM unit_block
               WHERE property_id = ${propertyId} AND unit_id = ${s.unit_id}
                 AND period && daterange(${range.from}::date, ${range.to}::date, '[)')
               ORDER BY lower(period) LIMIT 1`);
            if (blocks[0]) {
              throw new DomainError('unit_blocked', 'Jedinica je blokirana u tom periodu.', 409, {
                unitId: s.unit_id,
                blockId: blocks[0].id,
              });
            }
          }
        }

        // Inventory: the nights of this stay, in day order (the order other transactions lock them in).
        const scope = scopeOfStay(s);
        const ops = [
          ...remove.map((range) => ({ ...range, delta: -1 as const })),
          ...add.map((range) => ({ ...range, delta: 1 as const })),
        ].sort((x, y) => (x.from < y.from ? -1 : x.from > y.from ? 1 : 0));
        for (const op of ops) await this.inventory.take(tx, propertyId, scope, op.from, op.to, 'sold', op.delta);

        // The overlap constraint (stay_unit_no_overlap) is checked here, for the nights added.
        await tx.execute(sql`
          UPDATE stay SET arrival = ${arrival}::date, departure = ${departure}::date
           WHERE id = ${stayId} AND property_id = ${propertyId}`);
        if (preview.nightsToRemove.length > 0) {
          await tx.execute(sql`
            DELETE FROM stay_night
             WHERE property_id = ${propertyId} AND stay_id = ${stayId}
               AND day IN (${sql.join(preview.nightsToRemove.map((d) => sql`${d}::date`), sql`, `)})`);
        }
        if (preview.nightsToAdd.length > 0) {
          await tx.execute(sql`
            INSERT INTO stay_night (stay_id, property_id, day, price_minor, rate_plan_id)
            VALUES ${sql.join(
              preview.nightsToAdd.map((n) => sql`(${stayId}, ${propertyId}, ${n.night}::date, ${n.priceMinor}, ${s.rate_plan_id})`),
              sql`, `,
            )}`);
        }

        // A card link fixes its amount when issued, so an open one would ask the guest for the old amount (after a
        // shortening: too much). Void it here and withdraw it at the hub (card_link.cancel, the link's own stream, so
        // after its create); the front desk issues a new one. A paid link is never touched. A payment the hub took
        // before the cancel reached it still arrives as payment.result and is posted.
        const now = this.clock().toISOString();
        const { rows: voided } = await tx.execute<{ id: string; stay_id: string; amount_minor: string }>(sql`
          UPDATE card_link SET status = 'expired', decided_at = ${now}::timestamptz
           WHERE property_id = ${propertyId} AND reservation_id = ${r.id} AND status = 'pending'
          RETURNING id, stay_id, amount_minor::text AS amount_minor`);
        for (const l of voided) {
          await this.audit.record(tx, {
            propertyId,
            actorUserId: actor.id,
            action: 'card_link.expired',
            entity: 'card_link',
            entityId: l.id,
            before: { status: 'pending' },
            after: { status: 'expired', reason: 'stay_dates_changed', stayId: l.stay_id, amountMinor: Number(l.amount_minor) },
          });
          const cancel: CardLinkCancel = {
            id: randomUUID(),
            type: 'card_link.cancel',
            at: now,
            payload: { linkId: l.id, reason: 'stay_dates_changed' },
          };
          await this.hub.enqueue(tx, propertyId, cancel);
        }

        const next = r.version + 1;
        await tx.execute(sql`UPDATE reservation SET version = ${next} WHERE id = ${r.id} AND property_id = ${propertyId}`);
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'stay.change_dates',
          entity: 'stay',
          entityId: stayId,
          before: { arrival: s.arrival, departure: s.departure, version: r.version },
          after: {
            arrival,
            departure,
            version: next,
            businessDate,
            addedNights: preview.nightsToAdd,
            removedNights: preview.nightsToRemove,
            deltaMinor: preview.deltaMinor,
          },
        });
        return { stayId, arrival, departure, version: next, deltaMinor: preview.deltaMinor };
      });
    } catch (err) {
      if (isExclusionViolation(err)) throw new DomainError('unit_taken', 'Jedinica je već zauzeta u tom periodu.', 409);
      throw err;
    }
  }

  /**
   * The rules and the arithmetic shared by the preview and the change: what may be edited, the date rules, the nights
   * that come and go, the price of the new ones, and which of the going ones are already on the folio. Reads only.
   */
  private async evaluate(
    tx: Tx,
    propertyId: string,
    s: StayRow,
    reservationStatus: string,
    businessDate: string,
    arrival: string,
    departure: string,
  ): Promise<{ preview: ChangeDatesPreview; add: Range[]; remove: Range[] }> {
    if (s.status !== 'expected' && s.status !== 'in_house') {
      throw new DomainError('stay_not_editable', 'Datumi ovog boravka se ne mogu menjati.', 409, { status: s.status });
    }
    if (reservationStatus !== 'confirmed') {
      throw new DomainError('reservation_not_editable', 'Rezervacija nije potvrđena.', 409, { status: reservationStatus });
    }
    const valid = validateStayDates(arrival, departure, NO_FLOOR);
    if (!valid.ok) throw new DomainError(valid.reason, DATE_MESSAGES[valid.reason], 422, { field: valid.field });
    if (s.status === 'in_house') {
      if (arrival !== s.arrival) {
        throw new DomainError('arrival_change_in_house', 'Dolazak prijavljenog gosta se ne menja.', 422, { arrival: s.arrival });
      }
      if (departure < businessDate) {
        throw new DomainError(
          'departure_before_business_date',
          `Odlazak ne može biti pre otvorenog poslovnog dana (${businessDate}).`,
          422,
          { departure, businessDate },
        );
      }
    } else if (arrival < businessDate) {
      throw new DomainError(
        'arrival_before_business_date',
        `Datum dolaska je pre otvorenog poslovnog dana (${businessDate}).`,
        422,
        { arrival, businessDate },
      );
    }

    const oldDays = daysOf(s.arrival, s.departure);
    const newDays = daysOf(arrival, departure);
    const added = newDays.filter((d) => !oldDays.includes(d));
    const removed = oldDays.filter((d) => !newDays.includes(d));
    const add = rangesOf(added);
    const remove = rangesOf(removed);

    // The plan's long-stay discount (7 or 30 nights) follows the length of the whole new stay, as when booking;
    // only the added nights are priced now, the agreed ones keep their price (so they are not re-discounted).
    const scope = scopeOfStay(s);
    const nightsToAdd: Array<{ night: string; priceMinor: number }> = [];
    for (const range of add) {
      const priced = await this.reservations.quoteNights(
        tx, propertyId, s.rate_plan_id, scope, range.from, range.to, undefined, newDays.length,
      );
      nightsToAdd.push(...priced.map((n) => ({ night: n.day, priceMinor: n.priceMinor })));
    }

    let removedMinor = 0;
    let postedNights: string[] = [];
    if (removed.length > 0) {
      const list = sql.join(removed.map((d) => sql`${d}::date`), sql`, `);
      const { rows: prices } = await tx.execute<{ price_minor: string }>(sql`
        SELECT price_minor::text AS price_minor FROM stay_night
         WHERE property_id = ${propertyId} AND stay_id = ${s.id} AND day IN (${list})`);
      removedMinor = prices.reduce((sum, p) => sum + Number(p.price_minor), 0);
      const { rows: posted } = await tx.execute<{ night: string }>(sql`
        SELECT DISTINCT l.night::text AS night
          FROM folio_line l JOIN folio f ON f.id = l.folio_id AND f.property_id = l.property_id
         WHERE f.property_id = ${propertyId} AND f.stay_id = ${s.id}
           AND l.kind = 'accommodation' AND l.night IN (${list})
         ORDER BY night`);
      postedNights = posted.map((p) => p.night);
    }

    return {
      preview: {
        businessDate,
        current: { arrival: s.arrival, departure: s.departure },
        proposed: { arrival, departure },
        nightsToAdd,
        nightsToRemove: removed,
        postedNights,
        deltaMinor: nightsToAdd.reduce((sum, n) => sum + n.priceMinor, 0) - removedMinor,
      },
      add,
      remove,
    };
  }

  private async readStay(tx: Tx, propertyId: string, stayId: string, lock = false): Promise<StayRow> {
    const { rows } = await tx.execute<StayRow>(sql`
      SELECT id, reservation_id, unit_type_id, unit_id, rate_plan_id, arrival::text AS arrival, departure::text AS departure, status
        FROM stay WHERE id = ${stayId} AND property_id = ${propertyId}
        ${lock ? sql`FOR UPDATE` : sql``}`);
    if (!rows[0]) throw stayNotFound();
    return rows[0];
  }
}
