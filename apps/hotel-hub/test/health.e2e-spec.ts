import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { migrate } from '../src/db/migrate';
import { createTestApp } from './app';
import { createScratchPool } from './db';

describe('hub /health', () => {
  let app: INestApplication;

  afterEach(async () => {
    await app?.close();
  });

  it('answers 200 with the database', async () => {
    ({ app } = await createTestApp());
    await request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' });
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
