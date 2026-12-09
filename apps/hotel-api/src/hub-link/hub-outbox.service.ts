import { Injectable } from '@nestjs/common';
import { parseHotelToHub, type HotelToHub } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/tokens';

/**
 * Messages to the hub. enqueue writes in the caller's transaction, so a change
 * that rolls back sends nothing; HubLinkService sends what is committed, in
 * created_at order, again after every reconnect until the hub acks or nacks.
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
      INSERT INTO hub_outbox (id, property_id, type, payload)
      VALUES (${m.id}, ${propertyId}, ${m.type}, ${JSON.stringify(m.payload)}::jsonb)`);
  }
}
