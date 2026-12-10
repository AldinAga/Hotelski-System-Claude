import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../db/tokens';
import { AdminPanelUnavailable, CentralAdminClient } from './central-admin.client';

// What a tenant may use, from the Admin Panel (plan R5). Answers are kept
// LICENCE_CACHE_MS per tenant; a failed check is kept as long too, so a down
// Admin Panel costs one timeout per tenant per 5 minutes, not one per request.
// While it does not answer, the last answer holds for LICENCE_STALE_MS, then
// the tenant is `none`. `expired` counts as `suspended` (preflight N23).

export const LICENCE_CACHE_MS = 5 * 60_000;
export const LICENCE_STALE_MS = 24 * 60 * 60_000;

export interface TenantModules {
  status: 'active' | 'suspended' | 'none';
  modules: string[];
}

const NONE: TenantModules = Object.freeze({ status: 'none', modules: [] }) as TenantModules;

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
  /** The clock; the e2e spec moves it. */
  now: () => number = Date.now;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly client: CentralAdminClient,
  ) {}

  async modules(tenantId: string): Promise<TenantModules> {
    const now = this.now();
    const entry = this.cache.get(tenantId);
    if (!entry || now - entry.checkedAt >= LICENCE_CACHE_MS) return this.refresh(tenantId, entry, now);
    return this.held(entry, now);
  }

  private held(entry: Entry, now: number): TenantModules {
    return entry.answer && now - entry.answeredAt < LICENCE_STALE_MS ? entry.answer : NONE;
  }

  private async refresh(tenantId: string, entry: Entry | undefined, now: number): Promise<TenantModules> {
    const { rows } = await this.db.execute<{ client_id: string }>(sql`SELECT client_id FROM tenant WHERE id = ${tenantId}`);
    if (rows.length === 0) return NONE;
    try {
      const a = await this.client.check(rows[0].client_id);
      const answer: TenantModules =
        a.status === 'active' ? { status: 'active', modules: [...a.modules] } : { status: a.status === 'none' ? 'none' : 'suspended', modules: [] };
      this.cache.set(tenantId, { answer, answeredAt: now, checkedAt: now });
      return answer;
    } catch (err) {
      if (!(err instanceof AdminPanelUnavailable)) throw err;
      this.log.warn(`tenant ${tenantId}: ${err.message}`);
      const kept: Entry = { answer: entry?.answer ?? null, answeredAt: entry?.answeredAt ?? 0, checkedAt: now };
      this.cache.set(tenantId, kept);
      return this.held(kept, now);
    }
  }
}
