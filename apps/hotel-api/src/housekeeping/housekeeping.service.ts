import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { asBody, isUuid, optionalText, requireOneOf, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { CLEANLINESS } from '../db/schema';
import { DB, type Db, type Tx } from '../db/tokens';
import { LicenceService } from '../licensing/licence.service';

export const HOUSEKEEPING_MODULE = 'hotel.housekeeping';

type Cleanliness = (typeof CLEANLINESS)[number];

export interface TaskView {
  id: string;
  unitId: string;
  stayId: string | null;
  kind: 'checkout' | 'manual';
  status: 'open' | 'done' | 'cancelled';
  note: string | null;
  createdOn: string;
  doneAt: string | null;
}

export interface BoardRow {
  unitId: string;
  name: string;
  cleanliness: Cleanliness;
  /** The open task of the unit (the oldest one), or null. */
  openTask: { id: string; kind: 'checkout' | 'manual'; note: string | null } | null;
  /** The stay in the house now; null when the unit is empty. */
  stay: { stayId: string; departure: string; departsToday: boolean; guest: string | null } | null;
}

type TaskRow = {
  id: string;
  unit_id: string;
  stay_id: string | null;
  kind: TaskView['kind'];
  status: TaskView['status'];
  note: string | null;
  created_on: string;
  done_at: string | null;
};

const TASK_COLUMNS = sql`id, unit_id, stay_id, kind, status, note, created_on::text AS created_on, done_at`;

function taskView(r: TaskRow): TaskView {
  return {
    id: r.id,
    unitId: r.unit_id,
    stayId: r.stay_id,
    kind: r.kind,
    status: r.status,
    note: r.note,
    createdOn: r.created_on,
    doneAt: r.done_at === null ? null : new Date(r.done_at).toISOString(),
  };
}

const unitNotFound = () => new DomainError('unit_not_found', 'Jedinica ne postoji.', 404);
const taskNotFound = () => new DomainError('task_not_found', 'Zadatak ne postoji.', 404);

/**
 * Housekeeping core (phase 2): the cleanliness of units, tasks, and the
 * check-out hook. The hook is called by StayLifecycleService inside its
 * transaction; StaysModule imports this module, never the other way round.
 */
@Injectable()
export class HousekeepingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly licence: LicenceService,
  ) {}

  /**
   * After a check-out: the unit becomes dirty and one open checkout task exists
   * for the stay. Does nothing when hotel.housekeeping is not licensed, so
   * check-out works the same with and without the module.
   */
  async onCheckOut(tx: Tx, input: { propertyId: string; stayId: string; unitId: string }): Promise<void> {
    if (!this.licence.isModuleEnabled(HOUSEKEEPING_MODULE)) return;
    const { propertyId, stayId, unitId } = input;
    const createdOn = await this.today(tx, propertyId);
    await tx.execute(sql`UPDATE unit SET cleanliness = 'dirty' WHERE id = ${unitId} AND property_id = ${propertyId}`);
    await tx.execute(sql`
      INSERT INTO housekeeping_task (property_id, unit_id, stay_id, kind, created_on)
      VALUES (${propertyId}, ${unitId}, ${stayId}, 'checkout', ${createdOn}::date)
      ON CONFLICT (property_id, stay_id) WHERE kind = 'checkout' AND status = 'open' DO NOTHING`);
  }

  /**
   * After an in-house guest moved out of `unitId`: the unit becomes dirty and an open manual task of the stay exists
   * for it. Not a 'checkout' task: the one-open-checkout-per-stay index would make the later check-out skip the task
   * of the unit the guest leaves then. Does nothing without hotel.housekeeping, so the move works the same without it.
   */
  async onUnitVacated(tx: Tx, input: { propertyId: string; stayId: string; unitId: string }): Promise<void> {
    if (!this.licence.isModuleEnabled(HOUSEKEEPING_MODULE)) return;
    const { propertyId, stayId, unitId } = input;
    const createdOn = await this.today(tx, propertyId);
    await tx.execute(sql`UPDATE unit SET cleanliness = 'dirty' WHERE id = ${unitId} AND property_id = ${propertyId}`);
    await tx.execute(sql`
      INSERT INTO housekeeping_task (property_id, unit_id, stay_id, kind, created_on)
      VALUES (${propertyId}, ${unitId}, ${stayId}, 'manual', ${createdOn}::date)`);
  }

  async setCleanliness(unitId: string, body: unknown, actor: AuthUser): Promise<{ unitId: string; cleanliness: Cleanliness }> {
    if (!isUuid(unitId)) throw unitNotFound();
    const status = requireOneOf(asBody(body), 'status', CLEANLINESS);
    if (status === 'inspected' && actor.role !== 'owner' && actor.role !== 'manager') {
      throw new DomainError('forbidden_role', 'Vaša uloga nema pravo na ovu radnju.', 403, { role: actor.role });
    }
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ cleanliness: Cleanliness }>(
        sql`SELECT cleanliness FROM unit WHERE id = ${unitId} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!rows[0]) throw unitNotFound();
      await tx.execute(sql`UPDATE unit SET cleanliness = ${status} WHERE id = ${unitId} AND property_id = ${propertyId}`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'housekeeping.cleanliness',
        entity: 'unit',
        entityId: unitId,
        before: { cleanliness: rows[0].cleanliness },
        after: { cleanliness: status },
      });
      return { unitId, cleanliness: status };
    });
  }

  async createTask(body: unknown, actor: AuthUser): Promise<TaskView> {
    const b = asBody(body);
    const unitId = typeof b.unitId === 'string' ? b.unitId : '';
    if (!isUuid(unitId)) throw validationFailed('unitId');
    const note = optionalText(b, 'note', 500) ?? null;
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows: units } = await tx.execute<{ id: string }>(
        sql`SELECT id FROM unit WHERE id = ${unitId} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!units[0]) throw unitNotFound();
      const createdOn = await this.today(tx, propertyId);
      const { rows } = await tx.execute<TaskRow>(sql`
        INSERT INTO housekeeping_task (property_id, unit_id, kind, note, created_on)
        VALUES (${propertyId}, ${unitId}, 'manual', ${note}, ${createdOn}::date)
        RETURNING ${TASK_COLUMNS}`);
      const task = taskView(rows[0]);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'housekeeping.task_created',
        entity: 'housekeeping_task',
        entityId: task.id,
        after: task,
      });
      return task;
    });
  }

  /** Marks an open task done; a done checkout task also makes a dirty unit clean. Repeating it is a no-op (200). */
  async markDone(taskId: string, actor: AuthUser): Promise<TaskView> {
    if (!isUuid(taskId)) throw taskNotFound();
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows: found } = await tx.execute<TaskRow>(sql`
        SELECT ${TASK_COLUMNS} FROM housekeeping_task
         WHERE id = ${taskId} AND property_id = ${propertyId} FOR UPDATE`);
      if (!found[0]) throw taskNotFound();
      if (found[0].status === 'done') return taskView(found[0]);
      if (found[0].status !== 'open') {
        throw new DomainError('task_not_open', 'Zadatak je otkazan.', 409, { status: found[0].status });
      }
      const at = this.clock().toISOString();
      const { rows } = await tx.execute<TaskRow>(sql`
        UPDATE housekeeping_task SET status = 'done', done_at = ${at}::timestamptz
         WHERE id = ${taskId} AND property_id = ${propertyId}
        RETURNING ${TASK_COLUMNS}`);
      if (found[0].kind === 'checkout') {
        await tx.execute(sql`
          UPDATE unit SET cleanliness = 'clean'
           WHERE id = ${found[0].unit_id} AND property_id = ${propertyId} AND cleanliness = 'dirty'`);
      }
      const task = taskView(rows[0]);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'housekeeping.task_done',
        entity: 'housekeeping_task',
        entityId: taskId,
        before: taskView(found[0]),
        after: task,
      });
      return task;
    });
  }

  /**
   * Every active unit with its cleanliness, its oldest open task and the stay in
   * the house. Guest names only with `guestNames` (not for the housekeeping role).
   */
  async board(opts: { guestNames: boolean }): Promise<BoardRow[]> {
    const propertyId = await this.property.id();
    type Row = {
      id: string;
      name: string;
      cleanliness: Cleanliness;
      task_id: string | null;
      task_kind: TaskView['kind'] | null;
      task_note: string | null;
      stay_id: string | null;
      departure: string | null;
      departs_today: boolean | null;
      guest: string | null;
    };
    const { rows } = await this.db.transaction(
      (tx) =>
        tx.execute<Row>(sql`
          SELECT u.id, u.name, u.cleanliness,
                 t.id AS task_id, t.kind AS task_kind, t.note AS task_note,
                 s.id AS stay_id, s.departure::text AS departure,
                 (s.departure = bd.day) AS departs_today,
                 g.first_name || ' ' || g.last_name AS guest
            FROM unit u
            LEFT JOIN LATERAL (
              SELECT id, kind, note FROM housekeeping_task
               WHERE property_id = u.property_id AND unit_id = u.id AND status = 'open'
               ORDER BY created_on, created_at, id LIMIT 1) t ON true
            LEFT JOIN stay s ON s.property_id = u.property_id AND s.unit_id = u.id AND s.status = 'in_house'
            LEFT JOIN reservation r ON r.property_id = s.property_id AND r.id = s.reservation_id
            LEFT JOIN guest g ON g.property_id = r.property_id AND g.id = r.holder_guest_id
            LEFT JOIN business_day bd ON bd.property_id = u.property_id AND bd.status = 'open'
           WHERE u.property_id = ${propertyId} AND u.active
           ORDER BY u.name`),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return rows.map((r) => ({
      unitId: r.id,
      name: r.name,
      cleanliness: r.cleanliness,
      openTask: r.task_id && r.task_kind ? { id: r.task_id, kind: r.task_kind, note: r.task_note } : null,
      stay: r.stay_id
        ? {
            stayId: r.stay_id,
            departure: r.departure as string,
            departsToday: r.departs_today === true,
            guest: opts.guestNames ? r.guest : null,
          }
        : null,
    }));
  }

  private async today(tx: Tx, propertyId: string): Promise<string> {
    const { rows } = await tx.execute<{ day: string }>(
      sql`SELECT day::text AS day FROM business_day WHERE property_id = ${propertyId} AND status = 'open'`,
    );
    return rows[0]?.day ?? this.clock().toISOString().slice(0, 10);
  }
}
