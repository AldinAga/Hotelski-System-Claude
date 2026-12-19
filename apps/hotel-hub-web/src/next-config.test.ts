import { describe, expect, it } from 'vitest';
// @ts-ignore Next's own matcher for `source`, so the test checks what Next will match.
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';
import nextConfig, { NOT_BOOKING } from '../next.config';

type Rewrite = { source: string; destination: string };
type Rule = { source: string; headers: Array<{ key: string; value: string }> };

const matches = (source: string, path: string): boolean => (getPathMatch as (s: string, o: object) => (p: string) => unknown)(source, { strict: true })(path) !== false;

describe('hub-web next.config', () => {
  it('forwards /api/hub/* to the hub API, and nothing else', async () => {
    const rewrites = (await nextConfig.rewrites!()) as Rewrite[];
    expect(rewrites).toEqual([{ source: '/api/hub/:path*', destination: 'http://localhost:4210/:path*' }]);
  });

  it('transpiles the theme sources', () => {
    expect(nextConfig.transpilePackages).toContain('@hotel/site-themes');
  });

  it('every page but the booking page gets a strict CSP that forbids framing', async () => {
    const [all, framing] = (await nextConfig.headers!()) as Rule[];
    expect(all.source).toBe('/:path*');
    expect(all.headers.map((h) => h.key)).toEqual(['X-Content-Type-Options', 'Referrer-Policy']);
    expect(framing.source).toBe(NOT_BOOKING);
    const csp = framing.headers.find((h) => h.key === 'Content-Security-Policy')!.value;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('challenges.cloudflare.com');
    expect(framing.headers.find((h) => h.key === 'X-Frame-Options')!.value).toBe('DENY');
  });

  it('the framing rule covers the site, payment, portal and widget.js, and leaves out only /b/<key> (src/middleware.ts)', () => {
    for (const path of ['/', '/sobe', '/en/sobe', '/_t/demo-hotel', '/placanje/abc', '/portal/abc', '/widget.js', '/b', '/book']) {
      expect([path, matches(NOT_BOOKING, path)]).toEqual([path, true]);
    }
    expect(matches(NOT_BOOKING, '/b/pk_demo_hotel_2026_abcdef')).toBe(false);
  });
});
