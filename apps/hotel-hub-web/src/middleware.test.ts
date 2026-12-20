// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { htmlLang, LANG_HEADER, pageLang } from './lib/lang';
import { config, middleware } from './middleware';

/** What the hub's resolve answers, per query string. */
let sites: Record<string, { status: number; body?: object }>;
const asked: string[] = [];

beforeEach(() => {
  sites = {};
  asked.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      asked.push(`${u.pathname}${u.search} ${new Headers(init?.headers).get('authorization')}`);
      const s = sites[u.search] ?? { status: 404 };
      return new Response(s.body ? JSON.stringify(s.body) : null, { status: s.status });
    }),
  );
  process.env.HUB_INTERNAL_TOKEN = 'internal-token-0123456789';
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.HUB_INTERNAL_TOKEN;
});

/** The request header the middleware hands on to the page (Next encodes it on the response). */
async function forwardedLang(url: string, init?: { headers?: Record<string, string> }): Promise<string | null> {
  const res = await middleware(new NextRequest(url, init));
  return res.headers.get(`x-middleware-request-${LANG_HEADER}`);
}

const site = (available: boolean) => ({ status: 200, body: { tenantId: 't', slug: 's', available, live: null, siteUrl: 'x', bookingUrl: null } });

describe('page language', () => {
  it('?lang= sets the language the root layout reads', async () => {
    expect(await forwardedLang('http://hub.test/b/pk_demo?lang=en')).toBe('en');
    expect(await forwardedLang('http://hub.test/b/pk_demo')).toBe('sr');
  });

  it('a malformed ?lang= and a header sent by the client are both ignored', async () => {
    expect(await forwardedLang('http://hub.test/b/pk_demo?lang=EN-us')).toBe('sr');
    expect(await forwardedLang('http://hub.test/', { headers: { [LANG_HEADER]: 'de' } })).toBe('sr');
  });

  it('a site page takes its language from the path', async () => {
    expect(await forwardedLang('http://hotel-a.example/en/sobe')).toBe('en');
    expect(await forwardedLang('http://hotel-a.example/sobe?lang=en')).toBe('sr');
    expect(await forwardedLang('http://hub.test/_t/demo-hotel/en')).toBe('en');
  });

  it('the hub API rewrite and Next assets are not touched', () => {
    const [matcher] = config.matcher;
    const re = new RegExp(`^${matcher}$`);
    expect(re.test('/api/hub/v1/x')).toBe(false);
    expect(re.test('/_next/static/a.js')).toBe(false);
    expect(re.test('/b/pk_demo')).toBe(true);
  });

  it('Serbian is written in Latin script', () => {
    expect(htmlLang(pageLang('sr'))).toBe('sr-Latn');
    expect(htmlLang(pageLang('en'))).toBe('en');
  });
});

describe('the booking page /b/<key>', () => {
  const A = 'pk_frames_hotel_a_000001';
  const B = 'pk_frames_hotel_b_000001';
  const booking = (origins: string[]) => ({
    status: 200,
    body: { tenantId: 't', slug: 's', available: true, live: null, siteUrl: 'x', bookingUrl: null, frameAncestors: origins, propertyName: null },
  });
  const frameAncestors = (res: Response) => /frame-ancestors ([^;]*)/.exec(res.headers.get('content-security-policy') ?? '')?.[1];

  it("embed=1 ima frame-ancestors sa tačno allowedOrigins tenanta i ne sadrži origine drugog tenanta (oba tenanta upisana)", async () => {
    sites[`?publicKey=${A}`] = booking(['https://www.hotel-a.rs', 'https://hotel-a.rs']);
    sites[`?publicKey=${B}`] = booking(['https://www.hotel-b.rs']);

    // Positive control: B's page names B's origin.
    const b = await middleware(new NextRequest(`http://hub.test/b/${B}?embed=1&lang=en`));
    expect(frameAncestors(b)).toBe("'self' https://www.hotel-b.rs");

    const a = await middleware(new NextRequest(`http://hub.test/b/${A}?embed=1`));
    expect(frameAncestors(a)).toBe("'self' https://www.hotel-a.rs https://hotel-a.rs");
    expect(a.headers.get('content-security-policy')).not.toContain('hotel-b');
    expect(a.headers.get('x-frame-options')).toBeNull();
    // Turnstile's script and frame are allowed on the booking page.
    expect(a.headers.get('content-security-policy')).toContain('frame-src https://challenges.cloudflare.com');
    expect(asked).toContain(`/v1/sites/resolve?publicKey=${A} Bearer internal-token-0123456789`);
    // The language still reaches the root layout.
    expect(b.headers.get(`x-middleware-request-${LANG_HEADER}`)).toBe('en');
  });

  it("bez embed=1 frame-ancestors 'none' (and the hub is not asked)", async () => {
    // A key no other test used: the middleware's cache could otherwise answer without asking (W-M4).
    const fresh = 'pk_no_embed_hotel_000001';
    sites[`?publicKey=${fresh}`] = booking(['https://www.hotel-a.rs']);
    const res = await middleware(new NextRequest(`http://hub.test/b/${fresh}?lang=sr`));
    expect(frameAncestors(res)).toBe("'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(asked).toEqual([]);
  });

  it("an unknown key, a hub that does not answer and an origin that is not one: 'none', or the bad origin is dropped", async () => {
    const unknown = await middleware(new NextRequest('http://hub.test/b/pk_nobody_0000000001?embed=1'));
    expect(frameAncestors(unknown)).toBe("'none'");
    expect(unknown.headers.get('x-frame-options')).toBe('DENY');

    sites['?publicKey=pk_broken_hub_0000001'] = { status: 500 };
    expect(frameAncestors(await middleware(new NextRequest('http://hub.test/b/pk_broken_hub_0000001?embed=1')))).toBe("'none'");

    sites['?publicKey=pk_injected_000000001'] = booking(['https://ok.example', "https://x.example; script-src 'unsafe-eval'", '*']);
    expect(frameAncestors(await middleware(new NextRequest('http://hub.test/b/pk_injected_000000001?embed=1')))).toBe("'self' https://ok.example");
  });
});

describe('a site without hotel.website', () => {
  it('bez hotel.website: „Sajt je privremeno nedostupan." sa Back to top, status 503 i noindex', async () => {
    sites['?slug=closed-hotel'] = site(false);
    const res = await middleware(new NextRequest('http://hub.test/_t/closed-hotel/kontakt'));
    expect(res.status).toBe(503);
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const html = await res.text();
    expect(html).toContain('<h1>Sajt je privremeno nedostupan.</h1>');
    expect(html).toContain('This site is temporarily unavailable.');
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain('<html lang="sr-Latn">');
    expect(html).toMatch(/<button type="button" class="hotel-btt" aria-label="Nazad na vrh"/);
    expect(html).toContain('.hotel-btt:focus-visible');
    expect(html).toContain('prefers-reduced-motion');
    // The hub was asked with the internal token, for that slug.
    expect(asked).toEqual(['/v1/sites/resolve?slug=closed-hotel Bearer internal-token-0123456789']);

    const en = await middleware(new NextRequest('http://hub.test/_t/closed-hotel/en'));
    expect(en.status).toBe(503);
    expect(await en.text()).toContain('<h1>This site is temporarily unavailable.</h1>');
  });

  it('on its own domain too; an available site and an unknown one pass to the page', async () => {
    sites['?host=closed.example'] = site(false);
    sites['?host=open.example'] = site(true);
    expect((await middleware(new NextRequest('http://closed.example/', { headers: { host: 'Closed.example:443' } }))).status).toBe(503);
    const open = await middleware(new NextRequest('http://open.example/sobe', { headers: { host: 'open.example' } }));
    expect(open.status).toBe(200);
    expect(open.headers.get('x-middleware-next')).toBe('1');
    expect((await middleware(new NextRequest('http://nobody.example/', { headers: { host: 'nobody.example' } }))).status).toBe(200);
  });

  it("the hub's own pages are never checked", async () => {
    await middleware(new NextRequest('http://closed.example/b/pk_demo'));
    await middleware(new NextRequest('http://closed.example/media/' + 'a'.repeat(64)));
    await middleware(new NextRequest('http://closed.example/internal/revalidate'));
    expect(asked).toEqual([]);
  });
});
