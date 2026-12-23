import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { Readable } from 'node:stream';
import { IcalFetcher, IcalSyncScheduler } from '../src/ical/ical-sync.scheduler';
import { NOW, startFrontDesk, type FrontDesk } from './front-desk';

// The shared harness of the iCal channel e2e specs (outage, duplicates, overlaps). Same idea as
// test/ical-sync.e2e-spec.ts (left as it is): no test goes to the network or to DNS, the resolver and
// the transport of IcalFetcher are fakes, and every pull still runs through safeGetIcal.

export const MODULES = ['hotel.core', 'hotel.folio', 'hotel.channels'];
export const HOST = 'cal.example.test';
export const SECRET = 'SECRET-feed-path-7c41d9';
export const URL_AIRBNB = `https://${HOST}/airbnb/${SECRET}.ics`;
export const URL_AIRBNB_B = `https://${HOST}/airbnb-b/${SECRET}.ics`;
export const URL_BOOKING = `https://${HOST}/booking/${SECRET}.ics`;
export const URL_EXPEDIA = `https://${HOST}/expedia/${SECRET}.ics`;
export const PUBLIC_ADDR = '93.184.216.34';
export const MIN = 60_000;

export type Addr = { address: string; family: 4 | 6 };
export type Reply = { status: number; body?: string; headers?: Record<string, string> };
export type Call = { path: string; headers: Record<string, string>; connectedTo: string | null };
/** [uid, first night, first free night, status?, rrule?] */
export type Ev = [string, string, string, string?, string?];

type LookupHook = (host: string, opts: object, cb: (err: Error | null, address: unknown, family?: number) => void) => void;
type RequestFn = typeof import('node:https').request;

export interface FeedView {
  id: string;
  status: string;
  lastErrorCode: string | null;
  lastSuccessAt: string | null;
  consecutiveErrors: number;
  activeEvents: number;
  nextPullAt: string | null;
  warnings: string[];
}

export interface FeedRow {
  etag: string | null;
  last_error_code: string | null;
  last_outcome: string | null;
  consecutive_errors: number;
  next_pull_at: Date;
  last_ok_at: Date | null;
  empty_streak: number;
  first_empty_at: Date | null;
}

/** A calendar with all-day events. */
export const cal = (events: Ev[]): string =>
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

export class IcalRig {
  replies = new Map<string, Reply>();
  calls: Call[] = [];
  lookupAddrs: Addr[] = [];
  /** While set, the transport fails the request with it (a reset, a TLS error). */
  requestError: (Error & { code?: string }) | null = null;
  propertyId = '';

  constructor(
    readonly fd: FrontDesk,
    readonly job: IcalSyncScheduler,
    readonly fetcher: IcalFetcher,
  ) {}

  private fakeRequest = (options: RequestOptions, cb: (res: IncomingMessage) => void) => {
    const call: Call = { path: String(options.path), headers: { ...(options.headers as unknown as Record<string, string>) }, connectedTo: null };
    this.calls.push(call);
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    req.destroy = () => undefined;
    req.end = () => {
      if (this.requestError) {
        const err = this.requestError;
        process.nextTick(() => req.emit('error', err));
        return;
      }
      (options.lookup as unknown as LookupHook)(String(options.hostname), {}, (err, address) => {
        if (err) {
          req.emit('error', err);
          return;
        }
        call.connectedTo = String(address);
        const reply = this.replies.get(call.path.split('?')[0]) ?? this.replies.get('default')!;
        void Promise.resolve().then(() => {
          const res = Object.assign(Readable.from(reply.body === undefined ? [] : [Buffer.from(reply.body)]), {
            statusCode: reply.status,
            headers: reply.headers ?? {},
          });
          cb(res as unknown as IncomingMessage);
        });
      });
    };
    return req;
  };

  async setUp(licence: Parameters<FrontDesk['reset']>[0] = { modules: MODULES }): Promise<void> {
    await this.fd.reset(licence);
    this.propertyId = (await this.fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
    this.replies = new Map([['default', { status: 200, body: cal([]) }]]);
    this.calls = [];
    this.lookupAddrs = [{ address: PUBLIC_ADDR, family: 4 }];
    this.requestError = null;
    this.fetcher.deps = {
      lookup: async () => this.lookupAddrs,
      request: this.fakeRequest as unknown as RequestFn,
    };
  }

  close(): Promise<void> {
    return this.fd.close();
  }

  serve(url: string, reply: Reply): void {
    this.replies.set(new URL(url).pathname, reply);
  }

  serveCal(url: string, events: Ev[], headers?: Record<string, string>): void {
    this.serve(url, { status: 200, body: cal(events), headers });
  }

  /** Moves the clock to NOW + ms (absolute, not relative to the last call). */
  at(ms: number): Promise<void> {
    return this.fd.travel(new Date(NOW.getTime() + ms));
  }

  /** Makes every import feed due now (the clock of the test). */
  due(): Promise<unknown[]> {
    return this.fd.sql(`UPDATE ical_feed SET next_pull_at = '2000-01-01', lease_until = NULL`);
  }

  async untypedUnit(name = 'Apartman 7'): Promise<string> {
    const res = await this.fd.post('/units', { name }, this.fd.manager);
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  async feed(unitId: string, channel = 'airbnb', url = URL_AIRBNB): Promise<string> {
    const res = await this.fd.post('/ical/feeds', { unitId, direction: 'import', channel, url }, this.fd.manager);
    expect(res.status).toBe(201);
    return res.body.feed.id as string;
  }

  blocksOf(unitId: string) {
    return this.fd.sql<{ id: string; from: string; to: string; reason: string; created_by: string | null }>(
      `SELECT id, lower(period)::text AS "from", upper(period)::text AS "to", reason, created_by
         FROM unit_block WHERE unit_id = $1 ORDER BY lower(period)`,
      [unitId],
    );
  }

  /** The channels of each channel block of a unit, in the order of the blocks. */
  links(unitId: string) {
    return this.fd.sql<{ from: string; channels: string[] }>(
      `SELECT lower(b.period)::text AS "from", l.channels
         FROM ical_block_link l JOIN unit_block b ON b.id = l.block_id WHERE b.unit_id = $1 ORDER BY lower(b.period)`,
      [unitId],
    );
  }

  /** blocked per night of [from, to) in a scope (a unit without a type is its own scope). */
  async blocked(scopeId: string, from: string, to: string): Promise<number[]> {
    const rows = await this.fd.sql<{ day: string; blocked: number }>(
      `SELECT g.day::date::text AS day, coalesce(d.blocked, 0) AS blocked
         FROM generate_series($2::date, $3::date - 1, interval '1 day') AS g(day)
         LEFT JOIN inventory_day d ON d.scope_id = $1 AND d.day = g.day::date ORDER BY g.day`,
      [scopeId, from, to],
    );
    return rows.map((x) => x.blocked);
  }

  conflicts() {
    return this.fd.sql<{ kind: string; from: string; to: string; stay_id: string | null; open: boolean }>(
      `SELECT kind, night_from::text AS "from", night_to::text AS "to", stay_id, resolved_at IS NULL AS open
         FROM ical_conflict ORDER BY night_from, night_to, kind, detected_at`,
    );
  }

  events(feedId: string) {
    return this.fd.sql<{
      from: string;
      to: string;
      in_last_body: boolean;
      missing_count: number;
      first_seen_at: Date;
      last_seen_at: Date;
    }>(
      `SELECT night_from::text AS "from", night_to::text AS "to", in_last_body, missing_count, first_seen_at, last_seen_at
         FROM ical_event WHERE feed_id = $1 ORDER BY night_from, key`,
      [feedId],
    );
  }

  async feedRow(id: string): Promise<FeedRow> {
    return (await this.fd.sql<FeedRow>(`SELECT * FROM ical_feed WHERE id = $1`, [id]))[0];
  }

  async view(id: string): Promise<FeedView> {
    const list = (await this.fd.get('/ical/feeds')).body as FeedView[];
    const found = list.find((v) => v.id === id);
    if (!found) throw new Error('ical-rig: feed not in the list');
    return found;
  }

  async auditCount(): Promise<number> {
    return Number((await this.fd.sql<{ n: string }>(`SELECT count(*) AS n FROM audit_log`))[0].n);
  }
}

export async function createRig(): Promise<IcalRig> {
  const fd = await startFrontDesk();
  return new IcalRig(fd, fd.app.get(IcalSyncScheduler), fd.app.get(IcalFetcher));
}
