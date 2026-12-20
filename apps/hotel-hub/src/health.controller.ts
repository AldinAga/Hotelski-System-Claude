import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from './db/tokens';
import { type CredentialRefusal, TenantLicenceService } from './licensing/tenant-licence.service';

/** How long /health waits for the database; the compose healthcheck gives the request 3 s. */
export const HEALTH_DB_TIMEOUT_MS = 2_000;

export interface HealthAnswer {
  status: 'ok';
  /**
   * While the Admin Panel refuses HUB_CENTRAL_ADMIN_TOKEN (last licence check was a 401/403), or while it does not
   * answer at all. Either is a warning only: tenants keep their last answer by its own terms.
   */
  adminPanel?: ({ credential: 'refused' } & CredentialRefusal) | { reachable: false; since: string; hours: number; message: string };
}

// Answers without a tenant or a credential, but not without the database. A
// refused Admin Panel credential, or an Admin Panel that does not answer,
// stays 200 (sites keep serving on held licences) and is named in the body;
// /health never calls the Admin Panel.
@Controller('health')
export class HealthController {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly licence: TenantLicenceService,
  ) {}

  @Get()
  async check(): Promise<HealthAnswer> {
    let timer: NodeJS.Timeout | undefined;
    const ping = this.pool.query('SELECT 1');
    // If the timer wins, the query may still finish later; nobody awaits it.
    ping.catch(() => undefined);
    try {
      await Promise.race([
        ping,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('database did not answer')), HEALTH_DB_TIMEOUT_MS);
        }),
      ]);
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable', reason: 'database_unreachable' });
    } finally {
      clearTimeout(timer);
    }
    const refused = this.licence.credentialRefusal();
    if (refused) return { status: 'ok', adminPanel: { credential: 'refused', ...refused } };
    const outage = this.licence.adminPanelOutage();
    if (outage) {
      return {
        status: 'ok',
        adminPanel: { reachable: false, ...outage, message: `Centralni admin nije dostupan ${outage.hours} h.` },
      };
    }
    return { status: 'ok' };
  }
}
