import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { acceptKeySet, type KeySet, type LicenseCheckPayload, type LicenseCheckRejection, verifySignedLicenseCheck } from '@platform/licensing';
import { parseRootKeySet } from '../tenants/tenants.service';

// POST {HUB_CENTRAL_ADMIN_URL}/v1/licenses/check with a hosted_service token of
// product `hotel` (plan R5; Admin Panel hosted-api.controller.ts and
// hosted-api.service.ts). Body: { clientId, installationId?, nonce }. Only the
// signed answer counts (Admin Panel docs/contracts/signed-license-check.md):
// `signed` must verify against the key set trusted from HUB_ROOT_KEYSET through
// GET /v1/keys?since=, name what was asked (product, client, installation,
// nonce) and still be fresh. Anything else is AdminPanelUnavailable, never
// `active`; the unsigned top-level fields are not read. Shapes:
// docs/contracts/admin-panel.md, "Faza 3".

export const CHECK_TIMEOUT_MS = 5_000;
const PRODUCT = 'hotel';
/** Upper bound on GET /v1/keys?since= pages walked in one go (as hotel-api key-chain.ts). */
const MAX_KEY_PAGES = 10;
/** All pages of one key walk together: 10 pages x 5 s would hold a tenant's check for almost a minute. */
export const KEY_WALK_BUDGET_MS = 15_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Verification of the signed answer is the kit's verifySignedLicenseCheck (@platform/licensing 0.5.x).

/**
 * Limits as the Admin Panel gives them: a number is the cap, null is unlimited,
 * and a key that is absent is forbidden (never unlimited).
 */
export type Limits = Record<string, number | null>;

/**
 * An active answer: subscription trial, active or past_due, including the grace
 * after current_period_end.
 */
export interface ActiveAnswer {
  status: 'active';
  modules: string[];
  limits: Limits;
  /**
   * Until when this licence holds by its own terms: grace_until, else current_period_end (ISO), or null when
   * neither is a readable time. Bounds how long the hub keeps the answer while the Admin Panel is down.
   */
  holdsUntil: string | null;
  /** payload.issued_at of the signed answer (strict UTC ISO): orders answers, never the hub's own clock. */
  issuedAt: string;
}

/** An answer the hub acts on; `error` and anything unreadable throw AdminPanelUnavailable instead. Not active: no modules, no limits. */
export type CheckAnswer = ActiveAnswer | { status: 'expired' | 'suspended' | 'none'; issuedAt: string };

/** The most of a Retry-After the hub honours; a longer one is cut to this. */
export const MAX_RETRY_AFTER_MS = 60 * 60_000;

/** Retry-After (seconds or an HTTP date) in ms from `now`, capped at MAX_RETRY_AFTER_MS; null when absent or unreadable. */
export function retryAfterMs(header: string | null, now: number): number | null {
  if (header === null || header.trim() === '') return null;
  const v = header.trim();
  const ms = /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v) - now;
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS) : null;
}

/** The Admin Panel did not give a usable answer (down, timeout, non-200, `error`, unsigned or unverified, not configured). */
export class AdminPanelUnavailable extends Error {
  constructor(reason: string) {
    super(`Admin Panel licence check unavailable: ${reason}`);
    this.name = 'AdminPanelUnavailable';
  }
}

/** The hub itself is not set up for the check: HUB_CENTRAL_ADMIN_URL, HUB_CENTRAL_ADMIN_TOKEN or HUB_ROOT_KEYSET missing or unreadable. */
export class HubNotConfigured extends AdminPanelUnavailable {
  constructor(what: string) {
    super(what);
    this.name = 'HubNotConfigured';
  }
}

/** A 200 whose `signed` the hub does not accept (missing, malformed, wrong request, stale, unknown key, bad signature). */
export class SignedAnswerRefused extends AdminPanelUnavailable {
  constructor(what: string) {
    super(`signed answer refused: ${what}`);
    this.name = 'SignedAnswerRefused';
  }
}

/**
 * 422 to our check: an Admin Panel without signed checks (before PR #45) rejects nonce and installationId as
 * unknown fields. An outage, never a licence refusal: tenants keep their last verified answer.
 */
export class SignedCheckUnsupported extends AdminPanelUnavailable {
  constructor(code: string | null) {
    super(`HTTP 422${code ? ` ${code}` : ''}: the Admin Panel does not take the signed check (update it to PR #45 or later)`);
    this.name = 'SignedCheckUnsupported';
  }
}

/** A 422 that is not unknown_field: the Admin Panel refuses this request as invalid (e.g. validation_error). An outage. */
export class CheckRejected extends AdminPanelUnavailable {
  constructor(readonly code: string) {
    super(`HTTP 422 ${code}: the Admin Panel refuses the check request as invalid`);
    this.name = 'CheckRejected';
  }
}

/**
 * 429 rate_limited: an interruption, never a licence answer (orchestrator ruling 2026-12-21). The last verified
 * answer holds as in any outage; TenantLicenceService backs off that tenant alone for 5 min plus a jitter.
 */
export class AdminPanelThrottled extends AdminPanelUnavailable {
  constructor(
    /** Retry-After in ms (capped), null when the Admin Panel gave none. */
    readonly retryAfterMs: number | null = null,
    where = 'POST /v1/licenses/check',
  ) {
    super(`${where} HTTP 429 rate_limited`);
    this.name = 'AdminPanelThrottled';
  }
}

/**
 * 401 or 403: the Admin Panel refused our credential (401 token_invalid: unknown
 * or revoked; 403 forbidden_role: not a hosted_service token). Not an outage: it
 * does not fix itself. A token of another product is NOT refused by the route
 * (it takes the product from the token); its signed payload names that product
 * and fails the product check here.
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

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * The body as JSON, or null. Parsed here, not with res.json(): fetch builds those objects in Node's own realm,
 * which under a VM sandbox such as Jest's fails canonicalize's plain-object check (as hotel-api readJson).
 */
async function readJson(res: Response): Promise<unknown> {
  try {
    return JSON.parse(await res.text()) as unknown;
  } catch {
    return null;
  }
}
const codeOf = (body: unknown): string | null => {
  const code = isObject(body) ? body.code : undefined;
  return typeof code === 'string' && /^[a-z0-9_]{1,40}$/.test(code) ? code : null;
};

@Injectable()
export class CentralAdminClient {
  private readonly log = new Logger(CentralAdminClient.name);
  /** Wall clock for the freshness of signed answers; a spec may move it. */
  now: () => number = Date.now;
  /** Per request; a spec shortens it. */
  timeoutMs = CHECK_TIMEOUT_MS;
  /** For one GET /v1/keys walk, all pages together; a spec shortens it. */
  keyWalkBudgetMs = KEY_WALK_BUDGET_MS;
  /** The key set trusted so far, and the HUB_ROOT_KEYSET it was walked from. */
  private trusted: { root: string; keySet: KeySet } | null = null;

  async check(clientId: string, installationId?: string): Promise<CheckAnswer> {
    // Read per call: the e2e specs point it at their fake Admin Panel.
    const base = process.env.HUB_CENTRAL_ADMIN_URL?.trim();
    const token = process.env.HUB_CENTRAL_ADMIN_TOKEN?.trim();
    if (!base || !token) throw new HubNotConfigured('HUB_CENTRAL_ADMIN_URL or HUB_CENTRAL_ADMIN_TOKEN is not set');
    const sentInstallation = installationId !== undefined && UUID.test(installationId) ? installationId.toLowerCase() : null;
    // Never the value: it came from the installation table and may be anything.
    if (installationId !== undefined && sentInstallation === null) {
      this.log.warn('the live installation id of this tenant is not a UUID; the check is sent without it, so the signed answer names no installation');
    }
    // 32 characters of [A-Za-z0-9_-]: inside NONCE_PATTERN (16-64).
    const nonce = randomBytes(24).toString('base64url');
    const res = await this.fetch(base, '/v1/licenses/check', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(sentInstallation ? { clientId, installationId: sentInstallation, nonce } : { clientId, nonce }),
    });
    if (res.status === 401 || res.status === 403) {
      throw new AdminPanelRefused(res.status, codeOf(await readJson(res)) ?? `http_${res.status}`);
    }
    if (res.status === 422) {
      // unknown_field: an Admin Panel before PR #45 does not know nonce or installationId. Any other 422 says our request
      // itself is wrong (validation_error: a client id that is not a UUID); updating the Admin Panel would not help.
      const code = codeOf(await readJson(res));
      throw code === 'unknown_field' || code === null ? new SignedCheckUnsupported(code) : new CheckRejected(code);
    }
    if (res.status === 429) throw new AdminPanelThrottled(retryAfterMs(res.headers.get('retry-after'), this.now()));
    // 503 no_signing_key / signing_key_unavailable land here: an outage, the last verified answer holds.
    if (res.status !== 200) {
      const code = codeOf(await readJson(res));
      throw new AdminPanelUnavailable(`HTTP ${res.status}${code ? ` ${code}` : ''}`);
    }
    const body = await readJson(res);
    const p = await this.verified(isObject(body) ? body.signed : undefined, base, { clientId, installationId: sentInstallation, nonce });
    // The kit has checked the whole payload shape (UTC dates, limits, statuses, lifetime); ok is not "licensed", result is.
    const issuedAt = p.issued_at;
    switch (p.result) {
      case 'active':
        // grace_until and current_period_end are both set when result is active (kit shape rule).
        return { status: 'active', modules: p.modules, limits: p.limits, holdsUntil: p.grace_until ?? p.current_period_end, issuedAt };
      case 'expired':
      case 'suspended':
      case 'none':
        return { status: p.result, issuedAt };
      default:
        throw new AdminPanelUnavailable(`result ${String(p.result).slice(0, 40)}`);
    }
  }

  /**
   * The payload of `signed` when it is a fresh, authentic answer to exactly this request (kit verifySignedLicenseCheck:
   * nonce, 10 min lifetime, 5 min skew); throws otherwise. An unknown key walks GET /v1/keys?since= once, then asks again.
   */
  private async verified(
    signed: unknown,
    base: string,
    asked: { clientId: string; installationId: string | null; nonce: string },
  ): Promise<LicenseCheckPayload> {
    const now = this.now();
    const at = new Date(now);
    // A finite number past the Date range (e.g. 1e16) is an invalid Date: toISOString() would throw here.
    const clock = `hub clock ${Number.isNaN(at.getTime()) ? 'not a time' : at.toISOString()}; check the server clock (proverite sat servera)`;
    // The kit throws on an invalid clock; a NaN clock refuses every answer instead.
    if (!Number.isFinite(now)) throw new SignedAnswerRefused(`expired (${clock})`);
    const expected = { product: PRODUCT, clientId: asked.clientId, installationId: asked.installationId, nonce: asked.nonce };
    // trustedKeySet() stays outside: a missing HUB_ROOT_KEYSET is HubNotConfigured, not a refused answer.
    const verify = (keySet: KeySet) => {
      try {
        return verifySignedLicenseCheck({ signed, keySet, expected, now: at });
      } catch (err) {
        // Any throw of the kit (TypeError on input it cannot judge) is a refused answer, an outage; the message
        // names only the error class, never its text, which could carry the answer's content.
        throw new SignedAnswerRefused(`verifier threw ${err instanceof Error ? err.name : 'a non-error'} (${clock})`);
      }
    };
    let verdict = verify(this.trustedKeySet());
    // expired_keyset: the trusted set ran past its own expires_at, so a newer one is looked for the same way.
    if (!verdict.ok && (verdict.reason === 'unknown_key' || verdict.reason === 'expired_keyset')) {
      await this.walkKeys(base);
      verdict = verify(this.trustedKeySet());
    }
    // The kit has checked freshness with the same skew; a NaN or out-of-range clock never gets here (refused above).
    if (verdict.ok) return verdict.payload;
    // Same wording as before the kit, so logs and /health read the same. The answer's own times go into the clock
    // messages (to see how far the clocks drift), and only when they are UTC timestamps: nothing else of the payload.
    const payload = isObject(signed) && isObject(signed.payload) ? signed.payload : {};
    const timeOf = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v) ? v : 'unreadable');
    const what: Record<LicenseCheckRejection, string> = {
      missing_signed: 'missing',
      bad_format: 'format',
      unknown_key: 'unknown key_id',
      expired_keyset: 'trusted key set expired (a newer one was not found)',
      bad_signature: 'signature',
      wrong_product: 'product',
      wrong_client: 'client_id',
      wrong_installation: 'installation_id',
      wrong_nonce: 'nonce',
      not_yet_valid: `issued_at in the future (${timeOf(payload.issued_at)}, ${clock})`,
      expired: `expired (expires_at ${timeOf(payload.expires_at)}, ${clock})`,
    };
    throw new SignedAnswerRefused(what[verdict.reason]);
  }

  /** The key set trusted so far: HUB_ROOT_KEYSET, extended by the signed chain from GET /v1/keys. */
  private trustedKeySet(): KeySet {
    const root = process.env.HUB_ROOT_KEYSET ?? '';
    if (this.trusted?.root !== root) {
      const keySet = parseRootKeySet(root);
      if (!keySet) throw new HubNotConfigured('HUB_ROOT_KEYSET is not set or not a valid key set');
      this.trusted = { root, keySet };
    }
    return this.trusted.keySet;
  }

  /** Accepts published key sets strictly in order (stale ones skipped, any other refusal stops), as hotel-api walkKeyChain. */
  private async walkKeys(base: string): Promise<void> {
    const state = this.trusted!;
    const deadline = Date.now() + this.keyWalkBudgetMs;
    for (let page = 0; page < MAX_KEY_PAGES; page++) {
      const left = deadline - Date.now();
      if (left <= 0) throw new AdminPanelUnavailable(`GET /v1/keys: key walk took longer than ${this.keyWalkBudgetMs} ms`);
      let res: Response;
      try {
        res = await this.fetch(base, `/v1/keys?since=${encodeURIComponent(state.keySet.issued_at)}`, { method: 'GET' }, Math.min(this.timeoutMs, left));
      } catch (err) {
        // The page was cut at the end of the budget: say so, not just "aborted". The abort timer can fire a millisecond
        // before `deadline` by the wall clock, so a timeout of a page that was given only what was left counts too.
        const cutByBudget = left <= this.timeoutMs && /abort|timeout|timed out/i.test((err as Error).message);
        if (cutByBudget || Date.now() >= deadline) throw new AdminPanelUnavailable(`GET /v1/keys: key walk took longer than ${this.keyWalkBudgetMs} ms`);
        throw err;
      }
      // A 429 here backs the tenant off exactly as one on the check itself.
      if (res.status === 429) throw new AdminPanelThrottled(retryAfterMs(res.headers.get('retry-after'), this.now()), 'GET /v1/keys');
      const body = res.status === 200 ? await readJson(res) : null;
      const sets = isObject(body) && Array.isArray(body.keySets) ? body.keySets : null;
      if (!sets) throw new AdminPanelUnavailable(`GET /v1/keys HTTP ${res.status}`);
      let progressed = false;
      for (const set of sets) {
        let step: ReturnType<typeof acceptKeySet>;
        try {
          step = acceptKeySet(set, state.keySet);
        } catch {
          return;
        }
        if (step.ok) {
          state.keySet = step.keySet;
          progressed = true;
        } else if (step.reason !== 'stale_keyset') return;
      }
      if (!progressed) return;
    }
  }

  private async fetch(
    base: string,
    path: string,
    init: { method: string; headers?: Record<string, string>; body?: string },
    timeoutMs = this.timeoutMs,
  ): Promise<Response> {
    try {
      return await fetch(new URL(path, base), { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new AdminPanelUnavailable((err as Error).message);
    }
  }
}
