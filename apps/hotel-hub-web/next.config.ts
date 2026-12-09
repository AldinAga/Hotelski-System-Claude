import type { NextConfig } from 'next';

// The browser talks only to this origin: /api/hub/* is forwarded to the hub
// API, so the site, the booking page, payment and the portal call it without
// CORS. Rewrites are fixed when `next build` runs, so HUB_API_URL must be set
// at build time (the container image build passes it).
const hubUrl = (process.env.HUB_API_URL ?? 'http://localhost:4210').replace(/\/+$/, '');

// Strict defaults; the tasks that add hotel websites, maps or a payment
// provider widen exactly what they need.
function csp(): string {
  return [
    "default-src 'self'",
    // Next's App Router emits inline scripts for hydration; eval only in dev (HMR).
    `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'" + (process.env.NODE_ENV === 'production' ? '' : ' ws: wss:'),
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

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
          { key: 'Content-Security-Policy', value: csp() },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};

export default nextConfig;
