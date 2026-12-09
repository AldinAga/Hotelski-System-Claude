import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';

// shortcut: a copy of apps/hotel-api/src/db/migrate.ts (plan R6); a shared
// package waits for a third user. A fix in one needs the same fix in the other.
// Applies every not-yet-recorded .sql file in name order, each in its own
// transaction with its schema_migrations row (name and content hash); an
// applied file that was edited since stops the start with an error naming it.
// Files must not contain BEGIN/COMMIT nor CREATE INDEX CONCURRENTLY.

export const DEFAULT_MIGRATIONS_DIR = join(__dirname, 'migrations');

// Not hotel-api's key: the two migrators never share a database, but a distinct key costs nothing.
export const MIGRATION_LOCK_KEY = 7_301_101;

const logger = new Logger('Migrate');

/** sha256 (hex) of a migration's text with line endings normalised to LF. */
export function migrationHash(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n?/g, '\n')).digest('hex');
}

export async function migrate(pool: Pool, dir: string = DEFAULT_MIGRATIONS_DIR): Promise<string[]> {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const applied: string[] = [];
  const client = await pool.connect();
  try {
    await client.query('SET statement_timeout = 0');
    await client.query('SET lock_timeout = 0');
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await client.query(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           name text PRIMARY KEY,
           applied_at timestamptz NOT NULL DEFAULT now(),
           content_hash text
         )`,
      );
      const recorded = new Map<string, string | null>(
        (await client.query('SELECT name, content_hash FROM schema_migrations')).rows.map((r) => [r.name, r.content_hash]),
      );
      const texts = new Map(files.map((f) => [f, readFileSync(join(dir, f), 'utf8')]));

      for (const file of files) {
        if (!recorded.has(file)) continue;
        const hash = migrationHash(texts.get(file)!);
        if (recorded.get(file) !== hash) {
          throw new Error(
            `migration ${file} was edited after it was applied (recorded hash ${String(recorded.get(file)).slice(0, 12)}, file hash ${hash.slice(0, 12)}); ` +
              'restore the file and add a new migration instead',
          );
        }
      }

      for (const file of files) {
        if (recorded.has(file)) continue;
        try {
          await client.query('BEGIN');
          await client.query(texts.get(file)!);
          await client.query('INSERT INTO schema_migrations (name, content_hash) VALUES ($1, $2)', [file, migrationHash(texts.get(file)!)]);
          await client.query('COMMIT');
        } catch (err) {
          try {
            await client.query('ROLLBACK');
          } catch {
            /* the original error is what matters */
          }
          throw err;
        }
        applied.push(file);
        logger.log(`applied ${file}`);
      }
    } finally {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
      } catch {
        // The session-level lock dies with the connection; never mask the original error.
      }
    }
  } finally {
    try {
      await client.query('RESET statement_timeout');
      await client.query('RESET lock_timeout');
    } catch {
      /* a dead connection is dropped by the pool anyway */
    }
    client.release();
  }
  return applied;
}
