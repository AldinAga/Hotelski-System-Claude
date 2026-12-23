import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CardLinkCancel, CardLinkCreate, PaymentResult } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import { DB, type Db, type Tx } from '../db/tokens';
import { DomainError } from '../domain-error';
import { type Access, expiredWith, grants, TenantLicenceService } from '../licensing/tenant-licence.service';
import { DeliveryService } from '../sync/delivery.service';
import { NackError } from '../sync/handlers';
import { MockPaymentProvider } from './mock-payment.provider';
import { PAYMENT_PROVIDER, type PaymentProvider } from './payment.provider';

export const CARD_PAYMENTS = 'hotel.card_payments';

/** What the payment page shows. No card data exists here, ever. */
export interface PaymentLinkView {
  /** `expired` also for a pending link past its expiry the job has not reached yet; `cancelled`: the installation withdrew it. */
  status: 'pending' | 'paid' | 'failed' | 'expired' | 'cancelled';
  amountMinor: number;
  currency: 'RSD';
  reservationNumber: string;
  expiresAt: string;
  language: string;
  /** Only after a real licence expiry: the page is readable, paying is closed. */
  licence?: 'expired';
}

type LinkRow = {
  id: string;
  tenant_id: string;
  link_id: string;
  token_hash: string;
  reservation_number: string;
  amount_minor: string;
  language: string;
  status: PaymentLinkView['status'];
  provider_ref: string | null;
  expires_at: Date | string;
  expired: boolean;
};

const LINK_COLUMNS = sql`id, tenant_id, link_id, token_hash, reservation_number, amount_minor::text AS amount_minor, language,
  status, provider_ref, expires_at, (expires_at <= now()) AS expired`;

/** The guest's token from the link: 32 random bytes as base64url, made by the installation. */
const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Unknown, foreign, revoked and unlicensed links answer exactly alike.
const notFound = () => new DomainError('not_found', 'Nije pronađeno.', 404);
const invalidCallback = () => new DomainError('invalid_callback', 'Povratni poziv nije prihvaćen.', 400);

export const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

function minor(raw: string): number {
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new Error(`payments: amount ${raw} is not a safe integer`);
  return n;
}

/**
 * Card payment links (plan Task 14, preflight N14).
 *
 * - card_link.create from an installation stores the link (token sha256 only);
 *   card_link.cancel withdraws it while pending (then no new start; a payment already at the provider is still taken).
 * - The guest's page reads and starts a link by its token; the tenant is the
 *   token's row. Only a tenant active with hotel.card_payments gets a page.
 * - The provider's callback is the only way to `paid`: signature first, then
 *   the link by the provider reference (payment_link.id), locked; the amount
 *   must be the link's; a pending link past its expiry becomes `expired`. Every
 *   change and its payment.result commit together. The callback ignores the
 *   licence: the money is already taken.
 * - Every 5 minutes pending links past their expiry become `expired` and the
 *   installation hears it.
 */
@Injectable()
export class PaymentsService {
  private readonly log = new Logger(PaymentsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
    private readonly licence: TenantLicenceService,
    private readonly deliveries: DeliveryService,
  ) {}

  /** Handler of card_link.create (in the transaction that records the message id). */
  async receiveLink(tx: Tx, tenantId: string, msg: CardLinkCreate): Promise<void> {
    const p = msg.payload;
    const { rows } = await tx.execute(sql`
      INSERT INTO payment_link (tenant_id, link_id, token_hash, reservation_number, amount_minor, currency, language, expires_at)
      VALUES (${tenantId}, ${p.linkId}, ${p.tokenHash}, ${p.reservationNumber.replace(/\u0000/g, '')}, ${p.amountMinor},
              ${p.currency}, ${p.language}, ${p.expiresAt}::timestamptz)
      ON CONFLICT DO NOTHING RETURNING id`);
    if (rows.length > 0) return;
    const { rows: same } = await tx.execute(sql`SELECT 1 FROM payment_link WHERE tenant_id = ${tenantId} AND link_id = ${p.linkId}`);
    // The same link again keeps the first. A token hash another link holds can never be stored: a final nack.
    if (same.length === 0) throw new NackError('token_taken', 'payload.tokenHash');
  }

  /**
   * Handler of card_link.cancel. Only a pending link of this tenant is cancelled (no payment.result: the installation
   * already treats it as over). Paid, failed, expired, already cancelled or unknown: nothing changes, and the message
   * is acked; a paid link's payment.result went out when it was paid. The row lock orders it with a callback.
   * A cancel closes new attempts only (page, start); a payment already under way is still taken by callback().
   */
  async cancelLink(tx: Tx, tenantId: string, msg: CardLinkCancel): Promise<void> {
    const p = msg.payload;
    const { rows } = await tx.execute(sql`
      UPDATE payment_link SET status = 'cancelled', decided_at = now()
       WHERE tenant_id = ${tenantId} AND link_id = ${p.linkId} AND status = 'pending'
      RETURNING id`);
    if (rows.length > 0) return;
    const { rows: kept } = await tx.execute<{ status: string }>(
      sql`SELECT status FROM payment_link WHERE tenant_id = ${tenantId} AND link_id = ${p.linkId}`,
    );
    if (kept[0]?.status === 'paid') this.log.warn(`card_link.cancel ${msg.id}: link ${p.linkId} is already paid; unchanged`);
    else if (!kept[0]) this.log.warn(`card_link.cancel ${msg.id}: no link ${p.linkId}; nothing to cancel`);
  }

  async view(token: string): Promise<PaymentLinkView> {
    const { l, expired } = await this.byToken(token, 'read');
    return {
      status: l.status === 'pending' && l.expired ? 'expired' : l.status,
      amountMinor: minor(l.amount_minor),
      currency: 'RSD',
      reservationNumber: l.reservation_number,
      expiresAt: new Date(l.expires_at).toISOString(),
      language: l.language,
      // After a real licence expiry the page reads on, but paying is closed: the page hides the pay button.
      ...(expired ? { licence: 'expired' as const } : {}),
    };
  }

  /** Hands the guest to the provider; the amount is the link's. */
  async start(token: string): Promise<{ redirectUrl: string }> {
    const { l } = await this.byToken(token, 'write');
    if (!this.provider) throw new DomainError('payments_unavailable', 'Plaćanje karticom trenutno nije dostupno.', 503);
    if (l.status === 'cancelled') throw new DomainError('link_cancelled', 'Hotel je povukao ovaj link. Za novi link javite se hotelu.', 409);
    if (l.status !== 'pending' || l.expired) throw new DomainError('link_not_payable', 'Ovaj link se više ne može platiti.', 409);
    const base = (process.env.HUB_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
    return this.provider.start({
      linkId: l.id,
      amountMinor: minor(l.amount_minor),
      currency: 'RSD',
      returnUrl: `${base}/placanje/${token}`,
      language: l.language,
    });
  }

  /**
   * POST /v1/payments/callback/:provider. Resolves (200) when the callback was
   * applied or repeats the one that decided the link; anything else is 400
   * invalid_callback and changes nothing. A verified paid the hub does not
   * pay is logged as an error with the provider's ref.
   */
  async callback(providerName: string, headers: Record<string, string | string[] | undefined>, rawBody: Buffer): Promise<void> {
    if (!this.provider || this.provider.name !== providerName) throw notFound();
    const v = this.provider.verifyCallback({ headers, rawBody });
    if (!v.ok) throw invalidCallback();
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<LinkRow>(sql`SELECT ${LINK_COLUMNS} FROM payment_link WHERE id = ${v.linkId} FOR UPDATE`);
      const l = rows[0];
      if (!l) throw invalidCallback();
      if (minor(l.amount_minor) !== v.amountMinor) throw invalidCallback();
      // The provider repeated the callback that decided the link: no second result.
      if (l.status === v.status && l.provider_ref === v.providerRef) return;
      // Money taken for a link the hub will not pay is refunded by hand: the log is the only trace (refs only, no token).
      const refused = (why: string) =>
        this.log.error(`payment link ${l.id} (link ${l.link_id}): paid callback ${v.providerRef} ${why}; not paid, refund by hand`);
      // Cancelled while the guest was already at the provider: the money is taken, so the link is paid and the
      // installation posts it (flagged link_voided there). Only a paid callback, and only before the expiry (N14).
      const takenAfterCancel = l.status === 'cancelled' && v.status === 'paid' && !l.expired;
      if (l.status !== 'pending' && !takenAfterCancel) {
        if (v.status === 'paid') refused(`for the ${l.status} link${l.provider_ref ? ` (${l.provider_ref})` : ''}`);
        throw invalidCallback();
      }
      if (takenAfterCancel) this.log.warn(`payment link ${l.id} (link ${l.link_id}): paid ${v.providerRef} after card_link.cancel; reported as paid`);
      // A callback after the expiry never pays (preflight N14): the link expires, keeps the provider's ref, and the installation hears it.
      if (l.expired && v.status === 'paid') refused('after the expiry');
      await this.decide(tx, l, l.expired ? 'expired' : v.status, v.providerRef);
    });
  }

  /** Pending links past their expiry become expired, each with its payment.result. Returns how many. */
  async expireDue(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<LinkRow>(sql`
        SELECT ${LINK_COLUMNS} FROM payment_link WHERE status = 'pending' AND expires_at <= now()
         ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED`);
      for (const l of rows) await this.decide(tx, l, 'expired', null);
      return rows.length;
    });
  }

  // ---- the mock provider's page (only with HUB_PAYMENT_PROVIDER=mock) ----

  async mockView(ref: string): Promise<{ status: PaymentLinkView['status']; amountMinor: number; reservationNumber: string; language: string }> {
    this.mock();
    const l = await this.byRef(ref);
    return {
      status: l.status === 'pending' && l.expired ? 'expired' : l.status,
      amountMinor: minor(l.amount_minor),
      reservationNumber: l.reservation_number,
      language: l.language,
    };
  }

  /** What the gateway would do after the guest typed a card: a signed callback with the link's amount. */
  async simulate(ref: string, outcome: unknown): Promise<void> {
    const mock = this.mock();
    if (outcome !== 'paid' && outcome !== 'failed') throw new DomainError('validation_failed', 'Neispravan ishod.', 422, { field: 'outcome' });
    const l = await this.byRef(ref);
    const cb = mock.signedCallback({ ref: l.id, status: outcome, amountMinor: minor(l.amount_minor), providerRef: `mock-${randomUUID()}` });
    await this.callback(mock.name, cb.headers, cb.rawBody);
  }

  private mock(): MockPaymentProvider {
    if (!(this.provider instanceof MockPaymentProvider)) throw notFound();
    return this.provider;
  }

  private async byRef(ref: string): Promise<LinkRow> {
    if (!UUID.test(ref)) throw notFound();
    const { rows } = await this.db.execute<LinkRow>(sql`SELECT ${LINK_COLUMNS} FROM payment_link WHERE id = ${ref}`);
    if (!rows[0]) throw notFound();
    return rows[0];
  }

  private async byToken(token: string, access: Access): Promise<{ l: LinkRow; expired: boolean }> {
    if (!TOKEN.test(token)) throw notFound();
    const hash = sha256Hex(token);
    const { rows } = await this.db.execute<LinkRow>(sql`SELECT ${LINK_COLUMNS} FROM payment_link WHERE token_hash = ${hash}`);
    const l = rows[0];
    if (!l || !timingSafeEqual(Buffer.from(l.token_hash, 'hex'), Buffer.from(hash, 'hex'))) throw notFound();
    const licence = await this.licence.modules(l.tenant_id);
    if (!grants(licence, CARD_PAYMENTS, access)) {
      // The guest holds a valid link, so the true reason is no secret; suspended and none stay the one 404.
      if (expiredWith(licence, CARD_PAYMENTS)) throw new DomainError('module_not_licensed', 'Plaćanje trenutno nije dostupno.', 403);
      throw notFound();
    }
    return { l, expired: licence.status === 'expired' };
  }

  private async decide(tx: Tx, l: LinkRow, status: 'paid' | 'failed' | 'expired', providerRef: string | null): Promise<void> {
    await tx.execute(sql`
      UPDATE payment_link SET status = ${status}, provider_ref = ${providerRef}, decided_at = now()
       WHERE tenant_id = ${l.tenant_id} AND id = ${l.id}`);
    const msg: PaymentResult = {
      id: randomUUID(),
      type: 'payment.result',
      at: new Date().toISOString(),
      payload: { linkId: l.link_id, status, amountMinor: minor(l.amount_minor), providerRef, at: new Date().toISOString() },
    };
    await this.deliveries.enqueue(tx, l.tenant_id, msg);
  }
}
