import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../db/tokens';
import { AdminPanelRefused, AdminPanelRejected, AdminPanelThrottled, AdminPanelUnavailable, CentralAdminClient, type Limits } from './central-admin.client';

// What a tenant may use, from the Admin Panel (plan R5). Answers are kept
// LICENCE_CACHE_MS per tenant; a failed check is kept as long too, so a down
// Admin Panel costs one timeout per tenant per 5 minutes, not one per request.
// `expired` counts as `suspended` (preflight N23).
//
// While the Admin Panel does not answer (down, timeout, 401/403), the tenant's
// last answer keeps counting by its own terms (orchestrator ruling, lic1b): an
// active answer until its holdsUntil (graceUntil, else currentPeriodEnd), never
// longer; an active answer without those dates only for LICENCE_CACHE_MS. There
// is no global cut-off any more: an outage alone closes no tenant whose licence
// still runs. A tenant with no known answer is `none`. The last answer is kept
// in tenant_licence too, so a hub restarted during an outage still knows it.
//
// The answer is trusted as the Admin Panel's (HTTP with the hub's
// hosted_service token); it is not a signed licence. The signed licence the
// installation sends at pairing only proves who the tenant is.
//
// A 401/403 (our token refused) is logged once at error level with the Admin
// Panel's code, and /health shows it until an answer comes back; the last answer
// keeps its terms as in an outage. Only a network failure, a timeout, a 5xx, a
// 429 and a 200 `error` are an outage: /health shows since when (status stays
// 200). A 429 also backs off that tenant alone for 5 min plus a random 0-60 s.
// Any other 4xx (404 deleted client, 422) or an unreadable 200 is no outage and
// holds nothing: the tenant is `none` until the next answer, also in tenant_licence.
// The table: docs/contracts/admin-panel.md, "Faza 3: hotel-hub pita za module tenanta".

export const LICENCE_CACHE_MS = 5 * 60_000;

export interface TenantModules {
  status: 'active' | 'suspended' | 'none';
  modules: string[];
  /** A number caps, null is unlimited, an absent key is forbidden. Empty unless active. */
  limits: Limits;
}

/** The last 401/403 from the Admin Panel, until an answer comes back. */
export interface CredentialRefusal {
  httpStatus: number;
  code: string;
}

const NONE: TenantModules = Object.freeze({ status: 'none', modules: [], limits: {} }) as TenantModules;

interface Entry {
  /** Last answer the Admin Panel gave, and when. */
  answer: TenantModules | null;
  answeredAt: number;
  /** ms epoch until which an active answer holds by its own terms; null: only the cache window. */
  holdsUntil: number | null;
  /** Last attempt, answered or not. */
  checkedAt: number;
  /** After a 429: the next attempt for this tenant (5 min plus jitter); otherwise checkedAt + LICENCE_CACHE_MS. */
  retryAt?: number;
}

/** The most a 429 backoff adds to LICENCE_CACHE_MS, drawn per tenant so throttled tenants do not retry together. */
export const THROTTLE_JITTER_MS = 60_000;

// A type alias, not an interface: drizzle's execute<T> needs T assignable to Record<string, unknown>.
type StoredRow = {
  status: TenantModules['status'];
  modules: string[];
  limits: Limits;
  holds_until_ms: number | null;
  answered_at_ms: number;
};

@Injectable()
export class TenantLicenceService {
  private readonly log = new Logger(TenantLicenceService.name);
  private readonly cache = new Map<string, Entry>();
  private refused: CredentialRefusal | null = null;
  /** When the current outage began (first failed check after an answer); null while the Admin Panel answers. */
  private unreachable: number | null = null;
  /** The last non-hotel.* module list logged, so it is logged once per change. */
  private foreignSeen = '';
  /** The clock; the e2e spec moves it. */
  now: () => number = Date.now;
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

  /** Since when (ISO) and for how many whole hours the Admin Panel has not answered; null while it answers. */
  adminPanelOutage(): { since: string; hours: number } | null {
    if (this.unreachable === null) return null;
    return { since: new Date(this.unreachable).toISOString(), hours: Math.floor((this.now() - this.unreachable) / 3_600_000) };
  }

  async modules(tenantId: string): Promise<TenantModules> {
    const now = this.now();
    const entry = this.cache.get(tenantId);
    if (!entry || now >= (entry.retryAt ?? entry.checkedAt + LICENCE_CACHE_MS)) return this.refresh(tenantId, entry, now);
    return held(entry, now);
  }

  /**
   * A token of another product is not refused by /v1/licenses/check: the product
   * comes from the token, so the answer is about that product. Modules outside
   * `hotel.*` give it away; they grant nothing here (routes ask for hotel.*
   * modules), but say so once per change of what was seen.
   */
  private noteForeign(modules: string[]): void {
    const foreign = modules.filter((m) => !m.startsWith('hotel.')).sort().join(',');
    if (foreign !== '' && foreign !== this.foreignSeen) {
      this.log.error(`Admin Panel answered with modules outside hotel.* (${foreign.slice(0, 200)}): HUB_CENTRAL_ADMIN_TOKEN likely belongs to another product`);
    }
    if (foreign !== '') this.foreignSeen = foreign;
  }

  private async refresh(tenantId: string, entry: Entry | undefined, now: number): Promise<TenantModules> {
    const { rows } = await this.db.execute<{ client_id: string }>(sql`SELECT client_id FROM tenant WHERE id = ${tenantId}`);
    if (rows.length === 0) return NONE;
    try {
      const a = await this.client.check(rows[0].client_id);
      if (this.refused) this.log.log('Admin Panel accepts the credential again');
      if (this.unreachable !== null) this.log.log('Admin Panel answers again');
      this.refused = null;
      this.unreachable = null;
      if (a.status === 'active') this.noteForeign(a.modules);
      const answer: TenantModules =
        a.status === 'active'
          ? { status: 'active', modules: [...a.modules], limits: { ...a.limits } }
          : { status: a.status === 'none' ? 'none' : 'suspended', modules: [], limits: {} };
      const holdsUntil = a.status === 'active' && a.holdsUntil !== null ? Date.parse(a.holdsUntil) : null;
      const fresh: Entry = { answer, answeredAt: now, holdsUntil, checkedAt: now };
      this.remember(tenantId, fresh);
      await this.store(tenantId, fresh);
      return answer;
    } catch (err) {
      if (err instanceof AdminPanelRejected) {
        // It answered, just not with a licence (404 deleted client, 422, unreadable): closed, and kept so, also
        // in tenant_licence, so a later outage or restart cannot fall back to an older active answer.
        this.unreachable = null;
        this.log.warn(`tenant ${tenantId}: ${err.message}; closed until the next answer`);
        const closed: Entry = { answer: NONE, answeredAt: now, holdsUntil: null, checkedAt: now };
        this.remember(tenantId, closed);
        await this.store(tenantId, closed);
        return NONE;
      }
      if (!(err instanceof AdminPanelUnavailable)) throw err;
      if (err instanceof AdminPanelRefused) {
        if (this.refused?.code !== err.code || this.refused.httpStatus !== err.httpStatus) {
          this.log.error(
            `Admin Panel refused HUB_CENTRAL_ADMIN_TOKEN: HTTP ${err.httpStatus} code=${err.code}; tenant licences are not refreshed until the token is fixed`,
          );
        }
        this.refused = { httpStatus: err.httpStatus, code: err.code };
        // It answered, if only to refuse us: not an outage.
        this.unreachable = null;
      } else {
        if (this.unreachable === null) this.unreachable = now;
        this.log.warn(`tenant ${tenantId}: ${err.message}`);
      }
      const last = entry ?? (await this.stored(tenantId));
      const kept: Entry = {
        answer: last?.answer ?? null,
        answeredAt: last?.answeredAt ?? 0,
        holdsUntil: last?.holdsUntil ?? null,
        checkedAt: now,
        // 429: back off this tenant only, 5 min plus up to THROTTLE_JITTER_MS so throttled tenants spread out.
        ...(err instanceof AdminPanelThrottled ? { retryAt: now + LICENCE_CACHE_MS + Math.floor(this.random() * THROTTLE_JITTER_MS) } : {}),
      };
      this.remember(tenantId, kept);
      return held(kept, now);
    }
  }

  /** A slower check that started earlier does not replace what a later one already found (tenant_licence: store()). */
  private remember(tenantId: string, e: Entry): void {
    const current = this.cache.get(tenantId);
    if (!current || current.checkedAt <= e.checkedAt) this.cache.set(tenantId, e);
  }

  private async store(tenantId: string, e: Entry): Promise<void> {
    const a = e.answer!;
    await this.db.execute(sql`
      INSERT INTO tenant_licence (tenant_id, status, modules, limits, holds_until, answered_at)
      VALUES (${tenantId}, ${a.status}, ${JSON.stringify(a.modules)}::jsonb, ${JSON.stringify(a.limits)}::jsonb,
              ${e.holdsUntil === null ? null : new Date(e.holdsUntil).toISOString()}::timestamptz, ${new Date(e.answeredAt).toISOString()}::timestamptz)
      ON CONFLICT (tenant_id) DO UPDATE SET status = EXCLUDED.status, modules = EXCLUDED.modules, limits = EXCLUDED.limits,
        holds_until = EXCLUDED.holds_until, answered_at = EXCLUDED.answered_at
      WHERE tenant_licence.answered_at <= EXCLUDED.answered_at`);
  }

  /** The last answer kept in the database (a restart during an outage), or null. */
  private async stored(tenantId: string): Promise<Entry | null> {
    // Epoch milliseconds as float8 (a JS number), so no timestamp text has to be parsed back.
    const { rows } = await this.db.execute<StoredRow>(sql`
      SELECT status, modules, limits,
             (extract(epoch FROM holds_until) * 1000)::float8 AS holds_until_ms,
             (extract(epoch FROM answered_at) * 1000)::float8 AS answered_at_ms
        FROM tenant_licence WHERE tenant_id = ${tenantId}`);
    const r = rows[0];
    if (!r) return null;
    return {
      answer: { status: r.status, modules: r.modules, limits: r.limits },
      answeredAt: Number(r.answered_at_ms),
      holdsUntil: r.holds_until_ms === null ? null : Number(r.holds_until_ms),
      checkedAt: 0,
    };
  }
}

/**
 * What a kept entry grants at `now`. Suspended and none stay what they were. An active answer counts inside the
 * cache window, and after it only while its licence's own holdsUntil has not passed.
 */
function held(entry: Entry, now: number): TenantModules {
  const a = entry.answer;
  if (!a) return NONE;
  if (a.status !== 'active') return a;
  if (now - entry.answeredAt < LICENCE_CACHE_MS) return a;
  return entry.holdsUntil !== null && now < entry.holdsUntil ? a : NONE;
}
