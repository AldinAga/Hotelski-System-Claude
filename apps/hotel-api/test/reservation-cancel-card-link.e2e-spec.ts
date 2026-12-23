import { randomUUID } from 'node:crypto';
import type { PaymentResult } from '@hotel/hub-protocol';
import { DB, type Db } from '../src/db/tokens';
import { HubInboundRegistry } from '../src/hub-link/hub-inbound.registry';
import { NOW, startFrontDesk, type FrontDesk } from './front-desk';

// Cancelling a reservation voids its pending card links in the same transaction, as change-dates does: status
// expired, audit card_link.expired with reason reservation_cancelled, and card_link.cancel in the hub outbox on the
// link's own stream. A paid link is never touched; another property's link is unreachable.
//
// Mutations that should make these fail (reasoned, not yet run):
//  - no void in ReservationsService.cancel: "voids" fails (status stays pending, no outbox row, no audit);
//  - reason 'stay_dates_changed' instead of 'reservation_cancelled': "voids" fails on the outbox payload and the audit;
//  - drop `AND status = 'pending'`: "a paid link" fails (paid becomes expired, a cancel row appears);
//  - drop `AND reservation_id = ...`: "another reservation's link" fails.

const MODULES = ['hotel.core', 'hotel.folio', 'hotel.card_payments'];

describe('reservation cancel and its pending card links (e2e)', () => {
  let fd: FrontDesk;
  let propertyId: string;
  let target: { typeId: string; planId: string; unitId: string };
  let second: { typeId: string; planId: string; unitId: string };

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
    const t = await fd.pricedType('DBL', 2);
    target = { typeId: t.typeId, planId: t.planId, unitId: t.unitIds[0] };
    second = { typeId: t.typeId, planId: t.planId, unitId: t.unitIds[1] };
  });

  const link = (reservationId: string) => fd.post(`/reservations/${reservationId}/card-link`, { key: `k-${randomUUID()}`, expiresInHours: 48 });
  const versionOf = async (reservationId: string) => (await fd.sql<{ version: number }>(`SELECT version FROM reservation WHERE id = $1`, [reservationId]))[0].version;
  const cancel = async (reservationId: string) => fd.post(`/reservations/${reservationId}/cancel`, { version: await versionOf(reservationId) });
  const statusOf = async (id: string) => (await fd.sql<{ status: string }>(`SELECT status FROM card_link WHERE id = $1`, [id]))[0].status;
  const outbox = (type: string) =>
    fd.sql<{ property_id: string; stream: string; payload: Record<string, unknown> }>(
      `SELECT property_id, stream, payload FROM hub_outbox WHERE type = $1 ORDER BY created_at`,
      [type],
    );
  const voidAudits = () =>
    fd.sql<{ entity_id: string; before: Record<string, unknown>; after: Record<string, unknown>; actor_user_id: string | null }>(
      `SELECT entity_id, before, after, actor_user_id FROM audit_log WHERE action = 'card_link.expired' ORDER BY created_at`,
    );

  it('voids the pending link: expired with a decision time, audit with the reason, card_link.cancel on its stream', async () => {
    const b = await fd.bookStay(target, '2026-11-10', '2026-11-12');
    const open = await link(b.reservationId);
    expect(open.status).toBe(201);

    const res = await cancel(b.reservationId);
    expect([res.status, res.body.status]).toEqual([200, 'cancelled']);

    const [row] = await fd.sql<{ status: string; decided_at: string | null }>(`SELECT status, decided_at FROM card_link WHERE id = $1`, [open.body.id]);
    expect(row.status).toBe('expired');
    expect(row.decided_at).not.toBeNull();
    const audits = await voidAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entity_id: open.body.id, before: { status: 'pending' }, after: { status: 'expired', reason: 'reservation_cancelled' } });
    expect(audits[0].actor_user_id).not.toBeNull();
    expect(await outbox('card_link.cancel')).toEqual([
      { property_id: propertyId, stream: `card_link:${open.body.id}`, payload: { linkId: open.body.id, reason: 'reservation_cancelled' } },
    ]);
  });

  it('a paid link stays paid: no void audit, no card_link.cancel (the create row proves the outbox is written)', async () => {
    const b = await fd.bookStay(target, '2026-11-10', '2026-11-12');
    const open = await link(b.reservationId);
    const msg: PaymentResult = {
      id: randomUUID(),
      type: 'payment.result',
      at: NOW.toISOString(),
      payload: { linkId: open.body.id, status: 'paid', amountMinor: 2_000_000, providerRef: 'mock-7f3a', at: NOW.toISOString() },
    };
    const handler = fd.app.get(HubInboundRegistry).get('payment.result');
    if (!handler) throw new Error('no payment.result handler is registered');
    await fd.app.get<Db>(DB).transaction((tx) => handler(tx, propertyId, msg));
    expect(await statusOf(open.body.id)).toBe('paid');

    const res = await cancel(b.reservationId);
    expect(res.status).toBe(200);
    expect(await statusOf(open.body.id)).toBe('paid');
    expect(await voidAudits()).toHaveLength(0);
    expect((await outbox('card_link.create')).map((r) => r.payload.linkId)).toEqual([open.body.id]);
    expect(await outbox('card_link.cancel')).toEqual([]);
  });

  it("another reservation's open link is not touched", async () => {
    const mine = await fd.bookStay(target, '2026-11-10', '2026-11-12');
    const other = await fd.bookStay(second, '2026-11-10', '2026-11-12');
    const mineLink = await link(mine.reservationId);
    const otherLink = await link(other.reservationId);
    expect([mineLink.status, otherLink.status]).toEqual([201, 201]);

    expect((await cancel(mine.reservationId)).status).toBe(200);
    expect([await statusOf(mineLink.body.id), await statusOf(otherLink.body.id)]).toEqual(['expired', 'pending']);
    expect((await outbox('card_link.cancel')).map((r) => r.payload.linkId)).toEqual([mineLink.body.id]);
  });

  it("another property's reservation is 404 and its pending link stays pending, with nothing for the hub", async () => {
    await fd.withForeignProperty(async (f) => {
      await fd.sql(
        `INSERT INTO card_link (property_id, reservation_id, stay_id, amount_minor, token_hash, expires_at, idempotency_key, request_hash)
         VALUES ($1, $2, $3, 1554000, repeat('b', 64), $4::timestamptz, 'foreign-key', 'foreign-hash')`,
        [f.propertyId, f.reservationId, f.stayId, new Date(NOW.getTime() + 48 * 3_600_000).toISOString()],
      );
      try {
        const res = await fd.post(`/reservations/${f.reservationId}/cancel`, { version: f.version });
        expect([res.status, res.body.code]).toEqual([404, 'reservation_not_found']);
        expect(await fd.sql(`SELECT status FROM card_link WHERE property_id = $1`, [f.propertyId])).toEqual([{ status: 'pending' }]);
        expect(await outbox('card_link.cancel')).toEqual([]);
      } finally {
        await fd.sql(`DELETE FROM card_link WHERE property_id = $1`, [f.propertyId]);
      }
    });
  });
});
