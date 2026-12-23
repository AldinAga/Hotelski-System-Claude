import { randomUUID } from 'node:crypto';
import type { CardLinkCancel, CardLinkCancelReason } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import type { AuditService } from '../common/audit.service';
import type { Tx } from '../db/tokens';
import type { HubOutbox } from '../hub-link/hub-outbox.service';

/**
 * Voids the pending card links of a reservation, in the caller's transaction, which already holds the reservation
 * row FOR UPDATE (lock order: reservation, then card_link). `stayIds` null: every link of the reservation; a list:
 * only links of those stays (a no-show voids only its own stay's link). Each becomes expired with an audit
 * card_link.expired and a card_link.cancel to the hub on the link's own stream. A paid link is never touched. A
 * payment the hub still takes (the guest was already at the provider) arrives as payment.result and is posted,
 * flagged link_voided.
 */
export async function voidPendingCardLinks(
  tx: Tx,
  deps: { audit: AuditService; hub: HubOutbox },
  v: {
    propertyId: string;
    reservationId: string;
    stayIds: string[] | null;
    actorUserId: string | null;
    reason: CardLinkCancelReason;
    now: string;
  },
): Promise<void> {
  if (v.stayIds !== null && v.stayIds.length === 0) return;
  const ofStays = v.stayIds === null ? sql`` : sql`AND stay_id IN (${sql.join(v.stayIds.map((id) => sql`${id}::uuid`), sql`, `)})`;
  const { rows: voided } = await tx.execute<{ id: string; stay_id: string; amount_minor: string }>(sql`
    UPDATE card_link SET status = 'expired', decided_at = ${v.now}::timestamptz
     WHERE property_id = ${v.propertyId} AND reservation_id = ${v.reservationId} AND status = 'pending' ${ofStays}
    RETURNING id, stay_id, amount_minor::text AS amount_minor`);
  for (const l of voided) {
    await deps.audit.record(tx, {
      propertyId: v.propertyId,
      actorUserId: v.actorUserId,
      action: 'card_link.expired',
      entity: 'card_link',
      entityId: l.id,
      before: { status: 'pending' },
      after: { status: 'expired', reason: v.reason, stayId: l.stay_id, amountMinor: Number(l.amount_minor) },
    });
    const cancel: CardLinkCancel = { id: randomUUID(), type: 'card_link.cancel', at: v.now, payload: { linkId: l.id, reason: v.reason } };
    await deps.hub.enqueue(tx, v.propertyId, cancel);
  }
}
