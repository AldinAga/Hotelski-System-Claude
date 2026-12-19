import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import type { PortalInvite } from '@hotel/hub-protocol';
import request from 'supertest';
import WebSocket from 'ws';
import { PORTAL_SUBMITS_PER_MINUTE, PortalRateLimit } from '../src/portal/portal.controller';
import { PORTAL_DATA_MAX_DAYS_AFTER_DEPARTURE, PortalPurge } from '../src/portal/portal-purge';
import { TenantsService } from '../src/tenants/tenants.service';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// The guest portal at its boundaries: portal.invite / portal.revoke over a real
// WebSocket (the tenant is the credential's), the guest's HTTP routes with the
// token alone, portal.checkin back to the installation and the purge after its ack.

interface Frame {
  id: string;
  type: string;
  payload?: Record<string, unknown>;
}

interface Channel {
  /** Sends a message and resolves with the hub's answer to it. */
  send(type: string, payload: Record<string, unknown>): Promise<Frame>;
  /** The next frame of `type` the hub sends (already received or still to come). */
  next(type: string): Promise<Frame>;
  ws: WebSocket;
}

const ACTIVE = (modules: string[]) => ({ status: 'active', subscriptionStatus: 'active', modules, limits: {} });
const GUIDE = { sr: 'Doručak služimo od 7 do 10.', en: 'We serve breakfast from 7 to 10.' };
const RULES = { sr: 'Mir od 22 do 7.', en: 'Quiet hours from 22 to 7.' };
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const dayIn = (days: number) => future(days).slice(0, 10);

describe('guest portal (hub)', () => {
  let app: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;
  let url: string;
  const sockets: WebSocket[] = [];

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    process.env.HUB_ROOT_KEYSET = JSON.stringify(fake.rootKeySet);
    process.env.HUB_CENTRAL_ADMIN_URL = fake.url;
    process.env.HUB_CENTRAL_ADMIN_TOKEN = HUB_TOKEN;
    const t = await createTestApp();
    app = t.app;
    db = t.testDb!;
    await app.listen(0, '127.0.0.1');
    url = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/sync`;
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    delete process.env.HUB_ROOT_KEYSET;
    delete process.env.HUB_CENTRAL_ADMIN_URL;
    delete process.env.HUB_CENTRAL_ADMIN_TOKEN;
  });

  beforeEach(async () => {
    await db.truncate();
    app.get(PortalRateLimit).clear();
  });
  afterEach(() => {
    for (const ws of sockets.splice(0)) ws.terminate();
  });

  /** A paired tenant whose Admin Panel answer has `modules`. */
  async function tenant(slug: string, modules = ['hotel.core', 'hotel.guest_portal']): Promise<{ tenantId: string; credential: string }> {
    const clientId = randomUUID();
    const tenants = app.get(TenantsService);
    const { tenantId, code } = await tenants.create(clientId, slug);
    const { credential } = await tenants.pair({ code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain });
    fake.setAnswer(clientId, ACTIVE(modules));
    return { tenantId, credential };
  }

  async function channel(credential: string): Promise<Channel> {
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${credential}` } });
    sockets.push(ws);
    const frames: Frame[] = [];
    const waiters: Array<() => void> = [];
    ws.on('message', (data) => {
      frames.push(JSON.parse(String(data)) as Frame);
      for (const w of waiters.splice(0)) w();
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const take = (match: (f: Frame) => boolean, what: string) =>
      new Promise<Frame>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ${what} from the hub within 5 s`)), 5_000);
        const look = () => {
          const i = frames.findIndex(match);
          if (i === -1) return void waiters.push(look);
          clearTimeout(timer);
          resolve(frames.splice(i, 1)[0]);
        };
        look();
      });
    return {
      ws,
      send(type, payload) {
        const id = randomUUID();
        ws.send(JSON.stringify({ id, type, at: new Date().toISOString(), payload }));
        return take((f) => (f.type === 'ack' || f.type === 'nack') && f.id === id, `answer to ${type}`);
      },
      next: (type) => take((f) => f.type === type, type),
    };
  }

  /** portal.invite over the channel; returns the guest's token (made here, as the installation makes it). */
  async function invite(ch: Channel, patch: Partial<PortalInvite['payload']> = {}): Promise<{ token: string; portalId: string }> {
    const token = randomBytes(32).toString('base64url');
    const portalId = patch.portalId ?? randomUUID();
    const answer = await ch.send('portal.invite', {
      portalId,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      reservationNumber: 'R-2026-000123',
      arrival: dayIn(3),
      departure: dayIn(5),
      guestCount: 2,
      guide: GUIDE,
      houseRules: RULES,
      expiresAt: future(6),
      ...patch,
    });
    expect(answer.type).toBe('ack');
    return { token, portalId };
  }

  const server = () => app.getHttpServer();
  const view = (token: string) => request(server()).get(`/v1/portal/${token}`);
  const checkin = (token: string, body: object) => request(server()).post(`/v1/portal/${token}/checkin`).send(body);
  const guests = (firstName: string) => [{ firstName, lastName: 'Anić', birthDate: '1990-05-17', citizenship: 'RS' }];
  const unique = () => `Zorana${randomBytes(4).toString('hex')}`;

  /** The tables (outside schema_migrations) holding `text` anywhere in a row. */
  async function tablesHolding(text: string): Promise<string[]> {
    const { rows } = await db.pool.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY tablename`,
    );
    const found: string[] = [];
    for (const { tablename } of rows) {
      const hit = await db.pool.query(`SELECT 1 FROM "public"."${tablename}" t WHERE t::text LIKE $1 LIMIT 1`, [`%${text}%`]);
      if (hit.rowCount) found.push(tablename);
    }
    return found;
  }

  async function ackedWhen(id: string): Promise<void> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const { rows } = await db.pool.query(`SELECT 1 FROM delivery WHERE id = $1 AND acked_at IS NOT NULL`, [id]);
      if (rows.length === 1) return;
      if (Date.now() > deadline) throw new Error('the ack was not recorded within 5 s');
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  it('the guest reads the guide and the house rules with the token alone; nothing about other guests', async () => {
    const t = await tenant('hotel-a');
    const { token } = await invite(await channel(t.credential));
    const res = await view(token);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      reservationNumber: 'R-2026-000123',
      arrival: dayIn(3),
      departure: dayIn(5),
      guestCount: 2,
      guide: GUIDE,
      houseRules: RULES,
      submitted: false,
    });
  });

  it('before the ack the check-in stays and is sent again; after the ack no guest data is left (SELECT by guest name)', async () => {
    const t = await tenant('hotel-a');
    const { token, portalId } = await invite(await channel(t.credential));
    const name = unique();
    const sent = await checkin(token, { key: 'checkin-key-1', guests: guests(name), arrivalTime: '21:30', rulesAccepted: true });
    expect(sent.status).toBe(200);

    // A new connection gets it (deliveries go out on connect).
    const first = await (await channel(t.credential)).next('portal.checkin');
    expect(first.payload).toMatchObject({ portalId, guests: guests(name), arrivalTime: '21:30', rulesAccepted: true });

    // No answer yet: the purge keeps it, and the next connection gets the same message again.
    await app.get(PortalPurge).run();
    expect(await tablesHolding(name)).toEqual(['delivery', 'portal_submission']);
    for (const ws of sockets.splice(0)) ws.terminate();
    const again = await channel(t.credential);
    const second = await again.next('portal.checkin');
    expect(second.id).toBe(first.id);

    again.ws.send(JSON.stringify({ type: 'ack', id: second.id }));
    await ackedWhen(second.id);
    expect(await app.get(PortalPurge).run()).toEqual({ submissions: 1, portals: 0 });
    expect(await tablesHolding(name)).toEqual([]);
    // The portal itself stays until departure: the guide is still there, the form is closed.
    expect((await view(token)).body).toMatchObject({ submitted: true, guide: GUIDE });
  });

  it('one check-in per portal: the same key again is 200 with the same answer, another key 409 checkin_submitted', async () => {
    const t = await tenant('hotel-a');
    const { token } = await invite(await channel(t.credential));
    const body = { key: 'checkin-key-1', guests: guests('Ana'), rulesAccepted: true };
    const first = await checkin(token, body);
    expect(first.status).toBe(200);
    const replay = await checkin(token, body);
    expect([replay.status, replay.body]).toEqual([200, first.body]);
    const other = await checkin(token, { ...body, key: 'checkin-key-2' });
    expect([other.status, other.body.code]).toEqual([409, 'checkin_submitted']);
    expect((await db.pool.query(`SELECT 1 FROM delivery WHERE type = 'portal.checkin'`)).rowCount).toBe(1);
  });

  it('more guests than the reservation has, or house rules not accepted: 422 with the field, nothing stored', async () => {
    const t = await tenant('hotel-a');
    const { token } = await invite(await channel(t.credential), { guestCount: 1 });
    const two = [...guests('Ana'), { firstName: 'Marko', lastName: 'Anić' }];
    const tooMany = await checkin(token, { key: 'checkin-key-1', guests: two, rulesAccepted: true });
    expect([tooMany.status, tooMany.body.code, tooMany.body.details]).toEqual([422, 'validation_failed', { field: 'guests' }]);
    const notAccepted = await checkin(token, { key: 'checkin-key-1', guests: guests('Ana'), rulesAccepted: false });
    expect([notAccepted.status, notAccepted.body.details]).toEqual([422, { field: 'rulesAccepted' }]);
    expect((await db.pool.query(`SELECT 1 FROM delivery`)).rowCount).toBe(0);
    // Control: the same portal takes one guest who accepts the rules.
    expect((await checkin(token, { key: 'checkin-key-1', guests: guests('Ana'), rulesAccepted: true })).status).toBe(200);
  });

  it('a token after portal.revoke is 404 exactly like an unknown, a malformed and an expired one', async () => {
    const t = await tenant('hotel-a');
    const ch = await channel(t.credential);
    const live = await invite(ch);
    const revoked = await invite(ch);
    const expired = await invite(ch, { expiresAt: new Date(Date.now() - 1_000).toISOString() });
    expect((await view(revoked.token)).status).toBe(200);
    expect((await ch.send('portal.revoke', { portalId: revoked.portalId })).type).toBe('ack');

    const unknown = await view(randomBytes(32).toString('base64url'));
    expect(unknown.status).toBe(404);
    for (const token of [revoked.token, expired.token, 'not-a-token']) {
      const res = await view(token);
      expect([res.status, res.body]).toEqual([404, unknown.body]);
      const post = await checkin(token, { key: 'checkin-key-1', guests: guests('Ana'), rulesAccepted: true });
      expect([post.status, post.body]).toEqual([404, unknown.body]);
    }
    expect((await view(live.token)).status).toBe(200);
  });

  it("portal.revoke of a tenant never touches another tenant's portal with the same portal id", async () => {
    const a = await tenant('hotel-a');
    const b = await tenant('hotel-b');
    const chA = await channel(a.credential);
    const chB = await channel(b.credential);
    const portalId = randomUUID();
    const ofA = await invite(chA, { portalId });
    const ofB = await invite(chB, { portalId });

    expect((await chB.send('portal.revoke', { portalId })).type).toBe('ack');
    expect((await view(ofB.token)).status).toBe(404);
    expect((await view(ofA.token)).status).toBe(200);
    // Control: A's own revoke closes A's portal.
    expect((await chA.send('portal.revoke', { portalId })).type).toBe('ack');
    expect((await view(ofA.token)).status).toBe(404);
  });

  it('a revoked portal with a check-in on its way: the token is 404 at once, the data goes after the answer', async () => {
    const t = await tenant('hotel-a');
    const ch = await channel(t.credential);
    const { token, portalId } = await invite(ch);
    const name = unique();
    expect((await checkin(token, { key: 'checkin-key-1', guests: guests(name), rulesAccepted: true })).status).toBe(200);
    expect((await ch.send('portal.revoke', { portalId })).type).toBe('ack');
    expect((await view(token)).status).toBe(404);

    await app.get(PortalPurge).run();
    expect(await tablesHolding(name)).toEqual(['delivery', 'portal_submission']);
    const late = await channel(t.credential);
    const next = await late.next('portal.checkin');
    // This time the answer is a nack: it ends the delivery as an ack does, so the data goes too.
    late.ws.send(JSON.stringify({ type: 'nack', id: next.id, code: 'portal_revoked', field: 'payload.portalId' }));
    const deadline = Date.now() + 5_000;
    while ((await db.pool.query(`SELECT 1 FROM delivery WHERE id = $1 AND failed_at IS NOT NULL`, [next.id])).rowCount === 0) {
      if (Date.now() > deadline) throw new Error('the nack was not recorded');
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(await app.get(PortalPurge).run()).toEqual({ submissions: 1, portals: 1 });
    expect(await tablesHolding(name)).toEqual([]);
    expect((await db.pool.query(`SELECT 1 FROM portal`)).rowCount).toBe(0);
  });

  it('without hotel.guest_portal the portal is the same 404; with it 200', async () => {
    const off = await tenant('hotel-off', ['hotel.core', 'hotel.booking_engine']);
    const on = await tenant('hotel-on');
    const offPortal = await invite(await channel(off.credential));
    const onPortal = await invite(await channel(on.credential));
    const unknown = await view(randomBytes(32).toString('base64url'));
    const res = await view(offPortal.token);
    expect([res.status, res.body]).toEqual([404, unknown.body]);
    expect((await checkin(offPortal.token, { key: 'checkin-key-1', guests: guests('Ana'), rulesAccepted: true })).status).toBe(404);
    expect((await view(onPortal.token)).status).toBe(200);
  });

  it('check-ins from one address are limited per minute (429), also for unknown tokens', async () => {
    const limit = app.get(PortalRateLimit);
    let now = Date.now();
    limit.now = () => now;
    const token = randomBytes(32).toString('base64url');
    for (let i = 0; i < PORTAL_SUBMITS_PER_MINUTE; i++) {
      expect((await checkin(token, { key: 'checkin-key-1' })).status).toBe(404);
    }
    const over = await checkin(token, { key: 'checkin-key-1' });
    expect([over.status, over.body.code]).toEqual([429, 'rate_limited']);
    now += 61_000;
    expect((await checkin(token, { key: 'checkin-key-1' })).status).toBe(404);
    limit.now = Date.now;
  });

  it('reading the portal is not limited per address: hub-web loads every guest page from one address', async () => {
    const t = await tenant('hotel-a');
    const { token } = await invite(await channel(t.credential));
    for (let i = 0; i < 130; i++) {
      expect((await view(randomBytes(32).toString('base64url'))).status).toBe(404);
    }
    expect((await view(token)).status).toBe(200);
  });

  it(`a check-in never answered is deleted ${PORTAL_DATA_MAX_DAYS_AFTER_DEPARTURE} days after departure; a younger one stays`, async () => {
    const t = await tenant('hotel-a');
    const ch = await channel(t.credential);
    const stale = await invite(ch);
    const young = await invite(ch);
    const staleName = unique();
    const youngName = unique();
    expect((await checkin(stale.token, { key: 'checkin-key-1', guests: guests(staleName), rulesAccepted: true })).status).toBe(200);
    expect((await checkin(young.token, { key: 'checkin-key-1', guests: guests(youngName), rulesAccepted: true })).status).toBe(200);
    // The installation never answers; time passes beyond departure.
    const N = PORTAL_DATA_MAX_DAYS_AFTER_DEPARTURE;
    const age = `UPDATE portal SET arrival = current_date - $2::int - 2, departure = current_date - $2::int WHERE portal_id = $1`;
    await db.pool.query(age, [stale.portalId, N + 1]);
    await db.pool.query(age, [young.portalId, N - 1]);

    expect(await app.get(PortalPurge).run()).toEqual({ submissions: 1, portals: 1 });
    expect(await tablesHolding(staleName)).toEqual([]);
    expect(await tablesHolding(youngName)).toEqual(['delivery', 'portal_submission']);
    const { rows } = await db.pool.query<{ failed: boolean }>(
      `SELECT failed_at IS NOT NULL AS failed FROM delivery WHERE type = 'portal.checkin' ORDER BY failed_at NULLS LAST`,
    );
    // The emptied delivery is ended (never sent again); the young one still waits for its answer.
    expect(rows.map((r) => r.failed)).toEqual([true, false]);
    expect((await db.pool.query(`SELECT portal_id FROM portal`)).rows).toEqual([{ portal_id: young.portalId }]);
  });
});
