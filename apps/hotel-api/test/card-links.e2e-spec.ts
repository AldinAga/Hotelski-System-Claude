import { createHash, randomUUID } from 'node:crypto';
import type { PaymentResult } from '@hotel/hub-protocol';
import { DB, type Db } from '../src/db/tokens';
import { FolioService } from '../src/folio/folio.service';
import { HubInboundRegistry } from '../src/hub-link/hub-inbound.registry';
import { NOW, startFrontDesk, type FrontDesk } from './front-desk';

const MODULES = ['hotel.core', 'hotel.folio', 'hotel.card_payments'];
const PUBLIC_BASE = 'http://hub-web.test:4211';

describe('card payment links (e2e)', () => {
  let fd: FrontDesk;
  let db: Db;
  let propertyId: string;
  let reservationId: string;
  let stayId: string;
  let version: number;

  beforeAll(async () => {
    fd = await startFrontDesk();
    db = fd.app.get(DB);
  });
  afterAll(async () => {
    await fd?.close();
  });

  async function setUp(modules = MODULES) {
    await fd.reset({ modules });
    propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
    await fd.sql(
      `INSERT INTO hub_link (property_id, hub_url, public_base_url, credential_enc, tenant_slug) VALUES ($1, 'http://hub.test:4210', $2, 'sealed', 'demo-hotel')`,
      [propertyId, PUBLIC_BASE],
    );
    const t = await fd.pricedType('DBL', 2);
    // Two nights at 10.000,00 RSD: the guest owes 2_000_000.
    ({ reservationId, stayId, version } = await fd.bookStay(t, '2026-11-10', '2026-11-12'));
  }

  beforeEach(() => setUp());

  const create = (body: object = {}, cookie = fd.receptionist) =>
    fd.post(`/reservations/${reservationId}/card-link`, { key: `k-${randomUUID()}`, expiresInHours: 48, ...body }, cookie);
  const links = () => fd.sql<{ id: string; status: string; amount_minor: string; payment_id: string | null; problem: string | null; token_hash: string }>(`SELECT * FROM card_link ORDER BY created_at`);
  const payments = () => fd.sql<{ id: string; method: string; amount_minor: string; idempotency_key: string; reference: string | null }>(`SELECT * FROM payment`);

  /** payment.result through the installation's own handler, as the hub link calls it (each its own message id). */
  async function result(linkId: string, status: PaymentResult['payload']['status'], amountMinor = 2_000_000): Promise<void> {
    const msg: PaymentResult = {
      id: randomUUID(),
      type: 'payment.result',
      at: NOW.toISOString(),
      payload: { linkId, status, amountMinor, providerRef: status === 'paid' ? 'mock-7f3a' : null, at: NOW.toISOString() },
    };
    const handler = fd.app.get(HubInboundRegistry).get('payment.result');
    if (!handler) throw new Error('no payment.result handler is registered');
    await db.transaction((tx) => handler(tx, propertyId, msg));
  }

  describe('creating a link', () => {
    it("the guest's amount due, the token only in the guest's mail, the hub gets its sha256", async () => {
      const res = await create();
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ stayId, status: 'pending', amountMinor: 2_000_000, paymentId: null, problem: null });
      expect(Date.parse(res.body.expiresAt) - NOW.getTime()).toBe(48 * 3_600_000);

      const [mail] = await fd.sql<{ recipient: string; reservation_id: string; payload: { url: string; amountMinor: number; reservationNumber: string } }>(
        `SELECT recipient, reservation_id, payload FROM outbox_message WHERE template = 'card_link'`,
      );
      expect([mail.recipient, mail.reservation_id, mail.payload.amountMinor]).toEqual(['petar@example.com', reservationId, 2_000_000]);
      const url = new URL(mail.payload.url);
      expect(`${url.origin}${url.pathname.replace(/[^/]+$/, '')}`).toBe(`${PUBLIC_BASE}/placanje/`);
      const token = url.pathname.split('/').pop()!;
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const tokenHash = createHash('sha256').update(token).digest('hex');

      const [sent] = await fd.sql<{ stream: string; payload: Record<string, unknown> }>(`SELECT stream, payload FROM hub_outbox WHERE type = 'card_link.create'`);
      expect(sent.stream).toBe(`card_link:${res.body.id}`);
      expect(sent.payload).toEqual({
        linkId: res.body.id,
        tokenHash,
        reservationNumber: mail.payload.reservationNumber,
        amountMinor: 2_000_000,
        currency: 'RSD',
        expiresAt: res.body.expiresAt,
        language: 'sr',
      });
      expect((await links())[0].token_hash).toBe(tokenHash);
      // The token itself is nowhere but the mail: not in the link, the hub message or the audit log.
      const [{ hits }] = await fd.sql<{ hits: number }>(
        `SELECT (SELECT count(*) FROM hub_outbox WHERE payload::text LIKE $1) + (SELECT count(*) FROM audit_log WHERE coalesce(after::text, '') LIKE $1)
                + (SELECT count(*) FROM card_link WHERE token_hash LIKE $1) AS hits`,
        [`%${token}%`],
      );
      expect(Number(hits)).toBe(0);
    });

    it('a smaller amount is taken; more than owed, 0 or negative is 422; the same key again is 200 with the same link', async () => {
      for (const amountMinor of [0, -100, 1.5, 2_000_001]) {
        const bad = await create({ amountMinor });
        expect([bad.status, bad.body.code, bad.body.details?.field]).toEqual([422, 'validation_failed', 'amountMinor']);
      }
      expect((await create({ expiresInHours: 0 })).body.details?.field).toBe('expiresInHours');
      expect(await links()).toHaveLength(0);

      const key = `k-${randomUUID()}`;
      const first = await create({ key, amountMinor: 500_000 });
      expect([first.status, first.body.amountMinor]).toEqual([201, 500_000]);
      const again = await create({ key, amountMinor: 500_000 });
      expect([again.status, again.body.id]).toEqual([200, first.body.id]);
      expect((await create({ key, amountMinor: 600_000 })).body.code).toBe('idempotency_key_reused');
      expect(await links()).toHaveLength(1);
    });

    it('one pending link per reservation: a second is 409 card_link_pending; after a failure a new one is allowed', async () => {
      const first = await create();
      const second = await create();
      expect([second.status, second.body.code]).toEqual([409, 'card_link_pending']);
      await result(first.body.id, 'failed');
      expect((await create()).status).toBe(201);
    });

    it('a card link is real money: none in training mode, and no training mode beside a pending link (proforma-and-test-mode.md)', async () => {
      const training = (enabled: boolean) => fd.put('/settings/training-mode', { enabled }, fd.owner);
      expect((await training(true)).status).toBe(200);
      // Mutation: drop the trainingMode check in CardLinksService.createIn -> the link is 201 and this fails.
      const refused = await create();
      expect([refused.status, refused.body.code]).toEqual([409, 'card_link_in_training']);
      expect(await links()).toHaveLength(0);

      expect((await training(false)).status).toBe(200);
      const link = (await create()).body;
      // Mutation: drop the pending card link check in TrainingModeService.update -> training mode goes on (200) and this fails.
      const blocked = await training(true);
      expect([blocked.status, blocked.body.code]).toEqual([409, 'card_link_in_training']);
      expect((await fd.get('/settings/training-mode')).body.trainingMode).toBe(false);

      // Even if the guest pays it while the flag is on, the card payment is real, never a training one.
      await fd.sql(`UPDATE property_settings SET training_mode = true`);
      await result(link.id, 'paid');
      expect((await fd.sql<{ receipt_kind: string | null }>(`SELECT receipt_kind FROM payment`)).map((p) => p.receipt_kind)).toEqual([null]);
    });

    it('card-link bez modula: 403 module_not_licensed; housekeeping 403; no hub pairing 409', async () => {
      expect((await create({}, fd.housekeeping)).status).toBe(403);
      await setUp(['hotel.core', 'hotel.folio']);
      const res = await create();
      expect([res.status, res.body.code]).toEqual([403, 'module_not_licensed']);
      expect((await fd.get(`/reservations/${reservationId}/card-links`)).status).toBe(403);

      await setUp();
      await fd.sql(`DELETE FROM hub_link`);
      const unpaired = await create();
      expect([unpaired.status, unpaired.body.code]).toEqual([409, 'hub_not_paired']);
    });
  });

  describe('payment.result', () => {
    it('payment.result dvaput (two message ids): one card_link payment on the folio, the link paid', async () => {
      const link = (await create()).body;
      await result(link.id, 'paid');
      await expect(result(link.id, 'paid')).resolves.toBeUndefined();
      const paid = await payments();
      expect(paid).toHaveLength(1);
      // The replay by the link id answers with the first payment (a UNIQUE violation would throw here instead).
      const again = await db.transaction((tx) =>
        fd.app.get(FolioService).payFromHub(tx, propertyId, stayId, { key: link.id, amountMinor: 2_000_000, reference: 'mock-7f3a' }),
      );
      expect(again).toBe(paid[0].id);
      expect(await payments()).toHaveLength(1);
      expect(paid[0]).toMatchObject({ method: 'card_link', amount_minor: '2000000', idempotency_key: link.id, reference: 'mock-7f3a' });
      expect(await links()).toEqual([expect.objectContaining({ status: 'paid', payment_id: paid[0].id, problem: null })]);
      const folio = await fd.get(`/stays/${stayId}/folio`);
      expect([folio.body.paymentsMinor, folio.body.balanceMinor]).toEqual([2_000_000, -2_000_000]);
      const list = await fd.get(`/reservations/${reservationId}/card-links`);
      expect(list.body).toEqual([expect.objectContaining({ id: link.id, status: 'paid', paymentId: paid[0].id, problem: null })]);
    });

    it('paid za otkazanu rezervaciju: the payment is recorded and the front desk sees reservation_cancelled (no automatic refund)', async () => {
      const link = (await create()).body;
      expect((await fd.post(`/reservations/${reservationId}/cancel`, { version })).status).toBe(200);
      await result(link.id, 'paid');
      expect(await payments()).toEqual([expect.objectContaining({ method: 'card_link', amount_minor: '2000000' })]);
      const [row] = await links();
      expect([row.status, row.problem]).toEqual(['paid', 'reservation_cancelled']);
      expect(await fd.sql(`SELECT 1 FROM payment WHERE amount_minor < 0`)).toHaveLength(0);
      // And no new link for a cancelled reservation.
      expect((await create()).body.code).toBe('reservation_not_active');
    });

    it('paid on a closed folio: nothing posted, the link is paid with folio_closed, and the handler does not throw', async () => {
      const link = (await create()).body;
      expect((await fd.post(`/stays/${stayId}/folio/payments`, { key: `k-${randomUUID()}`, method: 'cash', amountMinor: 1 })).status).toBe(201);
      await fd.sql(`UPDATE folio SET status = 'closed', closed_at = now() WHERE stay_id = $1`, [stayId]);
      await result(link.id, 'paid');
      expect(await fd.sql(`SELECT 1 FROM payment WHERE method = 'card_link'`)).toHaveLength(0);
      expect((await links()).map((l) => [l.status, l.problem, l.payment_id])).toEqual([['paid', 'folio_closed', null]]);
    });

    it('paid with an amount other than the link: nothing posted, the link is paid with amount_mismatch; a posted link keeps its payment (A-I1)', async () => {
      const link = (await create()).body;
      await result(link.id, 'paid', 1_999_999);
      expect(await payments()).toHaveLength(0);
      expect((await links()).map((l) => [l.status, l.problem, l.payment_id])).toEqual([['paid', 'amount_mismatch', null]]);
      const list = await fd.get(`/reservations/${reservationId}/card-links`);
      expect(list.body).toEqual([expect.objectContaining({ id: link.id, status: 'paid', paymentId: null, problem: 'amount_mismatch' })]);
      const [audit] = await fd.sql<{ after: Record<string, unknown> }>(`SELECT after FROM audit_log WHERE action = 'card_link.paid' AND entity_id = $1`, [link.id]);
      expect(audit.after).toMatchObject({ status: 'paid', problem: 'amount_mismatch', reportedMinor: 1_999_999, paymentId: null });

      // Control on a fresh reservation: the right amount is posted; a later mismatching report leaves it as it was.
      await setUp();
      const ok = (await create()).body;
      await result(ok.id, 'paid');
      await result(ok.id, 'paid', 5);
      const paid = await payments();
      expect(paid).toEqual([expect.objectContaining({ method: 'card_link', amount_minor: '2000000' })]);
      expect((await links()).map((l) => [l.status, l.problem, l.payment_id])).toEqual([['paid', null, paid[0].id]]);
    });

    it('failed and expired change only the status; a late failed after paid changes nothing; an unknown link is skipped', async () => {
      const link = (await create()).body;
      await result(link.id, 'expired');
      expect((await links())[0].status).toBe('expired');
      await result(randomUUID(), 'paid');
      expect(await payments()).toHaveLength(0);

      const next = (await create()).body;
      await result(next.id, 'paid');
      await result(next.id, 'failed');
      // Both were made at the frozen NOW, so compare without order.
      expect((await links()).map((l) => l.status).sort()).toEqual(['expired', 'paid']);
    });
  });
});
