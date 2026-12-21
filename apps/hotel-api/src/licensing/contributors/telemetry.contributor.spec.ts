import { createTestDb, type TestDb } from '../../../test/db';
import { ensureProperty } from '../../../test/auth-helpers';
import { assertOwnership } from '../heartbeat-payload';
import { ServerErrors } from '../server-errors';
import { TelemetryContributor } from './telemetry.contributor';

// Task 1: uptime, service health and the error count (H15, H17).

describe('TelemetryContributor', () => {
  let t: TestDb;
  const made: TelemetryContributor[] = [];

  const make = (db: unknown = t.db): TelemetryContributor => {
    const c = new TelemetryContributor(db as never);
    made.push(c);
    return c;
  };
  const fail = (kind: 'http_5xx' | 'unhandled_rejection' | 'uncaught_exception' = 'http_5xx') =>
    ServerErrors.emit({ kind, error: new Error('boom'), route: null });

  beforeAll(async () => {
    t = await createTestDb();
  });
  beforeEach(async () => {
    await t.truncate();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    while (made.length) made.pop()!.onModuleDestroy();
  });
  afterAll(async () => {
    await t.close();
  });

  async function seedOutbox(status: string): Promise<void> {
    const propertyId = await ensureProperty(t);
    await t.pool.query(
      `INSERT INTO outbox_message (property_id, channel, template, idempotency_key, payload, status, next_attempt_at)
       VALUES ($1, 'email', 'reservation_confirmed', $2, '{}'::jsonb, $3, now())`,
      [propertyId, `k-${status}`, status],
    );
  }

  it('reports the whole seconds the process has been up', async () => {
    jest.spyOn(process, 'uptime').mockReturnValue(123.9);
    expect((await make().fields()).uptimeSec).toBe(123);
  });

  it('reports db ok and outbox ok on a healthy database, and only the keys the fields own', async () => {
    await seedOutbox('sent');
    const fields = await make().fields();
    expect(fields.services).toEqual({ db: 'ok', outbox: 'ok' });
    expect(Object.keys(fields).sort()).toEqual(['errorCount', 'services', 'uptimeSec']);
    expect(() => assertOwnership('telemetry', fields)).not.toThrow();
  });

  it('reports outbox degraded while any message is failed, and ok again when none is', async () => {
    await seedOutbox('failed');
    expect((await make().fields()).services?.outbox).toBe('degraded');
    await t.pool.query(`UPDATE outbox_message SET status = 'sent'`);
    expect((await make().fields()).services?.outbox).toBe('ok');
  });

  it('reports db down, and leaves outbox out, when the database refuses', async () => {
    const down = { execute: () => Promise.reject(new Error('connection refused')) };
    const fields = await make(down).fields();
    expect(fields.services).toEqual({ db: 'down' });
  });

  it('reports db down when the database does not answer within 2 s', async () => {
    jest.useFakeTimers();
    const hung = { execute: () => new Promise(() => undefined) };
    const pending = make(hung).fields();
    await jest.advanceTimersByTimeAsync(2_000);
    expect((await pending).services).toEqual({ db: 'down' });
  });

  it('leaves outbox out when only that check fails', async () => {
    let calls = 0;
    const flaky = {
      execute: () => (++calls === 1 ? Promise.resolve({ rows: [{ '?column?': 1 }] }) : Promise.reject(new Error('relation missing'))),
    };
    expect((await make(flaky).fields()).services).toEqual({ db: 'ok' });
  });

  describe('errorCount', () => {
    it('counts every kind of server error and starts at 0', async () => {
      const c = make();
      expect((await c.fields()).errorCount).toBe(0);
      fail('http_5xx');
      fail('unhandled_rejection');
      fail('uncaught_exception');
      expect((await c.fields()).errorCount).toBe(3);
    });

    it('keeps the count until a 200 is acknowledged, then starts again', async () => {
      const c = make();
      fail();
      fail();
      expect((await c.fields()).errorCount).toBe(2);
      // A beat that was refused is never acknowledged: nothing is lost.
      expect((await c.fields()).errorCount).toBe(2);
      await c.acknowledged();
      expect((await c.fields()).errorCount).toBe(0);
    });

    it('does not lose an error that arrives while the beat is in flight', async () => {
      const c = make();
      fail();
      fail();
      expect((await c.fields()).errorCount).toBe(2);
      fail(); // after the body was built, before the 200
      await c.acknowledged();
      expect((await c.fields()).errorCount).toBe(1);
    });

    it('stops counting once the module is destroyed', async () => {
      const c = make();
      c.onModuleDestroy();
      fail();
      expect((await c.fields()).errorCount).toBe(0);
    });
  });
});
