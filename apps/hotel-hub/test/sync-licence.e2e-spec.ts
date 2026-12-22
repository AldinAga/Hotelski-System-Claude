import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { HubToHotel } from '@hotel/hub-protocol';
import { drizzle } from 'drizzle-orm/node-postgres';
import WebSocket from 'ws';
import { TenantLicenceService, LICENCE_CACHE_MS } from '../src/licensing/tenant-licence.service';
import { CLOSE_NOT_LICENSED, SyncGateway } from '../src/sync/sync.gateway';
import { DeliveryService } from '../src/sync/delivery.service';
import { TenantsService } from '../src/tenants/tenants.service';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// WebSocket /v1/sync is closed to a tenant whose licence the hub cannot prove,
// with REAL signed answers from the fake Admin Panel (the credential alone only
// says who the tenant is). Each test names the mutation it catches:
//   M1 remove the licence check in SyncGateway.upgrade        -> "refuses the upgrade" fails (the upgrade is accepted)
//   M2 remove the licence check in the frame handler          -> "a licence that lapses" fails (the frame is acked)
//   M3 remove the licence check in SyncGateway.tick           -> "the tick" fails (the delivery reaches the socket)
//   M4 make licensed() true for every status                  -> all three fail

const ACTIVE = { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} };
const NOT_LICENSED = [
  ['none (the Admin Panel does not know the client)', undefined],
  ['suspended', { status: 'suspended' }],
  ['expired', { status: 'expired' }],
] as const;

const ari = () => ({
  ...(JSON.parse(readFileSync(join(__dirname, '../../../packages/hub-protocol/fixtures/valid/ari.delta.json'), 'utf8')) as { message: Record<string, unknown> }).message,
  id: randomUUID(),
});
const requestNew = () =>
  ({
    ...(JSON.parse(readFileSync(join(__dirname, '../../../packages/hub-protocol/fixtures/valid/request.new.json'), 'utf8')) as { message: Record<string, unknown> }).message,
    id: randomUUID(),
  }) as unknown as HubToHotel;

interface Client {
  ws: WebSocket;
  frames: Array<Record<string, unknown>>;
  closed: Promise<{ code: number; reason: string }>;
  /** The next frame, or rejects after 5 s. */
  next(): Promise<Record<string, unknown>>;
}

describe('WebSocket /v1/sync needs a proven licence', () => {
  let app: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;
  let url: string;
  const sockets: WebSocket[] = [];

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    Object.assign(process.env, {
      HUB_ROOT_KEYSET: JSON.stringify(fake.rootKeySet),
      HUB_CENTRAL_ADMIN_URL: fake.url,
      HUB_CENTRAL_ADMIN_TOKEN: HUB_TOKEN,
    });
    const t = await createTestApp();
    app = t.app;
    db = t.testDb!;
    await app.listen(0, '127.0.0.1');
    url = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/sync`;
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    for (const k of ['HUB_ROOT_KEYSET', 'HUB_CENTRAL_ADMIN_URL', 'HUB_CENTRAL_ADMIN_TOKEN']) delete process.env[k];
  });

  beforeEach(() => db.truncate());
  afterEach(() => {
    for (const ws of sockets.splice(0)) ws.terminate();
    app.get(TenantLicenceService).now = Date.now;
  });

  /** A tenant paired for real; `answer` is what the Admin Panel then signs for it (none when undefined). */
  async function tenant(slug: string, answer?: Record<string, unknown>): Promise<{ tenantId: string; credential: string }> {
    const clientId = randomUUID();
    const tenants = app.get(TenantsService);
    const { tenantId, code } = await tenants.create(clientId, slug);
    const { credential } = await tenants.pair({ code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain });
    if (answer) fake.setAnswer(clientId, answer);
    return { tenantId, credential };
  }

  function connect(credential: string): Promise<Client> {
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${credential}` } });
    sockets.push(ws);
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
      frames,
      closed: new Promise((resolve) => ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }))),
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
    };
    return new Promise((resolve, reject) => {
      ws.once('open', () => resolve(client));
      ws.once('error', reject);
    });
  }

  /** The HTTP status of a refused upgrade; rejects when the upgrade is accepted. */
  function refusedStatus(credential: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { authorization: `Bearer ${credential}` } });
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

  const inbound = async (tenantId: string) => (await db.pool.query('SELECT 1 FROM inbound_message WHERE tenant_id = $1', [tenantId])).rowCount;
  /** Lets the hub's licence cache (LICENCE_CACHE_MS) run out, so the next question goes to the Admin Panel again. */
  const later = () => {
    const at = Date.now() + LICENCE_CACHE_MS + 1_000;
    app.get(TenantLicenceService).now = () => at;
  };
  const race = (c: Client) => Promise.race([c.closed, new Promise<'open'>((r) => setTimeout(() => r('open'), 1_500))]);

  it('an active tenant connects and its frame is acked (positive control)', async () => {
    const { tenantId, credential } = await tenant('demo-hotel', ACTIVE);
    const c = await connect(credential);
    const msg = ari();
    c.ws.send(JSON.stringify(msg));
    expect(await c.next()).toEqual({ type: 'ack', id: msg.id });
    expect(await inbound(tenantId)).toBe(1);
  });

  // Catches M1 and M4.
  it.each(NOT_LICENSED)('refuses the upgrade with 403 for a tenant whose licence is %s', async (_name, answer) => {
    const { credential } = await tenant('demo-hotel', answer);
    expect(await refusedStatus(credential)).toBe(403);
  });

  // Catches M1 and M4: without the key set the hub proves nothing, so the tenant is `none`.
  it('refuses the upgrade with 403 when the hub has no key set to verify the licence with', async () => {
    const { credential } = await tenant('demo-hotel', ACTIVE);
    const keySet = process.env.HUB_ROOT_KEYSET;
    delete process.env.HUB_ROOT_KEYSET;
    try {
      expect(await refusedStatus(credential)).toBe(403);
    } finally {
      process.env.HUB_ROOT_KEYSET = keySet;
    }
  });

  // Catches M2 and M4: the connection was opened while the licence ran; the frame after it lapsed is neither processed nor answered.
  it('a licence that lapses while connected: the next frame closes the socket with 4403, is not stored and gets no answer', async () => {
    const { tenantId, credential } = await tenant('demo-hotel', ACTIVE);
    const clientId = (await db.pool.query('SELECT client_id FROM tenant WHERE id = $1', [tenantId])).rows[0].client_id as string;
    const c = await connect(credential);
    const before = ari();
    c.ws.send(JSON.stringify(before));
    expect(await c.next()).toEqual({ type: 'ack', id: before.id });

    fake.setAnswer(clientId, { status: 'suspended' });
    later();
    c.ws.send(JSON.stringify(ari()));
    expect(await race(c)).toEqual({ code: CLOSE_NOT_LICENSED, reason: 'module_not_licensed' });
    expect(c.frames).toEqual([]);
    expect(await inbound(tenantId)).toBe(1);
  });

  // Catches M3 and M4: a delivery is not sent to a connection whose licence lapsed.
  it('the tick closes a connection whose licence lapsed, before it delivers', async () => {
    const { tenantId, credential } = await tenant('demo-hotel', ACTIVE);
    const clientId = (await db.pool.query('SELECT client_id FROM tenant WHERE id = $1', [tenantId])).rows[0].client_id as string;
    const c = await connect(credential);
    // An acked frame: the delivery that starts at connect has finished, so the one below is first sent by the tick.
    const first = ari();
    c.ws.send(JSON.stringify(first));
    expect(await c.next()).toEqual({ type: 'ack', id: first.id });
    await drizzle(db.pool).transaction((t) => app.get(DeliveryService).enqueue(t, tenantId, requestNew()));

    fake.setAnswer(clientId, { status: 'suspended' });
    later();
    await (app.get(SyncGateway) as unknown as { tick(): Promise<void> }).tick();
    expect(await race(c)).toEqual({ code: CLOSE_NOT_LICENSED, reason: 'module_not_licensed' });
    expect(c.frames).toEqual([]);
  });
});
