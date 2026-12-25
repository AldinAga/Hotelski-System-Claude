import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { asBody, isUuid, requireOneOf, requireText, validationFailed } from '../common/input';
import { appUser, MCP_KEY_SCOPES, mcpApiKey, property, userSession, type McpKeyScope } from '../db/schema';
import { DB, type Db } from '../db/tokens';
import type { AuthUser } from './sessions.service';

export const MCP_KEY_PREFIX = 'mk_';
export const MCP_KEY_DEFAULT_DAYS = 90;
export const MCP_KEY_MAX_DAYS = 365;
const DAY_MS = 86_400_000;
// last_used_at is written at most this often per key, so a busy client does not write the row on every call.
const LAST_USED_REFRESH_MS = 60_000;
/** mk_ and 32 random bytes as base64url. */
const KEY = /^mk_[A-Za-z0-9_-]{43}$/;

/** The same digest at creation and at use; the key has 256 random bits, so no salt. Hex, as the column checks. */
export const hashMcpKey = (key: string): string => createHash('sha256').update(key).digest('hex');

/** What the owner sees in the list: never the key, never its hash. */
export interface McpKeyView {
  id: string;
  name: string;
  /** The 8 characters after mk_, to tell keys apart. */
  keyPrefix: string;
  scope: McpKeyScope;
  /** The owner who made the key; it acts as that user. */
  userId: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

/** The answer of POST /mcp-keys: the only time the full key leaves the server. */
export interface CreatedMcpKey extends McpKeyView {
  key: string;
}

/** Who a valid key acts as. The user, its role and the property come from stored rows, never from the request. */
export interface McpKeyPrincipal {
  keyId: string;
  scope: McpKeyScope;
  /** The 8 characters after mk_: what the audit trail records of the key. */
  keyPrefix: string;
  user: AuthUser;
}

type Row = typeof mcpApiKey.$inferSelect;

function view(row: Row): McpKeyView {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    scope: row.scope,
    userId: row.userId,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function notFound(): DomainError {
  return new DomainError('mcp_key_not_found', 'Ključ za automatizaciju ne postoji.', 404);
}

/** Absent: 90 days. A number is rounded down and held to 1..365; anything else is 422. */
export function expiryDays(value: unknown): number {
  if (value === undefined || value === null) return MCP_KEY_DEFAULT_DAYS;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw validationFailed('expiresInDays');
  return Math.min(Math.max(Math.floor(value), 1), MCP_KEY_MAX_DAYS);
}

/**
 * Automation keys (MCP) of the owner. Managed only through a signed-in owner's session (McpKeysController is
 * @Roles('owner') and @RejectApiKey); every query is scoped by the actor's property, which AuthGuard took from
 * the session's user row. A key is exactly as strong as its owner at the moment of the call: a deactivated or
 * demoted owner switches it off (authenticate).
 */
@Injectable()
export class McpKeysService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  async create(actor: AuthUser, body: unknown): Promise<CreatedMcpKey> {
    const b = asBody(body);
    const name = requireText(b, 'name', 100);
    const scope = requireOneOf(b, 'scope', MCP_KEY_SCOPES);
    const days = expiryDays(b.expiresInDays);
    const key = MCP_KEY_PREFIX + randomBytes(32).toString('base64url');
    const now = this.clock();
    return this.db.transaction(async (tx) => {
      // The user row first, FOR UPDATE: resetting TOTP and deactivating delete the sessions and revoke the keys under
      // the same lock, so a session stolen during such a reset cannot leave a live key behind. Then, under the lock,
      // the session AuthGuard accepted must still exist and the user must still be an active owner.
      const [owner] = await tx
        .select({ active: appUser.active, role: appUser.role })
        .from(appUser)
        .where(and(eq(appUser.id, actor.id), eq(appUser.propertyId, actor.propertyId)))
        .for('update');
      const [session] = isUuid(actor.sessionId)
        ? await tx
            .select({ id: userSession.id })
            .from(userSession)
            .where(
              and(
                eq(userSession.id, actor.sessionId),
                eq(userSession.userId, actor.id),
                gt(userSession.expiresAt, now),
                gt(userSession.absoluteExpiresAt, now),
              ),
            )
        : [];
      if (!owner || !owner.active || owner.role !== 'owner' || !session) {
        throw new DomainError('session_required', 'Prijavite se da biste nastavili.', 401);
      }
      const [row] = await tx
        .insert(mcpApiKey)
        .values({
          propertyId: actor.propertyId,
          userId: actor.id,
          name,
          keyPrefix: key.slice(MCP_KEY_PREFIX.length, MCP_KEY_PREFIX.length + 8),
          keyHash: hashMcpKey(key),
          scope,
          expiresAt: new Date(now.getTime() + days * DAY_MS),
          createdAt: now,
        })
        .returning();
      const created = view(row);
      // Never the key or its hash: the prefix is what the list shows anyway.
      await this.audit.record(tx, {
        propertyId: actor.propertyId,
        actorUserId: actor.id,
        action: 'mcp_key.create',
        entity: 'mcp_api_key',
        entityId: row.id,
        after: { name, keyPrefix: created.keyPrefix, scope, expiresAt: created.expiresAt },
      });
      return { ...created, key };
    });
  }

  async list(actor: AuthUser): Promise<McpKeyView[]> {
    const rows = await this.db
      .select()
      .from(mcpApiKey)
      .where(eq(mcpApiKey.propertyId, actor.propertyId))
      .orderBy(desc(mcpApiKey.createdAt), mcpApiKey.id);
    return rows.map(view);
  }

  /** Sets revoked_at once; revoking a revoked key answers the same view and records nothing new. Another property's key is 404. */
  async revoke(actor: AuthUser, id: string): Promise<McpKeyView> {
    if (!isUuid(id)) throw notFound();
    const now = this.clock();
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(mcpApiKey)
        .where(and(eq(mcpApiKey.id, id), eq(mcpApiKey.propertyId, actor.propertyId)))
        .for('update');
      if (!row) throw notFound();
      if (row.revokedAt) return view(row);
      const [done] = await tx.update(mcpApiKey).set({ revokedAt: now }).where(eq(mcpApiKey.id, id)).returning();
      await this.audit.record(tx, {
        propertyId: actor.propertyId,
        actorUserId: actor.id,
        action: 'mcp_key.revoke',
        entity: 'mcp_api_key',
        entityId: id,
        after: { keyPrefix: done.keyPrefix, revokedAt: now.toISOString() },
      });
      return view(done);
    });
  }

  /**
   * The owner behind a key, or null for anything else: a malformed or unknown key, a revoked or expired one, a
   * user who is no longer active or no longer an owner, a user of another property than the key's, a property
   * that is gone. AuthGuard answers every null with the same 401 as a bad session.
   */
  async authenticate(key: string): Promise<McpKeyPrincipal | null> {
    if (!KEY.test(key)) return null;
    const now = this.clock();
    const [row] = await this.db
      .select({
        keyId: mcpApiKey.id,
        scope: mcpApiKey.scope,
        keyPrefix: mcpApiKey.keyPrefix,
        lastUsedAt: mcpApiKey.lastUsedAt,
        propertyId: mcpApiKey.propertyId,
        id: appUser.id,
        email: appUser.email,
        name: appUser.name,
        role: appUser.role,
      })
      .from(mcpApiKey)
      .innerJoin(appUser, and(eq(appUser.id, mcpApiKey.userId), eq(appUser.propertyId, mcpApiKey.propertyId)))
      .innerJoin(property, eq(property.id, mcpApiKey.propertyId))
      .where(
        and(
          eq(mcpApiKey.keyHash, hashMcpKey(key)),
          isNull(mcpApiKey.revokedAt),
          gt(mcpApiKey.expiresAt, now),
          eq(appUser.active, true),
          // Only an owner holds a key: demoting the user switches the key off, not down.
          eq(appUser.role, 'owner'),
        ),
      )
      .limit(1);
    if (!row) return null;

    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_REFRESH_MS) {
      try {
        await this.db.update(mcpApiKey).set({ lastUsedAt: now }).where(eq(mcpApiKey.id, row.keyId));
      } catch {
        // Bookkeeping only: a failed write must not fail the call.
      }
    }
    const { keyId, scope, keyPrefix, propertyId, id, email, name, role } = row;
    // Not a session: logout and anything else keyed by sessionId can never match a user_session row.
    return { keyId, scope, keyPrefix, user: { id, email, name, role, propertyId, sessionId: `mcp:${keyId}` } };
  }
}
