import { BlobsController } from './blobs.controller';

// The blob routes are closed when the licence cannot be read (database down): the request fails, nothing is stored.
//
//   Mutation: in tenantOf() wrap the licence call in a try/catch that falls through to `return installation.tenantId`
//             -> both tests fail (storeBlob / missing are reached).

function build(modules: jest.Mock) {
  const tenants = { authenticate: jest.fn(async () => ({ tenantId: 't1' })) };
  const sites = { missing: jest.fn(async () => ({ missing: [] })), storeBlob: jest.fn(async () => undefined) };
  const controller = new BlobsController(tenants as never, sites as never, { modules } as never);
  return { controller, sites };
}

describe('BlobsController when the licence check throws', () => {
  const down = () => jest.fn(async () => Promise.reject(new Error('database down')));

  it('PUT: refused, nothing is stored', async () => {
    const { controller, sites } = build(down());
    await expect(controller.put('Bearer abc', 'a'.repeat(64), { body: Buffer.from('x') } as never)).rejects.toThrow('database down');
    expect(sites.storeBlob).not.toHaveBeenCalled();
  });

  it('POST missing: refused, nothing is answered', async () => {
    const { controller, sites } = build(down());
    await expect(controller.missing('Bearer abc', { hashes: [] })).rejects.toThrow('database down');
    expect(sites.missing).not.toHaveBeenCalled();
  });
});
