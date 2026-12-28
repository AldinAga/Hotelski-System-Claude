import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { CLOCK, type Clock } from '../common/clock';
import { asBody, requireDate } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { localDate } from '../inventory/inventory.service';
import type { InHouseLock } from '../licensing/licence.guard';

/** The most rows of one list; a longer list is cut and `truncated` says so. */
export const BOARD_LIMIT = 500;

export interface BoardStay {
  stayId: string;
  reservationId: string;
  number: string;
  guest: string;
  unitId: string | null;
  unitName: string | null;
  unitTypeId: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  status: 'expected' | 'in_house';
  reservationStatus: string;
  /** The reservation's version, for the commands that need it (change-dates, move-unit, check-in). */
  version: number;
}

export interface FrontDeskBoard {
  /** The asked day, else the open business day, else the property's today. YYYY-MM-DD. */
  day: string;
  /** Expected, arrival = day. */
  arrivals: BoardStay[];
  /** Expected, arrival < day (the day is not closed yet). */
  overdueArrivals: BoardStay[];
  /** In house, departure <= day. */
  departures: BoardStay[];
  /** In house, departure > day. */
  inHouse: BoardStay[];
  /** At least one list was cut at BOARD_LIMIT rows. */
  truncated: boolean;
  /** Why both lists of arrivals are empty on purpose: the licence lock that hid them (InHouseLock), else null. */
  arrivalsHidden: InHouseLock['code'] | null;
}

interface Row {
  id: string;
  reservation_id: string;
  number: string;
  guest: string;
  unit_id: string | null;
  unit_name: string | null;
  unit_type_id: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  status: 'expected' | 'in_house';
  reservation_status: string;
  version: number;
  [column: string]: unknown;
}

/**
 * Arrivals, late arrivals, departures and guests in the house of one day, on one screen (hotel.core,
 * reservation.view, read only). One read-only snapshot, nothing is locked or written: a GET never opens the
 * business day (BusinessDayService.lockOpen is for transactions that write). Every query carries the property
 * of the request (PropertyContext), never one from the client.
 */
@Injectable()
export class FrontDeskService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly property: PropertyContext,
  ) {}

  /** `arrivalsHidden`: under a suspension or revocation (InHouseGate) the two lists of arrivals stay empty and the board says why. */
  async board(query: unknown, { arrivalsHidden }: { arrivalsHidden: InHouseLock['code'] | null }): Promise<FrontDeskBoard> {
    const inHouseOnly = arrivalsHidden !== null;
    const raw = asBody(query).day;
    const asked = raw === undefined ? undefined : requireDate({ day: raw }, 'day');
    const propertyId = await this.property.id();
    return this.db.transaction(
      async (tx) => {
        const day = asked ?? (await this.defaultDay(tx, propertyId));
        const [arrivals, overdueArrivals, departures, inHouse] = await Promise.all([
          inHouseOnly ? [] : this.list(tx, propertyId, 'expected', sql`s.arrival = ${day}::date`),
          inHouseOnly ? [] : this.list(tx, propertyId, 'expected', sql`s.arrival < ${day}::date`),
          this.list(tx, propertyId, 'in_house', sql`s.departure <= ${day}::date`),
          this.list(tx, propertyId, 'in_house', sql`s.departure > ${day}::date`),
        ]);
        const lists = [arrivals, overdueArrivals, departures, inHouse];
        return {
          day,
          arrivals: arrivals.slice(0, BOARD_LIMIT),
          overdueArrivals: overdueArrivals.slice(0, BOARD_LIMIT),
          departures: departures.slice(0, BOARD_LIMIT),
          inHouse: inHouse.slice(0, BOARD_LIMIT),
          truncated: lists.some((l) => l.length > BOARD_LIMIT),
          arrivalsHidden,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /** The open business day; without one the property's calendar date now (CLOCK, property timezone). */
  private async defaultDay(tx: Tx, propertyId: string): Promise<string> {
    const { rows: open } = await tx.execute<{ day: string }>(sql`
      SELECT day::text AS day FROM business_day WHERE property_id = ${propertyId} AND status = 'open'`);
    if (open[0]) return open[0].day;
    const { rows } = await tx.execute<{ timezone: string }>(sql`SELECT timezone FROM property WHERE id = ${propertyId}`);
    if (!rows[0]) throw new Error(`front desk: property ${propertyId} not found`);
    return localDate(this.clock(), rows[0].timezone);
  }

  /** One more row than BOARD_LIMIT is read, to tell "exactly the limit" from "cut". */
  private async list(tx: Tx, propertyId: string, status: 'expected' | 'in_house', when: SQL): Promise<BoardStay[]> {
    const { rows } = await tx.execute<Row>(sql`
      SELECT s.id, s.reservation_id, r.number, g.first_name || ' ' || g.last_name AS guest,
             s.unit_id, u.name AS unit_name, s.unit_type_id, s.arrival::text AS arrival, s.departure::text AS departure,
             s.adults, s.children, s.status, r.status AS reservation_status, r.version
        FROM stay s
        JOIN reservation r ON r.property_id = s.property_id AND r.id = s.reservation_id
        JOIN guest g ON g.property_id = r.property_id AND g.id = r.holder_guest_id
        LEFT JOIN unit u ON u.property_id = s.property_id AND u.id = s.unit_id
       WHERE s.property_id = ${propertyId} AND s.status = ${status}
         AND r.status NOT IN ('cancelled', 'no_show') AND ${when}
       ORDER BY u.name NULLS LAST, r.number, s.id
       LIMIT ${BOARD_LIMIT + 1}`);
    return rows.map((r) => ({
      stayId: r.id,
      reservationId: r.reservation_id,
      number: r.number,
      guest: r.guest,
      unitId: r.unit_id,
      unitName: r.unit_name,
      unitTypeId: r.unit_type_id,
      arrival: r.arrival,
      departure: r.departure,
      adults: r.adults,
      children: r.children,
      status: r.status,
      reservationStatus: r.reservation_status,
      version: r.version,
    }));
  }
}
