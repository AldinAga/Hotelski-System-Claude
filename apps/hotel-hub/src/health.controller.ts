import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from './db/tokens';

/** How long /health waits for the database; the compose healthcheck gives the request 3 s. */
export const HEALTH_DB_TIMEOUT_MS = 2_000;

// Answers without a tenant or a credential, but not without the database.
@Controller('health')
export class HealthController {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  @Get()
  async check(): Promise<{ status: 'ok' }> {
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
    return { status: 'ok' };
  }
}
