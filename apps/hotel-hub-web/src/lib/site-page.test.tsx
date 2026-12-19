// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SitePackage } from '@hotel/hub-protocol';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sitePage } from './resolve-tenant';
import { loadSitePage, siteMetadata } from './site-page';

// What /_t/<slug>/... and a hotel's own domain render (plan Task 11). The hub
// is a stubbed fetch that knows one site, "demo-hotel".

const FIXTURE = resolve(__dirname, '../../../../packages/hub-protocol/fixtures/valid/site.publish.json');

function pkg(): SitePackage {
  const p = JSON.parse(readFileSync(FIXTURE, 'utf8')).message.payload.package as SitePackage;
  p.pages.push({
    slug: 'sobe',
    title: { sr: 'Sobe', en: 'Rooms' },
    blocks: [{ id: 'r1', kind: 'text', hidden: false, text: { sr: 'Sve sobe gledaju na Dunav.', en: 'Every room faces the Danube.' } }],
  });
  return p;
}

const SITE = {
  tenantId: '7d1f0c2a-0000-4000-8000-000000000001',
  slug: 'demo-hotel',
  available: true,
  live: pkg(),
  siteUrl: 'https://hub.example/_t/demo-hotel',
  bookingUrl: 'https://hub.example/b/pk_demo',
};
const asked: string[] = [];

beforeEach(() => {
  asked.length = 0;
  process.env.HUB_INTERNAL_TOKEN = 'internal-token-0123456789';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit & { next?: { tags?: string[] } }) => {
      asked.push(`${url} ${new Headers(init?.headers).get('authorization')} ${init?.next?.tags?.join(',')}`);
      return url.endsWith('/v1/sites/resolve?slug=demo-hotel') ? Response.json(SITE) : new Response(null, { status: 404 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.HUB_INTERNAL_TOKEN;
});

describe('a site page', () => {
  it('/_t/<slug>/en/sobe renderuje EN, nepoznat slug 404', async () => {
    const loaded = await loadSitePage({ slug: 'demo-hotel' }, ['en', 'sobe'], '/_t/demo-hotel/media');
    expect(loaded).not.toBeNull();
    const html = renderToString(loaded!.rendered.body);
    expect(html).toContain('Every room faces the Danube.');
    expect(html).not.toContain('Sve sobe gledaju na Dunav.');
    // Links stay under /_t/<slug>, images come from that site's media route, and the page keeps Back to top.
    expect(html).toContain('href="/_t/demo-hotel/en/kontakt"');
    expect(html).toContain('/_t/demo-hotel/media/');
    expect(html).toContain('aria-label="Back to top"');
    expect(html).toContain('application/ld+json');
    expect(asked).toEqual([
      'http://localhost:4210/v1/sites/resolve?slug=demo-hotel Bearer internal-token-0123456789 site:slug:demo-hotel',
    ]);

    const meta = siteMetadata(loaded!);
    expect(meta.title).toBe('Rooms · Demo Hotel');
    expect(meta.robots).toEqual({ index: true, follow: true });
    expect(meta.alternates).toEqual({
      canonical: 'https://hub.example/_t/demo-hotel/en/sobe',
      languages: {
        sr: 'https://hub.example/_t/demo-hotel/sobe',
        en: 'https://hub.example/_t/demo-hotel/en/sobe',
        'x-default': 'https://hub.example/_t/demo-hotel/sobe',
      },
    });

    // The page answers notFound() for null.
    expect(await loadSitePage({ slug: 'nobody' }, ['en', 'sobe'], '/_t/nobody/media')).toBeNull();
    expect(await loadSitePage({ slug: 'demo-hotel' }, ['en', 'nema-te-strane'], '/x')).toBeNull();
    expect(await loadSitePage({ slug: 'demo-hotel' }, ['de', 'sobe'], '/x')).toBeNull();
  });

  it('Serbian is at the root: /sobe is SR, /sr/sobe is no page', async () => {
    const sr = await loadSitePage({ slug: 'demo-hotel' }, ['sobe'], '/x');
    expect(renderToString(sr!.rendered.body)).toContain('Sve sobe gledaju na Dunav.');
    expect(sitePage(['sr', 'sobe'])).toBeNull();
    expect(sitePage(['sobe', 'extra'])).toBeNull();
    expect(sitePage([])).toEqual({ lang: 'sr', slug: '' });
  });

  it('a site that is unavailable or never published renders nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...SITE, available: false, live: null })));
    expect(await loadSitePage({ slug: 'demo-hotel' }, [], '/x')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...SITE, live: null })));
    expect(await loadSitePage({ slug: 'demo-hotel' }, [], '/x')).toBeNull();
  });
});
