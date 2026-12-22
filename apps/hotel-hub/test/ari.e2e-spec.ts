import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import type { AriDay } from '@hotel/hub-protocol';
import WebSocket from 'ws';
import { AriStore } from '../src/ari/ari.store';
import { TenantsService } from '../src/tenants/tenants.service';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// ARI at the channel boundary: a real WebSocket to /v1/sync, the tenant decided
// by the credential alone, the days read back through AriStore.search.

const TYPE = '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02';
const STAY = { arrival: '2027-01-10', departure: '2027-01-12', adults: 2, children: 0 };

const nights = (available: number, priceMinor: number): AriDay[] =>
  ['2027-01-10', '2027-01-11'].map((date) => ({
    scope: { unitTypeId: TYPE },
    date,
    available,
    priceMinor,
    minStay: 1,
    closed: false,
    cta: false,
    ctd: false,
  }));

describe('ari.delta over /v1/sync', () => {
  let app: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;
  let url: string;
  let store: AriStore;
  const sockets: WebSocket[] = [];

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
    store = app.get(AriStore);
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
  });

  async function pairedTenant(slug: string): Promise<{ tenantId: string; credential: string }> {
    const clientId = randomUUID();
    const tenants = app.get(TenantsService);
    const { tenantId, code } = await tenants.create(clientId, slug);
    const { credential } = await tenants.pair({ code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain });
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} });
    return { tenantId, credential };
  }

  /** Opens the channel with `credential`; send() resolves with the hub's answer to that message. */
  async function channel(credential: string): Promise<{ send(revision: number, days: AriDay[]): Promise<unknown> }> {
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${credential}` } });
    sockets.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return {
      send: (revision, days) =>
        new Promise((resolve, reject) => {
          const id = randomUUID();
          const timer = setTimeout(() => reject(new Error('no answer from the hub within 5 s')), 5_000);
          ws.once('message', (data) => {
            clearTimeout(timer);
            resolve(JSON.parse(String(data)));
          });
          ws.send(JSON.stringify({ id, type: 'ari.delta', at: new Date().toISOString(), payload: { revision, days } }));
        }).then((answer) => {
          expect(answer).toMatchObject({ type: 'ack' });
          return answer;
        }),
    };
  }

  it('writes the days for the tenant of the credential; an older revision arriving later is acked and dropped', async () => {
    const { tenantId, credential } = await pairedTenant('demo-hotel');
    const c = await channel(credential);
    await c.send(5, nights(2, 1_000_000));
    expect(await store.search(tenantId, STAY)).toEqual([{ unitTypeId: TYPE, available: 2, totalMinor: 2_000_000, minStay: 1, reason: null }]);

    await c.send(4, nights(9, 1));
    expect(await store.search(tenantId, STAY)).toEqual([{ unitTypeId: TYPE, available: 2, totalMinor: 2_000_000, minStay: 1, reason: null }]);

    await c.send(6, nights(1, 1_100_000));
    expect(await store.search(tenantId, STAY)).toEqual([{ unitTypeId: TYPE, available: 1, totalMinor: 2_200_000, minStay: 1, reason: null }]);
  });

  it('two tenants with the same unit type id and days keep their own values', async () => {
    const a = await pairedTenant('hotel-a');
    const b = await pairedTenant('hotel-b');
    await (await channel(b.credential)).send(1, nights(7, 500_000));
    // Positive control: B's days are there for B.
    expect(await store.search(b.tenantId, STAY)).toEqual([{ unitTypeId: TYPE, available: 7, totalMinor: 1_000_000, minStay: 1, reason: null }]);
    expect(await store.search(a.tenantId, STAY)).toEqual([]);

    await (await channel(a.credential)).send(1, nights(2, 900_000));
    expect(await store.search(a.tenantId, STAY)).toEqual([{ unitTypeId: TYPE, available: 2, totalMinor: 1_800_000, minStay: 1, reason: null }]);
    expect(await store.search(b.tenantId, STAY)).toEqual([{ unitTypeId: TYPE, available: 7, totalMinor: 1_000_000, minStay: 1, reason: null }]);
  });

  it('a delta naming one day twice is refused with a nack (resending it could never succeed)', async () => {
    const { credential } = await pairedTenant('demo-hotel');
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${credential}` } });
    sockets.push(ws);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    const id = randomUUID();
    const answer = new Promise((resolve) => ws.once('message', (data) => resolve(JSON.parse(String(data)))));
    const day = nights(1, 1)[0];
    ws.send(JSON.stringify({ id, type: 'ari.delta', at: new Date().toISOString(), payload: { revision: 1, days: [day, day] } }));
    expect(await answer).toEqual({ type: 'nack', id, code: 'duplicate_day', field: 'payload.days.1' });
  });
});
