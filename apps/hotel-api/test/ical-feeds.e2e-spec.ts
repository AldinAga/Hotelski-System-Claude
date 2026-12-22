import { createHash, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { AuthUser } from '../src/auth/sessions.service';
import { DB, type Db } from '../src/db/tokens';
import { UnitBlocksService } from '../src/inventory/unit-blocks.service';
import { LICENSING_CONFIG, type LicensingConfig } from '../src/licensing/licensing.config';
import { applyPull, type FeedCounters, type StoredEvent } from '../src/ical/ical-release';
import { DAY_MS, NOW, startFrontDesk, type FrontDesk } from './front-desk';

const MODULES = ['hotel.core', 'hotel.folio', 'hotel.channels'];
const PUBLIC_BASE = 'http://hub-web.test:4211';
// The secret parts of the import URL: the path token and the query value. None may leave the database.
const SECRET_PATH = 'SECRET-ical-token-7f3a91';
const SECRET_QUERY = 'qsecret-91c4';
const URL_OK = `https://cal.example.test/ical/${SECRET_PATH}.ics?s=${SECRET_QUERY}`;
const HOST_OK = 'cal.example.test';

describe('iCal feeds (e2e)', () => {
  let fd: FrontDesk;
  let db: Db;
  let propertyId: string;
  let typeId: string;
  let unitId: string;

  beforeAll(async () => {
    fd = await startFrontDesk();
    db = fd.app.get(DB);
  });
  afterAll(async () => {
    await fd?.close();
  });

  async function setUp(modules = MODULES, units = 1) {
    await fd.reset({ modules });
    propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
    const t = await fd.pricedType('DBL', units);
    typeId = t.typeId;
    unitId = t.unitIds[0];
    return t;
  }
  const pair = () =>
    fd.sql(
      `INSERT INTO hub_link (property_id, hub_url, public_base_url, credential_enc, tenant_slug) VALUES ($1, 'http://hub.test:4210', $2, 'sealed', 'demo-hotel')`,
      [propertyId, PUBLIC_BASE],
    );

  beforeEach(() => setUp());

  const createImport = (body: object = {}, cookie = fd.manager) =>
    fd.post('/ical/feeds', { unitId, direction: 'import', channel: 'airbnb', url: URL_OK, ...body }, cookie);
  const createExport = (body: object = {}, cookie = fd.manager) =>
    fd.post('/ical/feeds', { unitId, direction: 'export', channel: 'airbnb', ...body }, cookie);
  const rows = () => fd.sql<Record<string, unknown>>(`SELECT * FROM ical_feed ORDER BY created_at`);
  const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
  const tokenOf = (exportUrl: string) => /\/ical\/([A-Za-z0-9_-]+)\.ics$/.exec(exportUrl)![1];
  /** Every text of the database a secret could be written to, as one string (a positive control is asserted by each caller). */
  const everywhere = async (): Promise<string> => {
    const [r] = await fd.sql<{ t: string }>(
      `SELECT (SELECT coalesce(string_agg(row_to_json(a)::text, ' '), '') FROM audit_log a)
              || (SELECT coalesce(string_agg(row_to_json(h)::text, ' '), '') FROM hub_outbox h)
              || (SELECT coalesce(string_agg(row_to_json(m)::text, ' '), '') FROM outbox_message m) AS t`,
    );
    return r.t;
  };

  describe('the import URL is a secret', () => {
    it('GET returns urlHost and no secret part; url_enc opened with the SecretBox is exactly the typed URL', async () => {
      const created = await createImport();
      expect(created.status).toBe(201);
      expect(created.body.feed).toMatchObject({
        unitId,
        direction: 'import',
        channel: 'airbnb',
        enabled: true,
        urlHost: HOST_OK,
        status: 'never',
        nextPullAt: NOW.toISOString(),
        warnings: [],
        activeEvents: 0,
      });
      expect(created.body.exportUrl).toBeUndefined();

      const listed = await fd.get('/ical/feeds');
      expect(listed.status).toBe(200);
      expect(listed.body).toHaveLength(1);
      expect(listed.body[0]).toEqual(created.body.feed);
      for (const text of [JSON.stringify(created.body), JSON.stringify(listed.body)]) {
        expect(text).not.toContain(SECRET_PATH);
        expect(text).not.toContain(SECRET_QUERY);
        expect(text).not.toContain('example.test/ical');
      }

      // Positive control: the sealed value does hold the URL, so the absence above is not an empty column.
      const [row] = await fd.sql<{ url_enc: string; url_host: string }>(`SELECT url_enc, url_host FROM ical_feed`);
      expect(row.url_host).toBe(HOST_OK);
      expect(row.url_enc).not.toContain(SECRET_PATH);
      expect(fd.app.get<LicensingConfig>(LICENSING_CONFIG).secretBox!.open(row.url_enc)).toBe(URL_OK);
    });

    it('the secret part is in no text column of audit_log, hub_outbox or outbox_message, and in no logged line', async () => {
      const lines: string[] = [];
      const record = (...args: unknown[]) => {
        lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      };
      const spies = [
        jest.spyOn(Logger.prototype, 'log').mockImplementation(record),
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(record),
        jest.spyOn(Logger.prototype, 'error').mockImplementation(record),
        jest.spyOn(Logger.prototype, 'debug').mockImplementation(record),
        jest.spyOn(Logger.prototype, 'verbose').mockImplementation(record),
        jest.spyOn(Logger, 'log').mockImplementation(record),
        jest.spyOn(Logger, 'warn').mockImplementation(record),
        jest.spyOn(Logger, 'error').mockImplementation(record),
        jest.spyOn(Logger, 'debug').mockImplementation(record),
        jest.spyOn(Logger, 'verbose').mockImplementation(record),
      ];
      try {
        // Positive control: the recorder sees what a Logger writes.
        new Logger('probe').warn('probe-line');
        expect(lines).toContain('probe-line');

        const feedId = (await createImport()).body.feed.id as string;
        // A refused URL (secret in the path) must not come back in the error or the log either.
        const refused = await createImport({ channel: 'booking', url: `http://cal.example.test/${SECRET_PATH}.ics?s=${SECRET_QUERY}` });
        expect(refused.status).toBe(422);
        expect(JSON.stringify(refused.body)).not.toContain(SECRET_PATH);
        expect(JSON.stringify(refused.body)).not.toContain(SECRET_QUERY);
        expect((await fd.patch(`/ical/feeds/${feedId}`, { url: `https://other.example.test/x/${SECRET_PATH}-2.ics` })).status).toBe(200);
        expect((await fd.patch(`/ical/feeds/${feedId}`, { enabled: false })).status).toBe(200);
        expect((await fd.get('/ical/feeds')).status).toBe(200);
        expect((await fd.del(`/ical/feeds/${feedId}`, fd.manager)).status).toBe(204);
      } finally {
        for (const s of spies) s.mockRestore();
      }
      const stored = await everywhere();
      // Positive control: the audit rows of these actions exist, so the scan read something.
      for (const action of ['ical.feed_create', 'ical.feed_update', 'ical.feed_delete']) expect(stored).toContain(action);
      expect(stored).toContain(HOST_OK);
      for (const secret of [SECRET_PATH, SECRET_QUERY, 'example.test/ical']) {
        expect(stored).not.toContain(secret);
        expect(lines.join('\n')).not.toContain(secret);
      }
    });

    it('PATCH url: the new URL is stored sealed, and its secret part is in no other column of the feed', async () => {
      const feedId = (await createImport()).body.feed.id as string;
      const NEW_SECRET = 'SECRET-ical-patched-b81d20';
      const newUrl = `https://moved.example.test/ical/${NEW_SECRET}.ics?s=${NEW_SECRET}-q`;
      expect((await fd.patch(`/ical/feeds/${feedId}`, { url: newUrl })).status).toBe(200);

      const [row] = await fd.sql<{ url_enc: string; url_host: string; rest: string }>(
        `SELECT url_enc, url_host, (row_to_json(f)::jsonb - 'url_enc')::text AS rest FROM ical_feed f`,
      );
      expect(row.url_host).toBe('moved.example.test');
      expect(row.url_enc).not.toContain(NEW_SECRET);
      expect(row.url_enc).not.toContain('moved.example.test');
      // Positive control: the sealed value opens to exactly the new URL, and the old one is gone.
      expect(fd.app.get<LicensingConfig>(LICENSING_CONFIG).secretBox!.open(row.url_enc)).toBe(newUrl);
      for (const secret of [NEW_SECRET, SECRET_PATH, SECRET_QUERY]) expect(row.rest).not.toContain(secret);
      expect(row.rest).toContain('moved.example.test');
      expect(await everywhere()).not.toContain(NEW_SECRET);
    });

    it('webcal:// is stored as https:// ; http://, port 8443, user:pw@ and a LAN address are 422 on the field url', async () => {
      const web = await createImport({ url: `WEBCAL://cal.example.test/${SECRET_PATH}.ics` });
      expect([web.status, web.body.feed.urlHost]).toEqual([201, HOST_OK]);
      const [row] = await fd.sql<{ url_enc: string }>(`SELECT url_enc FROM ical_feed`);
      expect(fd.app.get<LicensingConfig>(LICENSING_CONFIG).secretBox!.open(row.url_enc)).toBe(`https://cal.example.test/${SECRET_PATH}.ics`);

      const cases: Array<[string, unknown, string]> = [
        ['http', `http://cal.example.test/${SECRET_PATH}.ics`, 'scheme_not_https'],
        ['port', `https://cal.example.test:8443/${SECRET_PATH}.ics`, 'port_not_allowed'],
        ['credentials', `https://user:pw@cal.example.test/${SECRET_PATH}.ics`, 'credentials_in_url'],
        ['lan', 'https://192.168.1.199/x.ics', 'address_not_public'],
        ['text', 'not a url', 'url_invalid'],
      ];
      for (const [name, url, reason] of cases) {
        const res = await createImport({ channel: 'booking', url });
        expect([name, res.status, res.body.code, res.body.details?.field, res.body.details?.reason]).toEqual([
          name,
          422,
          'validation_failed',
          'url',
          reason,
        ]);
        expect(JSON.stringify(res.body)).not.toContain(SECRET_PATH);
      }
      for (const url of [undefined, null, 5]) {
        const res = await createImport({ channel: 'booking', url });
        expect([res.status, res.body.details?.field]).toEqual([422, 'url']);
      }
      expect(await rows()).toHaveLength(1);
    });
  });

  describe('the export token', () => {
    // Export is refused until Tasks 7 and 8 (ICAL_EXPORT_ENABLED). The three it.skip tests below are written
    // for the enabled export; Task 7/8 turns the flag on and removes the .skip.
    it('create and rotate for export are 409 ical_export_unavailable, with the hub paired too; nothing is written', async () => {
      await pair();
      const created = await createExport();
      expect([created.status, created.body.code]).toEqual([409, 'ical_export_unavailable']);
      expect(await rows()).toHaveLength(0);
      const exportId = randomUUID();
      await fd.sql(
        `INSERT INTO ical_feed (id, property_id, unit_id, direction, channel, token_hash) VALUES ($1, $2, $3, 'export', 'airbnb', $4)`,
        [exportId, propertyId, unitId, sha256('t')],
      );
      for (const id of [exportId, randomUUID()]) {
        const rotated = await fd.post(`/ical/feeds/${id}/rotate`, {}, fd.manager);
        expect([rotated.status, rotated.body.code]).toEqual([409, 'ical_export_unavailable']);
      }
      expect((await fd.sql<{ token_hash: string }>(`SELECT token_hash FROM ical_feed`))[0].token_hash).toBe(sha256('t'));
      // An export feed is never reported as ok while export is unavailable.
      const listed = await fd.get('/ical/feeds');
      expect([listed.body[0].direction, listed.body[0].status]).toEqual(['export', 'export_unavailable']);
    });

    it.skip('exportUrl once; the database holds only its sha256; a later GET does not return it (Task 7/8)', async () => {
      await pair();
      const created = await createExport();
      expect(created.status).toBe(201);
      const url = created.body.exportUrl as string;
      expect(url.startsWith(`${PUBLIC_BASE}/api/hub/v1/ical/`)).toBe(true);
      const token = tokenOf(url);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(created.body.feed).toMatchObject({ direction: 'export', urlHost: null, status: 'ok', nextPullAt: null });
      expect(created.body.feed.tokenRotatedAt).toBe(NOW.toISOString());

      const [row] = await fd.sql<{ token_hash: string; url_enc: string | null; whole: string }>(
        `SELECT token_hash, url_enc, row_to_json(f)::text AS whole FROM ical_feed f`,
      );
      expect(row.token_hash).toBe(sha256(token));
      expect(row.url_enc).toBeNull();
      expect(row.whole).not.toContain(token);

      const listed = await fd.get('/ical/feeds');
      expect(JSON.stringify(listed.body)).not.toContain(token);
      expect(listed.body[0].exportUrl).toBeUndefined();
      expect(await everywhere()).not.toContain(token);
    });

    it.skip('without a paired hub: 409 hub_not_paired and nothing is written (Task 7/8)', async () => {
      const res = await createExport();
      expect([res.status, res.body.code]).toEqual([409, 'hub_not_paired']);
      expect(await rows()).toHaveLength(0);
    });

    it.skip('rotation: a new hash, the old hash is nowhere in ical_feed, the new URL differs (Task 7/8)', async () => {
      await pair();
      const created = await createExport();
      const oldHash = sha256(tokenOf(created.body.exportUrl));
      fd.setNow(new Date(NOW.getTime() + 3_600_000));
      const rotated = await fd.post(`/ical/feeds/${created.body.feed.id}/rotate`, {}, fd.manager);
      expect(rotated.status).toBe(200);
      const newToken = tokenOf(rotated.body.exportUrl);
      expect(newToken).not.toBe(tokenOf(created.body.exportUrl));
      expect(rotated.body.feed.tokenRotatedAt).toBe(new Date(NOW.getTime() + 3_600_000).toISOString());
      const [row] = await fd.sql<{ token_hash: string; whole: string }>(`SELECT token_hash, row_to_json(f)::text AS whole FROM ical_feed f`);
      expect(row.token_hash).toBe(sha256(newToken));
      expect(row.whole).not.toContain(oldHash);
      expect(row.whole).not.toContain(newToken);
      expect(await fd.sql(`SELECT 1 FROM ical_feed WHERE token_hash = $1`, [oldHash])).toHaveLength(0);
      const audit = await fd.sql<{ after: Record<string, unknown> }>(`SELECT after FROM audit_log WHERE action = 'ical.token_rotate'`);
      expect(audit).toEqual([{ after: { unitId, channel: 'airbnb' } }]);
    });

    it.skip('an import has no token: rotate is 409 ical_feed_not_export; an unknown id is 404 (Task 7/8)', async () => {
      const feedId = (await createImport()).body.feed.id;
      const res = await fd.post(`/ical/feeds/${feedId}/rotate`, {}, fd.manager);
      expect([res.status, res.body.code]).toEqual([409, 'ical_feed_not_export']);
      expect((await fd.post(`/ical/feeds/${randomUUID()}/rotate`, {}, fd.manager)).status).toBe(404);
      expect((await fd.post('/ical/feeds/not-a-uuid/rotate', {}, fd.manager)).status).toBe(404);
    });
  });

  describe('creating, changing and deleting', () => {
    it('a duplicate (unit, direction, channel) is 409 ical_feed_exists; another channel is allowed', async () => {
      expect((await createImport()).status).toBe(201);
      const again = await createImport({ url: 'https://other.example.test/b.ics' });
      expect([again.status, again.body.code]).toEqual([409, 'ical_feed_exists']);
      expect((await createImport({ channel: 'booking' })).status).toBe(201);
      expect(await rows()).toHaveLength(2);
    });

    it('an inactive unit is 409 unit_inactive; an unknown unit is 404; bad direction, channel or unitId is 422', async () => {
      expect((await fd.patch(`/units/${unitId}`, { active: false })).status).toBe(200);
      const res = await createImport();
      expect([res.status, res.body.code]).toEqual([409, 'unit_inactive']);
      expect((await createImport({ unitId: randomUUID() })).status).toBe(404);
      for (const [field, body] of [
        ['unitId', { unitId: 'x' }],
        ['direction', { direction: 'both' }],
        ['channel', { channel: 'tripadvisor' }],
      ] as const) {
        const bad = await createImport(body);
        expect([field, bad.status, bad.body.details?.field]).toEqual([field, 422, field]);
      }
    });

    it('a type with two active units gives each unit its own feed (owner decision 20.12.2026: no ical_unit_type_shared)', async () => {
      const t = await setUp(MODULES, 2);
      const [a, b] = t.unitIds;
      const first = await createImport({ unitId: a });
      const second = await createImport({ unitId: b, url: 'https://cal.example.test/other.ics' });
      expect([first.status, second.status]).toEqual([201, 201]);
      expect((await fd.get('/ical/feeds')).body.map((f: { unitId: string }) => f.unitId).sort()).toEqual([a, b].sort());
    });

    it('PATCH: disable pauses and stops the pulls; enable schedules one now; a new URL keeps the events and forgets etag and errors', async () => {
      const feedId = (await createImport()).body.feed.id as string;
      await fd.sql(
        `INSERT INTO ical_event (property_id, feed_id, key, night_from, night_to) VALUES ($1, $2, 'k1', '2026-11-10', '2026-11-12')`,
        [propertyId, feedId],
      );
      await fd.sql(`UPDATE ical_feed SET etag = 'W/"1"', last_modified = 'x', consecutive_errors = 3, last_error_code = 'timeout'`);

      const off = await fd.patch(`/ical/feeds/${feedId}`, { enabled: false });
      expect([off.status, off.body.status, off.body.enabled, off.body.nextPullAt]).toEqual([200, 'paused', false, null]);

      fd.setNow(new Date(NOW.getTime() + 60_000));
      const on = await fd.patch(`/ical/feeds/${feedId}`, { enabled: true });
      expect([on.body.enabled, on.body.nextPullAt]).toEqual([true, new Date(NOW.getTime() + 60_000).toISOString()]);

      // enabled:true on an already enabled feed schedules nothing.
      fd.setNow(new Date(NOW.getTime() + 120_000));
      const same = await fd.patch(`/ical/feeds/${feedId}`, { enabled: true });
      expect(same.body.nextPullAt).toBe(new Date(NOW.getTime() + 60_000).toISOString());

      const moved = await fd.patch(`/ical/feeds/${feedId}`, { url: 'https://new.example.test/x/y.ics' });
      expect([moved.status, moved.body.urlHost, moved.body.consecutiveErrors, moved.body.lastErrorCode, moved.body.activeEvents]).toEqual([
        200,
        'new.example.test',
        0,
        null,
        1,
      ]);
      const [row] = await fd.sql<{ etag: string | null; last_modified: string | null }>(`SELECT etag, last_modified FROM ical_feed`);
      expect(row).toEqual({ etag: null, last_modified: null });

      for (const body of [{}, { enabled: 'yes' }, { url: 5 }]) {
        expect((await fd.patch(`/ical/feeds/${feedId}`, body)).status).toBe(422);
      }
      expect((await fd.patch(`/ical/feeds/${randomUUID()}`, { enabled: false })).status).toBe(404);
    });

    it('a new URL zeroes the release counters: the first empty pull of the new source releases nothing', async () => {
      const feedId = (await createImport()).body.feed.id as string;
      const twoHoursAgo = new Date(NOW.getTime() - 2 * 3_600_000).toISOString();
      await fd.sql(
        `UPDATE ical_feed SET empty_streak = 2, first_empty_at = $1, last_body_clean = false WHERE id = $2`,
        [twoHoursAgo, feedId],
      );
      await fd.sql(
        `INSERT INTO ical_event (property_id, feed_id, key, night_from, night_to, in_last_body, missing_count, first_missing_at)
         VALUES ($1, $2, 'k1', '2026-11-10', '2026-11-12', false, 1, $3)`,
        [propertyId, feedId, twoHoursAgo],
      );
      const counters = async () => {
        const [f] = await fd.sql<{ empty_streak: number; first_empty_at: Date | null; last_body_clean: boolean }>(
          `SELECT empty_streak, first_empty_at, last_body_clean FROM ical_feed`,
        );
        const [e] = await fd.sql<{ key: string; missing_count: number; first_missing_at: Date | null }>(
          `SELECT key, missing_count, first_missing_at FROM ical_event`,
        );
        const prev: StoredEvent[] = [
          {
            key: e.key,
            from: '2026-11-10',
            to: '2026-11-12',
            inLastBody: false,
            missingCount: e.missing_count,
            firstMissingAt: e.first_missing_at === null ? null : new Date(e.first_missing_at).toISOString(),
          },
        ];
        const c: FeedCounters = {
          emptyStreak: f.empty_streak,
          firstEmptyAt: f.first_empty_at === null ? null : new Date(f.first_empty_at).toISOString(),
          lastBodyClean: f.last_body_clean,
        };
        // An empty, clean body from the source: what would the release rule do with these stored counters?
        return applyPull(prev, c, { kind: 'body', events: [], clean: true }, NOW, '2026-11-02').released;
      };
      // Positive control: with the old counters the same pull releases the event.
      expect(await counters()).toEqual(['k1']);

      const moved = await fd.patch(`/ical/feeds/${feedId}`, { url: 'https://new.example.test/x/y.ics' });
      expect(moved.status).toBe(200);
      expect(await fd.sql(`SELECT empty_streak, first_empty_at, last_body_clean FROM ical_feed`)).toEqual([
        { empty_streak: 0, first_empty_at: null, last_body_clean: true },
      ]);
      expect(await fd.sql(`SELECT missing_count, first_missing_at FROM ical_event`)).toEqual([{ missing_count: 0, first_missing_at: null }]);
      expect(await counters()).toEqual([]);
    });

    it('status: ok right after a pull, stale after ICAL_STALE_MS (30 min), failing with consecutive errors', async () => {
      const feedId = (await createImport()).body.feed.id as string;
      await fd.sql(`UPDATE ical_feed SET last_ok_at = $1, last_attempt_at = $1`, [NOW.toISOString()]);
      const at = (ms: number) => fd.setNow(new Date(NOW.getTime() + ms));
      const status = async () => (await fd.get('/ical/feeds')).body[0] as { status: string; lastSuccessAt: string };
      expect((await status()).status).toBe('ok');
      at(30 * 60_000);
      expect((await status()).status).toBe('ok');
      at(30 * 60_000 + 1000);
      const stale = await status();
      expect([stale.status, stale.lastSuccessAt]).toEqual(['stale', NOW.toISOString()]);
      await fd.sql(`UPDATE ical_feed SET consecutive_errors = 2 WHERE id = $1`, [feedId]);
      expect((await status()).status).toBe('failing');
    });

    const blocks = () => fd.app.get(UnitBlocksService);
    const actor = () => ({ id: fd.managerId }) as AuthUser;
    const block = (from: string, to: string, reason: 'channel' | 'other', unit = unitId) =>
      db.transaction((tx) => blocks().createInTx(tx, { kind: 'user', user: actor() }, propertyId, unit, { from, to, reason, note: null }));
    const link = (blockId: string, channels: string[]) =>
      fd.sql(`INSERT INTO ical_block_link (property_id, block_id, channels) VALUES ($1, $2, $3::text[])`, [propertyId, blockId, channels]);
    const links = async () =>
      Object.fromEntries((await fd.sql<{ block_id: string; channels: string[] }>(`SELECT block_id, channels FROM ical_block_link`)).map((r) => [r.block_id, r.channels]));

    it('deleting an import: its events go, the nights only it held are given back; every other block stays as it was', async () => {
      const t = await setUp(MODULES, 2);
      const feedId = (await createImport()).body.feed.id as string;
      const own = await block('2026-11-10', '2026-11-13', 'channel');
      const shared = await block('2026-11-20', '2026-11-22', 'channel');
      const manual = await block('2026-12-01', '2026-12-03', 'other');
      // One block for each predicate of releaseChannel: another channel only, another unit, an ended block.
      const bookingOnly = await block('2026-11-25', '2026-11-27', 'channel');
      const otherUnit = await block('2026-12-10', '2026-12-12', 'channel', t.unitIds[1]);
      const [ended] = await fd.sql<{ id: string }>(
        `INSERT INTO unit_block (property_id, unit_id, period, reason) VALUES ($1, $2, daterange('2026-10-20', '2026-10-25'), 'channel') RETURNING id`,
        [propertyId, unitId],
      );
      await link(own.id, ['airbnb']);
      await link(shared.id, ['airbnb', 'booking']);
      await link(bookingOnly.id, ['booking']);
      await link(otherUnit.id, ['airbnb']);
      await link(ended.id, ['airbnb']);
      await fd.sql(
        `INSERT INTO ical_event (property_id, feed_id, key, night_from, night_to) VALUES ($1, $2, 'k1', '2026-11-10', '2026-11-13')`,
        [propertyId, feedId],
      );
      const blocked = async (from: string, to: string) =>
        Number(
          (
            await fd.sql<{ n: string }>(
              `SELECT coalesce(sum(blocked), 0) AS n FROM inventory_day WHERE scope_id = $1 AND day >= $2::date AND day < $3::date`,
              [typeId, from, to],
            )
          )[0].n,
        );
      // Positive control: the blocks do hold nights before the delete.
      expect([await blocked('2026-11-10', '2026-11-13'), await blocked('2026-11-20', '2026-11-22'), await blocked('2026-12-01', '2026-12-03')]).toEqual([3, 2, 2]);

      expect((await fd.del(`/ical/feeds/${feedId}`, fd.manager)).status).toBe(204);

      expect(await rows()).toHaveLength(0);
      expect(await fd.sql(`SELECT 1 FROM ical_event`)).toHaveLength(0);
      expect([await blocked('2026-11-10', '2026-11-13'), await blocked('2026-11-20', '2026-11-22'), await blocked('2026-12-01', '2026-12-03')]).toEqual([0, 2, 2]);
      const left = await fd.sql<{ id: string }>(`SELECT id FROM unit_block ORDER BY lower(period)`);
      expect(left.map((r) => r.id)).toEqual([ended.id, shared.id, bookingOnly.id, manual.id, otherUnit.id]);
      // The shared block loses only airbnb; the others keep their links untouched (the ended block is history).
      expect(await links()).toEqual({
        [ended.id]: ['airbnb'],
        [shared.id]: ['booking'],
        [bookingOnly.id]: ['booking'],
        [otherUnit.id]: ['airbnb'],
      });
      const audit = await fd.sql<{ before: Record<string, unknown> }>(`SELECT before FROM audit_log WHERE action = 'ical.feed_delete'`);
      expect(audit).toEqual([{ before: { unitId, direction: 'import', channel: 'airbnb', urlHost: HOST_OK } }]);
    });

    it('two feeds of one unit deleted at the same time leave no block without a channel', async () => {
      await setUp(MODULES, 1);
      const airbnb = (await createImport()).body.feed.id as string;
      const booking = (await createImport({ channel: 'booking', url: 'https://cal.example.test/b.ics' })).body.feed.id as string;
      const shared = await block('2026-11-10', '2026-11-13', 'channel');
      const airbnbOnly = await block('2026-11-20', '2026-11-22', 'channel');
      await link(shared.id, ['airbnb', 'booking']);
      await link(airbnbOnly.id, ['airbnb']);
      const [a, b] = await Promise.all([fd.del(`/ical/feeds/${airbnb}`, fd.manager), fd.del(`/ical/feeds/${booking}`, fd.manager)]);
      expect([a.status, b.status]).toEqual([204, 204]);
      expect(await rows()).toHaveLength(0);
      // Both channels are gone, so no block of theirs may be left, and no nights held for them.
      expect(await fd.sql(`SELECT 1 FROM unit_block`)).toHaveLength(0);
      expect(await links()).toEqual({});
      const [{ n }] = await fd.sql<{ n: string }>(`SELECT coalesce(sum(blocked), 0) AS n FROM inventory_day WHERE scope_id = $1`, [typeId]);
      expect(Number(n)).toBe(0);
    });
  });

  describe('roles, licence and safe mode', () => {
    it('receptionist reads (200) but cannot create, change, delete or rotate (403); housekeeping cannot read', async () => {
      const feedId = (await createImport()).body.feed.id as string;
      const exportId = randomUUID();
      await fd.sql(
        `INSERT INTO ical_feed (id, property_id, unit_id, direction, channel, token_hash) VALUES ($1, $2, $3, 'export', 'airbnb', $4)`,
        [exportId, propertyId, unitId, sha256('t')],
      );
      expect((await fd.get('/ical/feeds', fd.receptionist)).status).toBe(200);
      expect((await fd.get('/ical/feeds', fd.owner)).status).toBe(200);
      const denied = [
        await fd.post('/ical/feeds', { unitId, direction: 'import', channel: 'booking', url: URL_OK }, fd.receptionist),
        await fd.patch(`/ical/feeds/${feedId}`, { enabled: false }, fd.receptionist),
        await fd.del(`/ical/feeds/${feedId}`, fd.receptionist),
        await fd.post(`/ical/feeds/${exportId}/rotate`, {}, fd.receptionist),
      ];
      expect(denied.map((r) => [r.status, r.body.code])).toEqual(Array(4).fill([403, 'forbidden_role']));
      expect((await fd.get('/ical/feeds', fd.housekeeping)).status).toBe(403);
      // Nothing changed.
      expect((await rows()).map((r) => r.enabled)).toEqual([true, true]);
      // The owner may change.
      expect((await fd.patch(`/ical/feeds/${feedId}`, { enabled: false }, fd.owner)).status).toBe(200);
    });

    it('without hotel.channels in the licence every route is 403 module_not_licensed', async () => {
      await setUp(['hotel.core', 'hotel.folio']);
      const id = randomUUID();
      const results = [
        await fd.get('/ical/feeds', fd.manager),
        await fd.post('/ical/feeds', { unitId, direction: 'import', channel: 'airbnb', url: URL_OK }, fd.manager),
        await fd.patch(`/ical/feeds/${id}`, { enabled: false }, fd.manager),
        await fd.del(`/ical/feeds/${id}`, fd.manager),
        await fd.post(`/ical/feeds/${id}/rotate`, {}, fd.manager),
      ];
      expect(results.map((r) => [r.status, r.body.code])).toEqual(Array(5).fill([403, 'module_not_licensed']));
      expect(await rows()).toHaveLength(0);
    });

    it('safe mode: GET is 200, every change is 403', async () => {
      await pair();
      const feedId = (await createImport()).body.feed.id as string;
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
      expect((await fd.get('/ical/feeds')).status).toBe(200);
      const blocked = [
        await fd.post('/ical/feeds', { unitId, direction: 'import', channel: 'booking', url: URL_OK }, fd.manager),
        await fd.patch(`/ical/feeds/${feedId}`, { enabled: false }, fd.manager),
        await fd.del(`/ical/feeds/${feedId}`, fd.manager),
        await fd.post(`/ical/feeds/${feedId}/rotate`, {}, fd.manager),
      ];
      expect(blocked.map((r) => [r.status, r.body.code])).toEqual(Array(4).fill([403, 'safe_mode_blocked']));
      expect(await rows()).toHaveLength(1);
    });
  });

  describe('unit_block and the schema', () => {
    const insertBlock = (reason: string, createdBy: string | null) =>
      fd.sql(
        `INSERT INTO unit_block (property_id, unit_id, period, reason, created_by) VALUES ($1, $2, daterange('2026-12-10', '2026-12-12'), $3, $4)`,
        [propertyId, unitId, reason, createdBy],
      );

    it('without created_by the database refuses reason maintenance and accepts channel; the reason CHECK now lists channel', async () => {
      await expect(insertBlock('maintenance', null)).rejects.toThrow(/unit_block_created_by_check/);
      await expect(insertBlock('bogus', fd.managerId)).rejects.toThrow(/unit_block_reason_check/);
      await insertBlock('channel', null);
      const [{ def }] = await fd.sql<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'unit_block_reason_check' AND conrelid = 'unit_block'::regclass`,
      );
      expect(def).toContain("'channel'");
      expect(await fd.sql(`SELECT 1 FROM pg_constraint WHERE conname = 'unit_block_reason_check'`)).toHaveLength(1);
    });

    it('the manual block route does not accept the reason channel', async () => {
      const res = await fd.post(`/units/${unitId}/blocks`, { from: '2026-12-10', to: '2026-12-12', reason: 'channel' }, fd.manager);
      expect([res.status, res.body.details?.field]).toEqual([422, 'reason']);
      expect(await fd.sql(`SELECT 1 FROM unit_block`)).toHaveLength(0);
    });

    it('an import needs url_enc and url_host and no token; an export the other way round', async () => {
      const bad = (cols: string, vals: unknown[], direction: string) =>
        fd.sql(
          `INSERT INTO ical_feed (property_id, unit_id, direction, channel${cols}) VALUES ($1, $2, '${direction}', 'other'${vals.map((_, i) => `, $${i + 3}`).join('')})`,
          [propertyId, unitId, ...vals],
        );
      await expect(bad('', [], 'import')).rejects.toThrow(/ical_feed_direction_fields/);
      await expect(bad(', url_enc, url_host, token_hash', ['x', 'h', sha256('t')], 'import')).rejects.toThrow(/ical_feed_direction_fields/);
      await expect(bad(', url_enc, url_host', ['x', 'h'], 'export')).rejects.toThrow(/ical_feed_direction_fields/);
      await expect(bad(', token_hash', ['not-a-hash'], 'export')).rejects.toThrow(/token_hash/);
      await bad(', token_hash', [sha256('t')], 'export');
    });
  });
});
