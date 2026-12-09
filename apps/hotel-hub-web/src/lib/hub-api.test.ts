import { afterEach, describe, expect, it, vi } from 'vitest';
import { hubFetch, HubApiError } from './hub-api';

function answer(status: number, body: unknown) {
  return vi.fn().mockResolvedValue(new Response(body === null ? null : JSON.stringify(body), { status }));
}

describe('hubFetch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('in the browser calls the /api/hub rewrite and sends JSON', async () => {
    const fetchMock = answer(200, { ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await expect(hubFetch('/v1/public/pk/quote', { method: 'POST', body: '{}' })).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/hub/v1/public/pk/quote');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
  });

  it('a non-2xx answer throws HubApiError with the code of the API', async () => {
    vi.stubGlobal('fetch', answer(409, { code: 'dates_unavailable', message: 'Termin nije slobodan.' }));
    const err = await hubFetch('/v1/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubApiError);
    expect(err).toMatchObject({ status: 409, code: 'dates_unavailable', message: 'Termin nije slobodan.' });
  });

  it('refuses a path without a leading slash', async () => {
    vi.stubGlobal('fetch', answer(200, {}));
    await expect(hubFetch('v1/x')).rejects.toThrow(/must start with \//);
  });
});
