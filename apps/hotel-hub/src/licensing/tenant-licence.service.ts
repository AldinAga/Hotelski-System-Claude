import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../db/tokens';
import { AdminPanelRefused, AdminPanelUnavailable, CentralAdminClient, type Limits } from './central-admin.client';

// What a tenant may use, from the Admin Panel (plan R5). Answers are kept
// LICENCE_CACHE_MS per tenant; a failed check is kept as long too, so a down
// Admin Panel costs one timeout per tenant per 5 minutes, not one per request.
// While it does not answer, the last answer holds for LICENCE_STALE_MS, then
// the tenant is `none`. `expired` counts as `suspended` (preflight N23).
//
// A 401/403 (our token refused) is held the same way, so tenants do not pay for
// our configuration mistake for the first 24 h, but it is not an outage: it is
// logged once at error level with the Admin Panel's code, and /health shows it
// until an answer comes back.

export const LICENCE_CACHE_MS = 5 * 60_000;
export const LICENCE_STALE_MS = 24 * 60 * 60_000;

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
  /** Last attempt, answered or not. */
  checkedAt: number;
}

@Injectable()
export class TenantLicenceService {
  private readonly log = new Logger(TenantLicenceService.name);
  private readonly cache = new Map<string, Entry>();
  private refused: CredentialRefusal | null = null;
  /** The last non-hotel.* module list logged, so it is logged once per change. */
  private foreignSeen = '';
  /** The clock; the e2e spec moves it. */
  now: () => number = Date.now;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly client: CentralAdminClient,
  ) {}

  /** Non-null while the Admin Panel refuses our credential (last check was a 401/403). */
  credentialRefusal(): CredentialRefusal | null {
    return this.refused;
  }

  async modules(tenantId: string): Promise<TenantModules> {
    const now = this.now();
    const entry = this.cache.get(tenantId);
    if (!entry || now - entry.checkedAt >= LICENCE_CACHE_MS) return this.refresh(tenantId, entry, now);
    return this.held(entry, now);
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

  private held(entry: Entry, now: number): TenantModules {
    return entry.answer && now - entry.answeredAt < LICENCE_STALE_MS ? entry.answer : NONE;
  }

  private async refresh(tenantId: string, entry: Entry | undefined, now: number): Promise<TenantModules> {
    const { rows } = await this.db.execute<{ client_id: string }>(sql`SELECT client_id FROM tenant WHERE id = ${tenantId}`);
    if (rows.length === 0) return NONE;
    try {
      const a = await this.client.check(rows[0].client_id);
      if (this.refused) this.log.log('Admin Panel accepts the credential again');
      this.refused = null;
      // MUTATION CHECK: modules of another product are not noticed.
      void this.noteForeign;
      const answer: TenantModules =
        a.status === 'active'
          ? { status: 'active', modules: [...a.modules], limits: { ...a.limits } }
          : { status: a.status === 'none' ? 'none' : 'suspended', modules: [], limits: {} };
      this.cache.set(tenantId, { answer, answeredAt: now, checkedAt: now });
      return answer;
    } catch (err) {
      if (!(err instanceof AdminPanelUnavailable)) throw err;
      if (err instanceof AdminPanelRefused) {
        if (this.refused?.code !== err.code || this.refused.httpStatus !== err.httpStatus) {
          this.log.error(
            `Admin Panel refused HUB_CENTRAL_ADMIN_TOKEN: HTTP ${err.httpStatus} code=${err.code}; tenant licences are not refreshed until the token is fixed`,
          );
        }
        this.refused = { httpStatus: err.httpStatus, code: err.code };
      } else {
        this.log.warn(`tenant ${tenantId}: ${err.message}`);
      }
      const kept: Entry = { answer: entry?.answer ?? null, answeredAt: entry?.answeredAt ?? 0, checkedAt: now };
      this.cache.set(tenantId, kept);
      return this.held(kept, now);
    }
  }
}
