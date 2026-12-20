import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { HotelToHub } from '@hotel/hub-protocol';
import request from 'supertest';
import { DB, type Db } from '../src/db/tokens';
import { HubInboundRegistry } from '../src/hub-link/hub-inbound.registry';
import { HubLinkService } from '../src/hub-link/hub-link.service';
import { HubOutbox } from '../src/hub-link/hub-outbox.service';
import { LicenceStore } from '../src/licensing/licence.store';
import { LICENSING_CONFIG, type LicensingConfig } from '../src/licensing/licensing.config';
import { fixture, PAIR_CODE, PUBLIC_BASE_URL, startFakeHub, TENANT_SLUG, type FakeHub } from './fake-hub';
import { startFrontDesk, type FrontDesk } from './front-desk';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Polls `check` until it holds; fails naming `what` after `ms`. */
async function waitFor(what: string, check: () => boolean | Promise<boolean>, ms = 8_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await sleep(25);
  }
}

/** A valid fixture message with a fresh id (each test sends its own). */
function message(type: string): HotelToHub {
  return { ...fixture('valid', type).message, id: randomUUID() } as unknown as HotelToHub;
}

describe('hub link (e2e)', () => {
  let fd: FrontDesk;
  let hub: FakeHub;
  let link: HubLinkService;
  let outbox: HubOutbox;
  let db: Db;
  /** What the test handler of request.new does; set per test. */
  let handle: () => Promise<void>;
  let handled: string[];

  beforeAll(async () => {
    fd = await startFrontDesk();
    hub = await startFakeHub();
    link = fd.app.get(HubLinkService);
    outbox = fd.app.get(HubOutbox);
    db = fd.app.get(DB);
  });
  afterAll(async () => {
    await fd?.close();
    await hub?.close();
  });

  beforeEach(async () => {
    link.stop();
    hub.reset();
    await fd.reset();
    handle = async () => undefined;
    handled = [];
    // The app's own modules register real handlers (request.new: Task 6); this suite tests the link with
    // its own handler for request.new and none for any other type (afterEach restores the registry).
    const testHandler = (async (_tx: unknown, _propertyId: string, msg: { id: string }) => {
      handled.push(msg.id);
      await handle();
    }) as unknown as ReturnType<HubInboundRegistry['get']>;
    jest.spyOn(fd.app.get(HubInboundRegistry), 'get').mockImplementation((type) => (type === 'request.new' ? testHandler : undefined));
  });
  afterEach(() => {
    link.stop();
    jest.restoreAllMocks();
  });

  const pair = (cookie = fd.owner, body: object = { hubUrl: hub.url, code: PAIR_CODE }) => fd.post('/hub/pair', body, cookie);
  const status = (cookie = fd.owner) => fd.get('/hub/status', cookie);
  const outboxRow = async (id: string) =>
    (await fd.sql<{ acked_at: Date | null; failed_at: Date | null; last_error: string | null }>(
      `SELECT acked_at, failed_at, last_error FROM hub_outbox WHERE id = $1`,
      [id],
    ))[0];
  const sentCount = (id: string) => hub.received.filter((m) => m.id === id).length;
  const repliesTo = (id: string) => hub.replies.filter((r) => r.id === id);

  /** start(), pair as the owner and wait for the WebSocket. */
  async function connected(): Promise<void> {
    link.start();
    expect((await pair()).status).toBe(201);
    await waitFor('the WebSocket to the hub', () => hub.open() === 1);
    await waitFor('status connected', async () => (await status()).body.connected === true);
  }

  async function enqueueCommitted(msg: HotelToHub): Promise<void> {
    const propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
    await db.transaction((tx) => outbox.enqueue(tx, propertyId, msg));
  }

  describe('pairing', () => {
    it('stores the credential sealed: no column holds it in clear, and it opens to what the hub issued', async () => {
      const wrong = await pair(fd.owner, { hubUrl: hub.url, code: 'WRONG-CODE' });
      expect(wrong.status).toBe(422);
      expect(wrong.body.code).toBe('hub_pairing_failed');
      expect((await pair(fd.owner, { hubUrl: 'ftp://hub.example.test', code: PAIR_CODE })).body).toMatchObject({
        code: 'validation_failed',
        details: { field: 'hubUrl' },
      });
      expect(await fd.sql(`SELECT 1 FROM hub_link`)).toHaveLength(0);

      const res = await pair(fd.owner, { hubUrl: `${hub.url}/some/path`, code: PAIR_CODE });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ tenantSlug: TENANT_SLUG });
      const credential = hub.credential!;
      expect(credential).toMatch(/^[A-Za-z0-9_-]{43}$/);

      // The licence and key chain the installation holds went to the hub (preflight N24).
      const held = (await fd.app.get(LicenceStore).get())!;
      expect(hub.pairs).toHaveLength(1);
      expect(hub.pairs[0].licence).toEqual(JSON.parse(JSON.stringify(held.envelope)));
      expect(hub.pairs[0].keyChain).toEqual(JSON.parse(JSON.stringify(held.keyChain)));

      const tables = await fd.sql<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
      );
      expect(tables.map((t) => t.tablename)).toContain('hub_link');
      for (const { tablename } of tables) {
        const rows = await fd.sql<{ doc: string }>(`SELECT t::text AS doc FROM "${tablename}" t`);
        for (const r of rows) expect([tablename, r.doc.includes(credential)]).toEqual([tablename, false]);
      }
      const [row] = await fd.sql<{ hub_url: string; public_base_url: string; tenant_slug: string; credential_enc: string }>(
        `SELECT hub_url, public_base_url, tenant_slug, credential_enc FROM hub_link`,
      );
      expect(row).toMatchObject({ hub_url: hub.url, public_base_url: PUBLIC_BASE_URL, tenant_slug: TENANT_SLUG });
      expect(fd.app.get<LicensingConfig>(LICENSING_CONFIG).secretBox!.open(row.credential_enc)).toBe(credential);
      expect(await fd.sql(`SELECT 1 FROM audit_log WHERE action = 'hub.pair'`)).toHaveLength(1);
    });

    it('only the owner pairs (403 forbidden_role, nothing reaches the hub); status is for owner and manager', async () => {
      for (const cookie of [fd.receptionist, fd.manager, fd.housekeeping]) {
        const res = await pair(cookie);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('forbidden_role');
      }
      expect(hub.pairs).toHaveLength(0);
      expect(await fd.sql(`SELECT 1 FROM hub_link`)).toHaveLength(0);

      for (const cookie of [fd.receptionist, fd.housekeeping]) {
        const res = await status(cookie);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('forbidden_role');
      }
      expect((await status(fd.manager)).status).toBe(200);

      // Control: the same request as the owner goes through.
      const ok = await pair(fd.owner);
      expect(ok.status).toBe(201);
      expect(Object.keys(ok.body)).toEqual(['tenantSlug']);
      expect(hub.pairs).toHaveLength(1);
    });
  });

  describe('pairing again (A-I2)', () => {
    /** What the installation remembers having sent: the settings hash, one ARI day and one unanswered message. */
    async function sentState(): Promise<string> {
      const propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
      await fd.sql(`INSERT INTO property_settings (property_id) VALUES ($1) ON CONFLICT DO NOTHING`, [propertyId]);
      await fd.sql(`UPDATE property_settings SET public_settings_hash = 'sent-hash' WHERE property_id = $1`, [propertyId]);
      await fd.sql(`DELETE FROM hub_ari_sent`);
      await fd.sql(`INSERT INTO hub_ari_sent (property_id, scope_key, day, hash, revision) VALUES ($1, 'unit_type:x', '2026-11-10', 'h', 1)`, [propertyId]);
      const msg = message('settings.public');
      await enqueueCommitted(msg);
      return msg.id;
    }
    const state = async (id: string) => ({
      hash: (await fd.sql<{ h: string | null }>(`SELECT public_settings_hash AS h FROM property_settings`))[0].h,
      ariDays: (await fd.sql(`SELECT 1 FROM hub_ari_sent`)).length,
      outbox: await outboxRow(id),
    });

    it('to another tenant or hub: settings and ARI go again from scratch, and what waited for the old one fails as repaired', async () => {
      expect((await pair()).status).toBe(201);
      const pending = await sentState();
      // The stored pairing was with another tenant (the fake hub always answers TENANT_SLUG).
      await fd.sql(`UPDATE hub_link SET tenant_slug = 'old-tenant'`);
      expect((await pair()).status).toBe(201);
      const after = await state(pending);
      expect([after.hash, after.ariDays, after.outbox.acked_at, after.outbox.last_error]).toEqual([null, 0, null, 'repaired']);
      expect(after.outbox.failed_at).not.toBeNull();

      // And another hub address: the same reset.
      const again = await sentState();
      await fd.sql(`UPDATE hub_link SET hub_url = 'http://old-hub.test:4210'`);
      expect((await pair()).status).toBe(201);
      expect(await state(again)).toMatchObject({ hash: null, ariDays: 0, outbox: { last_error: 'repaired' } });
    });

    it('to the same hub and tenant (a new credential only): nothing is reset', async () => {
      expect((await pair()).status).toBe(201);
      const pending = await sentState();
      expect((await pair()).status).toBe(201);
      expect(await state(pending)).toEqual({ hash: 'sent-hash', ariDays: 1, outbox: { acked_at: null, failed_at: null, last_error: null } });
    });
  });

  describe('connection', () => {
    it('without a pairing start() opens no connection and /health stays 200; after pairing it connects', async () => {
      link.start();
      await sleep(500);
      expect(hub.connections + hub.refused).toBe(0);
      expect((await request(fd.app.getHttpServer()).get('/health')).status).toBe(200);
      expect((await status()).body).toEqual({
        paired: false,
        connected: false,
        lastError: null,
        pending: 0,
        failed: 0,
        hubUrl: null,
        tenantSlug: null,
      });

      expect((await pair()).status).toBe(201);
      await waitFor('the WebSocket to the hub', () => hub.connections === 1);
      await waitFor('status connected', async () => (await status()).body.connected === true);
      expect((await status(fd.manager)).body).toEqual({
        paired: true,
        connected: true,
        lastError: null,
        pending: 0,
        failed: 0,
        hubUrl: hub.url,
        tenantSlug: TENANT_SLUG,
      });
      expect(hub.refused).toBe(0);
    });

    it('a credential the hub no longer accepts: not connected, with the reason', async () => {
      await connected();
      hub.credential = 'revoked-on-the-hub';
      hub.drop();
      await waitFor('a refused reconnect', () => hub.refused >= 1);
      await waitFor('the reason in status', async () => (await status()).body.lastError === 'hub_refused');
      expect((await status()).body).toMatchObject({ paired: true, connected: false });
    });
  });

  describe('outbox (installation -> hub)', () => {
    it('enqueue in a transaction that rolls back sends nothing; a committed one arrives and is acked', async () => {
      await connected();
      const propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
      const lost = message('portal.revoke');
      await expect(
        db.transaction(async (tx) => {
          await outbox.enqueue(tx, propertyId, lost);
          throw new Error('the change failed');
        }),
      ).rejects.toThrow('the change failed');
      await link.flush();

      const kept = message('settings.public');
      await enqueueCommitted(kept);
      await link.flush();
      await waitFor('the committed message at the hub', () => sentCount(kept.id) === 1);
      await waitFor('its ack', async () => (await outboxRow(kept.id)).acked_at !== null);
      expect(hub.received.map((m) => m.id)).toEqual([kept.id]);
      expect(hub.received[0]).toEqual({ ...kept, at: expect.any(String) });
      expect(await fd.sql(`SELECT 1 FROM hub_outbox WHERE id = $1`, [lost.id])).toHaveLength(0);
    });

    it('a message is sent again after a lost connection until the hub acks it, and not after', async () => {
      hub.autoAck = false;
      await connected();
      const msg = message('portal.revoke');
      await enqueueCommitted(msg);
      await link.flush();
      await waitFor('the first send', () => sentCount(msg.id) === 1);
      expect((await status()).body.pending).toBe(1);

      hub.drop();
      await waitFor('the reconnect', () => hub.connections === 2 && hub.open() === 1);
      await waitFor('the resend after the reconnect', () => sentCount(msg.id) === 2);

      hub.ack(msg.id);
      await waitFor('the ack stored', async () => (await outboxRow(msg.id)).acked_at !== null);
      expect((await status()).body.pending).toBe(0);

      hub.drop();
      await waitFor('the second reconnect', () => hub.connections === 3 && hub.open() === 1);
      await link.flush();
      await sleep(300);
      expect(sentCount(msg.id)).toBe(2);
    });

    it('a stream sends its next message only after the previous one is acked or nacked; other streams do not wait', async () => {
      hub.autoAck = false;
      await connected();
      const first = message('settings.public');
      const second = message('settings.public');
      const third = message('settings.public');
      const other = message('portal.revoke');
      for (const m of [first, second, third, other]) await enqueueCommitted(m);

      await link.flush();
      await waitFor('the head of each stream', () => sentCount(first.id) === 1 && sentCount(other.id) === 1);
      await link.flush();
      await sleep(300);
      expect([sentCount(second.id), sentCount(third.id)]).toEqual([0, 0]);

      hub.ack(first.id);
      await waitFor('the second after the ack of the first', () => sentCount(second.id) === 1);
      expect(sentCount(third.id)).toBe(0);

      hub.nack(second.id, 'public_key_taken', 'payload.publicKey');
      await waitFor('the third after the nack of the second', () => sentCount(third.id) === 1);
      expect(hub.received.map((m) => m.id)).toEqual([first.id, other.id, second.id, third.id]);
    });

    it('a nack ends the resending and shows as failed', async () => {
      hub.autoAck = false;
      await connected();
      const msg = message('settings.public');
      await enqueueCommitted(msg);
      await link.flush();
      await waitFor('the send', () => sentCount(msg.id) === 1);
      hub.nack(msg.id, 'public_key_taken', 'payload.publicKey');
      await waitFor('the nack stored', async () => (await outboxRow(msg.id)).failed_at !== null);
      expect((await outboxRow(msg.id)).last_error).toBe('public_key_taken (payload.publicKey)');
      expect((await status()).body).toMatchObject({ pending: 0, failed: 1 });

      hub.drop();
      await waitFor('the reconnect', () => hub.connections === 2 && hub.open() === 1);
      await link.flush();
      await sleep(300);
      expect(sentCount(msg.id)).toBe(1);
    });
  });

  describe('inbound (hub -> installation)', () => {
    it('the same message twice: the handler runs once, both get an ack', async () => {
      await connected();
      const msg = fixture('valid', 'request.new').message as { id: string };
      hub.send(msg);
      await waitFor('the first ack', () => repliesTo(msg.id).length === 1);
      hub.send(msg);
      await waitFor('the second ack', () => repliesTo(msg.id).length === 2);
      expect(repliesTo(msg.id).every((r) => r.type === 'ack')).toBe(true);
      expect(handled).toEqual([msg.id]);
      expect(await fd.sql(`SELECT 1 FROM hub_inbound WHERE message_id = $1`, [msg.id])).toHaveLength(1);
    });

    it('a handler that throws: no ack and no hub_inbound row; the resent message is handled and acked', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await connected();
      let failures = 1;
      handle = async () => {
        if (failures-- > 0) throw new Error('handler failed');
      };
      const msg = fixture('valid', 'request.new').message as { id: string };
      hub.send(msg);
      await waitFor('the handler', () => handled.length === 1);
      await sleep(300);
      expect(repliesTo(msg.id)).toEqual([]);
      expect(await fd.sql(`SELECT 1 FROM hub_inbound WHERE message_id = $1`, [msg.id])).toHaveLength(0);
      expect(warn).toHaveBeenCalled();

      hub.send(msg);
      await waitFor('the ack of the resend', () => repliesTo(msg.id).length === 1);
      expect(repliesTo(msg.id)[0].type).toBe('ack');
      expect(handled).toEqual([msg.id, msg.id]);
      expect(await fd.sql(`SELECT 1 FROM hub_inbound WHERE message_id = $1`, [msg.id])).toHaveLength(1);
    });

    it('an invalid message gets a nack naming the field and is not handled', async () => {
      await connected();
      const bad = fixture('invalid', 'request.new');
      hub.send(bad.message);
      const id = bad.message.id as string;
      await waitFor('the nack', () => repliesTo(id).length === 1);
      expect(repliesTo(id)[0]).toEqual({ type: 'nack', id, code: 'invalid_message', field: bad.field });
      expect(handled).toEqual([]);
    });

    it('a type no module handles yet gets no answer and no row, so the hub keeps it', async () => {
      await connected();
      const msg = fixture('valid', 'payment.result').message as { id: string };
      hub.send(msg);
      // Control: a handled type sent after it is answered, so the first one was read by then.
      const later = { ...fixture('valid', 'request.new').message, id: randomUUID() };
      hub.send(later);
      await waitFor('the ack of the handled one', () => repliesTo(later.id).length === 1);
      expect(repliesTo(msg.id)).toEqual([]);
      expect(await fd.sql(`SELECT 1 FROM hub_inbound WHERE message_id = $1`, [msg.id])).toHaveLength(0);
    });
  });
});
