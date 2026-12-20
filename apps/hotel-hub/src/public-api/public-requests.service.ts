import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { parseHubToHotel, ProtocolError, type PublicSettingsMsg, type RequestNew, type RequestOutcome } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import { AriStore, type AriSearchResult } from '../ari/ari.store';
import { DB, type Db, type Tx } from '../db/tokens';
import { DomainError } from '../domain-error';
import { reservedDomain } from '../sites/domains.service';
import { DeliveryService } from '../sync/delivery.service';
import { NackError } from '../sync/handlers';
import { notFound } from './cors.guard';
import { HubMail, receivedLetter } from './hub-mail';
import { HubTurnstile } from './turnstile';

// The public booking API (plan Task 5) and the two messages it owns from the
// installation. Every method takes the tenant the guard resolved from the
// public key in the path (or the channel credential), never a client field.

export type PublicSettings = PublicSettingsMsg['payload'];

/** Longest stay a guest can search or request online. */
export const MAX_NIGHTS = 30;
/** Search shows at most this many free units ("3 or more"), so nobody can follow the hotel's occupancy through the API. */
export const AVAILABLE_CAP = 3;
const KEY = /^[A-Za-z0-9_-]{8,100}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export function validationFailed(field: string, message = `Neispravna vrednost polja "${field}".`): DomainError {
  return new DomainError('validation_failed', message, 422, { field });
}

/** The calendar day in Belgrade (the product's zone), YYYY-MM-DD. */
export function belgradeDay(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Belgrade', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function realDay(v: unknown, field: string): string {
  if (typeof v !== 'string' || !DAY.test(v)) throw validationFailed(field);
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw validationFailed(field);
  return v;
}

/** A stay from today on, at most MAX_NIGHTS nights (Task 4 review: no past dates, no long ranges). */
export function checkStay(arrival: unknown, departure: unknown, today: string): { arrival: string; departure: string } {
  const a = realDay(arrival, 'arrival');
  const d = realDay(departure, 'departure');
  if (a < today) throw validationFailed('arrival', 'Dolazak ne može biti u prošlosti.');
  const nights = (Date.parse(d) - Date.parse(a)) / DAY_MS;
  if (nights < 1) throw validationFailed('departure', 'Odlazak mora biti posle dolaska.');
  if (nights > MAX_NIGHTS) throw validationFailed('departure', `Boravak može trajati najviše ${MAX_NIGHTS} noći.`);
  return { arrival: a, departure: d };
}

function queryInt(v: unknown, field: string, min: number): number {
  if (typeof v !== 'string' || !/^\d{1,3}$/.test(v) || Number(v) < min) throw validationFailed(field);
  return Number(v);
}

/** The field of the public body a ProtocolError of request.new points at. */
export function bodyField(protocolField: string): string {
  const f = protocolField.replace(/^payload\./, '');
  return f === 'guest.language' ? 'language' : f;
}

function guestsFit(s: PublicSettings, unitTypeId: string | null, adults: number, children: number): void {
  if (adults + children > s.maxGuests) throw validationFailed('adults', `Najviše ${s.maxGuests} gostiju.`);
  if (unitTypeId === null) return;
  const type = s.unitTypes.find((t) => t.id === unitTypeId);
  if (!type) throw validationFailed('unitTypeId');
  if (adults + children > type.capacity) throw validationFailed('adults', `U ovaj smeštaj staje najviše ${type.capacity} gostiju.`);
}

export interface Written {
  created: boolean;
  view: { requestId: string; status: string };
}

@Injectable()
export class PublicRequestsService {
  /** The clock; the e2e spec may move it. */
  now: () => Date = () => new Date();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly ari: AriStore,
    private readonly deliveries: DeliveryService,
    private readonly mail: HubMail,
    private readonly turnstile: HubTurnstile,
  ) {}

  // ---- from the installation ---------------------------------------------

  /**
   * settings.public: the tenant takes the public key and domain; a key or
   * domain another tenant holds is a final nack and nothing changes
   * (preflight N21, N28), and so is the hub's own host or a name under it
   * (domain_reserved). A new domain must be verified again (Task 11).
   */
  async applySettings(tx: Tx, tenantId: string, msg: PublicSettingsMsg): Promise<void> {
    const p = msg.payload;
    if (p.domain !== null && reservedDomain(p.domain)) throw new NackError('domain_reserved', 'payload.domain');
    const { rows } = await tx.execute<{ public_key: string | null; domain: string | null }>(sql`
      SELECT public_key, domain FROM tenant
       WHERE id <> ${tenantId} AND (public_key = ${p.publicKey} OR domain = ${p.domain})`);
    if (rows.some((r) => r.public_key === p.publicKey)) throw new NackError('public_key_taken', 'payload.publicKey');
    if (rows.length > 0) throw new NackError('domain_taken', 'payload.domain');
    await tx.execute(sql`
      UPDATE tenant SET public_key = ${p.publicKey}, domain = ${p.domain},
             domain_verified_at = CASE WHEN domain IS NOT DISTINCT FROM ${p.domain} THEN domain_verified_at END
       WHERE id = ${tenantId}`);
    await tx.execute(sql`
      INSERT INTO tenant_settings (tenant_id, payload) VALUES (${tenantId}, ${JSON.stringify(p)}::jsonb)
      ON CONFLICT (tenant_id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()`);
  }

  /** request.outcome: what the front desk decided; an unknown request id changes nothing. */
  async applyOutcome(tx: Tx, tenantId: string, msg: RequestOutcome): Promise<void> {
    await tx.execute(sql`
      UPDATE public_request SET status = ${msg.payload.status}
       WHERE tenant_id = ${tenantId} AND id = ${msg.payload.requestId}`);
  }

  // ---- the public routes ---------------------------------------------------

  private async settings(tenantId: string): Promise<PublicSettings> {
    const { rows } = await this.db.execute<{ payload: PublicSettings }>(sql`SELECT payload FROM tenant_settings WHERE tenant_id = ${tenantId}`);
    if (rows.length === 0) throw notFound();
    return rows[0].payload;
  }

  /** GET …/config: what the booking page needs (preflight N20). */
  async config(tenantId: string) {
    const s = await this.settings(tenantId);
    return {
      languages: s.languages,
      requestReplyHours: s.requestReplyHours,
      maxGuests: s.maxGuests,
      unitTypes: s.unitTypes,
      turnstileSiteKey: this.turnstile.siteKey(),
    };
  }

  /** GET …/availability: unit types the party fits in, with the tenant's ARI for the stay. */
  async search(tenantId: string, q: Record<string, unknown>): Promise<{ results: AriSearchResult[]; currency: 'RSD'; freshAt: string | null }> {
    const s = await this.settings(tenantId);
    const stay = checkStay(q.arrival, q.departure, belgradeDay(this.now()));
    const adults = queryInt(q.adults, 'adults', 1);
    const children = q.children === undefined ? 0 : queryInt(q.children, 'children', 0);
    guestsFit(s, null, adults, children);
    const fits = new Set(s.unitTypes.filter((t) => t.capacity >= adults + children).map((t) => t.id));
    const results = (await this.ari.search(tenantId, { ...stay, adults, children }))
      .filter((r) => fits.has(r.unitTypeId))
      .map((r) => ({ ...r, available: Math.min(r.available, AVAILABLE_CAP) }));
    const fresh = await this.ari.freshness(tenantId);
    return { results, currency: 'RSD', freshAt: fresh ? fresh.toISOString() : null };
  }

  /**
   * POST …/requests. Order: shape (422), Turnstile (403), then one transaction:
   * public_request (ON CONFLICT on the key does nothing), request.new for the
   * installation and the "received" mail. The same key with the same request
   * is 200 with the first requestId, with another request 409.
   */
  async submit(tenantId: string, body: unknown): Promise<Written> {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw validationFailed('body');
    const b = body as Record<string, unknown>;
    if (typeof b.key !== 'string' || !KEY.test(b.key)) throw validationFailed('key');
    const key = b.key;
    if (typeof b.guest !== 'object' || b.guest === null || Array.isArray(b.guest)) throw validationFailed('guest');
    const g = b.guest as Record<string, unknown>;
    const s = await this.settings(tenantId);
    const stay = checkStay(b.arrival, b.departure, belgradeDay(this.now()));

    const requestId = randomUUID();
    const receivedAt = this.now().toISOString();
    let msg: RequestNew;
    try {
      // The protocol's own parser checks the message the installation will get; its field names the body's.
      msg = parseHubToHotel({
        id: randomUUID(),
        type: 'request.new',
        at: receivedAt,
        payload: {
          requestId,
          source: b.source,
          guest: { firstName: g.firstName, lastName: g.lastName, email: g.email, ...(g.phone === undefined ? {} : { phone: g.phone }), language: b.language },
          unitTypeId: b.unitTypeId,
          arrival: stay.arrival,
          departure: stay.departure,
          adults: b.adults,
          children: b.children,
          ...(b.note === undefined ? {} : { note: b.note }),
          quotedTotalMinor: null,
          receivedAt,
        },
      }) as RequestNew;
    } catch (err) {
      if (err instanceof ProtocolError) throw validationFailed(bodyField(err.field));
      throw err;
    }
    const p = msg.payload;
    // jsonb refuses NUL; the installation would never get the message.
    for (const [field, v] of [['guest.firstName', p.guest.firstName], ['guest.lastName', p.guest.lastName], ['guest.phone', p.guest.phone], ['note', p.note]] as const) {
      if (v?.includes('\u0000')) throw validationFailed(field);
    }
    guestsFit(s, p.unitTypeId ?? null, p.adults, p.children);
    await this.turnstile.verify(b.turnstileToken);

    // What was asked: without the ids, moments and price the hub adds (JSON.stringify drops undefined).
    const asked = { ...p, requestId: undefined, receivedAt: undefined, quotedTotalMinor: undefined };
    const hash = createHash('sha256').update(JSON.stringify(asked)).digest('hex');
    const quote = (await this.ari.search(tenantId, { ...stay, adults: p.adults, children: p.children })).find((r) => r.unitTypeId === p.unitTypeId);
    p.quotedTotalMinor = quote?.totalMinor ?? null;
    const letter = receivedLetter(p, s.requestReplyHours, s.propertyName);

    const mailId = await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute(sql`
        INSERT INTO public_request (id, tenant_id, idempotency_key, request_hash, payload)
        VALUES (${requestId}, ${tenantId}, ${key}, ${hash}, ${JSON.stringify(p)}::jsonb)
        ON CONFLICT DO NOTHING RETURNING id`);
      if (rows.length === 0) return null;
      await this.deliveries.enqueue(tx, tenantId, msg);
      return this.mail.record(tx, tenantId, requestId, p.guest.email, letter);
    });
    if (mailId !== null) {
      void this.mail.send(tenantId, mailId);
      return { created: true, view: { requestId, status: 'received' } };
    }

    const { rows } = await this.db.execute<{ id: string; request_hash: string; status: string }>(sql`
      SELECT id, request_hash, status FROM public_request WHERE tenant_id = ${tenantId} AND idempotency_key = ${key}`);
    if (rows.length === 0 || rows[0].request_hash !== hash) {
      throw new DomainError('idempotency_key_reused', 'Ovaj ključ je već iskorišćen za drugi zahtev.', 409);
    }
    return { created: false, view: { requestId: rows[0].id, status: rows[0].status } };
  }
}
