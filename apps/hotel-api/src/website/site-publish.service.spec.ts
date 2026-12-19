import type { SitePackage } from '@hotel/hub-protocol';
import { uploadMissing } from './blob-uploader';
import { packageHashes } from './site-publish.service';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);

describe('packageHashes', () => {
  it('every size of every photo, once', () => {
    const photos = {
      p1: { caption: { sr: 'x' }, sizes: { '480': A, '960': B }, category: 'c', width: 1, height: 1 },
      p2: { caption: { sr: 'y' }, sizes: { '480': A }, category: 'c', width: 1, height: 1 },
    };
    expect(packageHashes({ photos } as unknown as SitePackage).sort()).toEqual([A, B]);
  });
});

describe('uploadMissing', () => {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  let answer: unknown;

  beforeEach(() => {
    calls.length = 0;
    jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      calls.push({ url: String(url), method: String(init?.method), body: init?.body });
      if (String(url).endsWith('/missing')) return new Response(JSON.stringify(answer), { status: 200 });
      return new Response(null, { status: 204 });
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('puts only what the hub says it lacks, with the credential', async () => {
    answer = { missing: [B] };
    const read = jest.fn(async (sha: string) => Buffer.from(sha));
    expect(await uploadMissing('http://hub.test', 'cred-0123456789abcdef', [A, B], read)).toEqual([B]);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST http://hub.test/v1/sync/blobs/missing', `PUT http://hub.test/v1/sync/blobs/${B}`]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('an answer naming a hash outside the package is refused before any file is read', async () => {
    answer = { missing: [C] };
    const read = jest.fn(async () => Buffer.from('x'));
    await expect(uploadMissing('http://hub.test', 'cred-0123456789abcdef', [A, B], read)).rejects.toMatchObject({ code: 'hub_unavailable' });
    expect(read).not.toHaveBeenCalled();
  });

  it('a file missing on disk stops the publish (409), not a silent skip', async () => {
    answer = { missing: [A] };
    await expect(uploadMissing('http://hub.test', 'cred-0123456789abcdef', [A], async () => null)).rejects.toMatchObject({ code: 'site_media_missing' });
  });
});
