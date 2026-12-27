import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { isUuid } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';
import { deny, type LicenceRequest } from './licence.guard';

/** True when the guard let this @InHouseRead request through under a suspension or revocation: answer for in-house stays only. */
export function inHouseOnly(req: LicenceRequest): boolean {
  return req.licenceInHouseOnly !== undefined;
}

/**
 * The second half of SUSPENDED_IN_HOUSE_READ (safe-mode.ts): on a request the guard marked, the id must belong to a
 * stay that is in the house now, else the same 403 the guard gives (licence_suspended or licence_revoked, same
 * details). Checked before the read, so an unknown id answers the same 403 and says nothing about what exists.
 * Without the mark it does nothing.
 */
@Injectable()
export class InHouseGate {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly property: PropertyContext,
  ) {}

  /** GET /stays/:id/folio, GET /stays/:id/folio/documents. */
  stay(req: LicenceRequest, stayId: string): Promise<void> {
    return this.require(req, stayId, (p) => sql`
      SELECT 1 FROM stay s WHERE s.property_id = ${p} AND s.id = ${stayId} AND s.status = 'in_house'`);
  }

  /** GET /reservations/:id: the reservation has a stay in the house (its other stays come with it, as the route returns them). */
  reservation(req: LicenceRequest, reservationId: string): Promise<void> {
    return this.require(req, reservationId, (p) => sql`
      SELECT 1 FROM stay s WHERE s.property_id = ${p} AND s.reservation_id = ${reservationId} AND s.status = 'in_house'`);
  }

  /** GET /folio-documents/:id: the document's folio belongs to a stay in the house. */
  document(req: LicenceRequest, documentId: string): Promise<void> {
    return this.require(req, documentId, (p) => sql`
      SELECT 1 FROM folio_document d
        JOIN folio f ON f.property_id = d.property_id AND f.id = d.folio_id
        JOIN stay s ON s.property_id = f.property_id AND s.id = f.stay_id
       WHERE d.property_id = ${p} AND d.id = ${documentId} AND s.status = 'in_house'`);
  }

  private async require(req: LicenceRequest, id: string, query: (propertyId: string) => SQL): Promise<void> {
    const lock = req.licenceInHouseOnly;
    if (!lock) return;
    const refusal = deny(lock.code, { module: lock.module, action: lock.action });
    if (!isUuid(id)) throw refusal;
    const { rows } = await this.db.execute(query(await this.property.id()));
    if (!rows[0]) throw refusal;
  }
}
