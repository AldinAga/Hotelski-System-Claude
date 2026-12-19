import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { RequestNew, RequestOutcome } from '@hotel/hub-protocol';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { parseKey } from '../common/idempotency';
import { asBody, isUuid, requireDate, requireOneOf, requireText, validationFailed, type Body } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { HubInboundRegistry } from '../hub-link/hub-inbound.registry';
import { HubOutbox } from '../hub-link/hub-outbox.service';
import { InventoryService, scopeFor, type Scope } from '../inventory/inventory.service';
import { OutboxService } from '../mail/outbox.service';
import { formatDay, type MailLanguage, type Template } from '../mail/templates';
import { GUARANTEES, MAX_GUESTS_PER_STAY, ReservationsService, type Guarantee } from '../reservations/reservations.service';
import { MAX_STAY_NIGHTS } from '../reservations/stay-dates';

export const BOOKING_ENGINE = 'hotel.booking_engine';

export const REQUEST_STATUSES = ['new', 'confirmed', 'offered_alternative', 'declined', 'expired'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
type Decided = Exclude<RequestStatus, 'new'>;

export interface BookingRequestView {
  id: string;
  source: 'website' | 'widget' | 'api';
  guest: { firstName: string; lastName: string; email: string; phone?: string };
  language: string;
  unitTypeId: string | null;
  unitTypeName: string | null;
  unitId: string | null;
  unitName: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  note: string | null;
  quotedTotalMinor: number | null;
  /** The nights of its reservation as booked (null until confirmed). */
  bookedTotalMinor: number | null;
  /** Booked total differs from the total the guest saw online; the confirm still went through (the front desk decides). */
  priceDiffers: boolean;
  status: RequestStatus;
  reservationId: string | null;
  reservationNumber: string | null;
  guarantee: Guarantee | null;
  receivedAt: string;
  decidedAt: string | null;
  /** From receipt to the decision, or to now while it is new. */
  waitingMinutes: number;
  /** New requests only (null once decided): whether every night still has a free unit, read without a lock. */
  stillAvailable: boolean | null;
}

export interface BookingRequestList {
  requests: BookingRequestView[];
  /** request_reply_hours: a new request waiting longer is late. */
  replyHours: number;
  /** What a confirm may choose (guarantee_options). */
  guaranteeOptions: Guarantee[];
  /** The active online rate plan (public_rate_plan_id), the one a confirm uses without a ratePlanId. */
  publicRatePlanId: string | null;
}

/** A row as the decisions and the deadlines read it. */
export type RequestRow = {
  id: string;
  property_id: string;
  hub_request_id: string;
  source: BookingRequestView['source'];
  guest: BookingRequestView['guest'];
  unit_type_id: string | null;
  unit_id: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  note: string | null;
  language: string;
  status: RequestStatus;
  decision_key: string | null;
};

/** The columns of RequestRow from `booking_request br`. */
export const REQUEST_COLUMNS = sql`br.id, br.property_id, br.hub_request_id, br.source, br.guest, br.unit_type_id, br.unit_id,
  br.arrival::text AS arrival, br.departure::text AS departure, br.adults, br.children, br.note, br.language, br.status, br.decision_key`;

const LIST_LIMIT = 500;

const requestNotFound = () => new DomainError('request_not_found', 'Zahtev ne postoji.', 404);
const requestDecided = () => new DomainError('request_decided', 'O ovom zahtevu je već odlučeno; osvežite prikaz.', 409);

export function waitingMinutes(received: Date, decided: Date | null, now: Date): number {
  return Math.max(0, Math.floor(((decided ?? now).getTime() - received.getTime()) / 60_000));
}

export const mailLanguage = (language: string): MailLanguage => (language === 'sr' ? 'sr' : 'en');

/** The front desk's offer, with what it proposes spelled out in the guest's language. */
export function offerMessage(
  lang: MailLanguage,
  message: string,
  p: { arrival?: string; departure?: string; unitTypeName?: string },
): string {
  const parts: string[] = [];
  if (p.arrival && p.departure) {
    parts.push(lang === 'sr' ? `od ${formatDay(p.arrival)}. do ${formatDay(p.departure)}.` : `from ${formatDay(p.arrival)} to ${formatDay(p.departure)}`);
  }
  if (p.unitTypeName) parts.push(p.unitTypeName);
  if (parts.length === 0) return message;
  const line = `${lang === 'sr' ? 'Predlog' : 'Suggestion'}: ${parts.join(', ')}`;
  return `${message}\n\n${line}${line.endsWith('.') ? '' : '.'}`;
}

/** The scope a request counts against; null when it names nothing this installation has. */
function scopeOfRequest(r: { unit_type_id: string | null; unit_id: string | null; unit_unit_type_id: string | null }): Scope | null {
  if (r.unit_type_id) return { kind: 'unit_type', id: r.unit_type_id };
  if (r.unit_id) return scopeFor(r.unit_id, r.unit_unit_type_id);
  return null;
}

/**
 * Booking requests from the hub (phase 3, Task 6). `request.new` is written
 * by the hub link's handler, which runs whatever the licence says (requests
 * are kept in safe mode and without the module); the routes decide.
 *
 * A decision locks the request row (FOR UPDATE) and checks status = 'new'
 * before anything else, so two decisions of one request never both win. Confirm
 * then books through ReservationsService.book in its own transaction (keyed by
 * channel 'hub' and the hub's request id, so a retry never makes a second
 * reservation) and records the decision after it (preflight N12).
 */
@Injectable()
export class BookingRequestsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly property: PropertyContext,
    private readonly audit: AuditService,
    private readonly inventory: InventoryService,
    private readonly reservations: ReservationsService,
    private readonly mail: OutboxService,
    private readonly hub: HubOutbox,
    private readonly registry: HubInboundRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register('request.new', (tx, propertyId, msg) => this.receive(tx, propertyId, msg));
  }

  /**
   * Stores the request once per hub request id. Never refuses its content: a
   * throw would leave the message unacked and the hub would resend it for ever,
   * so a type or unit this installation does not have is stored as none.
   */
  async receive(tx: Tx, propertyId: string, msg: RequestNew): Promise<void> {
    const p = msg.payload;
    // The protocol bounds neither guests nor nights; book() does (and adults is an int column), so such a
    // request could never be confirmed, and a stored one keeps the availability read in views() short.
    // Declined at once: throwing would mean no ACK and the hub resending for ever.
    const nights = (Date.parse(p.departure) - Date.parse(p.arrival)) / 86_400_000;
    if (p.adults > MAX_GUESTS_PER_STAY || p.children > MAX_GUESTS_PER_STAY || nights > MAX_STAY_NIGHTS) {
      await this.sendOutcome(tx, { hub_request_id: p.requestId, property_id: propertyId } as RequestRow, 'declined');
      return;
    }
    // Postgres text and jsonb refuse NUL; the protocol does not.
    const clean = (s: string) => s.replace(/\u0000/g, '');
    const exists = async (table: SQL, id: string | undefined): Promise<string | null> => {
      if (!id) return null;
      const { rows } = await tx.execute(sql`SELECT 1 FROM ${table} WHERE id = ${id} AND property_id = ${propertyId}`);
      return rows.length > 0 ? id : null;
    };
    const unitTypeId = await exists(sql`unit_type`, p.unitTypeId);
    const unitId = await exists(sql`unit`, p.unitId);
    const { language, ...rest } = p.guest;
    const guest = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, clean(v)]));
    await tx.execute(sql`
      INSERT INTO booking_request (property_id, hub_request_id, source, guest, unit_type_id, unit_id, arrival, departure,
                                   adults, children, note, language, quoted_total_minor, received_at)
      VALUES (${propertyId}, ${p.requestId}, ${p.source}, ${JSON.stringify(guest)}::jsonb, ${unitTypeId}, ${unitId},
              ${p.arrival}::date, ${p.departure}::date, ${p.adults}, ${p.children}, ${p.note === undefined ? null : clean(p.note)}, ${language},
              ${p.quotedTotalMinor}, ${p.receivedAt}::timestamptz)
      ON CONFLICT (property_id, hub_request_id) DO NOTHING`);
  }

  async list(statusRaw: unknown): Promise<BookingRequestList> {
    let status: RequestStatus | null = null;
    if (statusRaw !== undefined) status = requireOneOf({ status: statusRaw }, 'status', REQUEST_STATUSES);
    const propertyId = await this.property.id();
    return this.db.transaction(
      async (tx) => {
        const settings = await this.settings(tx, propertyId);
        const views = await this.views(tx, propertyId, status === null ? sql`true` : sql`br.status = ${status}`);
        return { requests: views, ...settings };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async countNew(): Promise<{ new: number }> {
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM booking_request WHERE property_id = ${propertyId} AND status = 'new'`,
    );
    return { new: rows[0].n };
  }

  async confirm(id: string, body: unknown, actor: AuthUser): Promise<BookingRequestView> {
    const b = asBody(body);
    const guarantee = requireOneOf(b, 'guarantee', GUARANTEES);
    const bodyPlanId = uuidOf(b, 'ratePlanId', false);
    const unitId = uuidOf(b, 'unitId', false);
    return this.decide(id, b, 'confirmed', actor, async (tx, propertyId, r) => {
      const settings = await this.settings(tx, propertyId);
      if (!settings.guaranteeOptions.includes(guarantee)) throw validationFailed('guarantee');
      // Without a choice: the plan the guest saw prices from online (Task 4).
      const ratePlanId = bodyPlanId ?? settings.publicRatePlanId;
      if (!ratePlanId) throw validationFailed('ratePlanId');
      const stayUnit = unitId ?? r.unit_id ?? undefined;
      if (!r.unit_type_id && !stayUnit) throw validationFailed('unitId', 'Zahtev nema tip jedinice; izaberite jedinicu.');
      // Its own transaction (another connection) while this one holds the request row.
      const booked = await this.reservations.book(
        {
          source: r.source,
          channel: 'hub',
          externalId: r.hub_request_id,
          holder: { ...r.guest, language: r.language },
          ...(r.note ? { note: r.note } : {}),
          guarantee,
          stays: [
            {
              ...(r.unit_type_id ? { unitTypeId: r.unit_type_id } : {}),
              ...(stayUnit ? { unitId: stayUnit } : {}),
              arrival: r.arrival,
              departure: r.departure,
              adults: r.adults,
              children: r.children,
              ratePlanId,
            },
          ],
        },
        actor,
      );
      return {
        reservation: { id: booked.reservationId, number: booked.number, guarantee },
        audit: { reservationId: booked.reservationId, guarantee },
      };
    });
  }

  async offerAlternative(id: string, body: unknown, actor: AuthUser): Promise<BookingRequestView> {
    const b = asBody(body);
    const message = requireText(b, 'message', 2000);
    const arrival = b.arrival === undefined || b.arrival === null ? undefined : requireDate(b, 'arrival');
    const departure = b.departure === undefined || b.departure === null ? undefined : requireDate(b, 'departure');
    if ((arrival === undefined) !== (departure === undefined)) throw validationFailed(arrival === undefined ? 'arrival' : 'departure');
    if (arrival !== undefined && departure! <= arrival) throw validationFailed('departure');
    const unitTypeId = uuidOf(b, 'unitTypeId', false);
    return this.decide(id, b, 'offered_alternative', actor, async (tx, propertyId, r) => {
      let unitTypeName: string | undefined;
      if (unitTypeId) {
        const { rows } = await tx.execute<{ name: Record<string, string> }>(
          sql`SELECT name FROM unit_type WHERE id = ${unitTypeId} AND property_id = ${propertyId}`,
        );
        if (!rows[0]) throw validationFailed('unitTypeId');
        unitTypeName = rows[0].name[mailLanguage(r.language)] ?? rows[0].name.sr;
      }
      const text = offerMessage(mailLanguage(r.language), message, { arrival, departure, unitTypeName });
      await this.mailGuest(tx, r, 'booking_request_alternative', text);
      return { audit: { message, arrival: arrival ?? null, departure: departure ?? null, unitTypeId: unitTypeId ?? null } };
    });
  }

  async decline(id: string, body: unknown, actor: AuthUser): Promise<BookingRequestView> {
    const b = asBody(body);
    const reason = requireText(b, 'reason', 2000);
    return this.decide(id, b, 'declined', actor, async (tx, _propertyId, r) => {
      await this.mailGuest(tx, r, 'booking_request_declined', reason);
      return { audit: { reason } };
    });
  }

  /** Queues the guest's e-mail about the request (one per template and request). */
  async mailGuest(tx: Tx, r: RequestRow, template: Template, message: string | null): Promise<void> {
    const { rows } = await tx.execute<{ name: string; email: string | null; phone: string | null }>(sql`
      SELECT p.name, lp.email, lp.phone FROM property p
        LEFT JOIN legal_profile lp ON lp.property_id = p.id
       WHERE p.id = ${r.property_id}`);
    const c = rows[0];
    await this.mail.enqueue(tx, r.property_id, {
      template,
      reservationId: null,
      recipient: r.guest.email,
      key: `${template}:${r.id}`,
      payload: {
        propertyName: c.name,
        propertyEmail: c.email,
        propertyPhone: c.phone,
        language: mailLanguage(r.language),
        guestName: `${r.guest.firstName} ${r.guest.lastName}`,
        arrival: r.arrival,
        departure: r.departure,
        adults: r.adults,
        children: r.children,
        message,
      },
    });
  }

  /** The reservation a confirm of this request already made (book() is keyed by channel hub + the hub id). */
  private async bookedFor(tx: Tx, r: RequestRow): Promise<{ id: string; number: string; guarantee: Guarantee } | null> {
    const { rows } = await tx.execute<{ id: string; number: string; guarantee: Guarantee }>(sql`
      SELECT id, number, guarantee FROM reservation
       WHERE property_id = ${r.property_id} AND channel = 'hub' AND external_id = ${r.hub_request_id}`);
    return rows[0] ?? null;
  }

  /** Tells the hub what became of the request (its own stream: request:<hub id>). */
  async sendOutcome(tx: Tx, r: RequestRow, status: Decided, reservationNumber?: string): Promise<void> {
    const msg: RequestOutcome = {
      id: randomUUID(),
      type: 'request.outcome',
      at: this.clock().toISOString(),
      payload: { requestId: r.hub_request_id, status, ...(reservationNumber ? { reservationNumber } : {}) },
    };
    await this.hub.enqueue(tx, r.property_id, msg);
  }

  /**
   * One decision: lock the row, refuse anything but a new request (the same
   * key and outcome again answers with the decision), run `act`, then record
   * the decision and tell the hub, all in this transaction.
   */
  private async decide(
    id: string,
    b: Body,
    outcome: Decided,
    actor: AuthUser,
    act: (
      tx: Tx,
      propertyId: string,
      r: RequestRow,
    ) => Promise<{ reservation?: { id: string; number: string; guarantee: Guarantee }; audit: Record<string, unknown> }>,
  ): Promise<BookingRequestView> {
    const key = parseKey(b);
    if (!isUuid(id)) throw requestNotFound();
    const propertyId = await this.property.id();
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<RequestRow>(
        sql`SELECT ${REQUEST_COLUMNS} FROM booking_request br WHERE br.id = ${id} AND br.property_id = ${propertyId} FOR UPDATE`,
      );
      const r = rows[0];
      if (!r) throw requestNotFound();
      if (r.status !== 'new') {
        // The same key again answers with what it decided (a decline may have closed it as confirmed).
        if (r.decision_key === key) return;
        throw requestDecided();
      }
      // A confirm whose book() committed but whose own transaction failed left the request new with a
      // reservation: the guest already has it, so any other decision closes the request as confirmed.
      const booked = outcome === 'confirmed' ? null : await this.bookedFor(tx, r);
      const final: Decided = booked ? 'confirmed' : outcome;
      const done = booked ? { reservation: booked, audit: { reservationId: booked.id, adopted: true } } : await act(tx, propertyId, r);
      const now = this.clock().toISOString();
      await tx.execute(sql`
        UPDATE booking_request
           SET status = ${final}, decided_at = ${now}::timestamptz, decided_by = ${actor.id}, decision_key = ${key},
               reservation_id = ${done.reservation?.id ?? null}::uuid, guarantee = ${done.reservation?.guarantee ?? null}
         WHERE id = ${id} AND property_id = ${propertyId}`);
      await this.sendOutcome(tx, r, final, done.reservation?.number);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: `booking_request.${final}`,
        entity: 'booking_request',
        entityId: id,
        before: { status: 'new' },
        after: { status: final, ...done.audit },
      });
    });
    return (await this.db.transaction((tx) => this.views(tx, propertyId, sql`br.id = ${id}`)))[0];
  }

  private async settings(
    tx: Tx,
    propertyId: string,
  ): Promise<{ replyHours: number; guaranteeOptions: Guarantee[]; publicRatePlanId: string | null }> {
    // An inactive online plan counts as none, as in ARI (AriPublisher).
    const { rows } = await tx.execute<{ reply: number; options: Guarantee[]; plan: string | null }>(sql`
      SELECT s.request_reply_hours AS reply, array_to_json(s.guarantee_options) AS options, rp.id AS plan
        FROM property_settings s
        LEFT JOIN rate_plan rp ON rp.property_id = s.property_id AND rp.id = s.public_rate_plan_id AND rp.active
       WHERE s.property_id = ${propertyId}`);
    const r = rows[0];
    return r
      ? { replyHours: r.reply, guaranteeOptions: r.options, publicRatePlanId: r.plan }
      : { replyHours: 2, guaranteeOptions: ['pay_at_hotel'], publicRatePlanId: null };
  }

  private async views(tx: Tx, propertyId: string, where: SQL): Promise<BookingRequestView[]> {
    type Row = {
      id: string;
      source: BookingRequestView['source'];
      guest: BookingRequestView['guest'];
      unit_type_id: string | null;
      unit_type_name: string | null;
      unit_id: string | null;
      unit_name: string | null;
      unit_unit_type_id: string | null;
      arrival: string;
      departure: string;
      adults: number;
      children: number;
      note: string | null;
      language: string;
      quoted_total_minor: string | null;
      booked_total_minor: string | null;
      status: RequestStatus;
      reservation_id: string | null;
      reservation_number: string | null;
      guarantee: Guarantee | null;
      received_at: Date;
      decided_at: Date | null;
    };
    const { rows } = await tx.execute<Row>(sql`
      SELECT br.id, br.source, br.guest, br.unit_type_id, ut.name ->> 'sr' AS unit_type_name, br.unit_id, u.name AS unit_name,
             u.unit_type_id AS unit_unit_type_id, br.arrival::text AS arrival, br.departure::text AS departure, br.adults,
             br.children, br.note, br.language, br.quoted_total_minor::text AS quoted_total_minor,
             (SELECT sum(sn.price_minor) FROM stay s JOIN stay_night sn ON sn.stay_id = s.id AND sn.property_id = s.property_id
               WHERE s.reservation_id = br.reservation_id AND s.property_id = br.property_id)::text AS booked_total_minor,
             br.status, br.reservation_id,
             r.number AS reservation_number, br.guarantee, br.received_at, br.decided_at
        FROM booking_request br
        LEFT JOIN unit_type ut ON ut.id = br.unit_type_id AND ut.property_id = br.property_id
        LEFT JOIN unit u ON u.id = br.unit_id AND u.property_id = br.property_id
        LEFT JOIN reservation r ON r.id = br.reservation_id AND r.property_id = br.property_id
       WHERE br.property_id = ${propertyId} AND ${where}
       ORDER BY (br.status = 'new') DESC, br.received_at, br.id
       LIMIT ${LIST_LIMIT}`);
    const now = this.clock();
    const out: BookingRequestView[] = [];
    for (const r of rows) {
      let stillAvailable: boolean | null = null;
      if (r.status === 'new') {
        const scope = scopeOfRequest(r);
        stillAvailable =
          scope !== null &&
          (await this.inventory.availableDays(tx, propertyId, scope, r.arrival, r.departure)).every((d) => d.sold + d.blocked < d.total);
      }
      const received = new Date(r.received_at);
      const decided = r.decided_at === null ? null : new Date(r.decided_at);
      const quoted = r.quoted_total_minor === null ? null : Number(r.quoted_total_minor);
      const booked = r.booked_total_minor === null ? null : Number(r.booked_total_minor);
      out.push({
        id: r.id,
        source: r.source,
        guest: r.guest,
        language: r.language,
        unitTypeId: r.unit_type_id,
        unitTypeName: r.unit_type_name,
        unitId: r.unit_id,
        unitName: r.unit_name,
        arrival: r.arrival,
        departure: r.departure,
        adults: r.adults,
        children: r.children,
        note: r.note,
        quotedTotalMinor: quoted,
        bookedTotalMinor: booked,
        priceDiffers: quoted !== null && booked !== null && quoted !== booked,
        status: r.status,
        reservationId: r.reservation_id,
        reservationNumber: r.reservation_number,
        guarantee: r.guarantee,
        receivedAt: received.toISOString(),
        decidedAt: decided === null ? null : decided.toISOString(),
        waitingMinutes: waitingMinutes(received, decided, now),
        stillAvailable,
      });
    }
    return out;
  }
}

/** A uuid field; absent or null is undefined unless `required`. */
function uuidOf(b: Body, field: string, required: boolean): string | undefined {
  const v = b[field];
  if ((v === undefined || v === null) && !required) return undefined;
  if (typeof v !== 'string' || !isUuid(v)) throw validationFailed(field);
  return v.toLowerCase();
}
