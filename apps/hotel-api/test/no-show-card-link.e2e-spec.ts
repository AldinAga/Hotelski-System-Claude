import { randomUUID } from 'node:crypto';
import type { PaymentResult } from '@hotel/hub-protocol';
import { DB, type Db } from '../src/db/tokens';
import { HubInboundRegistry } from '../src/hub-link/hub-inbound.registry';
import { DEFAULT_HOLDER, NOW, startFrontDesk, type FrontDesk } from './front-desk';

// A no-show at the close of the business day voids the pending card links of the no-show stays, in the close's own
// transaction (shared voidPendingCardLinks, as reservation cancel and change-dates): status expired, audit
// card_link.expired with reason no_show, card_link.cancel in the hub outbox on the link's stream. Only links of the
// no-show stay: a link of another stay of the same reservation still serves a guest who may come. A paid link is
// never touched; a payment the hub still takes afterwards is posted, flagged link_voided.
//
// Mutations that should make these fail (reasoned, not yet run):
//  - no void in NightAuditService.markNoShows: "voids" fails (link stays pending, no outbox row, no audit);
//  - reason other than 'no_show': "voids" fails on the outbox payload and the audit;
//  - void by reservation instead of by the no-show stays: "another stay" fails (the later stay's link is expired);
//  - drop `AND status = 'pending'` in voidPendingCardLinks: "a paid link" fails;
//  - drop the link_voided branch in CardLinksService.onResult: "a payment in flight" fails (problem null).

const MODULES = ['hotel.core', 'hotel.folio', 'hotel.card_payments'];

describe('no-show at the close of the day and the pending card links (e2e)', () => {
  let fd: FrontDesk;
  let propertyId: string;
  let target: { typeId: string; planId: string };

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd?.close());

  beforeEach(async () => {
    await fd.reset({ modules: MODULES });
    propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
    await fd.sql(
      `INSERT INTO hub_link (property_id, hub_url, public_base_url, credential_enc, tenant_slug) VALUES ($1, 'http://hub.test:4210', 'http://hub-web.test:4211', 'sealed', 'demo-hotel')`,
      [propertyId],
    );
    const t = await fd.pricedType('DBL', 3); // a night costs 1_000_000
    target = { typeId: t.typeId, planId: t.planId };
  });

  const link = (reservationId: string, stayId?: string) =>
    fd.post(`/reservations/${reservationId}/card-link`, { key: `k-${randomUUID()}`, expiresInHours: 48, ...(stayId ? { stayId } : {}) });
  const closeDay = () => fd.post('/business-day/close', { day: '2026-11-02' }, fd.manager);
  const statusOf = async (id: string) => (await fd.sql<{ status: string }>(`SELECT status FROM card_link WHERE id = $1`, [id]))[0].status;
  const outbox = (type: string) =>
    fd.sql<{ property_id: string; stream: string; payload: Record<string, unknown> }>(
      `SELECT property_id, stream, payload FROM hub_outbox WHERE type = $1 ORDER BY created_at`,
      [type],
    );
  const voidAudits = () =>
    fd.sql<{ entity_id: string; before: Record<string, unknown>; after: Record<string, unknown> }>(
      `SELECT entity_id, before, after FROM audit_log WHERE action = 'card_link.expired' ORDER BY created_at`,
    );
  async function paid(linkId: string, amountMinor: number): Promise<void> {
    const msg: PaymentResult = {
      id: randomUUID(),
      type: 'payment.result',
      at: NOW.toISOString(),
      payload: { linkId, status: 'paid', amountMinor, providerRef: 'mock-ns1', at: NOW.toISOString() },
    };
    const handler = fd.app.get(HubInboundRegistry).get('payment.result');
    if (!handler) throw new Error('no payment.result handler is registered');
    await fd.app.get<Db>(DB).transaction((tx) => handler(tx, propertyId, msg));
  }

  it('voids the pending link of the no-show stay: expired, audit no_show, card_link.cancel on its stream', async () => {
    const b = await fd.bookStay(target, '2026-11-02', '2026-11-04');
    const open = await link(b.reservationId);
    expect(open.status).toBe(201);

    const closed = await closeDay();
    expect(closed.status).toBe(200);
    expect(closed.body.report.noShows).toEqual([expect.objectContaining({ stayId: b.stayId })]);

    const [row] = await fd.sql<{ status: string; decided_at: string | null }>(`SELECT status, decided_at FROM card_link WHERE id = $1`, [open.body.id]);
    expect(row.status).toBe('expired');
    expect(row.decided_at).not.toBeNull();
    const audits = await voidAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entity_id: open.body.id, before: { status: 'pending' }, after: { status: 'expired', reason: 'no_show', stayId: b.stayId } });
    expect(await outbox('card_link.cancel')).toEqual([
      { property_id: propertyId, stream: `card_link:${open.body.id}`, payload: { linkId: open.body.id, reason: 'no_show' } },
    ]);
  });

  it('a payment in flight after the void is posted and flagged link_voided', async () => {
    const b = await fd.bookStay(target, '2026-11-02', '2026-11-04');
    const open = await link(b.reservationId);
    expect((await closeDay()).status).toBe(200);
    expect(await statusOf(open.body.id)).toBe('expired');

    await paid(open.body.id, open.body.amountMinor);
    expect(await fd.sql(`SELECT status, problem FROM card_link WHERE id = $1`, [open.body.id])).toEqual([{ status: 'paid', problem: 'link_voided' }]);
    expect(await fd.sql(`SELECT amount_minor FROM payment WHERE method = 'card_link'`)).toEqual([{ amount_minor: String(open.body.amountMinor) }]);
  });

  it('a paid link stays paid: no void audit, no card_link.cancel (the create row proves the outbox is written)', async () => {
    const b = await fd.bookStay(target, '2026-11-02', '2026-11-04');
    const open = await link(b.reservationId);
    await paid(open.body.id, open.body.amountMinor);
    expect(await statusOf(open.body.id)).toBe('paid');

    expect((await closeDay()).status).toBe(200);
    expect(await statusOf(open.body.id)).toBe('paid');
    expect(await voidAudits()).toHaveLength(0);
    expect((await outbox('card_link.create')).map((r) => r.payload.linkId)).toEqual([open.body.id]);
    expect(await outbox('card_link.cancel')).toEqual([]);
  });

  it("another reservation's link and the link of another stay of the same reservation stay pending", async () => {
    // Positive control in the same close: a no-show stay with its own pending link is voided.
    const gone = await fd.bookStay(target, '2026-11-02', '2026-11-03');
    const goneLink = await link(gone.reservationId);
    const later = await fd.bookStay(target, '2026-11-05', '2026-11-06');
    const laterLink = await link(later.reservationId);

    // One reservation, two stays: the first one no-shows, the link is on the second one (later arrival).
    const two = await fd.post('/reservations', {
      source: 'front_desk',
      holder: DEFAULT_HOLDER,
      stays: [
        { unitTypeId: target.typeId, arrival: '2026-11-02', departure: '2026-11-03', adults: 2, children: 0, ratePlanId: target.planId },
        { unitTypeId: target.typeId, arrival: '2026-11-06', departure: '2026-11-07', adults: 2, children: 0, ratePlanId: target.planId },
      ],
    });
    expect(two.status).toBe(201);
    const stays = await fd.sql<{ id: string; arrival: string }>(
      `SELECT id, arrival::text AS arrival FROM stay WHERE reservation_id = $1 ORDER BY arrival`,
      [two.body.reservationId],
    );
    const otherStayLink = await link(two.body.reservationId, stays[1].id);
    expect([goneLink.status, laterLink.status, otherStayLink.status]).toEqual([201, 201, 201]);

    const closed = await closeDay();
    expect(closed.status).toBe(200);
    expect(closed.body.report.noShows.map((n: { stayId: string }) => n.stayId).sort()).toEqual([gone.stayId, stays[0].id].sort());

    expect([await statusOf(goneLink.body.id), await statusOf(laterLink.body.id), await statusOf(otherStayLink.body.id)]).toEqual([
      'expired',
      'pending',
      'pending',
    ]);
    expect((await outbox('card_link.cancel')).map((r) => r.payload.linkId)).toEqual([goneLink.body.id]);
  });

  it("another property's expected stay of the same day keeps its pending link; nothing for the hub from it", async () => {
    const mine = await fd.bookStay(target, '2026-11-02', '2026-11-03');
    const mineLink = await link(mine.reservationId);
    await fd.withForeignProperty(async (f) => {
      await fd.sql(`UPDATE stay SET status = 'expected' WHERE id = $1`, [f.stayId]);
      const [{ id: foreignLink }] = await fd.sql<{ id: string }>(
        `INSERT INTO card_link (property_id, reservation_id, stay_id, amount_minor, token_hash, expires_at, idempotency_key, request_hash)
         VALUES ($1, $2, $3, 1554000, repeat('c', 64), $4::timestamptz, 'foreign-key', 'foreign-hash') RETURNING id`,
        [f.propertyId, f.reservationId, f.stayId, new Date(NOW.getTime() + 48 * 3_600_000).toISOString()],
      );
      try {
        expect((await closeDay()).status).toBe(200);
        expect([await statusOf(mineLink.body.id), await statusOf(foreignLink)]).toEqual(['expired', 'pending']);
        expect(await fd.sql(`SELECT status FROM stay WHERE id = $1`, [f.stayId])).toEqual([{ status: 'expected' }]);
        expect((await outbox('card_link.cancel')).map((r) => r.payload.linkId)).toEqual([mineLink.body.id]);
      } finally {
        await fd.sql(`DELETE FROM card_link WHERE property_id = $1`, [f.propertyId]);
      }
    });
  });
});
