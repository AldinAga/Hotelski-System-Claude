// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const revalidateTag = vi.fn();
vi.mock('next/cache', () => ({ revalidateTag: (tag: string) => revalidateTag(tag) }));

const { POST } = await import('./route');

const call = (auth: string | null, body: unknown) =>
  POST(
    new Request('http://hub-web.test/internal/revalidate', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      body: JSON.stringify(body),
    }),
  );

describe('POST /internal/revalidate', () => {
  beforeEach(() => {
    revalidateTag.mockClear();
    process.env.HUB_INTERNAL_TOKEN = 'internal-token-0123456789';
  });
  afterEach(() => {
    delete process.env.HUB_INTERNAL_TOKEN;
  });

  it("drops the site's cache tags, only with the internal token", async () => {
    expect((await call('Bearer internal-token-0123456789', { tags: ['site:slug:demo-hotel', 'site:host:hotel.example'] })).status).toBe(200);
    expect(revalidateTag.mock.calls).toEqual([['site:slug:demo-hotel'], ['site:host:hotel.example']]);

    revalidateTag.mockClear();
    expect((await call('Bearer wrong', { tags: ['site:slug:demo-hotel'] })).status).toBe(401);
    expect((await call(null, { tags: ['site:slug:demo-hotel'] })).status).toBe(401);
    expect((await call('Bearer internal-token-0123456789', { tags: ['anything-else'] })).status).toBe(422);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it("drops the booking page's tag (site:key:<public key>) too", async () => {
    expect((await call('Bearer internal-token-0123456789', { tags: ['site:key:pk_demo_hotel_2026_abcdef'] })).status).toBe(200);
    expect(revalidateTag.mock.calls).toEqual([['site:key:pk_demo_hotel_2026_abcdef']]);
    expect((await call('Bearer internal-token-0123456789', { tags: ['site:key:pk/../x'] })).status).toBe(422);
  });

  it('an unset token refuses everyone', async () => {
    delete process.env.HUB_INTERNAL_TOKEN;
    expect((await call('Bearer ', { tags: ['site:slug:demo-hotel'] })).status).toBe(401);
  });
});
