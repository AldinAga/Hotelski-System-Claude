import { randomUUID } from 'node:crypto';
import type { PaymentResult } from '@hotel/hub-protocol';
import { DB, type Db } from '../src/db/tokens';
import { HubInboundRegistry } from '../src/hub-link/hub-inbound.registry';
import { NOW, startFrontDesk, type FrontDesk } from './front-desk';

// A card link fixes its amount when it is issued (the hub compares the amount it reports with the link's), so a
// change of the stay's dates must not leave a pending link on the old amount: after a shortening the guest would
// overpay, after an extension the link would not cover the stay. change-dates voids the pending link of the
// reservation in its own transaction (status expired, audit card_link.expired); a paid link is never touched.
//
// Mutations that make these tests fail (each verified by reading the failing assertion, not by a green run):
//  - remove the card_link UPDATE in StayDatesService.change: "voids" and "frees the slot" fail (status stays pending,
//    the new link is 409 card_link_pending);
//  - drop `AND status = 'pending'` from it: "a paid link" fails (the paid link becomes expired);
//  - drop `AND reservation_id = ...` from it: "another reservation's link" fails;
// card_link.cancel (reasoned from the assertions, not yet run):
//  - remove the card_link.cancel enqueue (or send it on another stream): the %s cases fail on the outbox row;
//  - enqueue it outside the voided rows (e.g. for every link of the reservation): "a paid link" fails.

const MODULES = ['hotel.core', 'hotel.folio', 'hotel.card_payments'];

describe('change-dates and the pending card link (e2e)', () => {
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
    const t = await fd.pricedType('DBL', 2); // a night costs 1_000_000
    target = { typeId: t.typeId, planId: t.planId, unitId: t.unitIds[0] };
    second = { typeId: t.typeId, planId: t.planId, unitId: t.unitIds[1] };
  });

  const link = (reservationId: string) =>
    fd.post(`/reservations/${reservationId}/card-link`, { key: `k-${randomUUID()}`, expiresInHours: 48 });
  const change = (stayId: string, body: object) => fd.post(`/stays/${stayId}/change-dates`, body);
  const links = () =>
    fd.sql<{ id: string; reservation_id: string; status: string; amount_minor: string; decided_at: string | null; payment_id: string | null }>(
      `SELECT id, reservation_id, status, amount_minor, decided_at, payment_id FROM card_link ORDER BY created_at`,
    );
  const outbox = (type: string) =>
    fd.sql<{ property_id: string; stream: string; payload: Record<string, unknown> }>(
      `SELECT property_id, stream, payload FROM hub_outbox WHERE type = $1 ORDER BY created_at`,
      [type],
    );
  const voidAudits = () =>
    fd.sql<{ entity_id: string; before: Record<string, unknown>; after: Record<string, unknown>; actor_user_id: string | null }>(
      `SELECT entity_id, before, after, actor_user_id FROM audit_log WHERE action = 'card_link.expired' ORDER BY at, id`,
    );

  /** payment.result `paid` through the installation's own handler, as the hub link calls it (its own transaction). */
  function deliver(linkId: string, amountMinor: number): Promise<void> {
    const msg: PaymentResult = {
      id: randomUUID(),
      type: 'payment.result',
      at: NOW.toISOString(),
      payload: { linkId, status: 'paid', amountMinor, providerRef: 'mock-7f3a', at: NOW.toISOString() },
    };
    const handler = fd.app.get(HubInboundRegistry).get('payment.result');
    if (!handler) throw new Error('no payment.result handler is registered');
    return fd.app.get<Db>(DB).transaction((tx) => handler(tx, propertyId, msg));
  }
  const payments = () => fd.sql<{ id: string; method: string; amount_minor: string }>(`SELECT id, method, amount_minor FROM payment`);

  it.each([
    ['extension', '2026-11-10', '2026-11-12', '2026-11-14', 2_000_000, 4_000_000],
    ['shortening', '2026-11-10', '2026-11-13', '2026-11-11', 3_000_000, 1_000_000],
  ])(
    'a %s voids the open link in the same transaction (audit, no stale amount) and frees the slot for a link with the new amount',
    async (_name, arrival, departure, newDeparture, oldDue, newDue) => {
      const b = await fd.bookStay(target, arrival, departure);
      const open = await link(b.reservationId);
      expect([open.status, open.body.amountMinor]).toEqual([201, oldDue]);

      const res = await change(b.stayId, { arrival, departure: newDeparture, version: b.version });
      expect(res.status).toBe(200);

      // voids: the link is expired with a decision time, read from the table.
      const [row] = await links();
      expect([row.id, row.status, row.amount_minor, row.payment_id]).toEqual([open.body.id, 'expired', String(oldDue), null]);
      expect(row.decided_at).not.toBeNull();
      const audits = await voidAudits();
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        entity_id: open.body.id,
        before: { status: 'pending' },
        after: { status: 'expired', reason: 'stay_dates_changed' },
      });
      expect(audits[0].actor_user_id).not.toBeNull();

      // The hub hears it in the same transaction, on the link's own stream (after its card_link.create).
      expect(await outbox('card_link.cancel')).toEqual([
        { property_id: propertyId, stream: `card_link:${open.body.id}`, payload: { linkId: open.body.id, reason: 'stay_dates_changed' } },
      ]);

      // frees the slot: a new link is allowed and carries the amount owed after the change.
      const fresh = await link(b.reservationId);
      expect([fresh.status, fresh.body.amountMinor]).toEqual([201, newDue]);
      expect((await links()).map((l) => l.status)).toEqual(['expired', 'pending']);
    },
  );

  it('a paid link stays as it was: still paid with its payment, not expired, no void audit', async () => {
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
    const [paid] = await links();
    expect([paid.status, paid.amount_minor]).toEqual(['paid', '2000000']);
    expect(paid.payment_id).not.toBeNull();

    const res = await change(b.stayId, { arrival: '2026-11-10', departure: '2026-11-11', version: b.version });
    expect(res.status).toBe(200);
    expect(await links()).toEqual([paid]);
    expect(await voidAudits()).toHaveLength(0);
    // Nothing for the hub to withdraw; the create row proves the outbox is the one this link wrote to.
    expect((await outbox('card_link.create')).map((r) => r.payload.linkId)).toEqual([open.body.id]);
    expect(await outbox('card_link.cancel')).toEqual([]);
  });

  // The hub cannot withdraw a link, so the guest can still pay a voided one (also after a later card_link.cancel, with
  // the payment already in flight). The money is posted, never dropped, and the front desk sees why the amount may be off.
  // Mutation: in CardLinksService.onResult drop the `link_voided` branch of `problem` and problem stays null.
  it('a payment on a voided link is posted (not lost) and flagged link_voided for the front desk', async () => {
    const b = await fd.bookStay(target, '2026-11-10', '2026-11-12');
    const open = await link(b.reservationId);
    expect((await change(b.stayId, { arrival: '2026-11-10', departure: '2026-11-11', version: b.version })).status).toBe(200);
    expect((await links())[0].status).toBe('expired');

    await deliver(open.body.id, 2_000_000); // the hub still charged the old amount

    const posted = await payments();
    expect(posted).toEqual([expect.objectContaining({ method: 'card_link', amount_minor: '2000000' })]);
    const [row] = await links();
    expect([row.status, row.payment_id]).toEqual(['paid', posted[0].id]);
    expect(await fd.sql(`SELECT problem FROM card_link WHERE id = $1`, [open.body.id])).toEqual([{ problem: 'link_voided' }]);
    const list = await fd.get(`/reservations/${b.reservationId}/card-links`);
    expect(list.body).toEqual([expect.objectContaining({ id: open.body.id, status: 'paid', problem: 'link_voided' })]);
  });

  // A link whose deadline has passed but whose status is still pending (the hub's expired has not arrived) can still be
  // paid late at the hub, so it is voided too, and the late payment is flagged.
  // Mutation: put `AND expires_at > now` back into the voiding UPDATE of StayDatesService.change: the link stays
  // pending, and the late payment is posted with problem null.
  it('a pending link past its deadline is voided by change-dates too, and its late payment is flagged link_voided', async () => {
    const b = await fd.bookStay(target, '2026-11-10', '2026-11-12');
    const open = await link(b.reservationId);
    await fd.sql(`UPDATE card_link SET expires_at = $2::timestamptz WHERE id = $1`, [open.body.id, new Date(NOW.getTime() - 3_600_000).toISOString()]);
    expect((await links())[0].status).toBe('pending');

    expect((await change(b.stayId, { arrival: '2026-11-10', departure: '2026-11-11', version: b.version })).status).toBe(200);
    expect((await links())[0].status).toBe('expired');
    expect(await voidAudits()).toHaveLength(1);

    await deliver(open.body.id, 2_000_000);
    expect(await payments()).toHaveLength(1);
    expect(await fd.sql(`SELECT status, problem FROM card_link WHERE id = $1`, [open.body.id])).toEqual([{ status: 'paid', problem: 'link_voided' }]);
  });

  // Lock order of everything that touches a reservation's card link: business day, reservation, card_link, folio.
  // change-dates and link issuing take the reservation before card_link, so payment.result must too; the other
  // way round they deadlock (Postgres aborts one of them).
  // Mutation: in CardLinksService.onResult lock the card_link row before the reservation (the old order) and the
  // NOWAIT probe below fails with 55P03 (the waiting payment.result already holds the link); the race test then
  // fails with "deadlock detected" whenever the two interleave.
  it('payment.result takes the reservation before the card_link row: while it waits for the reservation the link is not locked', async () => {
    const b = await fd.bookStay(target, '2026-11-10', '2026-11-12');
    const open = await link(b.reservationId);
    const pool = fd.ta.testDb.pool;
    const holder = await pool.connect();
    const probe = await pool.connect();
    let done: Promise<void> | null = null;
    try {
      await holder.query('BEGIN');
      const { rows: me } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await holder.query('SELECT 1 FROM reservation WHERE id = $1 FOR UPDATE', [b.reservationId]);
      done = deliver(open.body.id, 2_000_000);
      const deadline = Date.now() + 5_000;
      for (;;) {
        const [{ waiting }] = await fd.sql<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> $1`,
          [me[0].pid],
        );
        if (waiting >= 1) break;
        if (Date.now() > deadline) throw new Error('payment.result never waited for the reservation');
        await new Promise<void>((r) => setTimeout(r, 20));
      }
      await probe.query('BEGIN');
      let linkFree = true;
      try {
        await probe.query('SELECT 1 FROM card_link WHERE id = $1 FOR UPDATE NOWAIT', [open.body.id]);
      } catch (err) {
        if ((err as { code?: string }).code !== '55P03') throw err;
        linkFree = false;
      }
      await probe.query('ROLLBACK');
      expect(linkFree).toBe(true);
    } finally {
      await holder.query('COMMIT');
      holder.release();
      probe.release();
      await done;
    }
    expect(await payments()).toHaveLength(1);
  });

  it('change-dates and payment.result for the same link, started together: both finish, no deadlock, one payment', async () => {
    const b = await fd.bookStay(target, '2026-11-10', '2026-11-12');
    const open = await link(b.reservationId);
    const outcomes = await fd.raceUnderHeldDay<number | string>(2, () => [
      change(b.stayId, { arrival: '2026-11-10', departure: '2026-11-11', version: b.version }).then((r) => r.status),
      deliver(open.body.id, 2_000_000).then(
        () => 200,
        (err: unknown) => String(err),
      ),
    ]);
    expect(outcomes).toEqual([200, 200]);
    expect(await payments()).toHaveLength(1);
    const [row] = await links();
    expect(row.status).toBe('paid');
    // Either order is possible; the outcome of each is fixed: change first, the payment is flagged; payment first, it is not.
    const [{ problem }] = await fd.sql<{ problem: string | null }>(`SELECT problem FROM card_link WHERE id = $1`, [open.body.id]);
    expect(['link_voided', null]).toContain(problem);
  });

  // A link issued while a date change commits must carry the amount after the change. The reservation lock is held by
  // a transaction that shortens the stay (what change-dates does), the link request waits for it, the shortening
  // commits, and only then may the amount owed be summed. Expectations are constants, not read from the link.
  // Mutation: put the nights/paid sums back into the SELECT ... FOR UPDATE of createIn (one statement, one snapshot
  // from before the wait): the link then asks for 2_000_000 although 1_000_000 is owed.
  it('a link issued while a date change commits asks for the amount after the change, never the old one', async () => {
    const b = await fd.bookStay(target, '2026-11-10', '2026-11-12'); // 2 nights, 2_000_000
    const holder = await fd.ta.testDb.pool.connect();
    let issued: Promise<{ status: number; body: { amountMinor: number } }> | null = null;
    try {
      await holder.query('BEGIN');
      const { rows: me } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await holder.query('SELECT 1 FROM reservation WHERE id = $1 FOR UPDATE', [b.reservationId]);
      issued = Promise.resolve(link(b.reservationId)).then((r) => ({ status: r.status, body: r.body }));
      const deadline = Date.now() + 5_000;
      for (;;) {
        const [{ waiting }] = await fd.sql<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> $1`,
          [me[0].pid],
        );
        if (waiting >= 1) break;
        if (Date.now() > deadline) throw new Error('the link request never waited for the reservation');
        await new Promise<void>((r) => setTimeout(r, 20));
      }
      await holder.query(`DELETE FROM stay_night WHERE stay_id = $1 AND day = '2026-11-11'`, [b.stayId]);
    } finally {
      await holder.query('COMMIT');
      holder.release();
    }
    const res = await issued!;
    expect([res.status, res.body.amountMinor]).toEqual([201, 1_000_000]);
    expect((await links()).map((l) => [l.status, l.amount_minor])).toEqual([['pending', '1000000']]);
  });

  it("another reservation's open link is not touched", async () => {
    const mine = await fd.bookStay(target, '2026-11-10', '2026-11-12');
    const other = await fd.bookStay(second, '2026-11-10', '2026-11-12');
    const mineLink = await link(mine.reservationId);
    const otherLink = await link(other.reservationId);
    expect([mineLink.status, otherLink.status]).toEqual([201, 201]);

    const res = await change(mine.stayId, { arrival: '2026-11-10', departure: '2026-11-13', version: mine.version });
    expect(res.status).toBe(200);
    const byReservation = Object.fromEntries((await links()).map((l) => [l.reservation_id, l.status]));
    expect(byReservation).toEqual({ [mine.reservationId]: 'expired', [other.reservationId]: 'pending' });
    expect((await outbox('card_link.cancel')).map((r) => r.payload.linkId)).toEqual([mineLink.body.id]);
  });

  it("another property's stay is 404 and its pending link stays pending", async () => {
    await fd.withForeignProperty(async (f) => {
      const [foreignStay] = await fd.sql<{ id: string }>(`SELECT id FROM stay WHERE id = $1`, [f.stayId]);
      expect(foreignStay.id).toBe(f.stayId);
      await fd.sql(
        `INSERT INTO card_link (property_id, reservation_id, stay_id, amount_minor, token_hash, expires_at, idempotency_key, request_hash)
         VALUES ($1, $2, $3, 1554000, repeat('a', 64), $4::timestamptz, 'foreign-key', 'foreign-hash')`,
        [f.propertyId, f.reservationId, f.stayId, new Date(NOW.getTime() + 48 * 3_600_000).toISOString()],
      );
      try {
        const res = await change(f.stayId, { arrival: '2026-11-02', departure: '2026-11-06', version: f.version });
        expect([res.status, res.body.code]).toEqual([404, 'stay_not_found']);
        expect(await fd.sql(`SELECT status FROM card_link WHERE property_id = $1`, [f.propertyId])).toEqual([{ status: 'pending' }]);
      } finally {
        await fd.sql(`DELETE FROM card_link WHERE property_id = $1`, [f.propertyId]);
      }
    });
  });
});
