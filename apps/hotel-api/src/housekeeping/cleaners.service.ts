import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { isUuid, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';
import { LicenceService } from '../licensing/licence.service';
import { HOUSEKEEPING_MODULE } from './housekeeping.service';

export interface CleanerView {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
}

export interface Cleaner {
  id: string;
  name: string;
}

export interface CleanerTaskView {
  id: string;
  unitName: string;
  kind: 'checkout' | 'manual';
  note: string | null;
  createdOn: string;
}

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url

export const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

/** One answer for every public failure: unknown, rotated or deactivated token, another cleaner's task, a task already done. */
const notFound = () => new DomainError('not_found', 'Stranica ne postoji.', 404);
const cleanerNotFound = () => new DomainError('cleaner_not_found', 'Čistač ne postoji.', 404);
const taskNotFound = () => new DomainError('task_not_found', 'Zadatak ne postoji.', 404);

function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: sha256(token).toString('hex') };
}

/** Management of cleaners (owner, manager). The raw token leaves only in the response of create and rotate. */
@Injectable()
export class CleanersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
  ) {}

  async create(name: string, actor: AuthUser): Promise<{ id: string; token: string }> {
    const propertyId = await this.property.id();
    const { token, hash } = newToken();
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`INSERT INTO cleaner (property_id, name, token_hash) VALUES (${propertyId}, ${name}, ${hash}) RETURNING id`,
      );
      const id = rows[0].id;
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'cleaner.create',
        entity: 'cleaner',
        entityId: id,
        after: { name },
      });
      return { id, token };
    });
  }

  async list(): Promise<CleanerView[]> {
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<{ id: string; name: string; active: boolean; created_at: string }>(
      sql`SELECT id, name, active, created_at FROM cleaner WHERE property_id = ${propertyId} ORDER BY created_at, id`,
    );
    return rows.map((r) => ({ id: r.id, name: r.name, active: r.active, createdAt: new Date(r.created_at).toISOString() }));
  }

  /** A new token; the old link stops working at once. */
  async rotate(id: string, actor: AuthUser): Promise<{ id: string; token: string }> {
    if (!isUuid(id)) throw cleanerNotFound();
    const propertyId = await this.property.id();
    const { token, hash } = newToken();
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ active: boolean }>(
        sql`SELECT active FROM cleaner WHERE id = ${id} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!rows[0]) throw cleanerNotFound();
      if (!rows[0].active) throw new DomainError('cleaner_inactive', 'Čistač je deaktiviran.', 409);
      await tx.execute(sql`UPDATE cleaner SET token_hash = ${hash} WHERE id = ${id} AND property_id = ${propertyId}`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'cleaner.rotate',
        entity: 'cleaner',
        entityId: id,
      });
      return { id, token };
    });
  }

  /** Repeating it is a no-op (200). */
  async deactivate(id: string, actor: AuthUser): Promise<{ id: string; active: false }> {
    if (!isUuid(id)) throw cleanerNotFound();
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ active: boolean }>(
        sql`SELECT active FROM cleaner WHERE id = ${id} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!rows[0]) throw cleanerNotFound();
      if (rows[0].active) {
        await tx.execute(sql`UPDATE cleaner SET active = false WHERE id = ${id} AND property_id = ${propertyId}`);
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'cleaner.deactivate',
          entity: 'cleaner',
          entityId: id,
        });
      }
      return { id, active: false };
    });
  }

  /** Gives an open task to an active cleaner (replacing the previous one). */
  async assignTask(taskId: string, cleanerId: string, actor: AuthUser): Promise<{ taskId: string; cleanerId: string }> {
    if (!isUuid(taskId)) throw taskNotFound();
    if (!isUuid(cleanerId)) throw validationFailed('cleanerId');
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      // Lock order: the task, then the cleaner (the public done takes them the same way).
      const { rows: tasks } = await tx.execute<{ status: string; cleaner_id: string | null }>(
        sql`SELECT status, cleaner_id FROM housekeeping_task WHERE id = ${taskId} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!tasks[0]) throw taskNotFound();
      if (tasks[0].status !== 'open') {
        throw new DomainError('task_not_open', 'Zadatak nije otvoren.', 409, { status: tasks[0].status });
      }
      const { rows: cleaners } = await tx.execute<{ active: boolean }>(
        sql`SELECT active FROM cleaner WHERE id = ${cleanerId} AND property_id = ${propertyId} FOR SHARE`,
      );
      if (!cleaners[0]) throw cleanerNotFound();
      if (!cleaners[0].active) throw new DomainError('cleaner_inactive', 'Čistač je deaktiviran.', 409);
      await tx.execute(
        sql`UPDATE housekeeping_task SET cleaner_id = ${cleanerId} WHERE id = ${taskId} AND property_id = ${propertyId}`,
      );
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'housekeeping.task_assigned',
        entity: 'housekeeping_task',
        entityId: taskId,
        before: { cleanerId: tasks[0].cleaner_id },
        after: { cleanerId },
      });
      return { taskId, cleanerId };
    });
  }
}

/**
 * What a cleaner with a link may do: see her open tasks and mark them done.
 * Every failure is the same 404 (status and body), so a caller cannot tell a
 * wrong token from a deactivated cleaner or from another cleaner's task.
 * shortcut: no limit per IP (req.ip is whatever a LAN client claims, see
 * http.ts); 256 bits of token entropy is the protection, revisit if the link
 * is ever served beyond the LAN.
 */
@Injectable()
export class PublicCleanerService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly licence: LicenceService,
  ) {}

  /** The active cleaner the token belongs to, or null. The hash is compared with timingSafeEqual against every cleaner of the property. */
  async resolve(token: string): Promise<Cleaner | null> {
    if (typeof token !== 'string' || !TOKEN_FORMAT.test(token)) return null;
    const propertyId = await this.property.id();
    const given = sha256(token);
    const { rows } = await this.db.execute<{ id: string; name: string; token_hash: string; active: boolean }>(
      sql`SELECT id, name, token_hash, active FROM cleaner WHERE property_id = ${propertyId}`,
    );
    let found: (typeof rows)[number] | null = null;
    for (const row of rows) {
      const stored = Buffer.from(row.token_hash, 'hex');
      if (stored.length === given.length && timingSafeEqual(stored, given)) found = row;
    }
    return found && found.active ? { id: found.id, name: found.name } : null;
  }

  async openTasks(token: string): Promise<{ cleaner: string; tasks: CleanerTaskView[] }> {
    this.requireModule(true);
    const cleaner = await this.resolve(token);
    if (!cleaner) throw notFound();
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<{ id: string; unit_name: string; kind: 'checkout' | 'manual'; note: string | null; created_on: string }>(sql`
      SELECT t.id, u.name AS unit_name, t.kind, t.note, t.created_on::text AS created_on
        FROM housekeeping_task t
        JOIN unit u ON u.property_id = t.property_id AND u.id = t.unit_id
       WHERE t.property_id = ${propertyId} AND t.cleaner_id = ${cleaner.id} AND t.status = 'open'
       ORDER BY t.created_on, t.created_at, t.id`);
    return {
      cleaner: cleaner.name,
      tasks: rows.map((r) => ({ id: r.id, unitName: r.unit_name, kind: r.kind, note: r.note, createdOn: r.created_on })),
    };
  }

  /** Marks her own open task done and makes a dirty unit clean (never `inspected`). */
  async done(token: string, taskId: string): Promise<{ id: string; status: 'done' }> {
    this.requireModule();
    const cleaner = await this.resolve(token);
    if (!cleaner || !isUuid(taskId)) throw notFound();
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      // Lock order: the task, then the cleaner (assignTask takes them the same way).
      const { rows: tasks } = await tx.execute<{ unit_id: string; kind: string }>(sql`
        SELECT unit_id, kind FROM housekeeping_task
         WHERE id = ${taskId} AND property_id = ${propertyId} AND cleaner_id = ${cleaner.id} AND status = 'open'
           FOR UPDATE`);
      if (!tasks[0]) throw notFound();
      // Deactivated since resolve(): the same 404.
      const { rows: still } = await tx.execute(
        sql`SELECT 1 FROM cleaner WHERE id = ${cleaner.id} AND property_id = ${propertyId} AND active FOR SHARE`,
      );
      if (!still[0]) throw notFound();
      const at = this.clock().toISOString();
      await tx.execute(sql`
        UPDATE housekeeping_task SET status = 'done', done_at = ${at}::timestamptz
         WHERE id = ${taskId} AND property_id = ${propertyId}`);
      if (tasks[0].kind === 'checkout') {
        await tx.execute(sql`
          UPDATE unit SET cleanliness = 'clean'
           WHERE id = ${tasks[0].unit_id} AND property_id = ${propertyId} AND cleanliness = 'dirty'`);
      }
      // audit_log.actor_user_id is a user id; the cleaner is recorded as `cleaner:<id>` in `after`.
      await this.audit.record(tx, {
        propertyId,
        actorUserId: null,
        action: 'housekeeping.task_done',
        entity: 'housekeeping_task',
        entityId: taskId,
        before: { status: 'open' },
        after: { status: 'done', doneAt: at, actor: `cleaner:${cleaner.id}` },
      });
      return { id: taskId, status: 'done' as const };
    });
  }

  /**
   * The route guard already refuses an unlicensed module; this keeps the service closed on its own. Reading
   * (`readOnly`) also works after expiry (the guard has let cleaner.task.view through); changes need VALID or GRACE.
   */
  private requireModule(readOnly = false): void {
    const ok = readOnly ? this.licence.licenceIncludes(HOUSEKEEPING_MODULE) : this.licence.isModuleEnabled(HOUSEKEEPING_MODULE);
    if (!ok) {
      throw new DomainError('module_not_licensed', 'Ovaj modul nije uključen u licencu.', 403);
    }
  }
}
