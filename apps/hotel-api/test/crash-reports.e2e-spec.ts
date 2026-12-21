import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, Get } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { Public } from '../src/auth/auth.guard';
import { DB, type Db } from '../src/db/tokens';
import { ActivationService } from '../src/licensing/activation.service';
import { CentralAdminClient } from '../src/licensing/central-admin.client';
import { CrashReporter, MAX_KEPT_DONE, MAX_QUEUED, MAX_SENDS_PER_MINUTE } from '../src/licensing/crash/crash-reporter';
import { Unlicensed } from '../src/licensing/licensed-action';
import { APP_VERSION, LicenceService } from '../src/licensing/licence.service';
import { LicenceStore } from '../src/licensing/licence.store';
import { parseRootKeySet, type LicensingConfig } from '../src/licensing/licensing.config';
import { SecretBox } from '../src/licensing/secret-box';
import { ServerErrors } from '../src/licensing/server-errors';
import { createTestApp, type TestApp } from './app';
import { ensureProperty, seedUser } from './auth-helpers';
import { startFakeCentralAdmin, type FakeCentralAdmin } from './fake-central-admin';

// A route that fails with a 500, to see the route template (not the path) reach the report.
@Controller('boom')
@Public()
@Unlicensed()
class BoomController {
  @Get(':id')
  boom(): never {
    throw new Error('rasuta tabela');
  }
}

// The boot (create database, migrate) shares one busy Postgres with other CI runs.
jest.setTimeout(60_000);

const EMAIL = 'gost.jedinstven@primer.test';
const MINUTE = 60_000;

type Row = {
  id: string;
  report_id: string;
  message: string;
  stack: string | null;
  context: Record<string, unknown>;
  attempts: number;
  next_attempt_at: Date;
  sent_at: Date | null;
  refused_at: Date | null;
  refused_code: string | null;
};

// Review Focus 2 (crash half) and 5: crash reports cannot flood and carry no data.
describe('crash reports (e2e)', () => {
  let fake: FakeCentralAdmin;
  let ta: TestApp;
  let reporter: CrashReporter;
  let clock: Date;

  const rows = async (): Promise<Row[]> => (await ta.testDb.pool.query<Row>('SELECT * FROM crash_report_outbox ORDER BY id')).rows;
  // The fake outlives every test: only what this test's installation did counts.
  let installationId = '';
  let requestsBefore = 0;
  const crashRequests = () => fake.requests.slice(requestsBefore).filter((r) => r.path === '/v1/crash-reports');
  const reported = () => fake.crashReports().filter((r) => r.installationId === installationId);
  // Only the class name of an ordinary error leaves the hotel (H10), so a distinct error needs a distinct class name.
  const crash = (text: string, route: string | null = '/probe') =>
    ServerErrors.emit({ kind: 'http_5xx', error: Object.assign(new Error(text), { name: text.replace(/[^A-Za-z0-9_]/g, '_') }), route });

  async function activate(): Promise<void> {
    await ta.app.get(ActivationService).activate(fake.issueCode({ licence: { expiry_mode: 'safe_mode' } }));
    await ta.app.get(LicenceService).reload();
  }

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    clock = new Date();
    const licensing: LicensingConfig = {
      client: new CentralAdminClient({ baseUrl: fake.url, allowHttp: true }),
      rootKeySet: parseRootKeySet(JSON.stringify(fake.rootKeySet)),
      secretBox: new SecretBox(randomBytes(32)),
    };
    ta = await createTestApp({ licensing, controllers: [BoomController], clock: () => clock });
    reporter = ta.app.get(CrashReporter);
    reporter.start();
  });
  beforeEach(async () => {
    clock = new Date();
    fake.setDown(false);
    fake.setRefusal(null);
    fake.setHeartbeatMode('phase3');
    fake.setBareNotFound(false);
    await ta.reset();
    reporter.forgetRecent();
    await activate();
    installationId = (await ta.app.get(LicenceStore).get())!.installationId;
    requestsBefore = fake.requests.length;
  });
  afterAll(async () => {
    await ta?.app.close();
    await fake.close();
  });

  it('100 identical errors in a minute give one report, sent once with scrubbed fields', async () => {
    for (let i = 0; i < 100; i += 1) crash('isti pad', '/rezervacije/:id');
    await reporter.idle();
    expect(await rows()).toHaveLength(1);

    expect(await reporter.runOnce()).toEqual({ sent: 1, refused: 0, retried: 0 });
    const stored = reported();
    expect(stored).toHaveLength(1);
    const body = stored[0].body;
    expect(Object.keys(body).sort()).toEqual(['context', 'message', 'occurredAt', 'product', 'reportId', 'stack', 'version']);
    expect(body).toMatchObject({
      product: 'hotel',
      version: APP_VERSION,
      message: 'isti_pad',
      context: { kind: 'http_5xx', route: '/rezervacije/:id' },
    });
    expect((await rows())[0].sent_at).not.toBeNull();
  });

  it('the same error is queued again once the 10 minute window has passed', async () => {
    crash('prozor');
    await reporter.idle();
    clock = new Date(clock.getTime() + 9 * MINUTE);
    crash('prozor');
    await reporter.idle();
    expect(await rows()).toHaveLength(1);
    clock = new Date(clock.getTime() + 2 * MINUTE);
    crash('prozor');
    await reporter.idle();
    expect(await rows()).toHaveLength(2);
  });

  it('100 distinct errors give at most 20 sends in a minute; the rest wait and go out the next minute', async () => {
    for (let i = 0; i < 100; i += 1) crash(`razlicit pad ${i}`);
    await reporter.idle();
    expect(await rows()).toHaveLength(100);

    expect((await reporter.runOnce()).sent).toBe(MAX_SENDS_PER_MINUTE);
    expect(crashRequests()).toHaveLength(MAX_SENDS_PER_MINUTE);
    expect((await reporter.runOnce()).sent).toBe(0);
    expect(crashRequests()).toHaveLength(MAX_SENDS_PER_MINUTE);
    expect((await rows()).filter((r) => r.sent_at === null)).toHaveLength(80);

    clock = new Date(clock.getTime() + MINUTE + 1000);
    // The window is the application clock; the fake centre throttles at 30 a minute in real time,
    // so it answers 429 after 10 of this batch. What matters here is that sending resumed.
    const next = await reporter.runOnce();
    expect(next.sent).toBeGreaterThan(0);
    expect(crashRequests().length).toBeGreaterThan(MAX_SENDS_PER_MINUTE);
  });

  it('a resend after a failed delivery carries the same reportId, and the centre stores it once', async () => {
    crash('ponovljeno slanje');
    await reporter.idle();
    const [queued] = await rows();

    fake.setDown(true);
    expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 1 });
    const [waiting] = await rows();
    expect(waiting.attempts).toBe(1);
    expect(waiting.sent_at).toBeNull();
    // Backoff of 1 minute for the first failure.
    const waitMs = waiting.next_attempt_at.getTime() - clock.getTime();
    expect(waitMs).toBeGreaterThan(MINUTE - 5000);
    expect(waitMs).toBeLessThan(MINUTE + 5000);

    fake.setDown(false);
    expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 0 }); // not due yet
    clock = new Date(clock.getTime() + 2 * MINUTE);
    expect(await reporter.runOnce()).toEqual({ sent: 1, refused: 0, retried: 0 });

    const ids = crashRequests().map((r) => (JSON.parse(r.body) as { reportId: string }).reportId);
    expect(ids).toEqual([queued.report_id, queued.report_id]);
    expect(reported()).toHaveLength(1);
  });

  it.each([400, 413, 422])('a %i refusal sets refused_at and the code, never sent_at, and the row is not tried again', async (status) => {
    crash(`odbijen izvestaj ${status}`);
    await reporter.idle();
    fake.setRefusal({ status, code: 'validation_error' });
    expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 1, retried: 0 });
    const [row] = await rows();
    expect([row.sent_at, row.refused_code]).toEqual([null, 'validation_error']);
    expect(row.refused_at).not.toBeNull();

    fake.setRefusal(null);
    clock = new Date(clock.getTime() + 2 * 60 * MINUTE);
    const before = crashRequests().length;
    expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 0 });
    expect(crashRequests()).toHaveLength(before);
    expect(reported()).toHaveLength(0);
  });

  it('a 429 is not a refusal: the row waits and is retried', async () => {
    crash('previse izvestaja');
    await reporter.idle();
    fake.setRefusal({ status: 429, code: 'rate_limited' });
    expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 1 });
    const [row] = await rows();
    expect([row.refused_at, row.sent_at, row.attempts]).toEqual([null, null, 1]);
  });

  it.each([401, 403])('a %i is not final (clock skew, pending installation, revoked then restored): the row waits and is retried', async (status) => {
    crash(`prolazno ${status}`);
    await reporter.idle();
    fake.setRefusal({ status, code: status === 401 ? 'request_unauthenticated' : 'installation_revoked' });
    expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 1 });
    const [row] = await rows();
    expect([row.refused_at, row.sent_at, row.attempts]).toEqual([null, null, 1]);
    fake.setRefusal(null);
    clock = new Date(clock.getTime() + 2 * MINUTE);
    expect(await reporter.runOnce()).toEqual({ sent: 1, refused: 0, retried: 0 });
  });

  it('a crash that ends the process is spooled to a file and queued by the next run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hotel-spool-'));
    process.env.HOTEL_CRASH_SPOOL_DIR = dir;
    try {
      ServerErrors.emit({ kind: 'uncaught_exception', error: new Error('pad procesa'), route: null });
      expect(existsSync(join(dir, 'hotel-crash-spool.jsonl'))).toBe(true);
      await reporter.idle();
      expect(await rows()).toHaveLength(0);
      expect(await reporter.runOnce()).toEqual({ sent: 1, refused: 0, retried: 0 });
      expect(reported()[0].body).toMatchObject({ message: 'Error', context: { kind: 'uncaught_exception' } });
      expect(existsSync(join(dir, 'hotel-crash-spool.jsonl'))).toBe(false);
      expect(await rows()).toHaveLength(1);
    } finally {
      delete process.env.HOTEL_CRASH_SPOOL_DIR;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // M1: one bad line must not hold back the good ones behind it, tick after tick.
  describe('a spool file with bad lines', () => {
    const good = (name: string) => ({
      reportId: randomUUID(),
      at: new Date(clock.getTime() - 1000).toISOString(), // due now: the test clock, not the wall clock
      kind: 'uncaught_exception',
      message: name,
      stack: `${name}\n    at f (a.js:1:1)`,
      fingerprint: `fp-${name}`,
    });

    it('skips and drops them, queues every good line before and after, and removes the file', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'hotel-spool-'));
      process.env.HOTEL_CRASH_SPOOL_DIR = dir;
      const file = join(dir, 'hotel-crash-spool.jsonl');
      try {
        const [first, last] = [good('prva'), good('poslednja')];
        const lines = [
          JSON.stringify(first),
          JSON.stringify({ ...good('x'), reportId: 'nije-uuid' }),
          JSON.stringify({ ...good('y'), at: 'nije datum' }),
          JSON.stringify({ ...good('z'), message: 'nul\u0000bajt' }),
          JSON.stringify({ ...good('w'), kind: 5 }),
          '[1,2]',
          JSON.stringify(last),
          '{"reportId":"pola',
        ];
        writeFileSync(file, `${lines.join('\n')}\n`);

        expect(await reporter.runOnce()).toEqual({ sent: 2, refused: 0, retried: 0 });
        expect((await rows()).map((r) => r.report_id).sort()).toEqual([first.reportId, last.reportId].sort());
        expect(existsSync(file)).toBe(false);
      } finally {
        delete process.env.HOTEL_CRASH_SPOOL_DIR;
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('a good line that could not be queued (database down) stays for the next run, and the bad ones are gone', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'hotel-spool-'));
      process.env.HOTEL_CRASH_SPOOL_DIR = dir;
      const file = join(dir, 'hotel-crash-spool.jsonl');
      try {
        const keep = good('ostaje');
        writeFileSync(file, `${JSON.stringify({ ...good('x'), reportId: 'nije-uuid' })}\n${JSON.stringify(keep)}\n`);
        const db = ta.app.get<Db>(DB);
        // Only the queueing fails (it runs in its own transaction), as when the database drops out between two statements.
        const transaction = jest.spyOn(db, 'transaction').mockRejectedValue(new Error('baza je pala'));
        try {
          await reporter.runOnce().catch(() => undefined);
        } finally {
          transaction.mockRestore();
        }
        expect(readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).reportId)).toEqual([keep.reportId]);

        expect((await reporter.runOnce()).sent).toBe(1);
        expect((await rows()).map((r) => r.report_id)).toEqual([keep.reportId]);
        expect(existsSync(file)).toBe(false);
      } finally {
        delete process.env.HOTEL_CRASH_SPOOL_DIR;
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  // M2: a centre that is merely behind (no such route, 404) must not cost the hotel its report.
  it('a pre-phase-3 centre (no such route, 404): the report waits with a long backoff and goes once the centre is upgraded', async () => {
    fake.setHeartbeatMode('legacy');
    crash('stari centar');
    await reporter.idle();
    expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 1 });
    const [waiting] = await rows();
    expect([waiting.refused_at, waiting.sent_at, waiting.attempts]).toEqual([null, null, 1]);
    expect(waiting.next_attempt_at.getTime() - clock.getTime()).toBeGreaterThanOrEqual(5 * 60 * MINUTE);

    fake.setHeartbeatMode('phase3'); // the centre was upgraded
    clock = new Date(clock.getTime() + 2 * 60 * MINUTE);
    expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 0 }); // not due yet: no hammering
    clock = new Date(clock.getTime() + 5 * 60 * MINUTE);
    expect(await reporter.runOnce()).toEqual({ sent: 1, refused: 0, retried: 0 });
    expect(reported()).toHaveLength(1);
  });

  // Follow-up of the #17 review (C c): a 404 without our {code} (a proxy, an old server) is the same centre behind.
  it('a 404 whose body has no code also waits 6 hours, not 1, 5 and 30 minutes', async () => {
    fake.setHeartbeatMode('legacy');
    fake.setBareNotFound(true);
    crash('stari centar iza proksija');
    await reporter.idle();
    expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 1 });
    const [waiting] = await rows();
    expect([waiting.refused_at, waiting.sent_at, waiting.attempts]).toEqual([null, null, 1]);
    expect(waiting.next_attempt_at.getTime() - clock.getTime()).toBeGreaterThanOrEqual(5 * 60 * MINUTE);
  });

  // Follow-up of the #17 review (C a): the README and hotel.env readers write off switches in more than one way.
  it.each(['FALSE', ' false ', '0', 'off', 'No'])('HOTEL_CRASH_REPORTS=%j switches reports off too', async (value) => {
    process.env.HOTEL_CRASH_REPORTS = value;
    try {
      crash(`pad dok je iskljuceno ${value.trim()}`);
      await reporter.idle();
      expect(await rows()).toHaveLength(0);
    } finally {
      delete process.env.HOTEL_CRASH_REPORTS;
    }
  });

  it('HOTEL_CRASH_REPORTS=false queues nothing and sends nothing', async () => {
    crash('uckan pad');
    await reporter.idle();
    expect(await rows()).toHaveLength(1);

    process.env.HOTEL_CRASH_REPORTS = 'false';
    try {
      crash('novi pad dok je iskljuceno');
      await reporter.idle();
      expect(await rows()).toHaveLength(1);
      expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 0 });
      expect(crashRequests()).toHaveLength(0);
    } finally {
      delete process.env.HOTEL_CRASH_REPORTS;
    }
    expect((await reporter.runOnce()).sent).toBe(1);
  });

  it('keeps waiting while the installation is not activated, and sends nothing', async () => {
    await ta.reset(); // no installation_licence row any more
    crash('bez licence');
    await reporter.idle();
    expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 0 });
    expect(crashRequests()).toHaveLength(0);
    expect(await rows()).toHaveLength(1);
  });

  it('a failing route reports its template, never the path that was requested', async () => {
    const res = await request(ta.app.getHttpServer()).get('/boom/987654?token=geheim');
    expect(res.status).toBe(500);
    await reporter.idle();
    const [row] = await rows();
    expect(row.context).toEqual({ kind: 'http_5xx', route: '/boom/:id' });
    expect(row.message).toBe('Error'); // the text of an ordinary error stays in the hotel
    expect(JSON.stringify(row)).not.toContain('987654');
    expect(JSON.stringify(row)).not.toContain('geheim');
    expect(JSON.stringify(row)).not.toContain('rasuta');
  });

  // H1, the crash twin of heartbeat-privacy: whatever the error carries, the body that leaves holds none of it.
  it('a crash body carries no guest value, host name, address or install path, whatever shape the error has', async () => {
    const SECRET = ['Petar', 'Petrovic', 'Tajna Firma', 'Beograd', 'db.interni-hotel.example', '10.20.30.40', 'rasuta'];
    let realUuidError: unknown;
    try {
      await ta.testDb.pool.query(`SELECT $1::uuid`, ['Petar\nPetrovic']); // a real pg error, the value has a line break
    } catch (err) {
      realUuidError = err;
    }
    expect(String((realUuidError as Error).message)).toContain('Petar'); // the control: the error did carry it

    const errors: unknown[] = [
      realUuidError,
      new Error('Gost Petar Petrovic (Tajna Firma, Beograd) nema sobu'),
      Object.assign(new Error('duplicate key value violates unique constraint "company_name_key" Key (name)=(ACME (Beograd) Tajna Firma d.o.o.) already exists.'), { name: 'error', code: '23505', severity: 'ERROR', constraint: 'company_name_key' }),
      Object.assign(new Error('getaddrinfo ENOTFOUND db.interni-hotel.example'), { code: 'ENOTFOUND', hostname: 'db.interni-hotel.example' }),
      Object.assign(new Error('connect ECONNREFUSED 10.20.30.40:5432'), { code: 'ECONNREFUSED' }),
      new Error('rasuta tabela'),
    ];
    for (const error of errors) ServerErrors.emit({ kind: 'http_5xx', error, route: '/gosti/:id' });
    // The same errors again as a process death: the spool route must be as clean.
    const dir = mkdtempSync(join(tmpdir(), 'hotel-spool-'));
    process.env.HOTEL_CRASH_SPOOL_DIR = dir;
    try {
      for (const error of errors) ServerErrors.emit({ kind: 'uncaught_exception', error, route: null });
      await reporter.idle();
      expect((await reporter.runOnce()).sent).toBeGreaterThan(0);
    } finally {
      delete process.env.HOTEL_CRASH_SPOOL_DIR;
      rmSync(dir, { recursive: true, force: true });
    }
    const wire = crashRequests().map((r) => r.body).join('\n');
    expect(wire.length).toBeGreaterThan(0);
    for (const secret of SECRET) expect(wire).not.toContain(secret);
    // No absolute path of this checkout (the user name and install path of a real hotel server).
    expect(wire).not.toContain(process.cwd());
    expect(wire).not.toContain(__dirname);
    expect(JSON.stringify(await rows())).not.toContain('Petar');
  });

  describe('a unique violation on a guest e-mail (PostgreSQL error)', () => {
    async function insertUser(run: (text: string, params: unknown[]) => Promise<unknown>, propertyId: string): Promise<void> {
      await run(
        `INSERT INTO app_user (property_id, email, name, role, password_hash, totp_state, active)
         VALUES ($1, $2, 'Gost', 'receptionist', 'x', 'none', true)`,
        [propertyId, EMAIL],
      );
    }

    async function expectNoEmail(raw: unknown): Promise<void> {
      // The failure really carried the e-mail (so a clean report is the scrubber's work, not luck).
      const err = raw as { message?: string; detail?: string; cause?: { detail?: string } };
      expect(`${err.message}${err.detail}${err.cause?.detail}`).toContain(EMAIL);

      ServerErrors.emit({ kind: 'http_5xx', error: raw, route: '/korisnici' });
      await reporter.idle();
      const queued = await rows();
      expect(queued).toHaveLength(1);
      expect(queued[0].message).toContain('duplicate key value violates unique constraint');
      expect(JSON.stringify(queued)).not.toContain(EMAIL);

      expect((await reporter.runOnce()).sent).toBe(1);
      expect(JSON.stringify(reported())).not.toContain(EMAIL);
      expect(crashRequests().map((r) => r.body).join('')).not.toContain(EMAIL);
    }

    it('raw pg error', async () => {
      const propertyId = await ensureProperty(ta.testDb);
      await seedUser(ta.testDb, 'receptionist', { email: EMAIL });
      let thrown: unknown;
      try {
        await insertUser((text, params) => ta.testDb.pool.query(text, params as unknown[]), propertyId);
      } catch (err) {
        thrown = err;
      }
      await expectNoEmail(thrown);
    });

    it('error wrapped by the query builder (it quotes the query parameters)', async () => {
      const propertyId = await ensureProperty(ta.testDb);
      await seedUser(ta.testDb, 'receptionist', { email: EMAIL });
      const db = ta.app.get<Db>(DB);
      let thrown: unknown;
      try {
        await db.execute(sql`
          INSERT INTO app_user (property_id, email, name, role, password_hash, totp_state, active)
          VALUES (${propertyId}, ${EMAIL}, 'Gost', 'receptionist', 'x', 'none', true)`);
      } catch (err) {
        thrown = err;
      }
      await expectNoEmail(thrown);
    });
  });

  it('stops queueing at the cap and accepts one more just below it', async () => {
    const prefill = (n: number) =>
      ta.testDb.pool.query(
        `INSERT INTO crash_report_outbox (report_id, occurred_at, fingerprint, version, message)
         SELECT gen_random_uuid(), now(), 'fp' || g, '0.2.0', 'm' FROM generate_series(1, $1::int) g`,
        [n],
      );
    await prefill(MAX_QUEUED - 1);
    crash('jos jedan stane');
    await reporter.idle();
    expect(await rows()).toHaveLength(MAX_QUEUED);
    crash('ovaj ne stane');
    await reporter.idle();
    expect(await rows()).toHaveLength(MAX_QUEUED);
  });

  // Review finding: count, then insert, in two statements let concurrent errors pass the cap together.
  it('concurrent errors never push the queue past the cap', async () => {
    await ta.testDb.pool.query(
      `INSERT INTO crash_report_outbox (report_id, occurred_at, fingerprint, version, message)
       SELECT gen_random_uuid(), now(), 'fp' || g, '0.2.0', 'm' FROM generate_series(1, $1::int) g`,
      [MAX_QUEUED - 5],
    );
    for (let i = 0; i < 40; i += 1) crash(`istovremeni_${i}`);
    await reporter.idle();
    expect(await rows()).toHaveLength(MAX_QUEUED);
  });

  // Follow-up of the #17 review (C b): the queue cap counts unsent rows only, so sent ones need their own cap.
  it('keeps at most MAX_KEPT_DONE sent or refused rows: the oldest go when a new report is queued', async () => {
    await ta.testDb.pool.query(
      `INSERT INTO crash_report_outbox (report_id, occurred_at, fingerprint, version, message, sent_at)
       SELECT gen_random_uuid(), now(), 'fp' || g, '0.2.0', 'poslat ' || g, now() FROM generate_series(1, $1::int) g`,
      [MAX_KEPT_DONE + 10],
    );
    crash('novi pad');
    await reporter.idle();
    const done = (await rows()).filter((r) => r.sent_at !== null);
    expect(done).toHaveLength(MAX_KEPT_DONE);
    // The newest are kept: the first ten inserted are gone.
    expect(done.map((r) => r.message)).not.toContain('poslat 10');
    expect(done.map((r) => r.message)).toContain('poslat 11');
    expect((await rows()).filter((r) => r.sent_at === null)).toHaveLength(1);
  });

  // Review finding: with HOTEL_CRASH_REPORTS=false the sender returned before the cleanup, so rows stayed for ever.
  it('HOTEL_CRASH_REPORTS=false still deletes reports older than 7 days', async () => {
    await ta.testDb.pool.query(
      `INSERT INTO crash_report_outbox (report_id, occurred_at, fingerprint, version, message, created_at) VALUES
         (gen_random_uuid(), now(), 'a', '0.2.0', 'stari', now() - interval '8 days'),
         (gen_random_uuid(), now(), 'c', '0.2.0', 'nov', now() - interval '6 days')`,
    );
    process.env.HOTEL_CRASH_REPORTS = 'false';
    try {
      expect(await reporter.runOnce()).toEqual({ sent: 0, refused: 0, retried: 0 });
    } finally {
      delete process.env.HOTEL_CRASH_REPORTS;
    }
    expect((await rows()).map((r) => r.message)).toEqual(['nov']);
    expect(crashRequests()).toHaveLength(0);
  });

  it('deletes reports older than 7 days, sent or not, and keeps the newer ones', async () => {
    await ta.testDb.pool.query(
      `INSERT INTO crash_report_outbox (report_id, occurred_at, fingerprint, version, message, created_at, sent_at) VALUES
         (gen_random_uuid(), now(), 'a', '0.2.0', 'stari neposlat', now() - interval '8 days', NULL),
         (gen_random_uuid(), now(), 'b', '0.2.0', 'stari poslat', now() - interval '8 days', now() - interval '8 days'),
         (gen_random_uuid(), now(), 'c', '0.2.0', 'nov', now() - interval '6 days', NULL)`,
    );
    expect(await reporter.cleanup(new Date())).toBe(2);
    expect((await rows()).map((r) => r.message)).toEqual(['nov']);
  });
});
