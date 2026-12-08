import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { parseKey, requestHash } from '../common/idempotency';
import { asBody, isUuid, optionalText, requireDate, requireOneOf, requireText, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { InventoryService } from '../inventory/inventory.service';
import { MAX_BLOCK_NIGHTS, UnitBlocksService } from '../inventory/unit-blocks.service';

export const MAINTENANCE_MODULE = 'hotel.maintenance';

const SEVERITIES = ['low', 'normal', 'high'] as const;
const STATUSES = ['open', 'in_progress', 'resolved'] as const;

export interface IssueView {
  id: string;
  unitId: string;
  unitName: string;
  title: string;
  description: string | null;
  severity: (typeof SEVERITIES)[number];
  status: (typeof STATUSES)[number];
  /** The unit block this issue owns (out of order), or null. */
  blockId: string | null;
  /** The block's period [from, to): `to` is the first night the unit is free again. */
  block: { from: string; to: string } | null;
  reportedBy: string;
  createdAt: string;
  resolvedAt: string | null;
}

type IssueRow = {
  id: string;
  unit_id: string;
  unit_name: string;
  title: string;
  description: string | null;
  severity: IssueView['severity'];
  status: IssueView['status'];
  block_id: string | null;
  block_from: string | null;
  block_to: string | null;
  reported_by: string;
  created_at: string;
  resolved_at: string | null;
  request_hash?: string;
};

// One statement shape for every read of an issue, with the unit's name and the block's period.
const SELECT_ISSUE = sql`
  SELECT i.id, i.unit_id, u.name AS unit_name, i.title, i.description, i.severity, i.status, i.block_id,
         lower(b.period)::text AS block_from, upper(b.period)::text AS block_to,
         i.reported_by, i.created_at, i.resolved_at, i.request_hash
    FROM maintenance_issue i
    JOIN unit u ON u.property_id = i.property_id AND u.id = i.unit_id
    LEFT JOIN unit_block b ON b.property_id = i.property_id AND b.id = i.block_id`;

function view(r: IssueRow): IssueView {
  return {
    id: r.id,
    unitId: r.unit_id,
    unitName: r.unit_name,
    title: r.title,
    description: r.description,
    severity: r.severity,
    status: r.status,
    blockId: r.block_id,
    block: r.block_from && r.block_to ? { from: r.block_from, to: r.block_to } : null,
    reportedBy: r.reported_by,
    createdAt: new Date(r.created_at).toISOString(),
    resolvedAt: r.resolved_at === null ? null : new Date(r.resolved_at).toISOString(),
  };
}

const unitNotFound = () => new DomainError('unit_not_found', 'Jedinica ne postoji.', 404);
const issueNotFound = () => new DomainError('issue_not_found', 'Kvar ne postoji.', 404);

function nights(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * Maintenance (phase 2): issues per unit. An issue with outOfOrderUntil owns a
 * unit block (reason 'maintenance') from the business date to that day,
 * made through UnitBlocksService in the same transaction. Resolving the issue
 * removes that one block (by its id) and nothing else: blocks of other issues
 * and manual blocks of the same unit stay. A disabled module never deletes
 * data (the tables and blocks stay as they are).
 */
@Injectable()
export class MaintenanceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly inventory: InventoryService,
    private readonly blocks: UnitBlocksService,
  ) {}

  /** Open and in-progress issues first (high severity first), then resolved ones, newest first. */
  async list(): Promise<IssueView[]> {
    const propertyId = await this.property.id();
    const { rows } = await this.db.transaction(
      (tx) =>
        tx.execute<IssueRow>(sql`${SELECT_ISSUE}
          WHERE i.property_id = ${propertyId}
          ORDER BY (i.status = 'resolved'), CASE i.severity WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
                   i.created_at DESC, i.id`),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return rows.map(view);
  }

  /** `created` is false when the key replayed the first request (200 instead of 201). */
  async create(body: unknown, actor: AuthUser): Promise<{ created: boolean; view: IssueView }> {
    const b = asBody(body);
    const key = parseKey(b);
    const unitId = typeof b.unitId === 'string' ? b.unitId : '';
    if (!isUuid(unitId)) throw validationFailed('unitId');
    const title = requireText(b, 'title', 200);
    const description = optionalText(b, 'description', 2000) ?? null;
    const severity = requireOneOf(b, 'severity', SEVERITIES);
    const until = b.outOfOrderUntil === undefined || b.outOfOrderUntil === null ? null : requireDate(b, 'outOfOrderUntil');
    const hash = requestHash('maintenance.create', unitId, { title, description, severity, outOfOrderUntil: until });
    const propertyId = await this.property.id();

    return this.db.transaction(async (tx) => {
      // The unit row first, as UnitBlocksService does: an issue and a change of the unit never interleave.
      const { rows: units } = await tx.execute<{ id: string }>(
        sql`SELECT id FROM unit WHERE id = ${unitId} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!units[0]) throw unitNotFound();
      const today = await this.inventory.today(tx, propertyId);
      if (until !== null && (until <= today || nights(today, until) > MAX_BLOCK_NIGHTS)) {
        throw validationFailed('outOfOrderUntil');
      }

      // The unique key decides a race: the second request waits for the first and then sees its row.
      const { rows: inserted } = await tx.execute<{ id: string }>(sql`
        INSERT INTO maintenance_issue (property_id, unit_id, title, description, severity, reported_by, idempotency_key, request_hash)
        VALUES (${propertyId}, ${unitId}, ${title}, ${description}, ${severity}, ${actor.id}, ${key}, ${hash})
        ON CONFLICT (property_id, idempotency_key) DO NOTHING
        RETURNING id`);
      if (!inserted[0]) {
        const { rows } = await tx.execute<IssueRow>(
          sql`${SELECT_ISSUE} WHERE i.property_id = ${propertyId} AND i.idempotency_key = ${key}`,
        );
        if (rows[0]?.request_hash !== hash) {
          throw new DomainError('idempotency_key_reused', 'Ključ zahteva je već upotrebljen za drugi zahtev.', 409);
        }
        return { created: false, view: view(rows[0]) };
      }

      const id = inserted[0].id;
      if (until !== null) {
        // A refusal (unit_occupied, block_overlap, no_availability) rolls the issue back with it.
        const block = await this.blocks.createInTx(tx, actor, propertyId, unitId, {
          from: today,
          to: until,
          reason: 'maintenance',
          note: title,
        });
        await tx.execute(sql`UPDATE maintenance_issue SET block_id = ${block.id} WHERE id = ${id} AND property_id = ${propertyId}`);
      }
      const issue = await this.read(tx, propertyId, id);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'maintenance.issue_created',
        entity: 'maintenance_issue',
        entityId: id,
        after: issue,
      });
      return { created: true, view: issue };
    });
  }

  /** open <-> in_progress freely; resolved is final and gives back the issue's own block. Repeating a status is a no-op. */
  async setStatus(issueId: string, body: unknown, actor: AuthUser): Promise<IssueView> {
    if (!isUuid(issueId)) throw issueNotFound();
    const status = requireOneOf(asBody(body), 'status', STATUSES);
    const propertyId = await this.property.id();

    return this.db.transaction(async (tx) => {
      const { rows: locked } = await tx.execute<{ id: string }>(
        sql`SELECT id FROM maintenance_issue WHERE id = ${issueId} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!locked[0]) throw issueNotFound();
      const before = await this.read(tx, propertyId, issueId);
      if (before.status === status) return before;
      if (before.status === 'resolved') {
        throw new DomainError('issue_resolved', 'Kvar je već rešen.', 409, { status: before.status });
      }

      if (status === 'resolved') {
        if (before.blockId) {
          // Only this issue's own block, by its id and its unit: never "all blocks of the unit".
          try {
            const { rows: all } = await tx.execute<{ id: string }>(
              sql`SELECT id FROM unit_block WHERE unit_id = ${before.unitId} AND property_id = ${propertyId}`,
            );
            for (const b of all) await this.blocks.removeInTx(tx, actor, propertyId, before.unitId, b.id);
          } catch (err) {
            // Already removed by hand or already over: nothing left to give back.
            if (!(err instanceof DomainError) || (err.code !== 'block_not_found' && err.code !== 'block_ended')) throw err;
          }
        }
        await tx.execute(sql`
          UPDATE maintenance_issue SET status = 'resolved', resolved_at = ${this.clock().toISOString()}::timestamptz, block_id = NULL
           WHERE id = ${issueId} AND property_id = ${propertyId}`);
      } else {
        await tx.execute(sql`UPDATE maintenance_issue SET status = ${status} WHERE id = ${issueId} AND property_id = ${propertyId}`);
      }
      const after = await this.read(tx, propertyId, issueId);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'maintenance.issue_status',
        entity: 'maintenance_issue',
        entityId: issueId,
        before,
        after,
      });
      return after;
    });
  }

  private async read(tx: Tx, propertyId: string, id: string): Promise<IssueView> {
    const { rows } = await tx.execute<IssueRow>(sql`${SELECT_ISSUE} WHERE i.property_id = ${propertyId} AND i.id = ${id}`);
    return view(rows[0]);
  }
}
