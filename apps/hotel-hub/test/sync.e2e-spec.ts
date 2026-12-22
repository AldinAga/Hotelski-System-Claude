import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type INestApplication, Logger } from '@nestjs/common';
import type { HubToHotel } from '@hotel/hub-protocol';
import { drizzle } from 'drizzle-orm/node-postgres';
import WebSocket from 'ws';
import { AriStore } from '../src/ari/ari.store';
import { DeliveryService } from '../src/sync/delivery.service';
import { SyncHandlers } from '../src/sync/handlers';
import { SyncService } from '../src/sync/sync.service';
import { TenantsService } from '../src/tenants/tenants.service';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// The channel at its boundary: a real WebSocket to /v1/sync, the tenant decided
// by the credential alone.

interface Client {
  ws: WebSocket;
  /** The next frame the hub sends (parsed JSON). */
  next(): Promise<Record<string, unknown>>;
  send(frame: unknown): void;
  close(): Promise<void>;
}

// Messages from the protocol's own fixtures, each with a fresh id.
const fixture = (kind: 'valid' | 'invalid', type: string) =>
  JSON.parse(readFileSync(join(__dirname, '../../../packages/hub-protocol/fixtures', kind, `${type}.json`), 'utf8')) as {
    field?: string;
    message: Record<string, unknown>;
  };
const ARI = () => ({ ...fixture('valid', 'ari.delta').message, id: randomUUID() });
const requestNew = (): HubToHotel => ({ ...fixture('valid', 'request.new').message, id: randomUUID() }) as unknown as HubToHotel;

describe('WebSocket /v1/sync', () => {
  let app: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;
  let url: string;
  let handled: Array<{ tenantId: string; id: string }>;
  const clients: Client[] = [];

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    // The channel needs an active licence (sync-licence.e2e-spec.ts): the fake Admin Panel answers `active` for these tenants.
    Object.assign(process.env, {
      HUB_ROOT_KEYSET: JSON.stringify(fake.rootKeySet),
      HUB_CENTRAL_ADMIN_URL: fake.url,
      HUB_CENTRAL_ADMIN_TOKEN: HUB_TOKEN,
    });
    const t = await createTestApp();
    app = t.app;
    db = t.testDb!;
    // ari.delta is handled by AriModule (Task 4); its store records each call. It runs
    // inside the receiving transaction: what it writes commits with the message id.
    const store = app.get(AriStore);
    const apply = store.apply.bind(store);
    jest.spyOn(store, 'apply').mockImplementation(async (tx, tenantId, msg) => {
      await apply(tx, tenantId, msg);
      handled.push({ tenantId, id: msg.id });
    });
    await app.listen(0, '127.0.0.1');
    url = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/sync`;
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    for (const k of ['HUB_ROOT_KEYSET', 'HUB_CENTRAL_ADMIN_URL', 'HUB_CENTRAL_ADMIN_TOKEN']) delete process.env[k];
  });

  beforeEach(async () => {
    handled = [];
    await db.truncate();
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
  });

  /** A tenant paired through the real pairing; returns its id and credential. */
  async function pairedTenant(slug: string): Promise<{ tenantId: string; credential: string }> {
    const clientId = randomUUID();
    const tenants = app.get(TenantsService);
    const { tenantId, code } = await tenants.create(clientId, slug);
    const { credential } = await tenants.pair({ code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain });
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} });
    return { tenantId, credential };
  }

  function connect(credential: string): Promise<Client> {
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${credential}` } });
    const frames: Array<Record<string, unknown>> = [];
    const waiting: Array<(f: Record<string, unknown>) => void> = [];
    ws.on('message', (data) => {
      const frame = JSON.parse(data.toString());
      const w = waiting.shift();
      if (w) w(frame);
      else frames.push(frame);
    });
    const client: Client = {
      ws,
      next: () =>
        new Promise((resolve, reject) => {
          const f = frames.shift();
          if (f) return resolve(f);
          const timer = setTimeout(() => reject(new Error('no frame from the hub within 5 s')), 5_000);
          waiting.push((frame) => {
            clearTimeout(timer);
            resolve(frame);
          });
        }),
      send: (frame) => ws.send(JSON.stringify(frame)),
      close: () =>
        new Promise((resolve) => {
          if (ws.readyState === ws.CLOSED) return resolve();
          ws.once('close', () => resolve());
          ws.terminate();
        }),
    };
    return new Promise((resolve, reject) => {
      ws.once('open', () => {
        clients.push(client);
        resolve(client);
      });
      ws.once('error', reject);
    });
  }

  /** The HTTP status of a refused upgrade. */
  function refusedStatus(headers: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers });
      ws.once('open', () => {
        ws.terminate();
        reject(new Error('the upgrade was accepted'));
      });
      ws.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
        ws.terminate();
      });
      ws.once('error', () => undefined);
    });
  }

  it('refuses the upgrade with 401 without a credential, with an unknown one and with a revoked one; a live one opens', async () => {
    const { credential } = await pairedTenant('demo-hotel');
    expect(await refusedStatus({})).toBe(401);
    expect(await refusedStatus({ authorization: `Bearer ${'x'.repeat(43)}` })).toBe(401);

    const live = await connect(credential);
    expect(live.ws.readyState).toBe(WebSocket.OPEN);
    await live.close();

    await app.get(TenantsService).revokeInstallation('demo-hotel');
    expect(await refusedStatus({ authorization: `Bearer ${credential}` })).toBe(401);
  });

  it('the same message twice: handled once, acked both times', async () => {
    const { tenantId, credential } = await pairedTenant('demo-hotel');
    const c = await connect(credential);
    const msg = ARI();
    c.send(msg);
    expect(await c.next()).toEqual({ type: 'ack', id: msg.id });
    c.send(msg);
    expect(await c.next()).toEqual({ type: 'ack', id: msg.id });
    expect(handled).toEqual([{ tenantId, id: msg.id }]);
    const { rows } = await db.pool.query('SELECT tenant_id, message_id, type FROM inbound_message');
    expect(rows).toEqual([{ tenant_id: tenantId, message_id: msg.id, type: 'ari.delta' }]);
  });

  it('a wrong message: nack with the field and no ack; the connection stays and the next message is acked', async () => {
    const { credential } = await pairedTenant('demo-hotel');
    const c = await connect(credential);
    const invalid = fixture('invalid', 'ari.delta');
    const bad = { ...invalid.message, id: randomUUID() };
    c.send(bad);
    expect(await c.next()).toEqual({ type: 'nack', id: bad.id, code: 'invalid_message', field: 'payload.days.1.date' });
    expect(invalid.field).toBe('payload.days.1.date');
    const good = ARI();
    c.send(good);
    // The frame right after the nack is the ack of the next message: the bad one got no ack.
    expect(await c.next()).toEqual({ type: 'ack', id: good.id });
    expect(handled.map((h) => h.id)).toEqual([good.id]);
  });

  it("deliveries of tenant A never reach tenant B's connection, and A cannot ack B's", async () => {
    const a = await pairedTenant('hotel-a');
    const b = await pairedTenant('hotel-b');
    const deliveries = app.get(DeliveryService);
    const forA = requestNew();
    const forB = requestNew();
    const tx = drizzle(db.pool);
    await tx.transaction(async (t) => {
      await deliveries.enqueue(t, a.tenantId, forA);
      await deliveries.enqueue(t, b.tenantId, forB);
    });

    const ca = await connect(a.credential);
    const cb = await connect(b.credential);
    expect(await ca.next()).toEqual(forA);
    expect(await cb.next()).toEqual(forB);
    // A acks B's id (and its own); B's stays pending.
    ca.send({ type: 'ack', id: forB.id });
    ca.send({ type: 'ack', id: forA.id });
    const ari = ARI();
    ca.send(ari);
    // Frames are handled in order, so when the ARI is acked the two acks before it are processed.
    expect(await ca.next()).toEqual({ type: 'ack', id: ari.id });
    expect(await deliveries.pending(a.tenantId)).toEqual([]);
    expect(await deliveries.pending(b.tenantId)).toEqual([forB]);
    // Nothing else reached A: the next frame A gets is the answer to its next message.
    const probe = ARI();
    ca.send(probe);
    expect(await ca.next()).toEqual({ type: 'ack', id: probe.id });
  });

  it('an unacked delivery is sent again after a new connection; once acked it is not; a nack is final', async () => {
    const { tenantId, credential } = await pairedTenant('demo-hotel');
    const deliveries = app.get(DeliveryService);
    const first = requestNew();
    const second = requestNew();
    // Two transactions: two created_at values, so the order is first, second.
    await drizzle(db.pool).transaction((t) => deliveries.enqueue(t, tenantId, first));
    await drizzle(db.pool).transaction((t) => deliveries.enqueue(t, tenantId, second));

    let c = await connect(credential);
    expect(await c.next()).toEqual(first);
    expect(await c.next()).toEqual(second);
    await c.close();

    c = await connect(credential);
    expect(await c.next()).toEqual(first);
    expect(await c.next()).toEqual(second);
    c.send({ type: 'ack', id: first.id });
    c.send({ type: 'nack', id: second.id, code: 'unknown_request', field: 'payload.requestId' });
    const probe = ARI();
    c.send(probe);
    expect(await c.next()).toEqual({ type: 'ack', id: probe.id });
    await c.close();

    const third = requestNew();
    await drizzle(db.pool).transaction((t) => deliveries.enqueue(t, tenantId, third));
    c = await connect(credential);
    expect(await c.next()).toEqual(third);
    const { rows } = await db.pool.query('SELECT id, acked_at IS NOT NULL AS acked, last_error FROM delivery ORDER BY created_at, id');
    expect(rows).toEqual([
      { id: first.id, acked: true, last_error: null },
      { id: second.id, acked: false, last_error: 'unknown_request: payload.requestId' },
      { id: third.id, acked: false, last_error: null },
    ]);
    // An answered message can be emptied; a pending one cannot.
    await drizzle(db.pool).transaction(async (t) => {
      expect(await deliveries.purge(t, tenantId, first.id)).toBe(true);
      expect(await deliveries.purge(t, tenantId, third.id)).toBe(false);
    });
  });

  it('a value the database refuses (SQLSTATE 22/23) is a final nack, a timeout stays unanswered; the log has the SQLSTATE, not the value (H-I4, H-I2)', async () => {
    const { tenantId } = await pairedTenant('hotel-db-refusal');
    const sync = app.get(SyncService);
    const secret = 'guest.private@example.test';
    let code = '22003';
    // What Drizzle throws for a failed query: the parameters in its message, pg's error as cause.
    const failing = (async () => {
      throw Object.assign(new Error(`Failed query: insert into x values ($1)\nparams: ${secret}`, { cause: Object.assign(new Error('out of range'), { code }) }), {
        name: 'DrizzleQueryError',
      });
    }) as unknown as ReturnType<SyncHandlers['get']>;
    const get = jest.spyOn(app.get(SyncHandlers), 'get').mockReturnValue(failing);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      for (code of ['22003', '22P05', '23514', '23505']) {
        const msg = ARI();
        expect([code, await sync.receive(tenantId, JSON.stringify(msg))]).toEqual([code, { type: 'nack', id: msg.id, code: 'invalid_value', field: 'payload' }]);
      }
      // Control: a statement timeout is passing, so no answer and the installation resends.
      code = '57014';
      expect(await sync.receive(tenantId, JSON.stringify(ARI()))).toBeNull();
      const lines = [...warn.mock.calls, ...error.mock.calls].map((c) => String(c[0]));
      expect(lines.some((l) => l.includes('Error [22003]'))).toBe(true);
      expect(lines.some((l) => l.includes('Error [57014]'))).toBe(true);
      expect(lines.filter((l) => l.includes(secret))).toEqual([]);
      // Nothing was recorded for a refused message: its transaction rolled back.
      expect((await db.pool.query('SELECT 1 FROM inbound_message WHERE tenant_id = $1', [tenantId])).rowCount).toBe(0);
    } finally {
      // Only these spies: beforeAll's AriStore spy stays.
      for (const s of [get, warn, error]) s.mockRestore();
    }
  });
});
