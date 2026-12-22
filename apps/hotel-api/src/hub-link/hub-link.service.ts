import { isIP } from 'node:net';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { parseHubToHotel, parseReply, ProtocolError, type Ack, type HubToHotel, type Nack, type PairRequest } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import WebSocket from 'ws';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { DomainError, errorSummary } from '../common/domain-error';
import { isUuid, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';
import { LicenceStore } from '../licensing/licence.store';
import { LICENSING_CONFIG, type LicensingConfig } from '../licensing/licensing.config';
import { AriPublisher } from './ari-publisher';
import { HubInboundRegistry } from './hub-inbound.registry';

export const HUB_MODULE = 'hotel.core';

export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 60_000;
/** How often committed outbox messages are picked up while connected. */
export const FLUSH_MS = 2_000;
/** A message sent on this connection without an answer is sent again after this long. */
export const RESEND_MS = 30_000;
/** How often ARI is compared and its changes queued while connected (and once right after connecting). */
export const ARI_TICK_MS = 60_000;
const PAIR_TIMEOUT_MS = 10_000;
const HANDSHAKE_MS = 10_000;
const BATCH = 100;

/** Why the link is down, as hub_link.last_error keeps it (hotel-web hub-messages.ts has the texts). */
export type HubLinkError = 'hub_unreachable' | 'hub_refused' | 'hub_not_licensed' | 'credential_unreadable';

/** The hub answers the sync upgrade 401 for a credential it does not accept and 403 (module_not_licensed) for a tenant without an active licence. */
export function upgradeRefusal(statusCode: number | undefined): HubLinkError {
  return statusCode === 401 ? 'hub_refused' : statusCode === 403 ? 'hub_not_licensed' : 'hub_unreachable';
}

export interface HubStatus {
  paired: boolean;
  connected: boolean;
  lastError: string | null;
  /** Outbox messages without an ack or nack. */
  pending: number;
  /** Outbox messages the hub refused (nack); never sent again. */
  failed: number;
  hubUrl: string | null;
  tenantSlug: string | null;
}

export const nextBackoff = (ms: number): number => Math.min(ms * 2, BACKOFF_MAX_MS);

/**
 * A host no public network reaches: localhost, a private, loopback or link-local address,
 * a single-label name (a Docker service) or a reserved suffix (.localhost, .local, .test).
 */
export function privateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || /\.(localhost|local|test)$/.test(h)) return true;
  if (isIP(h) === 4) {
    const [a, b] = h.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (isIP(h) === 6) return h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h);
  return !h.includes('.');
}

/**
 * The origin of an http(s) address without user info (path, query and hash dropped); null for anything else.
 * Plain http only to a private host (A-6): over the internet the credential and guests' links need TLS.
 */
export function hubOrigin(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return null;
  if (u.protocol === 'http:' && !privateHost(u.hostname)) return null;
  return u.origin;
}

/** hub_url is the hub API origin (http or https); its WebSocket is the same origin with ws(s) and /v1/sync. */
export function syncUrl(hubUrl: string): string {
  const u = new URL('/v1/sync', hubUrl);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

const hubUnavailable = () => new DomainError('hub_unavailable', 'Hub nije odgovorio. Proverite adresu huba i pokušajte ponovo.', 502);
const CREDENTIAL = /^[\x21-\x7e]{16,512}$/; // sent as a header value: printable ASCII only

function readPairResponse(raw: unknown): { credential: string; tenantSlug: string; publicBaseUrl: string } | null {
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null) return null;
  const { credential, tenantSlug, publicBaseUrl } = o;
  if (typeof credential !== 'string' || !CREDENTIAL.test(credential)) return null;
  if (typeof tenantSlug !== 'string' || tenantSlug.trim() === '' || tenantSlug.length > 100) return null;
  // Goes into links in guest mail later: an http(s) origin and nothing else.
  const base = typeof publicBaseUrl === 'string' ? hubOrigin(publicBaseUrl) : null;
  if (!base) return null;
  return { credential, tenantSlug, publicBaseUrl: base };
}

/**
 * The installation's connection to hotel-hub: pairing, then one WebSocket the
 * installation opens (the hub never calls in), reconnecting with backoff
 * 1 s -> 60 s. Sends hub_outbox in order until each message is acked or
 * nacked, and hands each message from the hub to its HubInboundRegistry
 * handler, acking only after the handler's transaction commits.
 */
@Injectable()
export class HubLinkService implements OnModuleDestroy {
  private readonly log = new Logger('HubLink');
  private started = false;
  /** Bumped by every connect and stop; events of an older socket are ignored. */
  private generation = 0;
  private socket: WebSocket | null = null;
  private open = false;
  private propertyId: string | null = null;
  private backoff = BACKOFF_MIN_MS;
  private retry: NodeJS.Timeout | null = null;
  private ticker: NodeJS.Timeout | null = null;
  private ariTicker: NodeJS.Timeout | null = null;
  private flushing = false;
  private publishing = false;
  /** Outbox ids sent on the current connection, and when. */
  private readonly sentAt = new Map<string, number>();
  /** Frames from the hub are handled one at a time, in arrival order. */
  private inbound: Promise<void> = Promise.resolve();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LICENSING_CONFIG) private readonly config: LicensingConfig,
    private readonly store: LicenceStore,
    private readonly property: PropertyContext,
    private readonly audit: AuditService,
    private readonly registry: HubInboundRegistry,
    private readonly ari: AriPublisher,
  ) {}

  /** Called by startServices; never throws. Without a pairing nothing connects until pair(). */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.ticker = setInterval(() => void this.flush(), FLUSH_MS);
    this.ticker.unref();
    this.ariTicker = setInterval(() => void this.publishAri(), ARI_TICK_MS);
    this.ariTicker.unref();
    void this.connect();
  }

  stop(): void {
    this.started = false;
    this.generation += 1;
    if (this.retry) clearTimeout(this.retry);
    if (this.ticker) clearInterval(this.ticker);
    if (this.ariTicker) clearInterval(this.ariTicker);
    this.retry = null;
    this.ticker = null;
    this.ariTicker = null;
    this.socket?.terminate();
    this.socket = null;
    this.open = false;
    this.sentAt.clear();
    this.backoff = BACKOFF_MIN_MS;
  }

  onModuleDestroy(): void {
    this.stop();
  }

  async pair(hubUrlRaw: string, code: string, actor: AuthUser): Promise<{ tenantSlug: string }> {
    const hubUrl = hubOrigin(hubUrlRaw);
    if (!hubUrl) throw validationFailed('hubUrl');
    const box = this.config.secretBox;
    if (!box) throw new DomainError('licensing_not_configured', 'Licenciranje na serveru nije podešeno.', 503);
    const licence = await this.store.get();
    if (!licence) throw new DomainError('not_activated', 'Prvo aktivirajte instalaciju kodom iz Centralnog admina.', 409);
    const propertyId = await this.property.id();

    const body: PairRequest = {
      code,
      licence: licence.envelope as unknown as Record<string, unknown>,
      keyChain: licence.keyChain as unknown as Array<Record<string, unknown>>,
    };
    let res: Response;
    try {
      res = await fetch(`${hubUrl}/v1/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(PAIR_TIMEOUT_MS),
      });
    } catch {
      throw hubUnavailable();
    }
    if (res.status === 401) {
      throw new DomainError('hub_pairing_failed', 'Hub je odbio kod za uparivanje.', 422);
    }
    const answer = res.status === 200 || res.status === 201 ? readPairResponse(await res.json().catch(() => null)) : null;
    if (!answer) throw hubUnavailable();

    const credentialEnc = box.seal(answer.credential);
    await this.db.transaction(async (tx) => {
      const { rows: before } = await tx.execute<{ hub_url: string; tenant_slug: string }>(sql`
        SELECT hub_url, tenant_slug FROM hub_link WHERE property_id = ${propertyId} FOR UPDATE`);
      // Another hub or tenant holds nothing the old one was sent: settings and every ARI day go
      // again from scratch (hub_ari_sent is emptied only here), and what still waits for the old
      // one is closed as failed ('repaired') instead of being sent to a tenant that never knew it.
      const moved = before[0] !== undefined && (before[0].hub_url !== hubUrl || before[0].tenant_slug !== answer.tenantSlug);
      if (moved) {
        await tx.execute(sql`UPDATE property_settings SET public_settings_hash = NULL WHERE property_id = ${propertyId}`);
        await tx.execute(sql`DELETE FROM hub_ari_sent WHERE property_id = ${propertyId}`);
        await tx.execute(sql`
          UPDATE hub_outbox SET failed_at = now(), last_error = 'repaired'
           WHERE property_id = ${propertyId} AND acked_at IS NULL AND failed_at IS NULL`);
      }
      await tx.execute(sql`
        INSERT INTO hub_link (property_id, hub_url, public_base_url, credential_enc, tenant_slug)
        VALUES (${propertyId}, ${hubUrl}, ${answer.publicBaseUrl}, ${credentialEnc}, ${answer.tenantSlug})
        ON CONFLICT (property_id) DO UPDATE
           SET hub_url = EXCLUDED.hub_url, public_base_url = EXCLUDED.public_base_url,
               credential_enc = EXCLUDED.credential_enc, tenant_slug = EXCLUDED.tenant_slug,
               paired_at = now(), last_connected_at = NULL, last_error = NULL`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'hub.pair',
        entity: 'hub_link',
        entityId: propertyId,
        after: { hubUrl, tenantSlug: answer.tenantSlug, publicBaseUrl: answer.publicBaseUrl, reset: moved },
      });
    });
    // A new credential: drop the old connection and connect with it now.
    if (this.started) this.restart();
    return { tenantSlug: answer.tenantSlug };
  }

  async status(): Promise<HubStatus> {
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<{ hub_url: string; tenant_slug: string; last_error: string | null }>(
      sql`SELECT hub_url, tenant_slug, last_error FROM hub_link WHERE property_id = ${propertyId}`,
    );
    const link = rows[0];
    if (!link) return { paired: false, connected: false, lastError: null, pending: 0, failed: 0, hubUrl: null, tenantSlug: null };
    const { rows: counts } = await this.db.execute<{ pending: number; failed: number }>(sql`
      SELECT count(*) FILTER (WHERE acked_at IS NULL AND failed_at IS NULL)::int AS pending,
             count(*) FILTER (WHERE failed_at IS NOT NULL)::int AS failed
        FROM hub_outbox WHERE property_id = ${propertyId}`);
    const connected = this.open && this.propertyId === propertyId;
    return {
      paired: true,
      connected,
      lastError: connected ? null : link.last_error,
      pending: counts[0].pending,
      failed: counts[0].failed,
      hubUrl: link.hub_url,
      tenantSlug: link.tenant_slug,
    };
  }

  /** Sends committed outbox messages not yet sent on this connection (or unanswered for RESEND_MS). Tests call it directly. */
  async flush(): Promise<void> {
    const ws = this.socket;
    const propertyId = this.propertyId;
    if (!this.open || !ws || !propertyId || this.flushing) return;
    this.flushing = true;
    try {
      // Only the oldest unanswered message of each stream: the next one waits for its ack or nack.
      const { rows } = await this.db.execute<{ id: string; type: string; payload: unknown; created_at: Date }>(sql`
        SELECT id, type, payload, created_at FROM (
          SELECT DISTINCT ON (stream) id, type, payload, created_at FROM hub_outbox
           WHERE property_id = ${propertyId} AND acked_at IS NULL AND failed_at IS NULL
           ORDER BY stream, created_at, id
        ) head
         ORDER BY created_at, id
         LIMIT ${BATCH}`);
      const now = Date.now();
      for (const m of rows) {
        if (ws !== this.socket || !this.open) return;
        const last = this.sentAt.get(m.id);
        if (last !== undefined && now - last < RESEND_MS) continue;
        this.sentAt.set(m.id, now);
        ws.send(JSON.stringify({ id: m.id, type: m.type, at: new Date(m.created_at).toISOString(), payload: m.payload }));
      }
    } catch {
      // The database or the socket failed; the next tick tries again.
    } finally {
      this.flushing = false;
    }
  }

  /**
   * Queues the ARI days that changed (every day when `full`: right after connecting), then sends.
   * Only while connected; never throws. A full tick does not yield to a running one (the lock orders them).
   */
  private async publishAri(full = false): Promise<void> {
    if (this.open && (full || !this.publishing)) {
      this.publishing = true;
      try {
        await this.ari.tick(full);
      } catch (err) {
        this.log.warn(`ARI not queued: ${err instanceof Error ? err.name : 'error'}`);
      } finally {
        this.publishing = false;
      }
    }
    await this.flush();
  }

  // ---- the connection ----

  private restart(): void {
    this.generation += 1;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.socket?.terminate();
    this.socket = null;
    this.open = false;
    this.backoff = BACKOFF_MIN_MS;
    void this.connect();
  }

  private async connect(): Promise<void> {
    this.retry = null;
    const gen = ++this.generation;
    let link: { property_id: string; hub_url: string; credential_enc: string } | undefined;
    try {
      const propertyId = await this.property.id();
      const { rows } = await this.db.execute<{ property_id: string; hub_url: string; credential_enc: string }>(
        sql`SELECT property_id, hub_url, credential_enc FROM hub_link WHERE property_id = ${propertyId}`,
      );
      link = rows[0];
    } catch (err) {
      // No property yet (fresh installation): nothing to connect, pair() connects later. The database failed: try again.
      if (!(err instanceof DomainError) && gen === this.generation) this.scheduleReconnect();
      return;
    }
    if (!link || !this.started || gen !== this.generation) return;

    // No HOTEL_SECRET_KEY: licensing itself reports that (licensing_not_configured); the stored credential is not at fault.
    const box = this.config.secretBox;
    if (!box) return;
    let credential: string;
    try {
      credential = box.open(link.credential_enc);
    } catch {
      // Retrying cannot help: it takes the right HOTEL_SECRET_KEY or a new pairing.
      await this.recordError(link.property_id, 'credential_unreadable');
      return;
    }

    const propertyId = link.property_id;
    const ws = new WebSocket(syncUrl(link.hub_url), {
      headers: { Authorization: `Bearer ${credential}` },
      handshakeTimeout: HANDSHAKE_MS,
    });
    this.socket = ws;
    this.propertyId = propertyId;
    this.sentAt.clear();
    let reason: HubLinkError = 'hub_unreachable';
    const current = () => gen === this.generation;

    ws.on('open', () => {
      if (!current()) return;
      this.open = true;
      this.backoff = BACKOFF_MIN_MS;
      void this.markConnected(propertyId).then(() => this.publishAri(true));
    });
    ws.on('message', (data) => {
      if (!current()) return;
      this.inbound = this.inbound.then(() => this.receive(ws, propertyId, String(data))).catch(() => undefined);
    });
    // The upgrade was answered with a plain HTTP response: 401 means the hub refuses this credential, 403 that the licence is not active.
    // With this listener ws leaves the request to us; terminate() ends it and still emits 'error' and 'close'.
    ws.on('unexpected-response', (_req, res) => {
      reason = upgradeRefusal(res.statusCode);
      ws.terminate();
    });
    // Always listened to: an unhandled 'error' would end the process.
    ws.on('error', () => undefined);
    ws.on('close', () => {
      if (!current()) return;
      this.open = false;
      this.socket = null;
      void this.recordError(propertyId, reason);
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (!this.started || this.retry) return;
    this.retry = setTimeout(() => void this.connect(), this.backoff);
    this.retry.unref();
    this.backoff = nextBackoff(this.backoff);
  }

  private async markConnected(propertyId: string): Promise<void> {
    await this.db
      .execute(sql`UPDATE hub_link SET last_connected_at = now(), last_error = NULL WHERE property_id = ${propertyId}`)
      .catch(() => undefined);
  }

  private async recordError(propertyId: string, code: HubLinkError): Promise<void> {
    await this.db.execute(sql`UPDATE hub_link SET last_error = ${code} WHERE property_id = ${propertyId}`).catch(() => undefined);
  }

  // ---- frames from the hub ----

  private async receive(ws: WebSocket, propertyId: string, text: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return; // not JSON: there is no id to answer
    }
    const kind = (raw as { type?: unknown } | null)?.type;
    if (kind === 'ack' || kind === 'nack') {
      try {
        await this.settle(propertyId, parseReply(raw));
        // The next message of that stream may go now, not at the next tick.
        void this.flush();
      } catch {
        // A malformed reply or a database failure: the message stays pending and is sent again.
      }
      return;
    }

    let msg: HubToHotel;
    try {
      msg = parseHubToHotel(raw);
    } catch (err) {
      const id = (raw as { id?: unknown } | null)?.id;
      if (err instanceof ProtocolError && typeof id === 'string' && isUuid(id)) {
        this.reply(ws, { type: 'nack', id, code: 'invalid_message', field: err.field });
      }
      return;
    }

    const handler = this.registry.get(msg.type);
    if (!handler) return; // no module handles it yet: no answer, so the hub keeps it
    try {
      await this.db.transaction(async (tx) => {
        const { rows } = await tx.execute(sql`
          INSERT INTO hub_inbound (property_id, message_id, type) VALUES (${propertyId}, ${msg.id}, ${msg.type})
          ON CONFLICT DO NOTHING
          RETURNING message_id`);
        if (rows.length > 0) await handler(tx, propertyId, msg);
      });
    } catch (err) {
      // No ack: the hub sends the message again and it is handled then.
      // The name with DomainError.code or the SQLSTATE (errorSummary), never a message that may hold values.
      this.log.warn(`hub message ${msg.id} (${msg.type}) not handled: ${errorSummary(err)}`);
      return;
    }
    this.reply(ws, { type: 'ack', id: msg.id });
  }

  private async settle(propertyId: string, reply: Ack | Nack): Promise<void> {
    this.sentAt.delete(reply.id);
    if (reply.type === 'ack') {
      await this.db.execute(sql`
        UPDATE hub_outbox SET acked_at = now()
         WHERE property_id = ${propertyId} AND id = ${reply.id} AND acked_at IS NULL AND failed_at IS NULL`);
    } else {
      await this.db.execute(sql`
        UPDATE hub_outbox SET failed_at = now(), last_error = ${`${reply.code} (${reply.field})`.slice(0, 300)}
         WHERE property_id = ${propertyId} AND id = ${reply.id} AND acked_at IS NULL AND failed_at IS NULL`);
    }
  }

  private reply(ws: WebSocket, frame: Ack | Nack): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
  }
}
