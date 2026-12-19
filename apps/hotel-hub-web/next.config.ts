import type { NextConfig } from 'next';
import { csp } from './src/lib/csp';

// The browser talks only to this origin: /api/hub/* is forwarded to the hub
// API, so the site, the booking page, payment and the portal call it without
// CORS. Rewrites are fixed when `next build` runs, so HUB_API_URL must be set
// at build time (the container image build passes it).
const hubUrl = (process.env.HUB_API_URL ?? 'http://localhost:4210').replace(/\/+$/, '');

/** Every path but the booking page /b/<key>, whose CSP the middleware sends (framing per tenant, Turnstile). */
export const NOT_BOOKING = '/:path((?!b/).*)';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  eslint: { ignoreDuringBuilds: true },
  // The themes ship as TypeScript sources (preflight N09).
  transpilePackages: ['@hotel/site-themes'],
  async rewrites() {
    return [{ source: '/api/hub/:path*', destination: `${hubUrl}/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      {
        // Two CSP headers would both be enforced, so the booking page gets none from here (src/middleware.ts).
        source: NOT_BOOKING,
        headers: [
          { key: 'Content-Security-Policy', value: csp({ frameAncestors: "'none'" }) },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};

export default nextConfig;
