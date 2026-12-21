import { Injectable } from '@nestjs/common';

// POST {HUB_CENTRAL_ADMIN_URL}/v1/licenses/check with a hosted_service token of
// product `hotel` (plan R5; Admin Panel hosted-api.controller.ts and
// hosted-api.service.ts). The product comes from the token, the body is exactly
// { clientId }. Shapes: docs/contracts/admin-panel.md, "Faza 3".

export const CHECK_TIMEOUT_MS = 5_000;

/**
 * Limits as the Admin Panel gives them: a number is the cap, null is unlimited,
 * and a key that is absent is forbidden (never unlimited).
 */
export type Limits = Record<string, number | null>;

/**
 * An active answer: subscription trial, active or past_due, including the grace
 * after currentPeriodEnd. subscriptionStatus is also sent and not used.
 */
export interface ActiveAnswer {
  status: 'active';
  modules: string[];
  limits: Limits;
  /**
   * Until when this licence holds by its own terms: graceUntil, else currentPeriodEnd (ISO), or null when
   * neither is a readable time. Bounds how long the hub keeps the answer while the Admin Panel is down.
   */
  holdsUntil: string | null;
}

/** The first of `values` that is an ISO time Date.parse reads, normalised; null otherwise. */
function isoTime(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === 'string' && Number.isFinite(Date.parse(v))) return new Date(Date.parse(v)).toISOString();
  }
  return null;
}

/**
 * An answer the hub acts on. `error`, a network failure, 5xx and 429 (AdminPanelThrottled) throw
 * AdminPanelUnavailable; another 4xx and an unreadable 200 throw AdminPanelRejected. Not active: no modules, no limits.
 */
export type CheckAnswer = ActiveAnswer | { status: 'expired' | 'suspended' | 'none' };

/** The Admin Panel did not answer (down, timeout, 5xx, `error`, not configured): the last answer keeps its terms. */
export class AdminPanelUnavailable extends Error {
  constructor(reason: string) {
    super(`Admin Panel licence check unavailable: ${reason}`);
    this.name = 'AdminPanelUnavailable';
  }
}

/**
 * 401 or 403: the Admin Panel refused our credential (401 token_invalid: unknown
 * or revoked; 403 forbidden_role: not a hosted_service token). Not an outage: it
 * does not fix itself. A token of another product is NOT refused here (the route
 * takes the product from the token) and answers 200 for that product; see
 * TenantLicenceService for how the hub notices it.
 */
export class AdminPanelRefused extends AdminPanelUnavailable {
  constructor(
    readonly httpStatus: number,
    /** The Admin Panel's error code, or http_<status> when it gave none we can show. */
    readonly code: string,
  ) {
    super(`credential refused (HTTP ${httpStatus}, ${code})`);
    this.name = 'AdminPanelRefused';
  }
}

/**
 * 429 rate_limited: an interruption, not a licence answer (orchestrator ruling 2026-12-21). The last answer keeps its
 * terms as in an outage, and TenantLicenceService backs off this tenant for 5 min plus a per-tenant jitter.
 */
export class AdminPanelThrottled extends AdminPanelUnavailable {
  constructor() {
    super('HTTP 429 rate_limited');
    this.name = 'AdminPanelThrottled';
  }
}

/**
 * The Admin Panel answered, but not with a licence: a 4xx other than 401/403/429 (404 deleted client, 422) or a
 * 200 the hub cannot read. Not an outage, so nothing is held: the tenant is closed (TenantLicenceService).
 */
export class AdminPanelRejected extends Error {
  constructor(readonly reason: string) {
    super(`Admin Panel rejected the licence check: ${reason}`);
    this.name = 'AdminPanelRejected';
  }
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((m) => typeof m === 'string');
const isLimits = (v: unknown): v is Limits =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((x) => x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0));

@Injectable()
export class CentralAdminClient {
  async check(clientId: string): Promise<CheckAnswer> {
    // Read per call: the e2e specs point it at their fake Admin Panel.
    const base = process.env.HUB_CENTRAL_ADMIN_URL?.trim();
    const token = process.env.HUB_CENTRAL_ADMIN_TOKEN?.trim();
    if (!base || !token) throw new AdminPanelUnavailable('HUB_CENTRAL_ADMIN_URL or HUB_CENTRAL_ADMIN_TOKEN is not set');
    let res: Response;
    try {
      res = await fetch(new URL('/v1/licenses/check', base), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ clientId }),
        redirect: 'error',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
    } catch (err) {
      throw new AdminPanelUnavailable((err as Error).message);
    }
    if (res.status === 401 || res.status === 403) {
      const code = ((await res.json().catch(() => null)) as { code?: unknown } | null)?.code;
      throw new AdminPanelRefused(res.status, typeof code === 'string' && /^[a-z0-9_]{1,40}$/.test(code) ? code : `http_${res.status}`);
    }
    if (res.status >= 500) throw new AdminPanelUnavailable(`HTTP ${res.status}`);
    if (res.status === 429) throw new AdminPanelThrottled();
    if (res.status !== 200) throw new AdminPanelRejected(`HTTP ${res.status}`);
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    switch (body?.status) {
      case 'active': {
        const { modules, limits } = body;
        if (!isStrings(modules)) throw new AdminPanelRejected('modules');
        if (!isLimits(limits)) throw new AdminPanelRejected('limits');
        return { status: 'active', modules, limits, holdsUntil: isoTime(body.graceUntil, body.currentPeriodEnd) };
      }
      case 'expired':
      case 'suspended':
      case 'none':
        return { status: body.status };
      // The Admin Panel's own failure (e.g. catalogue drift), not this tenant's: kept like an outage.
      case 'error':
        throw new AdminPanelUnavailable('status error');
      default:
        throw new AdminPanelRejected(`status ${String(body?.status).slice(0, 40)}`);
    }
  }
}
