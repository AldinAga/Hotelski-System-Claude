import { and, eq, isNull, sql } from 'drizzle-orm';
import { mcpApiKey } from '../db/schema';
import type { Db } from '../db/tokens';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Revokes every active automation key of the user, in the caller's transaction. Called wherever the user's
 * sessions are ended wholesale, so a key does not outlive the access it was made under (and re-activating or
 * re-promoting the user does not bring it back). Keys already revoked keep their original revoked_at.
 */
export async function revokeMcpKeysOf(tx: Tx, userId: string): Promise<void> {
  await tx
    .update(mcpApiKey)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(mcpApiKey.userId, userId), isNull(mcpApiKey.revokedAt)));
}
