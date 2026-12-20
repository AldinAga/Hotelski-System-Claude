import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { Readable } from 'node:stream';
import { IcalFetcher, IcalSyncScheduler } from '../src/ical/ical-sync.scheduler';
import { DAY_MS, NOW, startFrontDesk, type FrontDesk } from './front-desk';

// Turning a channel block into a reservation (phase 4i, Task 6, R10) against a real database. Events
// arrive through the real pull (IcalSyncScheduler) with a fake resolver and transport: no network.

const MODULES = ['hotel.core', 'hotel.folio', 'hotel.channels'];
const URL_AIRBNB = 'https://cal.example.test/airbnb/SECRET-6f1a.ics';
const PUBLIC_ADDR = '93.184.216.34';

type LookupHook = (host: string, opts: object, cb: (err: Error | null, address: unknown, family?: number) => void) => void;
type RequestFn = typeof import('node:https').request;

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

describe('iCal convert an event into a reservation (e2e)', () => {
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

  async function feed(unitId: string, channel = 'airbnb'): Promise<string> {
    const url = channel === 'airbnb' ? URL_AIRBNB : URL_AIRBNB.replace('/airbnb/', `/${channel}/`);
    const res = await fd.post('/ical/feeds', { unitId, direction: 'import', channel, url }, fd.manager);
    expect(res.status).toBe(201);
    return res.body.feed.id as string;
  }
  /** Serves the calendar (to every feed) and pulls every import feed now. */
  async function pull(events: Array<[string, string, string, string?]>, feeds = 1): Promise<void> {
    body = cal(events);
    await fd.sql(`UPDATE ical_feed SET next_pull_at = '2000-01-01', lease_until = NULL`);
    expect((await job.runOnce()).pulled).toBe(feeds);
  }
  const at = (ms: number) => fd.setNow(new Date(NOW.getTime() + ms));
  const MIN = 60_000;
  const allConflicts = () =>
    fd.sql<{ kind: string; from: string; to: string; reservation_id: string | null; open: boolean }>(
      `SELECT kind, night_from::text AS "from", night_to::text AS "to", reservation_id, resolved_at IS NULL AS open
         FROM ical_conflict ORDER BY detected_at, night_from`,
    );
  /** The stored key of the feed's event that starts on `from` (read from the database, not recomputed). */
  const keyOf = async (feedId: string, from: string) =>
    (await fd.sql<{ key: string }>(`SELECT key FROM ical_event WHERE feed_id = $1 AND night_from = $2::date`, [feedId, from]))[0].key;
  const convert = (feedId: string, key: string, extra: object = {}, cookie = fd.receptionist) =>
    fd.post(`/ical/events/${feedId}/${key}/convert`, { holder: { firstName: 'Ana', lastName: 'Anić' }, adults: 2, ...extra }, cookie);
  const blocksOf = (unitId: string) =>
    fd.sql<{ id: string; from: string; to: string }>(
      `SELECT id, lower(period)::text AS "from", upper(period)::text AS "to" FROM unit_block WHERE unit_id = $1 ORDER BY lower(period)`,
      [unitId],
    );
  /** [sold, blocked] per night of [from, to) in a scope. */
  const days = async (scopeId: string, from: string, to: string) =>
    (
      await fd.sql<{ sold: number; blocked: number }>(
        `SELECT coalesce(d.sold, 0) AS sold, coalesce(d.blocked, 0) AS blocked
           FROM generate_series($2::date, $3::date - 1, interval '1 day') AS g(day)
           LEFT JOIN inventory_day d ON d.scope_id = $1 AND d.day = g.day::date ORDER BY g.day`,
        [scopeId, from, to],
      )
    ).map((r) => [r.sold, r.blocked]);
  const otaReservations = async () =>
    Number((await fd.sql<{ n: string }>(`SELECT count(*) AS n FROM reservation WHERE source = 'ota'`))[0].n);
  const stayOf = async (reservationId: string) =>
    (
      await fd.sql<{ unit_id: string; arrival: string; departure: string; status: string }>(
        `SELECT unit_id, arrival::text AS arrival, departure::text AS departure, status FROM stay WHERE reservation_id = $1`,
        [reservationId],
      )
    )[0];

  it('converts: reservation source ota, channel airbnb, external_id ical:<feed>:<key>; the block is gone; sold +1; sold + blocked as before', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    const feedId = await feed(unitId);
    await pull([['a1@airbnb', '2026-11-10', '2026-11-13']]);
    expect(await days(t.typeId, '2026-11-10', '2026-11-13')).toEqual([[0, 1], [0, 1], [0, 1]]);
    const key = await keyOf(feedId, '2026-11-10');

    const res = await convert(feedId, key, { ratePlanId: t.planId });
    expect(res.status).toBe(201);
    const reservationId = res.body.reservationId as string;
    const [r] = await fd.sql<{ source: string; channel: string; external_id: string; status: string }>(
      `SELECT source, channel, external_id, status FROM reservation WHERE id = $1`,
      [reservationId],
    );
    expect(r).toEqual({ source: 'ota', channel: 'airbnb', external_id: `ical:${feedId}:${key}`, status: 'confirmed' });
    expect(await stayOf(reservationId)).toEqual({ unit_id: unitId, arrival: '2026-11-10', departure: '2026-11-13', status: 'expected' });
    expect(await blocksOf(unitId)).toEqual([]);
    expect(await days(t.typeId, '2026-11-10', '2026-11-13')).toEqual([[1, 0], [1, 0], [1, 0]]);
    const [ev] = await fd.sql<{ reservation_id: string }>(`SELECT reservation_id FROM ical_event WHERE key = $1`, [key]);
    expect(ev.reservation_id).toBe(reservationId);

    // The next pull sees the linked reservation: no block back, no conflict.
    await pull([['a1@airbnb', '2026-11-10', '2026-11-13']]);
    expect(await blocksOf(unitId)).toEqual([]);
    expect(await fd.sql(`SELECT kind FROM ical_conflict WHERE resolved_at IS NULL`)).toEqual([]);
    expect(await days(t.typeId, '2026-11-10', '2026-11-13')).toEqual([[1, 0], [1, 0], [1, 0]]);
  });

  it('a second call: the same reservation, no second one', async () => {
    const t = await fd.pricedType('DBL', 1);
    const feedId = await feed(t.unitIds[0]);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const key = await keyOf(feedId, '2026-11-10');
    const first = await convert(feedId, key, { ratePlanId: t.planId });
    const second = await convert(feedId, key, { ratePlanId: t.planId });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body).toEqual(first.body);
    expect(await otaReservations()).toBe(1);
    expect(await days(t.typeId, '2026-11-10', '2026-11-13')).toEqual([[1, 0], [1, 0], [1, 0]]);
  });

  it('a second call after the converted reservation was cancelled: 409 ical_reservation_cancelled, no 201 with the dead reservation, no new one', async () => {
    const t = await fd.pricedType('DBL', 1);
    const feedId = await feed(t.unitIds[0]);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const key = await keyOf(feedId, '2026-11-10');
    const first = await convert(feedId, key, { ratePlanId: t.planId });
    expect(first.status).toBe(201);
    const [{ version }] = await fd.sql<{ version: number }>(`SELECT version FROM reservation WHERE id = $1`, [first.body.reservationId]);
    expect((await fd.post(`/reservations/${first.body.reservationId}/cancel`, { version })).status).toBe(200);

    const again = await convert(feedId, key, { ratePlanId: t.planId });
    expect([again.status, again.body.code]).toEqual([409, 'ical_reservation_cancelled']);
    expect(await otaReservations()).toBe(1);
  });

  it('an event that began yesterday: the reservation starts today; yesterday stays blocked in the ledger as history', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    const feedId = await feed(unitId);
    fd.setNow(new Date(NOW.getTime() - DAY_MS));
    await pull([['a1', '2026-11-01', '2026-11-04']]);
    expect((await blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-01', '2026-11-04']]);
    fd.setNow(NOW);
    const key = await keyOf(feedId, '2026-11-01');

    const res = await convert(feedId, key, { ratePlanId: t.planId });
    expect(res.status).toBe(201);
    const stay = await stayOf(res.body.reservationId as string);
    expect([stay.arrival, stay.departure]).toEqual(['2026-11-02', '2026-11-04']);
    expect(await days(t.typeId, '2026-11-01', '2026-11-04')).toEqual([[0, 1], [1, 0], [1, 0]]);
    // unit_block keeps no row for the past night (removeInTx removes a started block whole, as in Task 5).
    expect(await blocksOf(unitId)).toEqual([]);
  });

  it('an event that ended: 409 ical_event_ended, nothing booked', async () => {
    const t = await fd.pricedType('DBL', 1);
    const feedId = await feed(t.unitIds[0]);
    fd.setNow(new Date(NOW.getTime() - DAY_MS));
    await pull([['a1', '2026-11-01', '2026-11-02']]);
    fd.setNow(NOW);
    const key = await keyOf(feedId, '2026-11-01');
    const res = await convert(feedId, key, { ratePlanId: t.planId });
    expect([res.status, res.body.code]).toEqual([409, 'ical_event_ended']);
    expect(await otaReservations()).toBe(0);
  });

  it('dates, unit, source and channel in the body are ignored', async () => {
    const t = await fd.pricedType('DBL', 2);
    const [unitId, other] = t.unitIds;
    const feedId = await feed(unitId);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const key = await keyOf(feedId, '2026-11-10');
    const res = await convert(feedId, key, {
      ratePlanId: t.planId,
      source: 'front_desk',
      channel: 'booking',
      externalId: 'x-1',
      unitId: other,
      arrival: '2026-12-01',
      departure: '2026-12-05',
      stays: [{ unitId: other, arrival: '2026-12-01', departure: '2026-12-05', adults: 1, ratePlanId: t.planId }],
    });
    expect(res.status).toBe(201);
    expect(await stayOf(res.body.reservationId as string)).toEqual({
      unit_id: unitId,
      arrival: '2026-11-10',
      departure: '2026-11-13',
      status: 'expected',
    });
    const [r] = await fd.sql<{ source: string; channel: string; external_id: string }>(
      `SELECT source, channel, external_id FROM reservation WHERE id = $1`,
      [res.body.reservationId],
    );
    expect(r).toEqual({ source: 'ota', channel: 'airbnb', external_id: `ical:${feedId}:${key}` });
  });

  it('an event over our own stay: 409 no_availability and everything rolls back (the block stands)', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    await fd.bookStay({ typeId: t.typeId, planId: t.planId, unitId }, '2026-11-12', '2026-11-14');
    const feedId = await feed(unitId);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const before = await blocksOf(unitId);
    expect(before.map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-12']]);
    const conflictsBefore = await fd.sql(`SELECT id, kind FROM ical_conflict WHERE resolved_at IS NULL ORDER BY id`);
    expect(conflictsBefore).toHaveLength(1);
    const daysBefore = await days(t.typeId, '2026-11-10', '2026-11-14');

    const res = await convert(feedId, await keyOf(feedId, '2026-11-10'), { ratePlanId: t.planId });
    expect([res.status, res.body.code]).toEqual([409, 'no_availability']);
    expect(await blocksOf(unitId)).toEqual(before);
    expect(await fd.sql(`SELECT id, kind FROM ical_conflict WHERE resolved_at IS NULL ORDER BY id`)).toEqual(conflictsBefore);
    expect(await days(t.typeId, '2026-11-10', '2026-11-14')).toEqual(daysBefore);
    expect(await otaReservations()).toBe(0);
  });

  it('a type with two units, the event over our stay on the same unit: 409 unit_taken (exclusion), everything rolls back', async () => {
    const t = await fd.pricedType('DBL', 2);
    const [unitId] = t.unitIds;
    await fd.bookStay({ typeId: t.typeId, planId: t.planId, unitId }, '2026-11-12', '2026-11-14');
    const feedId = await feed(unitId);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const before = await blocksOf(unitId);
    expect(before.map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-12']]);
    const daysBefore = await days(t.typeId, '2026-11-10', '2026-11-14');
    expect(daysBefore).toEqual([[0, 1], [0, 1], [1, 0], [1, 0]]);

    const res = await convert(feedId, await keyOf(feedId, '2026-11-10'), { ratePlanId: t.planId });
    expect([res.status, res.body.code]).toEqual([409, 'unit_taken']);
    expect(await blocksOf(unitId)).toEqual(before);
    expect(await days(t.typeId, '2026-11-10', '2026-11-14')).toEqual(daysBefore);
    expect(await otaReservations()).toBe(0);
  });

  it('a channel outage (empty feed 3 times over 60 min) releases the converted event; when it comes back the link and the conflict resolve by themselves', async () => {
    const t = await fd.pricedType('DBL', 1);
    const feedId = await feed(t.unitIds[0]);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const key = await keyOf(feedId, '2026-11-10');
    const first = await convert(feedId, key, { ratePlanId: t.planId });
    expect(first.status).toBe(201);
    const reservationId = first.body.reservationId as string;

    await pull([]);
    at(30 * MIN);
    await pull([]);
    expect(await allConflicts()).toEqual([]); // two empty pulls: nothing released yet
    at(60 * MIN);
    await pull([]);
    expect(await allConflicts()).toEqual([
      { kind: 'cancelled_on_channel', from: '2026-11-10', to: '2026-11-13', reservation_id: reservationId, open: true },
    ]);

    at(75 * MIN);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const [ev] = await fd.sql<{ reservation_id: string | null }>(`SELECT reservation_id FROM ical_event WHERE key = $1`, [key]);
    expect(ev.reservation_id).toBe(reservationId);
    // The cancelled_on_channel is resolved, and no stay conflict against our own reservation appears.
    expect(await allConflicts()).toEqual([
      { kind: 'cancelled_on_channel', from: '2026-11-10', to: '2026-11-13', reservation_id: reservationId, open: false },
    ]);
    expect(await blocksOf(t.unitIds[0])).toEqual([]);
    expect(await otaReservations()).toBe(1);
  });

  it('a converted event missing from a non-empty feed twice over 60 min: conflict cancelled_on_channel, the reservation stays', async () => {
    const t = await fd.pricedType('DBL', 1);
    const feedId = await feed(t.unitIds[0]);
    await pull([
      ['a1', '2026-11-10', '2026-11-13'],
      ['a2', '2026-11-20', '2026-11-22'],
    ]);
    const res = await convert(feedId, await keyOf(feedId, '2026-11-10'), { ratePlanId: t.planId });
    const reservationId = res.body.reservationId as string;

    await pull([['a2', '2026-11-20', '2026-11-22']]);
    expect(await allConflicts()).toEqual([]); // one miss
    at(60 * MIN);
    await pull([['a2', '2026-11-20', '2026-11-22']]);
    expect(await allConflicts()).toEqual([
      { kind: 'cancelled_on_channel', from: '2026-11-10', to: '2026-11-13', reservation_id: reservationId, open: true },
    ]);
    const [r] = await fd.sql<{ status: string }>(`SELECT status FROM reservation WHERE id = $1`, [reservationId]);
    expect(r.status).toBe('confirmed');
  });

  it('dates changed on the channel after the conversion: new nights blocked and a stay conflict for the reservation; back to the same dates, it resolves', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    const feedId = await feed(unitId);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const res = await convert(feedId, await keyOf(feedId, '2026-11-10'), { ratePlanId: t.planId });
    const reservationId = res.body.reservationId as string;

    await pull([['a1', '2026-11-10', '2026-11-15']]);
    expect((await blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-13', '2026-11-15']]);
    expect((await allConflicts()).filter((c) => c.open)).toEqual([
      { kind: 'stay', from: '2026-11-13', to: '2026-11-15', reservation_id: reservationId, open: true },
    ]);

    await pull([['a1', '2026-11-10', '2026-11-13']]);
    expect(await blocksOf(unitId)).toEqual([]);
    expect((await allConflicts()).filter((c) => c.open)).toEqual([]);
  });

  it('no confirmation e-mail for a converted reservation (the channel confirmed it); the front desk booking still gets one', async () => {
    const t = await fd.pricedType('DBL', 2);
    const feedId = await feed(t.unitIds[0]);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const res = await convert(feedId, await keyOf(feedId, '2026-11-10'), {
      ratePlanId: t.planId,
      holder: { firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com' },
    });
    expect(res.status).toBe(201);
    const mails = async (reservationId: string) =>
      Number(
        (await fd.sql<{ n: string }>(`SELECT count(*) AS n FROM outbox_message WHERE reservation_id = $1`, [reservationId]))[0].n,
      );
    expect(await mails(res.body.reservationId as string)).toBe(0);
    const control = await fd.bookStay({ typeId: t.typeId, planId: t.planId, unitId: t.unitIds[1] }, '2026-11-10', '2026-11-13');
    expect(await mails(control.reservationId)).toBe(1);
    // Only the internal caller can skip it: a request body that looks like a conversion still gets one.
    const lookalike = await fd.post('/reservations', {
      source: 'ota',
      channel: 'airbnb',
      externalId: 'ical:x',
      holder: { firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com' },
      stays: [{ unitTypeId: t.typeId, arrival: '2026-11-20', departure: '2026-11-22', adults: 2, ratePlanId: t.planId }],
    });
    expect(lookalike.status).toBe(201);
    expect(await mails(lookalike.body.reservationId as string)).toBe(1);
  });

  it('two calls at the same time: one reservation, both answers the same (the key lock serialises them)', async () => {
    const t = await fd.pricedType('DBL', 1);
    const feedId = await feed(t.unitIds[0]);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const key = await keyOf(feedId, '2026-11-10');
    const [a, b] = await Promise.all([convert(feedId, key, { ratePlanId: t.planId }), convert(feedId, key, { ratePlanId: t.planId })]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body).toEqual(b.body);
    expect(await otaReservations()).toBe(1);
    expect(await days(t.typeId, '2026-11-10', '2026-11-13')).toEqual([[1, 0], [1, 0], [1, 0]]);
  });

  it('the same nights from two channels (channels_overlap): converting one is 409 unit_blocked, the block stands', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    const airbnb = await feed(unitId);
    await feed(unitId, 'booking');
    await pull([['a1', '2026-11-10', '2026-11-13']], 2);
    const before = await blocksOf(unitId);
    expect(before.map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-13']]);
    expect((await allConflicts()).map((c) => c.kind)).toEqual(['channels_overlap', 'channels_overlap']);

    const res = await convert(airbnb, await keyOf(airbnb, '2026-11-10'), { ratePlanId: t.planId });
    expect([res.status, res.body.code]).toEqual([409, 'unit_blocked']);
    expect(await blocksOf(unitId)).toEqual(before);
    expect(await otaReservations()).toBe(0);
  });

  it('after an evening close (open business day is tomorrow) the reservation starts on the business day', async () => {
    const t = await fd.pricedType('DBL', 1);
    const feedId = await feed(t.unitIds[0]);
    await pull([['a1', '2026-11-02', '2026-11-05']]);
    const [{ id: propertyId }] = await fd.sql<{ id: string }>(`SELECT id FROM property`);
    await fd.sql(`DELETE FROM business_day`);
    await fd.sql(`INSERT INTO business_day (property_id, day, status) VALUES ($1, '2026-11-03', 'open')`, [propertyId]);
    const res = await convert(feedId, await keyOf(feedId, '2026-11-02'), { ratePlanId: t.planId });
    expect(res.status).toBe(201);
    const stay = await stayOf(res.body.reservationId as string);
    expect([stay.arrival, stay.departure]).toEqual(['2026-11-03', '2026-11-05']);
    // The next pull compares the event and the stay from the business day too: no conflict for tonight.
    await pull([['a1', '2026-11-02', '2026-11-05']]);
    expect((await allConflicts()).filter((c) => c.open)).toEqual([]);
  });

  it('the event cancelled on the channel after the conversion: the reservation stays confirmed, conflict cancelled_on_channel; an unconverted one leaves none', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    const feedId = await feed(unitId);
    await pull([
      ['a1', '2026-11-10', '2026-11-13'],
      ['a2', '2026-11-20', '2026-11-22'],
    ]);
    const res = await convert(feedId, await keyOf(feedId, '2026-11-10'), { ratePlanId: t.planId });
    expect(res.status).toBe(201);
    const reservationId = res.body.reservationId as string;

    await pull([
      ['a1', '2026-11-10', '2026-11-13', 'CANCELLED'],
      ['a2', '2026-11-20', '2026-11-22', 'CANCELLED'],
    ]);
    const [r] = await fd.sql<{ status: string }>(`SELECT status FROM reservation WHERE id = $1`, [reservationId]);
    expect(r.status).toBe('confirmed');
    expect((await stayOf(reservationId)).status).toBe('expected');
    const conflicts = await fd.sql<{ kind: string; from: string; to: string; reservation_id: string | null; open: boolean }>(
      `SELECT kind, night_from::text AS "from", night_to::text AS "to", reservation_id, resolved_at IS NULL AS open FROM ical_conflict`,
    );
    expect(conflicts).toEqual([{ kind: 'cancelled_on_channel', from: '2026-11-10', to: '2026-11-13', reservation_id: reservationId, open: true }]);
    expect(await fd.sql(`SELECT key FROM ical_event`)).toEqual([]);
    expect(await blocksOf(unitId)).toEqual([]);
    expect(await days(t.typeId, '2026-11-10', '2026-11-13')).toEqual([[1, 0], [1, 0], [1, 0]]);
  });

  it('an unknown or malformed event is 404 ical_event_not_found', async () => {
    const t = await fd.pricedType('DBL', 1);
    const feedId = await feed(t.unitIds[0]);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const unknown = await convert(feedId, '0'.repeat(64), { ratePlanId: t.planId });
    const malformed = await convert(feedId, 'not-a-key', { ratePlanId: t.planId });
    const otherFeed = await convert('00000000-0000-4000-8000-000000000000', await keyOf(feedId, '2026-11-10'), { ratePlanId: t.planId });
    expect([unknown, malformed, otherFeed].map((x) => [x.status, x.body.code])).toEqual(Array(3).fill([404, 'ical_event_not_found']));
  });

  it('housekeeping is 403 forbidden_role; the manager and the owner may convert', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    const feedId = await feed(unitId);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const key = await keyOf(feedId, '2026-11-10');
    const hk = await convert(feedId, key, { ratePlanId: t.planId }, fd.housekeeping);
    expect([hk.status, hk.body.code]).toEqual([403, 'forbidden_role']);
    expect(await blocksOf(unitId)).toHaveLength(1);
    expect(await otaReservations()).toBe(0);
    expect((await convert(feedId, key, { ratePlanId: t.planId }, fd.manager)).status).toBe(201);
    expect((await convert(feedId, key, { ratePlanId: t.planId }, fd.owner)).status).toBe(201);
    expect(await otaReservations()).toBe(1);
  });

  it('safe mode (spec 9, no new reservations): 403 safe_mode_blocked, the block stands', async () => {
    const t = await fd.pricedType('DBL', 1);
    const [unitId] = t.unitIds;
    const feedId = await feed(unitId);
    await pull([['a1', '2026-11-10', '2026-11-13']]);
    const key = await keyOf(feedId, '2026-11-10');
    fd.shiftLicence(400 * DAY_MS);
    expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
    const res = await convert(feedId, key, { ratePlanId: t.planId });
    expect([res.status, res.body.code]).toEqual([403, 'safe_mode_blocked']);
    expect(await blocksOf(unitId)).toHaveLength(1);
    expect(await otaReservations()).toBe(0);
  });
});
