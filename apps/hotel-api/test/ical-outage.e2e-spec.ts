import { NOW } from './front-desk';
import { cal, createRig, MIN, PUBLIC_ADDR, URL_AIRBNB, URL_AIRBNB_B, URL_BOOKING, type Ev, type IcalRig } from './ical-rig';

// A channel that stops answering, answers with rubbish or answers empty (phase 4i). What the code does
// today, read from ical-sync.scheduler.ts and ical-release.ts, not what one would wish:
//  - a failed pull (any code) never touches events, blocks or last_ok_at; it only counts an error and backs off;
//  - the feed shows `failing` and the code; the old occupancy stays until reliable reads say otherwise;
//  - a valid but empty calendar is a SUCCESSFUL read (status ok): it releases only after 3 empty pulls and 60 minutes.
// Every test names a mutation that makes it fail. They were reasoned from the code and not executed (no pnpm,
// no database on the machine this was written on); CI is the first run.

const GOOD: Ev[] = [
  ['a1', '2026-11-10', '2026-11-13'],
  ['a2', '2026-11-20', '2026-11-22'],
];
/** Nights that only a body we must NOT apply carries. */
const NEW_EVENT: Ev = ['new', '2026-12-01', '2026-12-03'];

describe('iCal channel outages and recovery (e2e)', () => {
  let r: IcalRig;
  beforeAll(async () => {
    r = await createRig();
  });
  afterAll(async () => {
    await r?.close();
  });
  beforeEach(() => r.setUp());
  afterEach(() => jest.restoreAllMocks());

  type Scenario = [name: string, code: string, arrange: (rig: IcalRig) => void];
  const scenarios: Scenario[] = [
    ['HTTP 500', 'http_status', (rig) => rig.serve(URL_AIRBNB, { status: 500 })],
    ['HTTP 404 (the channel dropped the listing)', 'http_status', (rig) => rig.serve(URL_AIRBNB, { status: 404 })],
    ['a login page served with 200', 'not_icalendar', (rig) => rig.serve(URL_AIRBNB, { status: 200, body: '<html><body>Prijava</body></html>' })],
    ['a zero-byte 200 (not a valid empty calendar)', 'not_icalendar', (rig) => rig.serve(URL_AIRBNB, { status: 200 })],
    [
      'a calendar cut off before END:VCALENDAR that carries a new event',
      'truncated',
      (rig) => rig.serve(URL_AIRBNB, { status: 200, body: cal([...GOOD, NEW_EVENT]).replace('END:VCALENDAR\r\n', '') }),
    ],
    [
      'more than 5 000 events',
      'too_many_events',
      (rig) =>
        rig.serveCal(
          URL_AIRBNB,
          Array.from({ length: 5001 }, (_, i): Ev => [`u${i}`, NEW_EVENT[1], NEW_EVENT[2]]),
        ),
    ],
    [
      'the resolver returns no address',
      'dns_failed',
      (rig) => {
        rig.lookupAddrs = [];
      },
    ],
    [
      'a connection reset',
      'network',
      (rig) => {
        rig.requestError = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
      },
    ],
    [
      'a certificate error',
      'tls_failed',
      (rig) => {
        rig.requestError = Object.assign(new Error('cert'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
      },
    ],
    [
      'the transport reports a timeout (the 15 s timer itself is covered in safe-fetch.spec.ts)',
      'timeout',
      (rig) => {
        jest.spyOn(rig.fetcher, 'get').mockResolvedValue({ ok: false, error: 'timeout' });
      },
    ],
    ['a 304 although we sent no validators', 'http_status', (rig) => rig.serve(URL_AIRBNB, { status: 304 })],
  ];

  it.each(scenarios)(
    '%s: the old occupancy stays, last_ok_at does not move, the feed shows the code; the next good pull clears it',
    async (_name, code, arrange) => {
      // Mutation (1): failureUpdate in ical-sync.scheduler.ts also sets last_ok_at = now -> the last_ok_at checks fail.
      // Mutation (2): apply() treats a failed pull as a body (calls applyPull with an empty body and clean = true) ->
      //   the events change to in_last_body = false and the in_last_body check fails.
      // Mutation (3): failureUpdate does not store last_error_code -> the code checks fail.
      const unitId = await r.untypedUnit();
      const feedId = await r.feed(unitId);
      r.serveCal(URL_AIRBNB, GOOD); // no etag: the feed holds no validators
      expect(await r.job.runOnce()).toEqual({ pulled: 1, reconciled: 0, exported: 0 });
      const blocks0 = await r.blocksOf(unitId);
      expect(blocks0.map((b) => [b.from, b.to])).toEqual([
        ['2026-11-10', '2026-11-13'],
        ['2026-11-20', '2026-11-22'],
      ]);
      const audit0 = await r.auditCount();

      arrange(r);
      await r.at(15 * MIN);
      expect((await r.job.runOnce()).pulled).toBe(1); // a failed pull still counts as a pull

      const row = await r.feedRow(feedId);
      expect([row.last_error_code, row.consecutive_errors, row.last_outcome]).toEqual([code, 1, 'failed']);
      expect(row.last_ok_at?.getTime()).toBe(NOW.getTime());
      expect(row.next_pull_at.getTime()).toBe(NOW.getTime() + 30 * MIN); // 15 min after the failed attempt (first backoff)
      expect(await r.blocksOf(unitId)).toEqual(blocks0);
      expect(await r.blocked(unitId, '2026-11-10', '2026-11-13')).toEqual([1, 1, 1]);
      // Positive control for "nothing of the failed body was applied": its nights are free.
      expect(await r.blocked(unitId, '2026-12-01', '2026-12-03')).toEqual([0, 0]);
      expect((await r.events(feedId)).map((e) => [e.from, e.in_last_body, e.missing_count])).toEqual([
        ['2026-11-10', true, 0],
        ['2026-11-20', true, 0],
      ]);
      expect(await r.auditCount()).toBe(audit0);
      const view = await r.view(feedId);
      expect([view.status, view.lastErrorCode, view.lastSuccessAt, view.consecutiveErrors, view.activeEvents]).toEqual([
        'failing',
        code,
        NOW.toISOString(),
        1,
        2,
      ]);

      // Recovery: the same good calendar again.
      jest.restoreAllMocks();
      r.requestError = null;
      r.lookupAddrs = [{ address: PUBLIC_ADDR, family: 4 }];
      r.serveCal(URL_AIRBNB, GOOD);
      await r.at(30 * MIN);
      await r.due();
      expect((await r.job.runOnce()).pulled).toBe(1);
      const ok = await r.feedRow(feedId);
      expect([ok.last_error_code, ok.consecutive_errors, ok.last_outcome]).toEqual([null, 0, 'ok']);
      expect(ok.last_ok_at?.getTime()).toBe(NOW.getTime() + 30 * MIN);
      expect(ok.next_pull_at.getTime()).toBe(NOW.getTime() + 45 * MIN);
      expect((await r.view(feedId)).status).toBe('ok');
      expect(await r.blocksOf(unitId)).toEqual(blocks0); // the same blocks, not remade
      expect(await r.auditCount()).toBe(audit0);
    },
  );

  it('one channel failing does not touch the other channel of the unit, nor the same channel on another unit', async () => {
    // Mutation: in apply() make a failed pull reconcile the unit with the failed feed's events dropped (or call
    // failureUpdate for every feed of the unit) -> the failing feed's block [10, 13) disappears or the others show errors.
    const unitA = await r.untypedUnit('Apartman A');
    const unitB = await r.untypedUnit('Apartman B');
    const airA = await r.feed(unitA, 'airbnb', URL_AIRBNB);
    const bookA = await r.feed(unitA, 'booking', URL_BOOKING);
    const airB = await r.feed(unitB, 'airbnb', URL_AIRBNB_B);
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
    r.serveCal(URL_BOOKING, [['b1', '2026-11-20', '2026-11-22']]);
    r.serveCal(URL_AIRBNB_B, [['c1', '2026-11-10', '2026-11-12']]);
    expect((await r.job.runOnce()).pulled).toBe(3);

    // In one tick: Airbnb of A fails; Booking of A moves its event; Airbnb of B gains an event.
    r.serve(URL_AIRBNB, { status: 500 });
    r.serveCal(URL_BOOKING, [['b1', '2026-11-20', '2026-11-24']]);
    r.serveCal(URL_AIRBNB_B, [
      ['c1', '2026-11-10', '2026-11-12'],
      ['c2', '2026-11-15', '2026-11-16'],
    ]);
    await r.at(15 * MIN);
    expect((await r.job.runOnce()).pulled).toBe(3);

    expect((await r.blocksOf(unitA)).map((b) => [b.from, b.to])).toEqual([
      ['2026-11-10', '2026-11-13'],
      ['2026-11-20', '2026-11-24'],
    ]);
    expect(await r.links(unitA)).toEqual([
      { from: '2026-11-10', channels: ['airbnb'] },
      { from: '2026-11-20', channels: ['booking'] },
    ]);
    expect((await r.blocksOf(unitB)).map((b) => [b.from, b.to])).toEqual([
      ['2026-11-10', '2026-11-12'],
      ['2026-11-15', '2026-11-16'],
    ]);
    const v = [await r.view(airA), await r.view(bookA), await r.view(airB)];
    expect(v.map((x) => [x.status, x.lastErrorCode, x.consecutiveErrors])).toEqual([
      ['failing', 'http_status', 1],
      ['ok', null, 0],
      ['ok', null, 0],
    ]);
  });

  it('a long outage keeps the occupancy; the first clean read after it is only the FIRST miss of a vanished event', async () => {
    // Mutation: failureUpdate (or apply on failure) resets or advances the miss counters, or the release rule in
    // ical-release.ts drops the 60 minute check -> a1 would be released at the recovery pull and the first block check fails.
    const unitId = await r.untypedUnit();
    const feedId = await r.feed(unitId);
    r.serveCal(URL_AIRBNB, GOOD);
    await r.job.runOnce();
    r.serve(URL_AIRBNB, { status: 500 });

    let last = NOW.getTime();
    for (let i = 0; i < 4; i++) {
      last = (await r.feedRow(feedId)).next_pull_at.getTime();
      await r.fd.travel(new Date(last));
      expect((await r.job.runOnce()).pulled).toBe(1);
    }
    expect(last).toBe(NOW.getTime() + 120 * MIN); // pulls at +15, +30, +60, +120: the outage is two hours old
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([
      ['2026-11-10', '2026-11-13'],
      ['2026-11-20', '2026-11-22'],
    ]);
    // "Failing" wins over "stale", and lastSuccessAt still says since when the state is old.
    const stale = await r.view(feedId);
    expect([stale.status, stale.consecutiveErrors, stale.lastSuccessAt]).toEqual(['failing', 4, NOW.toISOString()]);

    // The channel is back, a1 is no longer in the calendar and a3 is new.
    const recovered = NOW.getTime() + 240 * MIN;
    r.serveCal(URL_AIRBNB, [
      ['a2', '2026-11-20', '2026-11-22'],
      ['a3', '2026-11-25', '2026-11-27'],
    ]);
    await r.fd.travel(new Date(recovered));
    expect((await r.job.runOnce()).pulled).toBe(1);
    const ok = await r.feedRow(feedId);
    expect([ok.last_error_code, ok.consecutive_errors, ok.last_ok_at?.getTime()]).toEqual([null, 0, recovered]);
    // a3 is blocked at once; a1 is still blocked: it has missed once, 0 minutes ago.
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([
      ['2026-11-10', '2026-11-13'],
      ['2026-11-20', '2026-11-22'],
      ['2026-11-25', '2026-11-27'],
    ]);
    expect((await r.events(feedId)).map((e) => [e.from, e.in_last_body, e.missing_count])).toEqual([
      ['2026-11-10', false, 1],
      ['2026-11-20', true, 0],
      ['2026-11-25', true, 0],
    ]);

    // 15 minutes later: a second miss, but not 60 minutes since the first one.
    await r.at(255 * MIN);
    await r.due();
    await r.job.runOnce();
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-13')).toEqual([1, 1, 1]);
    // 60 minutes after the first clean miss: released.
    await r.at(300 * MIN);
    await r.due();
    await r.job.runOnce();
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([
      ['2026-11-20', '2026-11-22'],
      ['2026-11-25', '2026-11-27'],
    ]);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-13')).toEqual([0, 0, 0]);
  });

  it('a miss, then an outage, then a clean miss 60+ minutes after the first one releases at once (failures do not reset the counter)', async () => {
    // Pins the current rule. Mutation: failureUpdate zeroes missing_count / first_missing_at (e.g. apply() deletes the
    // feed's ical_event rows on failure) -> a1 would still be blocked after the last pull.
    const unitId = await r.untypedUnit();
    await r.feed(unitId);
    r.serveCal(URL_AIRBNB, GOOD);
    await r.job.runOnce();
    r.serveCal(URL_AIRBNB, [['a2', '2026-11-20', '2026-11-22']]);
    await r.at(15 * MIN);
    await r.job.runOnce(); // first miss of a1 at +15
    expect(await r.blocksOf(unitId)).toHaveLength(2);

    r.serve(URL_AIRBNB, { status: 500 });
    for (const t of [30, 60]) {
      await r.at(t * MIN);
      await r.due();
      await r.job.runOnce();
    }
    expect(await r.blocksOf(unitId)).toHaveLength(2);

    r.serveCal(URL_AIRBNB, [['a2', '2026-11-20', '2026-11-22']]);
    await r.at(90 * MIN); // 75 min after the first miss, second clean miss
    await r.due();
    await r.job.runOnce();
    expect((await r.blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-20', '2026-11-22']]);
  });

  it('an empty but valid calendar is a successful read (status ok); three empty pulls and 60 minutes release everything', async () => {
    // Mutation: ICAL_EMPTY_CONFIRM_PULLS 3 -> 1 or the 60 minute test in ical-release.ts removed -> the block
    // is gone after the first empty pull and the check at +45 fails.
    const unitId = await r.untypedUnit();
    const feedId = await r.feed(unitId);
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
    await r.job.runOnce();
    r.serveCal(URL_AIRBNB, []);

    for (const t of [15, 30, 45]) {
      await r.at(t * MIN);
      await r.due();
      await r.job.runOnce();
    }
    const held = await r.feedRow(feedId);
    expect([held.empty_streak, held.first_empty_at?.getTime(), held.last_error_code]).toEqual([3, NOW.getTime() + 15 * MIN, null]);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-13')).toEqual([1, 1, 1]);
    // The feed looks healthy: an empty body is a read, not an error. (Owner question in the report.)
    const view = await r.view(feedId);
    expect([view.status, view.activeEvents]).toEqual(['ok', 1]);

    await r.at(75 * MIN); // 60 minutes after the first empty pull
    await r.due();
    await r.job.runOnce();
    expect(await r.blocksOf(unitId)).toEqual([]);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-13')).toEqual([0, 0, 0]);
    expect(await r.events(feedId)).toEqual([]);
    const after = await r.feedRow(feedId);
    expect([after.empty_streak, after.first_empty_at]).toEqual([0, null]);
  });

  it('a failed pull between empty pulls is not an empty pull: two empty pulls 61 minutes apart do not release', async () => {
    // Mutation: apply() hands a failed pull to applyPull as an empty clean body -> the failure at +30 is streak 2,
    // the pull at +76 is streak 3 with 61 minutes, and the block is released there; the check at +76 fails.
    const unitId = await r.untypedUnit();
    const feedId = await r.feed(unitId);
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
    await r.job.runOnce();

    r.serveCal(URL_AIRBNB, []);
    await r.at(15 * MIN);
    await r.job.runOnce(); // empty pull 1
    r.serve(URL_AIRBNB, { status: 500 });
    await r.at(30 * MIN);
    await r.due();
    await r.job.runOnce(); // failure
    r.serveCal(URL_AIRBNB, []);
    await r.at(76 * MIN);
    await r.due();
    await r.job.runOnce(); // empty pull 2, 61 minutes after the first
    expect((await r.feedRow(feedId)).empty_streak).toBe(2);
    expect(await r.blocked(unitId, '2026-11-10', '2026-11-13')).toEqual([1, 1, 1]);

    await r.at(77 * MIN);
    await r.due();
    await r.job.runOnce(); // empty pull 3
    expect(await r.blocksOf(unitId)).toEqual([]);
  });

  it('an empty pull and then the events again: nothing is remade, the empty counter goes back to zero', async () => {
    // Mutation: in ical-release.ts do not reset the counters when the events are back (nextCounters = reset removed) ->
    // empty_streak stays 1 and first_empty_at stays set.
    const unitId = await r.untypedUnit();
    const feedId = await r.feed(unitId);
    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
    await r.job.runOnce();
    const [block] = await r.blocksOf(unitId);
    const audit0 = await r.auditCount();

    r.serveCal(URL_AIRBNB, []);
    await r.at(15 * MIN);
    await r.job.runOnce();
    expect((await r.feedRow(feedId)).empty_streak).toBe(1);

    r.serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
    await r.at(30 * MIN);
    await r.due();
    await r.job.runOnce();
    const row = await r.feedRow(feedId);
    expect([row.empty_streak, row.first_empty_at]).toEqual([0, null]);
    expect((await r.events(feedId)).map((e) => [e.in_last_body, e.missing_count])).toEqual([[true, 0]]);
    expect((await r.blocksOf(unitId)).map((b) => b.id)).toEqual([block.id]);
    expect(await r.auditCount()).toBe(audit0);
  });
});
