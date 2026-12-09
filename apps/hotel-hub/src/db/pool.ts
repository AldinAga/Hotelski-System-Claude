import { Logger } from '@nestjs/common';
import { Pool, type PoolConfig } from 'pg';

const logger = new Logger('Pool');

/** Same limits as hotel-api (apps/hotel-api/src/db/pool.ts). */
export const CONNECTION_TIMEOUT_MS = 10_000;
export const STATEMENT_TIMEOUT_MS = 60_000;
export const LOCK_TIMEOUT_MS = 30_000;

export function poolConfig(connectionString: string, extra: PoolConfig = {}): PoolConfig {
  return {
    connectionString,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    lock_timeout: LOCK_TIMEOUT_MS,
    ...extra,
  };
}

/**
 * The hub's own database. Only HUB_DATABASE_URL, never DATABASE_URL: hub-api
 * reads the same hotel.env as hotel-api, where DATABASE_URL is the
 * installation's database, and the hub must never migrate into it (spec §3).
 */
export function createPool(connectionString: string | undefined = process.env.HUB_DATABASE_URL): Pool {
  if (!connectionString) {
    throw new Error('HUB_DATABASE_URL is not set');
  }
  const pool = new Pool(poolConfig(connectionString));
  // An idle client whose connection drops emits 'error'; without a listener the process would die.
  pool.on('error', (err) => logger.error(`idle database client failed: ${err.message}`));
  return pool;
}
