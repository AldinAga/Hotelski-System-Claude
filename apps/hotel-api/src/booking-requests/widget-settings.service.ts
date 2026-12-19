import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PublicSettingsMsg } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { asBody, validationFailed, type Body } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { HubOutbox } from '../hub-link/hub-outbox.service';
import { GUARANTEES, type Guarantee } from '../reservations/reservations.service';

export interface OnlineSettings {
  guaranteeOptions: Guarantee[];
  requestReplyHours: number;
  requestExpireHours: number;
  /** Exact https origins allowed to call the public API from a browser (the widget on the hotel's own site). */
  allowedOrigins: string[];
  /** Null until the first save. */
  publicKey: string | null;
}

const MAX_ORIGINS = 20;

/** 24 random bytes, base64url (32 characters): made only by this installation. */
const newPublicKey = () => randomBytes(24).toString('base64url');

function isHttpsOrigin(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 300) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.origin === v;
  } catch {
    return false;
  }
}

function hoursOf(b: Body, field: string, max: number): number | undefined {
  const v = b[field];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) throw validationFailed(field);
  return v;
}

/** PUT /settings/online: every field optional; what is sent replaces what is stored. */
export function parseOnlineSettings(raw: unknown): Partial<Omit<OnlineSettings, 'publicKey'>> {
  const b = asBody(raw);
  const out: Partial<Omit<OnlineSettings, 'publicKey'>> = {};
  if (b.guaranteeOptions !== undefined) {
    const v = b.guaranteeOptions;
    if (!Array.isArray(v) || v.length === 0 || new Set(v).size !== v.length || !v.every((g) => (GUARANTEES as readonly unknown[]).includes(g))) {
      throw validationFailed('guaranteeOptions');
    }
    out.guaranteeOptions = v as Guarantee[];
  }
  const reply = hoursOf(b, 'requestReplyHours', 168);
  if (reply !== undefined) out.requestReplyHours = reply;
  const expire = hoursOf(b, 'requestExpireHours', 720);
  if (expire !== undefined) out.requestExpireHours = expire;
  if (b.allowedOrigins !== undefined) {
    const v = b.allowedOrigins;
    if (!Array.isArray(v) || v.length > MAX_ORIGINS || !v.every(isHttpsOrigin) || new Set(v).size !== v.length) {
      throw validationFailed('allowedOrigins', 'Adrese moraju biti oblika https://domen, svaka jednom.');
    }
    out.allowedOrigins = v as string[];
  }
  return out;
}

type Row = { options: Guarantee[]; reply: number; expire: number; origins: string[]; key: string | null; hash: string | null };

const COLUMNS = sql`array_to_json(guarantee_options) AS options, request_reply_hours AS reply, request_expire_hours AS expire,
  array_to_json(widget_allowed_origins) AS origins, widget_public_key AS key, public_settings_hash AS hash`;

const view = (r: Row): OnlineSettings => ({
  guaranteeOptions: r.options,
  requestReplyHours: r.reply,
  requestExpireHours: r.expire,
  allowedOrigins: r.origins,
  publicKey: r.key,
});

/**
 * The online booking settings (module hotel.booking_engine) and what the hub
 * gets of them (`settings.public`). tick() rebuilds that message from the
 * settings, the active unit types and the site's domain (Task 8), compares its
 * hash with the last one sent and sends only a change; so a change of a unit
 * type or the domain needs no call from those modules.
 */
@Injectable()
export class WidgetSettingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly property: PropertyContext,
    private readonly audit: AuditService,
    private readonly hub: HubOutbox,
  ) {}

  async get(): Promise<OnlineSettings> {
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<Row>(sql`SELECT ${COLUMNS} FROM property_settings WHERE property_id = ${propertyId}`);
    return rows[0]
      ? view(rows[0])
      : { guaranteeOptions: ['pay_at_hotel'], requestReplyHours: 2, requestExpireHours: 24, allowedOrigins: [], publicKey: null };
  }

  /** Saves the settings; the first save also makes the public key. */
  async update(raw: unknown, actor: AuthUser): Promise<OnlineSettings> {
    const patch = parseOnlineSettings(raw);
    return this.change(actor, 'online_settings.update', (before) => {
      const after = { ...before, ...patch, publicKey: before.publicKey ?? newPublicKey() };
      if (after.requestExpireHours <= after.requestReplyHours) {
        throw validationFailed('requestExpireHours', 'Zahtev mora da ističe posle roka za odgovor.');
      }
      return after;
    });
  }

  /** A new public key: the old one stops working on the hub once it gets the next settings.public. */
  rotateKey(actor: AuthUser): Promise<OnlineSettings> {
    return this.change(actor, 'online_settings.rotate_key', (before) => ({ ...before, publicKey: newPublicKey() }));
  }

  /** Sends settings.public when it differs from the last one sent. Quiet when there is nothing to send. */
  async tick(): Promise<void> {
    let propertyId: string;
    try {
      propertyId = await this.property.id();
    } catch (err) {
      if (err instanceof DomainError) return; // no property yet
      throw err;
    }
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<Row>(
        sql`SELECT ${COLUMNS} FROM property_settings WHERE property_id = ${propertyId} FOR UPDATE`,
      );
      const s = rows[0];
      if (!s?.key) return;
      const { rows: link } = await tx.execute(sql`SELECT 1 FROM hub_link WHERE property_id = ${propertyId}`);
      if (link.length === 0) return;
      const { rows: types } = await tx.execute<{ id: string; name: Record<string, string>; capacity: number }>(sql`
        SELECT id, name, capacity FROM unit_type WHERE property_id = ${propertyId} AND active ORDER BY code, id`);
      if (types.length === 0) return; // maxGuests must be at least 1: nothing to book yet
      const { rows: site } = await tx.execute<{ languages: string[]; domain: string | null }>(
        sql`SELECT array_to_json(languages) AS languages, domain FROM site_settings WHERE property_id = ${propertyId}`,
      );
      const { rows: named } = await tx.execute<{ name: string }>(sql`SELECT name FROM property WHERE id = ${propertyId}`);
      const name = named[0]?.name.trim().slice(0, 200);
      const payload: PublicSettingsMsg['payload'] = {
        publicKey: s.key,
        allowedOrigins: s.origins,
        languages: site[0]?.languages ?? ['sr', 'en'],
        requestReplyHours: s.reply,
        maxGuests: Math.max(...types.map((t) => t.capacity)),
        domain: site[0]?.domain ?? null,
        unitTypes: types.map((t) => ({
          id: t.id,
          // The protocol refuses empty texts; the API stores sr always and en only when given.
          name: Object.fromEntries(Object.entries(t.name).filter(([, v]) => typeof v === 'string' && v.trim() !== '')),
          capacity: t.capacity,
        })),
        ...(name ? { propertyName: name } : {}),
      };
      const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      if (hash === s.hash) return;
      await this.hub.enqueue(tx, propertyId, { id: randomUUID(), type: 'settings.public', at: this.clock().toISOString(), payload });
      await tx.execute(sql`UPDATE property_settings SET public_settings_hash = ${hash} WHERE property_id = ${propertyId}`);
    });
  }

  private async change(
    actor: AuthUser,
    action: string,
    next: (before: OnlineSettings) => OnlineSettings,
  ): Promise<OnlineSettings> {
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx: Tx) => {
      await tx.execute(sql`INSERT INTO property_settings (property_id) VALUES (${propertyId}) ON CONFLICT DO NOTHING`);
      const { rows } = await tx.execute<Row>(
        sql`SELECT ${COLUMNS} FROM property_settings WHERE property_id = ${propertyId} FOR UPDATE`,
      );
      const before = view(rows[0]);
      const after = next(before);
      // Arrays go as JSON text: drizzle would spread a JS array into separate parameters.
      const textArray = (v: string[]) => sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(v)}::jsonb))`;
      await tx.execute(sql`
        UPDATE property_settings
           SET guarantee_options = ${textArray(after.guaranteeOptions)},
               request_reply_hours = ${after.requestReplyHours},
               request_expire_hours = ${after.requestExpireHours},
               widget_allowed_origins = ${textArray(after.allowedOrigins)},
               widget_public_key = ${after.publicKey},
               updated_at = ${this.clock().toISOString()}::timestamptz
         WHERE property_id = ${propertyId}`);
      // The key is not a secret (pages carry it), but the audit names only that it changed.
      const strip = ({ publicKey, ...rest }: OnlineSettings) => ({ ...rest, publicKeySet: publicKey !== null });
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action,
        entity: 'property_settings',
        entityId: propertyId,
        before: strip(before),
        after: strip(after),
      });
      return after;
    });
  }
}
