import type { FrontDesk } from './front-desk';

// A fingerprint of the whole database: for every table the row count and a hash of every row's text, so an
// UPDATE shows as well as an INSERT or DELETE (a count alone would miss it).
//
// Left out on purpose, because a read legitimately touches them:
//  - user_session: every request renews the session's expiry (sessions.service.ts);
//  - login_attempt: sign-in throttling;
//  - installation_licence: the licence memory (highest clock seen) is saved after an evaluation;
//  - schema_migrations: not data.
export const FINGERPRINT_SKIPS = ['schema_migrations', 'user_session', 'login_attempt', 'installation_licence'] as const;

export type Fingerprint = Record<string, string>;

export async function fingerprint(fd: FrontDesk): Promise<Fingerprint> {
  const tables = await fd.sql<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT (tablename = ANY($1::text[])) ORDER BY tablename`,
    [[...FINGERPRINT_SKIPS]],
  );
  const out: Fingerprint = {};
  for (const { tablename } of tables) {
    // The name comes from pg_tables, not from a request.
    const [row] = await fd.sql<{ n: number; h: string }>(
      `SELECT count(*)::int AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM "public"."${tablename}" t`,
    );
    out[tablename] = `${row.n} rows, ${row.h}`;
  }
  return out;
}

/** The tables whose rows differ between two fingerprints (empty: nothing was written). */
export function changedTables(before: Fingerprint, after: Fingerprint): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((t) => before[t] !== after[t]).sort();
}
