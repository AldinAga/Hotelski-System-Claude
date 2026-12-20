import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../common/clock';
import type { Tx } from '../db/tokens';
import { InventoryService, scopeFor, type InventoryDay } from '../inventory/inventory.service';
import { UnitBlocksService } from '../inventory/unit-blocks.service';
import { ICAL_HORIZON_DAYS, ICAL_HORIZON_SLACK_DAYS } from './ical.constants';

export type ReconcileConflictKind = 'stay' | 'type_full' | 'manual_block' | 'channels_overlap';

/** One event of an import feed of the unit, as stored (ical_event). */
export type UnitEvent = {
  feedId: string;
  channel: string;
  key: string;
  from: string;
  to: string;
  reservationId: string | null;
};

export type ReconcileInput = {
  events: UnitEvent[];
  /** Blocks of the unit with any reason but channel (maintenance, owner_use, other). */
  manual: Array<{ from: string; to: string }>;
  /** Live stays on the unit (expected, in_house). */
  stays: Array<{ id: string; reservationId: string; arrival: string; departure: string }>;
  /** The unit's scope for each candidate night. */
  days: Map<string, Pick<InventoryDay, 'total' | 'sold' | 'blocked'>>;
  /** Nights from today on that a channel block of this unit already holds (they count in `blocked`). */
  ownChannelNights: Set<string>;
  /**
   * The first night book accepts: max(today, the open business day). A converted stay starts there
   * (IcalConvertService), so a converted event and its stay are compared from this night on.
   */
  bookFrom: string;
};

export type DesiredBlock = { from: string; to: string; channels: string[] };
export type DesiredConflict = {
  feedId: string;
  kind: ReconcileConflictKind;
  from: string;
  to: string;
  stayId: string | null;
  reservationId: string | null;
};
export type ReconcilePlan = { blocks: DesiredBlock[]; conflicts: DesiredConflict[] };

const DAY_MS = 86_400_000;
export const addDay = (d: string, n = 1): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * What the unit's calendar should hold for its iCal events (pure). Nights start at today
 * (a block never reaches back) and end before today + ICAL_HORIZON_DAYS. Per night, first hit wins:
 * a manual block → conflict manual_block; a live stay on the unit → conflict stay, unless the
 * feed's event is linked to that stay's reservation (converted, Task 6: neither); no room left in the
 * unit's scope → conflict type_full; otherwise a block, and with more than one channel also the
 * conflict channels_overlap. Blocks are runs of consecutive nights with the same set of channels.
 */
export function planUnit(input: ReconcileInput, today: string, end: string): ReconcilePlan {
  const nights = new Map<string, Map<string, { channel: string; reservationIds: Set<string> }>>();
  for (const e of input.events) {
    for (let n = e.from > today ? e.from : today; n < e.to && n < end; n = addDay(n)) {
      let cover = nights.get(n);
      if (!cover) nights.set(n, (cover = new Map()));
      let f = cover.get(e.feedId);
      if (!f) cover.set(e.feedId, (f = { channel: e.channel, reservationIds: new Set() }));
      if (e.reservationId) f.reservationIds.add(e.reservationId);
    }
  }
  const inRange = (ranges: Array<{ from: string; to: string }>, n: string) => ranges.some((r) => r.from <= n && n < r.to);

  const wanted: Array<{ night: string; channels: string[] }> = [];
  const marks: Array<Omit<DesiredConflict, 'to'>> = [];
  for (const night of [...nights.keys()].sort()) {
    const feeds = [...nights.get(night)!.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const mark = (kind: ReconcileConflictKind, stayId: string | null = null, reservationId: string | null = null) => {
      for (const [feedId] of feeds) marks.push({ feedId, kind, from: night, stayId, reservationId });
    };
    if (inRange(input.manual, night)) {
      mark('manual_block');
      continue;
    }
    const stay = input.stays.find((s) => s.arrival <= night && night < s.departure);
    if (stay) {
      for (const [feedId, f] of feeds) {
        if (!f.reservationIds.has(stay.reservationId)) {
          marks.push({ feedId, kind: 'stay', from: night, stayId: stay.id, reservationId: stay.reservationId });
        }
      }
      continue;
    }
    const d = input.days.get(night);
    const own = input.ownChannelNights.has(night) ? 1 : 0;
    if (!d || d.sold + d.blocked - own + 1 > d.total) {
      mark('type_full');
      continue;
    }
    const channels = [...new Set(feeds.map(([, f]) => f.channel))].sort();
    if (channels.length > 1) mark('channels_overlap');
    wanted.push({ night, channels });
  }

  // A converted event whose nights differ from its reservation's stay on this unit (dates changed on
  // the channel, Task 6): conflict stay on every night only one of them covers, until they agree again.
  const seen = new Set(marks.map((m) => `${m.feedId}|${m.kind}|${m.stayId ?? ''}|${m.from}`));
  const compareFrom = input.bookFrom > today ? input.bookFrom : today;
  for (const e of input.events) {
    if (!e.reservationId) continue;
    for (const s of input.stays) {
      if (s.reservationId !== e.reservationId) continue;
      const lo = e.from < s.arrival ? e.from : s.arrival;
      const hi = e.to > s.departure ? e.to : s.departure;
      for (let n = lo > compareFrom ? lo : compareFrom; n < hi && n < end; n = addDay(n)) {
        const inEvent = e.from <= n && n < e.to;
        const inStay = s.arrival <= n && n < s.departure;
        const id = `${e.feedId}|stay|${s.id}|${n}`;
        if (inEvent === inStay || seen.has(id)) continue;
        seen.add(id);
        marks.push({ feedId: e.feedId, kind: 'stay', from: n, stayId: s.id, reservationId: e.reservationId });
      }
    }
  }
  // Stable: marks of the night loop keep their order, the ones above join them by night.
  marks.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));

  const blocks: DesiredBlock[] = [];
  for (const w of wanted) {
    const last = blocks[blocks.length - 1];
    if (last && last.to === w.night && last.channels.join(',') === w.channels.join(',')) last.to = addDay(w.night);
    else blocks.push({ from: w.night, to: addDay(w.night), channels: w.channels });
  }

  const conflicts: DesiredConflict[] = [];
  const open = new Map<string, DesiredConflict>();
  for (const m of marks) {
    const id = `${m.feedId}|${m.kind}|${m.stayId ?? ''}`;
    const run = open.get(id);
    if (run && run.to === m.from) run.to = addDay(m.from);
    else {
      const c: DesiredConflict = { ...m, to: addDay(m.from) };
      conflicts.push(c);
      open.set(id, c);
    }
  }
  return { blocks, conflicts };
}

type ExistingBlock = { id: string; from: string; to: string; channels: string[] };
type ExistingConflict = { id: string; feedId: string; kind: string; from: string; to: string; stayId: string | null };

type UnitState = { input: ReconcileInput; blocks: ExistingBlock[]; conflicts: ExistingConflict[] };

type Diff = {
  remove: ExistingBlock[];
  create: DesiredBlock[];
  relink: Array<{ id: string; channels: string[] }>;
  resolve: string[];
  insert: DesiredConflict[];
};

const blockKey = (b: { from: string; to: string }) => `${b.from}|${b.to}`;
const conflictKey = (c: { feedId: string; kind: string; from: string; to: string; stayId: string | null }) =>
  `${c.feedId}|${c.kind}|${c.from}|${c.to}|${c.stayId ?? ''}`;

/**
 * A converted event seen again after its release (an empty feed past the threshold, a miss) is a new
 * row without its reservation: the feed's events get their converted reservation back while it is
 * confirmed (external_id ical:<feed>:<key>, Task 6), and an open cancelled_on_channel of a reservation
 * whose event is back in the feed is resolved. Call with the feed row locked.
 */
export async function relinkConverted(tx: Tx, propertyId: string, feedId: string, nowIso: string): Promise<void> {
  await tx.execute(sql`
    UPDATE ical_event e SET reservation_id = r.id
      FROM ical_feed f, reservation r
     WHERE e.property_id = ${propertyId} AND e.feed_id = ${feedId} AND e.reservation_id IS NULL
       AND f.property_id = e.property_id AND f.id = e.feed_id
       AND r.property_id = e.property_id AND r.channel = f.channel AND r.status = 'confirmed'
       AND r.external_id = 'ical:' || e.feed_id::text || ':' || e.key`);
  await tx.execute(sql`
    UPDATE ical_conflict c SET resolved_at = ${nowIso}::timestamptz
     WHERE c.property_id = ${propertyId} AND c.feed_id = ${feedId} AND c.kind = 'cancelled_on_channel' AND c.resolved_at IS NULL
       AND EXISTS (SELECT 1 FROM ical_event e
                    WHERE e.property_id = c.property_id AND e.feed_id = c.feed_id
                      AND e.reservation_id = c.reservation_id AND e.in_last_body)`);
}

/** Postgres array literal for codes and uuids (no commas, quotes or braces in them). */
export const pgArray = (xs: readonly string[]): string => `{${xs.join(',')}}`;

function diff(state: UnitState, plan: ReconcilePlan, end: string): Diff {
  const wanted = new Map(plan.blocks.map((b) => [blockKey(b), b]));
  const out: Diff = { remove: [], create: [], relink: [], resolve: [], insert: [] };
  for (const b of state.blocks) {
    // An event that runs past the horizon is cut at `end`, which moves a day at a time. A block cut
    // at an earlier end (within ICAL_HORIZON_SLACK_DAYS) is the same block: remaking it daily would
    // write the calendar and the audit every day. Past the slack it is remade, so the nights that
    // come into the horizon do not stay open.
    const w =
      wanted.get(blockKey(b)) ??
      [...wanted.values()].find((x) => x.from === b.from && x.to === end && b.to < end && b.to >= addDay(end, -ICAL_HORIZON_SLACK_DAYS));
    if (!w) out.remove.push(b);
    else {
      wanted.delete(blockKey(w));
      if ([...b.channels].sort().join(',') !== w.channels.join(',')) out.relink.push({ id: b.id, channels: w.channels });
    }
  }
  out.create = [...wanted.values()];
  const desired = new Map(plan.conflicts.map((c) => [conflictKey(c), c]));
  for (const c of state.conflicts) {
    if (desired.has(conflictKey(c))) desired.delete(conflictKey(c));
    else out.resolve.push(c.id);
  }
  out.insert = [...desired.values()];
  return out;
}

const isEmpty = (d: Diff) =>
  d.remove.length + d.create.length + d.relink.length + d.resolve.length + d.insert.length === 0;

/**
 * Makes the unit's calendar match its iCal events (phase 4i, Task 5). Nights go in and out only
 * through UnitBlocksService (reason channel, actor ical), never by writing unit_block or
 * inventory_day here. Lock order (InventoryService): the unit row, the unit's ical_feed rows, then
 * (through lockDays, removeInTx, createInTx) the scope locks and inventory_day. Removes come before
 * creates, so nights a block gives back are free for the new one.
 */
@Injectable()
export class IcalReconciler {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly inventory: InventoryService,
    private readonly blocks: UnitBlocksService,
  ) {}

  async reconcileUnit(
    tx: Tx,
    propertyId: string,
    unitId: string,
    opts: { skip?: { feedId: string; key: string } } = {},
  ): Promise<{ changed: boolean; openConflicts: number }> {
    const { rows: u } = await tx.execute<{ active: boolean; unit_type_id: string | null }>(
      sql`SELECT active, unit_type_id FROM unit WHERE id = ${unitId} AND property_id = ${propertyId} FOR UPDATE`,
    );
    // An inactive unit takes no block (createInTx refuses it) and cannot be deactivated with one (units.service).
    if (!u[0] || !u[0].active) return { changed: false, openConflicts: 0 };
    await tx.execute(sql`
      SELECT id FROM ical_feed WHERE property_id = ${propertyId} AND unit_id = ${unitId} ORDER BY id FOR UPDATE`);
    const today = await this.inventory.today(tx, propertyId);
    const end = addDay(today, ICAL_HORIZON_DAYS);
    const state = await this.read(tx, propertyId, unitId, u[0].unit_type_id, today, end, true, opts.skip);
    const plan = planUnit(state.input, today, end);
    const d = diff(state, plan, end);
    if (isEmpty(d)) return { changed: false, openConflicts: plan.conflicts.length };

    const actor = { kind: 'ical' } as const;
    for (const b of d.remove) await this.blocks.removeInTx(tx, actor, propertyId, unitId, b.id);
    for (const r of d.relink) {
      await tx.execute(sql`
        INSERT INTO ical_block_link (property_id, block_id, channels) VALUES (${propertyId}, ${r.id}, ${pgArray(r.channels)}::text[])
        ON CONFLICT (property_id, block_id) DO UPDATE SET channels = EXCLUDED.channels`);
    }
    for (const b of d.create) {
      const block = await this.blocks.createInTx(tx, actor, propertyId, unitId, { from: b.from, to: b.to, reason: 'channel', note: null });
      await tx.execute(sql`
        INSERT INTO ical_block_link (property_id, block_id, channels) VALUES (${propertyId}, ${block.id}, ${pgArray(b.channels)}::text[])`);
    }
    const nowIso = this.clock().toISOString();
    if (d.resolve.length > 0) {
      await tx.execute(sql`
        UPDATE ical_conflict SET resolved_at = ${nowIso}::timestamptz
         WHERE property_id = ${propertyId} AND id = ANY(${pgArray(d.resolve)}::uuid[])`);
    }
    for (const c of d.insert) {
      await tx.execute(sql`
        INSERT INTO ical_conflict (property_id, unit_id, feed_id, night_from, night_to, kind, stay_id, reservation_id, detected_at)
        VALUES (${propertyId}, ${unitId}, ${c.feedId}, ${c.from}::date, ${c.to}::date, ${c.kind}, ${c.stayId}, ${c.reservationId},
                ${nowIso}::timestamptz)`);
    }
    return { changed: true, openConflicts: plan.conflicts.length };
  }

  /**
   * Whether reconcileUnit would write anything, read without locks or writes (the scheduler's
   * check for units whose stays or manual blocks changed). Run inside a transaction only for its
   * snapshot.
   */
  async needsReconcile(tx: Tx, propertyId: string, unitId: string): Promise<boolean> {
    const { rows: u } = await tx.execute<{ active: boolean; unit_type_id: string | null }>(
      sql`SELECT active, unit_type_id FROM unit WHERE id = ${unitId} AND property_id = ${propertyId}`,
    );
    if (!u[0] || !u[0].active) return false;
    const today = await this.inventory.today(tx, propertyId);
    const end = addDay(today, ICAL_HORIZON_DAYS);
    const state = await this.read(tx, propertyId, unitId, u[0].unit_type_id, today, end, false);
    return !isEmpty(diff(state, planUnit(state.input, today, end), end));
  }

  private async read(
    tx: Tx,
    propertyId: string,
    unitId: string,
    unitTypeId: string | null,
    today: string,
    end: string,
    lock: boolean,
    skip?: { feedId: string; key: string },
  ): Promise<UnitState> {
    const { rows: ev } = await tx.execute<{
      feed_id: string;
      channel: string;
      key: string;
      from: string;
      to: string;
      reservation_id: string | null;
    }>(sql`
      SELECT e.feed_id, f.channel, e.key, e.night_from::text AS "from", e.night_to::text AS "to", e.reservation_id
        FROM ical_event e
        JOIN ical_feed f ON f.property_id = e.property_id AND f.id = e.feed_id
       WHERE e.property_id = ${propertyId} AND f.unit_id = ${unitId} AND f.direction = 'import'
         AND e.night_to > ${today}::date AND e.night_from < ${end}::date`);
    const events: UnitEvent[] = ev
      .filter((e) => !(skip && e.feed_id === skip.feedId && e.key === skip.key))
      .map((e) => ({ feedId: e.feed_id, channel: e.channel, key: e.key, from: e.from, to: e.to, reservationId: e.reservation_id }));

    const { rows: blockRows } = await tx.execute<{ id: string; reason: string; from: string; to: string; channels: string[] | null }>(sql`
      SELECT b.id, b.reason, lower(b.period)::text AS "from", upper(b.period)::text AS "to", l.channels
        FROM unit_block b
        LEFT JOIN ical_block_link l ON l.property_id = b.property_id AND l.block_id = b.id
       WHERE b.property_id = ${propertyId} AND b.unit_id = ${unitId} AND upper(b.period) > ${today}::date
       ORDER BY lower(b.period)`);
    const manual = blockRows.filter((b) => b.reason !== 'channel').map((b) => ({ from: b.from, to: b.to }));
    // Compared from today on: a block that started before today is the same block if it ends the same.
    const blocks: ExistingBlock[] = blockRows
      .filter((b) => b.reason === 'channel')
      .map((b) => ({ id: b.id, from: b.from < today ? today : b.from, to: b.to, channels: b.channels ?? [] }));
    const ownChannelNights = new Set<string>();
    for (const b of blocks) for (let n = b.from; n < b.to; n = addDay(n)) ownChannelNights.add(n);

    // The same predicate as UnitBlocksService.createInTx (unit_occupied), so a planned block never meets a stay.
    const { rows: stayRows } = await tx.execute<{ id: string; reservation_id: string; arrival: string; departure: string }>(sql`
      SELECT id, reservation_id, arrival::text AS arrival, departure::text AS departure
        FROM stay
       WHERE property_id = ${propertyId} AND unit_id = ${unitId} AND status IN ('expected', 'in_house')
         AND daterange(arrival, departure, '[)') && daterange(${today}::date, ${end}::date, '[)')`);
    const stays = stayRows.map((s) => ({ id: s.id, reservationId: s.reservation_id, arrival: s.arrival, departure: s.departure }));

    // The days are locked once, over every night this reconcile may touch: the events' nights and the
    // existing channel blocks (removeInTx gives those back). A lock taken later on an earlier day than
    // this range would break the day order of InventoryService and could deadlock with a booking.
    const days = new Map<string, Pick<InventoryDay, 'total' | 'sold' | 'blocked'>>();
    let spanFrom: string | null = null;
    let spanTo: string | null = null;
    for (const e of [...events, ...blocks]) {
      const f = e.from > today ? e.from : today;
      const t = e.to < end ? e.to : end;
      if (f >= t) continue;
      if (spanFrom === null || f < spanFrom) spanFrom = f;
      if (spanTo === null || t > spanTo) spanTo = t;
    }
    if (spanFrom !== null && spanTo !== null) {
      const scope = scopeFor(unitId, unitTypeId);
      const rows = lock
        ? await this.inventory.lockDays(tx, propertyId, scope, spanFrom, spanTo)
        : await this.inventory.availableDays(tx, propertyId, scope, spanFrom, spanTo);
      for (const r of rows) days.set(r.day, { total: r.total, sold: r.sold, blocked: r.blocked });
    }

    const { rows: conflictRows } = await tx.execute<{
      id: string;
      feed_id: string;
      kind: string;
      from: string;
      to: string;
      stay_id: string | null;
    }>(sql`
      SELECT id, feed_id, kind, night_from::text AS "from", night_to::text AS "to", stay_id
        FROM ical_conflict
       WHERE property_id = ${propertyId} AND unit_id = ${unitId} AND resolved_at IS NULL
         AND kind IN ('stay', 'type_full', 'manual_block', 'channels_overlap')`);
    // Compared from today on, like the blocks: a conflict that began before today is the same conflict
    // (detected_at keeps its meaning); one that ended before today is resolved.
    const conflicts = conflictRows.map((c) => ({
      id: c.id,
      feedId: c.feed_id,
      kind: c.kind,
      from: c.from < today ? today : c.from,
      to: c.to,
      stayId: c.stay_id,
    }));

    // The same first night IcalConvertService books from (after an evening close: tomorrow).
    const { rows: open } = await tx.execute<{ day: string }>(sql`
      SELECT day::text AS day FROM business_day WHERE property_id = ${propertyId} AND status = 'open'`);
    const bookFrom = open[0] && open[0].day > today ? open[0].day : today;

    return { input: { events, manual, stays, days, ownChannelNights, bookFrom }, blocks, conflicts };
  }
}
