import { Logger } from '@nestjs/common';
import { PgDialect } from 'drizzle-orm/pg-core';
import { ensureProperty } from '../../../test/auth-helpers';
import { createTestDb, type TestDb } from '../../../test/db';
import { assertOwnership } from '../heartbeat-payload';
import { MetricsContributor } from './metrics.contributor';

// Task 1: the H16 metrics, counted in SQL, one failing query dropping only its key.

const TODAY = `(now() AT TIME ZONE 'Europe/Belgrade')::date`;

describe('MetricsContributor', () => {
  let t: TestDb;
  let propertyId: string;
  let ratePlanId: string;
  let holderId: string;
  let reservationId: string;
  let seq = 0;

  const stateOf = (state: string) => ({ get: () => ({ snapshot: () => ({ state }) }) });
  const make = (db: unknown = t.db, moduleRef: unknown = stateOf('VALID')) =>
    new MetricsContributor(db as never, moduleRef as never);
  const metrics = async (c = make()) => ((await c.fields()).metrics ?? {}) as Record<string, number | string>;

  beforeAll(async () => {
    t = await createTestDb();
  });
  beforeEach(async () => {
    await t.truncate();
    propertyId = await ensureProperty(t);
    ratePlanId = (
      await t.pool.query<{ id: string }>(
        `INSERT INTO rate_plan (property_id, code, name) VALUES ($1, 'STD', '{"sr":"Standard"}'::jsonb) RETURNING id`,
        [propertyId],
      )
    ).rows[0].id;
    holderId = (
      await t.pool.query<{ id: string }>(
        `INSERT INTO guest (property_id, first_name, last_name) VALUES ($1, 'Gost', 'Test') RETURNING id`,
        [propertyId],
      )
    ).rows[0].id;
    reservationId = (
      await t.pool.query<{ id: string }>(
        `INSERT INTO reservation (property_id, number, source, holder_guest_id, status)
         VALUES ($1, 'R-2026-000001', 'front_desk', $2, 'confirmed') RETURNING id`,
        [propertyId, holderId],
      )
    ).rows[0].id;
    seq = 0;
  });
  afterAll(async () => {
    await t.close();
  });

  /** A stay on a fresh unit; `arrival` is a day offset from the property's today. */
  async function seedStay(status: string, arrival: number): Promise<void> {
    seq += 1;
    const unit = await t.pool.query<{ id: string }>(
      `INSERT INTO unit (property_id, name) VALUES ($1, $2) RETURNING id`,
      [propertyId, `U-${seq}`],
    );
    await t.pool.query(
      `INSERT INTO stay (property_id, reservation_id, unit_id, arrival, departure, adults, rate_plan_id, status)
       VALUES ($1, $2, $3, ${TODAY} + $4::int, ${TODAY} + $4::int + 3, 1, $5, $6)`,
      [propertyId, reservationId, unit.rows[0].id, arrival, ratePlanId, status],
    );
  }

  async function seedUser(email: string, active: boolean): Promise<void> {
    await t.pool.query(
      `INSERT INTO app_user (property_id, email, name, role, password_hash, active) VALUES ($1, $2, 'Korisnik', 'receptionist', 'x', $3)`,
      [propertyId, email, active],
    );
  }

  it('counts units, users, stays, arrivals, the business day lag and failed messages', async () => {
    // units: 5 stays below make 5 active units; one more inactive one.
    await seedStay('in_house', 0); // arrived today
    await seedStay('in_house', -1); // arrived yesterday
    await seedStay('expected', 0); // arrives today
    await seedStay('cancelled', 0); // never counts as an arrival
    await seedStay('expected', 1); // tomorrow
    await t.pool.query(`INSERT INTO unit (property_id, name, active) VALUES ($1, 'Stara', false)`, [propertyId]);
    await seedUser('a@hotel.test', true);
    await seedUser('b@hotel.test', true);
    await seedUser('c@hotel.test', false);
    await t.pool.query(`INSERT INTO business_day (property_id, day, status) VALUES ($1, ${TODAY} - 2, 'open')`, [propertyId]);
    for (const [i, status] of ['failed', 'failed', 'sent'].entries()) {
      await t.pool.query(
        `INSERT INTO outbox_message (property_id, channel, template, idempotency_key, payload, status, next_attempt_at)
         VALUES ($1, 'email', 'reservation_confirmed', $2, '{}'::jsonb, $3, now())`,
        [propertyId, `k${i}`, status],
      );
    }

    const got = await metrics();
    expect(got).toEqual({
      units_active: 5,
      users_active: 2,
      stays_in_house: 2,
      arrivals_today: 2,
      business_day_lag_days: 2,
      outbox_failed: 2,
      licence_state: 'VALID',
    });
    expect(Object.keys(got).length).toBeGreaterThanOrEqual(7);
    expect(() => assertOwnership('metrics', { metrics: got })).not.toThrow();
  });

  it('has a lag of 0 when the open day is today, and no value without an open day', async () => {
    await t.pool.query(`INSERT INTO business_day (property_id, day, status) VALUES ($1, ${TODAY}, 'open')`, [propertyId]);
    expect((await metrics()).business_day_lag_days).toBe(0);
    await t.pool.query(`DELETE FROM business_day`);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const got = await metrics();
    // L-4: a missing value is not a failure, so nothing is logged every five minutes.
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    expect(got).not.toHaveProperty('business_day_lag_days');
    expect(Object.keys(got).length).toBeGreaterThanOrEqual(6);
  });

  // The agreed fleet metrics (H16, docs/contracts/admin-panel.md): counts and the licence state only.
  // Exact list, so a new key (or one that carries guest data) fails here before it leaves the hotel.
  // product/manifest.json stays 0.1.0 (metric_types: []) until the owner publishes 0.2.0 with these keys.
  it('reports exactly the agreed metric keys and nothing else', async () => {
    await t.pool.query(`INSERT INTO business_day (property_id, day, status) VALUES ($1, ${TODAY}, 'open')`, [propertyId]);
    expect(Object.keys(await metrics()).sort()).toEqual(
      [
        'arrivals_today',
        'business_day_lag_days',
        'licence_state',
        'outbox_failed',
        'stays_in_house',
        'units_active',
        'users_active',
      ],
    );
  });

  it('leaves out only the metric whose query failed', async () => {
    await t.pool.query(`INSERT INTO business_day (property_id, day, status) VALUES ($1, ${TODAY}, 'open')`, [propertyId]);
    let calls = 0;
    const flaky = {
      transaction: (fn: (tx: unknown) => Promise<unknown>) =>
        ++calls === 2 ? Promise.reject(new Error('canceling statement due to statement timeout')) : t.db.transaction(fn as never),
    };
    const got = await metrics(make(flaky));
    expect(got).not.toHaveProperty('users_active');
    expect(Object.keys(got).sort()).toEqual(
      ['arrivals_today', 'business_day_lag_days', 'licence_state', 'outbox_failed', 'stays_in_house', 'units_active'].sort(),
    );
  });

  it('leaves out licence_state when the licence service cannot be reached, and keeps the counts', async () => {
    const got = await metrics(make(t.db, { get: () => { throw new Error('no provider'); } }));
    expect(got).not.toHaveProperty('licence_state');
    expect(Object.keys(got).length).toBeGreaterThanOrEqual(5);
  });

  it('sends nothing when every query fails', async () => {
    const dead = { transaction: () => Promise.reject(new Error('down')) };
    expect(await make(dead, { get: () => { throw new Error('x'); } }).fields()).toEqual({});
  });

  it('runs every count in a read-only transaction with a 2 s statement timeout', async () => {
    await t.pool.query(`INSERT INTO business_day (property_id, day, status) VALUES ($1, ${TODAY}, 'open')`, [propertyId]);
    const dialect = new PgDialect();
    const transactions: string[][] = [];
    const spying = {
      transaction: (fn: (tx: { execute(q: never): Promise<unknown> }) => Promise<unknown>) =>
        t.db.transaction((tx) => {
          const seen: string[] = [];
          transactions.push(seen);
          return fn({
            execute: (q: never) => {
              seen.push(dialect.sqlToQuery(q).sql);
              return tx.execute(q);
            },
          });
        }),
    };
    await make(spying).fields();
    expect(transactions.length).toBeGreaterThanOrEqual(6);
    for (const seen of transactions) {
      expect(seen.slice(0, 2)).toEqual(['SET TRANSACTION READ ONLY', 'SET LOCAL statement_timeout = 2000']);
      expect(seen.length).toBe(3);
    }
  });
});
