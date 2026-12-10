import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Roles } from '../auth/auth.guard';
import { DomainError } from '../common/domain-error';
import { isUuid, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';
import { LicensedAction } from '../licensing/licensed-action';
import { minorFrom } from './folio.service';
import { buildIpsPayload, isValidRsAccount, normalizeRsAccount, reservationReference } from './ips-qr';

export interface IpsQrView {
  payload: string;
  amountMinor: number;
  /** The 18 digits written in the code. */
  account: string;
  /** RO: model 00 and the reservation number without dashes. */
  reference: string;
}

// The NBS IPS QR for paying a reservation by bank transfer (Task 13). Read
// only: the payment is recorded by hand as an ips_qr payment on the folio.
// ips.view works in safe mode (SAFE_MODE_ALLOWED).
@Controller()
@Roles('owner', 'manager', 'receptionist')
export class IpsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly property: PropertyContext,
  ) {}

  @Get('reservations/:id/ips-qr')
  @LicensedAction('hotel.folio', 'ips.view')
  async qr(@Param('id') id: string, @Query('amountMinor') amountRaw?: string): Promise<IpsQrView> {
    const notFound = new DomainError('reservation_not_found', 'Rezervacija ne postoji.', 404);
    if (!isUuid(id)) throw notFound;
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<{
      number: string;
      property_name: string;
      legal_name: string | null;
      bank_account: string | null;
      nights: string;
      paid: string;
    }>(sql`
      SELECT r.number, p.name AS property_name, lp.legal_name, lp.bank_account,
             (SELECT coalesce(sum(n.price_minor), 0) FROM stay_night n
                JOIN stay s ON s.id = n.stay_id AND s.property_id = n.property_id
               WHERE s.reservation_id = r.id AND s.property_id = r.property_id)::text AS nights,
             (SELECT coalesce(sum(pm.amount_minor), 0) FROM payment pm
                JOIN folio f ON f.id = pm.folio_id AND f.property_id = pm.property_id
               WHERE f.reservation_id = r.id AND f.property_id = r.property_id)::text AS paid
        FROM reservation r
        JOIN property p ON p.id = r.property_id
        LEFT JOIN legal_profile lp ON lp.property_id = r.property_id
       WHERE r.id = ${id} AND r.property_id = ${propertyId}`);
    const r = rows[0];
    if (!r) throw notFound;
    if (!r.bank_account) {
      throw new DomainError('bank_account_missing', 'Za IPS QR upišite broj tekućeg računa u pravnom profilu objekta.', 409);
    }
    if (!isValidRsAccount(r.bank_account)) {
      throw new DomainError('bank_account_invalid', 'Broj računa u pravnom profilu nema ispravne kontrolne cifre; proverite ga.', 409);
    }

    let amountMinor: number;
    if (amountRaw === undefined) {
      amountMinor = minorFrom(r.nights) - minorFrom(r.paid);
      if (amountMinor <= 0) throw new DomainError('nothing_due', 'Rezervacija je plaćena: nema iznosa za IPS QR.', 409);
    } else {
      amountMinor = /^\d{1,13}$/.test(amountRaw) ? Number(amountRaw) : 0;
      if (amountMinor <= 0) throw validationFailed('amountMinor');
    }

    const reference = reservationReference(r.number);
    const payload = buildIpsPayload({
      account: r.bank_account,
      // The legal name is optional in the profile; the property's name stands in for it.
      payeeName: r.legal_name ?? r.property_name,
      amountMinor,
      purpose: `Uplata za rezervaciju ${r.number}`,
      reference,
    });
    return { payload, amountMinor, account: normalizeRsAccount(r.bank_account)!, reference };
  }
}
