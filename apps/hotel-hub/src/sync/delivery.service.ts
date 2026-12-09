import { Inject, Injectable } from '@nestjs/common';
import type { HubToHotel } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import { DB, type Db, type Tx } from '../db/tokens';

// Hub -> installation messages. A message is written in the caller's
// transaction and sent by SyncGateway when the installation connects and every
// 30 s until it acks (or nacks). The hub never opens a connection itself.

@Injectable()
export class DeliveryService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async enqueue(tx: Tx, tenantId: string, msg: HubToHotel): Promise<void> {
    await tx.execute(sql`
      INSERT INTO delivery (id, tenant_id, type, payload)
      VALUES (${msg.id}, ${tenantId}, ${msg.type}, ${JSON.stringify(msg)}::jsonb)`);
  }

  /** The tenant's messages still waiting for an answer, oldest first. */
  async pending(tenantId: string): Promise<HubToHotel[]> {
    const { rows } = await this.db.execute<{ payload: HubToHotel }>(sql`
      SELECT payload FROM delivery
      WHERE ${tenantId}::text IS NOT NULL AND acked_at IS NULL AND failed_at IS NULL
      ORDER BY created_at, id`);
    return rows.map((r) => r.payload);
  }

  /** The installation of `tenantId` acked message `id`; an id of another tenant changes nothing. */
  async ack(tenantId: string, id: string): Promise<void> {
    await this.db.execute(sql`UPDATE delivery SET acked_at = now() WHERE tenant_id = ${tenantId} AND id = ${id} AND acked_at IS NULL`);
  }

  /** A nack is final: the message is not sent again and the reason is kept. */
  async nack(tenantId: string, id: string, code: string, field: string): Promise<void> {
    await this.db.execute(sql`
      UPDATE delivery SET failed_at = now(), last_error = ${`${code}: ${field}`.slice(0, 300)}
      WHERE tenant_id = ${tenantId} AND id = ${id} AND acked_at IS NULL AND failed_at IS NULL`);
  }

  /** Empties the content of an answered message (personal data, e.g. online check-in, Task 15). Returns whether it did. */
  async purge(tx: Tx, tenantId: string, id: string): Promise<boolean> {
    const { rows } = await tx.execute(sql`
      UPDATE delivery SET payload = '{}'::jsonb
      WHERE tenant_id = ${tenantId} AND id = ${id} AND (acked_at IS NOT NULL OR failed_at IS NOT NULL) RETURNING id`);
    return rows.length > 0;
  }
}
