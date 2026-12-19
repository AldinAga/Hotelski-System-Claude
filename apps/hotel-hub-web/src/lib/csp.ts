// The Content-Security-Policy of hub-web pages. next.config.ts sends it with
// frame-ancestors 'none' on every page except the booking page; the middleware
// sends the booking page's own (Turnstile allowed, framing per tenant).

/** Cloudflare Turnstile: its script and its iframe (docs/contracts/hub-public-api.md). */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

export function csp({ frameAncestors, turnstile = false }: { frameAncestors: string; turnstile?: boolean }): string {
  const dev = process.env.NODE_ENV !== 'production';
  const ts = turnstile ? ` ${TURNSTILE_ORIGIN}` : '';
  return [
    "default-src 'self'",
    // Next's App Router emits inline scripts for hydration; eval only in dev (HMR).
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}${ts}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'" + (dev ? ' ws: wss:' : ''),
    ...(turnstile ? [`frame-src ${TURNSTILE_ORIGIN}`] : []),
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ');
}

/** Only exact http(s) origins go into a header: anything else could add a directive. */
export function isOrigin(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 300) return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === v;
  } catch {
    return false;
  }
}

/** The booking page's policy: with embed=1 the tenant's origins may frame it, otherwise nobody. */
export function bookingCsp(embed: boolean, frameAncestors: readonly unknown[]): string {
  const origins = frameAncestors.filter(isOrigin);
  return csp({ frameAncestors: embed ? ["'self'", ...origins].join(' ') : "'none'", turnstile: true });
}
