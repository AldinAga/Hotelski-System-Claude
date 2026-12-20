import { createHash, randomUUID } from 'node:crypto';
import type { PortalCheckin } from '@hotel/hub-protocol';
import { DB, type Db } from '../src/db/tokens';
import { HubInboundRegistry } from '../src/hub-link/hub-inbound.registry';
import { NOW, startFrontDesk, type FrontDesk } from './front-desk';

const MODULES = ['hotel.core', 'hotel.folio', 'hotel.guest_portal'];
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

describe('guest portal (e2e)', () => {
  let fd: FrontDesk;
  let db: Db;
  let propertyId: string;
  let target: { typeId: string; planId: string; unitId: string };

  beforeAll(async () => {
    fd = await startFrontDesk();
    db = fd.app.get(DB);
  });
  afterAll(async () => {
    await fd?.close();
  });

  beforeEach(async () => {
    await fd.reset({ modules: MODULES });
    propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
    const t = await fd.pricedType('DBL', 2);
    target = { typeId: t.typeId, planId: t.planId, unitId: t.unitIds[0] };
    // Paired with a hub (Task 3); the link is never opened in these tests.
    await fd.sql(
      `INSERT INTO hub_link (property_id, hub_url, public_base_url, credential_enc, tenant_slug)
       VALUES ($1, 'http://127.0.0.1:9', 'https://hub.example', 'unused', 'demo')`,
      [propertyId],
    );
  });

  const sendLink = (reservationId: string, key = `pl-${randomUUID()}`, cookie = fd.receptionist) =>
    fd.post(`/reservations/${reservationId}/portal-link`, { key }, cookie);
  const hubMessages = (type: string) =>
    fd.sql<{ payload: Record<string, unknown> }>(`SELECT payload FROM hub_outbox WHERE type = $1 ORDER BY created_at`, [type]);
  // On the type (two units), so a test may book twice.
  const book = () => fd.bookStay({ typeId: target.typeId, planId: target.planId }, '2026-11-10', '2026-11-12');

  /** Hands a portal.checkin to the installation's own handler, as the hub link does. */
  async function receive(portalId: string, firstName: string, messageId = randomUUID()): Promise<void> {
    const msg: PortalCheckin = {
      id: messageId,
      type: 'portal.checkin',
      at: NOW.toISOString(),
      payload: {
        portalId,
        guests: [{ firstName, lastName: 'Anić', birthDate: '1990-05-17', citizenship: 'RS' }],
        arrivalTime: '21:30',
        rulesAccepted: true,
        submittedAt: NOW.toISOString(),
      },
    };
    const handler = fd.app.get(HubInboundRegistry).get('portal.checkin');
    if (!handler) throw new Error('no portal.checkin handler is registered');
    await db.transaction((tx) => handler(tx, propertyId, msg));
  }

  /** The tables holding `text` anywhere in a row. */
  async function tablesHolding(text: string): Promise<string[]> {
    const tables = await fd.sql<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY tablename`,
    );
    const found: string[] = [];
    for (const { tablename } of tables) {
      const hit = await fd.sql(`SELECT 1 FROM "public"."${tablename}" t WHERE t::text LIKE $1 LIMIT 1`, [`%${text}%`]);
      if (hit.length) found.push(tablename);
    }
    return found;
  }

  it('the token is made here, kept only as its sha256, sent to the hub as a hash and mailed as a link; the same key answers the same link', async () => {
    const r = await book();
    const key = `pl-${randomUUID()}`;
    const res = await sendLink(r.reservationId, key);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: expect.any(String), expiresAt: '2026-11-13T00:00:00.000Z', mailed: true });

    const [mail] = await fd.sql<{ recipient: string; payload: { url: string; language: string } }>(
      `SELECT recipient, payload FROM outbox_message WHERE template = 'portal_invite'`,
    );
    expect(mail.recipient).toBe('petar@example.com');
    const token = /^https:\/\/hub\.example\/portal\/([A-Za-z0-9_-]{43})\?lang=sr$/.exec(mail.payload.url)?.[1];
    expect(token).toBeDefined();
    const [link] = await fd.sql<{ token_hash: string }>(`SELECT token_hash FROM portal_link WHERE id = $1`, [res.body.id]);
    expect(link.token_hash).toBe(sha256(token!));
    // Only the mail queue carries the token (it has to send it); no other table.
    expect(await tablesHolding(token!)).toEqual(['outbox_message']);

    const [invite] = await hubMessages('portal.invite');
    expect(invite.payload).toEqual({
      portalId: res.body.id,
      tokenHash: sha256(token!),
      reservationNumber: expect.stringMatching(/^R-2026-\d{6}$/),
      arrival: '2026-11-10',
      departure: '2026-11-12',
      guestCount: 2,
      guide: {},
      houseRules: {},
      expiresAt: '2026-11-13T00:00:00.000Z',
    });

    const replay = await sendLink(r.reservationId, key);
    expect([replay.status, replay.body]).toEqual([200, res.body]);
    expect(await hubMessages('portal.invite')).toHaveLength(1);
    expect(await fd.sql(`SELECT 1 FROM portal_link`)).toHaveLength(1);
  });

  it('the guide and house rules of the settings go with the invitation; a new link revokes the earlier one', async () => {
    const put = await fd.put('/settings/portal', { guide: { sr: 'Doručak od 7 do 10.', en: 'Breakfast 7 to 10.' }, houseRules: { sr: 'Mir od 22h.' } });
    expect(put.status).toBe(200);
    expect((await fd.put('/settings/portal', { guide: { sr: 'x' } }, fd.receptionist)).status).toBe(403);
    expect((await fd.put('/settings/portal', { guide: { de: 'x' } })).body.details).toEqual({ field: 'guide.de' });

    const r = await book();
    const first = await sendLink(r.reservationId);
    const second = await sendLink(r.reservationId);
    expect([first.status, second.status]).toEqual([200, 200]);
    const invites = await hubMessages('portal.invite');
    expect(invites[1].payload).toMatchObject({ guide: { sr: 'Doručak od 7 do 10.', en: 'Breakfast 7 to 10.' }, houseRules: { sr: 'Mir od 22h.' } });
    expect((await hubMessages('portal.revoke')).map((m) => m.payload)).toEqual([{ portalId: first.body.id }]);
    const live = await fd.sql<{ id: string }>(`SELECT id FROM portal_link WHERE revoked_at IS NULL`);
    expect(live).toEqual([{ id: second.body.id }]);
  });

  it('a cancellation revokes the portal and sends portal.revoke; a cancelled reservation gets no new link', async () => {
    const r = await book();
    const link = await sendLink(r.reservationId);
    expect(await hubMessages('portal.revoke')).toHaveLength(0);
    const version = (await fd.sql<{ version: number }>(`SELECT version FROM reservation WHERE id = $1`, [r.reservationId]))[0].version;
    expect((await fd.post(`/reservations/${r.reservationId}/cancel`, { version })).status).toBe(200);

    expect((await hubMessages('portal.revoke')).map((m) => m.payload)).toEqual([{ portalId: link.body.id }]);
    expect(await fd.sql(`SELECT 1 FROM portal_link WHERE revoked_at IS NULL`)).toHaveLength(0);
    const again = await sendLink(r.reservationId);
    expect([again.status, again.body.code]).toEqual([409, 'reservation_not_open']);
  });

  it('the check-out of the last stay revokes the portal', async () => {
    const s = await fd.inHouse(target, '2026-11-02', '2026-11-03');
    const link = await sendLink(s.reservationId);
    expect(link.status).toBe(200);
    const paid = await fd.post(`/stays/${s.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: 'gp-pay-00001' });
    expect(paid.status).toBe(201);
    expect((await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version })).status).toBe(200);
    expect((await hubMessages('portal.revoke')).map((m) => m.payload)).toEqual([{ portalId: link.body.id }]);
  });

  it('a no-show at the close of the business day revokes the portal', async () => {
    const b = await fd.bookStay({ typeId: target.typeId, planId: target.planId }, '2026-11-02', '2026-11-04');
    const link = await sendLink(b.reservationId);
    expect(link.status).toBe(200);
    const closed = await fd.post('/business-day/close', { day: '2026-11-02' }, fd.manager);
    expect(closed.body.report.noShows).toEqual([expect.objectContaining({ stayId: b.stayId })]);
    expect((await hubMessages('portal.revoke')).map((m) => m.payload)).toEqual([{ portalId: link.body.id }]);
  });

  it('payload_enc does not hold the name in clear; the front desk reads it back opened', async () => {
    const r = await book();
    const link = await sendLink(r.reservationId);
    const name = `Zorana${randomUUID().slice(0, 8)}`;
    await receive(link.body.id, name);

    const [row] = await fd.sql<{ payload_enc: string }>(`SELECT payload_enc FROM online_checkin`);
    expect(row.payload_enc).toMatch(/^v1\./);
    expect(row.payload_enc).not.toContain(name);
    expect(Buffer.from(row.payload_enc.split('.')[2], 'base64url').toString('utf8')).not.toContain(name);
    expect(await tablesHolding(name)).toEqual([]);

    const res = await fd.get(`/reservations/${r.reservationId}/online-checkin`);
    expect(res.status).toBe(200);
    expect(res.body.checkin).toMatchObject({
      guests: [{ firstName: name, lastName: 'Anić', birthDate: '1990-05-17', citizenship: 'RS' }],
      arrivalTime: '21:30',
      rulesAccepted: true,
      appliedAt: null,
    });
    expect(res.body.link).toMatchObject({ id: link.body.id });

    const applied = await fd.post(`/reservations/${r.reservationId}/online-checkin/apply`);
    expect(applied.status).toBe(200);
    expect(applied.body.checkin.appliedAt).toEqual(expect.any(String));
    const again = await fd.post(`/reservations/${r.reservationId}/online-checkin/apply`);
    expect(again.body.checkin.appliedAt).toBe(applied.body.checkin.appliedAt);
  });

  it('the same portal.checkin twice (two message ids): one row; a check-in of a revoked portal is dropped', async () => {
    const r = await book();
    const link = await sendLink(r.reservationId);
    await receive(link.body.id, 'Ana');
    await receive(link.body.id, 'Ana');
    expect(await fd.sql(`SELECT 1 FROM online_checkin`)).toHaveLength(1);

    const other = await book();
    const revoked = await sendLink(other.reservationId);
    await sendLink(other.reservationId); // revokes the first link of `other`
    await receive(revoked.body.id, 'Marko');
    await receive(randomUUID(), 'Marko');
    expect(await fd.sql(`SELECT 1 FROM online_checkin WHERE reservation_id = $1`, [other.reservationId])).toHaveLength(0);
  });

  it('housekeeping neither sends the link nor reads or applies the check-in (403); the receptionist does', async () => {
    const r = await book();
    const denied = [
      await sendLink(r.reservationId, `pl-${randomUUID()}`, fd.housekeeping),
      await fd.get(`/reservations/${r.reservationId}/online-checkin`, fd.housekeeping),
      await fd.post(`/reservations/${r.reservationId}/online-checkin/apply`, {}, fd.housekeeping),
      await fd.get('/settings/portal', fd.housekeeping),
    ];
    expect(denied.map((d) => [d.status, d.body.code])).toEqual(Array(4).fill([403, 'forbidden_role']));
    expect((await sendLink(r.reservationId)).status).toBe(200);
    expect((await fd.get(`/reservations/${r.reservationId}/online-checkin`)).body).toMatchObject({ checkin: null });
  });

  it('without hotel.guest_portal the routes are refused; without a hub link no link is sent', async () => {
    const r = await book();
    await fd.sql(`DELETE FROM hub_link`);
    const unpaired = await sendLink(r.reservationId);
    expect([unpaired.status, unpaired.body.code]).toEqual([409, 'hub_not_paired']);

    await fd.reset({ modules: ['hotel.core', 'hotel.folio'] });
    const res = await fd.get(`/reservations/${randomUUID()}/online-checkin`);
    expect([res.status, res.body.code]).toEqual([403, 'module_not_licensed']);
  });
});
