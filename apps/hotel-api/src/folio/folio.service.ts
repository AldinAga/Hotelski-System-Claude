import { Inject, Injectable } from '@nestjs/common';
import { fromMinor, negate, subtract } from '@platform/money';
import { sql, type SQL } from 'drizzle-orm';
import { BusinessDayService } from '../business-day/business-day.service';
import { SettingsService } from '../business-day/settings.service';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import { findKey, parseKey, requestHash, type KeySource } from '../common/idempotency';
import { asBody, isUniqueViolation, isUuid, optionalText, requireOneOf, requireText, validationFailed, type Body } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { B2B_MODULE } from '../companies/companies.service';
import { LegalProfileService } from '../legal/legal-profile.service';
import { refusalFor } from '../licensing/licence.guard';
import { LicenceService } from '../licensing/licence.service';
import type { Actor } from '../reservations/reservations.service';
import { fiscalAllowed, nonFiscalAllowed, PAYMENT_RECEIPT_KINDS, TrainingModeService, type PaymentReceiptKind } from './training-mode.service';

// The folio of a stay (spec 5.5): its lines (charges, nights, corrections)
// and its payments (payments, refunds, voids). Append-only: rows are never
// changed or deleted (trigger in 0010); a correction reverses a line, a void
// reverses a payment. The balance is lines minus payments, computed in SQL
// under the locked folio row, never stored.
//
// Every writing transaction takes its locks in the global order
// (constraints): the open business_day row FOR SHARE (lockOpen, which also
// gives the posting's business date), then for a charge or a payment the reservation row
// FOR SHARE (preflight F22: a cancel holds it FOR UPDATE), then the folio row
// FOR UPDATE (ensureFolio, or by id for a reversal or void). Under the folio
// lock, in this order: the request key is looked up (a retry returns the
// first result before any rule could refuse it), then folio_closed, then the
// rules of the operation, then the insert.
//
// Request keys are unique per property in folio_line, payment and
// folio_document separately, so a key is looked up in all three (findKey in
// common/idempotency.ts, shared with DocumentsService). Two requests with one key on the same folio meet at the folio
// lock and the second finds the first; on two folios the second insert hits
// the unique index, which write() turns into 409 idempotency_key_reused.

export interface LineView {
  id: string;
  kind: string;
  description: string;
  amountMinor: number;
  vatRateBp: number | null;
  businessDate: string;
  night: string | null;
  sourceType: string;
  reversesLineId: string | null;
  /** The correction that reverses this line. */
  reversedBy: string | null;
  reason: string | null;
  createdAt: string;
  /** Made in training mode (0045), or the correction of such a line: shown as PROBNO, never in the real turnover. */
  training: boolean;
}

export interface PaymentView {
  id: string;
  method: string;
  amountMinor: number;
  businessDate: string;
  reference: string | null;
  reversesPaymentId: string | null;
  /** The payment that voids this one. */
  voidedBy: string | null;
  reason: string | null;
  createdAt: string;
  /** What the front desk chose at the payment (0043); null when nothing was chosen (refunds, voids, older payments). */
  receiptKind: PaymentReceiptKind | null;
}

export interface FolioView {
  /** null while the stay has no folio (nothing was charged or paid yet). */
  id: string | null;
  stayId: string;
  reservationId: string;
  status: 'none' | 'open' | 'closed';
  lines: LineView[];
  payments: PaymentView[];
  chargesMinor: number;
  paymentsMinor: number;
  balanceMinor: number;
  /**
   * Nights of the stay (stay_night) without an accommodation line, at their
   * agreed price: for the pro forma and the check-out preview. Only for a
   * stay that is expected or in house, and only nights priced above 0 (a
   * night at 0 is never posted).
   */
  unpostedNights: Array<{ night: string; priceMinor: number }>;
  /** The VAT rates a manual charge may carry (property settings; preflight F38). */
  vatRatesBp: number[];
  /** Shown while fiscalisation is required but not switched on (Ruling 4, preflight F8): the legal profile's notice. */
  fiscalNotice: 'not_available_yet' | null;
}

/** A bill from the POS (parsed by PosLinkService). */
export interface PosChargeInput {
  /** The POS bill id. */
  key: string;
  stayId: string;
  description: string;
  amountMinor: number;
  vatRateBp: number;
}

/** A write's answer: `created` false when the request key replayed an earlier result (200, not 201). */
export interface Written<T> {
  created: boolean;
  view: T;
}

export type NightSource = 'night_audit' | 'check_out' | 'no_show';

/**
 * A night the stay has no stay_night row for: a programming or data error,
 * not a user error. The night audit turns it into 409 close_failed and keeps
 * the day open (preflight F13).
 */
export class NightWithoutPrice extends Error {
  constructor(
    readonly stayId: string,
    readonly night: string,
  ) {
    super(`folio: stay ${stayId} has no stay_night row for ${night}`);
    this.name = 'NightWithoutPrice';
  }
}

/**
 * postNight was given a folio that is not the open folio of the stay (another
 * stay's, or closed): a caller bug (Ruling 31), never a user error.
 */
export class FolioNotOpen extends Error {
  constructor(
    readonly folioId: string,
    readonly stayId: string,
  ) {
    super(`folio: ${folioId} is not the open folio of stay ${stayId}`);
    this.name = 'FolioNotOpen';
  }
}

/**
 * voidFromPos found no POS line for the bill. PosLinkService makes it the 404
 * charge_not_found of the POS API; it is no DomainError here because the folio
 * screens (hotel-web messageFor) never receive it.
 */
export class PosChargeNotFound extends Error {
  constructor(readonly key: string) {
    super(`folio: no POS line for bill ${key}`);
    this.name = 'PosChargeNotFound';
  }
}

/** 100.000.000,00 RSD. */
export const MAX_AMOUNT_MINOR = 10_000_000_000;
const CURRENCY = 'RSD';
// tourist_tax (owner decision 2026-12-27): the reception writes the tax onto the guest's folio by hand; nothing posts it.
const CHARGE_KINDS = ['service', 'fee', 'tourist_tax'] as const;
const PAY_METHODS = ['cash', 'card', 'transfer'] as const;
// company_account (hotel.b2b) settles the folio to the reservation's company; a payment only, never a refund.
const PAYMENT_METHODS = [...PAY_METHODS, 'company_account'] as const;
export const CHARGEABLE: ReadonlySet<string> = new Set(['expected', 'in_house']);

const stayNotFound = () => new DomainError('stay_not_found', 'Boravak ne postoji.', 404);
const lineNotFound = () => new DomainError('line_not_found', 'Stavka folija ne postoji.', 404);
const paymentNotFound = () => new DomainError('payment_not_found', 'Plaćanje ne postoji.', 404);
const folioClosed = () => new DomainError('folio_closed', 'Folio je zatvoren i ne prima nove stavke ni plaćanja.', 409);
/**
 * Outside training mode, real money taken now (a payment at the desk), a check-out and a real document wait until the
 * folio's training charges are reversed (proforma-and-test-mode.md, "Mešovit folio"): otherwise real cash would settle
 * charges that are in no turnover and no VAT.
 */
export const trainingChargesOpen = () =>
  new DomainError(
    'training_charges_open',
    'Folio ima probna zaduženja (obuka) koja nisu stornirana. Stornirajte ih i, ako treba, zadužite pravi iznos, pa pokušajte ponovo.',
    409,
  );
export const keyReused = () =>
  new DomainError('idempotency_key_reused', 'Ključ zahteva je već upotrebljen za drugi zahtev.', 409);

/** An integer 1 ≤ n ≤ 10_000_000_000; otherwise 422 naming amountMinor. */
function amountOf(b: Body): number {
  const v = b.amountMinor;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_AMOUNT_MINOR) throw validationFailed('amountMinor');
  return v;
}

export function minorFrom(raw: string): number {
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new Error(`folio: amount ${raw} is not a safe integer`);
  return n;
}

/** 'Smeštaj 2.11.2026' for night 2026-11-02. */
export function nightDescription(night: string): string {
  const [y, m, d] = night.split('-').map(Number);
  return `Smeštaj ${d}.${m}.${y}`;
}

export function constraintOf(err: unknown): string | undefined {
  const e = err as { constraint?: string; cause?: { constraint?: string } } | null;
  return e?.constraint ?? e?.cause?.constraint;
}

type LineRow = {
  id: string;
  kind: string;
  description: string;
  amount_minor: string;
  vat_rate_bp: number | null;
  business_date: string;
  night: string | null;
  source_type: string;
  reverses_line_id: string | null;
  reversed_by: string | null;
  reason: string | null;
  created_at: string | Date;
  training: boolean;
};

type PaymentRow = {
  id: string;
  method: string;
  amount_minor: string;
  business_date: string;
  reference: string | null;
  reverses_payment_id: string | null;
  voided_by: string | null;
  reason: string | null;
  created_at: string | Date;
  receipt_kind: PaymentReceiptKind | null;
};

function lineView(r: LineRow): LineView {
  return {
    id: r.id,
    kind: r.kind,
    description: r.description,
    amountMinor: minorFrom(r.amount_minor),
    vatRateBp: r.vat_rate_bp,
    businessDate: r.business_date,
    night: r.night,
    sourceType: r.source_type,
    reversesLineId: r.reverses_line_id,
    reversedBy: r.reversed_by,
    reason: r.reason,
    createdAt: new Date(r.created_at).toISOString(),
    training: r.training,
  };
}

function paymentView(r: PaymentRow): PaymentView {
  return {
    id: r.id,
    method: r.method,
    amountMinor: minorFrom(r.amount_minor),
    businessDate: r.business_date,
    reference: r.reference,
    reversesPaymentId: r.reverses_payment_id,
    voidedBy: r.voided_by,
    reason: r.reason,
    createdAt: new Date(r.created_at).toISOString(),
    receiptKind: r.receipt_kind,
  };
}

type StayRow = { id: string; reservation_id: string; status: string };
type LockedFolio = { id: string; status: 'open' | 'closed' };

@Injectable()
export class FolioService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly days: BusinessDayService,
    private readonly settings: SettingsService,
    private readonly legal: LegalProfileService,
    private readonly licence: LicenceService,
    private readonly training: TrainingModeService,
  ) {}

  // ---- building blocks for check-in/out and the night audit (Tasks 5-6) ----

  /**
   * The stay's folio, created when missing, locked FOR UPDATE until the end
   * of `tx` (lock order point 6). 404 stay_not_found when the stay does not exist.
   */
  async ensureFolio(tx: Tx, propertyId: string, stayId: string): Promise<{ id: string; status: 'open' | 'closed' }> {
    await tx.execute(sql`
      INSERT INTO folio (property_id, stay_id, reservation_id)
      SELECT property_id, id, reservation_id FROM stay WHERE id = ${stayId} AND property_id = ${propertyId}
      ON CONFLICT (property_id, stay_id) DO NOTHING`);
    const { rows } = await tx.execute<LockedFolio>(sql`
      SELECT id, status FROM folio WHERE property_id = ${propertyId} AND stay_id = ${stayId} FOR UPDATE`);
    if (!rows[0]) throw stayNotFound();
    return rows[0];
  }

  /**
   * Lines minus payments of a folio, in one statement. Call with the folio
   * row locked (or in a read-only transaction, for display).
   */
  async balanceOf(tx: Tx, folioId: string): Promise<{ chargesMinor: number; paymentsMinor: number; balanceMinor: number }> {
    const { chargesMinor, paymentsMinor, balanceMinor } = await this.balancesOf(tx, folioId);
    return { chargesMinor, paymentsMinor, balanceMinor };
  }

  /**
   * balanceOf, plus the training part of the balance: training lines (0045, with their corrections) minus training
   * payments (receipt_kind 'training', with their voids and refunds; the same rule as realCredit). The real part is
   * balanceMinor - trainingBalanceMinor. Check-out needs both at 0, so training money never settles a real line nor real
   * money a training one (proforma-and-test-mode.md, "Saldo").
   */
  async balancesOf(
    tx: Tx,
    folioId: string,
  ): Promise<{ chargesMinor: number; paymentsMinor: number; balanceMinor: number; trainingBalanceMinor: number }> {
    const { rows } = await tx.execute<{ charges: string; payments: string; training_charges: string; training_payments: string }>(sql`
      SELECT (SELECT coalesce(sum(l.amount_minor), 0) FROM folio_line l
               WHERE l.folio_id = f.id AND l.property_id = f.property_id)::text AS charges,
             (SELECT coalesce(sum(p.amount_minor), 0) FROM payment p
               WHERE p.folio_id = f.id AND p.property_id = f.property_id)::text AS payments,
             (SELECT coalesce(sum(l.amount_minor), 0) FROM folio_line l
               WHERE l.folio_id = f.id AND l.property_id = f.property_id AND l.training)::text AS training_charges,
             (SELECT coalesce(sum(p.amount_minor), 0) FROM payment p
                LEFT JOIN payment o ON o.property_id = p.property_id AND o.id = p.reverses_payment_id
               WHERE p.folio_id = f.id AND p.property_id = f.property_id
                 AND coalesce(p.receipt_kind, o.receipt_kind, '') = 'training')::text AS training_payments
        FROM folio f WHERE f.id = ${folioId}`);
    if (!rows[0]) throw new Error(`folio: ${folioId} not found`);
    const charges = fromMinor(minorFrom(rows[0].charges), CURRENCY);
    const payments = fromMinor(minorFrom(rows[0].payments), CURRENCY);
    const training = subtract(fromMinor(minorFrom(rows[0].training_charges), CURRENCY), fromMinor(minorFrom(rows[0].training_payments), CURRENCY));
    return {
      chargesMinor: charges.amount_minor,
      paymentsMinor: payments.amount_minor,
      balanceMinor: subtract(charges, payments).amount_minor,
      trainingBalanceMinor: training.amount_minor,
    };
  }

  /** Whether the folio has a training charge (0045) that no correction reverses; read under the caller's folio lock. */
  async hasOpenTrainingCharges(tx: Tx, propertyId: string, folioId: string): Promise<boolean> {
    const { rows } = await tx.execute(sql`
      SELECT 1 FROM folio_line l
       WHERE l.property_id = ${propertyId} AND l.folio_id = ${folioId} AND l.training AND l.kind <> 'correction'
         AND NOT EXISTS (SELECT 1 FROM folio_line r WHERE r.property_id = l.property_id AND r.reverses_line_id = l.id)
       LIMIT 1`);
    return rows.length > 0;
  }

  /**
   * Posts one night of a stay at its agreed price (stay_night) with the
   * accommodation VAT of the settings. At most once per folio and night
   * (folio_line_night): returns false when the night was already posted, or
   * is priced 0 (amount_minor <> 0). A night without a stay_night row throws
   * NightWithoutPrice; a folio that is not the stay's open folio throws
   * FolioNotOpen (Ruling 31). Call under the shared business-day lock with the
   * folio locked; `businessDate` is what lockOpen returned. `training`: the property's training mode at posting time
   * (TrainingModeService.statusIn, read once by the caller for all its nights); the night audit passes the mode at
   * the close, so a night closed in training mode is a training night even if the guest arrived before.
   */
  async postNight(
    tx: Tx,
    propertyId: string,
    folioId: string,
    stay: { id: string },
    night: string,
    businessDate: string,
    source: NightSource,
    training: boolean,
  ): Promise<boolean> {
    const { rows } = await tx.execute<{ price_minor: string }>(sql`
      SELECT price_minor::text AS price_minor FROM stay_night
       WHERE property_id = ${propertyId} AND stay_id = ${stay.id} AND day = ${night}::date`);
    if (!rows[0]) throw new NightWithoutPrice(stay.id, night);
    const price = minorFrom(rows[0].price_minor);
    if (price === 0) return false;
    const { accommodationVatBp } = await this.settings.read(tx, propertyId);
    // source_id (preflight F23c): the business day for the night audit, the stay otherwise.
    const sourceId = source === 'night_audit' ? businessDate : stay.id;
    // Only into the open folio of this stay (Ruling 31): a folio of another
    // stay or a closed one gets no row, and the check below refuses it.
    const { rows: inserted } = await tx.execute(sql`
      INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night,
                              source_type, source_id, training)
      SELECT f.property_id, f.id, 'accommodation', ${nightDescription(night)}, ${price}, ${accommodationVatBp}::int,
             ${businessDate}::date, ${night}::date, ${source}, ${sourceId}, ${training}
        FROM folio f
       WHERE f.id = ${folioId} AND f.property_id = ${propertyId} AND f.stay_id = ${stay.id} AND f.status = 'open'
      ON CONFLICT (folio_id, night) WHERE kind = 'accommodation' DO NOTHING
      RETURNING id`);
    if (inserted.length > 0) return true;
    const { rows: own } = await tx.execute(sql`
      SELECT 1 FROM folio
       WHERE id = ${folioId} AND property_id = ${propertyId} AND stay_id = ${stay.id} AND status = 'open'`);
    if (!own[0]) throw new FolioNotOpen(folioId, stay.id);
    return false;
  }

  // ---- reading ----

  /** The folio of a stay, in one read-only snapshot; a stay without a folio gets an empty one (nothing is created). */
  async view(stayId: string): Promise<FolioView> {
    if (!isUuid(stayId)) throw stayNotFound();
    const propertyId = await this.property.id();
    return this.db.transaction(
      async (tx) => {
        const stay = await this.stay(tx, propertyId, stayId);
        const { rows: folios } = await tx.execute<{ id: string; status: 'open' | 'closed' }>(sql`
          SELECT id, status FROM folio WHERE property_id = ${propertyId} AND stay_id = ${stayId}`);
        const folio = folios[0];
        const { vatRatesBp } = await this.settings.read(tx, propertyId);
        const unpostedNights = CHARGEABLE.has(stay.status) ? await this.unpostedNights(tx, propertyId, stayId) : [];
        const { fiscalNotice } = await this.legal.getIn(tx, propertyId);
        const base = { stayId, reservationId: stay.reservation_id, unpostedNights, vatRatesBp, fiscalNotice };
        if (!folio) {
          return { ...base, id: null, status: 'none', lines: [], payments: [], chargesMinor: 0, paymentsMinor: 0, balanceMinor: 0 };
        }
        return {
          ...base,
          id: folio.id,
          status: folio.status,
          lines: await this.lines(tx, propertyId, sql`l.folio_id = ${folio.id}`),
          payments: await this.payments(tx, propertyId, sql`p.folio_id = ${folio.id}`),
          ...(await this.balanceOf(tx, folio.id)),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  // ---- writing ----

  /** A manual charge (service, fee or tourist tax) on a stay that is expected or in house. */
  async charge(stayId: string, raw: unknown, actor: Actor): Promise<Written<LineView>> {
    const b = asBody(raw);
    const kind = requireOneOf(b, 'kind', CHARGE_KINDS);
    const description = requireText(b, 'description', 200);
    const amountMinor = amountOf(b);
    // Absent and null are the same: no rate. A rate must also be one of the settings' rates (checked in the transaction).
    const rawVat = b.vatRateBp ?? null;
    if (rawVat !== null && (typeof rawVat !== 'number' || !Number.isInteger(rawVat))) throw validationFailed('vatRateBp');
    if (kind === 'tourist_tax' && rawVat !== null) {
      throw validationFailed('vatRateBp', 'Boravišna taksa nema PDV: zaduženje takse ide bez PDV stope.');
    }
    const vatRateBp = rawVat as number | null;
    const key = parseKey(b);
    if (!isUuid(stayId)) throw stayNotFound();
    const propertyId = await this.property.id();
    const hash = requestHash('folio.charge', stayId, { kind, description, amountMinor, vatRateBp });

    return this.write(async (tx) => {
      const businessDate = await this.days.lockOpen(tx, propertyId, 'share');
      const found = await this.stay(tx, propertyId, stayId);
      // Lock order point 1 (preflight F22): a cancel holds this row FOR UPDATE,
      // so the stay's status is read after it, not before.
      await tx.execute(sql`
        SELECT 1 FROM reservation WHERE id = ${found.reservation_id} AND property_id = ${propertyId} FOR SHARE`);
      const { status } = await this.stay(tx, propertyId, stayId);
      const folio = await this.ensureFolio(tx, propertyId, stayId);
      const replayed = await this.replay(tx, propertyId, key, 'folio_line', hash);
      if (replayed) return { created: false, view: await this.line(tx, propertyId, replayed) };
      if (folio.status === 'closed') throw folioClosed();
      if (!CHARGEABLE.has(status)) {
        throw new DomainError('stay_not_chargeable', 'Na boravak u ovom stanju ne mogu se dodavati zaduženja.', 409, { status });
      }
      if (vatRateBp !== null && !(await this.settings.read(tx, propertyId)).vatRatesBp.includes(vatRateBp)) {
        throw validationFailed('vatRateBp', 'PDV stopa nije među stopama u podešavanjima objekta.');
      }
      // Not part of the request hash: a retry after the mode changed still answers the first line.
      const { trainingMode: training } = await this.training.statusIn(tx, propertyId);
      const { rows } = await tx.execute<{ id: string }>(sql`
        INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date,
                                source_type, idempotency_key, request_hash, created_by, training)
        VALUES (${propertyId}, ${folio.id}, ${kind}, ${description}, ${amountMinor}, ${vatRateBp}::int, ${businessDate}::date,
                'manual', ${key}, ${hash}, ${actor.id}, ${training})
        RETURNING id`);
      const id = rows[0].id;
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'folio.charge',
        entity: 'folio_line',
        entityId: id,
        after: { folioId: folio.id, stayId, kind, description, amountMinor, vatRateBp, businessDate, ...(training ? { training } : {}) },
      });
      return { created: true, view: await this.line(tx, propertyId, id) };
    });
  }

  /** A correction: a new line of −amount that reverses `lineId`, with the original's VAT rate (preflight F26). */
  async reverseLine(lineId: string, raw: unknown, actor: Actor): Promise<Written<LineView>> {
    const b = asBody(raw);
    const reason = requireText(b, 'reason', 500);
    const key = parseKey(b);
    if (!isUuid(lineId)) throw lineNotFound();
    const propertyId = await this.property.id();
    const hash = requestHash('folio.reverse', lineId, { reason });
    // The route's action (folio.line.reverse) is open after expiry and under a lock, for the storno of a training line;
    // a real line is still held to folio.correct, with the refusal the guard gave it before.
    const realRefused = refusalFor(this.licence, { module: 'hotel.folio', action: 'folio.correct' });

    return this.write(async (tx) => {
      const businessDate = await this.days.lockOpen(tx, propertyId, 'share');
      const { rows: lines } = await tx.execute<{
        folio_id: string;
        kind: string;
        description: string;
        amount_minor: string;
        vat_rate_bp: number | null;
        training: boolean;
      }>(sql`
        SELECT folio_id, kind, description, amount_minor::text AS amount_minor, vat_rate_bp, training
          FROM folio_line WHERE id = ${lineId} AND property_id = ${propertyId}`);
      const original = lines[0];
      // Before the 404 and the replay: a refused desk learns nothing about ids and gets no earlier result back.
      if (realRefused && !original?.training) throw realRefused;
      if (!original) throw lineNotFound();
      const folio = await this.lockFolio(tx, propertyId, original.folio_id);
      const replayed = await this.replay(tx, propertyId, key, 'folio_line', hash);
      if (replayed) return { created: false, view: await this.line(tx, propertyId, replayed) };
      if (folio.status === 'closed') throw folioClosed();
      if (original.kind === 'correction') {
        throw new DomainError('cannot_reverse_correction', 'Storno stavka se ne može stornirati.', 422);
      }
      const { rows: reversed } = await tx.execute(sql`
        SELECT 1 FROM folio_line WHERE property_id = ${propertyId} AND reverses_line_id = ${lineId}`);
      if (reversed[0]) throw new DomainError('line_already_reversed', 'Stavka je već stornirana.', 409);
      const amountMinor = negate(fromMinor(minorFrom(original.amount_minor), CURRENCY)).amount_minor;
      // A correction takes the mark of the line it reverses, whatever the mode now (as a void keeps its payment's kind):
      // the storno of a training line never lands in the real turnover, nor the storno of a real line outside it.
      const { rows } = await tx.execute<{ id: string }>(sql`
        INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date,
                                source_type, reverses_line_id, reason, idempotency_key, request_hash, created_by, training)
        VALUES (${propertyId}, ${folio.id}, 'correction', ${`Storno: ${original.description}`}, ${amountMinor},
                ${original.vat_rate_bp}::int, ${businessDate}::date, 'reversal', ${lineId}, ${reason}, ${key}, ${hash}, ${actor.id},
                ${original.training})
        RETURNING id`);
      const id = rows[0].id;
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'folio.reverse',
        entity: 'folio_line',
        entityId: id,
        after: { folioId: folio.id, reversesLineId: lineId, amountMinor, businessDate, reason, ...(original.training ? { training: true } : {}) },
      });
      return { created: true, view: await this.line(tx, propertyId, id) };
    });
  }

  /** A payment, on a stay in any status; more than the balance is allowed (the balance goes negative: a credit). */
  async pay(stayId: string, raw: unknown, actor: Actor): Promise<Written<PaymentView>> {
    const b = asBody(raw);
    const method = requireOneOf(b, 'method', PAYMENT_METHODS);
    const amountMinor = amountOf(b);
    const reference = optionalText(b, 'reference', 100) ?? null;
    // Optional (proforma-and-test-mode.md): absent keeps the payment as before, with no choice recorded.
    const asked = b.receiptKind === undefined ? null : requireOneOf(b, 'receiptKind', PAYMENT_RECEIPT_KINDS);
    const key = parseKey(b);
    if (!isUuid(stayId)) throw stayNotFound();
    // folio.pay is in SAFE_MODE_ALLOWED: after expiry the guests in the house still settle, on the company's account too.
    if (method === 'company_account' && !this.licence.licenceIncludes(B2B_MODULE)) {
      throw new DomainError('module_not_licensed', 'Ovaj modul nije uključen u licencu.', 403);
    }
    const propertyId = await this.property.id();
    // The choice joins the hash only when sent, so the keys of payments made without it hash as before.
    const hash = requestHash('folio.pay', stayId, { method, amountMinor, reference, ...(asked ? { receiptKind: asked } : {}) });

    return this.write(async (tx) => {
      const businessDate = await this.days.lockOpen(tx, propertyId, 'share');
      // Lock order point 1: the reservation row (FOR SHARE) before the folio row, for every method. A cancel holds it
      // FOR UPDATE and checks for payments first (a key may not cancel with money on it), so a payment waits for the
      // cancel to commit instead of landing between the cancel's check and its commit. A payment on a cancelled
      // reservation still works, as before (folio.e2e-spec.ts).
      const found = await this.stay(tx, propertyId, stayId);
      const { rows: held } = await tx.execute<{ company_id: string | null }>(sql`
        SELECT company_id FROM reservation WHERE id = ${found.reservation_id} AND property_id = ${propertyId} FOR SHARE`);
      const companyId = method === 'company_account' ? (held[0]?.company_id ?? null) : null;
      const folio = await this.ensureFolio(tx, propertyId, stayId);
      const replayed = await this.replay(tx, propertyId, key, 'payment', hash);
      if (replayed) return { created: false, view: await this.payment(tx, propertyId, replayed) };
      if (folio.status === 'closed') throw folioClosed();
      if (method === 'company_account' && companyId === null) {
        throw new DomainError('no_company', 'Rezervacija nema firmu; plaćanje na račun firme nije moguće.', 422);
      }
      // In training mode a payment taken at the desk is a training payment, also without a choice (a card link is
      // refused in training mode and posts through payFromHub, never here, so it stays real).
      const mode = await this.training.statusIn(tx, propertyId);
      // Real money may not settle training charges (refused before any receipt rule). A card link paid through the hub
      // (payFromHub) is money already taken and is never refused; a training payment in training mode passes.
      if (!mode.trainingMode && (await this.hasOpenTrainingCharges(tx, propertyId, folio.id))) throw trainingChargesOpen();
      let receiptKind: PaymentReceiptKind | null = mode.trainingMode ? 'training' : null;
      if (asked) {
        if (asked === 'non_fiscal' && !nonFiscalAllowed(mode.trainingMode, mode.complianceMode)) {
          throw new DomainError(
            'non_fiscal_not_allowed',
            'Nefiskalni račun pri naplati je dozvoljen objektu kome je fiskalni račun po izboru, a ostalima samo u test režimu.',
            409,
          );
        }
        if (asked === 'fiscal' && !fiscalAllowed(mode.trainingMode)) {
          throw new DomainError('fiscal_device_missing', 'Fiskalni uređaj nije povezan, pa fiskalni račun ne može da se izda.', 409);
        }
        // In training mode every chosen receipt is a training one, so the property's first real payment, not a training
        // non-fiscal one, closes training mode (TrainingModeService.statusIn). No fiscal provider is called either way.
        receiptKind = mode.trainingMode ? 'training' : asked;
      }
      const id = await this.insertPayment(tx, {
        propertyId,
        folioId: folio.id,
        method,
        amountMinor,
        businessDate,
        reference,
        reversesPaymentId: null,
        reason: null,
        key,
        hash,
        actor,
        receiptKind,
      });
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'folio.pay',
        entity: 'payment',
        entityId: id,
        after: { folioId: folio.id, stayId, method, amountMinor, reference, businessDate, ...(receiptKind ? { receiptKind } : {}) },
      });
      return { created: true, view: await this.payment(tx, propertyId, id) };
    });
  }

  /** Money back: a payment of −amountMinor, only out of a credit (negative balance) and at most all of it. */
  async refund(stayId: string, raw: unknown, actor: Actor): Promise<Written<PaymentView>> {
    const b = asBody(raw);
    const method = requireOneOf(b, 'method', PAY_METHODS);
    const amountMinor = amountOf(b);
    const reason = requireText(b, 'reason', 500);
    const key = parseKey(b);
    if (!isUuid(stayId)) throw stayNotFound();
    const propertyId = await this.property.id();
    const hash = requestHash('folio.refund', stayId, { method, amountMinor, reason });

    return this.write(async (tx) => {
      const businessDate = await this.days.lockOpen(tx, propertyId, 'share');
      const folio = await this.ensureFolio(tx, propertyId, stayId);
      const replayed = await this.replay(tx, propertyId, key, 'payment', hash);
      if (replayed) return { created: false, view: await this.payment(tx, propertyId, replayed) };
      if (folio.status === 'closed') throw folioClosed();
      const { balanceMinor } = await this.balanceOf(tx, folio.id);
      const creditMinor = balanceMinor < 0 ? -balanceMinor : 0;
      if (amountMinor > creditMinor) {
        throw new DomainError('refund_exceeds_credit', 'Povraćaj ne može biti veći od preplate na foliju.', 422, { creditMinor });
      }
      const realCreditMinor = await this.realCredit(tx, propertyId, folio.id);
      // Out of a real credit the refund is real money, so it may not reach into the training part of the credit (that
      // would pay training cash out as real). With no real credit it is a training refund, capped by the credit above.
      if (realCreditMinor > 0 && amountMinor > realCreditMinor) {
        throw new DomainError(
          'refund_exceeds_real_credit',
          'Povraćaj je veći od prave preplate; probni deo (obuka) se ne isplaćuje kao pravi novac.',
          422,
          { creditMinor: realCreditMinor },
        );
      }
      const receiptKind: PaymentReceiptKind | null = realCreditMinor > 0 ? null : 'training';
      const refunded = negate(fromMinor(amountMinor, CURRENCY)).amount_minor;
      const id = await this.insertPayment(tx, {
        propertyId,
        folioId: folio.id,
        method,
        amountMinor: refunded,
        businessDate,
        reference: null,
        reversesPaymentId: null,
        reason,
        key,
        hash,
        actor,
        receiptKind,
      });
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'folio.refund',
        entity: 'payment',
        entityId: id,
        after: { folioId: folio.id, stayId, method, amountMinor: refunded, businessDate, reason, ...(receiptKind ? { receiptKind } : {}) },
      });
      return { created: true, view: await this.payment(tx, propertyId, id) };
    });
  }

  /**
   * The folio's real credit: its real payments (and real refunds and voids) minus its real lines; training payments and
   * their voids and refunds, and training lines with their corrections (0045), are left out. A refund returns the money
   * it comes out of: real (NULL) while this is above 0, and then at most this much; 'training' otherwise.
   */
  private async realCredit(tx: Tx, propertyId: string, folioId: string): Promise<number> {
    const { rows } = await tx.execute<{ real_credit: string }>(sql`
      SELECT ((SELECT coalesce(sum(p.amount_minor), 0) FROM payment p
                 LEFT JOIN payment o ON o.property_id = p.property_id AND o.id = p.reverses_payment_id
                WHERE p.property_id = ${propertyId} AND p.folio_id = ${folioId}
                  AND coalesce(p.receipt_kind, o.receipt_kind, '') <> 'training')
            - (SELECT coalesce(sum(l.amount_minor), 0) FROM folio_line l
                WHERE l.property_id = ${propertyId} AND l.folio_id = ${folioId} AND NOT l.training))::text AS real_credit`);
    return minorFrom(rows[0].real_credit);
  }

  /** A void: a payment of −amount, same method, that reverses `paymentId`. */
  async voidPayment(paymentId: string, raw: unknown, actor: Actor): Promise<Written<PaymentView>> {
    const b = asBody(raw);
    const reason = requireText(b, 'reason', 500);
    const key = parseKey(b);
    if (!isUuid(paymentId)) throw paymentNotFound();
    const propertyId = await this.property.id();
    const hash = requestHash('folio.void', paymentId, { reason });

    return this.write(async (tx) => {
      const businessDate = await this.days.lockOpen(tx, propertyId, 'share');
      const { rows: found } = await tx.execute<{
        folio_id: string;
        method: string;
        amount_minor: string;
        reverses_payment_id: string | null;
        receipt_kind: PaymentReceiptKind | null;
      }>(sql`
        SELECT folio_id, method, amount_minor::text AS amount_minor, reverses_payment_id, receipt_kind
          FROM payment WHERE id = ${paymentId} AND property_id = ${propertyId}`);
      const original = found[0];
      if (!original) throw paymentNotFound();
      const folio = await this.lockFolio(tx, propertyId, original.folio_id);
      const replayed = await this.replay(tx, propertyId, key, 'payment', hash);
      if (replayed) return { created: false, view: await this.payment(tx, propertyId, replayed) };
      if (folio.status === 'closed') throw folioClosed();
      if (original.reverses_payment_id !== null) {
        throw new DomainError('cannot_void_reversal', 'Storno plaćanja se ne može stornirati.', 422);
      }
      const { rows: voided } = await tx.execute(sql`
        SELECT 1 FROM payment WHERE property_id = ${propertyId} AND reverses_payment_id = ${paymentId}`);
      if (voided[0]) throw new DomainError('payment_already_voided', 'Plaćanje je već stornirano.', 409);
      const amountMinor = negate(fromMinor(minorFrom(original.amount_minor), CURRENCY)).amount_minor;
      const id = await this.insertPayment(tx, {
        propertyId,
        folioId: folio.id,
        method: original.method,
        amountMinor,
        businessDate,
        reference: null,
        reversesPaymentId: paymentId,
        reason,
        key,
        hash,
        actor,
        // A void is the same money going back: it keeps the kind of what it voids (a training refund's void stays training).
        receiptKind: original.receipt_kind,
      });
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'folio.void',
        entity: 'payment',
        entityId: id,
        after: { folioId: folio.id, reversesPaymentId: paymentId, method: original.method, amountMinor, businessDate, reason },
      });
      return { created: true, view: await this.payment(tx, propertyId, id) };
    });
  }

  // ---- the POS link (phase 2, Task 6) ----

  /**
   * A POS bill on the folio of a stay that is in house. The key is the POS bill
   * id: it is both the request key and the line's source_id, so a retry (same
   * body) answers the first line, and the same bill with another body or stay is
   * 409 idempotency_key_reused. A stay that is not in house, or a closed folio,
   * is 409 folio_closed and no line. Same lock order as charge(); the caller has
   * checked the shape of `input`. The device is no user: created_by stays null
   * and the audit names the device in `after`.
   */
  async chargeFromPos(deviceId: string, input: PosChargeInput): Promise<Written<{ lineId: string }>> {
    const { key, stayId, description, amountMinor, vatRateBp } = input;
    const propertyId = await this.property.id();
    const hash = requestHash('pos.charge', stayId, { description, amountMinor, vatRateBp });

    return this.write(async (tx) => {
      const businessDate = await this.days.lockOpen(tx, propertyId, 'share');
      const found = await this.stay(tx, propertyId, stayId);
      await tx.execute(sql`
        SELECT 1 FROM reservation WHERE id = ${found.reservation_id} AND property_id = ${propertyId} FOR SHARE`);
      const { status } = await this.stay(tx, propertyId, stayId);
      const folio = await this.ensureFolio(tx, propertyId, stayId);
      const replayed = await this.replay(tx, propertyId, key, 'folio_line', hash);
      if (replayed) return { created: false, view: { lineId: replayed } };
      if (folio.status === 'closed' || status !== 'in_house') throw folioClosed();
      if (!(await this.settings.read(tx, propertyId)).vatRatesBp.includes(vatRateBp)) {
        throw validationFailed('vatRateBp', 'PDV stopa nije među stopama u podešavanjima objekta.');
      }
      // A POS bill posted while the hotel is in training mode is a training charge too (not part of the hash).
      const { trainingMode: training } = await this.training.statusIn(tx, propertyId);
      const { rows } = await tx.execute<{ id: string }>(sql`
        INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date,
                                source_type, source_id, idempotency_key, request_hash, training)
        VALUES (${propertyId}, ${folio.id}, 'pos', ${description}, ${amountMinor}, ${vatRateBp}::int, ${businessDate}::date,
                'pos', ${key}, ${key}, ${hash}, ${training})
        RETURNING id`);
      const id = rows[0].id;
      await this.audit.record(tx, {
        propertyId,
        actorUserId: null,
        action: 'pos.charge',
        entity: 'folio_line',
        entityId: id,
        after: { deviceId, folioId: folio.id, stayId, key, description, amountMinor, vatRateBp, businessDate, ...(training ? { training } : {}) },
      });
      return { created: true, view: { lineId: id } };
    });
  }

  /**
   * Reverses the line a POS bill made. Repeating it answers the first
   * reversal (200, no new line), even after the folio was closed; a bill that
   * was never posted is 404 charge_not_found, a closed folio 409 folio_closed.
   * The reversal carries no request key (the unique reverses_line_id is its guard).
   */
  async voidFromPos(deviceId: string, key: string): Promise<Written<{ lineId: string }>> {
    const propertyId = await this.property.id();

    return this.write(async (tx) => {
      const businessDate = await this.days.lockOpen(tx, propertyId, 'share');
      const { rows: lines } = await tx.execute<{
        id: string;
        folio_id: string;
        description: string;
        amount_minor: string;
        vat_rate_bp: number | null;
        training: boolean;
      }>(sql`
        SELECT id, folio_id, description, amount_minor::text AS amount_minor, vat_rate_bp, training
          FROM folio_line WHERE property_id = ${propertyId} AND source_type = 'pos' AND source_id = ${key}`);
      const original = lines[0];
      if (!original) throw new PosChargeNotFound(key);
      const folio = await this.lockFolio(tx, propertyId, original.folio_id);
      const { rows: reversed } = await tx.execute<{ id: string }>(sql`
        SELECT id FROM folio_line WHERE property_id = ${propertyId} AND reverses_line_id = ${original.id}`);
      if (reversed[0]) return { created: false, view: { lineId: reversed[0].id } };
      if (folio.status === 'closed') throw folioClosed();
      const amountMinor = negate(fromMinor(minorFrom(original.amount_minor), CURRENCY)).amount_minor;
      const reason = 'Storno računa sa POS-a';
      const { rows } = await tx.execute<{ id: string }>(sql`
        INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date,
                                source_type, reverses_line_id, reason, training)
        VALUES (${propertyId}, ${folio.id}, 'correction', ${`Storno: ${original.description}`}, ${amountMinor},
                ${original.vat_rate_bp}::int, ${businessDate}::date, 'reversal', ${original.id}, ${reason}, ${original.training})
        RETURNING id`);
      const id = rows[0].id;
      await this.audit.record(tx, {
        propertyId,
        actorUserId: null,
        action: 'pos.void',
        entity: 'folio_line',
        entityId: id,
        after: { deviceId, folioId: folio.id, key, reversesLineId: original.id, amountMinor, businessDate },
      });
      return { created: true, view: { lineId: id } };
    });
  }

  // ---- card payments through the hub (phase 3, Task 14) ----

  /**
   * A card payment the hub reported paid, posted as method card_link in the
   * caller's transaction (the payment.result handler of OnlinePaymentsService,
   * after it locked the business day, the reservation and then its card_link row;
   * the folio comes after the card_link row, as in change-dates and link issuing,
   * which also take the reservation before card_link). By analogy with chargeFromPos the key
   * is the link id: the same link again returns the first payment's id, never
   * a second payment. Posted on a stay in any status (money taken for a
   * cancelled reservation is still recorded). Returns null, posting nothing,
   * when the folio is closed: the caller flags the link for the front desk.
   * Same lock order as pay(); no user, so created_by is null and the audit
   * names the link.
   */
  async payFromHub(
    tx: Tx,
    propertyId: string,
    stayId: string,
    input: { key: string; amountMinor: number; reference: string | null },
  ): Promise<string | null> {
    const { key, amountMinor, reference } = input;
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || amountMinor > MAX_AMOUNT_MINOR) {
      throw new Error(`folio: card_link amount ${amountMinor} is out of range`);
    }
    const hash = requestHash('hub.card_link', stayId, { amountMinor });
    const businessDate = await this.days.lockOpen(tx, propertyId, 'share');
    const found = await this.stay(tx, propertyId, stayId);
    await tx.execute(sql`
      SELECT 1 FROM reservation WHERE id = ${found.reservation_id} AND property_id = ${propertyId} FOR SHARE`);
    const folio = await this.ensureFolio(tx, propertyId, stayId);
    const replayed = await this.replay(tx, propertyId, key, 'payment', hash);
    if (replayed) return replayed;
    if (folio.status === 'closed') return null;
    const { rows } = await tx.execute<{ id: string }>(sql`
      INSERT INTO payment (property_id, folio_id, method, amount_minor, business_date, reference, idempotency_key, request_hash)
      VALUES (${propertyId}, ${folio.id}, 'card_link', ${amountMinor}, ${businessDate}::date, ${reference}, ${key}, ${hash})
      RETURNING id`);
    const id = rows[0].id;
    await this.audit.record(tx, {
      propertyId,
      actorUserId: null,
      action: 'folio.pay_card_link',
      entity: 'payment',
      entityId: id,
      after: { folioId: folio.id, stayId, cardLinkId: key, method: 'card_link', amountMinor, reference, businessDate },
    });
    return id;
  }

  // ---- helpers ----

  /**
   * Runs a writing transaction. A request key that reached the unique index
   * of its table first through another transaction (another folio: the folio
   * lock does not serialise them) is 409 idempotency_key_reused.
   */
  private async write<T>(fn: (tx: Tx) => Promise<Written<T>>): Promise<Written<T>> {
    try {
      return await this.db.transaction(fn);
    } catch (err) {
      const constraint = constraintOf(err);
      if (
        isUniqueViolation(err) &&
        (constraint === 'folio_line_key' || constraint === 'folio_line_pos_source' || constraint === 'payment_key')
      ) {
        throw keyReused();
      }
      throw err;
    }
  }

  /**
   * The id of the earlier result of this request (same key, same table, same
   * hash), null for a new key; 409 idempotency_key_reused when the key was
   * used for anything else.
   */
  private async replay(tx: Tx, propertyId: string, key: string, source: KeySource, hash: string): Promise<string | null> {
    const found = await findKey(tx, propertyId, key);
    if (!found) return null;
    if (found.source !== source || found.request_hash !== hash) throw keyReused();
    return found.id;
  }

  private async stay(tx: Tx, propertyId: string, stayId: string): Promise<StayRow> {
    const { rows } = await tx.execute<StayRow>(
      sql`SELECT id, reservation_id, status FROM stay WHERE id = ${stayId} AND property_id = ${propertyId}`,
    );
    if (!rows[0]) throw stayNotFound();
    return rows[0];
  }

  private async lockFolio(tx: Tx, propertyId: string, folioId: string): Promise<LockedFolio> {
    const { rows } = await tx.execute<LockedFolio>(
      sql`SELECT id, status FROM folio WHERE id = ${folioId} AND property_id = ${propertyId} FOR UPDATE`,
    );
    if (!rows[0]) throw new Error(`folio: ${folioId} not found`);
    return rows[0];
  }

  private async insertPayment(
    tx: Tx,
    p: {
      propertyId: string;
      folioId: string;
      method: string;
      amountMinor: number;
      businessDate: string;
      reference: string | null;
      reversesPaymentId: string | null;
      reason: string | null;
      key: string;
      hash: string;
      actor: Actor;
      receiptKind?: PaymentReceiptKind | null;
    },
  ): Promise<string> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      INSERT INTO payment (property_id, folio_id, method, amount_minor, business_date, reference, reverses_payment_id,
                           reason, idempotency_key, request_hash, created_by, receipt_kind)
      VALUES (${p.propertyId}, ${p.folioId}, ${p.method}, ${p.amountMinor}, ${p.businessDate}::date, ${p.reference},
              ${p.reversesPaymentId}::uuid, ${p.reason}, ${p.key}, ${p.hash}, ${p.actor.id}, ${p.receiptKind ?? null})
      RETURNING id`);
    return rows[0].id;
  }

  /** The lines of a folio, in folio order (Ruling 30). */
  folioLines(tx: Tx, propertyId: string, folioId: string): Promise<LineView[]> {
    return this.lines(tx, propertyId, sql`l.folio_id = ${folioId}`);
  }

  /** The payments of a folio, in the order taken. */
  folioPayments(tx: Tx, propertyId: string, folioId: string): Promise<PaymentView[]> {
    return this.payments(tx, propertyId, sql`p.folio_id = ${folioId}`);
  }

  private async lines(tx: Tx, propertyId: string, where: SQL): Promise<LineView[]> {
    const { rows } = await tx.execute<LineRow>(sql`
      SELECT l.id, l.kind, l.description, l.amount_minor::text AS amount_minor, l.vat_rate_bp,
             l.business_date::text AS business_date, l.night::text AS night, l.source_type, l.reverses_line_id,
             r.id AS reversed_by, l.reason, l.created_at, l.training
        FROM folio_line l
        LEFT JOIN folio_line r ON r.reverses_line_id = l.id AND r.property_id = l.property_id
       WHERE l.property_id = ${propertyId} AND ${where}
       ORDER BY l.created_at, l.night NULLS LAST, l.id`);
    return rows.map(lineView);
  }

  private async line(tx: Tx, propertyId: string, id: string): Promise<LineView> {
    const [view] = await this.lines(tx, propertyId, sql`l.id = ${id}`);
    return view;
  }

  private async payments(tx: Tx, propertyId: string, where: SQL): Promise<PaymentView[]> {
    const { rows } = await tx.execute<PaymentRow>(sql`
      SELECT p.id, p.method, p.amount_minor::text AS amount_minor, p.business_date::text AS business_date, p.reference,
             p.reverses_payment_id, v.id AS voided_by, p.reason, p.created_at, p.receipt_kind
        FROM payment p
        LEFT JOIN payment v ON v.reverses_payment_id = p.id AND v.property_id = p.property_id
       WHERE p.property_id = ${propertyId} AND ${where}
       ORDER BY p.created_at, p.id`);
    return rows.map(paymentView);
  }

  private async payment(tx: Tx, propertyId: string, id: string): Promise<PaymentView> {
    const [view] = await this.payments(tx, propertyId, sql`p.id = ${id}`);
    return view;
  }

  /**
   * The stay's agreed nights (stay_night) priced above 0 that have no
   * accommodation line yet, by night; with `before`, only nights before that
   * day. The folio view lists them; check-out and its preview post them
   * (StayLifecycleService), so both read the same rule.
   */
  async unpostedNights(
    tx: Tx,
    propertyId: string,
    stayId: string,
    before?: string,
  ): Promise<Array<{ night: string; priceMinor: number }>> {
    const { rows } = await tx.execute<{ night: string; price_minor: string }>(sql`
      SELECT n.day::text AS night, n.price_minor::text AS price_minor
        FROM stay_night n
       WHERE n.property_id = ${propertyId} AND n.stay_id = ${stayId} AND n.price_minor > 0
         ${before === undefined ? sql`` : sql`AND n.day < ${before}::date`}
         AND NOT EXISTS (
               SELECT 1 FROM folio_line l JOIN folio f ON f.id = l.folio_id AND f.property_id = l.property_id
                WHERE f.property_id = n.property_id AND f.stay_id = n.stay_id
                  AND l.kind = 'accommodation' AND l.night = n.day)
       ORDER BY n.day`);
    return rows.map((r) => ({ night: r.night, priceMinor: minorFrom(r.price_minor) }));
  }
}
