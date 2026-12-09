import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config';

type Rewrite = { source: string; destination: string };
type Rule = { source: string; headers: Array<{ key: string; value: string }> };

describe('hub-web next.config', () => {
  it('forwards /api/hub/* to the hub API, and nothing else', async () => {
    const rewrites = (await nextConfig.rewrites!()) as Rewrite[];
    expect(rewrites).toEqual([{ source: '/api/hub/:path*', destination: 'http://localhost:4210/:path*' }]);
  });

  it('transpiles the theme sources', () => {
    expect(nextConfig.transpilePackages).toContain('@hotel/site-themes');
  });

  it('every page gets a strict CSP that forbids framing', async () => {
    const [rule] = (await nextConfig.headers!()) as Rule[];
    expect(rule.source).toBe('/:path*');
    const csp = rule.headers.find((h) => h.key === 'Content-Security-Policy')!.value;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(rule.headers.map((h) => h.key)).toEqual(expect.arrayContaining(['X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy']));
  });
});
