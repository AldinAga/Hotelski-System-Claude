import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { CardLinkCreate, PaymentResult } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import { BusinessDayService } from '../business-day/business-day.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { parseKey, requestHash } from '../common/idempotency';
import { asBody, isUniqueViolation, isUuid, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { constraintOf, FolioService, keyReused, MAX_AMOUNT_MINOR, minorFrom, type Written } from '../folio/folio.service';
import { TrainingModeService } from '../folio/training-mode.service';
import { HubInboundRegistry } from '../hub-link/hub-inbound.registry';
import { HubOutbox } from '../hub-link/hub-outbox.service';
import { OutboxService } from '../mail/outbox.service';
import type { Actor } from '../reservations/reservations.service';

export const CARD_PAYMENTS = 'hotel.card_payments';
/** A link lives at most a week. */
export const MAX_LINK_HOURS = 168;

export type CardLinkStatus = 'pending' | 'paid' | 'failed' | 'expired';

export interface CardLinkView {
  id: string;
  stayId: string;
  status: CardLinkStatus;
  amountMinor: number;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
  paymentId: string | null;
  /**
   * A paid link the front desk must look at: reservation_cancelled (no automatic refund), folio_closed
   * (not posted), amount_mismatch (the hub reported another amount; not posted) or link_voided (the link was
   * voided when the stay's dates changed, yet the guest paid it: posted, the amount may not match what is now owed).
   */
  problem: 'reservation_cancelled' | 'folio_closed' | 'amount_mismatch' | 'link_voided' | null;
}

type LinkRow = {
  id: string;
  stay_id: string;
  status: CardLinkStatus;
  amount_minor: string;
  expires_at: Date | string;
  created_at: Date | string;
  decided_at: Date | string | null;
  payment_id: string | null;
  problem: CardLinkView['problem'];
};

const LINK_COLUMNS = sql`id, stay_id, status, amount_minor::text AS amount_minor, expires_at, created_at, decided_at, payment_id, problem`;

function view(r: LinkRow): CardLinkView {
  return {
    id: r.id,
    stayId: r.stay_id,
    status: r.status,
    amountMinor: minorFrom(r.amount_minor),
    expiresAt: new Date(r.expires_at).toISOString(),
    createdAt: new Date(r.created_at).toISOString(),
    decidedAt: r.decided_at === null ? null : new Date(r.decided_at).toISOString(),
    paymentId: r.payment_id,
    problem: r.problem,
  };
}

/** The guest's link: the hub web origin from pairing (hub_link.public_base_url, preflight N22), the token, English as ?lang=en. */
export function paymentUrl(publicBaseUrl: string, token: string, language: 'sr' | 'en'): string {
  return `${publicBaseUrl.replace(/\/+$/, '')}/placanje/${encodeURIComponent(token)}${language === 'en' ? '?lang=en' : ''}`;
}

const reservationNotFound = () => new DomainError('reservation_not_found', 'Rezervacija ne postoji.', 404);

/**
 * Card payment links through the hub (phase 3, Task 14).
 *
 * POST /reservations/:id/card-link makes a link for the amount the guest owes
 * (the reservation's nights minus its payments, as the IPS QR counts it), or a
 * smaller amount the front desk types; never more, never the online quote. The
 * token is made here and travels only in the guest's e-mail; the hub gets its
 * sha256 (card_link.create). One pending link per reservation, so a second
 * live one cannot be paid twice. A change of the stay's dates, a cancelled
 * reservation and a no-show of the link's stay withdraw a link (voidPendingCardLinks, card_link.cancel); a live
 * link otherwise ends at the hub.
 *
 * payment.result (registered with the hub link, so it runs in safe mode and
 * without the module) never throws for content: an unknown link is skipped,
 * and a paid link is recorded through FolioService.payFromHub keyed by the link
 * id, with a problem flag when the front desk must act. A paid result whose
 * amount differs from the link is never posted (problem amount_mismatch).
 */
@Injectable()
export class CardLinksService implements OnModuleInit {
  private readonly log = new Logger(CardLinksService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly property: PropertyContext,
    private readonly audit: AuditService,
    private readonly folio: FolioService,
    private readonly mail: OutboxService,
    private readonly hub: HubOutbox,
    private readonly registry: HubInboundRegistry,
    private readonly days: BusinessDayService,
    private readonly training: TrainingModeService,
  ) {}

  onModuleInit(): void {
    this.registry.register('payment.result', (tx, propertyId, msg) => this.onResult(tx, propertyId, msg));
  }

  async list(reservationId: string): Promise<CardLinkView[]> {
    if (!isUuid(reservationId)) throw reservationNotFound();
    const propertyId = await this.property.id();
    const { rows: found } = await this.db.execute(sql`SELECT 1 FROM reservation WHERE id = ${reservationId} AND property_id = ${propertyId}`);
    if (found.length === 0) throw reservationNotFound();
    const { rows } = await this.db.execute<LinkRow>(sql`
      SELECT ${LINK_COLUMNS} FROM card_link WHERE property_id = ${propertyId} AND reservation_id = ${reservationId}
       ORDER BY created_at DESC, id`);
    return rows.map(view);
  }

  /** `{ key, expiresInHours, amountMinor?, stayId? }`; the currency is always RSD. */
  async create(reservationId: string, raw: unknown, actor: Actor): Promise<Written<CardLinkView>> {
    const b = asBody(raw);
    const key = parseKey(b);
    let requested: number | null = null;
    if (b.amountMinor !== undefined && b.amountMinor !== null) {
      const v = b.amountMinor;
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > MAX_AMOUNT_MINOR) throw validationFailed('amountMinor');
      requested = v;
    }
    const hours = b.expiresInHours;
    if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > MAX_LINK_HOURS) throw validationFailed('expiresInHours');
    let stayId: string | null = null;
    if (b.stayId !== undefined && b.stayId !== null) {
      if (typeof b.stayId !== 'string' || !isUuid(b.stayId)) throw validationFailed('stayId');
      stayId = b.stayId.toLowerCase();
    }
    if (!isUuid(reservationId)) throw reservationNotFound();
    const propertyId = await this.property.id();
    const hash = requestHash('card_link.create', reservationId, { amountMinor: requested, expiresInHours: hours, stayId });

    try {
      return await this.db.transaction((tx) => this.createIn(tx, propertyId, reservationId, { key, hash, requested, hours, stayId }, actor));
    } catch (err) {
      if (isUniqueViolation(err) && constraintOf(err) === 'card_link_one_pending') throw linkPending();
      if (isUniqueViolation(err) && constraintOf(err) === 'card_link_key') throw keyReused();
      throw err;
    }
  }

  private async createIn(
    tx: Tx,
    propertyId: string,
    reservationId: string,
    p: { key: string; hash: string; requested: number | null; hours: number; stayId: string | null },
    actor: Actor,
  ): Promise<Written<CardLinkView>> {
    const now = this.clock();
    // The reservation row first: two links for one reservation, or a link and a cancel, take turns here.
    const { rows: res } = await tx.execute<{
      number: string;
      status: string;
      first_name: string;
      last_name: string;
      email: string | null;
      language: string;
    }>(sql`
      SELECT r.number, r.status, g.first_name, g.last_name, g.email::text AS email, g.language
        FROM reservation r
        JOIN guest g ON g.id = r.holder_guest_id AND g.property_id = r.property_id
       WHERE r.id = ${reservationId} AND r.property_id = ${propertyId}
         FOR UPDATE OF r`);
    if (!res[0]) throw reservationNotFound();
    // What is owed is summed in a statement of its own, after the lock: sub-selects of the locking statement would
    // read the snapshot from before the wait and miss a date change that committed meanwhile (change-dates holds
    // this row). Lock order: reservation, then card_link (the same in change-dates and payment.result).
    const { rows: sums } = await tx.execute<{ nights: string; paid: string }>(sql`
      SELECT (SELECT coalesce(sum(n.price_minor), 0) FROM stay_night n
                JOIN stay s ON s.id = n.stay_id AND s.property_id = n.property_id
               WHERE s.reservation_id = ${reservationId} AND s.property_id = ${propertyId})::text AS nights,
             (SELECT coalesce(sum(pm.amount_minor), 0) FROM payment pm
                JOIN folio f ON f.id = pm.folio_id AND f.property_id = pm.property_id
               WHERE f.reservation_id = ${reservationId} AND f.property_id = ${propertyId})::text AS paid`);
    const r = { ...res[0], ...sums[0] };

    const { rows: prev } = await tx.execute<{ id: string; request_hash: string }>(sql`
      SELECT id, request_hash FROM card_link WHERE property_id = ${propertyId} AND idempotency_key = ${p.key}`);
    if (prev[0]) {
      if (prev[0].request_hash !== p.hash) throw keyReused();
      return { created: false, view: await this.one(tx, propertyId, prev[0].id) };
    }

    if (r.status !== 'requested' && r.status !== 'confirmed') {
      throw new DomainError('reservation_not_active', 'Za otkazanu rezervaciju ili no-show ne šaljemo link za plaćanje.', 409);
    }
    // A card link is real money: never during training (proforma-and-test-mode.md). Switching training on while a
    // link is pending is refused on the other side (TrainingModeService.update).
    // FOR SHARE: a concurrent switch-on (which holds this row FOR UPDATE) waits for the link, then sees it pending.
    await tx.execute(sql`SELECT 1 FROM property_settings WHERE property_id = ${propertyId} FOR SHARE`);
    if ((await this.training.statusIn(tx, propertyId)).trainingMode) {
      throw new DomainError('card_link_in_training', 'Dok je test režim (obuka) uključen, link za plaćanje karticom se ne šalje.', 409);
    }
    const { rows: stays } = await tx.execute<{ id: string }>(sql`
      SELECT id FROM stay WHERE property_id = ${propertyId} AND reservation_id = ${reservationId} ORDER BY arrival, id`);
    let stayId: string;
    if (p.stayId !== null) {
      if (!stays.some((s) => s.id === p.stayId)) throw validationFailed('stayId');
      stayId = p.stayId;
    } else if (stays.length === 1) {
      stayId = stays[0].id;
    } else {
      throw validationFailed('stayId', 'Rezervacija ima više boravaka; izaberite boravak na koji ide uplata.');
    }
    if (!r.email) throw new DomainError('guest_email_missing', 'Gost nema e-poštu; upišite je pre slanja linka.', 409);
    const { rows: link } = await tx.execute<{ public_base_url: string }>(sql`
      SELECT public_base_url FROM hub_link WHERE property_id = ${propertyId}`);
    if (!link[0]) throw new DomainError('hub_not_paired', 'Instalacija nije povezana sa hubom; link za plaćanje nije moguć.', 409);

    const dueMinor = minorFrom(r.nights) - minorFrom(r.paid);
    if (dueMinor <= 0) throw new DomainError('nothing_due', 'Rezervacija je plaćena: nema iznosa za link.', 409);
    const amountMinor = p.requested ?? dueMinor;
    if (amountMinor > dueMinor) {
      throw new DomainError('validation_failed', 'Iznos je veći od onoga što gost duguje.', 422, { field: 'amountMinor', dueMinor });
    }

    // A pending link past its expiry is over, whether or not the hub's expired message has arrived.
    await tx.execute(sql`
      UPDATE card_link SET status = 'expired', decided_at = ${now.toISOString()}::timestamptz
       WHERE property_id = ${propertyId} AND reservation_id = ${reservationId} AND status = 'pending'
         AND expires_at <= ${now.toISOString()}::timestamptz`);
    const { rows: live } = await tx.execute(sql`
      SELECT 1 FROM card_link WHERE property_id = ${propertyId} AND reservation_id = ${reservationId} AND status = 'pending'`);
    if (live.length > 0) throw linkPending();

    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex');
    const expiresAt = new Date(now.getTime() + p.hours * 3_600_000).toISOString();
    const { rows: inserted } = await tx.execute<{ id: string }>(sql`
      INSERT INTO card_link (property_id, reservation_id, stay_id, amount_minor, token_hash, expires_at,
                             idempotency_key, request_hash, created_by, created_at)
      VALUES (${propertyId}, ${reservationId}, ${stayId}, ${amountMinor}, ${tokenHash}, ${expiresAt}::timestamptz,
              ${p.key}, ${p.hash}, ${actor.id}, ${now.toISOString()}::timestamptz)
      RETURNING id`);
    const id = inserted[0].id;
    const language = r.language === 'sr' ? 'sr' : 'en';

    const msg: CardLinkCreate = {
      id: randomUUID(),
      type: 'card_link.create',
      at: now.toISOString(),
      payload: { linkId: id, tokenHash, reservationNumber: r.number, amountMinor, currency: 'RSD', expiresAt, language },
    };
    await this.hub.enqueue(tx, propertyId, msg);

    const { rows: contact } = await tx.execute<{ name: string; email: string | null; phone: string | null }>(sql`
      SELECT p.name, lp.email, lp.phone FROM property p
        LEFT JOIN legal_profile lp ON lp.property_id = p.id
       WHERE p.id = ${propertyId}`);
    await this.mail.enqueue(tx, propertyId, {
      template: 'card_link',
      reservationId,
      recipient: r.email,
      key: `card_link:${id}`,
      payload: {
        propertyName: contact[0].name,
        propertyEmail: contact[0].email,
        propertyPhone: contact[0].phone,
        language,
        guestName: `${r.first_name} ${r.last_name}`,
        reservationNumber: r.number,
        amountMinor,
        url: paymentUrl(link[0].public_base_url, token, language),
        expiresAt,
      },
    });
    // Never the token or the URL: the audit log is readable by managers.
    await this.audit.record(tx, {
      propertyId,
      actorUserId: actor.id,
      action: 'card_link.create',
      entity: 'card_link',
      entityId: id,
      after: { reservationId, stayId, amountMinor, dueMinor, expiresAt },
    });
    return { created: true, view: await this.one(tx, propertyId, id) };
  }

  /** The handler of payment.result, in the transaction that records the message. Never throws for content. */
  async onResult(tx: Tx, propertyId: string, msg: PaymentResult): Promise<void> {
    const p = msg.payload;
    // Lock order, the same in change-dates and createIn: business day (share), reservation, card_link row, folio.
    // Reversed (card_link first, as before) this deadlocks with a change-dates that holds the reservation and
    // voids the link. So the reservation is found without a lock, locked, and only then the link row.
    const { rows: peek } = await tx.execute<{ reservation_id: string }>(
      sql`SELECT reservation_id FROM card_link WHERE property_id = ${propertyId} AND id = ${p.linkId}`,
    );
    if (peek[0]) {
      if (p.status === 'paid') await this.days.lockOpen(tx, propertyId, 'share');
      await tx.execute(sql`SELECT 1 FROM reservation WHERE id = ${peek[0].reservation_id} AND property_id = ${propertyId} FOR SHARE`);
    }
    const { rows } = await tx.execute<{ id: string; stay_id: string; status: CardLinkStatus; amount_minor: string; reservation_status: string }>(sql`
      SELECT cl.id, cl.stay_id, cl.status, cl.amount_minor::text AS amount_minor, r.status AS reservation_status
        FROM card_link cl
        JOIN reservation r ON r.id = cl.reservation_id AND r.property_id = cl.property_id
       WHERE cl.property_id = ${propertyId} AND cl.id = ${p.linkId}
         FOR UPDATE OF cl`);
    const l = rows[0];
    if (!l) {
      this.log.warn(`payment.result ${msg.id}: no card link ${p.linkId}; skipped`);
      return;
    }
    const amountMinor = minorFrom(l.amount_minor);
    const now = this.clock().toISOString();

    if (p.status === 'paid') {
      if (p.amountMinor !== amountMinor) {
        // Never posted: neither amount is known to be what the guest paid. The front desk settles it by hand.
        this.log.error(`card link ${l.id}: the hub reports another amount than the link's; nothing posted (amount_mismatch)`);
        // A link already paid (and posted) keeps its payment: a later, different report changes nothing.
        if (l.status === 'paid') return;
        await tx.execute(sql`
          UPDATE card_link SET status = 'paid', provider_ref = ${p.providerRef}, problem = 'amount_mismatch',
                               decided_at = coalesce(decided_at, ${now}::timestamptz)
           WHERE property_id = ${propertyId} AND id = ${l.id}`);
        await this.record(tx, propertyId, l.id, l.status, 'paid', {
          paymentId: null,
          problem: 'amount_mismatch',
          reportedMinor: p.amountMinor,
          providerRef: p.providerRef,
        });
        return;
      }
      // Posted whatever the link's state here: the money was taken. Idempotent by the link id.
      const paymentId = await this.folio.payFromHub(tx, propertyId, l.stay_id, { key: l.id, amountMinor, reference: p.providerRef });
      const problem: CardLinkView['problem'] =
        paymentId === null ? 'folio_closed' : l.reservation_status === 'cancelled' ? 'reservation_cancelled' : l.status === 'expired' ? 'link_voided' : null;
      await tx.execute(sql`
        UPDATE card_link SET status = 'paid', payment_id = ${paymentId}::uuid, provider_ref = ${p.providerRef}, problem = ${problem},
                             decided_at = coalesce(decided_at, ${now}::timestamptz)
         WHERE property_id = ${propertyId} AND id = ${l.id}`);
      if (l.status !== 'paid') await this.record(tx, propertyId, l.id, l.status, 'paid', { paymentId, problem, providerRef: p.providerRef });
      return;
    }
    // A failed or expired result after the link was decided changes nothing.
    if (l.status !== 'pending') return;
    await tx.execute(sql`
      UPDATE card_link SET status = ${p.status}, decided_at = ${now}::timestamptz
       WHERE property_id = ${propertyId} AND id = ${l.id}`);
    await this.record(tx, propertyId, l.id, l.status, p.status, {});
  }

  private async record(tx: Tx, propertyId: string, id: string, before: CardLinkStatus, after: CardLinkStatus, extra: Record<string, unknown>) {
    await this.audit.record(tx, {
      propertyId,
      actorUserId: null,
      action: `card_link.${after}`,
      entity: 'card_link',
      entityId: id,
      before: { status: before },
      after: { status: after, ...extra },
    });
  }

  private async one(tx: Tx, propertyId: string, id: string): Promise<CardLinkView> {
    const { rows } = await tx.execute<LinkRow>(sql`SELECT ${LINK_COLUMNS} FROM card_link WHERE property_id = ${propertyId} AND id = ${id}`);
    return view(rows[0]);
  }
}

function linkPending(): DomainError {
  return new DomainError('card_link_pending', 'Za ovu rezervaciju već postoji aktivan link za plaćanje; sačekajte ishod ili istek.', 409);
}
