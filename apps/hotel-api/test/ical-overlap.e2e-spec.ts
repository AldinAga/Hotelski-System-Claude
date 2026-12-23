import { DEFAULT_HOLDER } from './front-desk';
import { createRig, MIN, URL_AIRBNB, URL_AIRBNB_B, URL_BOOKING, type IcalRig } from './ical-rig';

// Events that meet our stays, our manual blocks and each other (phase 4i). Rules read from
// ical-reconciler.ts planUnit: per night, the first hit wins (manual block, then a live stay, then a full
// scope, then a block); a stay occupies [arrival, departure), an event [from, to), so a departure on the
// event's first night, or an arrival on its `to`, is not a meeting. Nothing of ours is ever deleted.
// Mutations are reasoned from the code and not executed; CI is the first run.

describe('iCal overlaps with stays, manual blocks and other channels (e2e)', () => {
  let r: IcalRig;
  beforeAll(async () => {
    r = await createRig();
  });
  afterAll(async () => {
    await r?.close();
  });
  beforeEach(() => r.setUp());

  const tryBook = (planId: string, unitId: string, arrival: string, departure: string) =>
    r.fd.post('/reservations', {
      source: 'front_desk',
      holder: DEFAULT_HOLDER,
      stays: [{ unitId, arrival, departure, adults: 2, children: 0, ratePlanId: planId }],
    });
  const openConflicts = async () => (await r.conflicts()).filter((c) => c.open);

  it('back-to-back with our stays (departure on the first night, arrival on the `to`): no conflict; one night more on each side: a conflict per stay, nothing deleted', async () => {
    // Mutation: in planUnit change the stay test `night < s.departure` to `night <= s.departure` -> a stay conflict
    // appears at night 10 (the departure day of the first stay) and the first check, conflicts == [], fails.
    const t = await r.fd.pricedType('DBL', 1);
    const unitId = t.unitIds[0];
    const target = { typeId: t.typeId, planId: t.planId, unitId };
    const before = await r.fd.bookStay(target, '2026-11-06', '2026-11-10');
    const after = await r.fd.bookStay(target, '2026-11-13', '2026-11-16');
    await r.feed(unitId);
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
    await r.job.runOnce();

    expect(await r.conflicts()).toEqual([]);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to, b.reason])).toEqual([['2026-11-10', '2026-11-13', 'channel']]);
    expect(await r.blocked(t.typeId, '2026-11-06', '2026-11-16')).toEqual([0, 0, 0, 0, 1, 1, 1, 0, 0, 0]);

    // Control: the event grows by one night on each side and now meets both stays.
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-09', '2026-11-14']]);
    await r.due();
    await r.job.runOnce();
    expect(await r.conflicts()).toEqual([
      { kind: 'stay', from: '2026-11-09', to: '2026-11-10', stay_id: before.stayId, open: true },
      { kind: 'stay', from: '2026-11-13', to: '2026-11-14', stay_id: after.stayId, open: true },
    ]);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-13']]);
    const stays = await r.fd.sql<{ status: string; unit_id: string; arrival: string; departure: string }>(
      `SELECT status, unit_id, arrival::text AS arrival, departure::text AS departure FROM stay ORDER BY arrival`,
    );
    expect(stays).toEqual([
      { status: 'expected', unit_id: unitId, arrival: '2026-11-06', departure: '2026-11-10' },
      { status: 'expected', unit_id: unitId, arrival: '2026-11-13', departure: '2026-11-16' },
    ]);
  });

  it('back-to-back with our manual blocks: no conflict; one night more on each side: a manual_block conflict per side, the manual blocks are untouched', async () => {
    // Mutation: in planUnit use `r.from <= n && n <= r.to` in inRange -> a manual_block conflict at night 10 / 13 and the first check fails.
    const unitId = await r.untypedUnit();
    const m1 = await r.fd.post(`/units/${unitId}/blocks`, { from: '2026-11-07', to: '2026-11-10', reason: 'other' }, r.fd.manager);
    const m2 = await r.fd.post(`/units/${unitId}/blocks`, { from: '2026-11-13', to: '2026-11-15', reason: 'maintenance' }, r.fd.manager);
    expect([m1.status, m2.status]).toEqual([201, 201]);
    const manual0 = (await r.blocksOf(unitId)).map((b) => [b.id, b.from, b.to, b.reason]);
    await r.feed(unitId);
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
    await r.job.runOnce();

    expect(await r.conflicts()).toEqual([]);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to, b.reason])).toEqual([
      ['2026-11-07', '2026-11-10', 'other'],
      ['2026-11-10', '2026-11-13', 'channel'],
      ['2026-11-13', '2026-11-15', 'maintenance'],
    ]);

    r.serveCal(URL_AIRBNB, [['a1', '2026-11-09', '2026-11-14']]);
    await r.due();
    await r.job.runOnce();
    expect((await r.conflicts()).map((c) => [c.kind, c.from, c.to, c.open])).toEqual([
      ['manual_block', '2026-11-09', '2026-11-10', true],
      ['manual_block', '2026-11-13', '2026-11-14', true],
    ]);
    const now = await r.blocksOf(unitId);
    expect(now.filter((b) => b.reason !== 'channel').map((b) => [b.id, b.from, b.to, b.reason])).toEqual(manual0);
    expect(now.filter((b) => b.reason === 'channel').map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-13']]);
  });

  it('back-to-back between channels: two blocks, no overlap conflict; two touching events of one channel make one block', async () => {
    // Mutation: in planUnit loop `n <= e.to` instead of `n < e.to` -> the departure night is covered by both
    // channels: a channels_overlap conflict and a block of [airbnb, booking] at night 13; the first checks fail.
    const unitA = await r.untypedUnit('Apartman A');
    const unitB = await r.untypedUnit('Apartman B');
    const airA = await r.feed(unitA, 'airbnb', URL_AIRBNB);
    await r.feed(unitA, 'booking', URL_BOOKING);
    const airB = await r.feed(unitB, 'airbnb', URL_AIRBNB_B);
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
    r.serveCal(URL_BOOKING, [['b1', '2026-11-13', '2026-11-15']]);
    r.serveCal(URL_AIRBNB_B, [
      ['e1', '2026-11-20', '2026-11-23'],
      ['e2', '2026-11-23', '2026-11-25'],
    ]);
    expect((await r.job.runOnce()).pulled).toBe(3);

    expect((await r.blocksOf(unitA)).map((b) => [b.from, b.to])).toEqual([
      ['2026-11-10', '2026-11-13'],
      ['2026-11-13', '2026-11-15'],
    ]);
    expect((await r.links(unitA)).map((l) => l.channels)).toEqual([['airbnb'], ['booking']]);
    expect(await r.blocked(unitA, '2026-11-10', '2026-11-15')).toEqual([1, 1, 1, 1, 1]);
    expect((await r.blocksOf(unitB)).map((b) => [b.from, b.to])).toEqual([['2026-11-20', '2026-11-25']]);
    expect(await r.events(airB)).toHaveLength(2);
    expect(await r.events(airA)).toHaveLength(1);
    expect(await r.conflicts()).toEqual([]);
  });

  it('a guest in the house: the event over the last nights is a stay conflict; the event that starts on the departure day is not', async () => {
    // Mutation: in reconcileUnit's stay query use status = 'expected' only -> the in-house stay is ignored, the
    // block is attempted over it and the pull fails (unit_occupied) instead of a conflict.
    const t = await r.fd.pricedType('DBL', 1);
    const unitId = t.unitIds[0];
    const s = await r.fd.inHouse({ typeId: t.typeId, planId: t.planId, unitId }, '2026-11-02', '2026-11-05');
    await r.feed(unitId);
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-04', '2026-11-07']]);
    await r.job.runOnce();
    expect(await r.conflicts()).toEqual([{ kind: 'stay', from: '2026-11-04', to: '2026-11-05', stay_id: s.stayId, open: true }]);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-05', '2026-11-07']]);

    r.serveCal(URL_AIRBNB, [['a1', '2026-11-05', '2026-11-07']]);
    await r.due();
    await r.job.runOnce();
    expect(await openConflicts()).toEqual([]);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-05', '2026-11-07']]);
    expect(await r.fd.sql(`SELECT status FROM stay WHERE id = $1`, [s.stayId])).toEqual([{ status: 'in_house' }]);
  });

  it('the dates of an event change under the same UID: old nights are free after ONE pull, new nights blocked, a stay conflict opens and closes with the dates', async () => {
    // Pins the current rule (owner question in the report): a changed date range is applied at once, not through the
    // release rule that waits for two pulls and 60 minutes when an event disappears.
    // Mutation: in applyPull keep the stored from/to of a known key (do not take the body's dates) -> step (b) leaves
    // [10, 13) blocked and the booking in (b) is refused.
    const t = await r.fd.pricedType('DBL', 1);
    const unitId = t.unitIds[0];
    const feedId = await r.feed(unitId);
    const move = async (from: string, to: string) => {
      r.serveCal(URL_AIRBNB, [['a1', from, to]]);
      await r.due();
      expect((await r.job.runOnce()).pulled).toBe(1);
    };
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
    await r.job.runOnce();
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-13']]);

    // (a) longer
    await move('2026-11-10', '2026-11-15');
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-15']]);
    expect(await r.blocked(t.typeId, '2026-11-10', '2026-11-15')).toEqual([1, 1, 1, 1, 1]);
    expect((await r.events(feedId)).map((e) => [e.from, e.to])).toEqual([['2026-11-10', '2026-11-15']]);

    // (b) moved away: the old nights can be sold at once, the new ones are closed
    await move('2026-11-20', '2026-11-22');
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-20', '2026-11-22']]);
    expect(await r.blocked(t.typeId, '2026-11-10', '2026-11-15')).toEqual([0, 0, 0, 0, 0]);
    const sold = await r.fd.bookStay({ typeId: t.typeId, planId: t.planId, unitId }, '2026-11-10', '2026-11-13');
    const closed = await tryBook(t.planId, unitId, '2026-11-20', '2026-11-21');
    expect([closed.status, closed.body.code]).toEqual([409, 'unit_blocked']);

    // (c) moved back over the stay we just sold: a conflict for its night, the free nights are blocked
    await move('2026-11-12', '2026-11-15');
    expect(await openConflicts()).toEqual([{ kind: 'stay', from: '2026-11-12', to: '2026-11-13', stay_id: sold.stayId, open: true }]);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-13', '2026-11-15']]);

    // (d) moved away again: the conflict closes by itself
    await move('2026-11-20', '2026-11-22');
    expect(await openConflicts()).toEqual([]);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-20', '2026-11-22']]);
    expect(await r.fd.sql(`SELECT status FROM stay WHERE id = $1`, [sold.stayId])).toEqual([{ status: 'expected' }]);
  });

  it('STATUS:CANCELLED over a stay: the blocks go at once, the stay conflict closes, the stay is untouched and the nights can be sold', async () => {
    // Mutation: in applyPull do not release a cancelled key (drop the `cancelled.has` branch) -> the blocks stay and
    // the conflict stays open; the first check after the cancel fails.
    const t = await r.fd.pricedType('DBL', 1);
    const unitId = t.unitIds[0];
    const stay = await r.fd.bookStay({ typeId: t.typeId, planId: t.planId, unitId }, '2026-11-11', '2026-11-12');
    await r.feed(unitId);
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
    await r.job.runOnce();
    expect(await openConflicts()).toHaveLength(1);
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([
      ['2026-11-10', '2026-11-11'],
      ['2026-11-12', '2026-11-13'],
    ]);

    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13', 'CANCELLED']]);
    await r.due();
    await r.job.runOnce();
    expect(await r.blocksOf(unitId)).toEqual([]);
    expect(await openConflicts()).toEqual([]);
    expect(await r.fd.sql(`SELECT status, unit_id FROM stay WHERE id = $1`, [stay.stayId])).toEqual([{ status: 'expected', unit_id: unitId }]);
    const free = await tryBook(t.planId, unitId, '2026-11-10', '2026-11-11');
    expect(free.status).toBe(201);
  });

  it('an event that vanishes from a non-empty feed frees the unit only by the release rule, and its stay conflict closes with it', async () => {
    // Mutation: ICAL_RELEASE_MIN_MINUTES check removed from applyPull (or release at the first miss) -> the blocks are
    // gone at +15 and the first two checks fail.
    const t = await r.fd.pricedType('DBL', 1);
    const unitId = t.unitIds[0];
    await r.fd.bookStay({ typeId: t.typeId, planId: t.planId, unitId }, '2026-11-11', '2026-11-12');
    await r.feed(unitId);
    r.serveCal(URL_AIRBNB, [
      ['a1', '2026-11-10', '2026-11-13'],
      ['keep', '2026-11-25', '2026-11-26'],
    ]);
    await r.job.runOnce();
    r.serveCal(URL_AIRBNB, [['keep', '2026-11-25', '2026-11-26']]);

    for (const minutes of [15, 45]) {
      await r.at(minutes * MIN);
      await r.due();
      await r.job.runOnce();
      expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([
        ['2026-11-10', '2026-11-11'],
        ['2026-11-12', '2026-11-13'],
        ['2026-11-25', '2026-11-26'],
      ]);
      expect(await openConflicts()).toHaveLength(1);
    }
    expect((await tryBook(t.planId, unitId, '2026-11-10', '2026-11-11')).status).toBe(409);

    await r.at(75 * MIN);
    await r.due();
    await r.job.runOnce();
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-25', '2026-11-26']]);
    expect(await openConflicts()).toEqual([]);
    expect((await tryBook(t.planId, unitId, '2026-11-10', '2026-11-11')).status).toBe(201);
  });
});
