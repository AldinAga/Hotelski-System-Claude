import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { Readable } from 'node:stream';
import { IcalFetcher, IcalSyncScheduler } from '../src/ical/ical-sync.scheduler';
import { DAY_MS, NOW, startFrontDesk, type FrontDesk } from './front-desk';

// The front-desk calendar and the conflict list of iCal (phase 4i, Task 9) against a real database.
// Events arrive through the real pull (IcalSyncScheduler) with a fake resolver and transport, as in
// ical-convert.e2e-spec.ts: no network.

const MODULES = ['hotel.core', 'hotel.folio', 'hotel.channels'];
const URL_AIRBNB = 'https://cal.example.test/airbnb/SECRET-9c2e.ics';
const PUBLIC_ADDR = '93.184.216.34';
const RANGE = '/calendar?from=2026-11-02&to=2026-11-20';

type LookupHook = (host: string, opts: object, cb: (err: Error | null, address: unknown, family?: number) => void) => void;
type RequestFn = typeof import('node:https').request;
type Bar = Record<string, unknown> & { kind: string };

/** A calendar with all-day events: [uid, first night, first free night, status?]. */
const cal = (events: Array<[string, string, string, string?]>): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//test//EN',
    ...events.flatMap(([uid, from, to, status]) => [
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTART;VALUE=DATE:${from.split('-').join('')}`,
      `DTEND;VALUE=DATE:${to.split('-').join('')}`,
      ...(status ? [`STATUS:${status}`] : []),
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
    '',
  ].join('\r\n');

describe('iCal in the calendar and the conflict list (e2e)', () => {
  let fd: FrontDesk;
  let job: IcalSyncScheduler;
  let fetcher: IcalFetcher;
  let body: string;

  const fakeRequest = (options: RequestOptions, cb: (res: IncomingMessage) => void) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    req.destroy = () => undefined;
    req.end = () => {
      (options.lookup as unknown as LookupHook)(String(options.hostname), {}, (err) => {
        if (err) {
          req.emit('error', err);
          return;
        }
        const res = Object.assign(Readable.from([Buffer.from(body)]), { statusCode: 200, headers: {} });
        cb(res as unknown as IncomingMessage);
      });
    };
    return req;
  };

  beforeAll(async () => {
    fd = await startFrontDesk();
    job = fd.app.get(IcalSyncScheduler);
    fetcher = fd.app.get(IcalFetcher);
  });
  afterAll(async () => {
    await fd?.close();
  });
  beforeEach(async () => {
    await fd.reset({ modules: MODULES });
    body = cal([]);
    fetcher.deps = {
      lookup: async () => [{ address: PUBLIC_ADDR, family: 4 as const }],
      request: fakeRequest as unknown as RequestFn,
    };
  });

  async function feed(unitId: string): Promise<string> {
    const res = await fd.post('/ical/feeds', { unitId, direction: 'import', channel: 'airbnb', url: URL_AIRBNB }, fd.manager);
    expect(res.status).toBe(201);
    return res.body.feed.id as string;
  }
  /** Serves the calendar (to every feed) and pulls every import feed now. */
  async function pull(events: Array<[string, string, string, string?]>, feeds = 1): Promise<void> {
    body = cal(events);
    await fd.sql(`UPDATE ical_feed SET next_pull_at = '2000-01-01', lease_until = NULL`);
    expect((await job.runOnce()).pulled).toBe(feeds);
  }
  /** The stored key of the feed's event that starts on `from` (read from the database, not recomputed). */
  const keyOf = async (feedId: string, from: string) =>
    (await fd.sql<{ key: string }>(`SELECT key FROM ical_event WHERE feed_id = $1 AND night_from = $2::date`, [feedId, from]))[0].key;
  const numberOf = async (reservationId: string) =>
    (await fd.sql<{ number: string }>(`SELECT number FROM reservation WHERE id = $1`, [reservationId]))[0].number;
  const unitName = async (unitId: string) => (await fd.sql<{ name: string }>(`SELECT name FROM unit WHERE id = $1`, [unitId]))[0].name;
  const barsOf = async (unitId: string, cookie = fd.receptionist): Promise<Bar[]> => {
    const res = await fd.get(RANGE, cookie);
    expect(res.status).toBe(200);
    return res.body.units.find((u: { id: string }) => u.id === unitId).bars as Bar[];
  };
  const openConflicts = async (cookie = fd.receptionist) => {
    const res = await fd.get('/ical/conflicts?status=open', cookie);
    expect(res.status).toBe(200);
    return res.body as Array<Record<string, unknown>>;
  };
  const convert = (feedId: string, key: string, planId: string) =>
    fd.post(`/ical/events/${feedId}/${key}/convert`, { holder: { firstName: 'Ana', lastName: 'Anić' }, adults: 2, ratePlanId: planId });

  /** A converted Airbnb event cancelled on the channel: one open cancelled_on_channel. */
  async function cancelledOnChannel() {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    const feedId = await feed(unitId);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const res = await convert(feedId, await keyOf(feedId, '2026-11-10'), t.planId);
    expect(res.status).toBe(201);
    await pull([['a1', '2026-11-10', '2026-11-13', 'CANCELLED']]);
    const [c] = await fd.sql<{ id: string; kind: string }>(`SELECT id, kind FROM ical_conflict WHERE resolved_at IS NULL`);
    expect(c.kind).toBe('cancelled_on_channel');
    return { unitId, feedId, conflictId: c.id, reservationId: res.body.reservationId as string, number: res.body.number as string };
  }

  it('blok sa kanala u kalendaru nosi channels [airbnb] i ključ događaja; ručni blok ne nosi polje', async () => {
    const t = await fd.pricedType('DBL', 2);
    const [unitA, unitB] = t.unitIds;
    const feedId = await feed(unitA);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const manual = await fd.post(`/units/${unitB}/blocks`, { from: '2026-11-05', to: '2026-11-07', reason: 'maintenance' }, fd.manager);
    expect(manual.status).toBe(201);
    const key = await keyOf(feedId, '2026-11-10');

    expect(await barsOf(unitA)).toEqual([
      {
        kind: 'block',
        blockId: expect.any(String),
        from: '2026-11-10',
        to: '2026-11-13',
        reason: 'channel',
        channels: ['airbnb'],
        events: [{ feedId, key, channel: 'airbnb', from: '2026-11-10', to: '2026-11-13' }],
      },
    ]);
    const [manualBar] = await barsOf(unitB);
    expect(manualBar).toEqual({ kind: 'block', blockId: manual.body.id, from: '2026-11-05', to: '2026-11-07', reason: 'maintenance' });
    expect(manualBar).not.toHaveProperty('channels');
    expect(manualBar).not.toHaveProperty('events');

    // Housekeeping sees whose block it is, but gets no event keys (it cannot convert).
    const [hk] = await barsOf(unitA, fd.housekeeping);
    expect([hk.reason, hk.channels, hk.events]).toEqual(['channel', ['airbnb'], []]);

    // The key from the calendar is the one convert takes: the block becomes our stay.
    const [event] = (await barsOf(unitA))[0].events as Array<{ feedId: string; key: string }>;
    const res = await convert(event.feedId, event.key, t.planId);
    expect(res.status).toBe(201);
    const after = await barsOf(unitA);
    expect(after.map((b) => [b.kind, b.reservationId])).toEqual([['stay', res.body.reservationId]]);
    expect(after[0]).not.toHaveProperty('icalConflict');
  });

  it('only events convert would take are offered: not an ended one, not one missing from the last body', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    const feedId = await feed(unitId);
    // Two days ago: one stay that ends today, one that is still on, one ahead.
    fd.setNow(new Date(NOW.getTime() - 2 * DAY_MS));
    await pull([
      ['ended', '2026-10-31', '2026-11-02'],
      ['on', '2026-10-31', '2026-11-04'],
      ['ahead', '2026-11-10', '2026-11-13'],
    ]);
    fd.setNow(NOW);
    const keyEnding = async (to: string) =>
      (await fd.sql<{ key: string }>(`SELECT key FROM ical_event WHERE feed_id = $1 AND night_to = $2::date`, [feedId, to]))[0].key;
    const offered = async () => {
      const res = await fd.get('/calendar?from=2026-10-25&to=2026-11-20');
      const bars = res.body.units.find((u: { id: string }) => u.id === unitId).bars as Bar[];
      return bars.flatMap((b) => (b.events as Array<{ key: string }> | undefined) ?? []).map((e) => e.key).sort();
    };

    // No pull yet today: 'ended' is still stored (the next pull drops it), but its last night was yesterday.
    expect(await fd.sql(`SELECT count(*)::int AS n FROM ical_event WHERE feed_id = $1`, [feedId])).toEqual([{ n: 3 }]);
    expect(await offered()).toEqual([await keyEnding('2026-11-04'), await keyEnding('2026-11-13')].sort());

    // 'ahead' leaves a non-empty feed once: still stored and blocked (release needs 2 misses), not in the last body.
    const ahead = await keyEnding('2026-11-13');
    await pull([['on', '2026-10-31', '2026-11-04']]);
    const [row] = await fd.sql<{ in_last_body: boolean }>(`SELECT in_last_body FROM ical_event WHERE key = $1`, [ahead]);
    expect(row.in_last_body).toBe(false);
    expect(await offered()).toEqual([await keyEnding('2026-11-04')]);
  });

  it('without hotel.channels in a valid licence (expired: safe mode) the channel blocks stay, with no events to convert', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    await feed(unitId);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    expect(((await barsOf(unitId))[0].events as unknown[]).length).toBe(1);
    fd.shiftLicence(400 * DAY_MS);
    expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
    const [bar] = await barsOf(unitId);
    expect([bar.reason, bar.channels, bar.events]).toEqual(['channel', ['airbnb'], []]);
  });

  it('each channel block carries only the events of its own unit', async () => {
    const t = await fd.pricedType('DBL', 2);
    const [unitA, unitB] = t.unitIds;
    const feedA = await feed(unitA);
    const feedB = await feed(unitB);
    // Both feeds serve the same nights: two blocks on two units, each with its own feed's event.
    await pull([['a1', '2026-11-10', '2026-11-13']], 2);
    const [barA] = await barsOf(unitA);
    const [barB] = await barsOf(unitB);
    expect((barA.events as Array<{ feedId: string }>).map((e) => e.feedId)).toEqual([feedA]);
    expect((barB.events as Array<{ feedId: string }>).map((e) => e.feedId)).toEqual([feedB]);
  });

  it('konflikt na listi sa brojem naše rezervacije; traka tog boravka nosi icalConflict, druga ne', async () => {
    const t = await fd.pricedType('DBL', 2);
    const [unitA, unitB] = t.unitIds;
    const ours = await fd.bookStay({ typeId: t.typeId, planId: t.planId, unitId: unitA }, '2026-11-12', '2026-11-14');
    const other = await fd.bookStay({ typeId: t.typeId, planId: t.planId, unitId: unitB }, '2026-11-12', '2026-11-14');
    const feedId = await feed(unitA);
    await pull([['a1', '2026-11-10', '2026-11-13']]);

    expect(await openConflicts()).toEqual([
      {
        id: expect.any(String),
        feedId,
        unitId: unitA,
        unitName: await unitName(unitA),
        channel: 'airbnb',
        kind: 'stay',
        nightFrom: '2026-11-12',
        nightTo: '2026-11-13',
        stayId: ours.stayId,
        reservationId: ours.reservationId,
        reservationNumber: await numberOf(ours.reservationId),
        detectedAt: expect.any(String),
      },
    ]);

    const stayA = (await barsOf(unitA)).find((b) => b.kind === 'stay');
    expect(stayA).toMatchObject({ stayId: ours.stayId, icalConflict: true });
    const stayB = (await barsOf(unitB)).find((b) => b.kind === 'stay');
    expect(stayB).toMatchObject({ stayId: other.stayId });
    expect(stayB).not.toHaveProperty('icalConflict');
  });

  it('receptionist vidi listu, housekeeping 403; bez hotel.channels 403 module_not_licensed; nepoznat status 422', async () => {
    for (const cookie of [fd.owner, fd.manager, fd.receptionist]) {
      expect((await fd.get('/ical/conflicts', cookie)).status).toBe(200);
    }
    const hk = await fd.get('/ical/conflicts?status=open', fd.housekeeping);
    expect([hk.status, hk.body.code]).toEqual([403, 'forbidden_role']);
    const bad = await fd.get('/ical/conflicts?status=all');
    expect([bad.status, bad.body.code, bad.body.details?.field]).toEqual([422, 'validation_failed', 'status']);

    await fd.reset({ modules: ['hotel.core', 'hotel.folio'] });
    const off = await fd.get('/ical/conflicts?status=open');
    expect([off.status, off.body.code]).toEqual([403, 'module_not_licensed']);
  });

  it('Otkazano na kanalu?: na listi sa rezervacijom, boravak označen; recepcija zatvara stavku (204, audit), drugi poziv ne menja ništa', async () => {
    const c = await cancelledOnChannel();
    expect(await openConflicts()).toEqual([
      expect.objectContaining({
        id: c.conflictId,
        kind: 'cancelled_on_channel',
        stayId: null,
        reservationId: c.reservationId,
        reservationNumber: c.number,
        nightFrom: '2026-11-10',
        nightTo: '2026-11-13',
      }),
    ]);
    // cancelled_on_channel names the reservation, not the stay: the stay bar is marked through it.
    expect(await barsOf(c.unitId)).toEqual([expect.objectContaining({ kind: 'stay', reservationId: c.reservationId, icalConflict: true })]);

    const hk = await fd.post(`/ical/conflicts/${c.conflictId}/resolve`, {}, fd.housekeeping);
    expect([hk.status, hk.body.code]).toEqual([403, 'forbidden_role']);
    expect(await openConflicts()).toHaveLength(1);

    expect((await fd.post(`/ical/conflicts/${c.conflictId}/resolve`)).status).toBe(204);
    expect((await fd.post(`/ical/conflicts/${c.conflictId}/resolve`)).status).toBe(204);
    expect(await openConflicts()).toEqual([]);
    expect(await barsOf(c.unitId)).toEqual([expect.not.objectContaining({ icalConflict: true })]);
    const audit = await fd.sql<{ entity_id: string }>(`SELECT entity_id FROM audit_log WHERE action = 'ical.conflict_resolve'`);
    expect(audit).toEqual([{ entity_id: c.conflictId }]);
    // Our reservation is untouched: cancelling it is the reservation page's job.
    const [r] = await fd.sql<{ status: string }>(`SELECT status FROM reservation WHERE id = $1`, [c.reservationId]);
    expect(r.status).toBe('confirmed');
  });

  it('konflikt koji sinhronizacija zatvara sama: 409 ical_conflict_automatic i ostaje otvoren; nepoznat ili neispravan id 404', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    await fd.bookStay({ typeId: t.typeId, planId: t.planId, unitId }, '2026-11-12', '2026-11-14');
    await feed(unitId);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const [c] = await openConflicts();
    expect(c.kind).toBe('stay');

    const res = await fd.post(`/ical/conflicts/${c.id as string}/resolve`);
    expect([res.status, res.body.code]).toEqual([409, 'ical_conflict_automatic']);
    expect((await openConflicts()).map((x) => x.id)).toEqual([c.id]);

    for (const id of ['77777777-7777-4777-8777-777777777777', 'x']) {
      const nf = await fd.post(`/ical/conflicts/${id}/resolve`);
      expect([nf.status, nf.body.code]).toEqual([404, 'ical_conflict_not_found']);
    }
  });

  it('siguran režim: lista se čita, zatvaranje stavke je 403 safe_mode_blocked', async () => {
    const c = await cancelledOnChannel();
    fd.shiftLicence(400 * DAY_MS);
    expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
    expect((await openConflicts()).map((x) => x.id)).toEqual([c.conflictId]);
    const res = await fd.post(`/ical/conflicts/${c.conflictId}/resolve`);
    expect([res.status, res.body.code]).toEqual([403, 'safe_mode_blocked']);
    expect(await openConflicts()).toHaveLength(1);
  });
});
