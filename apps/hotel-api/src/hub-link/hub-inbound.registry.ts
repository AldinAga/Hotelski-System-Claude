import { Injectable } from '@nestjs/common';
import type { HubToHotel } from '@hotel/hub-protocol';
import type { Tx } from '../db/tokens';

export type HubInboundHandler<T extends HubToHotel['type']> = (
  tx: Tx,
  propertyId: string,
  msg: Extract<HubToHotel, { type: T }>,
) => Promise<void>;

/**
 * Who handles each message type the hub sends (Tasks 6, 14, 15 register in
 * onModuleInit). The handler runs in the transaction that records the message
 * in hub_inbound; the hub gets its ack only after that commits. A type with no
 * handler is left unanswered, so the hub keeps it until a module handles it.
 */
@Injectable()
export class HubInboundRegistry {
  private readonly handlers = new Map<string, HubInboundHandler<HubToHotel['type']>>();

  register<T extends HubToHotel['type']>(type: T, fn: HubInboundHandler<T>): void {
    if (this.handlers.has(type)) throw new Error(`a hub inbound handler for ${type} is already registered`);
    this.handlers.set(type, fn as unknown as HubInboundHandler<HubToHotel['type']>);
  }

  get(type: string): HubInboundHandler<HubToHotel['type']> | undefined {
    return this.handlers.get(type);
  }
}
