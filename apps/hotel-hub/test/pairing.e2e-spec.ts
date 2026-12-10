import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { runTenantCli } from '../src/tenants/tenant-cli';
import { TenantsService } from '../src/tenants/tenants.service';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, startFakeCentralAdmin } from './fake-central-admin';

const FAILED = { code: 'pairing_failed', message: 'Uparivanje nije uspelo. Proverite kod i licencu.', details: null };

describe('POST /v1/pair and tenant-cli', () => {
  let app: INestApplication;
  let db: TestDb;
  let fake: FakeCentralAdmin;

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    process.env.HUB_ROOT_KEYSET = JSON.stringify(fake.rootKeySet);
    process.env.HUB_PUBLIC_URL = 'http://192.168.1.199:4211';
    const t = await createTestApp();
    app = t.app;
    db = t.testDb!;
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    delete process.env.HUB_ROOT_KEYSET;
    delete process.env.HUB_PUBLIC_URL;
  });

  beforeEach(() => db.truncate());

  async function cli(...args: string[]): Promise<{ exit: number; out: string }> {
    const lines: string[] = [];
    const exit = await runTenantCli(args, app.get(TenantsService), (l) => lines.push(l));
    return { exit, out: lines.join('\n') };
  }

  /** tenant-cli create; returns the printed code. */
  async function createTenant(clientId: string, slug: string): Promise<string> {
    const { exit, out } = await cli('create', '--client-id', clientId, '--slug', slug);
    expect(exit).toBe(0);
    return /: (\S+)$/.exec(out)![1];
  }

  const pair = (body: unknown) => request(app.getHttpServer()).post('/v1/pair').send(body as object);

  it('a valid code pairs once: credential, slug and public URL; the same code again is 401 pairing_failed', async () => {
    const clientId = randomUUID();
    const code = await createTenant(clientId, 'demo-hotel');
    const installationId = randomUUID();
    const body = { code, licence: fake.licence({ client_id: clientId, installation_id: installationId }), keyChain: fake.keyChain };

    const ok = await pair(body).expect(201);
    expect(ok.body).toEqual({ credential: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), tenantSlug: 'demo-hotel', publicBaseUrl: 'http://192.168.1.199:4211' });
    // Only the hash is kept, and the code is spent.
    const { rows } = await db.pool.query('SELECT installation_id, credential_hash FROM installation');
    expect(rows).toEqual([{ installation_id: installationId, credential_hash: createHash('sha256').update(ok.body.credential).digest('hex') }]);
    const tenant = await db.pool.query('SELECT pairing_code_hash FROM tenant');
    expect(tenant.rows).toEqual([{ pairing_code_hash: null }]);

    const again = await pair(body).expect(401);
    expect(again.body).toEqual(FAILED);
  });

  it('another client, a broken signature, a licence without its key chain and an unknown code all give the same 401; the code still pairs after them', async () => {
    const clientId = randomUUID();
    const code = await createTenant(clientId, 'demo-hotel');
    const failures = [
      { code, licence: fake.licence({ client_id: randomUUID() }), keyChain: fake.keyChain },
      { code, licence: fake.licence({ client_id: clientId }, 'foreign'), keyChain: fake.keyChain },
      { code, licence: fake.licence({ client_id: clientId }), keyChain: [] },
      { code: `${code}x`, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain },
      { code },
    ];
    for (const body of failures) {
      const res = await pair(body).expect(401);
      expect(res.body).toEqual(FAILED);
    }
    await pair({ code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain }).expect(201);
  });

  it('an expired code gives the same 401; the same code inside its 24 h pairs', async () => {
    const clientId = randomUUID();
    const code = await createTenant(clientId, 'demo-hotel');
    const { rows } = await db.pool.query(`SELECT pairing_expires_at > now() + interval '23 hours 59 minutes' AS fresh FROM tenant`);
    expect(rows).toEqual([{ fresh: true }]);
    const body = { code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain };
    await db.pool.query(`UPDATE tenant SET pairing_expires_at = now() - interval '1 second'`);
    const expired = await pair(body).expect(401);
    expect(expired.body).toEqual(FAILED);
    await db.pool.query(`UPDATE tenant SET pairing_expires_at = now() + interval '1 hour'`);
    await pair(body).expect(201);
  });

  it('pairing again (rotate-code) revokes the previous credential; revoke-installation revokes the live one', async () => {
    const clientId = randomUUID();
    const first = await pair({ code: await createTenant(clientId, 'demo-hotel'), licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain }).expect(201);
    const rotated = await cli('rotate-code', '--slug', 'demo-hotel');
    expect(rotated.exit).toBe(0);
    const code = /: (\S+)$/.exec(rotated.out)![1];
    const second = await pair({ code, licence: fake.licence({ client_id: clientId }), keyChain: fake.keyChain }).expect(201);

    const tenants = app.get(TenantsService);
    expect(await tenants.authenticate(first.body.credential)).toBeNull();
    expect(await tenants.authenticate(second.body.credential)).not.toBeNull();

    expect(await cli('revoke-installation', '--slug', 'demo-hotel')).toEqual({ exit: 0, out: 'demo-hotel: installation credential revoked.' });
    expect(await tenants.authenticate(second.body.credential)).toBeNull();
  });

  it('tenant-cli refuses bad arguments and unknown tenants', async () => {
    expect((await cli('create', '--client-id', 'not-a-uuid', '--slug', 'demo')).exit).toBe(2);
    expect((await cli('create', '--client-id', randomUUID(), '--slug', 'Bad Slug')).exit).toBe(2);
    expect((await cli('drop', '--slug', 'demo')).exit).toBe(2);
    expect(await cli('rotate-code', '--slug', 'nobody')).toEqual({ exit: 1, out: 'No tenant nobody.' });
    const { rows } = await db.pool.query('SELECT count(*)::int AS n FROM tenant');
    expect(rows).toEqual([{ n: 0 }]);
  });
});
