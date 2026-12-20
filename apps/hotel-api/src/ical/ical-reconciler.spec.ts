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
  return { events, manual: [], stays: [], days, ownChannelNights: new Set(), ...extra };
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

  it('two events of one feed back to back make one block', () => {
    const plan = planUnit(input([ev('2026-11-10', '2026-11-12'), ev('2026-11-12', '2026-11-14')]), TODAY, END);
    expect(plan.blocks).toEqual([{ from: '2026-11-10', to: '2026-11-14', channels: ['airbnb'] }]);
  });
});
