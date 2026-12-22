import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { type Localized, parseHubToHotel, type PortalCheckin, type PortalInvite, type PortalRevoke, ProtocolError } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import { DB, type Db, type Tx } from '../db/tokens';
import { DomainError } from '../domain-error';
import { type Access, expiredWith, grants, TenantLicenceService } from '../licensing/tenant-licence.service';
import { DeliveryService } from '../sync/delivery.service';
import { NackError } from '../sync/handlers';

// The guest portal (plan Task 15). The token in /v1/portal/:token is the only
// proof: the hub keeps its sha256, and the tenant is the one of the portal row
// that hash finds, never anything the client sends. A malformed, unknown,
// revoked or expired token, and a tenant without hotel.guest_portal, all get
// the same 404.

export const GUEST_PORTAL = 'hotel.guest_portal';
/** 32 random bytes in base64url, as the installation makes them. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const KEY = /^[A-Za-z0-9_-]{8,100}$/;

export interface PortalView {
  reservationNumber: string;
  arrival: string;
  departure: string;
  guestCount: number;
  guide: Localized;
  houseRules: Localized;
  /** The online check-in was sent; the page shows the guide only. */
  submitted: boolean;
  /** Only after a real licence expiry: the guide is readable, the check-in is closed. */
  licence?: 'expired';
}

// A type alias (an interface does not satisfy execute's Record<string, unknown>).
type PortalRow = {
  id: string;
  tenant_id: string;
  portal_id: string;
  token_hash: string;
  reservation_number: string;
  arrival: string;
  departure: string;
  guest_count: number;
  guide: Localized;
  house_rules: Localized;
  submitted: boolean;
};

const sha256Hex = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

export const portalNotFound = () => new DomainError('not_found', 'Link nije pronađen ili više ne važi.', 404);
const invalid = (field: string, message = 'Proverite unete podatke.') => new DomainError('validation_failed', message, 422, { field });

/** Postgres text and jsonb refuse U+0000; a guest's text loses it instead of failing the check-in. */
function withoutNul(v: unknown): unknown {
  if (typeof v === 'string') return v.replace(/\u0000/g, '');
  if (Array.isArray(v)) return v.map(withoutNul);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutNul(x)]));
  return v;
}

@Injectable()
export class PortalService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly licence: TenantLicenceService,
    private readonly deliveries: DeliveryService,
  ) {}

  // ---- the installation's messages ----------------------------------------

  /** portal.invite: a portal for the tenant of the credential. A resend of the same portal changes nothing. */
  async invite(tx: Tx, tenantId: string, msg: PortalInvite): Promise<void> {
    const p = msg.payload;
    const { rows: taken } = await tx.execute(sql`
      SELECT 1 FROM portal WHERE token_hash = ${p.tokenHash} AND NOT (tenant_id = ${tenantId} AND portal_id = ${p.portalId})`);
    if (taken.length > 0) throw new NackError('token_taken', 'payload.tokenHash');
    await tx.execute(sql`
      INSERT INTO portal (tenant_id, portal_id, token_hash, reservation_number, arrival, departure, guest_count, guide, house_rules, expires_at)
      VALUES (${tenantId}, ${p.portalId}, ${p.tokenHash}, ${p.reservationNumber}, ${p.arrival}::date, ${p.departure}::date, ${p.guestCount},
              ${JSON.stringify(p.guide)}::jsonb, ${JSON.stringify(p.houseRules)}::jsonb, ${p.expiresAt}::timestamptz)
      ON CONFLICT (tenant_id, portal_id) DO NOTHING`);
  }

  /** portal.revoke: the token stops working at once; PortalPurge removes the row and anything still on its way. */
  async revoke(tx: Tx, tenantId: string, msg: PortalRevoke): Promise<void> {
    await tx.execute(sql`
      UPDATE portal SET revoked_at = now()
       WHERE tenant_id = ${tenantId} AND portal_id = ${msg.payload.portalId} AND revoked_at IS NULL`);
  }

  // ---- the guest -----------------------------------------------------------

  async view(token: unknown): Promise<PortalView> {
    const { p, expired } = await this.find(token, 'read');
    return {
      reservationNumber: p.reservation_number,
      arrival: p.arrival,
      departure: p.departure,
      guestCount: p.guest_count,
      guide: p.guide,
      houseRules: p.house_rules,
      submitted: p.submitted,
      // After a real licence expiry the guide reads on, but the check-in is closed: the page hides the form.
      ...(expired ? { licence: 'expired' as const } : {}),
    };
  }

  /**
   * `{ key, guests, arrivalTime?, rulesAccepted: true }`. The check-in goes to
   * the installation as portal.checkin (DeliveryService); the hub keeps it only
   * until the installation answers (PortalPurge). One check-in per portal: the
   * same key again answers 200, another key 409 checkin_submitted.
   */
  async checkin(token: unknown, raw: unknown): Promise<{ submittedAt: string }> {
    const { p } = await this.find(token, 'write');
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw invalid('body');
    const b = raw as Record<string, unknown>;
    if (typeof b.key !== 'string' || !KEY.test(b.key)) throw invalid('key');
    const key = b.key;
    const submittedAt = new Date().toISOString();
    let msg: PortalCheckin;
    try {
      // The protocol's own parser is the validation: what it accepts is exactly what the installation reads.
      msg = parseHubToHotel({
        id: randomUUID(),
        type: 'portal.checkin',
        at: submittedAt,
        payload: {
          portalId: p.portal_id,
          guests: withoutNul(b.guests),
          ...(b.arrivalTime === undefined ? {} : { arrivalTime: b.arrivalTime }),
          rulesAccepted: b.rulesAccepted,
          submittedAt,
        },
      }) as PortalCheckin;
    } catch (err) {
      if (err instanceof ProtocolError) throw invalid(err.field.replace(/^payload\./, ''));
      throw err;
    }
    if (msg.payload.guests.length > p.guest_count) throw invalid('guests', 'Više gostiju nego što ih rezervacija ima.');

    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ submitted_at: Date | null; submit_key: string | null }>(sql`
        SELECT submitted_at, submit_key FROM portal
         WHERE tenant_id = ${p.tenant_id} AND id = ${p.id} AND revoked_at IS NULL AND expires_at > now()
         FOR UPDATE`);
      const row = rows[0];
      if (!row) throw portalNotFound();
      if (row.submitted_at) {
        if (row.submit_key === key) return { submittedAt: new Date(row.submitted_at).toISOString() };
        throw new DomainError('checkin_submitted', 'Online prijava je već poslata.', 409);
      }
      await this.deliveries.enqueue(tx, p.tenant_id, msg);
      await tx.execute(sql`
        INSERT INTO portal_submission (tenant_id, portal_id, payload, delivery_id)
        VALUES (${p.tenant_id}, ${p.id}, ${JSON.stringify(msg.payload)}::jsonb, ${msg.id})`);
      await tx.execute(sql`
        UPDATE portal SET submitted_at = ${submittedAt}::timestamptz, submit_key = ${key}
         WHERE tenant_id = ${p.tenant_id} AND id = ${p.id}`);
      return { submittedAt };
    });
  }

  /** The live portal of a token whose tenant has hotel.guest_portal; anything else is the one 404. `access` has no default. */
  private async find(token: unknown, access: Access): Promise<{ p: PortalRow; expired: boolean }> {
    if (typeof token !== 'string' || !TOKEN.test(token)) throw portalNotFound();
    const hash = sha256Hex(token);
    const { rows } = await this.db.execute<PortalRow>(sql`
      SELECT id, tenant_id, portal_id, token_hash, reservation_number, arrival::text AS arrival, departure::text AS departure,
             guest_count, guide, house_rules, submitted_at IS NOT NULL AS submitted
        FROM portal
       WHERE token_hash = ${hash} AND revoked_at IS NULL AND expires_at > now()`);
    const p = rows[0];
    if (!p || !sameHash(p.token_hash, hash)) throw portalNotFound();
    const licence = await this.licence.modules(p.tenant_id);
    if (!grants(licence, GUEST_PORTAL, access)) {
      // The guest holds a live token, so the true reason is no secret; suspended and none stay the one 404.
      if (expiredWith(licence, GUEST_PORTAL)) throw new DomainError('module_not_licensed', 'Online prijava trenutno nije dostupna.', 403);
      throw portalNotFound();
    }
    return { p, expired: licence.status === 'expired' };
  }
}
