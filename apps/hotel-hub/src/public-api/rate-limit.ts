import { Injectable } from '@nestjs/common';
import { DomainError } from '../domain-error';

// Requests per minute per (client IP, public key), plan R8. req.ip is the
// socket peer unless it is HUB_TRUSTED_PROXY (src/http.ts), so a client cannot
// pick its own IP through X-Forwarded-For.
//
// shortcut: memory of one hub process; move it to Redis when the hub runs more
// than one instance (each instance would otherwise grant the full limit).

export const LIMITS = { search: 30, submit: 5 } as const;
export const WINDOW_MS = 60_000;
/** Above this many entries the expired ones are dropped (IPs are chosen by clients). */
const PRUNE_AT = 10_000;

@Injectable()
export class RateLimiter {
  /** The clock; the e2e spec may move it. */
  now: () => number = Date.now;
  private readonly windows = new Map<string, { start: number; count: number }>();

  /** Counts one request; throws 429 rate_limited once `bucket` is used up for this minute. */
  hit(bucket: keyof typeof LIMITS, ip: string, publicKey: string): void {
    const now = this.now();
    const key = `${bucket}|${ip}|${publicKey}`;
    let w = this.windows.get(key);
    if (!w || now - w.start >= WINDOW_MS) {
      if (this.windows.size >= PRUNE_AT) this.prune(now);
      w = { start: now, count: 0 };
      this.windows.set(key, w);
    }
    w.count += 1;
    if (w.count > LIMITS[bucket] * 1000) {
      throw new DomainError('rate_limited', 'Previše zahteva. Pokušajte ponovo za minut.', 429);
    }
  }

  /** Forgets every window (tests). */
  clear(): void {
    this.windows.clear();
  }

  private prune(now: number): void {
    for (const [k, w] of this.windows) if (now - w.start >= WINDOW_MS) this.windows.delete(k);
  }
}
