import { SetMetadata } from '@nestjs/common';

export const LICENSED_ACTION = 'hotel:licensed-action';
export const UNLICENSED = 'hotel:unlicensed';

export interface LicensedActionMeta {
  module: string;
  action: string;
}

/**
 * The route performs `action` of licence module `module`; LicenceGuard lets it
 * through only when the access resolver allows that pair (SPEC section 7).
 * Every route carries this or @Unlicensed(); a route with neither is refused.
 */
export function LicensedAction(module: string, action: string): MethodDecorator & ClassDecorator {
  if (!module.trim() || !action.trim()) throw new Error('LicensedAction needs a module and an action');
  return SetMetadata<string, LicensedActionMeta>(LICENSED_ACTION, { module, action });
}

export const IN_HOUSE_READ = 'hotel:in-house-read';

/**
 * Under a suspended, cancelled or revoked licence a signed-in person (never an automation key) may still call this
 * read, but only for a guest in the house (owner decision 2026-12-27, safe-mode.ts SUSPENDED_IN_HOUSE_READ). The guard
 * marks the request (InHouseGate.lockOf) and the handler must then answer for in-house stays only (InHouseGate).
 */
export function InHouseRead(): MethodDecorator {
  return SetMetadata(IN_HOUSE_READ, true);
}

/**
 * The route works without a licence (health, setup, login, the licence
 * status itself). Says nothing about authentication.
 */
export function Unlicensed(): MethodDecorator & ClassDecorator {
  return SetMetadata(UNLICENSED, true);
}
