import { Injectable } from '@nestjs/common';
import type { HotelToHub } from '@hotel/hub-protocol';
import type { Tx } from '../db/tokens';

// Who handles each message an installation sends. Every hub module registers
// its types in onModuleInit; SyncService calls the handler inside the
// transaction that records the message id, with the tenant of the credential.

export type SyncHandler<T extends HotelToHub['type']> = (tx: Tx, tenantId: string, msg: Extract<HotelToHub, { type: T }>) => Promise<void>;

/**
 * Thrown by a handler that refuses a message for its content or ownership
 * (e.g. a public key another tenant holds). The installation gets a final
 * nack and stops resending (preflight N21). Any other error is treated as
 * passing: no answer, the installation resends.
 */
export class NackError extends Error {
  constructor(
    readonly code: string,
    readonly field: string,
  ) {
    super(`${code} (${field})`);
    this.name = 'NackError';
  }
}

@Injectable()
export class SyncHandlers {
  private readonly handlers = new Map<string, SyncHandler<HotelToHub['type']>>();

  register<T extends HotelToHub['type']>(type: T, fn: SyncHandler<T>): void {
    if (this.handlers.has(type)) throw new Error(`a sync handler for ${type} is already registered`);
    this.handlers.set(type, fn as unknown as SyncHandler<HotelToHub['type']>);
  }

  get(type: HotelToHub['type']): SyncHandler<HotelToHub['type']> | undefined {
    return this.handlers.get(type);
  }
}
