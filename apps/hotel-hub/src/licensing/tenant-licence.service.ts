import { performance } from 'node:perf_hooks';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { MAX_CLOCK_SKEW_MS } from '@platform/licensing';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../db/tokens';
import {
  AdminPanelRefused,
  AdminPanelThrottled,
  AdminPanelUnavailable,
  CentralAdminClient,
  CheckRejected,
  HubNotConfigured,
  type Limits,
  SignedAnswerRefused,
  SignedCheckUnsupported,
} from './central-admin.client';

/**
 * Why the Admin Panel gives no usable answer: down, a signed answer the hub refused, a 422 (no signed check yet),
 * or a 429 (rate limited).
 */
export type OutageKind = 'not_configured' | 'unreachable' | 'untrusted' | 'unsupported' | 'rejected' | 'throttled';

/** /health names the most severe kind among the tenants in an outage, not the last one seen. */
export const OUTAGE_SEVERITY: readonly OutageKind[] = ['not_configured', 'untrusted', 'unsupported', 'rejected', 'unreachable', 'throttled'];

// What a tenant may use, from the Admin Panel (plan R5). Answers are kept
// LICENCE_CACHE_MS per tenant; a failed check is kept as long too, so a down
// Admin Panel costs one timeout per tenant per 5 minutes, not one per request.
// One check per tenant is in flight at a time (single flight): callers that
// arrive meanwhile wait for the same answer. A signed `expired` is its own status
// (owner ruling 2026-12-22, "Čitanje ostaje"): it keeps the modules of the last
// verified active answer, and only routes marked 'read' (grants(), TenantModule)
// use them; every write needs `active`. `suspended` and `none` close everything.
// An expired answer with no known active one before it carries no modules.
//
// While the Admin Panel does not answer (down, timeout, 401/403), the tenant's
// last answer keeps counting by its own terms (orchestrator ruling, lic1b): an
// active answer until its holdsUntil (graceUntil, else currentPeriodEnd), never
// longer; an active answer without those dates only for LICENCE_CACHE_MS after
// the hub received it. An outage alone closes no tenant whose licence still
// runs. A tenant with no known answer is `none`. The last answer is kept in
// tenant_licence too, so a hub restarted during an outage still knows it.
//
// Only a signed answer counts (CentralAdminClient verifies it against the key
// set from HUB_ROOT_KEYSET and binds it to this request's nonce, client and the
// tenant's live installation); an unsigned or unverified answer is an outage,
// never `active`. The signed licence the installation sends at pairing only
// proves who the tenant is.
//
// Orchestrator ruling 2026-12-21: a tenant is closed only by a signed `none`,
// `suspended` or `expired`. Every other result (401/403, 404, 422, 429, 5xx,
// network, timeout, unsigned or unverified) holds the newest verified answer by
// its own terms. A 429 (on the check or on GET /v1/keys) also backs off that
// tenant alone for the larger of LICENCE_CACHE_MS and Retry-After (capped), plus
// a random 0 to THROTTLE_JITTER_MS, so throttled tenants do not retry in step.
// An active answer WITHOUT dates that was still held when the 429 came (or ran
// out less than LICENCE_CACHE_MS before) holds until that next attempt, also
// through another 429, but never more than MAX_THROTTLE_HOLD_MS after it was
// received (follow-up of #18). An answer with holdsUntil keeps its own terms and is
// never held past them. A restart during the backoff forgets this (not stored).
//
// Which answer is newer: the one with the later signed issued_at (the Admin
// Panel's clock, not the hub's: an answer to a check that started earlier but was
// signed later wins). On an equal issued_at a closing answer (none, suspended)
// replaces an active one, never the other way round. An answer dated more than
// MAX_CLOCK_SKEW_MS ahead of the hub's clock does not block a newer write (a
// clock that was ahead and was set back). The same rule holds in memory and in
// tenant_licence (conditional upsert), and a failed check holds the newest of
// what this process has and what tenant_licence has (another hub process may
// have stored a newer answer).
//
// Outage state is per tenant: an answer for one tenant does not clear another's
// outage. A 401/403 (our token refused) is global: logged once per code at error
// level, and /health answers 503 while it lasts. The table:
// docs/contracts/admin-panel.md, "Faza 3".

export const LICENCE_CACHE_MS = 5 * 60_000;
/** The most a 429 backoff adds on top of its wait, drawn per tenant. */
export const THROTTLE_JITTER_MS = 60_000;
/** The most a chain of 429s holds an active answer without dates, counted from when the hub received it. */
export const MAX_THROTTLE_HOLD_MS = 60 * 60_000;
/** After start, licence faults on /health stay 200 this long: deploy.sh waits for healthy (--wait) and must not fail. */
export const STARTUP_GRACE_MS = 3 * 60_000;

export interface TenantModules {
  status: 'active' | 'expired' | 'suspended' | 'none';
  /** Of an `expired` answer: the modules of the last verified active one, for read routes only. */
  modules: string[];
  /** A number caps, null is unlimited, an absent key is forbidden. Empty unless active. */
  limits: Limits;
}

/** What a route does: 'read' keeps working after a real expiry, 'write' (anything that changes or creates) needs `active`. */
export type Access = 'read' | 'write';

/** The one place that decides whether an answer lets `access` use `module`; `access` is required, so no caller can forget it. */
export function grants(l: TenantModules, module: string, access: Access): boolean {
  return (l.status === 'active' || (access === 'read' && l.status === 'expired')) && l.modules.includes(module);
}

/** A real expiry that still holds `module`: a write is refused only because of the expiry, not because the tenant never had it. */
export function expiredWith(l: TenantModules, module: string): boolean {
  return l.status === 'expired' && l.modules.includes(module);
}

/** The last 401/403 from the Admin Panel, until an answer comes back. */
export interface CredentialRefusal {
  httpStatus: number;
  code: string;
}

const NONE: TenantModules = Object.freeze({ status: 'none', modules: [], limits: {} }) as TenantModules;

/** A kept answer per tenant; exported only for tenant-licence.hold.spec.ts. */
export interface Entry {
  /** Last answer the Admin Panel gave. */
  answer: TenantModules | null;
  /** Its signed issued_at (ms epoch): orders answers. */
  answeredAt: number;
  /** When the hub received it, on the hub's clock: the LICENCE_CACHE_MS window of an active answer. */
  receivedAt: number;
  /** ms epoch until which an active answer holds by its own terms; null: only the cache window. */
  holdsUntil: number | null;
  /** Last attempt, answered or not, on the hub's clock. */
  checkedAt: number;
  /** After a 429: the next attempt for this tenant; otherwise checkedAt + LICENCE_CACHE_MS. */
  retryAt?: number;
  /**
   * After a 429 while an active answer was still held: it holds until retryAt too, since the hub may not ask
   * before then (an active answer without dates would otherwise drop to none for the rest of the backoff).
   */
  heldUntil?: number;
}

// A type alias, not an interface: drizzle's execute<T> needs T assignable to Record<string, unknown>.
type StoredRow = {
  status: TenantModules['status'];
  modules: string[];
  limits: Limits;
  holds_until_ms: number | null;
  answered_at_ms: number;
  received_at_ms: number | null;
  judged_at_ms: number | null;
};

/** judged_at is written at most this often per tenant. */
const JUDGED_WRITE_EVERY_MS = 60_000;

@Injectable()
export class TenantLicenceService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(TenantLicenceService.name);
  private readonly cache = new Map<string, Entry>();
  /** The check in flight per tenant; others wait for it instead of asking again. */
  private readonly inflight = new Map<string, Promise<TenantModules>>();
  private refused: CredentialRefusal | null = null;
  /** Per tenant: since when its checks fail and the kind of the last failure. */
  private readonly outages = new Map<string, { since: number; kind: OutageKind }>();
  /** A monotonic clock for the startup grace: a wall clock set back or forward neither stretches nor ends it. The e2e spec replaces it. */
  uptime: () => number = () => performance.now();
  /** When this process started, on uptime(); the e2e spec moves it with its clock. */
  startedAt = performance.now();
  private probeTimer?: NodeJS.Timeout;
  /** When the probe last picked each tenant, answered or not. */
  private readonly probedAt = new Map<string, number>();
  /** The last non-hotel.* module list logged, so it is logged once per change. */
  private foreignSeen = '';
  /** The clock; the e2e spec moves it. */
  now: () => number = Date.now;
  /** Per tenant: the latest hub time at which a kept answer was judged, so a clock set back cannot reopen a closed tenant. */
  private readonly seen = new Map<string, number>();
  /** Per tenant: the value last written to tenant_licence.judged_at and when (uptime), to write at most once a minute. */
  private readonly persisted = new Map<string, { value: number; at: number }>();
  /** [0, 1) for the 429 jitter; the e2e spec fixes it. */
  random: () => number = Math.random;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly client: CentralAdminClient,
  ) {}

  /** Non-null while the Admin Panel refuses our credential (last check was a 401/403). */
  credentialRefusal(): CredentialRefusal | null {
    return this.refused;
  }

  /**
   * Since when (ISO, the earliest tenant still failing) and for how many whole hours the Admin Panel has not given a
   * usable answer, and the most severe kind among the failing tenants; null while every tenant asked is answered.
   */
  async adminPanelOutage(): Promise<{ since: string; hours: number; kind: OutageKind } | null> {
    if (this.outages.size === 0) return null;
    // A deleted tenant is never asked again, so its failure would pin /health forever: drop it here.
    const ids = [...this.outages.keys()];
    // A Postgres array literal: drizzle would spread a JS array into separate parameters. The ids are tenant UUIDs.
    const { rows } = await this.db.execute<{ id: string }>(sql`SELECT id FROM tenant WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[])`);
    const live = new Set(rows.map((r) => r.id));
    for (const id of ids) if (!live.has(id)) this.outages.delete(id);
    if (this.outages.size === 0) return null;
    const all = [...this.outages.values()];
    const since = Math.min(...all.map((o) => o.since));
    const kind = OUTAGE_SEVERITY.find((k) => all.some((o) => o.kind === k)) ?? 'unreachable';
    return { since: new Date(since).toISOString(), hours: Math.floor((this.now() - since) / 3_600_000), kind };
  }

  /** Inside STARTUP_GRACE_MS after start: /health reports licence faults with 200, so a deploy's --wait is not failed. */
  inStartupGrace(): boolean {
    return this.uptime() - this.startedAt < STARTUP_GRACE_MS;
  }

  /**
   * True after the startup grace while tenants exist and not one of them has a verified answer in tenant_licence:
   * the hub has never had a working licence check since 0009. False with no tenant at all (a new hub before
   * `tenant-cli create` is healthy). The probe below makes sure a check is tried even without traffic, so this
   * clears by itself once the Admin Panel answers.
   */
  async neverVerified(): Promise<boolean> {
    if (this.inStartupGrace()) return false;
    return this.unverifiedTenants();
  }

  private async unverifiedTenants(): Promise<boolean> {
    const { rows } = await this.db.execute<{ tenants: boolean; verified: boolean }>(sql`
      SELECT EXISTS (SELECT 1 FROM tenant) AS tenants, EXISTS (SELECT 1 FROM tenant_licence WHERE verified) AS verified`);
    return rows[0].tenants && !rows[0].verified;
  }

  onApplicationBootstrap(): void {
    void this.probe();
    // unref: the probe never keeps a process (or a spec) alive.
    this.probeTimer = setInterval(() => void this.probe(), LICENCE_CACHE_MS);
    this.probeTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.probeTimer);
  }

  /**
   * At start and every LICENCE_CACHE_MS, check one tenant, also when verified rows exist: a broken token or key set
   * shows on /health without traffic (and a hub with no verified answer recovers by itself). The tenant is the one
   * this process checked longest ago (never checked first), so a broken first tenant does not hide the others. It
   * skips the cache window (a tick every LICENCE_CACHE_MS would otherwise land just inside it and wait a second
   * period), never a 429 backoff. One check per tick for the whole hub.
   */
  async probe(): Promise<void> {
    try {
      // shortcut: reads every tenant id each tick; pick in SQL (by tenant_licence.received_at) once tenants number in thousands.
      const { rows } = await this.db.execute<{ id: string }>(sql`SELECT id FROM tenant ORDER BY id`);
      // A deleted tenant is never listed again: drop its probe time, so the map holds only live tenants.
      const live = new Set(rows.map((r) => r.id));
      for (const id of this.probedAt.keys()) if (!live.has(id)) this.probedAt.delete(id);
      const now = this.now();
      // probedAt too: a check that throws something other than an outage leaves no cache entry, and that tenant
      // would otherwise stay "never checked" and be picked on every tick.
      const last = (id: string) => Math.max(this.cache.get(id)?.checkedAt ?? -Infinity, this.probedAt.get(id) ?? -Infinity);
      // A tenant inside its 429 backoff is skipped, so it cannot hold the probe away from the others.
      const throttled = (id: string) => {
        const e = this.cache.get(id);
        return e?.retryAt !== undefined && now >= e.checkedAt && now < e.retryAt;
      };
      const id = rows
        .filter((r) => !throttled(r.id))
        .reduce<string | null>((pick, r) => (pick === null || last(r.id) < last(pick) ? r.id : pick), null);
      if (id === null) return;
      this.probedAt.set(id, now);
      await this.ask(id, now);
    } catch (err) {
      this.log.warn(`licence probe failed: ${(err as Error).name}`);
    }
  }

  async modules(tenantId: string): Promise<TenantModules> {
    const now = this.now();
    const entry = this.cache.get(tenantId);
    // A hub clock that went back (now < checkedAt) asks again instead of waiting for it to catch up.
    const due = !entry || now < entry.checkedAt || now >= (entry.retryAt ?? entry.checkedAt + LICENCE_CACHE_MS);
    if (entry && !due) {
      const at = this.judgedAt(tenantId, now);
      await this.persistJudged(tenantId, at, entry);
      return held(entry, now, at);
    }
    return this.ask(tenantId, now);
  }

  /**
   * Keeps judgedAt's time in tenant_licence.judged_at (only ever raised), so a restart does not forget it: stored()
   * reads it back into `seen`. A failed write is logged and never fails the licence check. Routine writes are at most
   * one a minute while the answer is still held; the write that matters, the first time `t` passes the point where
   * `entry` stops granting, is never throttled (otherwise a restart and a clock set back would reopen it).
   * `reset` (a verified answer that was not stored, see refresh) lowers the column to `t`.
   * shortcut: while an answer is still held, judged_at lags up to a minute behind the clock, which only matters for a
   * clock rolled back by less than that before the answer closes (a write per request would cost more than it is worth).
   */
  private async persistJudged(tenantId: string, t: number, entry: Entry | null, reset = false): Promise<void> {
    const last = this.persisted.get(tenantId);
    const mono = this.uptime();
    if (!reset && last) {
      if (t <= last.value) return;
      const closes = entry !== null && held(entry, last.value).status === 'active' && held(entry, t).status !== 'active';
      if (!closes && mono - last.at < JUDGED_WRITE_EVERY_MS) return;
    }
    this.persisted.set(tenantId, { value: last && !reset ? last.value : t, at: mono });
    try {
      const iso = new Date(t).toISOString();
      // GREATEST ignores NULL, so a row from before 0012 takes the value. A verified answer proves the clock right and
      // starts over (reset), the same as `seen` does.
      await this.db.execute(
        reset
          ? sql`UPDATE tenant_licence SET judged_at = ${iso}::timestamptz WHERE tenant_id = ${tenantId}`
          : sql`UPDATE tenant_licence SET judged_at = GREATEST(judged_at, ${iso}::timestamptz) WHERE tenant_id = ${tenantId}`,
      );
      this.persisted.set(tenantId, { value: t, at: mono });
    } catch (err) {
      // A reset that failed leaves the column above the hub's clock: forget what was "written", and the next
      // verified answer (which always resets, in the same statement as the answer) puts it right.
      if (reset) this.persisted.delete(tenantId);
      this.log.warn(`tenant ${tenantId}: judged_at not written: ${(err as Error).name}`);
    }
  }

  /**
   * The time a kept answer is judged at: never earlier than one already judged. A hub clock set back (a wrong NTP
   * step, an operator) must not make an answer past its holdsUntil hold again while the Admin Panel does not answer.
   * A verified answer from the Admin Panel starts over (refresh). The value is kept in tenant_licence.judged_at
   * (persistJudged) and read back with the stored answer, so it survives a restart: a clock that was set far forward
   * keeps a tenant closed until the next verified answer, which fails closed, never open.
   */
  private judgedAt(tenantId: string, now: number): number {
    const t = Math.max(now, this.seen.get(tenantId) ?? now);
    this.seen.set(tenantId, t);
    return t;
  }

  /** One check per tenant in flight: a caller during it waits for that answer. */
  private ask(tenantId: string, now: number): Promise<TenantModules> {
    let flight = this.inflight.get(tenantId);
    if (!flight) {
      flight = this.refresh(tenantId, now).finally(() => this.inflight.delete(tenantId));
      this.inflight.set(tenantId, flight);
    }
    return flight;
  }

  /**
   * A token of another product gets a signed answer about that product, which
   * the client refuses (payload.product). Modules outside `hotel.*` in a hotel
   * answer still grant nothing here (routes ask for hotel.* modules), but say
   * so once per change of what was seen.
   */
  private noteForeign(modules: string[]): void {
    const foreign = modules.filter((m) => !m.startsWith('hotel.')).sort().join(',');
    if (foreign !== '' && foreign !== this.foreignSeen) {
      this.log.error(`Admin Panel answered with modules outside hotel.* (${foreign.slice(0, 200)}): HUB_CENTRAL_ADMIN_TOKEN likely belongs to another product`);
    }
    if (foreign !== '') this.foreignSeen = foreign;
  }

  private async refresh(tenantId: string, now: number): Promise<TenantModules> {
    // The live installation (at most one, installation_one_live) is sent so the signed answer names it.
    const { rows } = await this.db.execute<{ client_id: string; installation_id: string | null }>(sql`
      SELECT t.client_id, i.installation_id FROM tenant t
        LEFT JOIN installation i ON i.tenant_id = t.id AND i.revoked_at IS NULL
       WHERE t.id = ${tenantId}`);
    if (rows.length === 0) {
      // A deleted tenant leaves nothing behind that could pin /health.
      this.outages.delete(tenantId);
      this.cache.delete(tenantId);
      this.seen.delete(tenantId);
      this.persisted.delete(tenantId);
      return NONE;
    }
    try {
      const a = await this.client.check(rows[0].client_id, rows[0].installation_id ?? undefined);
      if (this.refused) this.log.log('Admin Panel accepts the credential again');
      if (this.outages.has(tenantId)) this.log.log(`tenant ${tenantId}: Admin Panel answers again`);
      this.refused = null;
      this.outages.delete(tenantId);
      if (a.status === 'active') this.noteForeign(a.modules);
      const answer: TenantModules =
        a.status === 'active'
          ? { status: 'active', modules: [...a.modules], limits: { ...a.limits } }
          : a.status === 'expired'
            ? { status: 'expired', modules: await this.modulesBeforeExpiry(tenantId, now), limits: {} }
            : { status: a.status, modules: [], limits: {} };
      const holdsUntil = a.status === 'active' && a.holdsUntil !== null ? Date.parse(a.holdsUntil) : null;
      const fresh: Entry = { answer, answeredAt: Date.parse(a.issuedAt), receivedAt: now, holdsUntil, checkedAt: now };
      // When tenant_licence already has a newer answer (another hub process), that one is in force here too.
      // A verified answer proves the hub's clock is right (the kit checked it against the signed time), so judged_at starts
      // over: store() sets it in the same statement as the answer, so a failure cannot leave a future judged_at behind a
      // stored answer. Only when tenant_licence already has a newer answer (not written) is it a separate update.
      const wrote = await this.store(tenantId, fresh, now);
      const kept = wrote ? fresh : (newest(now, fresh, await this.stored(tenantId)) ?? fresh);
      // After a clock set back, the kept entry carries a receipt "from the future": the verified answer replaces it.
      const clockWasBack = (this.seen.get(tenantId) ?? now) > now;
      const inForce = clockWasBack ? kept : (newest(now, this.cache.get(tenantId), kept) ?? kept);
      this.cache.set(tenantId, { ...inForce, checkedAt: now, retryAt: undefined, heldUntil: undefined });
      this.seen.set(tenantId, now);
      if (wrote) this.persisted.set(tenantId, { value: now, at: this.uptime() });
      else await this.persistJudged(tenantId, now, null, true);
      return held(inForce, now);
    } catch (err) {
      if (!(err instanceof AdminPanelUnavailable)) throw err;
      if (err instanceof AdminPanelRefused) {
        if (this.refused?.code !== err.code || this.refused.httpStatus !== err.httpStatus) {
          this.log.error(
            `Admin Panel refused HUB_CENTRAL_ADMIN_TOKEN: HTTP ${err.httpStatus} code=${err.code}; tenant licences are not refreshed until the token is fixed`,
          );
        }
        this.refused = { httpStatus: err.httpStatus, code: err.code };
        // It answered, if only to refuse us: not an outage of this tenant.
        this.outages.delete(tenantId);
      } else {
        const kind: OutageKind =
          err instanceof HubNotConfigured
            ? 'not_configured'
            : err instanceof SignedAnswerRefused
              ? 'untrusted'
              : err instanceof SignedCheckUnsupported
                ? 'unsupported'
                : err instanceof CheckRejected
                  ? 'rejected'
                  : err instanceof AdminPanelThrottled
                    ? 'throttled'
                    : 'unreachable';
        this.outages.set(tenantId, { since: this.outages.get(tenantId)?.since ?? now, kind });
        this.log.warn(`tenant ${tenantId}: ${err.message}`);
      }
      // The newest answer known anywhere: this process's cache, or tenant_licence (another process may have stored a
      // newer one, e.g. a signed suspended, while this one held an older active answer).
      const last = newest(now, this.cache.get(tenantId), await this.stored(tenantId));
      const wait = err instanceof AdminPanelThrottled ? Math.max(LICENCE_CACHE_MS, err.retryAfterMs ?? 0) : null;
      const retryAt = wait === null ? undefined : now + wait + Math.floor(this.random() * THROTTLE_JITTER_MS);
      // After stored() above, so a judged time from before a restart counts: the hold below is judged at `at`, not at a clock set back.
      const at = this.judgedAt(tenantId, now);
      // heldUntil lives only in this process's cache: keep it when the newest answer is that same answer from the database.
      const cached = this.cache.get(tenantId);
      const lastHeldUntil = last && cached && cached.answeredAt === last.answeredAt ? (cached.heldUntil ?? last.heldUntil) : last?.heldUntil;
      const kept: Entry = {
        answer: last?.answer ?? null,
        answeredAt: last?.answeredAt ?? 0,
        receivedAt: last?.receivedAt ?? 0,
        holdsUntil: last?.holdsUntil ?? null,
        checkedAt: now,
        retryAt,
        heldUntil: throttleHold(last, lastHeldUntil, now, retryAt, at),
      };
      this.cache.set(tenantId, kept);
      await this.persistJudged(tenantId, at, kept);
      return held(kept, now, at);
    }
  }

  /**
   * The modules a signed `expired` keeps: those of the newest verified active (or already expired) answer known here
   * or in tenant_licence. Any other last answer (suspended, none, nothing) gives none: read access fails closed.
   */
  private async modulesBeforeExpiry(tenantId: string, now: number): Promise<string[]> {
    const last = newest(now, this.cache.get(tenantId), await this.stored(tenantId))?.answer;
    return last && (last.status === 'active' || last.status === 'expired') ? [...last.modules] : [];
  }

  /** Writes a verified answer unless tenant_licence has a newer one (same rule as newest()); true when written. */
  private async store(tenantId: string, e: Entry, now: number): Promise<boolean> {
    const a = e.answer!;
    const { rows } = await this.db.execute<{ tenant_id: string }>(sql`
      INSERT INTO tenant_licence (tenant_id, status, modules, limits, holds_until, answered_at, received_at, verified, judged_at)
      VALUES (${tenantId}, ${a.status}, ${JSON.stringify(a.modules)}::jsonb, ${JSON.stringify(a.limits)}::jsonb,
              ${e.holdsUntil === null ? null : new Date(e.holdsUntil).toISOString()}::timestamptz,
              ${new Date(e.answeredAt).toISOString()}::timestamptz, ${new Date(e.receivedAt).toISOString()}::timestamptz, true,
              ${new Date(now).toISOString()}::timestamptz)
      ON CONFLICT (tenant_id) DO UPDATE SET status = EXCLUDED.status, modules = EXCLUDED.modules, limits = EXCLUDED.limits,
        holds_until = EXCLUDED.holds_until, answered_at = EXCLUDED.answered_at, received_at = EXCLUDED.received_at, verified = true,
        judged_at = EXCLUDED.judged_at
      WHERE NOT tenant_licence.verified
         OR tenant_licence.answered_at < EXCLUDED.answered_at
         OR (tenant_licence.answered_at = EXCLUDED.answered_at AND tenant_licence.status = 'active' AND EXCLUDED.status <> 'active')
         OR tenant_licence.answered_at > ${new Date(now + MAX_CLOCK_SKEW_MS).toISOString()}::timestamptz
      RETURNING tenant_id`);
    return rows.length > 0;
  }

  /** The last verified answer kept in the database (a restart during an outage), or null. Unsigned rows from before 0009 are never read. */
  private async stored(tenantId: string): Promise<Entry | null> {
    // Epoch milliseconds as float8 (a JS number), so no timestamp text has to be parsed back.
    const { rows } = await this.db.execute<StoredRow>(sql`
      SELECT status, modules, limits,
             (extract(epoch FROM holds_until) * 1000)::float8 AS holds_until_ms,
             (extract(epoch FROM answered_at) * 1000)::float8 AS answered_at_ms,
             (extract(epoch FROM received_at) * 1000)::float8 AS received_at_ms,
             (extract(epoch FROM judged_at) * 1000)::float8 AS judged_at_ms
        FROM tenant_licence WHERE tenant_id = ${tenantId} AND verified`);
    const r = rows[0];
    if (!r) return null;
    // What an earlier process already judged: a restart must not judge below it (see judgedAt).
    if (r.judged_at_ms !== null) this.seen.set(tenantId, Math.max(this.seen.get(tenantId) ?? -Infinity, Number(r.judged_at_ms)));
    const answeredAt = Number(r.answered_at_ms);
    return {
      answer: { status: r.status, modules: r.modules, limits: r.limits },
      answeredAt,
      // Rows from before 0010 have answered_at on the hub's clock and no received_at.
      receivedAt: r.received_at_ms === null ? answeredAt : Number(r.received_at_ms),
      holdsUntil: r.holds_until_ms === null ? null : Number(r.holds_until_ms),
      checkedAt: 0,
    };
  }
}

/** Whether `next` replaces `old` as the answer in force (see the ordering rule above; the SQL in store() is the same). */
function supersedes(old: Entry | null | undefined, next: Entry, now: number): boolean {
  if (!old?.answer) return true;
  if (!next.answer) return false;
  if (old.answeredAt > now + MAX_CLOCK_SKEW_MS) return true;
  if (next.answeredAt !== old.answeredAt) return next.answeredAt > old.answeredAt;
  return old.answer.status === 'active' && next.answer.status !== 'active';
}

function newest(now: number, a: Entry | null | undefined, b: Entry | null | undefined): Entry | null {
  if (!b) return a ?? null;
  return supersedes(a, b, now) ? b : a!;
}

/**
 * What a kept entry grants at `now`. Suspended and none stay what they were. An active answer counts for
 * LICENCE_CACHE_MS after the hub received it, and after that only while its licence's own holdsUntil has not passed.
 * `latest` is the latest hub time already judged (default `now`): a clock set back below it never makes the answer
 * younger than it was at `latest`.
 */
export function held(entry: Entry, now: number, latest: number = now): TenantModules {
  const a = entry.answer;
  if (!a) return NONE;
  if (a.status !== 'active') return a;
  const at = Math.max(now, latest);
  // A hub clock set back before the receipt must not stretch the window (a negative age is not "fresh").
  if (now >= entry.receivedAt && at - entry.receivedAt < LICENCE_CACHE_MS) return a;
  // The 429 hold is only for an answer without dates; an answer with holdsUntil never holds past it.
  if (entry.holdsUntil === null && entry.heldUntil !== undefined && now >= entry.checkedAt && at < entry.heldUntil) return a;
  return entry.holdsUntil !== null && Math.max(at, entry.receivedAt) < entry.holdsUntil ? a : NONE;
}

/**
 * heldUntil for the entry kept after a failed check: only after a 429 (retryAt set), only for an active answer
 * without dates (one with holdsUntil holds by its own terms and never past them), only when it is held now or
 * stopped being held less than LICENCE_CACHE_MS ago (a long-gone answer is not revived), and never more than
 * MAX_THROTTLE_HOLD_MS after it was received. held() checks the "without dates" condition again: two guards on
 * purpose, each pinned by its own test in tenant-licence.hold.spec.ts. `at` is the latest hub time already judged
 * (default `now`): a clock set back below it, e.g. after a restart, must not make a long-gone answer look recent.
 */
export function throttleHold(
  last: Entry | null,
  lastHeldUntil: number | undefined,
  now: number,
  retryAt: number | undefined,
  at: number = now,
): number | undefined {
  if (retryAt === undefined || !last || last.answer?.status !== 'active' || last.holdsUntil !== null) return undefined;
  const heldEnd = Math.max(last.receivedAt + LICENCE_CACHE_MS, lastHeldUntil ?? 0);
  const stillHeld = held(last, now, at).status === 'active' || (at >= heldEnd && at - heldEnd < LICENCE_CACHE_MS);
  return stillHeld ? Math.min(retryAt, last.receivedAt + MAX_THROTTLE_HOLD_MS) : undefined;
}
