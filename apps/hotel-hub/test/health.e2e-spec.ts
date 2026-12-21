import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { migrate } from '../src/db/migrate';
import { createTestApp } from './app';
import { TenantLicenceService } from '../src/licensing/tenant-licence.service';
import { createScratchPool, type TestDb } from './db';

describe('hub /health', () => {
  let app: INestApplication;

  afterEach(async () => {
    await app?.close();
  });

  // The worker's database may hold tenants of an earlier spec, and the startup probe checks one of them against a hub
  // without licence settings. Emptied first: an outage of a tenant that no longer exists is not reported.
  it('answers 200 with the database', async () => {
    let testDb: TestDb | null;
    ({ app, testDb } = await createTestApp());
    await testDb!.truncate();
    await request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' });
  });

  // Follow-up of #18, A6: a production hub without its licence settings must show on /health (200 in the startup
  // grace, with the cause; 503 licence_never_verified after it).
  it('names a hub without licence settings once a tenant is checked', async () => {
    const saved = { url: process.env.HUB_CENTRAL_ADMIN_URL, token: process.env.HUB_CENTRAL_ADMIN_TOKEN };
    delete process.env.HUB_CENTRAL_ADMIN_URL;
    delete process.env.HUB_CENTRAL_ADMIN_TOKEN;
    try {
      let testDb: TestDb | null;
      ({ app, testDb } = await createTestApp());
      await testDb!.truncate();
      await testDb!.pool.query("INSERT INTO tenant (client_id, slug) VALUES (gen_random_uuid(), 'nepodesen')");
      await app.get(TenantLicenceService).probe();
      const res = await request(app.getHttpServer()).get('/health').expect(200);
      expect(res.body.adminPanel).toMatchObject({ reachable: false, message: expect.stringMatching(/^Provera licence na hubu nije podešena/) });
    } finally {
      if (saved.url !== undefined) process.env.HUB_CENTRAL_ADMIN_URL = saved.url;
      if (saved.token !== undefined) process.env.HUB_CENTRAL_ADMIN_TOKEN = saved.token;
    }
  });

  it('answers 503 without the database', async () => {
    // Nothing listens on port 1: every connection attempt is refused at once.
    const dead = new Pool({ connectionString: 'postgres://nobody:nothing@127.0.0.1:1/none', connectionTimeoutMillis: 1_000 });
    ({ app } = await createTestApp({ pool: dead }));
    const res = await request(app.getHttpServer()).get('/health').expect(503);
    expect(res.body).toMatchObject({ status: 'unavailable', reason: 'database_unreachable' });
  });
});

describe('hub migrations', () => {
  it('0001 applies on an empty database, and a second run does nothing', async () => {
    const pool = await createScratchPool('migrate');
    try {
      // Later tasks add 0002+; this spec pins 0001 first and the order by name.
      const applied = await migrate(pool);
      expect(applied[0]).toBe('0001_tenants.sql');
      expect(applied).toEqual([...applied].sort());
      expect(await migrate(pool)).toEqual([]);
      const { rows } = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'tenant' ORDER BY ordinal_position`,
      );
      expect(rows.map((r) => r.column_name)).toEqual([
        'id',
        'client_id',
        'slug',
        'public_key',
        'pairing_code_hash',
        'pairing_expires_at',
        'domain',
        'domain_verified_at',
        'created_at',
        // 0005_sites.sql (Task 11)
        'live_version',
      ]);
      // public_key and domain each name at most one tenant.
      const insert = `INSERT INTO tenant (client_id, slug, public_key, domain) VALUES (gen_random_uuid(), $1, $2, $3)`;
      await pool.query(insert, ['demo-hotel', 'pk_demo_hotel_2026_abcdef', 'demo-hotel.rs']);
      await expect(pool.query(insert, ['other', 'pk_demo_hotel_2026_abcdef', null])).rejects.toMatchObject({ code: '23505' });
      await expect(pool.query(insert, ['other', null, 'demo-hotel.rs'])).rejects.toMatchObject({ code: '23505' });
    } finally {
      await pool.end();
    }
  });

  it('an applied migration edited afterwards stops the start and is named', async () => {
    const pool = await createScratchPool('edited');
    try {
      await migrate(pool);
      await pool.query(`UPDATE schema_migrations SET content_hash = 'x' WHERE name = '0001_tenants.sql'`);
      await expect(migrate(pool)).rejects.toThrow(/migration 0001_tenants\.sql was edited/);
    } finally {
      await pool.end();
    }
  });
});
