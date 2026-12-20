import { Pool } from 'pg';
import { migrate } from '../src/db/migrate';
import { poolConfig } from '../src/db/pool';

// Hub test databases live on the same test Postgres as hotel-api's
// (DATABASE_URL of the CI job), under their own names: hotel_hub_test_N and
// hotel_hub_scratch_*, so the hub and hotel-api never migrate into one database.
// The same HOTEL_TEST_DB_PREFIX applies, so the CI step that drops a run's
// databases by prefix drops these too.

export interface TestDb {
  pool: Pool;
  truncate(): Promise<void>;
  close(): Promise<void>;
}

export function urlFor(database: string): string {
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error('DATABASE_URL is not set');
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}

/** Same rule as apps/hotel-api/test/db.ts: a GitHub run without the prefix stops here. */
export function testDbName(base: string): string {
  const prefix = process.env.HOTEL_TEST_DB_PREFIX ?? '';
  if (process.env.GITHUB_ACTIONS === 'true' && prefix === '') {
    throw new Error('HOTEL_TEST_DB_PREFIX did not reach the specs (check passThroughEnv in turbo.json)');
  }
  return `${prefix}${base}`;
}

function quoteIdent(name: string): string {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`unsafe database name: ${name}`);
  return `"${name}"`;
}

export async function ensureDatabase(name: string, fresh = false): Promise<void> {
  const admin = new Pool({ connectionString: urlFor('postgres') });
  try {
    if (fresh) await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${quoteIdent(name)}`);
  } finally {
    await admin.end();
  }
}

/** An empty database of its own, not migrated (the migrator spec). */
export async function createScratchPool(name: string): Promise<Pool> {
  const prefixed = testDbName(`hotel_hub_scratch_${name}`);
  await ensureDatabase(prefixed, true);
  return new Pool(poolConfig(urlFor(prefixed)));
}

/** One migrated database per Jest worker. */
export async function createTestDb(): Promise<TestDb> {
  const name = testDbName(`hotel_hub_test_${process.env.JEST_WORKER_ID ?? '1'}`);
  await ensureDatabase(name);
  const pool = new Pool(poolConfig(urlFor(name)));
  await migrate(pool);
  return {
    pool,
    async truncate() {
      const { rows } = await pool.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
      );
      if (rows.length === 0) return;
      await pool.query(`TRUNCATE ${rows.map((r) => `"public"."${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
    },
    close: () => pool.end(),
  };
}
