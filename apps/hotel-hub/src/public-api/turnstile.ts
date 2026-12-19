import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DomainError } from '../domain-error';

// Cloudflare Turnstile on POST /v1/public/:publicKey/requests. Off until both
// HUB_TURNSTILE_SITE_KEY and HUB_TURNSTILE_SECRET_KEY are set. When on, every
// doubt fails closed: a missing or malformed token, success false or a token
// of another action is 403 captcha_failed; siteverify unreachable, slow (5 s),
// non-200 or not JSON is 503 captcha_unavailable. The secret and the token
// never reach a log line.
//
// shortcut: a copy of apps/hotel-api/src/auth/turnstile.ts without
// TURNSTILE_HOSTNAMES (sites run on tenants' own domains); a shared package
// waits for a third user.

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const SITEVERIFY_TIMEOUT_MS = 5000;
/** The action the booking page and widget render the Turnstile widget with (Task 12). */
export const BOOKING_ACTION = 'booking_request';
const TOKEN_MAX = 2048;

export interface TurnstileConfig {
  siteKey: string;
  secretKey: string;
  /** Always SITEVERIFY_URL outside tests. */
  verifyUrl: string;
  timeoutMs: number;
}

export function loadTurnstileConfig(env: Record<string, string | undefined>, log: (line: string) => void): TurnstileConfig | null {
  const siteKey = env.HUB_TURNSTILE_SITE_KEY?.trim() ?? '';
  const secretKey = env.HUB_TURNSTILE_SECRET_KEY?.trim() ?? '';
  if (siteKey === '' && secretKey === '') return null;
  if (siteKey === '' || secretKey === '') {
    log(`Turnstile je isključen: nedostaje ${siteKey === '' ? 'HUB_TURNSTILE_SITE_KEY' : 'HUB_TURNSTILE_SECRET_KEY'} (potrebna su oba ključa).`);
    return null;
  }
  return { siteKey, secretKey, verifyUrl: SITEVERIFY_URL, timeoutMs: SITEVERIFY_TIMEOUT_MS };
}

/** Cloudflare's published test site keys (1x… passes, 2x… blocks, 3x… challenges). */
export function isDummySiteKey(siteKey: string): boolean {
  return /^[123]x0{20}AA$/.test(siteKey);
}

const captchaFailed = () => new DomainError('captcha_failed', 'Provera da niste robot nije prošla. Pokušajte ponovo.', 403);
const captchaUnavailable = () =>
  new DomainError('captcha_unavailable', 'Provera da niste robot trenutno nije dostupna. Pokušajte ponovo za minut.', 503);

@Injectable()
export class HubTurnstile {
  private readonly log = new Logger('Turnstile');
  /** Read once from the environment; the e2e spec sets it to a fake siteverify. */
  config: TurnstileConfig | null = loadTurnstileConfig(process.env, (line) => this.log.warn(line));

  /** The public site key for GET /v1/public/:publicKey/config, or null while Turnstile is off. */
  siteKey(): string | null {
    return this.config?.siteKey ?? null;
  }

  async verify(token: unknown): Promise<void> {
    const config = this.config;
    if (!config) return;
    if (typeof token !== 'string' || token === '' || token.length > TOKEN_MAX) throw captchaFailed();
    let answer: Record<string, unknown>;
    try {
      const res = await fetch(config.verifyUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ secret: config.secretKey, response: token, idempotency_key: randomUUID() }),
        redirect: 'error',
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      if (res.status !== 200) {
        this.log.warn(`siteverify je odgovorio statusom ${res.status}; zahtev odbijen (503).`);
        throw captchaUnavailable();
      }
      const parsed: unknown = await res.json().catch(() => null);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        this.log.warn('siteverify nije vratio JSON; zahtev odbijen (503).');
        throw captchaUnavailable();
      }
      answer = parsed as Record<string, unknown>;
    } catch (err) {
      if (err instanceof DomainError) throw err;
      this.log.warn(`siteverify ${(err as Error)?.name === 'TimeoutError' ? 'nije odgovorio na vreme' : 'nije dostupan'}; zahtev odbijen (503).`);
      throw captchaUnavailable();
    }
    if (answer.success !== true) throw captchaFailed();
    // Cloudflare's dummy keys answer with an empty action; a real token carries ours.
    const action = typeof answer.action === 'string' ? answer.action : '';
    if (action !== BOOKING_ACTION && !(action === '' && isDummySiteKey(config.siteKey))) throw captchaFailed();
  }
}
