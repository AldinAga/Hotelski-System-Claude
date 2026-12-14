import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { CheckinGuest, Localized, PortalCheckin, PortalInvite, PortalRevoke } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { parseKey } from '../common/idempotency';
import { asBody, isUuid, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { HubInboundRegistry } from '../hub-link/hub-inbound.registry';
import { HubOutbox } from '../hub-link/hub-outbox.service';
import { LICENSING_CONFIG, type LicensingConfig } from '../licensing/licensing.config';
import { OutboxService } from '../mail/outbox.service';

export const GUEST_PORTAL = 'hotel.guest_portal';

/** Languages the guide and the house rules are written in (the portal page speaks SR and EN). */
const GUIDE_LANGUAGES = ['sr', 'en'] as const;
/** The protocol's limit for one text of portal.invite. */
const GUIDE_MAX = 20_000;
const DAY_MS = 86_400_000;

export interface PortalSettings {
  guide: Localized;
  houseRules: Localized;
}

export interface PortalLinkView {
  id: string;
  expiresAt: string;
  /** The invitation went to the holder's e-mail (false: the holder has none). */
  mailed: boolean;
}

export interface OnlineCheckinView {
  /** The live portal link, null when none was sent or it was revoked. */
  link: { id: string; createdAt: string; expiresAt: string } | null;
  checkin: {
    id: string;
    receivedAt: string;
    appliedAt: string | null;
    guests: CheckinGuest[];
    arrivalTime: string | null;
    rulesAccepted: boolean;
  } | null;
}

const reservationNotFound = () => new DomainError('reservation_not_found', 'Rezervacija nije pronađena.', 404);
const iso = (v: Date | string) => new Date(v).toISOString();
const sha256Hex = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');

/** { sr?, en? } with non-empty texts of at most GUIDE_MAX characters; empty ones are dropped (the protocol refuses them). */
export function parseGuideText(v: unknown, field: string): Localized {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw validationFailed(field);
  const out: Localized = {};
  for (const [lang, text] of Object.entries(v as Record<string, unknown>)) {
    if (!(GUIDE_LANGUAGES as readonly string[]).includes(lang) || typeof text !== 'string') throw validationFailed(`${field}.${lang}`);
    const clean = text.replace(/\u0000/g, '').trim();
    if (clean.length > GUIDE_MAX) throw validationFailed(`${field}.${lang}`, `Tekst može imati najviše ${GUIDE_MAX} znakova.`);
    if (clean !== '') out[lang] = clean;
  }
  return out;
}

/**
 * The guest portal of the installation (module hotel.guest_portal, plan Task 15):
 * the guide and house rules, the portal link of a reservation (its token is
 * made here; the hub and this database keep only its sha256), the online
 * check-in that comes back from the hub, and the revocation when the
 * reservation is cancelled or its last stay checks out.
 */
@Injectable()
export class GuestPortalService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(LICENSING_CONFIG) private readonly config: LicensingConfig,
    private readonly property: PropertyContext,
    private readonly audit: AuditService,
    private readonly hub: HubOutbox,
    private readonly mail: OutboxService,
    private readonly registry: HubInboundRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register('portal.checkin', (tx, propertyId, msg) => this.receive(tx, propertyId, msg));
  }

  // ---- settings ------------------------------------------------------------

  async settings(): Promise<PortalSettings> {
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<{ guide: Localized; house_rules: Localized }>(
      sql`SELECT guide, house_rules FROM property_settings WHERE property_id = ${propertyId}`,
    );
    return { guide: rows[0]?.guide ?? {}, houseRules: rows[0]?.house_rules ?? {} };
  }

  /** PUT /settings/portal `{ guide, houseRules }`: what is sent replaces what is stored. Portals already sent keep their copy. */
  async updateSettings(raw: unknown, actor: AuthUser): Promise<PortalSettings> {
    const b = asBody(raw);
    const next: PortalSettings = { guide: parseGuideText(b.guide, 'guide'), houseRules: parseGuideText(b.houseRules, 'houseRules') };
    const propertyId = await this.property.id();
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO property_settings (property_id) VALUES (${propertyId}) ON CONFLICT DO NOTHING`);
      await tx.execute(sql`
        UPDATE property_settings
           SET guide = ${JSON.stringify(next.guide)}::jsonb, house_rules = ${JSON.stringify(next.houseRules)}::jsonb,
               updated_at = ${this.clock().toISOString()}::timestamptz
         WHERE property_id = ${propertyId}`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'portal_settings.update',
        entity: 'property_settings',
        entityId: propertyId,
        after: { languages: { guide: Object.keys(next.guide), houseRules: Object.keys(next.houseRules) } },
      });
    });
    return next;
  }

  // ---- the portal link -----------------------------------------------------

  /**
   * POST /reservations/:id/portal-link `{ key }`: a new token for the
   * reservation (a live link before it is revoked), portal.invite to the hub
   * and the invitation to the holder's e-mail. The same key again answers
   * with the same link.
   */
  async createLink(reservationId: string, raw: unknown, actor: AuthUser): Promise<PortalLinkView> {
    if (!isUuid(reservationId)) throw reservationNotFound();
    const key = parseKey(asBody(raw));
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      // The reservation row first, as cancel takes it: an invitation never races a cancellation.
      const { rows: found } = await tx.execute<{
        number: string;
        status: string;
        email: string | null;
        language: string;
        first_name: string;
        last_name: string;
      }>(sql`
        SELECT r.number, r.status, g.email::text AS email, g.language, g.first_name, g.last_name
          FROM reservation r JOIN guest g ON g.id = r.holder_guest_id AND g.property_id = r.property_id
         WHERE r.property_id = ${propertyId} AND r.id = ${reservationId}
           FOR UPDATE OF r`);
      const r = found[0];
      if (!r) throw reservationNotFound();

      const { rows: prior } = await tx.execute<{ id: string; reservation_id: string; expires_at: Date }>(sql`
        SELECT id, reservation_id, expires_at FROM portal_link WHERE property_id = ${propertyId} AND request_key = ${key}`);
      if (prior[0]) {
        if (prior[0].reservation_id !== reservationId) {
          throw new DomainError('idempotency_key_reused', 'Ključ zahteva je već upotrebljen za drugu radnju.', 409);
        }
        return { id: prior[0].id, expiresAt: iso(prior[0].expires_at), mailed: r.email !== null };
      }

      const { rows: stays } = await tx.execute<{ arrival: string | null; departure: string | null; guests: number }>(sql`
        SELECT min(arrival)::text AS arrival, max(departure)::text AS departure, COALESCE(sum(adults + children), 0)::int AS guests
          FROM stay WHERE property_id = ${propertyId} AND reservation_id = ${reservationId} AND status IN ('expected', 'in_house')`);
      const s = stays[0];
      if ((r.status !== 'requested' && r.status !== 'confirmed') || !s.arrival || !s.departure) {
        throw new DomainError('reservation_not_open', 'Rezervacija je otkazana ili završena; link za online prijavu se ne šalje.', 409);
      }
      const { rows: link } = await tx.execute<{ public_base_url: string }>(
        sql`SELECT public_base_url FROM hub_link WHERE property_id = ${propertyId}`,
      );
      if (!link[0]) throw new DomainError('hub_not_paired', 'Instalacija nije povezana sa hubom (Podešavanja → Hub).', 409);
      const { rows: settings } = await tx.execute<{ guide: Localized; house_rules: Localized }>(
        sql`SELECT guide, house_rules FROM property_settings WHERE property_id = ${propertyId}`,
      );

      await this.revokeLive(tx, propertyId, reservationId);

      const token = randomBytes(32).toString('base64url');
      // Valid through the departure day (UTC midnight after it); the hub drops the portal after departure anyway.
      const expiresAt = new Date(Date.parse(`${s.departure}T00:00:00Z`) + DAY_MS).toISOString();
      const { rows: created } = await tx.execute<{ id: string }>(sql`
        INSERT INTO portal_link (property_id, reservation_id, token_hash, request_key, expires_at, created_by)
        VALUES (${propertyId}, ${reservationId}, ${sha256Hex(token)}, ${key}, ${expiresAt}::timestamptz, ${actor.id})
        RETURNING id`);
      const id = created[0].id;
      const invite: PortalInvite = {
        id: randomUUID(),
        type: 'portal.invite',
        at: this.clock().toISOString(),
        payload: {
          portalId: id,
          tokenHash: sha256Hex(token),
          reservationNumber: r.number,
          arrival: s.arrival,
          departure: s.departure,
          guestCount: Math.max(1, s.guests),
          guide: settings[0]?.guide ?? {},
          houseRules: settings[0]?.house_rules ?? {},
          expiresAt,
        },
      };
      await this.hub.enqueue(tx, propertyId, invite);

      const language = r.language === 'sr' ? 'sr' : 'en';
      const { rows: contact } = await tx.execute<{ name: string; email: string | null; phone: string | null }>(sql`
        SELECT p.name, lp.email, lp.phone FROM property p LEFT JOIN legal_profile lp ON lp.property_id = p.id WHERE p.id = ${propertyId}`);
      const base = link[0].public_base_url.replace(/\/+$/, '');
      await this.mail.enqueue(tx, propertyId, {
        template: 'portal_invite',
        reservationId,
        recipient: r.email,
        key: `portal_invite:${id}`,
        payload: {
          propertyName: contact[0].name,
          propertyEmail: contact[0].email,
          propertyPhone: contact[0].phone,
          language,
          guestName: `${r.first_name} ${r.last_name}`,
          reservationNumber: r.number,
          arrival: s.arrival,
          departure: s.departure,
          url: `${base}/portal/${token}?lang=${language}`,
          expiresAt,
        },
      });
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'portal.invite',
        entity: 'reservation',
        entityId: reservationId,
        after: { portalLinkId: id, expiresAt, mailed: r.email !== null },
      });
      return { id, expiresAt, mailed: r.email !== null };
    });
  }

  /**
   * Called by ReservationsService.cancel and the check-out (StayLifecycleService)
   * in their own transaction, after their locks: when no stay of the
   * reservation is expected or in house any more, its live portal is revoked
   * and the hub hears portal.revoke. Without a live link it does nothing.
   */
  async onReservationClosed(tx: Tx, propertyId: string, reservationId: string): Promise<void> {
    const { rows } = await tx.execute(sql`
      SELECT 1 FROM stay WHERE property_id = ${propertyId} AND reservation_id = ${reservationId} AND status IN ('expected', 'in_house') LIMIT 1`);
    if (rows.length > 0) return;
    await this.revokeLive(tx, propertyId, reservationId);
  }

  private async revokeLive(tx: Tx, propertyId: string, reservationId: string): Promise<void> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      UPDATE portal_link SET revoked_at = ${this.clock().toISOString()}::timestamptz
       WHERE property_id = ${propertyId} AND reservation_id = ${reservationId} AND revoked_at IS NULL
      RETURNING id`);
    for (const { id } of rows) {
      const msg: PortalRevoke = { id: randomUUID(), type: 'portal.revoke', at: this.clock().toISOString(), payload: { portalId: id } };
      await this.hub.enqueue(tx, propertyId, msg);
    }
  }

  // ---- the online check-in -------------------------------------------------

  /**
   * portal.checkin from the hub (also in safe mode: the guest's data is kept).
   * Sealed with SecretBox at once. A check-in of an unknown or revoked portal
   * is dropped and acked: the reservation was cancelled or closed, and the hub
   * then deletes it. Without HOTEL_SECRET_KEY it throws: no ack, the hub
   * keeps it and sends it again.
   */
  async receive(tx: Tx, propertyId: string, msg: PortalCheckin): Promise<void> {
    const box = this.config.secretBox;
    if (!box) throw new Error('online check-in cannot be stored without HOTEL_SECRET_KEY');
    const { rows } = await tx.execute<{ reservation_id: string }>(sql`
      SELECT reservation_id FROM portal_link
       WHERE property_id = ${propertyId} AND id = ${msg.payload.portalId} AND revoked_at IS NULL`);
    if (!rows[0]) return;
    const p = msg.payload;
    const data = { guests: p.guests, arrivalTime: p.arrivalTime ?? null, rulesAccepted: p.rulesAccepted, submittedAt: p.submittedAt };
    await tx.execute(sql`
      INSERT INTO online_checkin (property_id, reservation_id, portal_link_id, payload_enc, received_at)
      VALUES (${propertyId}, ${rows[0].reservation_id}, ${msg.payload.portalId}, ${box.seal(JSON.stringify(data))},
              ${this.clock().toISOString()}::timestamptz)
      ON CONFLICT (property_id, portal_link_id) DO NOTHING`);
  }

  /** GET /reservations/:id/online-checkin: the live link and the check-in, opened for the front desk. */
  async view(reservationId: string): Promise<OnlineCheckinView> {
    if (!isUuid(reservationId)) throw reservationNotFound();
    const propertyId = await this.property.id();
    return this.read(this.db, propertyId, reservationId);
  }

  /** POST /reservations/:id/online-checkin/apply: the front desk copied the data into the guests. Again: unchanged. */
  async apply(reservationId: string, actor: AuthUser): Promise<OnlineCheckinView> {
    if (!isUuid(reservationId)) throw reservationNotFound();
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        UPDATE online_checkin SET applied_at = ${this.clock().toISOString()}::timestamptz, applied_by = ${actor.id}
         WHERE property_id = ${propertyId} AND reservation_id = ${reservationId} AND applied_at IS NULL
        RETURNING id`);
      if (rows[0]) {
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'online_checkin.apply',
          entity: 'reservation',
          entityId: reservationId,
          after: { onlineCheckinId: rows[0].id },
        });
      }
      const view = await this.read(tx, propertyId, reservationId);
      if (!view.checkin) throw new DomainError('online_checkin_not_found', 'Gost još nije poslao online prijavu.', 404);
      return view;
    });
  }

  private async read(q: Db | Tx, propertyId: string, reservationId: string): Promise<OnlineCheckinView> {
    const { rows: res } = await q.execute(sql`SELECT 1 FROM reservation WHERE property_id = ${propertyId} AND id = ${reservationId}`);
    if (!res[0]) throw reservationNotFound();
    const { rows: links } = await q.execute<{ id: string; created_at: Date; expires_at: Date }>(sql`
      SELECT id, created_at, expires_at FROM portal_link
       WHERE property_id = ${propertyId} AND reservation_id = ${reservationId} AND revoked_at IS NULL`);
    const { rows: checkins } = await q.execute<{ id: string; payload_enc: string; received_at: Date; applied_at: Date | null }>(sql`
      SELECT id, payload_enc, received_at, applied_at FROM online_checkin
       WHERE property_id = ${propertyId} AND reservation_id = ${reservationId}
       ORDER BY received_at DESC LIMIT 1`);
    let checkin: OnlineCheckinView['checkin'] = null;
    if (checkins[0]) {
      const box = this.config.secretBox;
      if (!box) throw new DomainError('licensing_not_configured', 'Licenciranje na serveru nije podešeno.', 503);
      const data = JSON.parse(box.open(checkins[0].payload_enc)) as { guests: CheckinGuest[]; arrivalTime: string | null; rulesAccepted: boolean };
      checkin = {
        id: checkins[0].id,
        receivedAt: iso(checkins[0].received_at),
        appliedAt: checkins[0].applied_at ? iso(checkins[0].applied_at) : null,
        guests: data.guests,
        arrivalTime: data.arrivalTime,
        rulesAccepted: data.rulesAccepted,
      };
    }
    const l = links[0];
    return { link: l ? { id: l.id, createdAt: iso(l.created_at), expiresAt: iso(l.expires_at) } : null, checkin };
  }
}
