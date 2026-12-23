import { Injectable } from '@nestjs/common';
import { parseHotelToHub, type HotelToHub } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/tokens';

/**
 * The stream of a message (docs/contracts/hub-protocol.md, "Redosled"): ARI,
 * settings, the site, and one stream per request, payment link and portal. The
 * next message of a stream is sent only after the previous one has its ack or nack.
 */
export function streamOf(msg: HotelToHub): string {
  switch (msg.type) {
    case 'ari.delta':
      return 'ari';
    case 'settings.public':
      return 'settings';
    case 'site.publish':
    case 'site.rollback':
      return 'site';
    case 'request.outcome':
      return `request:${msg.payload.requestId}`;
    case 'card_link.create':
    case 'card_link.cancel':
      return `card_link:${msg.payload.linkId}`;
    case 'portal.invite':
    case 'portal.revoke':
      return `portal:${msg.payload.portalId}`;
  }
}

/**
 * Messages to the hub. enqueue writes in the caller's transaction, so a change
 * that rolls back sends nothing; HubLinkService sends what is committed, the
 * oldest unanswered message of each stream at a time, again after every
 * reconnect until the hub acks or nacks it.
 */
@Injectable()
export class HubOutbox {
  /**
   * Keeps msg.id (the hub dedupes on it). The `at` the hub receives is the
   * moment of this call (created_at), not msg.at. A message the protocol
   * refuses is a bug of the caller: it throws here and fails the change.
   */
  async enqueue(tx: Tx, propertyId: string, msg: HotelToHub): Promise<void> {
    const m = parseHotelToHub(msg);
    await tx.execute(sql`
      INSERT INTO hub_outbox (id, property_id, type, stream, payload)
      VALUES (${m.id}, ${propertyId}, ${m.type}, ${streamOf(m)}, ${JSON.stringify(m.payload)}::jsonb)`);
  }
}
