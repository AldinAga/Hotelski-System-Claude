import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import { parseKey } from '../common/idempotency';
import { asBody, isUuid, requireText, validationFailed, type Body } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';
import { FolioService, MAX_AMOUNT_MINOR, PosChargeNotFound, type Written } from '../folio/folio.service';

export const POS_LINK_MODULE = 'hotel.pos_link';

export interface PosDevice {
  id: string;
  name: string;
}

export interface PosDeviceView extends PosDevice {
  createdAt: string;
  revokedAt: string | null;
}

export interface InHouseGuest {
  stayId: string;
  unit: string;
  guestName: string;
  boardPlan: string;
  /** The board plan includes more than the room (anything but RO): the POS may waive the bill. */
  entitlement: boolean;
}

const CREDENTIAL_FORMAT = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url
const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();
// Compared when the device is unknown, so an unknown id costs the same as a wrong credential.
const NO_DEVICE_HASH = sha256('no-such-device');

const deviceNotFound = () => new DomainError('device_not_found', 'POS uređaj ne postoji.', 404);
const MAX_IN_HOUSE = 20;

/** An integer in [min, max]; otherwise 422 naming the field. */
function intField(b: Body, field: string, min: number, max: number): number {
  const v = b[field];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw validationFailed(field);
  return v;
}

/** Management of POS devices (owner, manager) and the calls a device makes. */
@Injectable()
export class PosLinkService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly folio: FolioService,
  ) {}

  // ---- devices (a signed-in owner or manager) ----

  /** The credential leaves only in this answer; the database keeps its SHA-256. */
  async createDevice(name: string, actor: AuthUser): Promise<{ id: string; credential: string }> {
    const propertyId = await this.property.id();
    const credential = randomBytes(32).toString('base64url');
    const hash = sha256(credential).toString('hex');
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`INSERT INTO pos_device (property_id, name, credential_hash) VALUES (${propertyId}, ${name}, ${hash}) RETURNING id`,
      );
      const id = rows[0].id;
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'pos.device.create',
        entity: 'pos_device',
        entityId: id,
        after: { name },
      });
      return { id, credential };
    });
  }

  async listDevices(): Promise<PosDeviceView[]> {
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<{ id: string; name: string; created_at: string; revoked_at: string | null }>(sql`
      SELECT id, name, created_at, revoked_at FROM pos_device WHERE property_id = ${propertyId} ORDER BY created_at, id`);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: new Date(r.created_at).toISOString(),
      revokedAt: r.revoked_at === null ? null : new Date(r.revoked_at).toISOString(),
    }));
  }

  /** Repeating it is a no-op (200); the first revocation time stays. */
  async revokeDevice(id: string, actor: AuthUser): Promise<{ id: string; revoked: true }> {
    if (!isUuid(id)) throw deviceNotFound();
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ revoked_at: string | null }>(
        sql`SELECT revoked_at FROM pos_device WHERE id = ${id} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!rows[0]) throw deviceNotFound();
      if (rows[0].revoked_at === null) {
        await tx.execute(sql`UPDATE pos_device SET revoked_at = now() WHERE id = ${id} AND property_id = ${propertyId}`);
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'pos.device.revoke',
          entity: 'pos_device',
          entityId: id,
        });
      }
      return { id, revoked: true as const };
    });
  }

  // ---- the device itself ----

  /**
   * The device the headers belong to, or null: unknown id, wrong credential,
   * revoked, malformed. The hash is compared with timingSafeEqual in every case,
   * so the caller learns nothing from the answer or its timing.
   */
  async authenticate(id: unknown, credential: unknown): Promise<PosDevice | null> {
    const idOk = typeof id === 'string' && isUuid(id);
    const credentialOk = typeof credential === 'string' && CREDENTIAL_FORMAT.test(credential);
    const propertyId = await this.property.id();
    type DeviceRow = { id: string; name: string; credential_hash: string; revoked_at: string | null };
    let row: DeviceRow | undefined;
    if (idOk) {
      const { rows } = await this.db.execute<DeviceRow>(sql`
        SELECT id, name, credential_hash, revoked_at FROM pos_device WHERE id = ${id} AND property_id = ${propertyId}`);
      row = rows[0];
    }
    const stored = row ? Buffer.from(row.credential_hash, 'hex') : NO_DEVICE_HASH;
    const given = sha256(credentialOk ? (credential as string) : 'malformed');
    const same = stored.length === given.length && timingSafeEqual(stored, given);
    return row && same && credentialOk && row.revoked_at === null ? { id: row.id, name: row.name } : null;
  }

  /** Guests in the house whose room number or surname starts with `q` (all of them without q), at most 20. */
  async inHouse(q: unknown): Promise<InHouseGuest[]> {
    if (q !== undefined && (typeof q !== 'string' || q.length > 100)) throw validationFailed('q');
    const text = typeof q === 'string' ? q.trim() : '';
    const propertyId = await this.property.id();
    const pattern = `${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const { rows } = await this.db.execute<{
      stay_id: string;
      unit: string;
      first_name: string | null;
      last_name: string | null;
      board: string;
    }>(sql`
      SELECT s.id AS stay_id, u.name AS unit, g.first_name, g.last_name, rp.board
        FROM stay s
        JOIN unit u ON u.property_id = s.property_id AND u.id = s.unit_id
        JOIN rate_plan rp ON rp.property_id = s.property_id AND rp.id = s.rate_plan_id
        LEFT JOIN stay_guest sg ON sg.property_id = s.property_id AND sg.stay_id = s.id AND sg.is_primary
        LEFT JOIN guest g ON g.property_id = sg.property_id AND g.id = sg.guest_id
       WHERE s.property_id = ${propertyId} AND s.status = 'in_house'
         ${text === '' ? sql`` : sql`AND (u.name ILIKE ${pattern} OR g.last_name ILIKE ${pattern})`}
       ORDER BY u.name, s.id
       LIMIT ${MAX_IN_HOUSE}`);
    return rows.map((r) => ({
      stayId: r.stay_id,
      unit: r.unit,
      guestName: [r.first_name, r.last_name].filter(Boolean).join(' '),
      boardPlan: r.board,
      entitlement: r.board !== 'RO',
    }));
  }

  /** A POS bill on a guest's folio: 201 with the new line, 200 with the first line when the bill was sent before. */
  charge(device: PosDevice, raw: unknown): Promise<Written<{ lineId: string }>> {
    const b = asBody(raw);
    const key = parseKey(b);
    const stayId = b.stayId;
    if (typeof stayId !== 'string' || !isUuid(stayId)) throw validationFailed('stayId');
    const description = requireText(b, 'description', 200);
    const amountMinor = intField(b, 'amount', 1, MAX_AMOUNT_MINOR);
    const vatRateBp = intField(b, 'vatRateBp', 0, 10_000);
    return this.folio.chargeFromPos(device.id, { key, stayId, description, amountMinor, vatRateBp });
  }

  /** Cancels a bill that was posted: a reversing line, or the first one when it was cancelled before. */
  async voidCharge(device: PosDevice, key: string): Promise<Written<{ lineId: string }>> {
    const billId = parseKey({ key });
    try {
      return await this.folio.voidFromPos(device.id, billId);
    } catch (err) {
      if (err instanceof PosChargeNotFound) throw new DomainError('charge_not_found', 'Račun sa POS-a nije poslat na folio.', 404);
      throw err;
    }
  }
}
