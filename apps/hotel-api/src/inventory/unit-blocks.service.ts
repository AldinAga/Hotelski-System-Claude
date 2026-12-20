import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import {
  asBody,
  isExclusionViolation,
  isUuid,
  optionalText,
  requireDate,
  requireOneOf,
  validationFailed,
} from '../common/input';
import { PropertyContext } from '../common/property-context';
import { MANUAL_BLOCK_REASONS, type BlockReason } from '../db/schema';
import { DB, type Db, type Tx } from '../db/tokens';
import { LicenceService } from '../licensing/licence.service';
import { InventoryService } from './inventory.service';

/** The longest block a user may enter, in nights (create). The iCal sync is not held to it: its blocks follow the feed up to ICAL_HORIZON_DAYS (730). */
export const MAX_BLOCK_NIGHTS = 366;

/** Not imported from ical-feeds.service (that file imports this one). */
const CHANNELS_MODULE = 'hotel.channels';

/**
 * Who changes a block: a signed-in user, or the iCal sync job (phase 4i), which has no user:
 * its blocks have created_by NULL (allowed by 0031 for the reason channel only) and its audit
 * rows actorUserId null.
 */
export type BlockActor = { kind: 'user'; user: AuthUser } | { kind: 'ical' };

const actorId = (actor: BlockActor): string | null => (actor.kind === 'user' ? actor.user.id : null);

export interface UnitBlockView {
  id: string;
  unitId: string;
  /** First blocked night (YYYY-MM-DD). */
  from: string;
  /** Exclusive: the first night that is free again. */
  to: string;
  reason: BlockReason;
  note: string | null;
}

type BlockRow = {
  id: string;
  unit_id: string;
  from: string;
  to: string;
  reason: BlockReason;
  note: string | null;
};

const unitNotFound = () => new DomainError('unit_not_found', 'Jedinica ne postoji.', 404);
const blockNotFound = () => new DomainError('block_not_found', 'Blokada ne postoji.', 404);

function view(r: BlockRow): UnitBlockView {
  return { id: r.id, unitId: r.unit_id, from: r.from, to: r.to, reason: r.reason, note: r.note };
}

function nights(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * Blocks take a unit out of sale for [from, to). Each block holds blocked = 1
 * in the unit's inventory scope for each of its nights. The unit row is locked
 * first (SELECT ... FOR UPDATE), so a block and a change of the unit's type or
 * active flag never interleave.
 */
@Injectable()
export class UnitBlocksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly inventory: InventoryService,
    private readonly licence: LicenceService,
  ) {}

  async create(actor: AuthUser, unitId: string, body: unknown): Promise<UnitBlockView> {
    if (!isUuid(unitId)) throw unitNotFound();
    const b = asBody(body);
    const from = requireDate(b, 'from');
    const to = requireDate(b, 'to');
    if (to <= from || nights(from, to) > MAX_BLOCK_NIGHTS) throw validationFailed('to');
    const reason = requireOneOf(b, 'reason', MANUAL_BLOCK_REASONS);
    const note = optionalText(b, 'note', 500) ?? null;
    const propertyId = await this.property.id();
    return this.db.transaction((tx) =>
      this.createInTx(tx, { kind: 'user', user: actor }, propertyId, unitId, { from, to, reason, note }),
    );
  }

  /**
   * create() inside the caller's transaction (maintenance issues take a block
   * in the same transaction as the issue). The input is already validated:
   * from < to. create() limits a user's block to MAX_BLOCK_NIGHTS nights; createInTx does not
   * (the iCal sync makes blocks up to ICAL_HORIZON_DAYS long).
   */
  async createInTx(
    tx: Tx,
    actor: BlockActor,
    propertyId: string,
    unitId: string,
    { from, to, reason, note }: { from: string; to: string; reason: BlockReason; note: string | null },
  ): Promise<UnitBlockView> {
    try {
      return await (async () => {
        const u = await this.lockUnit(tx, propertyId, unitId);
        if (!u.active) throw new DomainError('unit_inactive', 'Jedinica je isključena.', 409);
        // A block never reaches back before today: past nights may belong to
        // a scope the unit has since left.
        if (from < (await this.inventory.today(tx, propertyId))) {
          throw validationFailed('from', 'Blokada ne može da počne pre današnjeg dana.');
        }
        // A live stay on the unit in the period: book and assignUnit lock the
        // same unit row before checking blocks, so the two cannot pass each other.
        const { rows: stays } = await tx.execute<{ id: string }>(sql`
          SELECT id FROM stay
           WHERE property_id = ${propertyId} AND unit_id = ${unitId} AND status IN ('expected', 'in_house')
             AND daterange(arrival, departure, '[)') && daterange(${from}::date, ${to}::date, '[)')
           ORDER BY arrival LIMIT 1`);
        if (stays[0]) {
          throw new DomainError('unit_occupied', 'Jedinica je zauzeta boravkom u tom periodu.', 409, { stayId: stays[0].id });
        }
        // Inserted before taking inventory: an overlap with the unit's own
        // block is block_overlap, not no_availability.
        const { rows } = await tx.execute<BlockRow>(sql`
          INSERT INTO unit_block (property_id, unit_id, period, reason, note, created_by)
          VALUES (${propertyId}, ${unitId}, daterange(${from}::date, ${to}::date, '[)'), ${reason}, ${note}, ${actorId(actor)})
          RETURNING id, unit_id, lower(period)::text AS "from", upper(period)::text AS "to", reason, note`);
        const scope = await this.inventory.scopeOfUnit(tx, propertyId, unitId);
        await this.inventory.take(tx, propertyId, scope, from, to, 'blocked', 1);
        const block = view(rows[0]);
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actorId(actor),
          action: 'unit_block.create',
          entity: 'unit_block',
          entityId: block.id,
          after: block,
        });
        return block;
      })();
    } catch (err) {
      if (isExclusionViolation(err)) {
        throw new DomainError('block_overlap', 'Jedinica je već blokirana u tom periodu.', 409);
      }
      throw err;
    }
  }

  async remove(actor: AuthUser, unitId: string, blockId: string): Promise<void> {
    if (!isUuid(unitId)) throw unitNotFound();
    if (!isUuid(blockId)) throw blockNotFound();
    const propertyId = await this.property.id();
    await this.db.transaction((tx) =>
      this.removeInTx(tx, { kind: 'user', user: actor }, propertyId, unitId, blockId, { refuseChannel: true }),
    );
  }

  /**
   * remove() inside the caller's transaction; blockId is already a uuid. refuseChannel (the HTTP
   * route only): a block of the reason channel belongs to the iCal sync, which would make it again
   * at its next tick; deleting the feed (IcalFeedsService) removes it through here without the flag.
   * The refusal holds only while hotel.channels is licensed: without the module the sync does not
   * run, and a block it left would be stuck (ruling of the phase 4i report), so the front desk may
   * delete it by hand.
   */
  async removeInTx(
    tx: Tx,
    actor: BlockActor,
    propertyId: string,
    unitId: string,
    blockId: string,
    opts: { refuseChannel?: boolean } = {},
  ): Promise<void> {
    await this.lockUnit(tx, propertyId, unitId);
    const { rows } = await tx.execute<BlockRow>(sql`
      SELECT id, unit_id, lower(period)::text AS "from", upper(period)::text AS "to", reason, note
        FROM unit_block
       WHERE id = ${blockId} AND unit_id = ${unitId} AND property_id = ${propertyId}`);
    if (!rows[0]) throw blockNotFound();
    const block = view(rows[0]);
    if (opts.refuseChannel && block.reason === 'channel' && this.licence.isModuleEnabled(CHANNELS_MODULE)) {
      throw new DomainError(
        'block_managed_by_ical',
        'Blokadu je napravio iCal feed; uklonite feed ili sačekajte otkaz na kanalu.',
        409,
        { blockId },
      );
    }
    // An ended block's nights may sit in a scope the unit has since left.
    const today = await this.inventory.today(tx, propertyId);
    if (block.to <= today) {
      throw new DomainError('block_ended', 'Blokada je završena i ne može se ukloniti.', 409);
    }
    await tx.execute(sql`DELETE FROM unit_block WHERE id = ${blockId} AND property_id = ${propertyId}`);
    const scope = await this.inventory.scopeOfUnit(tx, propertyId, unitId);
    // Only nights from today on are given back; the ledger before today is history.
    const releaseFrom = block.from < today ? today : block.from;
    await this.inventory.take(tx, propertyId, scope, releaseFrom, block.to, 'blocked', -1);
    await this.audit.record(tx, {
      propertyId,
      actorUserId: actorId(actor),
      action: 'unit_block.delete',
      entity: 'unit_block',
      entityId: blockId,
      before: block,
    });
  }

  private async lockUnit(tx: Tx, propertyId: string, unitId: string): Promise<{ active: boolean }> {
    const { rows } = await tx.execute<{ active: boolean }>(
      sql`SELECT active FROM unit WHERE id = ${unitId} AND property_id = ${propertyId} FOR UPDATE`,
    );
    if (!rows[0]) throw unitNotFound();
    return rows[0];
  }
}
