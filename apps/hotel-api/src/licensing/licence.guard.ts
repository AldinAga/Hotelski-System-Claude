import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createAccessResolver, type LicenseEvaluation } from '@platform/licensing';
import { DomainError } from '../common/domain-error';
import { LicenceService } from './licence.service';
import { IN_HOUSE_READ, LICENSED_ACTION, UNLICENSED, type LicensedActionMeta } from './licensed-action';
import { LOCKING_SUBSCRIPTION_STATUSES, SAFE_MODE_ALLOWED, SUSPENDED_IN_HOUSE_READ, SUSPENDED_SESSION_ONLY, SUSPENDED_STILL_ALLOWED } from './safe-mode';

const MESSAGES: Record<string, string> = {
  not_activated: 'Instalacija još nije aktivirana. Prvo unesite aktivacioni kod iz Centralnog admina.',
  // details.reason says why (clock_rollback, bad_signature, ...); the recepcija screens turn it into a sentence.
  invalid_license: 'Licenca nije ispravna. Obratite se podršci.',
  module_not_licensed: 'Ovaj modul nije uključen u licencu.',
  safe_mode_blocked: 'Licenca je istekla. U sigurnom režimu ova radnja nije dozvoljena; pregled, odjava gostiju, naplata, računi i zatvaranje dana i dalje rade.',
  // details.licenceStatus says when the lock is really a suspended, cancelled or revoked licence.
  expired_hard_lock: 'Licenca je istekla i sistem je zaključan. Obratite se podršci.',
  licence_suspended: 'Pretplata je suspendovana ili otkazana. Obratite se podršci.',
  licence_revoked: 'Instalacija je opozvana. Obratite se podršci.',
  route_not_classified: 'Ova radnja nije razvrstana za licencu. Obratite se podršci.',
};

export function deny(code: string, details?: Record<string, unknown>): DomainError {
  return new DomainError(code, MESSAGES[code] ?? 'Pristup nije dozvoljen licencom.', 403, details);
}

const resolveAccess = createAccessResolver({ safeModeAllowed: SAFE_MODE_ALLOWED });

/** A revocation or a suspended/cancelled subscription: locks whatever the dates say (reading too). */
function lockOf(licence: LicenceService, evaluation: LicenseEvaluation): 'licence_revoked' | 'licence_suspended' | null {
  // Revoked by the Admin Panel (stored, so also after a restart): locked like a suspended subscription, reading too.
  // Not a real expiry: "reading stays after expiry" does not cover a suspended or cancelled subscription either.
  if (licence.isRevoked()) return 'licence_revoked';
  return evaluation.state === 'EXPIRED' && LOCKING_SUBSCRIPTION_STATUSES.has(evaluation.payload.subscription_status) ? 'licence_suspended' : null;
}

/** Extra details only for display: why the licence is invalid, or what really locks an expired hard_lock licence. */
function why(licence: LicenceService, reason: string, evaluation: LicenseEvaluation): Record<string, string> {
  if (reason === 'invalid_license') {
    // The synthesised INVALID of local refusals carries a placeholder; the snapshot has the real reason.
    const real = licence.snapshot().reason;
    return real ? { reason: real } : {};
  }
  if (reason !== 'expired_hard_lock' && reason !== 'safe_mode_blocked') return {};
  if (licence.isRevoked()) return { licenceStatus: 'revoked' };
  if (evaluation.state === 'EXPIRED' && LOCKING_SUBSCRIPTION_STATUSES.has(evaluation.payload.subscription_status)) {
    return { licenceStatus: evaluation.payload.subscription_status };
  }
  return {};
}

/**
 * The refusal LicenceGuard would give a signed-in person (no automation key, no @InHouseRead) for `action` now, or null
 * when it would let it through. For a service whose route the guard opened under a wider action and that must still
 * hold part of it to the narrower one (FolioService.reverseLine: a training line under folio.line.reverse, a real line
 * under folio.correct), so the code and details are the guard's own.
 */
export function refusalFor(licence: LicenceService, { module, action }: LicensedActionMeta): DomainError | null {
  const evaluation = licence.evaluation();
  if (!evaluation) return deny('not_activated', { module, action });
  const lock = lockOf(licence, evaluation);
  if (lock !== null && !SUSPENDED_STILL_ALLOWED.has(action)) return deny(lock, { module, action });
  const decision = resolveAccess(evaluation, { module, action });
  return decision.allowed ? null : deny(decision.reason, { module, action, ...why(licence, decision.reason, evaluation) });
}

/** Set by the guard on an @InHouseRead route it let through under a suspension or revocation: the refusal to give for anything not in the house. */
export interface InHouseLock {
  code: 'licence_suspended' | 'licence_revoked';
  module: string;
  action: string;
}

/** What the guard reads from (user, apiKey: AuthGuard) and writes to (licenceInHouseOnly) the request. */
export type LicenceRequest = { user?: unknown; apiKey?: unknown; licenceInHouseOnly?: InHouseLock };

/**
 * Global (APP_GUARD): every route must say what it is. @LicensedAction goes
 * through the SPEC section 7 resolver; @Unlicensed passes; a route with
 * neither is refused, so a forgotten annotation fails closed. A method's
 * annotation wins over its controller's.
 */
@Injectable()
export class LicenceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly licence: LicenceService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const handler = context.getHandler();
    const controller = context.getClass();
    for (const target of [handler, controller]) {
      const action = this.reflector.get<LicensedActionMeta | undefined>(LICENSED_ACTION, target);
      // AuthGuard (registered first) sets req.user only for a live session; @Public, token and POS-till routes never get it,
      // so they learn nothing about the licence beyond the code (no reason, no status).
      if (action) return this.check(action, context.switchToHttp().getRequest<LicenceRequest | undefined>() ?? {}, handler);
      if (this.reflector.get<boolean | undefined>(UNLICENSED, target) === true) return true;
    }
    throw deny('route_not_classified');
  }

  private check({ module, action }: LicensedActionMeta, req: LicenceRequest, handler: ReturnType<ExecutionContext['getHandler']>): true {
    const signedIn = Boolean(req.user);
    const evaluation = this.licence.evaluation();
    if (!evaluation) throw deny('not_activated', { module, action });
    const lock = lockOf(this.licence, evaluation);
    if (lock !== null && req.apiKey && SUSPENDED_SESSION_ONLY.has(action)) throw deny(lock, { module, action });
    if (lock !== null && !SUSPENDED_STILL_ALLOWED.has(action)) {
      // The guests in the house stay readable for a person at the desk (SUSPENDED_IN_HOUSE_READ); an automation key gets nothing new.
      const inHouseRead =
        this.reflector.get<boolean | undefined>(IN_HOUSE_READ, handler) === true && SUSPENDED_IN_HOUSE_READ.has(action) && signedIn && !req.apiKey;
      if (!inHouseRead) throw deny(lock, { module, action });
      req.licenceInHouseOnly = { code: lock, module, action };
    }
    const decision = resolveAccess(evaluation, { module, action });
    if (!decision.allowed) throw deny(decision.reason, { module, action, ...(signedIn ? why(this.licence, decision.reason, evaluation) : {}) });
    return true;
  }
}
