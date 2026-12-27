import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';
import { ICAL_MODULE } from '../ical/ical-feeds.service';
import { InventoryService, type Scope } from '../inventory/inventory.service';
import { LicenceService } from '../licensing/licence.service';
import { rangeOf } from '../rates/rates.service';

/** The most days one calendar request may cover. */
export const CALENDAR_MAX_DAYS = 62;

/**
 * A bar overlapping the range, with its real dates: arrival/departure and
 * from/to are not clipped to the range (the client clips for drawing).
 * reservationId, number and guest are null when the caller may not see guest
 * details (housekeeping).
 */
export type CalendarBar =
  | {
      kind: 'stay';
      stayId: string;
      reservationId: string | null;
      number: string | null;
      guest: string | null;
      arrival: string;
      departure: string;
      status: string;
      /** Present (true) only when an open iCal conflict names this stay or its reservation (phase 4i). */
      icalConflict?: true;
      /** The booked unit type (null for a stay without one); lets the screen drag the bar to a unit of the same type. */
      unitTypeId: string | null;
      /** The reservation's version, for POST /stays/:id/move-unit; null without guest details (that role cannot move). */
      version: number | null;
      /** Only on a moved stay: the nights on this bar's unit, [from, to). arrival and departure stay the stay's own. */
      segment?: { from: string; to: string };
      /** Only on a moved stay: this segment is a unit the guest has left (past nights). */
      movedOut?: true;
    }
  | {
      kind: 'block';
      blockId: string;
      from: string;
      to: string;
      reason: string;
      /** Only on a block with reason channel: the channels whose events hold it (ical_block_link). */
      channels?: string[];
      /**
       * Only on a block with reason channel: the unconverted events of the unit's import feeds that
       * overlap it, for POST /ical/events/:feedId/:key/convert. Empty without guest details.
       */
      events?: CalendarChannelEvent[];
    };

/** One channel event under a channel block: what "Pretvori u rezervaciju" needs (no UID, only its hash). */
export interface CalendarChannelEvent {
  feedId: string;
  key: string;
  channel: string;
  from: string;
  to: string;
}

export interface CalendarView {
  days: string[];
  availability: Array<{ scope: Scope; label: string; free: number[] }>;
  units: Array<{ id: string; name: string; unitTypeId: string | null; cleanliness: string; bars: CalendarBar[] }>;
  unassigned: Array<{
    stayId: string;
    reservationId: string | null;
    number: string | null;
    guest: string | null;
    unitTypeId: string;
    arrival: string;
    departure: string;
    /**
     * The reservation's version, for POST /stays/:id/assign-unit (optimistic
     * check); null without guest details (that role cannot assign).
     */
    version: number | null;
  }>;
}

export interface CalendarOptions {
  /** false: reservation id, number, guest name and version are null (housekeeping). */
  guestDetails: boolean;
}

interface UnitRow {
  id: string;
  name: string;
  unit_type_id: string | null;
  cleanliness: string;
  type_label: string | null;
  [column: string]: unknown;
}

interface LedgerRow {
  scope_kind: Scope['kind'];
  scope_id: string;
  day: string;
  total: number;
  sold: number;
  blocked: number;
  [column: string]: unknown;
}

interface BarRow {
  kind: 'stay' | 'block';
  id: string;
  reservation_id: string | null;
  number: string | null;
  guest: string | null;
  unit_id: string | null;
  unit_type_id: string | null;
  from_day: string;
  to_day: string;
  status: string | null;
  reason: string | null;
  version: number | null;
  ical_conflict: boolean;
  channels: string[] | null;
  [column: string]: unknown;
}

interface MoveRow {
  stay_id: string;
  from_unit_id: string;
  to_unit_id: string;
  effective_day: string;
  [column: string]: unknown;
}

interface ChannelEventRow extends CalendarChannelEvent {
  unit_id: string;
  [column: string]: unknown;
}

const DAY_MS = 86_400_000;

function daysOf(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t < Date.parse(`${to}T00:00:00Z`); t += DAY_MS) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * The front-desk calendar (read only). Five queries inside one read-only
 * snapshot, whatever the number of units: the active units, the stored
 * inventory_day rows of the range, the stays and blocks overlapping it (with
 * the iCal conflict mark and the channels of a channel block), the
 * unconverted iCal events of the range (phase 4i), and the unit moves of the
 * stays overlapping it (stay_unit_move; effective_day is the business day the
 * guest slept first in the new unit, so the old unit holds [arrival, effective_day)).
 * Nothing is written: a day without an inventory_day row counts the active
 * units now, which is exactly the total InventoryService.lockDays would
 * insert for it (no row also means nothing sold or blocked on that day).
 */
@Injectable()
export class CalendarService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly property: PropertyContext,
    private readonly inventory: InventoryService,
    private readonly licence: LicenceService,
  ) {}

  async view(fromRaw: unknown, toRaw: unknown, opts: CalendarOptions): Promise<CalendarView> {
    const { from, to } = rangeOf(fromRaw, toRaw, CALENDAR_MAX_DAYS);
    const propertyId = await this.property.id();
    const days = daysOf(from, to);

    const [unitRows, ledgerRows, barRows, eventRows, moveRows] = await this.db.transaction(
      async (tx) => {
        const units = await tx.execute<UnitRow>(sql`
          SELECT u.id, u.name, u.unit_type_id, u.cleanliness, ut.name->>'sr' AS type_label
            FROM unit u
            LEFT JOIN unit_type ut ON ut.property_id = u.property_id AND ut.id = u.unit_type_id
           WHERE u.property_id = ${propertyId} AND u.active
           ORDER BY u.name`);
        const ledger = await tx.execute<LedgerRow>(sql`
          SELECT scope_kind, scope_id, day::text AS day, total, sold, blocked
            FROM inventory_day
           WHERE property_id = ${propertyId} AND day >= ${from}::date AND day < ${to}::date`);
        const bars = await tx.execute<BarRow>(sql`
          SELECT 'stay' AS kind, s.id, s.reservation_id, r.number,
                 g.first_name || ' ' || g.last_name AS guest, s.unit_id, s.unit_type_id,
                 s.arrival::text AS from_day, s.departure::text AS to_day, s.status, NULL::text AS reason, r.version,
                 -- A cancelled_on_channel conflict names the reservation, not the stay.
                 EXISTS (SELECT 1 FROM ical_conflict c
                          WHERE c.property_id = s.property_id AND c.resolved_at IS NULL
                            AND (c.stay_id = s.id OR (c.stay_id IS NULL AND c.reservation_id = s.reservation_id))) AS ical_conflict,
                 NULL::text[] AS channels
            FROM stay s
            JOIN reservation r ON r.property_id = s.property_id AND r.id = s.reservation_id
            JOIN guest g ON g.property_id = r.property_id AND g.id = r.holder_guest_id
           WHERE s.property_id = ${propertyId} AND s.status NOT IN ('cancelled', 'no_show') AND r.status NOT IN ('cancelled', 'no_show')
             AND s.arrival < ${to}::date AND s.departure > ${from}::date
          UNION ALL
          SELECT 'block', b.id, NULL::uuid, NULL::text, NULL::text, b.unit_id, NULL::uuid,
                 lower(b.period)::text, upper(b.period)::text, NULL::text, b.reason, NULL::int,
                 false, l.channels
            FROM unit_block b
            LEFT JOIN ical_block_link l ON l.property_id = b.property_id AND l.block_id = b.id
           WHERE b.property_id = ${propertyId} AND b.period && daterange(${from}::date, ${to}::date)
          ORDER BY from_day, id`);
        // The keys convert needs. None for housekeeping (no guest details) and none without hotel.channels in a
        // VALID or GRACE licence: neither can convert. Only events convert would take: still in the channel's
        // last body and not ended by its first possible night (today, or the open business day after an
        // evening close; IcalConvertService refuses the rest with 409 ical_event_ended).
        const events =
          opts.guestDetails && this.licence.isModuleEnabled(ICAL_MODULE)
            ? await tx.execute<ChannelEventRow>(sql`
                SELECT f.unit_id, e.feed_id AS "feedId", e.key, f.channel,
                       e.night_from::text AS "from", e.night_to::text AS "to"
                  FROM ical_event e
                  JOIN ical_feed f ON f.property_id = e.property_id AND f.id = e.feed_id
                 WHERE e.property_id = ${propertyId} AND f.direction = 'import' AND e.reservation_id IS NULL
                   AND e.in_last_body
                   AND e.night_to > GREATEST(${await this.inventory.today(tx, propertyId)}::date,
                         COALESCE((SELECT day FROM business_day WHERE property_id = ${propertyId} AND status = 'open'), '-infinity'::date))
                   AND e.night_from < ${to}::date AND e.night_to > ${from}::date
                 ORDER BY e.night_from, f.channel, e.key`)
            : { rows: [] as ChannelEventRow[] };
        // Both property_id filters stay: the key of stay is id alone, so the join itself does not scope the move rows.
        const moves = await tx.execute<MoveRow>(sql`
          SELECT m.stay_id, m.from_unit_id, m.to_unit_id, m.effective_day::text AS effective_day
            FROM stay_unit_move m
            JOIN stay s ON s.id = m.stay_id
           WHERE m.property_id = ${propertyId} AND s.property_id = ${propertyId}
             AND s.arrival < ${to}::date AND s.departure > ${from}::date
           ORDER BY m.stay_id, m.effective_day, m.moved_at`);
        return [units.rows, ledger.rows, bars.rows, events.rows, moves.rows] as const;
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

    // Availability: one entry per scope that has an active unit.
    const scopes = new Map<string, { scope: Scope; label: string; total: number }>();
    for (const u of unitRows) {
      const scope: Scope = u.unit_type_id ? { kind: 'unit_type', id: u.unit_type_id } : { kind: 'unit', id: u.id };
      const key = `${scope.kind}:${scope.id}`;
      const entry = scopes.get(key);
      if (entry) entry.total += 1;
      else scopes.set(key, { scope, label: u.unit_type_id ? (u.type_label ?? u.name) : u.name, total: 1 });
    }
    const stored = new Map<string, LedgerRow>();
    for (const l of ledgerRows) stored.set(`${l.scope_kind}:${l.scope_id}:${l.day}`, l);
    const availability = [...scopes.entries()]
      .map(([key, { scope, label, total }]) => ({
        scope,
        label,
        free: days.map((day) => {
          const row = stored.get(`${key}:${day}`);
          return row ? row.total - row.sold - row.blocked : total;
        }),
      }))
      .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : a.scope.id < b.scope.id ? -1 : 1));

    // Bars keep their real dates (not clipped to [from, to)): a bar may start
    // before the first day or end after the last, and the client clips it for
    // drawing. That is how the screen knows a stay goes on beyond the range.
    const movesByStay = new Map<string, MoveRow[]>();
    for (const m of moveRows) push(movesByStay, m.stay_id, m);
    const barsByUnit = new Map<string, CalendarBar[]>();
    const unassigned: CalendarView['unassigned'] = [];
    for (const r of barRows) {
      const span = { from: r.from_day, to: r.to_day };
      if (r.kind === 'block') {
        const unitId = r.unit_id as string;
        const block: Extract<CalendarBar, { kind: 'block' }> = { kind: 'block', blockId: r.id, from: span.from, to: span.to, reason: r.reason as string };
        if (r.reason === 'channel') {
          block.channels = r.channels ?? [];
          block.events = eventRows
            .filter((e) => e.unit_id === unitId && e.from < span.to && e.to > span.from)
            .map((e) => ({ feedId: e.feedId, key: e.key, channel: e.channel, from: e.from, to: e.to }));
        }
        push(barsByUnit, unitId, block);
        continue;
      }
      const details = opts.guestDetails;
      const common = {
        stayId: r.id,
        reservationId: details ? (r.reservation_id as string) : null,
        number: details ? (r.number as string) : null,
        guest: details ? (r.guest as string) : null,
        arrival: span.from,
        departure: span.to,
      };
      if (r.unit_id) {
        const bar = {
          kind: 'stay' as const,
          ...common,
          status: r.status as string,
          unitTypeId: r.unit_type_id,
          version: details ? (r.version as number) : null,
          ...(r.ical_conflict ? { icalConflict: true as const } : {}),
        };
        const moved = movesByStay.get(r.id);
        if (!moved) {
          push(barsByUnit, r.unit_id, bar);
          continue;
        }
        // One segment per unit the stay slept in: [arrival, e1) on the first, [e_i, e_i+1) on the next, [e_n, departure) on the last.
        // A segment of no length (moved on the arrival day, or on the departure day) is left out.
        let unitId = moved[0].from_unit_id;
        let start = span.from;
        for (const m of moved) {
          if (start < m.effective_day) push(barsByUnit, unitId, { ...bar, segment: { from: start, to: m.effective_day }, movedOut: true as const });
          unitId = m.to_unit_id;
          start = m.effective_day;
        }
        if (start < span.to) push(barsByUnit, unitId, { ...bar, segment: { from: start, to: span.to } });
      } else
        unassigned.push({
          ...common,
          unitTypeId: r.unit_type_id as string,
          version: details ? (r.version as number) : null,
        });
    }

    return {
      days,
      availability,
      units: unitRows.map((u) => ({
        id: u.id,
        name: u.name,
        unitTypeId: u.unit_type_id,
        cleanliness: u.cleanliness,
        bars: barsByUnit.get(u.id) ?? [],
      })),
      unassigned,
    };
  }
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
