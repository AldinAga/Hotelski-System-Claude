import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Inject, Injectable, Logger, Optional, type OnApplicationShutdown } from '@nestjs/common';
import {
  evaluateLicense,
  type KeySet,
  type LicenseEnvelope,
  type LicenseEvaluation,
  type SignedKeySet,
  type VerifierMemory,
} from '@platform/licensing';
import { DomainError, errorSummary } from '../common/domain-error';
import { PRODUCT } from './activation.service';
import {
  ParentRefusal,
  ParentUnavailable,
  type CentralAdminClient,
  type InstallationAuth,
} from './central-admin.client';
import {
  acknowledgeAll,
  buildHeartbeatBody,
  contributedBy,
  HEARTBEAT_CONTRIBUTORS,
  type HeartbeatAnswer,
  type HeartbeatContributor,
} from './heartbeat-payload';
import { replayKeyChain, walkKeyChain } from './key-chain';
import { LicenceStore, type LicenceRecord } from './licence.store';
import { LICENSING_CONFIG, type LicensingConfig } from './licensing.config';

/** The Admin Panel's 403 code for a revoked installation (installation-auth.guard.ts), on every signed call. */
export const INSTALLATION_REVOKED = 'installation_revoked';
/** What snapshot().subscriptionStatus says while revoked. */
export const REVOKED_STATUS = 'revoked';
export const HEARTBEAT_INTERVAL_MS = 5 * 60_000;
export const KEY_REFRESH_INTERVAL_MS = 24 * 60 * 60_000;
/** How long an evaluation is reused; any licence or key change drops it at once. */
export const SNAPSHOT_TTL_MS = 60_000;
/** After the centre refused the full heartbeat body with a 422, only {version} is sent for this long (H14). */
export const VERSION_ONLY_FALLBACK_MS = 6 * 60 * 60_000;
/** A full body refused again and again is tried once a day, not every 6 h for ever. */
export const REPEATED_REFUSAL_FALLBACK_MS = 24 * 60 * 60_000;
/** The seq floor counts minutes from here; see heartbeatSeqFloor. */
const SEQ_EPOCH_MS = Date.UTC(2026, 0, 1);

/**
 * Minutes since 2026-01-01 (UTC), from the service clock. The stored seq plus
 * one is the normal next value; this floor lifts it above everything sent
 * before when the database was restored from an older dump (a beat is 5
 * minutes after the last, so the floor rises by 5 per beat and always
 * overtakes the +1 steps). Not epoch seconds, as decision H13 first said: CA
 * refuses a first counted seq above 1,000,000 (docs/installation-api.md), and
 * the store caps every step at that window, so the value stays valid for good.
 */
export function heartbeatSeqFloor(now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - SEQ_EPOCH_MS) / 60_000));
}

/** apps/hotel-api/package.json, from src/licensing and from dist/licensing alike. */
function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

export const APP_VERSION = readVersion();

export type LicenceState = 'VALID' | 'GRACE' | 'EXPIRED' | 'INVALID' | 'NOT_ACTIVATED';

const DAY_MS = 86_400_000;

/** Days before valid_until at which the reception is warned, most urgent first. */
export const EXPIRY_WARNING_DAYS = [1, 7, 14] as const;
export type ExpiryWarning = (typeof EXPIRY_WARNING_DAYS)[number];

/** The most urgent threshold `daysLeft` has reached, or null above 14 days. */
export function expiryWarningFor(daysLeft: number): ExpiryWarning | null {
  return EXPIRY_WARNING_DAYS.find((d) => daysLeft <= d) ?? null;
}

/**
 * The Admin Panel renews a lease only inside GET /v1/license, and only once the
 * licence has less than half of its own span left (installation-api.service.ts,
 * refreshDue: `validUntil - now < span / 2`, i.e. strictly past half); the
 * heartbeat never renews. So past half span the hotel asks at heartbeats until a
 * new revision arrives (an unchanged licence is a 304), with RENEWAL_BACKOFF_MS
 * between failed attempts.
 */
export function renewalDue(payload: { issued_at: string; valid_until: string }, now: Date): boolean {
  const issued = Date.parse(payload.issued_at);
  const until = Date.parse(payload.valid_until);
  return now.getTime() > issued + (until - issued) / 2;
}

/**
 * Wait after the 1st, 2nd, 3rd... failed licence fetch in a row: 5, 10, 20, 40
 * minutes, then every hour. A revision the Admin Panel announces after the last
 * failure (the owner paid) is fetched at the next heartbeat regardless.
 */
export const RENEWAL_BACKOFF_MS = [5, 10, 20, 40, 60].map((m) => m * 60_000);

/**
 * Why the last licence fetch brought nothing: unavailable (network, timeout,
 * 5xx), refused (4xx), not_renewed (304 while renewal is due: the Admin Panel
 * did not issue a new lease, e.g. the paid period ended), invalid_licence (the
 * new licence failed verification and was not stored).
 */
export type RenewalError = 'unavailable' | 'refused' | 'not_renewed' | 'invalid_licence';

export interface RenewalStatus {
  /** When the hotel last tried to get a new licence (process memory; empty after a restart). */
  lastAttemptAt: string;
  ok: boolean;
  error?: RenewalError;
  /** After a failed fetch: not before this time (backoff). */
  nextAttemptAt?: string;
}

/** What the rest of the API (and GET /licence) may know about the licence: no signature, no keys. */
export interface LicenceSnapshot {
  activated: boolean;
  state: LicenceState;
  modules: string[];
  limits: Record<string, number | null>;
  validUntil?: string;
  graceUntil?: string;
  /** VALID, GRACE and EXPIRED: what happens after graceUntil (safe_mode: viewing stays; hard_lock: nothing). */
  expiryMode?: string;
  /** The signed subscription status; suspended and cancelled evaluate as EXPIRED but lock reading too (licence.guard.ts). */
  subscriptionStatus?: string;
  /** VALID only: whole days until validUntil, rounded up (3 hours left is 1). */
  daysLeft?: number;
  /** VALID only: the warning threshold reached (14, 7 or 1 days left), null before that. */
  expiryWarning?: ExpiryWarning | null;
  /** The last attempt to get a new licence, when one was made since the API started. */
  renewal?: RenewalStatus;
  reason?: string;
}

// Phase 3: gallery_storage_gb is counted in GiB (Task 7 passes Math.ceil(bytes / 2 ** 30)); website_languages in languages.
export type LimitKey = 'rooms' | 'users' | 'gallery_storage_gb' | 'website_languages';

interface Held {
  record: LicenceRecord;
  /** What chained from HOTEL_ROOT_KEYSET at load, never the stored key_set; null without a root. */
  trusted: KeySet | null;
  /** The signed sets that produced `trusted`, oldest first. */
  chain: SignedKeySet[];
}

interface Evaluated {
  /** null = not activated. A synthesised INVALID stands in for local refusals. */
  evaluation: LicenseEvaluation | null;
  snapshot: LicenceSnapshot;
}

const NOT_ACTIVATED: LicenceSnapshot = Object.freeze({
  activated: false,
  state: 'NOT_ACTIVATED',
  modules: Object.freeze([]) as unknown as string[],
  limits: Object.freeze({}) as Record<string, number | null>,
  reason: 'not_activated',
}) as LicenceSnapshot;

function invalid(reason: string): Evaluated {
  return {
    // The resolver only reads `.state` of an INVALID evaluation.
    evaluation: { state: 'INVALID', reason: 'bad_format' },
    snapshot: Object.freeze({
      activated: true,
      state: 'INVALID',
      modules: Object.freeze([]) as unknown as string[],
      limits: Object.freeze({}) as Record<string, number | null>,
      reason,
    }) as LicenceSnapshot,
  };
}

/** The larger of each field of two memories (what store.mergeMemory does in SQL). */
export function raiseMemory(a: VerifierMemory, b: VerifierMemory): VerifierMemory {
  const later = (x: string | null | undefined, y: string | null | undefined): string | null => {
    if (!x) return y ?? null;
    if (!y) return x;
    return Date.parse(x) >= Date.parse(y) ? x : y;
  };
  return {
    highestRevision: Math.max(a.highestRevision, b.highestRevision),
    maxIssuedAt: later(a.maxIssuedAt, b.maxIssuedAt),
    lastServerTime: later(a.lastServerTime, b.lastServerTime),
    highestNow: later(a.highestNow, b.highestNow),
  };
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

/**
 * The licence in operation: holds the stored licence, evaluates it against the
 * key set that chains from HOTEL_ROOT_KEYSET, and keeps both fresh.
 *
 * Timers: start() runs one heartbeat and one key refresh at once, then a
 * heartbeat every HEARTBEAT_INTERVAL_MS and a key refresh every
 * KEY_REFRESH_INTERVAL_MS; a heartbeat after which the held licence is INVALID
 * unknown_key also refreshes the keys. A heartbeat fetches the licence when the
 * Admin Panel reports a newer revision or when renewalDue() (half span gone).
 * heartbeat(), refreshKeys()
 * and reload() are public so tests (and activation) can drive them directly;
 * concurrent calls of the same one share a single run.
 *
 * A failure to reach the Admin Panel never changes the state: the held licence
 * keeps being evaluated against the clock (VALID, then GRACE, then EXPIRED).
 */
@Injectable()
export class LicenceService implements OnApplicationShutdown {
  private readonly logger = new Logger(LicenceService.name);
  private held: Held | null = null;
  private cache: (Evaluated & { at: number }) | null = null;
  private timers: NodeJS.Timeout[] = [];
  private heartbeatRun: Promise<void> | null = null;
  private keysRun: Promise<void> | null = null;
  /** Memory writes started by evaluations and not finished yet. */
  private readonly memoryWrites = new Set<Promise<void>>();
  /** Consecutive failed fetches, when the next may run, and the revision announced at the last failure. */
  private retry: { failures: number; at: number; revision: number | null } | null = null;
  private renewal: RenewalStatus | null = null;
  /** In memory on purpose (H14): a restart tries the full body again at once. */
  private versionOnlyUntil = 0;
  /** The 422 the centre last refused the full body with, and since when; null while it takes the body. For the licence screen. */
  private bodyRefusal: { code: string; since: Date } | null = null;
  private bodyRefusalStreak = 0;

  /** Set while the centre refuses the full heartbeat body (usage data does not arrive), null otherwise. */
  telemetryRefusal(): { code: string; since: string } | null {
    return this.bodyRefusal ? { code: this.bodyRefusal.code, since: this.bodyRefusal.since.toISOString() } : null;
  }

  constructor(
    private readonly store: LicenceStore,
    @Inject(LICENSING_CONFIG) private readonly config: LicensingConfig,
    @Optional() @Inject(HEARTBEAT_CONTRIBUTORS) private readonly contributors: readonly HeartbeatContributor[] = [],
  ) {}

  /** Loads the licence and starts the timers. Called by main.ts after migrations. */
  async start(): Promise<void> {
    await this.reload();
    if (this.timers.length > 0) return;
    this.timers = [
      setInterval(() => void this.heartbeat(), HEARTBEAT_INTERVAL_MS),
      setInterval(() => void this.refreshKeys(), KEY_REFRESH_INTERVAL_MS),
    ];
    for (const timer of this.timers) timer.unref();
    this.warnIfCutOff();
    void this.heartbeat();
    // At once, not after 24 h: a stored chain that stopped replaying, or a
    // rotation while the API was down, must not leave the licence unverifiable.
    void this.refreshKeys();
  }

  /**
   * An activated installation without a client or a secret box never signs a
   * heartbeat (auth() is null): no renewal arrives and the licence runs into
   * GRACE and EXPIRED without a sign. Said once, at start, naming only the
   * missing setting (never a value).
   */
  private warnIfCutOff(): void {
    if (!this.held) return;
    if (!this.config.client) {
      this.logger.error(
        'The installation is activated but CENTRAL_ADMIN_URL is not set: no heartbeat and no licence renewal will reach the Admin Panel.',
      );
    }
    if (!this.config.secretBox) {
      this.logger.error(
        'The installation is activated but HOTEL_SECRET_KEY is missing or malformed: the installation key cannot be opened, so no heartbeat and no licence renewal.',
      );
    }
  }

  /** Resolves when the heartbeat and key refresh in flight (if any) are done. Starts nothing. */
  async idle(): Promise<void> {
    await Promise.all([this.heartbeatRun, this.keysRun, ...this.memoryWrites]);
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }

  onApplicationShutdown(): void {
    this.stop();
  }

  /**
   * Re-reads the stored licence and replays the stored key chain from the
   * root. Call after anything else wrote the row (activation).
   */
  async reload(): Promise<void> {
    const record = await this.store.get();
    if (!record) {
      this.held = null;
    } else {
      const { trusted, chain } = this.replay(record.keyChain);
      this.held = { record, trusted, chain };
    }
    this.cache = null;
  }

  snapshot(): LicenceSnapshot {
    let snapshot = this.current().snapshot;
    // A revoked installation shows "revoked" instead of the signed status (the licence screen reads it).
    if (this.isRevoked() && snapshot.activated) snapshot = { ...snapshot, subscriptionStatus: REVOKED_STATUS };
    return this.renewal && snapshot.activated ? { ...snapshot, renewal: this.renewal } : snapshot;
  }

  /**
   * The centre told this installation 403 installation_revoked, and no new signed licence (200) has arrived
   * since. Stored (installation_licence.revoked_at), so it holds across a restart and while the centre is down.
   */
  isRevoked(): boolean {
    return this.held?.record.revokedAt != null;
  }

  /** The held licence evaluates as INVALID / clock_rollback now (the signed evaluation, not the revocation override). */
  private isClockRollback(): boolean {
    const { state, reason } = this.current().snapshot;
    return state === 'INVALID' && reason === 'clock_rollback';
  }

  /** Stores a 403 installation_revoked; true when `err` was one. Any other refusal or outage changes nothing. */
  private async noteRevocation(err: unknown): Promise<boolean> {
    if (!(err instanceof ParentRefusal) || err.status !== 403 || err.code !== INSTALLATION_REVOKED) return false;
    if (!this.held) return true;
    const at = this.now();
    if (!this.held.record.revokedAt) {
      this.logger.error('The Admin Panel reports this installation as revoked: the licence is locked until a new licence arrives.');
    }
    this.held.record.revokedAt ??= at;
    this.cache = null;
    await this.store.markRevoked(at).catch((e) => this.logger.error(`Revocation not stored: ${errorSummary(e)}`));
    return true;
  }

  /** The evaluation the guard resolves against; null when not activated. */
  evaluation(): LicenseEvaluation | null {
    return this.current().evaluation;
  }

  /**
   * Whether the licence in operation carries `key` and is VALID or in GRACE.
   * For code that is not a route (the check-out hook): an expired or invalid
   * licence turns an optional module off without refusing the caller.
   */
  isModuleEnabled(key: string): boolean {
    if (this.isRevoked()) return false;
    const { state, modules } = this.snapshot();
    return (state === 'VALID' || state === 'GRACE') && modules.includes(key);
  }

  /**
   * Whether the licence in operation (VALID, GRACE or EXPIRED) lists `key`, whatever its expiry. Only for a
   * service check inside a route whose own action LicenceGuard has already let through: the guard decides what
   * an expired licence still allows (SAFE_MODE_ALLOWED, hard_lock), this only adds the module. Not activated
   * or INVALID: false.
   */
  licenceIncludes(key: string): boolean {
    if (this.isRevoked()) return false;
    const { state, modules } = this.snapshot();
    return (state === 'VALID' || state === 'GRACE' || state === 'EXPIRED') && modules.includes(key);
  }

  /**
   * Refuses `wanted` units of `key` beyond the licence limit with 403
   * limit_exceeded. A null limit is unlimited; a key the licence does not
   * carry (or no usable licence) is refused: unknown is closed.
   */
  assertLimit(key: LimitKey, wanted: number): void {
    // A NaN would pass every `wanted > limit` comparison: a caller bug, not a quantity.
    if (!Number.isSafeInteger(wanted) || wanted < 0) {
      throw new TypeError(`assertLimit: wanted must be a non-negative safe integer (got ${wanted})`);
    }
    const { limits } = this.snapshot();
    const limit = Object.prototype.hasOwnProperty.call(limits, key) ? limits[key] : undefined;
    if (limit === null) return;
    if (limit === undefined || wanted > limit) {
      const allowed = limit ?? 0;
      throw new DomainError(
        'limit_exceeded',
        `Licenca dozvoljava najviše ${allowed} (${key}); traženo je ${wanted}.`,
        403,
        { key, limit: allowed, wanted },
      );
    }
  }

  heartbeat(): Promise<void> {
    if (!this.heartbeatRun) {
      this.heartbeatRun = this.runHeartbeat()
        .then(() => this.recoverTrust())
        .catch((err) => this.logger.error(`Heartbeat failed unexpectedly: ${(err as Error)?.message}`))
        .finally(() => {
          this.heartbeatRun = null;
        });
    }
    return this.heartbeatRun;
  }

  refreshKeys(): Promise<void> {
    if (!this.keysRun) {
      this.keysRun = this.runRefreshKeys()
        .catch((err) => this.logger.error(`Key refresh failed unexpectedly: ${(err as Error)?.message}`))
        .finally(() => {
          this.keysRun = null;
        });
    }
    return this.keysRun;
  }

  private now(): Date {
    return (this.config.now ?? (() => new Date()))();
  }

  private current(): Evaluated {
    const now = this.now();
    const t = now.getTime();
    // A clock that moved backwards re-evaluates at once, so a rollback is not
    // hidden behind the cache.
    if (!this.cache || t - this.cache.at >= SNAPSHOT_TTL_MS || t < this.cache.at) {
      this.cache = { at: t, ...this.evaluate(now) };
    }
    return this.cache;
  }

  private evaluate(now: Date): Evaluated {
    const held = this.held;
    if (!held) return { evaluation: null, snapshot: NOT_ACTIVATED };
    if (!held.trusted) return invalid('licensing_not_configured');
    let evaluation: LicenseEvaluation;
    try {
      evaluation = evaluateLicense({
        envelope: held.record.envelope,
        installationId: held.record.installationId,
        keySet: held.trusted,
        memory: held.record.memory,
        now,
      });
    } catch (err) {
      // The SDK throws only for corrupt stored memory: fail closed.
      this.logger.error(`Licence evaluation failed: ${(err as Error)?.message}`);
      return invalid('memory_corrupt');
    }
    if (evaluation.state === 'INVALID') return invalid(evaluation.reason);
    const { payload } = evaluation;
    if (payload.product !== PRODUCT) return invalid('wrong_product');
    this.rememberMemory(held, evaluation.memory);
    const daysLeft =
      evaluation.state === 'VALID' ? Math.ceil((Date.parse(payload.valid_until) - now.getTime()) / DAY_MS) : null;
    return {
      evaluation,
      snapshot: Object.freeze({
        activated: true,
        state: evaluation.state,
        modules: Object.freeze([...payload.modules]) as unknown as string[],
        limits: Object.freeze({ ...payload.limits }) as Record<string, number | null>,
        validUntil: payload.valid_until,
        graceUntil: payload.grace_until,
        expiryMode: payload.expiry_mode,
        subscriptionStatus: payload.subscription_status,
        ...(daysLeft === null ? {} : { daysLeft, expiryWarning: expiryWarningFor(daysLeft) }),
      }) as LicenceSnapshot,
    };
  }

  /**
   * SPEC 6: the memory every successful evaluation returns (VALID, GRACE, EXPIRED) must be persisted, or the clock
   * watermark (highestNow) is lost at restart and a clock set back revives an expired licence. The library moves it
   * at most once an hour, so this is about one write an hour. The write is one UPDATE (store.mergeMemory) that never
   * lowers a stored value; it runs in the background because evaluate() is synchronous (idle() waits for it).
   */
  private rememberMemory(held: Held, memory: VerifierMemory): void {
    const stored = held.record.memory;
    const same =
      stored.highestRevision === memory.highestRevision &&
      (stored.maxIssuedAt ?? null) === (memory.maxIssuedAt ?? null) &&
      (stored.lastServerTime ?? null) === (memory.lastServerTime ?? null) &&
      (stored.highestNow ?? null) === (memory.highestNow ?? null);
    if (same) return;
    held.record.memory = memory;
    const write: Promise<void> = this.store
      .mergeMemory(memory, held.record.envelope.payload.revision)
      .then(
        () => undefined,
        (err) => {
          this.logger.error(`Licence memory not stored: ${errorSummary(err)}`);
          // Back to what the database holds, so the next evaluation sees a difference and writes again.
          if (held.record.memory === memory) held.record.memory = stored;
        },
      )
      .finally(() => {
        this.memoryWrites.delete(write);
      });
    this.memoryWrites.add(write);
  }

  /**
   * Ruling 7: the database is not a trust anchor. The stored chain is replayed
   * from HOTEL_ROOT_KEYSET (key-chain.ts) and only the prefix that chains is
   * trusted; never the stored key_set. An incomplete replay is rebuilt by the
   * key refresh that start() runs at once.
   */
  private replay(stored: SignedKeySet[]): { trusted: KeySet | null; chain: SignedKeySet[] } {
    const root = this.config.rootKeySet;
    if (!root) {
      this.logger.error('HOTEL_ROOT_KEYSET is not set: no licence can be verified');
      return { trusted: null, chain: [] };
    }
    const { trusted, chain } = replayKeyChain(root, stored, this.logger);
    return { trusted, chain };
  }

  /**
   * The held licence no longer verifies against what is trusted (unknown_key,
   * e.g. the stored chain stopped replaying, or keys rotated): fetch the
   * published key sets now instead of waiting for the daily refresh.
   */
  private async recoverTrust(): Promise<void> {
    if (!this.held) return;
    const { snapshot } = this.evaluate(this.now());
    if (snapshot.state === 'INVALID' && (snapshot.reason === 'unknown_key' || snapshot.reason === 'expired_keyset')) {
      await this.refreshKeys();
    }
  }

  /**
   * The client and the installation's signing key, or null while not activated
   * or without a client or secret box. Public for the crash sender, which
   * signs its reports like the heartbeat does.
   */
  auth(): { client: CentralAdminClient; auth: InstallationAuth } | null {
    const { client, secretBox } = this.config;
    if (!this.held || !client || !secretBox) return null;
    try {
      const privateKey = secretBox.open(this.held.record.privateSeedEnc);
      return { client, auth: { installationId: this.held.record.installationId, privateKey } };
    } catch {
      this.logger.error('The installation key cannot be opened with HOTEL_SECRET_KEY');
      return null;
    }
  }

  private async runHeartbeat(): Promise<void> {
    const signed = this.auth();
    if (!signed || !this.held) return;
    const { client, auth } = signed;

    const beat = await this.sendHeartbeat(client, auth);
    if (!beat) return;

    await this.recordServerTime(beat.serverTime);
    if (!this.held) return;
    const payload = this.held.record.envelope.payload;
    const now = this.now();
    const latest = beat.latestRevision;
    const newer = latest !== null && latest > payload.revision;
    // A revoked installation that the centre answers again fetches the licence at once, whatever its revision:
    // that signed 200 is what lifts the revocation (saveLicence).
    const revoked = this.isRevoked();
    // A clock set back below the watermark locks the licence until one signed with a later issued_at arrives. The centre
    // signs a licence older than about an hour again inside GET /v1/license and the heartbeat does not announce it, so
    // while locked every heartbeat asks. Nothing is relaxed: the answer goes through the same checks as any other
    // (fetchLicence: evaluateLicense, saveLicence), and the backoff below still holds.
    const rolledBack = this.isClockRollback();
    if (!newer && !revoked && !rolledBack && !renewalDue(payload, now)) return;
    // Backoff after failed fetches, except for a revision announced after the last failure.
    const retry = this.retry;
    // Not while revoked: the centre just answered the heartbeat, and only this fetch can lift the revocation.
    if (!revoked && retry && now.getTime() < retry.at && !(newer && latest !== retry.revision)) return;

    // No If-None-Match while revoked: a 304 would never lift the revocation.
    const error = await this.fetchLicence(client, auth, revoked ? null : payload.revision);
    if (error === null) {
      this.retry = null;
      this.renewal = { lastAttemptAt: now.toISOString(), ok: true };
      return;
    }
    const failures = (retry?.failures ?? 0) + 1;
    const at = now.getTime() + RENEWAL_BACKOFF_MS[Math.min(failures, RENEWAL_BACKOFF_MS.length) - 1];
    this.retry = { failures, at, revision: latest };
    this.renewal = { lastAttemptAt: now.toISOString(), ok: false, error, nextAttemptAt: new Date(at).toISOString() };
  }

  /**
   * One heartbeat to the centre, null when it did not answer with a 200.
   *
   * The licence renews only through a successful heartbeat, so a body the
   * centre refuses must never end the exchange: a 422 on the full body (a
   * centre from before phase 3 says unknown_field; a contributor bug would
   * say validation_error or invalid_timestamp) sends the same beat again as
   * {version} at once, and for the next 6 h only {version} is sent. Any other
   * refusal (403 revoked, 429) is handled as it always was.
   */
  private async sendHeartbeat(client: CentralAdminClient, auth: InstallationAuth): Promise<HeartbeatAnswer | null> {
    const now = this.now();
    const shortOnly = now.getTime() < this.versionOnlyUntil;
    let full: Awaited<ReturnType<typeof buildHeartbeatBody>> | null = null;
    if (!shortOnly) {
      try {
        const seq = await this.store.nextHeartbeatSeq(heartbeatSeqFloor(now));
        full = await buildHeartbeatBody({
          version: APP_VERSION,
          seq,
          contributors: this.contributors,
          logger: this.logger,
        });
      } catch (err) {
        // The licence must still renew: without a seq the short body goes.
        this.logger.warn(`Heartbeat body not built, sending {version} only: ${errorSummary(err)}`);
      }
    }

    let answer: HeartbeatAnswer;
    let delivered: boolean;
    try {
      answer = await client.heartbeat(auth, full ?? { version: APP_VERSION });
      delivered = full !== null;
    } catch (err) {
      if (full && err instanceof ParentRefusal && err.status === 422) {
        // A body refused again is retried less often: 6 h the first time, then daily. It is said once (log and licence screen).
        this.bodyRefusalStreak += 1;
        const waitMs = this.bodyRefusalStreak === 1 ? VERSION_ONLY_FALLBACK_MS : REPEATED_REFUSAL_FALLBACK_MS;
        this.versionOnlyUntil = now.getTime() + waitMs;
        if (!this.bodyRefusal || this.bodyRefusal.code !== err.code) {
          this.bodyRefusal = { code: err.code, since: this.bodyRefusal?.since ?? now };
          this.logger.warn(
            `Heartbeat body refused (${err.code}); sending {version} only, the full body is tried again every ${waitMs / 3_600_000} h or more. Usage data does not reach the centre.`,
          );
        }
        try {
          answer = await client.heartbeat(auth, { version: APP_VERSION });
          delivered = false;
        } catch (err2) {
          return this.heartbeatNotAnswered(err2);
        }
      } else {
        return this.heartbeatNotAnswered(err);
      }
    }

    await this.store.setLastContact(now).catch((e) => this.logger.warn(`last_contact_at not stored: ${errorSummary(e)}`));
    // Only a body that carried the contributors' fields counts for them: an error count
    // reset by a {version} beat would be lost.
    if (delivered && full) {
      // The centre's seq window is measured from what it took, not from what was only tried.
      await this.store.acceptHeartbeatSeq(full.seq).catch((e) => this.logger.warn(`accepted seq not stored: ${errorSummary(e)}`));
      if (this.bodyRefusal) this.logger.log('Heartbeat body accepted again; usage data reaches the centre');
      this.bodyRefusal = null;
      this.bodyRefusalStreak = 0;
      const included = contributedBy(full);
      await acknowledgeAll(this.contributors.filter((c) => included.has(c.name)), answer, this.logger);
    }
    return answer;
  }

  private async heartbeatNotAnswered(err: unknown): Promise<null> {
    await this.noteRevocation(err);
    if (err instanceof ParentUnavailable || err instanceof ParentRefusal) {
      this.logger.warn(`Heartbeat not answered: ${err.message}`);
      const now = this.now();
      // A renewal that is due could not even be asked for: the reception should know.
      if (this.held && renewalDue(this.held.record.envelope.payload, now)) {
        this.renewal = {
          lastAttemptAt: now.toISOString(),
          ok: false,
          error: err instanceof ParentRefusal ? 'refused' : 'unavailable',
        };
      }
      return null;
    }
    throw err;
  }

  /** memory.lastServerTime only moves forward: the rollback guard never weakens. */
  private async recordServerTime(serverTime: string): Promise<void> {
    if (!this.held) return;
    if (!ISO_UTC.test(serverTime) || Number.isNaN(Date.parse(serverTime))) {
      this.logger.warn('Heartbeat serverTime is not a UTC timestamp; ignored');
      return;
    }
    const memory = this.held.record.memory;
    const previous = memory.lastServerTime;
    if (previous !== null && Date.parse(previous) >= Date.parse(serverTime)) return;
    const next = { ...memory, lastServerTime: serverTime };
    // Merged in SQL, so it cannot lower a highestNow an evaluation stored meanwhile.
    await this.store.mergeMemory(next, this.held.record.envelope.payload.revision);
    // An evaluation may have raised highestNow during the await: take the larger of each field, never `next` as it is.
    if (this.held) this.held.record.memory = raiseMemory(this.held.record.memory, next);
    this.cache = null;
  }

  /** null when a new licence is now held; otherwise why not. The held licence is untouched on failure. */
  private async fetchLicence(
    client: CentralAdminClient,
    auth: InstallationAuth,
    heldRevision: number | null,
  ): Promise<RenewalError | null> {
    let fetched;
    try {
      fetched = await client.fetchLicence(auth, heldRevision);
    } catch (err) {
      await this.noteRevocation(err);
      if (err instanceof ParentUnavailable || err instanceof ParentRefusal) {
        this.logger.warn(`Licence not fetched: ${err.message}`);
        return err instanceof ParentRefusal ? 'refused' : 'unavailable';
      }
      throw err;
    }
    if (fetched.status === 'unchanged') return 'not_renewed';

    let evaluation = this.evaluateCandidate(fetched.envelope);
    if (evaluation?.state === 'INVALID' && (evaluation.reason === 'unknown_key' || evaluation.reason === 'expired_keyset')) {
      // Signed by a key we do not trust yet, or the trusted set expired: one key refresh, then once more.
      await this.refreshKeys();
      evaluation = this.evaluateCandidate(fetched.envelope);
    }
    if (!evaluation || evaluation.state === 'INVALID') {
      this.logger.warn(`New licence refused: ${evaluation ? evaluation.reason : 'no trusted key set'}`);
      return 'invalid_licence';
    }
    if (evaluation.payload.product !== PRODUCT) {
      this.logger.warn(`New licence refused: product "${evaluation.payload.product}"`);
      return 'invalid_licence';
    }
    const envelope = fetched.envelope as LicenseEnvelope;
    if (await this.store.saveLicence(envelope, evaluation.memory)) {
      if (this.held) {
        this.held.record.envelope = envelope;
        this.held.record.memory = evaluation.memory;
        this.held.record.revokedAt = null;
      }
      this.cache = null;
    } else {
      // A newer revision is already stored (another instance): take that one.
      await this.reload();
    }
    return null;
  }

  private evaluateCandidate(envelope: unknown): LicenseEvaluation | null {
    if (!this.held?.trusted) return null;
    try {
      return evaluateLicense({
        envelope,
        installationId: this.held.record.installationId,
        keySet: this.held.trusted,
        memory: this.held.record.memory,
        now: this.now(),
      });
    } catch (err) {
      this.logger.error(`Licence evaluation failed: ${(err as Error)?.message}`);
      return null;
    }
  }

  /**
   * Accepts the sets published after the trusted one, in order, and stores the
   * FULL chain from the root (the store overwrites key_chain). The accepted
   * sets are verified here, so they are used even if the store refuses to
   * write them (it already holds a later set).
   */
  private async runRefreshKeys(): Promise<void> {
    const held = this.held;
    const client = this.config.client;
    if (!held?.trusted || !client) return;
    const walked = await walkKeyChain(client, held.trusted, this.logger);
    if (walked.accepted.length === 0) return;
    const trusted = walked.trusted;
    // The FULL chain from the root: the store overwrites key_chain.
    const chain = [...held.chain, ...walked.accepted];

    if (!(await this.store.saveKeyChain(chain, trusted))) {
      this.logger.warn('A later key set is already stored; the accepted chain is used but not written');
    }
    if (this.held === held) {
      held.trusted = trusted;
      held.chain = chain;
      held.record.keySet = trusted;
      held.record.keyChain = chain;
    }
    this.cache = null;
  }
}
