import { NOW } from './front-desk';
import { createRig, MIN, URL_AIRBNB, URL_BOOKING, URL_EXPEDIA, type IcalRig } from './ical-rig';

// Duplicates in the channel feeds (phase 4i): the same UID twice in one body, the same event in many
// pulls, the same nights from several channels. Expected values were read from ical-release.ts
// (events are keyed by sha256(UID|RECURRENCE-ID), one row per key and feed), ical-reconciler.ts
// (blocks are runs of nights with the same set of channels) and ical-sync.scheduler.ts. Mutations are
// reasoned from the code and not executed; CI is the first run.

describe('iCal duplicates (e2e)', () => {
  let r: IcalRig;
  beforeAll(async () => {
    r = await createRig();
  });
  afterAll(async () => {
    await r?.close();
  });
  beforeEach(() => r.setUp());

  it('the same UID twice in one body with the same nights: one event, one block, blocked 1 per night, no conflict', async () => {
    // Mutation: in ical-parse.ts finishEvent hash a running counter into the key (sha256(`${uid}|${rid}|${n}`)) ->
    // two ical_event rows, activeEvents 2 and the event-count checks fail.
    const unitId = await r.untypedUnit();
    const feedId = await r.feed(unitId);
    r.serveCal(URL_AIRBNB, [
      ['dup', '2026-11-10', '2026-11-13'],
      ['dup', '2026-11-10', '2026-11-13'],
    ]);
    expect(await r.job.runOnce()).toEqual({ pulled: 1, reconciled: 0, exported: 0 });
    expect(await r.events(feedId)).toHaveLength(1);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-13']]);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-13')).toEqual([1, 1, 1]);
    expect(await r.conflicts()).toEqual([]);
    expect((await r.view(feedId)).activeEvents).toBe(1);
    const audits = await r.fd.sql<{ n: string }>(`SELECT count(*) AS n FROM audit_log WHERE action = 'unit_block.create'`);
    expect(Number(audits[0].n)).toBe(1);
  });

  it('DOCUMENTS CURRENT BEHAVIOUR (owner question): the same UID twice with different nights, the LAST one wins and the first is not blocked', async () => {
    // applyPull keeps one event per key (a Map filled in body order), so the first occurrence is dropped silently
    // and swapping the order in the body moves the block. A feed that lists one UID twice is not valid iCalendar,
    // but a channel that did so would leave nights 10-11 for sale. If the owner wants both blocked, this test changes.
    // Mutation: in ical-release.ts fill `active` first-wins (skip when active.has(e.key)) -> the block is [10, 12) here.
    const unitId = await r.untypedUnit();
    const feedId = await r.feed(unitId);
    r.serveCal(URL_AIRBNB, [
      ['dup', '2026-11-10', '2026-11-12'],
      ['dup', '2026-11-14', '2026-11-16'],
    ]);
    await r.job.runOnce();
    expect(await r.events(feedId)).toHaveLength(1);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-14', '2026-11-16']]);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-12')).toEqual([0, 0]);

    r.serveCal(URL_AIRBNB, [
      ['dup', '2026-11-14', '2026-11-16'],
      ['dup', '2026-11-10', '2026-11-12'],
    ]);
    await r.at(15 * MIN);
    await r.job.runOnce();
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-12']]);
    expect(await r.events(feedId)).toHaveLength(1);
  });

  it('the same UID with RECURRENCE-ID is a separate event: the series and its changed instance are both blocked', async () => {
    // Mutation: in ical-parse.ts leave RECURRENCE-ID out of the key -> both share one key, the last wins,
    // one event and one block remain and the checks fail.
    const unitId = await r.untypedUnit();
    const feedId = await r.feed(unitId);
    const body = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//test//EN',
      'BEGIN:VEVENT',
      'UID:series',
      'DTSTART;VALUE=DATE:20261110',
      'DTEND;VALUE=DATE:20261112',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:series',
      'RECURRENCE-ID;VALUE=DATE:20261114',
      'DTSTART;VALUE=DATE:20261114',
      'DTEND;VALUE=DATE:20261116',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    r.serve(URL_AIRBNB, { status: 200, body });
    await r.job.runOnce();
    expect(await r.events(feedId)).toHaveLength(2);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([
      ['2026-11-10', '2026-11-12'],
      ['2026-11-14', '2026-11-16'],
    ]);
  });

  it('the same calendar in many pulls, in any order of its events: the same blocks, the same rows, nothing written', async () => {
    // Mutation: apply() deletes and re-inserts ical_event (instead of the upsert) -> first_seen_at moves to the last
    // pull; or reconcileUnit remakes blocks -> the block ids and the audit count change.
    const unitId = await r.untypedUnit();
    const feedId = await r.feed(unitId);
    const a: Array<[string, string, string]> = [
      ['a1', '2026-11-10', '2026-11-13'],
      ['a2', '2026-11-20', '2026-11-22'],
    ];
    r.serveCal(URL_AIRBNB, a);
    await r.job.runOnce();
    const blocks0 = await r.blocksOf(unitId);
    const links0 = await r.links(unitId);
    const audit0 = await r.auditCount();
    expect(blocks0).toHaveLength(2);

    const schedule: Array<[number, Array<[string, string, string]>]> = [
      [15, a],
      [30, [a[1], a[0]]],
      [45, a],
    ];
    for (const [t, order] of schedule) {
      r.serveCal(URL_AIRBNB, order);
      await r.at(t * MIN);
      await r.due();
      expect((await r.job.runOnce()).pulled).toBe(1);
    }
    expect(await r.blocksOf(unitId)).toEqual(blocks0);
    expect(await r.links(unitId)).toEqual(links0);
    expect(await r.auditCount()).toBe(audit0);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-13')).toEqual([1, 1, 1]);
    const events = await r.events(feedId);
    expect(events.map((e) => e.first_seen_at.getTime())).toEqual([NOW.getTime(), NOW.getTime()]);
    expect(events.map((e) => e.last_seen_at.getTime())).toEqual([NOW.getTime() + 45 * MIN, NOW.getTime() + 45 * MIN]);
  });

  it('the channel reissues a booking under a new UID for the same nights: the nights stay blocked, once, and the old UID goes by the release rule', async () => {
    // Mutation: planUnit counts each event's nights separately (no per-night merge) -> two blocks or blocked 2 ->
    // the block checks fail; or the old UID is released at the first miss -> the block would be remade (audit changes).
    const unitId = await r.untypedUnit();
    const feedId = await r.feed(unitId);
    const keep: [string, string, string] = ['keep', '2026-11-25', '2026-11-26'];
    r.serveCal(URL_AIRBNB, [['old', '2026-11-10', '2026-11-13'], keep]);
    await r.job.runOnce();
    const blocks0 = await r.blocksOf(unitId);
    const audit0 = await r.auditCount();

    r.serveCal(URL_AIRBNB, [['reissued', '2026-11-10', '2026-11-13'], keep]);
    await r.at(15 * MIN);
    await r.job.runOnce();
    expect(await r.events(feedId)).toHaveLength(3); // old (missed once), reissued, keep
    expect(await r.blocksOf(unitId)).toEqual(blocks0);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-13')).toEqual([1, 1, 1]);
    expect(await r.conflicts()).toEqual([]);

    await r.at(75 * MIN); // second miss, 60 minutes after the first
    await r.due();
    await r.job.runOnce();
    expect(await r.events(feedId)).toHaveLength(2);
    expect(await r.blocksOf(unitId)).toEqual(blocks0);
    expect(await r.auditCount()).toBe(audit0);
  });

  it('Airbnb and Booking with the same UID text and nights: one block holds both; Booking cancels: the block stays with Airbnb, the overlap closes; Airbnb cancels: the block goes', async () => {
    // Mutation: reconcileUnit removes and recreates the block when only its channels change (no relink) -> the block id
    // changes in the middle step; or the overlap conflicts are not resolved when one channel leaves -> `open` stays true.
    const unitId = await r.untypedUnit();
    await r.feed(unitId, 'airbnb', URL_AIRBNB);
    const bookingFeed = await r.feed(unitId, 'booking', URL_BOOKING);
    r.serveCal(URL_AIRBNB, [['x1', '2026-11-10', '2026-11-12']]);
    r.serveCal(URL_BOOKING, [['x1', '2026-11-10', '2026-11-12']]);
    expect((await r.job.runOnce()).pulled).toBe(2);
    const [block] = await r.blocksOf(unitId);
    expect(await r.blocksOf(unitId)).toHaveLength(1);
    expect(await r.links(unitId)).toEqual([{ from: '2026-11-10', channels: ['airbnb', 'booking'] }]);
    expect((await r.conflicts()).map((c) => [c.kind, c.open])).toEqual([
      ['channels_overlap', true],
      ['channels_overlap', true],
    ]);

    r.serveCal(URL_BOOKING, [['x1', '2026-11-10', '2026-11-12', 'CANCELLED']]);
    await r.at(15 * MIN);
    await r.due();
    expect((await r.job.runOnce()).pulled).toBe(2);
    expect((await r.blocksOf(unitId)).map((b) => b.id)).toEqual([block.id]);
    expect(await r.links(unitId)).toEqual([{ from: '2026-11-10', channels: ['airbnb'] }]);
    expect((await r.conflicts()).map((c) => [c.kind, c.open])).toEqual([
      ['channels_overlap', false],
      ['channels_overlap', false],
    ]);
    expect(await r.events(bookingFeed)).toEqual([]);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-12')).toEqual([1, 1]);

    r.serveCal(URL_AIRBNB, [['x1', '2026-11-10', '2026-11-12', 'CANCELLED']]);
    await r.at(30 * MIN);
    await r.due();
    await r.job.runOnce();
    expect(await r.blocksOf(unitId)).toEqual([]);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-12')).toEqual([0, 0]);
  });

  it('three channels overlapping in part: the blocks split where the set of channels changes, each night is blocked once, each feed gets its own overlap run', async () => {
    // Mutation: in planUnit key the runs by the first channel only (channels.join(',') -> channels[0]) -> fewer blocks
    // and the links check fails; or count a night once per channel -> blocked 2 or 3 and the blocked check fails.
    const unitId = await r.untypedUnit();
    await r.feed(unitId, 'airbnb', URL_AIRBNB);
    await r.feed(unitId, 'booking', URL_BOOKING);
    await r.feed(unitId, 'expedia', URL_EXPEDIA);
    r.serveCal(URL_AIRBNB, [['a', '2026-11-10', '2026-11-14']]);
    r.serveCal(URL_BOOKING, [['b', '2026-11-12', '2026-11-16']]);
    r.serveCal(URL_EXPEDIA, [['e', '2026-11-13', '2026-11-15']]);
    expect((await r.job.runOnce()).pulled).toBe(3);

    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([
      ['2026-11-10', '2026-11-12'],
      ['2026-11-12', '2026-11-13'],
      ['2026-11-13', '2026-11-14'],
      ['2026-11-14', '2026-11-15'],
      ['2026-11-15', '2026-11-16'],
    ]);
    expect((await r.links(unitId)).map((l) => l.channels)).toEqual([
      ['airbnb'],
      ['airbnb', 'booking'],
      ['airbnb', 'booking', 'expedia'],
      ['booking', 'expedia'],
      ['booking'],
    ]);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-16')).toEqual([1, 1, 1, 1, 1, 1]);
    // Only the open rows: the three pulls of one tick run one after another, and a pair of feeds that was
    // alone on the unit for a moment leaves resolved rows behind.
    const overlaps = (await r.conflicts()).filter((c) => c.open);
    expect(overlaps.every((c) => c.kind === 'channels_overlap')).toBe(true);
    expect(overlaps.map((c) => `${c.from}|${c.to}`).sort()).toEqual(['2026-11-12|2026-11-14', '2026-11-12|2026-11-15', '2026-11-13|2026-11-15']);
  });
});
