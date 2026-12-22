import { addDay, planUnit, type ReconcileInput, type UnitEvent } from './ical-reconciler';

// Pure rule of the reconciler: which nights become a block and which a conflict. The database side
// (locks, UnitBlocksService, inventory) is in test/ical-sync.e2e-spec.ts.

const TODAY = '2026-11-02';
const END = '2028-11-01';
const A = 'feed-a';
const B = 'feed-b';

const ev = (from: string, to: string, extra: Partial<UnitEvent> = {}): UnitEvent => ({
  feedId: A,
  channel: 'airbnb',
  key: `k-${from}`,
  from,
  to,
  reservationId: null,
  ...extra,
});

/** Room on every night unless `days` says otherwise (a unit of its own: total 1). */
function input(events: UnitEvent[], extra: Partial<ReconcileInput> = {}): ReconcileInput {
  const days = new Map<string, { total: number; sold: number; blocked: number }>();
  for (const e of events) for (let n = e.from; n < e.to; n = addDay(n)) days.set(n, { total: 1, sold: 0, blocked: 0 });
  return { events, manual: [], stays: [], days, ownChannelNights: new Set(), bookFrom: TODAY, ...extra };
}

describe('planUnit', () => {
  it('an event 10.-13. is one block [10, 13) of its channel and no conflict', () => {
    expect(planUnit(input([ev('2026-11-10', '2026-11-13')]), TODAY, END)).toEqual({
      blocks: [{ from: '2026-11-10', to: '2026-11-13', channels: ['airbnb'] }],
      conflicts: [],
    });
  });

  it('an event that began yesterday blocks from today; an ended one blocks nothing', () => {
    const plan = planUnit(input([ev('2026-11-01', '2026-11-04'), ev('2026-10-20', '2026-11-02')]), TODAY, END);
    expect(plan.blocks).toEqual([{ from: TODAY, to: '2026-11-04', channels: ['airbnb'] }]);
  });

  it('nights past the horizon are cut off', () => {
    const plan = planUnit(input([ev('2028-10-30', '2028-11-05')]), TODAY, END);
    expect(plan.blocks).toEqual([{ from: '2028-10-30', to: END, channels: ['airbnb'] }]);
  });

  it('nights of our live stay: no block, conflict stay with the stay; the other nights are blocked', () => {
    const stays = [{ id: 'stay-1', reservationId: 'res-1', arrival: '2026-11-11', departure: '2026-11-12' }];
    const plan = planUnit(input([ev('2026-11-10', '2026-11-13')], { stays }), TODAY, END);
    expect(plan.blocks).toEqual([
      { from: '2026-11-10', to: '2026-11-11', channels: ['airbnb'] },
      { from: '2026-11-12', to: '2026-11-13', channels: ['airbnb'] },
    ]);
    expect(plan.conflicts).toEqual([
      { feedId: A, kind: 'stay', from: '2026-11-11', to: '2026-11-12', stayId: 'stay-1', reservationId: 'res-1' },
    ]);
  });

  it("nights of the event's own converted reservation are neither a block nor a conflict", () => {
    const stays = [{ id: 'stay-1', reservationId: 'res-1', arrival: '2026-11-10', departure: '2026-11-13' }];
    const linked = planUnit(input([ev('2026-11-10', '2026-11-13', { reservationId: 'res-1' })], { stays }), TODAY, END);
    expect(linked).toEqual({ blocks: [], conflicts: [] });
    // Control: the same stay under another reservation is a conflict.
    const other = planUnit(input([ev('2026-11-10', '2026-11-13', { reservationId: 'res-2' })], { stays }), TODAY, END);
    expect(other.conflicts.map((c) => c.kind)).toEqual(['stay']);
  });

  it('a converted event moved on the channel: conflict stay on each night only one of them covers; new nights are blocked', () => {
    const stays = [{ id: 'stay-1', reservationId: 'res-1', arrival: '2026-11-10', departure: '2026-11-13' }];
    const longer = planUnit(input([ev('2026-11-10', '2026-11-15', { reservationId: 'res-1' })], { stays }), TODAY, END);
    expect(longer).toEqual({
      blocks: [{ from: '2026-11-13', to: '2026-11-15', channels: ['airbnb'] }],
      conflicts: [{ feedId: A, kind: 'stay', from: '2026-11-13', to: '2026-11-15', stayId: 'stay-1', reservationId: 'res-1' }],
    });
    const shorter = planUnit(input([ev('2026-11-10', '2026-11-12', { reservationId: 'res-1' })], { stays }), TODAY, END);
    expect(shorter).toEqual({
      blocks: [],
      conflicts: [{ feedId: A, kind: 'stay', from: '2026-11-12', to: '2026-11-13', stayId: 'stay-1', reservationId: 'res-1' }],
    });
    // Moved both ways: one conflict per run, in night order.
    const moved = planUnit(input([ev('2026-11-11', '2026-11-14', { reservationId: 'res-1' })], { stays }), TODAY, END);
    expect(moved.conflicts).toEqual([
      { feedId: A, kind: 'stay', from: '2026-11-10', to: '2026-11-11', stayId: 'stay-1', reservationId: 'res-1' },
      { feedId: A, kind: 'stay', from: '2026-11-13', to: '2026-11-14', stayId: 'stay-1', reservationId: 'res-1' },
    ]);
    // An event that began before its stay (converted from today): past nights are not compared.
    const started = planUnit(
      input([ev('2026-11-01', '2026-11-04', { reservationId: 'res-1' })], {
        stays: [{ id: 'stay-1', reservationId: 'res-1', arrival: TODAY, departure: '2026-11-04' }],
      }),
      TODAY,
      END,
    );
    expect(started).toEqual({ blocks: [], conflicts: [] });
    // After an evening close the stay starts on the business day (bookFrom): tonight is not compared.
    const closed = input([ev(TODAY, '2026-11-05', { reservationId: 'res-1' })], {
      stays: [{ id: 'stay-1', reservationId: 'res-1', arrival: '2026-11-03', departure: '2026-11-05' }],
      bookFrom: '2026-11-03',
    });
    expect(planUnit(closed, TODAY, END).conflicts).toEqual([]);
    // Control: compared from today, tonight is a difference.
    expect(planUnit({ ...closed, bookFrom: TODAY }, TODAY, END).conflicts).toEqual([
      { feedId: A, kind: 'stay', from: TODAY, to: '2026-11-03', stayId: 'stay-1', reservationId: 'res-1' },
    ]);
  });

  it('a manual block wins over the event: conflict manual_block, no block on those nights', () => {
    const plan = planUnit(input([ev('2026-11-10', '2026-11-13')], { manual: [{ from: '2026-11-12', to: '2026-11-20' }] }), TODAY, END);
    expect(plan.blocks).toEqual([{ from: '2026-11-10', to: '2026-11-12', channels: ['airbnb'] }]);
    expect(plan.conflicts).toEqual([
      { feedId: A, kind: 'manual_block', from: '2026-11-12', to: '2026-11-13', stayId: null, reservationId: null },
    ]);
  });

  it("a full scope is type_full; the unit's own channel block does not count against it", () => {
    const events = [ev('2026-11-10', '2026-11-12')];
    const full = input(events);
    full.days.set('2026-11-10', { total: 2, sold: 2, blocked: 0 });
    full.days.set('2026-11-11', { total: 2, sold: 1, blocked: 1 });
    // 11.: the one blocked is this unit's own channel block, so the night is still ours to keep.
    full.ownChannelNights.add('2026-11-11');
    const plan = planUnit(full, TODAY, END);
    expect(plan.blocks).toEqual([{ from: '2026-11-11', to: '2026-11-12', channels: ['airbnb'] }]);
    expect(plan.conflicts).toEqual([
      { feedId: A, kind: 'type_full', from: '2026-11-10', to: '2026-11-11', stayId: null, reservationId: null },
    ]);
  });

  it('two channels on one night: one block with both, a channels_overlap conflict for each feed; runs split where the set changes', () => {
    const plan = planUnit(
      input([ev('2026-11-10', '2026-11-12'), ev('2026-11-11', '2026-11-13', { feedId: B, channel: 'booking', key: 'kb' })]),
      TODAY,
      END,
    );
    expect(plan.blocks).toEqual([
      { from: '2026-11-10', to: '2026-11-11', channels: ['airbnb'] },
      { from: '2026-11-11', to: '2026-11-12', channels: ['airbnb', 'booking'] },
      { from: '2026-11-12', to: '2026-11-13', channels: ['booking'] },
    ]);
    expect(plan.conflicts).toEqual([
      { feedId: A, kind: 'channels_overlap', from: '2026-11-11', to: '2026-11-12', stayId: null, reservationId: null },
      { feedId: B, kind: 'channels_overlap', from: '2026-11-11', to: '2026-11-12', stayId: null, reservationId: null },
    ]);
  });

  it('owner decision 1: a unit with no iCal event (no feed, a channel without the option) gets no block and no conflict, even on a sold-out night', () => {
    const none = input([]);
    none.days.set('2026-11-10', { total: 1, sold: 1, blocked: 0 });
    expect(planUnit(none, TODAY, END)).toEqual({ blocks: [], conflicts: [] });
    // Only the channel that has an event is named; booking has no feed here and appears nowhere.
    const plan = planUnit(input([ev('2026-11-10', '2026-11-12')]), TODAY, END);
    expect(plan.blocks.map((b) => b.channels)).toEqual([['airbnb']]);
  });

  it('two events of one feed back to back make one block', () => {
    const plan = planUnit(input([ev('2026-11-10', '2026-11-12'), ev('2026-11-12', '2026-11-14')]), TODAY, END);
    expect(plan.blocks).toEqual([{ from: '2026-11-10', to: '2026-11-14', channels: ['airbnb'] }]);
  });
});
