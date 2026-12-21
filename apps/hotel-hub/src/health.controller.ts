import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from './db/tokens';
import { type CredentialRefusal, type OutageKind, TenantLicenceService } from './licensing/tenant-licence.service';

/** The /health warning per kind of outage; tenants keep their last verified answer in every case. */
export const OUTAGE_MESSAGE: Record<OutageKind, (hours: number) => string> = {
  not_configured: (h) =>
    `Provera licence na hubu nije podešena ${h} h: HUB_ROOT_KEYSET, HUB_CENTRAL_ADMIN_URL ili HUB_CENTRAL_ADMIN_TOKEN nedostaje ili nije ispravan (razlog je u logu).`,
  unreachable: (h) => `Centralni admin nije dostupan ${h} h.`,
  rejected: (h) => `Centralni admin odbija zahtev provere kao neispravan (422) ${h} h; proverite client_id tenanta (razlog je u logu).`,
  untrusted: (h) => `Potpis odgovora Centralnog admina nije prihvaćen ${h} h (proverite sat servera i HUB_ROOT_KEYSET).`,
  unsupported: (h) => `Centralni admin ne podržava potpisanu proveru ${h} h; ažurirajte Admin Panel.`,
  throttled: (h) => `Centralni admin ograničava broj provera (429) ${h} h; tenanti zadržavaju poslednje provereno stanje.`,
};

/** How long /health waits for the database; the compose healthcheck gives the request 3 s. */
export const HEALTH_DB_TIMEOUT_MS = 2_000;

export interface HealthAnswer {
  status: 'ok';
  /** While the Admin Panel does not answer for some tenant: a warning only, tenants keep their last answer by its own terms. */
  adminPanel?: { reachable: false; since: string; hours: number; message: string } | ({ credential: 'refused' } & CredentialRefusal);
}

// Answers without a tenant or a credential, but not without the database. An
// Admin Panel that does not answer stays 200 (sites keep serving on held
// licences) and is named in the body. 503 while the Admin Panel refuses
// HUB_CENTRAL_ADMIN_TOKEN (401/403), and while tenants exist but none has a
// verified answer (TenantLicenceService.neverVerified): both are configuration
// faults the compose healthcheck must see, but only after STARTUP_GRACE_MS, so a
// deploy waiting for healthy finishes. /health never calls the Admin Panel; the
// service's own probe checks one tenant at start and every 5 minutes while none is
// verified, so the 503 clears without traffic once the fault is fixed.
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
    // A refused token, or a hub that has tenants but never got one verified answer, is a configuration fault the
    // compose healthcheck must see: 503. Tenants still keep their last verified answer.
    const refused = this.licence.credentialRefusal();
    if (refused) {
      const body = { credential: 'refused' as const, ...refused };
      // In the startup grace the startup probe may already have seen it: named, but 200, so the deploy finishes.
      if (this.licence.inStartupGrace()) return { status: 'ok', adminPanel: body };
      throw new ServiceUnavailableException({ status: 'unavailable', reason: 'credential_refused', adminPanel: body });
    }
    const outage = await this.licence.adminPanelOutage();
    const reported = outage
      ? { reachable: false as const, since: outage.since, hours: outage.hours, message: OUTAGE_MESSAGE[outage.kind](outage.hours) }
      : undefined;
    if (await this.licence.neverVerified()) {
      throw new ServiceUnavailableException({ status: 'unavailable', reason: 'licence_never_verified', ...(reported ? { adminPanel: reported } : {}) });
    }
    return reported ? { status: 'ok', adminPanel: reported } : { status: 'ok' };
  }
}
