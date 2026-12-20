import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

export const PG_POOL = Symbol('PG_POOL');
export const DB = Symbol('DB');
/** The hub has no Drizzle schema: queries are SQL through tx.execute(sql`…`). */
export type Db = NodePgDatabase;
/** A transaction opened with Db.transaction. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
