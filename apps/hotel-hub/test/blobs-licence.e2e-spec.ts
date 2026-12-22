import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { LICENCE_CACHE_MS, TenantLicenceService } from '../src/licensing/tenant-licence.service';
import { TenantsService } from '../src/tenants/tenants.service';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// POST /v1/sync/blobs/missing and PUT /v1/sync/blobs/:sha256 need a proven
// licence, not only the installation's credential: 403 module_not_licensed, as
// every other licensed route, with REAL signed answers from the fake Admin
// Panel. Each test names the mutation it catches:
//   M1 remove the licence check in BlobsController.tenantOf  -> every "403" test fails (204 / 200 instead)
//   M2 make that check true for every status                 -> same
//   M3 check the licence in put() only, not in missing()      -> every "403" test fails on the "missing" line

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('blobs-licence')]);
const SHA = createHash('sha256').update(PNG).digest('hex');
const ACTIVE = { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core'], limits: {} };
const NOT_LICENSED = [
  ['none (the Admin Panel does not know the client)', undefined],
  ['suspended', { status: 'suspended' }],
  ['expired', { status: 'expired' }],
] as const;

describe('blob upload needs a proven licence', () => {
  let app: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;
  let mediaDir: string;

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    mediaDir = await mkdtemp(join(tmpdir(), 'hub-blobs-licence-'));
    Object.assign(process.env, {
      HUB_ROOT_KEYSET: JSON.stringify(fake.rootKeySet),
      HUB_CENTRAL_ADMIN_URL: fake.url,
      HUB_CENTRAL_ADMIN_TOKEN: HUB_TOKEN,
      HUB_MEDIA_DIR: mediaDir,
    });
    const t = await createTestApp();
    app = t.app;
    db = t.testDb!;
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    await rm(mediaDir, { recursive: true, force: true });
    for (const k of ['HUB_ROOT_KEYSET', 'HUB_CENTRAL_ADMIN_URL', 'HUB_CENTRAL_ADMIN_TOKEN', 'HUB_MEDIA_DIR']) delete process.env[k];
  });

  beforeEach(() => db.truncate());
  afterEach(() => {
    app.get(TenantLicenceService).now = Date.now;
  });

  async function tenant(slug: string, answer?: Record<string, unknown>) {
    const clientId = randomUUID();
    const tenants = app.get(TenantsService);
    const { tenantId, code } = await tenants.create(clientId, slug);
    const { credential } = await tenants.pair({ code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain });
    if (answer) fake.setAnswer(clientId, answer);
    return { tenantId, clientId, auth: `Bearer ${credential}` };
  }

  const http = () => request(app.getHttpServer());
  const put = (auth: string) => http().put(`/v1/sync/blobs/${SHA}`).set('authorization', auth).set('content-type', 'image/png').send(PNG);
  const missing = (auth: string) => http().post('/v1/sync/blobs/missing').set('authorization', auth).send({ hashes: [SHA] });
  const refused = (res: request.Response) => expect([res.status, res.body.code]).toEqual([403, 'module_not_licensed']);
  const stored = async (tenantId: string) => (await db.pool.query('SELECT 1 FROM tenant_blob WHERE tenant_id = $1', [tenantId])).rowCount;

  it('an active tenant uploads and asks (positive control)', async () => {
    const { tenantId, auth } = await tenant('demo-hotel', ACTIVE);
    expect((await put(auth)).status).toBe(204);
    expect(await stored(tenantId)).toBe(1);
    expect((await missing(auth)).body).toEqual({ missing: [] });
  });

  // Catches M1 and M2.
  it.each(NOT_LICENSED)('a tenant whose licence is %s: upload and "missing" are 403 module_not_licensed, nothing is stored', async (_name, answer) => {
    const { tenantId, auth } = await tenant('demo-hotel', answer);
    refused(await put(auth));
    refused(await missing(auth));
    expect(await stored(tenantId)).toBe(0);
    expect((await db.pool.query('SELECT 1 FROM blob')).rowCount).toBe(0);
  });

  // Catches M1 and M2: the hub cannot verify the licence without its key set, so the tenant counts as `none`.
  it('without a key set to verify the licence with, the upload is 403', async () => {
    const { tenantId, auth } = await tenant('demo-hotel', ACTIVE);
    const keySet = process.env.HUB_ROOT_KEYSET;
    delete process.env.HUB_ROOT_KEYSET;
    try {
      refused(await put(auth));
    } finally {
      process.env.HUB_ROOT_KEYSET = keySet;
    }
    expect(await stored(tenantId)).toBe(0);
  });

  // Catches M1 and M2: an upload accepted while the licence ran is refused once a signed `suspended` has replaced it.
  it('a licence that is suspended later closes the upload', async () => {
    const { clientId, auth } = await tenant('demo-hotel', ACTIVE);
    expect((await put(auth)).status).toBe(204);
    fake.setAnswer(clientId, { status: 'suspended' });
    const at = Date.now() + LICENCE_CACHE_MS + 1_000;
    app.get(TenantLicenceService).now = () => at;
    refused(await put(auth));
  });

  // Control, no mutation of its own: the credential is still checked first, so an unknown one is 401, not 403.
  it('an unknown credential stays 401', async () => {
    expect((await put(`Bearer ${'x'.repeat(43)}`)).status).toBe(401);
    expect((await missing(`Bearer ${'x'.repeat(43)}`)).status).toBe(401);
  });
});
