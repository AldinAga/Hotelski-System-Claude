import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { Readable } from 'node:stream';
import { Logger } from '@nestjs/common';
import type { AriDelta } from '@hotel/hub-protocol';
import { AriPublisher } from '../src/hub-link/ari-publisher';
import { IcalReconciler } from '../src/ical/ical-reconciler';
import { IcalFetcher, IcalSyncScheduler } from '../src/ical/ical-sync.scheduler';
import { InventoryService } from '../src/inventory/inventory.service';
import { LicenceService } from '../src/licensing/licence.service';
import { LICENSING_CONFIG, type LicensingConfig } from '../src/licensing/licensing.config';
import { DAY_MS, NOW, startFrontDesk, type FrontDesk } from './front-desk';

// The iCal sync job against a real database. No test goes to the network or to DNS: the resolver and
// the transport of IcalFetcher are fakes, and every pull still runs through safeGetIcal (address
// checks, the lookup hook, conditional headers).

const MODULES = ['hotel.core', 'hotel.folio', 'hotel.channels'];
const HOST = 'cal.example.test';
const SECRET = 'SECRET-feed-path-5be21c';
const URL_AIRBNB = `https://${HOST}/airbnb/${SECRET}.ics`;
const URL_BOOKING = `https://${HOST}/booking/${SECRET}.ics`;
const PUBLIC_ADDR = '93.184.216.34';
const MIN = 60_000;

type Addr = { address: string; family: 4 | 6 };
type Reply = { status: number; body?: string; headers?: Record<string, string> };
type Call = { path: string; headers: Record<string, string>; connectedTo: string | null };
type LookupHook = (host: string, opts: object, cb: (err: Error | null, address: unknown, family?: number) => void) => void;
type RequestFn = typeof import('node:https').request;

/** A calendar with all-day events: [uid, first night, first free night, status?, rrule?]. */
const cal = (events: Array<[string, string, string, string?, string?]>): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//test//EN',
    ...events.flatMap(([uid, from, to, status, rrule]) => [
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTART;VALUE=DATE:${from.split('-').join('')}`,
      `DTEND;VALUE=DATE:${to.split('-').join('')}`,
      ...(status ? [`STATUS:${status}`] : []),
      ...(rrule ? [`RRULE:${rrule}`] : []),
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
    '',
  ].join('\r\n');

describe('iCal sync job (e2e)', () => {
  let fd: FrontDesk;
  let job: IcalSyncScheduler;
  let fetcher: IcalFetcher;
  let propertyId: string;

  /** Reply per URL path (the feed's own); `default` for any other. */
  let replies: Map<string, Reply>;
  let calls: Call[];
  let lookupAddrs: Addr[];
  let lookups: string[];
  /** While set, responses wait for it (a pull held open). */
  let gate: Promise<void> | null;

  const fakeRequest = (options: RequestOptions, cb: (res: IncomingMessage) => void) => {
    const call: Call = { path: String(options.path), headers: { ...(options.headers as unknown as Record<string, string>) }, connectedTo: null };
    calls.push(call);
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    req.destroy = () => undefined;
    req.end = () => {
      // node:https connects through options.lookup: the hook must hand over the checked address.
      (options.lookup as unknown as LookupHook)(String(options.hostname), {}, (err, address) => {
        if (err) {
          req.emit('error', err);
          return;
        }
        call.connectedTo = String(address);
        const r = replies.get(call.path.split('?')[0]) ?? replies.get('default')!;
        void (gate ?? Promise.resolve()).then(() => {
          const res = Object.assign(Readable.from(r.body === undefined ? [] : [Buffer.from(r.body)]), {
            statusCode: r.status,
            headers: r.headers ?? {},
          });
          cb(res as unknown as IncomingMessage);
        });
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

  async function setUp(licence: Parameters<FrontDesk['reset']>[0] = { modules: MODULES }) {
    await fd.reset(licence);
    propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
    replies = new Map([['default', { status: 200, body: cal([]) }]]);
    calls = [];
    lookups = [];
    lookupAddrs = [{ address: PUBLIC_ADDR, family: 4 }];
    gate = null;
    fetcher.deps = {
      lookup: async (host: string) => {
        lookups.push(host);
        return lookupAddrs;
      },
      request: fakeRequest as unknown as RequestFn,
    };
  }
  beforeEach(() => setUp());

  const serve = (url: string, reply: Reply) => replies.set(new URL(url).pathname, reply);
  const serveCal = (url: string, events: Array<[string, string, string, string?, string?]>, headers?: Record<string, string>) =>
    serve(url, { status: 200, body: cal(events), headers });
  const at = (ms: number) => fd.travel(new Date(NOW.getTime() + ms));

  async function untypedUnit(name = 'Apartman 7'): Promise<string> {
    const res = await fd.post('/units', { name }, fd.manager);
    expect(res.status).toBe(201);
    return res.body.id as string;
  }
  async function feed(unitId: string, channel = 'airbnb', url = URL_AIRBNB): Promise<string> {
    const res = await fd.post('/ical/feeds', { unitId, direction: 'import', channel, url }, fd.manager);
    expect(res.status).toBe(201);
    return res.body.feed.id as string;
  }
  /** Makes every import feed due now (the clock of the test). */
  const due = () => fd.sql(`UPDATE ical_feed SET next_pull_at = '2000-01-01', lease_until = NULL`);
  const blocksOf = (unitId: string) =>
    fd.sql<{ id: string; from: string; to: string; reason: string; created_by: string | null }>(
      `SELECT id, lower(period)::text AS "from", upper(period)::text AS "to", reason, created_by
         FROM unit_block WHERE unit_id = $1 ORDER BY lower(period)`,
      [unitId],
    );
  const links = () =>
    fd.sql<{ from: string; channels: string[] }>(
      `SELECT lower(b.period)::text AS "from", l.channels FROM ical_block_link l JOIN unit_block b ON b.id = l.block_id ORDER BY lower(b.period)`,
    );
  /** blocked per night of [from, to) in a scope. */
  const blocked = async (scopeId: string, from: string, to: string) =>
    (
      await fd.sql<{ day: string; blocked: number }>(
        `SELECT g.day::date::text AS day, coalesce(d.blocked, 0) AS blocked
           FROM generate_series($2::date, $3::date - 1, interval '1 day') AS g(day)
           LEFT JOIN inventory_day d ON d.scope_id = $1 AND d.day = g.day::date ORDER BY g.day`,
        [scopeId, from, to],
      )
    ).map((r) => r.blocked);
  const conflicts = () =>
    fd.sql<{ kind: string; from: string; to: string; stay_id: string | null; open: boolean }>(
      `SELECT kind, night_from::text AS "from", night_to::text AS "to", stay_id, resolved_at IS NULL AS open
         FROM ical_conflict ORDER BY detected_at, kind, night_from`,
    );
  const feedRow = async (id: string) =>
    (
      await fd.sql<{
        etag: string | null;
        last_error_code: string | null;
        consecutive_errors: number;
        next_pull_at: Date;
        last_ok_at: Date | null;
        last_attempt_at: Date | null;
        empty_streak: number;
        lease_until: Date | null;
      }>(`SELECT * FROM ical_feed WHERE id = $1`, [id])
    )[0];
  const auditCount = async () => Number((await fd.sql<{ n: string }>(`SELECT count(*) AS n FROM audit_log`))[0].n);

  describe('blocks from events', () => {
    it('event 10.-13. on a unit without a type: unit_block [10, 13) reason channel, blocked 1 for three nights, link [airbnb]', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['a1@airbnb', '2026-11-10', '2026-11-13']]);

      expect(await job.runOnce()).toEqual({ pulled: 1, reconciled: 0, exported: 0 });

      const blocks = await blocksOf(unitId);
      expect(blocks.map((b) => [b.from, b.to, b.reason, b.created_by])).toEqual([['2026-11-10', '2026-11-13', 'channel', null]]);
      expect(await blocked(unitId, '2026-11-09', '2026-11-14')).toEqual([0, 1, 1, 1, 0]);
      expect(await links()).toEqual([{ from: '2026-11-10', channels: ['airbnb'] }]);
      const audit = await fd.sql<{ actor_user_id: string | null }>(`SELECT actor_user_id FROM audit_log WHERE action = 'unit_block.create'`);
      expect(audit).toEqual([{ actor_user_id: null }]);
      const view = (await fd.get('/ical/feeds')).body[0];
      expect([view.status, view.lastSuccessAt, view.activeEvents, view.nextPullAt]).toEqual([
        'ok',
        NOW.toISOString(),
        1,
        new Date(NOW.getTime() + 15 * MIN).toISOString(),
      ]);
      expect(feedId).toBe(view.id);
      // The lookup hook gave node:https exactly the address that was checked, for the feed's host.
      expect(lookups).toEqual([HOST]);
      expect(calls.map((c) => c.connectedTo)).toEqual([PUBLIC_ADDR]);
    });

    it('first pull with an event that began yesterday: block from today, feed ok; next day without a change: no write, no error', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-01', '2026-11-05']]);
      await job.runOnce();
      const [first] = await blocksOf(unitId);
      expect([first.from, first.to]).toEqual(['2026-11-02', '2026-11-05']);
      expect((await fd.get('/ical/feeds')).body[0].status).toBe('ok');

      const before = await auditCount();
      await at(DAY_MS);
      expect((await job.runOnce()).pulled).toBe(1);
      const after = await blocksOf(unitId);
      // The same block (the past night stays as history), nothing written.
      expect(after.map((b) => [b.id, b.from, b.to])).toEqual([[first.id, '2026-11-02', '2026-11-05']]);
      expect(await auditCount()).toBe(before);
      expect((await fd.get('/ical/feeds')).body[0]).toMatchObject({ status: 'ok', lastErrorCode: null });
    });

    it('an event past the horizon: the day change moves the horizon but the block is not remade (same id, no audit rows)', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [['far', '2026-11-10', '2029-06-01']]);
      await job.runOnce();
      const [first] = await blocksOf(unitId);
      // Today is 2026-11-02; the horizon is today + 730 days.
      expect([first.from, first.to]).toEqual(['2026-11-10', '2028-11-01']);

      const before = await auditCount();
      await at(DAY_MS);
      expect((await job.runOnce()).pulled).toBe(1);
      const [after] = await blocksOf(unitId);
      expect([after.id, after.from, after.to]).toEqual([first.id, '2026-11-10', '2028-11-01']);
      expect(await auditCount()).toBe(before);
      // The same without a pull: the unit check at the tick does not see a difference either.
      await at(DAY_MS + 2 * MIN);
      expect((await job.runOnce()).reconciled).toBe(0);
    });

    it('an event with a RRULE: the first occurrence is blocked and one rrule_ignored conflict is open, once, also on a 304', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [['r1', '2026-11-10', '2026-11-13', undefined, 'FREQ=WEEKLY;COUNT=4']], { etag: '"v1"' });
      await job.runOnce();
      expect((await blocksOf(unitId)).map((b) => [b.from, b.to, b.reason])).toEqual([['2026-11-10', '2026-11-13', 'channel']]);
      expect(await conflicts()).toEqual([{ kind: 'rrule_ignored', from: '2026-11-10', to: '2026-11-13', stay_id: null, open: true }]);
      const [first] = await fd.sql<{ id: string }>(`SELECT id FROM ical_conflict`);
      const listed = (await fd.get('/ical/conflicts')).body as Array<{ id: string; kind: string; nightFrom: string; nightTo: string }>;
      expect(listed.map((c) => [c.id, c.kind, c.nightFrom, c.nightTo])).toEqual([[first.id, 'rrule_ignored', '2026-11-10', '2026-11-13']]);
      // The sync closes it itself: the front desk gets 409, not a way to hide it.
      const refused = await fd.post(`/ical/conflicts/${first.id}/resolve`, {}, fd.receptionist);
      expect([refused.status, refused.body.code]).toEqual([409, 'ical_conflict_automatic']);

      // The same body again, and a 304: still the same single open row.
      await due();
      await job.runOnce();
      serve(URL_AIRBNB, { status: 304 });
      await due();
      await job.runOnce();
      expect(await fd.sql<{ id: string; open: boolean }>(`SELECT id, resolved_at IS NULL AS open FROM ical_conflict`)).toEqual([
        { id: first.id, open: true },
      ]);
      expect(await blocksOf(unitId)).toHaveLength(1);
    });

    it('the RRULE is gone from the event: the conflict closes, the block stays', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [['r1', '2026-11-10', '2026-11-13', undefined, 'FREQ=WEEKLY']]);
      await job.runOnce();
      expect((await conflicts()).map((c) => c.open)).toEqual([true]);
      serveCal(URL_AIRBNB, [['r1', '2026-11-10', '2026-11-13']]);
      await due();
      await job.runOnce();
      expect((await conflicts()).map((c) => [c.kind, c.open])).toEqual([['rrule_ignored', false]]);
      expect(await blocksOf(unitId)).toHaveLength(1);
    });

    it('the recurring event is cancelled, or its feed is deleted: no open conflict is left', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['r1', '2026-11-10', '2026-11-13', undefined, 'FREQ=WEEKLY']]);
      await job.runOnce();
      serveCal(URL_AIRBNB, [['r1', '2026-11-10', '2026-11-13', 'CANCELLED', 'FREQ=WEEKLY']]);
      await due();
      await job.runOnce();
      expect((await conflicts()).map((c) => c.open)).toEqual([false]);
      expect(await blocksOf(unitId)).toEqual([]);

      serveCal(URL_AIRBNB, [['r2', '2026-11-20', '2026-11-22', undefined, 'FREQ=DAILY']]);
      await due();
      await job.runOnce();
      expect((await conflicts()).filter((c) => c.open)).toHaveLength(1);
      expect((await fd.del(`/ical/feeds/${feedId}`, fd.manager)).status).toBe(204);
      expect(await conflicts()).toEqual([]);
    });

    it('a recurring event whose nights moved: the old conflict closes and a new one opens', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [['r1', '2026-11-10', '2026-11-13', undefined, 'FREQ=WEEKLY']]);
      await job.runOnce();
      serveCal(URL_AIRBNB, [['r1', '2026-11-11', '2026-11-13', undefined, 'FREQ=WEEKLY']]);
      await due();
      await job.runOnce();
      expect((await conflicts()).map((c) => [c.from, c.to, c.open])).toEqual([
        ['2026-11-10', '2026-11-13', false],
        ['2026-11-11', '2026-11-13', true],
      ]);
      expect(await blocksOf(unitId)).toHaveLength(1);
    });

    it('an HTML page with an ETag: the etag is not kept, the next request goes without If-None-Match', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serve(URL_AIRBNB, { status: 200, body: '<html><body>Prijava</body></html>', headers: { etag: '"login"' } });
      await job.runOnce();
      expect(await feedRow(feedId)).toMatchObject({ etag: null, last_error_code: 'not_icalendar', consecutive_errors: 1 });

      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-12']], { etag: '"v1"' });
      await due();
      await job.runOnce();
      expect(calls[1].headers['If-None-Match']).toBeUndefined();
      expect((await feedRow(feedId)).etag).toBe('"v1"');

      // Positive control: a clean calendar's etag is sent, and 304 keeps the block.
      serve(URL_AIRBNB, { status: 304 });
      await due();
      await job.runOnce();
      expect(calls[2].headers['If-None-Match']).toBe('"v1"');
      expect(await feedRow(feedId)).toMatchObject({ etag: '"v1"', last_error_code: null });
      expect(await blocksOf(unitId)).toHaveLength(1);
    });

    it('a type with one unit: blocked on the type scope; ARI sends available 0; book is 409 no_availability, book on the unit 409 unit_blocked', async () => {
      const t = await fd.pricedType('DBL', 1);
      const [unitId] = t.unitIds;
      await fd.sql(
        `INSERT INTO hub_link (property_id, hub_url, public_base_url, credential_enc, tenant_slug)
         VALUES ($1, 'http://127.0.0.1:9', 'http://hub-web.example.test', 'sealed', 'demo-hotel')`,
        [propertyId],
      );
      const ari = fd.app.get(AriPublisher);
      expect(await ari.tick()).toBe(366);

      await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      await job.runOnce();
      expect(await blocked(t.typeId, '2026-11-10', '2026-11-13')).toEqual([1, 1, 1]);

      expect(await ari.tick()).toBe(3);
      const deltas = await fd.sql<{ payload: AriDelta['payload'] }>(`SELECT payload FROM hub_outbox WHERE type = 'ari.delta' ORDER BY created_at, id`);
      expect(deltas[1].payload.days.map((d) => [d.date, d.available])).toEqual([
        ['2026-11-10', 0],
        ['2026-11-11', 0],
        ['2026-11-12', 0],
      ]);

      const book = (target: object) =>
        fd.post('/reservations', {
          source: 'front_desk',
          holder: { firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com' },
          stays: [{ ...target, arrival: '2026-11-11', departure: '2026-11-12', adults: 2, children: 0, ratePlanId: t.planId }],
        });
      const byType = await book({ unitTypeId: t.typeId });
      expect([byType.status, byType.body.code]).toEqual([409, 'no_availability']);
      const byUnit = await book({ unitId });
      expect([byUnit.status, byUnit.body.code]).toEqual([409, 'unit_blocked']);
      // Positive control: the night after the event is still for sale.
      const free = await fd.bookStay({ typeId: t.typeId, planId: t.planId }, '2026-11-13', '2026-11-14');
      expect(free.stayId).toBeTruthy();
    });

    it('owner decision 5: a block on one unit of a type does not close its other unit', async () => {
      const t = await fd.pricedType('DBL', 2);
      const [a, b] = t.unitIds;
      await feed(a);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      await job.runOnce();
      expect((await blocksOf(a)).map((x) => [x.from, x.to])).toEqual([['2026-11-10', '2026-11-13']]);
      expect(await blocksOf(b)).toEqual([]);
      // The type keeps one unit for sale on those nights: blocked 1 of total 2.
      expect(await blocked(t.typeId, '2026-11-10', '2026-11-13')).toEqual([1, 1, 1]);
      const s = await fd.bookStay({ typeId: t.typeId, planId: t.planId }, '2026-11-10', '2026-11-13');
      const toA = await fd.post(`/stays/${s.stayId}/assign-unit`, { unitId: a, version: s.version });
      expect([toA.status, toA.body.code]).toEqual([409, 'unit_blocked']);
      const toB = await fd.post(`/stays/${s.stayId}/assign-unit`, { unitId: b, version: s.version });
      expect(toB.status).toBe(200);
      // Now the type is full on those nights.
      const again = await fd.post('/reservations', {
        source: 'front_desk',
        holder: { firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com' },
        stays: [{ unitTypeId: t.typeId, arrival: '2026-11-10', departure: '2026-11-11', adults: 2, children: 0, ratePlanId: t.planId }],
      });
      expect([again.status, again.body.code]).toEqual([409, 'no_availability']);
    });
  });

  describe('conflicts', () => {
    it('an event over our stay: no block on its nights, conflict stay with the stayId, the stay untouched; cancelled: the next tick closes the night', async () => {
      const t = await fd.pricedType('DBL', 1);
      const [unitId] = t.unitIds;
      const stay = await fd.bookStay({ typeId: t.typeId, planId: t.planId, unitId }, '2026-11-11', '2026-11-12');
      await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);

      await job.runOnce();
      expect((await blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([
        ['2026-11-10', '2026-11-11'],
        ['2026-11-12', '2026-11-13'],
      ]);
      expect(await conflicts()).toEqual([{ kind: 'stay', from: '2026-11-11', to: '2026-11-12', stay_id: stay.stayId, open: true }]);
      expect(await fd.sql(`SELECT status, unit_id FROM stay WHERE id = $1`, [stay.stayId])).toEqual([{ status: 'expected', unit_id: unitId }]);

      const cancel = await fd.post(`/reservations/${stay.reservationId}/cancel`, { version: stay.version });
      expect(cancel.status).toBe(200);
      await at(MIN);
      // No pull is due: the unit is reconciled because its stay went away.
      expect(await job.runOnce()).toEqual({ pulled: 0, reconciled: 1, exported: 0 });
      expect((await blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-13']]);
      expect(await conflicts()).toEqual([{ kind: 'stay', from: '2026-11-11', to: '2026-11-12', stay_id: stay.stayId, open: false }]);
      expect(await blocked(t.typeId, '2026-11-10', '2026-11-13')).toEqual([1, 1, 1]);
    });

    it('a manual block over the event: conflict manual_block, no block_overlap; the manual block removed: the next tick closes the night', async () => {
      const unitId = await untypedUnit();
      const manual = await fd.post(`/units/${unitId}/blocks`, { from: '2026-11-12', to: '2026-11-14', reason: 'other' }, fd.manager);
      expect(manual.status).toBe(201);
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);

      await job.runOnce();
      expect((await feedRow(feedId)).last_error_code).toBeNull();
      expect((await blocksOf(unitId)).map((b) => [b.from, b.to, b.reason])).toEqual([
        ['2026-11-10', '2026-11-12', 'channel'],
        ['2026-11-12', '2026-11-14', 'other'],
      ]);
      expect(await conflicts()).toEqual([{ kind: 'manual_block', from: '2026-11-12', to: '2026-11-13', stay_id: null, open: true }]);

      expect((await fd.del(`/units/${unitId}/blocks/${manual.body.id}`, fd.manager)).status).toBe(204);
      await at(MIN);
      expect((await job.runOnce()).reconciled).toBe(1);
      expect((await blocksOf(unitId)).map((b) => [b.from, b.to, b.reason])).toEqual([['2026-11-10', '2026-11-13', 'channel']]);
      expect((await conflicts()).map((c) => c.open)).toEqual([false]);
    });

    it('a conflict that began before today stays the same row through the day change: not resolved, not rewritten, detected_at kept', async () => {
      const unitId = await untypedUnit();
      const manual = await fd.post(`/units/${unitId}/blocks`, { from: '2026-11-02', to: '2026-11-04', reason: 'other' }, fd.manager);
      expect(manual.status).toBe(201);
      await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-01', '2026-11-05']]);
      await job.runOnce();
      const rows = () =>
        fd.sql<{ id: string; from: string; to: string; detected_at: string; resolved_at: string | null }>(
          `SELECT id, night_from::text AS "from", night_to::text AS "to", detected_at::text AS detected_at, resolved_at::text AS resolved_at
             FROM ical_conflict ORDER BY detected_at, night_from`,
        );
      const first = await rows();
      // The event began yesterday: the conflict starts today, the manual block's first night.
      expect(first.map((c) => [c.from, c.to, c.resolved_at])).toEqual([['2026-11-02', '2026-11-04', null]]);

      await at(DAY_MS); // today is now 2026-11-03: the stored conflict began before today
      expect((await job.runOnce()).pulled).toBe(1);
      expect(await rows()).toEqual(first);
      expect((await blocksOf(unitId)).map((b) => [b.from, b.to, b.reason])).toEqual([
        ['2026-11-02', '2026-11-04', 'other'],
        ['2026-11-04', '2026-11-05', 'channel'],
      ]);
    });

    it('Airbnb and Booking on the same nights: one block, channels both, conflict channels_overlap', async () => {
      const unitId = await untypedUnit();
      await feed(unitId, 'airbnb', URL_AIRBNB);
      await feed(unitId, 'booking', URL_BOOKING);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-12']]);
      serveCal(URL_BOOKING, [['b1', '2026-11-10', '2026-11-12']]);

      expect((await job.runOnce()).pulled).toBe(2);
      expect((await blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-12']]);
      expect(await links()).toEqual([{ from: '2026-11-10', channels: ['airbnb', 'booking'] }]);
      expect((await conflicts()).map((c) => [c.kind, c.from, c.to, c.open])).toEqual([
        ['channels_overlap', '2026-11-10', '2026-11-12', true],
        ['channels_overlap', '2026-11-10', '2026-11-12', true],
      ]);
      expect(await blocked(unitId, '2026-11-10', '2026-11-12')).toEqual([1, 1]);
    });
  });

  describe('the release rule through the job', () => {
    it('an empty feed once: the block stays', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      await job.runOnce();
      serveCal(URL_AIRBNB, []);
      await at(15 * MIN);
      await job.runOnce();
      expect(await blocksOf(unitId)).toHaveLength(1);
      expect((await feedRow(feedId)).empty_streak).toBe(1);
    });

    it('an event gone from a non-empty feed twice over 60+ min: the block is removed and blocked given back', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [
        ['a1', '2026-11-10', '2026-11-13'],
        ['a2', '2026-11-20', '2026-11-21'],
      ]);
      await job.runOnce();
      expect(await blocksOf(unitId)).toHaveLength(2);

      serveCal(URL_AIRBNB, [['a2', '2026-11-20', '2026-11-21']]);
      await at(15 * MIN);
      await job.runOnce();
      expect(await blocksOf(unitId)).toHaveLength(2); // one miss
      await at(45 * MIN);
      await job.runOnce();
      expect(await blocksOf(unitId)).toHaveLength(2); // two misses, only 30 min apart
      await at(75 * MIN);
      await job.runOnce();
      expect((await blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-20', '2026-11-21']]);
      expect(await blocked(unitId, '2026-11-10', '2026-11-13')).toEqual([0, 0, 0]);
    });

    it('STATUS:CANCELLED gives the nights back at once', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      await job.runOnce();
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13', 'CANCELLED']]);
      await due();
      await job.runOnce();
      expect(await blocksOf(unitId)).toEqual([]);
    });

    it('five errors: backoff 15, 30, 60, 120, 240 min; the block stays, lastSuccessAt stays; Retry-After is honoured up to 24 h', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      await job.runOnce();
      serve(URL_AIRBNB, { status: 500 });

      const gaps: number[] = [];
      let t = NOW.getTime();
      for (let i = 0; i < 6; i++) {
        t = (await feedRow(feedId)).next_pull_at.getTime();
        await fd.travel(new Date(t));
        expect((await job.runOnce()).pulled).toBe(1);
        gaps.push(((await feedRow(feedId)).next_pull_at.getTime() - t) / MIN);
      }
      expect(gaps).toEqual([15, 30, 60, 120, 240, 240]);
      expect(await blocksOf(unitId)).toHaveLength(1);
      const view = (await fd.get('/ical/feeds')).body[0];
      // "Stale since": the last good pull is kept; the feed shows its errors.
      expect([view.status, view.lastSuccessAt, view.consecutiveErrors, view.lastErrorCode]).toEqual(['failing', NOW.toISOString(), 6, 'http_status']);

      serve(URL_AIRBNB, { status: 503, headers: { 'retry-after': String(48 * 3600) } });
      await fd.travel(new Date(t + 240 * MIN));
      await job.runOnce();
      expect(((await feedRow(feedId)).next_pull_at.getTime() - (t + 240 * MIN)) / MIN).toBe(24 * 60);
    });

    it('without pulls for more than 30 min the feed is stale, and its blocks stay', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      await job.runOnce();
      await fd.sql(`UPDATE ical_feed SET enabled = false`);
      await at(31 * MIN);
      expect((await job.runOnce()).pulled).toBe(0);
      await fd.sql(`UPDATE ical_feed SET enabled = true`);
      expect((await fd.get('/ical/feeds')).body[0]).toMatchObject({ status: 'stale', lastSuccessAt: NOW.toISOString() });
      expect(await blocksOf(unitId)).toHaveLength(1);
    });
  });

  describe('lease and no-op ticks', () => {
    it('a feed under a lease is not pulled until the lease is over', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      await fd.sql(`UPDATE ical_feed SET lease_until = $1`, [new Date(NOW.getTime() + MIN).toISOString()]);
      expect((await job.runOnce()).pulled).toBe(0);
      expect(calls).toHaveLength(0);
      await at(MIN);
      expect((await job.runOnce()).pulled).toBe(1);
      expect((await feedRow(feedId)).lease_until).toBeNull();
    });

    it('the same feed at the same time: one pull (two runOnce join; a manual refresh meets the lease with 409)', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      let release: () => void = () => undefined;
      gate = new Promise<void>((r) => {
        release = r;
      });
      const one = job.runOnce();
      const two = job.runOnce();
      for (let i = 0; i < 200 && calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
      expect(calls).toHaveLength(1);
      const refresh = await fd.post(`/ical/feeds/${feedId}/refresh`, {});
      expect([refresh.status, refresh.body.code]).toEqual([409, 'ical_pull_in_progress']);
      release();
      const [a, b] = await Promise.all([one, two]);
      expect([a.pulled, b.pulled]).toEqual([1, 1]);
      expect(calls).toHaveLength(1);
    });

    it('runOnce again without a change: not one new row in audit_log', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      await job.runOnce();
      const before = await auditCount();
      expect(before).toBeGreaterThan(0);
      await due();
      expect((await job.runOnce()).pulled).toBe(1);
      await at(MIN);
      expect(await job.runOnce()).toEqual({ pulled: 0, reconciled: 0, exported: 0 });
      expect(await auditCount()).toBe(before);
    });
  });

  describe('manual refresh, roles and licence', () => {
    it('refresh twice within 60 s: the second is 429; receptionist 200, housekeeping 403', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      const first = await fd.post(`/ical/feeds/${feedId}/refresh`, {}, fd.receptionist);
      expect([first.status, first.body.id, first.body.status, first.body.activeEvents]).toEqual([200, feedId, 'ok', 1]);
      expect(await blocksOf(unitId)).toHaveLength(1);
      fd.setNow(new Date(NOW.getTime() + 60_000));
      const second = await fd.post(`/ical/feeds/${feedId}/refresh`, {}, fd.receptionist);
      expect([second.status, second.body.code]).toEqual([429, 'ical_refresh_too_soon']);
      const hk = await fd.post(`/ical/feeds/${feedId}/refresh`, {}, fd.housekeeping);
      expect([hk.status, hk.body.code]).toEqual([403, 'forbidden_role']);
      expect(calls).toHaveLength(1);
    });

    it('a licence without hotel.channels: runOnce does not pull', async () => {
      await setUp({ modules: ['hotel.core', 'hotel.folio'] });
      const unitId = await untypedUnit();
      const box = fd.app.get<LicensingConfig>(LICENSING_CONFIG).secretBox!;
      await fd.sql(
        `INSERT INTO ical_feed (property_id, unit_id, direction, channel, url_enc, url_host, next_pull_at)
         VALUES ($1, $2, 'import', 'airbnb', $3, $4, $5)`,
        [propertyId, unitId, box.seal(URL_AIRBNB), HOST, NOW.toISOString()],
      );
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      expect(await job.runOnce()).toEqual({ pulled: 0, reconciled: 0, exported: 0 });
      expect(calls).toHaveLength(0);
      expect(await blocksOf(unitId)).toEqual([]);
    });

    it('a backlog of 25 due feeds is pulled in one tick, in batches of three; a feed of an inactive unit is skipped', async () => {
      await setUp({ modules: MODULES, limits: { rooms: 40, users: 10 } }); // the default licence allows 20 rooms
      const box = fd.app.get<LicensingConfig>(LICENSING_CONFIG).secretBox!;
      const unitIds: string[] = [];
      for (let i = 0; i < 26; i++) unitIds.push(await untypedUnit(`Soba ${i + 1}`));
      for (const [i, unitId] of unitIds.entries()) {
        await fd.sql(
          `INSERT INTO ical_feed (property_id, unit_id, direction, channel, url_enc, url_host, next_pull_at)
           VALUES ($1, $2, 'import', 'airbnb', $3, $4, $5)`,
          [propertyId, unitId, box.seal(`https://${HOST}/feed-${i}/${SECRET}.ics`), HOST, NOW.toISOString()],
        );
      }
      // The 26th unit is switched off in the database (the route refuses only a unit with blocks or stays): its feed is not pulled.
      await fd.sql(`UPDATE unit SET active = false WHERE id = $1`, [unitIds[25]]);

      expect(await job.runOnce()).toEqual({ pulled: 25, reconciled: 0, exported: 0 });
      expect(calls).toHaveLength(25);
      expect(new Set(calls.map((c) => c.path)).size).toBe(25);
      const left = await fd.sql<{ n: string }>(
        `SELECT count(*) AS n FROM ical_feed WHERE next_pull_at <= $1 AND unit_id <> $2`,
        [NOW.toISOString(), unitIds[25]],
      );
      expect(Number(left[0].n)).toBe(0);
      // A second tick finds nothing due.
      expect((await job.runOnce()).pulled).toBe(0);
    });

    it('expired licence (safe mode, owner decision 20.12.2026): the job stops, the manual refresh is refused, the blocks stay and no URL is called', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      expect((await job.runOnce()).pulled).toBe(1);
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-14']]);
      await due();
      expect((await job.runOnce()).pulled).toBe(0);
      expect(calls).toHaveLength(1);

      await fd.sql(`UPDATE ical_feed SET last_attempt_at = NULL`);
      // The route: the guard refuses (ical.refresh is not in SAFE_MODE_ALLOWED). Fails if the entry is back.
      const refresh = await fd.post(`/ical/feeds/${feedId}/refresh`, {}, fd.receptionist);
      expect([refresh.status, refresh.body.code]).toEqual([403, 'safe_mode_blocked']);
      // The service: refuses on its own. Fails if the licence check in refreshNow is removed.
      await expect(job.refreshNow(feedId)).rejects.toMatchObject({ code: 'licence_expired_refresh', status: 403 });
      expect(calls).toHaveLength(1);
      expect((await blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-13']]);
    });

    it('hard lock after expiry: the job does not pull, the manual refresh is refused, the blocks stay and no URL is called', async () => {
      await setUp({ modules: MODULES, expiry_mode: 'hard_lock' });
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      expect((await job.runOnce()).pulled).toBe(1);
      fd.shiftLicence(400 * DAY_MS);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-14']]);
      await due();
      expect((await job.runOnce()).pulled).toBe(0);
      await fd.sql(`UPDATE ical_feed SET last_attempt_at = NULL`);
      const refresh = await fd.post(`/ical/feeds/${feedId}/refresh`, {}, fd.receptionist);
      expect(refresh.status).toBe(403);
      await expect(job.refreshNow(feedId)).rejects.toMatchObject({ code: 'licence_expired_refresh', status: 403 });
      expect(calls).toHaveLength(1);
      expect((await blocksOf(unitId)).map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-13']]);
    });
  });
  describe('blocks from a channel and the routes that change blocks', () => {
    it('HTTP DELETE of a channel block: 409 block_managed_by_ical; a type change or deactivation: 409 unit_has_ical_blocks', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      await job.runOnce();
      const [block] = await blocksOf(unitId);
      const del = await fd.del(`/units/${unitId}/blocks/${block.id}`, fd.manager);
      expect([del.status, del.body.code]).toEqual([409, 'block_managed_by_ical']);
      expect(await blocksOf(unitId)).toHaveLength(1);

      const t = await fd.pricedType('SGL', 0);
      const typed = await fd.patch(`/units/${unitId}`, { unitTypeId: t.typeId });
      expect([typed.status, typed.body.code]).toEqual([409, 'unit_has_ical_blocks']);
      const off = await fd.patch(`/units/${unitId}`, { active: false });
      expect([off.status, off.body.code]).toEqual([409, 'unit_has_ical_blocks']);
    });

    it('without hotel.channels in the licence the channel block is not stuck: the front desk deletes it by hand, deactivation says unit_has_blocks', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      await job.runOnce();
      const [block] = await blocksOf(unitId);
      // The route guard still lets the call in (it reads the licence resolver); the module switch is the service's own question.
      const spy = jest.spyOn(fd.app.get(LicenceService), 'isModuleEnabled').mockReturnValue(false);
      try {
        const off = await fd.patch(`/units/${unitId}`, { active: false });
        expect([off.status, off.body.code]).toEqual([409, 'unit_has_blocks']);
        const del = await fd.del(`/units/${unitId}/blocks/${block.id}`, fd.manager);
        expect(del.status).toBe(204);
        expect(await blocksOf(unitId)).toEqual([]);
        expect(spy).toHaveBeenCalledWith('hotel.channels');
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('fix round 1', () => {
    /** A calendar with one more event that the parser must skip (bad_event_skipped: the body is not clean). */
    const dirty = (list: Array<[string, string, string, string?]>) =>
      cal(list).replace('END:VCALENDAR', 'BEGIN:VEVENT\r\nUID:broken\r\nDTSTART;VALUE=DATE:notadate\r\nEND:VEVENT\r\nEND:VCALENDAR');
    const events = () =>
      fd.sql<{ from: string; in_last_body: boolean; missing_count: number }>(
        `SELECT night_from::text AS "from", in_last_body, missing_count FROM ical_event ORDER BY night_from`,
      );
    /** Starts a supertest request now (it is lazy until awaited). */
    const fire = (r: PromiseLike<{ status: number; body: Record<string, unknown> }>) => Promise.resolve(r);
    const holdPulls = () => {
      let release: () => void = () => undefined;
      gate = new Promise<void>((r) => {
        release = r;
      });
      return () => release();
    };
    const waitForCall = async (n: number) => {
      for (let i = 0; i < 300 && calls.length < n; i++) await new Promise((r) => setTimeout(r, 10));
      expect(calls).toHaveLength(n);
    };

    it('lock order: the days locked first cover the existing channel blocks too, beside a type booking at the same time', async () => {
      const t = await fd.pricedType('DBL', 2);
      const [a] = t.unitIds;
      await feed(a);
      serveCal(URL_AIRBNB, [
        ['x', '2026-11-05', '2026-11-08'],
        ['y', '2026-11-10', '2026-11-13'],
      ]);
      await job.runOnce();
      expect((await blocksOf(a)).map((b) => [b.from, b.to])).toEqual([
        ['2026-11-05', '2026-11-08'],
        ['2026-11-10', '2026-11-13'],
      ]);

      serveCal(URL_AIRBNB, [
        ['x', '2026-11-05', '2026-11-08', 'CANCELLED'],
        ['y', '2026-11-10', '2026-11-13'],
      ]);
      await due();
      const spy = jest.spyOn(fd.app.get(InventoryService), 'lockDays');
      try {
        const [tick, booked] = await Promise.all([
          job.runOnce(),
          fire(
            fd.post('/reservations', {
              source: 'front_desk',
              holder: { firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com' },
              stays: [{ unitTypeId: t.typeId, arrival: '2026-11-05', departure: '2026-11-12', adults: 2, children: 0, ratePlanId: t.planId }],
            }),
          ),
        ]);
        expect([tick.pulled, booked.status]).toEqual([1, 201]);
        // The reconciler's lock (scope of the type) spans the released block and the live event at once.
        const typeCalls = spy.mock.calls.filter(([, , scope]) => scope.id === t.typeId).map(([, , , from, to]) => [from, to]);
        expect(typeCalls).toContainEqual(['2026-11-05', '2026-11-13']);
      } finally {
        spy.mockRestore();
      }
      expect((await blocksOf(a)).map((b) => [b.from, b.to])).toEqual([['2026-11-10', '2026-11-13']]);
      expect(await blocked(t.typeId, '2026-11-05', '2026-11-13')).toEqual([0, 0, 0, 0, 0, 1, 1, 1]);
    });

    it('a body with a skipped event and then 304: no absence is counted (last_body_clean), the block stays', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [
        ['a1', '2026-11-10', '2026-11-13'],
        ['a2', '2026-11-20', '2026-11-21'],
      ]);
      await job.runOnce();
      // +15: a clean body without a1, the first absence.
      serveCal(URL_AIRBNB, [['a2', '2026-11-20', '2026-11-21']]);
      await at(15 * MIN);
      await job.runOnce();
      expect((await events()).map((e) => [e.in_last_body, e.missing_count])).toEqual([
        [false, 1],
        [true, 0],
      ]);
      // +30: a body that skipped an event (maybe a1 itself): no absence is counted, and the body is not clean.
      serve(URL_AIRBNB, { status: 200, body: dirty([['a2', '2026-11-20', '2026-11-21']]), headers: { etag: '"dirty"' } });
      await at(30 * MIN);
      await job.runOnce();
      const row = await fd.sql<{ last_body_clean: boolean; etag: string | null; warnings: string[] }>(
        `SELECT last_body_clean, etag, warnings FROM ical_feed WHERE id = $1`,
        [feedId],
      );
      expect(row).toEqual([{ last_body_clean: false, etag: null, warnings: ['bad_event_skipped'] }]);
      expect((await events()).map((e) => e.missing_count)).toEqual([1, 0]);

      // +75: 304 repeats that unclean body. Counted as clean it would be a1's second absence 60 min after
      // the first, and would release it. The job never keeps a validator with an unclean body, so the
      // etag is set by hand here (a row from before that rule) to make the server's 304 reach the rule.
      await fd.sql(`UPDATE ical_feed SET etag = '"dirty"' WHERE id = $1`, [feedId]);
      serve(URL_AIRBNB, { status: 304 });
      await at(75 * MIN);
      await job.runOnce();
      expect(calls[3].headers['If-None-Match']).toBe('"dirty"');
      expect((await events()).map((e) => e.missing_count)).toEqual([1, 0]);
      expect(await blocksOf(unitId)).toHaveLength(2);
    });

    it('an event gone, then 304: the night is given back only after two pulls and 60 min', async () => {
      const unitId = await untypedUnit();
      await feed(unitId);
      serveCal(
        URL_AIRBNB,
        [
          ['a1', '2026-11-10', '2026-11-13'],
          ['a2', '2026-11-20', '2026-11-21'],
        ],
        { etag: '"v1"' },
      );
      await job.runOnce();
      serveCal(URL_AIRBNB, [['a2', '2026-11-20', '2026-11-21']], { etag: '"v2"' });
      await at(15 * MIN);
      await job.runOnce(); // first absence
      serve(URL_AIRBNB, { status: 304 });
      await at(30 * MIN);
      await job.runOnce(); // second absence, 15 min after the first
      expect(calls[2].headers['If-None-Match']).toBe('"v2"');
      expect(await blocksOf(unitId)).toHaveLength(2);
      expect((await events()).map((e) => [e.from, e.missing_count])).toEqual([
        ['2026-11-10', 2],
        ['2026-11-20', 0],
      ]);
      await at(75 * MIN);
      await job.runOnce(); // 60 min after the first absence
      expect((await blocksOf(unitId)).map((b) => b.from)).toEqual(['2026-11-20']);
    });

    it('a new URL during a pull: the old body is dropped, nothing is blocked, the feed is due again', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      const release = holdPulls();
      const tick = job.runOnce();
      await waitForCall(1);
      expect((await fd.patch(`/ical/feeds/${feedId}`, { url: URL_BOOKING })).status).toBe(200);
      release();
      expect((await tick).pulled).toBe(1);
      expect(await blocksOf(unitId)).toEqual([]);
      expect(await events()).toEqual([]);
      const row = await feedRow(feedId);
      expect([row.lease_until, row.last_ok_at, row.next_pull_at.toISOString()]).toEqual([null, null, NOW.toISOString()]);
    });

    it('a feed deleted during a pull: the tick ends without an error and nothing is left', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      const release = holdPulls();
      const tick = job.runOnce();
      await waitForCall(1);
      expect((await fd.del(`/ical/feeds/${feedId}`, fd.manager)).status).toBe(204);
      release();
      expect((await tick).pulled).toBe(1);
      expect(await blocksOf(unitId)).toEqual([]);
      expect(await fd.sql(`SELECT 1 FROM ical_event`)).toEqual([]);
    });

    it('a feed paused during a pull: the body is not applied, no blocks, next_pull_at stays as the pause left it, the lease is released', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      const release = holdPulls();
      const tick = job.runOnce();
      await waitForCall(1);
      expect((await fd.patch(`/ical/feeds/${feedId}`, { enabled: false })).status).toBe(200);
      const paused = await feedRow(feedId);
      release();
      expect((await tick).pulled).toBe(1);
      expect(await blocksOf(unitId)).toEqual([]);
      expect(await events()).toEqual([]);
      const row = await feedRow(feedId);
      // Pausing may leave next_pull_at empty; the pull that finished afterwards must not have changed it either way.
      const at = (d: Date | null): string | null => (d ? d.toISOString() : null);
      expect([row.lease_until, row.last_ok_at, at(row.next_pull_at)]).toEqual([null, null, at(paused.next_pull_at)]);
    });
    it('a night sold through the type with no unit: conflict type_full, no block; blocked never above total', async () => {
      const t = await fd.pricedType('DBL', 2);
      const [a] = t.unitIds;
      await fd.bookStay({ typeId: t.typeId, planId: t.planId }, '2026-11-10', '2026-11-11');
      await fd.bookStay({ typeId: t.typeId, planId: t.planId }, '2026-11-10', '2026-11-11');
      await feed(a);
      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-12']]);
      await job.runOnce();
      expect((await blocksOf(a)).map((b) => [b.from, b.to])).toEqual([['2026-11-11', '2026-11-12']]);
      expect((await conflicts()).map((c) => [c.kind, c.from, c.to, c.open])).toEqual([['type_full', '2026-11-10', '2026-11-11', true]]);
      const days = await fd.sql<{ day: string; total: number; sold: number; blocked: number }>(
        `SELECT day::text AS day, total, sold, blocked FROM inventory_day WHERE scope_id = $1 AND day IN ('2026-11-10', '2026-11-11') ORDER BY day`,
        [t.typeId],
      );
      expect(days).toEqual([
        { day: '2026-11-10', total: 2, sold: 2, blocked: 0 },
        { day: '2026-11-11', total: 2, sold: 0, blocked: 1 },
      ]);
    });

    it('refresh: 409 ical_feed_paused; 404 for an export feed, an unknown id and a feed deleted while it is pulled', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      expect((await fd.patch(`/ical/feeds/${feedId}`, { enabled: false })).status).toBe(200);
      const paused = await fd.post(`/ical/feeds/${feedId}/refresh`, {});
      expect([paused.status, paused.body.code]).toEqual([409, 'ical_feed_paused']);
      expect((await fd.patch(`/ical/feeds/${feedId}`, { enabled: true })).status).toBe(200);

      const [exp] = await fd.sql<{ id: string }>(
        `INSERT INTO ical_feed (property_id, unit_id, direction, channel, token_hash) VALUES ($1, $2, 'export', 'airbnb', $3) RETURNING id`,
        [propertyId, unitId, 'a'.repeat(64)],
      );
      for (const id of [exp.id, '00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
        const res = await fd.post(`/ical/feeds/${id}/refresh`, {});
        expect([id, res.status, res.body.code]).toEqual([id, 404, 'ical_feed_not_found']);
      }
      expect(calls).toHaveLength(0);

      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      const release = holdPulls();
      const pending = fire(fd.post(`/ical/feeds/${feedId}/refresh`, {}));
      await waitForCall(1);
      expect((await fd.del(`/ical/feeds/${feedId}`, fd.manager)).status).toBe(204);
      release();
      const gone = await pending;
      expect([gone.status, gone.body.code]).toEqual([404, 'ical_feed_not_found']);
      expect(await blocksOf(unitId)).toEqual([]);
    });

    it('refresh after an error waits for the backoff and for Retry-After: 429 with retryAfterSeconds', async () => {
      const unitId = await untypedUnit();
      const feedId = await feed(unitId);
      serve(URL_AIRBNB, { status: 500 });
      expect((await fd.post(`/ical/feeds/${feedId}/refresh`, {})).body.consecutiveErrors).toBe(1);
      // 3 min later: past ICAL_REFRESH_MIN_SECONDS, but the 15 min backoff holds.
      await at(3 * MIN);
      const early = await fd.post(`/ical/feeds/${feedId}/refresh`, {});
      expect([early.status, early.body.code, early.body.details?.retryAfterSeconds]).toEqual([429, 'ical_refresh_too_soon', 12 * 60]);
      expect(calls).toHaveLength(1);

      serve(URL_AIRBNB, { status: 503, headers: { 'retry-after': '3600' } });
      await at(15 * MIN);
      expect((await fd.post(`/ical/feeds/${feedId}/refresh`, {})).status).toBe(200);
      await at(20 * MIN);
      const held = await fd.post(`/ical/feeds/${feedId}/refresh`, {});
      expect([held.status, held.body.code, held.body.details?.retryAfterSeconds]).toEqual([429, 'ical_refresh_too_soon', 55 * 60]);

      serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
      await at(75 * MIN);
      const ok = await fd.post(`/ical/feeds/${feedId}/refresh`, {});
      expect([ok.status, ok.body.status]).toEqual([200, 'ok']);
      expect(calls).toHaveLength(3);
    });
  });

  describe('the import URL stays secret; the resolver is checked at every pull', () => {
    it('a pull, a failed pull and a refused address log only the feed id, a code and a count', async () => {
      const lines: string[] = [];
      const record = (...args: unknown[]) => {
        lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      };
      const spies = [
        jest.spyOn(Logger.prototype, 'log').mockImplementation(record),
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(record),
        jest.spyOn(Logger.prototype, 'error').mockImplementation(record),
        jest.spyOn(Logger.prototype, 'debug').mockImplementation(record),
      ];
      let feedId = '';
      try {
        const unitId = await untypedUnit();
        feedId = await feed(unitId);
        serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);
        await job.runOnce();
        serve(URL_AIRBNB, { status: 500 });
        await due();
        await job.runOnce();
        // Pi-hole answers 0.0.0.0: refused before any connection.
        lookupAddrs = [{ address: '0.0.0.0', family: 4 }];
        await due();
        await job.runOnce();
      } finally {
        for (const s of spies) s.mockRestore();
      }
      expect(calls).toHaveLength(2);
      expect((await feedRow(feedId)).last_error_code).toBe('address_not_public');
      // Positive control: the job did log, with the feed id.
      expect(lines.filter((l) => l.includes(feedId))).toHaveLength(3);
      const text = lines.join('\n');
      for (const secret of [SECRET, `${HOST}/airbnb`]) expect(text).not.toContain(secret);
      const stored = (
        await fd.sql<{ t: string }>(
          `SELECT (SELECT coalesce(string_agg(row_to_json(a)::text, ' '), '') FROM audit_log a)
                  || (SELECT coalesce(string_agg(row_to_json(f)::text, ' '), '') FROM ical_feed f) AS t`,
        )
      )[0].t;
      expect(stored).toContain(HOST);
      expect(stored).not.toContain(SECRET);
    });

    it('pull_failed, apply_failed and reconcile_failed log the error name, never the message of the exception', async () => {
      const lines: string[] = [];
      const record = (...args: unknown[]) => {
        lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      };
      const spies = [
        jest.spyOn(Logger.prototype, 'log').mockImplementation(record),
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(record),
        jest.spyOn(Logger.prototype, 'error').mockImplementation(record),
        jest.spyOn(Logger.prototype, 'debug').mockImplementation(record),
      ];
      // A driver or transport error that carries the secret URL in its message.
      const leaky = () => new Error(`connect failed for ${URL_AIRBNB}`);
      const internals = job as unknown as { apply: (...a: unknown[]) => Promise<number> };
      let feedId = '';
      try {
        const unitId = await untypedUnit();
        feedId = await feed(unitId);
        serveCal(URL_AIRBNB, [['a1', '2026-11-10', '2026-11-13']]);

        const get = jest.spyOn(fetcher, 'get').mockRejectedValue(leaky());
        await due();
        await job.runOnce();
        get.mockRestore();

        const apply = jest.spyOn(internals, 'apply').mockRejectedValue(leaky());
        await due();
        await job.runOnce();
        apply.mockRestore();

        // Not due, so the feed's unit goes to the reconcile loop, where the reconciler fails.
        await fd.sql(`UPDATE ical_feed SET next_pull_at = '2999-01-01', lease_until = NULL`);
        const reconciler = fd.app.get(IcalReconciler);
        const needs = jest.spyOn(reconciler, 'needsReconcile').mockResolvedValue(true);
        const reconcile = jest.spyOn(reconciler, 'reconcileUnit').mockRejectedValue(leaky());
        await job.runOnce();
        needs.mockRestore();
        reconcile.mockRestore();
      } finally {
        for (const s of spies) s.mockRestore();
      }
      // Positive controls: each of the three branches logged, with the error name as the code.
      expect(lines.filter((l) => l.includes(`${feedId}: pull_failed (Error)`))).toHaveLength(1);
      expect(lines.filter((l) => l.includes(`${feedId}: apply_failed (Error)`))).toHaveLength(1);
      expect(lines.filter((l) => l.includes('reconcile_failed (Error)'))).toHaveLength(1);
      const text = lines.join('\n');
      for (const secret of [SECRET, `${HOST}/airbnb`, 'connect failed']) expect(text).not.toContain(secret);
      const stored = (
        await fd.sql<{ t: string }>(
          `SELECT (SELECT coalesce(string_agg(row_to_json(a)::text, ' '), '') FROM audit_log a)
                  || (SELECT coalesce(string_agg(row_to_json(f)::text, ' '), '') FROM ical_feed f) AS t`,
        )
      )[0].t;
      expect(stored).not.toContain(SECRET);
      expect(stored).not.toContain('connect failed');
    });
  });
});
