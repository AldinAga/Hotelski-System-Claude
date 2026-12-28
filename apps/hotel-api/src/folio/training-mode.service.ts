import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { asBody, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { LegalProfileService, type FiscalComplianceMode } from '../legal/legal-profile.service';
import type { Actor } from '../reservations/reservations.service';

// Training mode of a property (owner rule 2026-12-28, docs/contracts/proforma-and-test-mode.md). Only the owner
// switches it (@Roles('owner') on the PUT). It marks documents and payments and never turns a rule off. It counts
// only while the property has no real payment: the first one closes it for good (409 training_closed on switching it
// on; switching it off is always allowed). The hotel has no fiscal device, so fiscal_document_id is never written and
// a real payment is any payment that is not a training one.

/** What the front desk may ask for at a payment (POST /stays/:id/folio/payments, field receiptKind). */
export const PAYMENT_RECEIPT_KINDS = ['fiscal', 'non_fiscal'] as const;
export type PaymentReceiptKind = 'fiscal' | 'training' | 'non_fiscal';

/**
 * The one place that decides whether a payment may go without a fiscal receipt (owner P1, 2026-12-28): a property that
 * is not obliged to fiscalise ('optional') chooses per payment, also outside training mode; an obliged one only in
 * training mode.
 */
export function nonFiscalAllowed(trainingMode: boolean, complianceMode: FiscalComplianceMode | string | null): boolean {
  return complianceMode === 'optional' || trainingMode;
}

/**
 * Whether the property has a fiscal device. shortcut: always false, the hotel has no fiscal provider yet
 * (@platform/fiscal-rs is not wired in); replace with the provider's configuration when it arrives.
 */
export const FISCAL_DEVICE_AVAILABLE = false;

/**
 * Whether a payment may ask for a fiscal receipt (owner P8): with a device always; without one only in training mode,
 * where the receipt is a training receipt. Never refused for not being obliged to fiscalise.
 */
export function fiscalAllowed(trainingMode: boolean, deviceAvailable = FISCAL_DEVICE_AVAILABLE): boolean {
  return deviceAvailable || trainingMode;
}

export interface TrainingModeView {
  /** On only while switched on and still available. */
  trainingMode: boolean;
  /** False once the property has a real (not training) payment; training mode can then never be switched on again. */
  trainingAvailable: boolean;
  /** The legal profile's mode; null before the profile is saved. */
  complianceMode: FiscalComplianceMode | null;
  /** nonFiscalAllowed(trainingMode, complianceMode). */
  canChooseNonFiscal: boolean;
}

@Injectable()
export class TrainingModeService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly legal: LegalProfileService,
  ) {}

  async get(): Promise<TrainingModeView> {
    const propertyId = await this.property.id();
    return this.db.transaction((tx) => this.statusIn(tx, propertyId), { accessMode: 'read only' });
  }

  /** The state inside a caller's transaction (documents, payments); writes nothing, takes no lock. */
  async statusIn(tx: Tx, propertyId: string): Promise<TrainingModeView> {
    // Closed by the first real payment: any payment that is not a training one (unmarked ones included; a voided real
    // payment still exists), or one with a fiscal document. A void counts as what it voids, so a voided training
    // payment does not close it.
    const { rows } = await tx.execute<{ stored: boolean | null; closed: boolean }>(sql`
      SELECT (SELECT training_mode FROM property_settings WHERE property_id = ${propertyId}) AS stored,
             EXISTS (SELECT 1 FROM payment p
                       LEFT JOIN payment o ON o.property_id = p.property_id AND o.id = p.reverses_payment_id
                      WHERE p.property_id = ${propertyId}
                        AND (coalesce(p.receipt_kind, o.receipt_kind, '') <> 'training' OR p.fiscal_document_id IS NOT NULL)) AS closed`);
    const available = !rows[0].closed;
    const trainingMode = rows[0].stored === true && available;
    const complianceMode = (await this.legal.getIn(tx, propertyId)).fiscalComplianceMode;
    return { trainingMode, trainingAvailable: available, complianceMode, canChooseNonFiscal: nonFiscalAllowed(trainingMode, complianceMode) };
  }

  /** PUT { enabled }: 422 field enabled unless a boolean; switching on after a real fiscal document is 409 training_closed. */
  async update(raw: unknown, actor: Actor): Promise<TrainingModeView> {
    const enabled = asBody(raw).enabled;
    if (typeof enabled !== 'boolean') throw validationFailed('enabled');
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO property_settings (property_id) VALUES (${propertyId}) ON CONFLICT DO NOTHING`);
      await tx.execute(sql`SELECT 1 FROM property_settings WHERE property_id = ${propertyId} FOR UPDATE`);
      const before = await this.statusIn(tx, propertyId);
      if (enabled && !before.trainingAvailable) {
        throw new DomainError('training_closed', 'Objekat već ima pravu uplatu, pa se test režim više ne može uključiti.', 409);
      }
      // A pending card link is real money the guest may still pay: no training mode beside it (card links refuse the
      // other way round). A link past its expiry no longer counts.
      if (enabled) {
        const { rows: links } = await tx.execute(sql`
          SELECT 1 FROM card_link WHERE property_id = ${propertyId} AND status = 'pending'
             AND expires_at > ${this.clock().toISOString()}::timestamptz LIMIT 1`);
        if (links.length > 0) {
          throw new DomainError('card_link_in_training', 'Postoji otvoren link za plaćanje karticom, pa se test režim ne može uključiti.', 409);
        }
      }
      await tx.execute(sql`
        UPDATE property_settings SET training_mode = ${enabled}, updated_at = ${this.clock().toISOString()}::timestamptz
         WHERE property_id = ${propertyId}`);
      const after = await this.statusIn(tx, propertyId);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'training_mode.update',
        entity: 'property_settings',
        entityId: propertyId,
        before: { trainingMode: before.trainingMode },
        after: { trainingMode: after.trainingMode },
      });
      return after;
    });
  }
}
