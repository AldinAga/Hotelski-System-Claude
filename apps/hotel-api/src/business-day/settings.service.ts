import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { asBody, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import type { Actor } from '../reservations/reservations.service';

// The property's operating settings (property_settings): when the night audit
// runs by itself, whether a no-show is charged, and the VAT rates the folio
// may use, and the tourist tax settings (0040). Tax rates are never in code
// (spec 13.2): they come from here.
// GET without a row answers the defaults and writes nothing; PUT upserts.

export interface PropertySettings {
  /** 'HH:MM' in the property's timezone; null: no automatic night audit. */
  autoCloseTime: string | null;
  noShowCharge: 'none' | 'first_night';
  /** Basis points (1000 = 10 %); null: accommodation VAT not shown. */
  accommodationVatBp: number | null;
  /** The rates (basis points) a manual charge may carry, in the order set. */
  vatRatesBp: number[];
  /** Tourist tax (owner decision E4, 0040): how it is charged. Settings only; nothing posts it yet. */
  touristTaxMode: TouristTaxMode;
  /** Minor units per guest and night, or per stay; required unless the mode is none. */
  touristTaxAmountMinor: number | null;
  /** Its own line on the document, or charged outside the receipt. */
  touristTaxOnReceipt: TouristTaxOnReceipt;
}

export const TOURIST_TAX_MODES = ['none', 'per_guest_night', 'flat_per_stay'] as const;
export type TouristTaxMode = (typeof TOURIST_TAX_MODES)[number];
export const TOURIST_TAX_ON_RECEIPT = ['line', 'excluded'] as const;
export type TouristTaxOnReceipt = (typeof TOURIST_TAX_ON_RECEIPT)[number];
/** The CHECK of 0040: 1 000 000,00 RSD. */
export const MAX_TOURIST_TAX_MINOR = 100_000_000;

export const DEFAULT_SETTINGS: PropertySettings = {
  autoCloseTime: null,
  noShowCharge: 'none',
  accommodationVatBp: null,
  vatRatesBp: [],
  touristTaxMode: 'none',
  touristTaxAmountMinor: null,
  touristTaxOnReceipt: 'line',
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const NO_SHOW_CHARGES = ['none', 'first_night'] as const;
export const MAX_VAT_RATES = 5;

const isRate = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10_000;
const isOneOf = (list: readonly string[], v: unknown): boolean => typeof v === 'string' && list.includes(v);

/**
 * The fields present in a PUT body, checked: absent fields are left out (the
 * stored value stays), null clears autoCloseTime and accommodationVatBp.
 * noShowCharge and vatRatesBp cannot be null. Every failure is 422
 * validation_failed naming the field.
 */
export function parseSettingsInput(raw: unknown): Partial<PropertySettings> {
  const b = asBody(raw);
  const out: Partial<PropertySettings> = {};
  if (b.autoCloseTime !== undefined) {
    const v = b.autoCloseTime;
    if (v !== null && (typeof v !== 'string' || !TIME.test(v))) throw validationFailed('autoCloseTime');
    out.autoCloseTime = v as string | null;
  }
  if (b.noShowCharge !== undefined) {
    const v = b.noShowCharge;
    if (typeof v !== 'string' || !(NO_SHOW_CHARGES as readonly string[]).includes(v)) throw validationFailed('noShowCharge');
    out.noShowCharge = v as PropertySettings['noShowCharge'];
  }
  if (b.accommodationVatBp !== undefined) {
    const v = b.accommodationVatBp;
    if (v !== null && !isRate(v)) throw validationFailed('accommodationVatBp');
    out.accommodationVatBp = v as number | null;
  }
  if (b.vatRatesBp !== undefined) {
    const v = b.vatRatesBp;
    if (!Array.isArray(v) || v.length > MAX_VAT_RATES || !v.every(isRate) || new Set(v).size !== v.length) {
      throw validationFailed('vatRatesBp');
    }
    out.vatRatesBp = [...(v as number[])];
  }
  if (b.touristTaxMode !== undefined) {
    if (!isOneOf(TOURIST_TAX_MODES, b.touristTaxMode)) throw validationFailed('touristTaxMode');
    out.touristTaxMode = b.touristTaxMode as TouristTaxMode;
  }
  if (b.touristTaxAmountMinor !== undefined) {
    const v = b.touristTaxAmountMinor;
    if (v !== null && !(typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_TOURIST_TAX_MINOR)) {
      throw validationFailed('touristTaxAmountMinor');
    }
    out.touristTaxAmountMinor = v as number | null;
  }
  if (b.touristTaxOnReceipt !== undefined) {
    if (!isOneOf(TOURIST_TAX_ON_RECEIPT, b.touristTaxOnReceipt)) throw validationFailed('touristTaxOnReceipt');
    out.touristTaxOnReceipt = b.touristTaxOnReceipt as TouristTaxOnReceipt;
  }
  return out;
}

/** A mode other than none needs an amount: checked on the merged settings, because a PUT may send either field alone. */
export function checkTouristTax(s: PropertySettings): void {
  if (s.touristTaxMode !== 'none' && s.touristTaxAmountMinor === null) {
    throw validationFailed('touristTaxAmountMinor', 'Upišite iznos boravišne takse ili izaberite „Bez takse“.');
  }
}

type SettingsRow = {
  auto_close_time: string | null;
  no_show_charge: PropertySettings['noShowCharge'];
  accommodation_vat_bp: number | null;
  vat_rates_bp: number[];
  tourist_tax_mode: TouristTaxMode;
  tourist_tax_amount_minor: number | null;
  tourist_tax_on_receipt: TouristTaxOnReceipt;
};

const SETTINGS_COLUMNS = sql`to_char(auto_close_time, 'HH24:MI') AS auto_close_time, no_show_charge,
  accommodation_vat_bp, array_to_json(vat_rates_bp) AS vat_rates_bp,
  tourist_tax_mode, tourist_tax_amount_minor, tourist_tax_on_receipt`;

function viewOf(r: SettingsRow): PropertySettings {
  return {
    autoCloseTime: r.auto_close_time,
    noShowCharge: r.no_show_charge,
    accommodationVatBp: r.accommodation_vat_bp,
    vatRatesBp: r.vat_rates_bp,
    touristTaxMode: r.tourist_tax_mode,
    touristTaxAmountMinor: r.tourist_tax_amount_minor,
    touristTaxOnReceipt: r.tourist_tax_on_receipt,
  };
}

@Injectable()
export class SettingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
  ) {}

  async get(): Promise<PropertySettings> {
    const propertyId = await this.property.id();
    return this.read(this.db, propertyId);
  }

  /** The settings inside a caller's transaction (folio, night audit); defaults without a row, no write. */
  async read(q: Db | Tx, propertyId: string): Promise<PropertySettings> {
    const { rows } = await q.execute<SettingsRow>(
      sql`SELECT ${SETTINGS_COLUMNS} FROM property_settings WHERE property_id = ${propertyId}`,
    );
    return rows[0] ? viewOf(rows[0]) : { ...DEFAULT_SETTINGS, vatRatesBp: [] };
  }

  async update(raw: unknown, actor: Actor): Promise<PropertySettings> {
    const patch = parseSettingsInput(raw);
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO property_settings (property_id) VALUES (${propertyId}) ON CONFLICT DO NOTHING`);
      const { rows } = await tx.execute<SettingsRow>(
        sql`SELECT ${SETTINGS_COLUMNS} FROM property_settings WHERE property_id = ${propertyId} FOR UPDATE`,
      );
      const before = viewOf(rows[0]);
      const after: PropertySettings = { ...before, ...patch };
      checkTouristTax(after);
      // Validated integers only, so the array literal cannot carry anything else.
      const rates = `{${after.vatRatesBp.join(',')}}`;
      await tx.execute(sql`
        UPDATE property_settings
           SET auto_close_time = ${after.autoCloseTime}::time,
               no_show_charge = ${after.noShowCharge},
               accommodation_vat_bp = ${after.accommodationVatBp}::int,
               vat_rates_bp = ${rates}::int[],
               tourist_tax_mode = ${after.touristTaxMode},
               tourist_tax_amount_minor = ${after.touristTaxAmountMinor}::int,
               tourist_tax_on_receipt = ${after.touristTaxOnReceipt},
               updated_at = ${this.clock().toISOString()}::timestamptz
         WHERE property_id = ${propertyId}`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'settings.update',
        entity: 'property_settings',
        entityId: propertyId,
        before,
        after,
      });
      return after;
    });
  }
}
