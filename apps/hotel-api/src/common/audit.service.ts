import { Injectable } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '../db/schema';
import { requestContext } from './request-context';

// Anything with .insert: the Drizzle database or a transaction opened from it.
export type AuditExecutor = Pick<NodePgDatabase<typeof schema>, 'insert'>;

export interface AuditEntry {
  propertyId: string | null;
  actorUserId: string | null;
  action: string;
  entity: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
}

@Injectable()
export class AuditService {
  // Always called with the caller's transaction so the audit row commits or
  // rolls back together with the change it describes.
  // A change made through an automation key is marked with via 'mcp' and the key's 8-character prefix (never the key
  // or its hash), read from the request it runs in, so no caller passes it.
  async record(tx: AuditExecutor, e: AuditEntry): Promise<void> {
    const key = requestContext.getStore()?.apiKey;
    await tx.insert(schema.auditLog).values({
      via: key ? 'mcp' : null,
      apiKeyPrefix: key?.keyPrefix ?? null,
      propertyId: e.propertyId,
      actorUserId: e.actorUserId,
      action: e.action,
      entity: e.entity,
      entityId: e.entityId,
      before: e.before ?? null,
      after: e.after ?? null,
    });
  }
}
