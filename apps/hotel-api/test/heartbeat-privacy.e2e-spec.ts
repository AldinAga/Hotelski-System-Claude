import { randomBytes } from 'node:crypto';
import { ActivationService } from '../src/licensing/activation.service';
import { CentralAdminClient } from '../src/licensing/central-admin.client';
import { LicenceService } from '../src/licensing/licence.service';
import { parseRootKeySet, type LicensingConfig } from '../src/licensing/licensing.config';
import { SecretBox } from '../src/licensing/secret-box';
import { ServerErrors } from '../src/licensing/server-errors';
import { createTestApp, type TestApp } from './app';
import { ensureProperty, seedUser } from './auth-helpers';
import { startFakeCentralAdmin, type FakeCentralAdmin } from './fake-central-admin';

// Review Focus 2 (heartbeat half): counts and states leave the hotel, never a
// guest, folio or user value. Beats come from the real app over a seeded hotel.

const SEEDED = {
  guestFirst: 'Zdravkolina',
  guestLast: 'Pekmezovic',
  guestEmail: 'zdravkolina.pekmezovic@gost.example',
  guestPhone: '+381641234567',
  folioLine: 'Minibar Zdravkolina Pekmezovic',
  userName: 'Vlasnica Tajnic',
  userEmail: 'vlasnica.tajnic@hotel.example',
  guestNote: 'alergija na kikiriki',
};

describe('heartbeat privacy (e2e)', () => {
  let fake: FakeCentralAdmin;
  let ta: TestApp;
  let config: LicensingConfig;

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    config = {
      client: new CentralAdminClient({ baseUrl: fake.url, allowHttp: true }),
      rootKeySet: parseRootKeySet(JSON.stringify(fake.rootKeySet)),
      secretBox: new SecretBox(randomBytes(32)),
      now: () => new Date(),
    };
    ta = await createTestApp({ licensing: config });
  });
  beforeEach(async () => {
    await ta.reset();
  });
  afterAll(async () => {
    await ta?.app.close();
    await fake.close();
  });

  async function seedHotel(): Promise<void> {
    const pool = ta.testDb.pool;
    const propertyId = await ensureProperty(ta.testDb);
    const owner = await seedUser(ta.testDb, 'owner', { email: SEEDED.userEmail });
    await pool.query(`UPDATE app_user SET name = $2 WHERE id = $1`, [owner.id, SEEDED.userName]);
    const guest = (
      await pool.query<{ id: string }>(
        `INSERT INTO guest (property_id, first_name, last_name, email, phone, note) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [propertyId, SEEDED.guestFirst, SEEDED.guestLast, SEEDED.guestEmail, SEEDED.guestPhone, SEEDED.guestNote],
      )
    ).rows[0].id;
    const plan = (
      await pool.query<{ id: string }>(
        `INSERT INTO rate_plan (property_id, code, name) VALUES ($1, 'STD', '{"sr":"Standard"}'::jsonb) RETURNING id`,
        [propertyId],
      )
    ).rows[0].id;
    const unit = (
      await pool.query<{ id: string }>(`INSERT INTO unit (property_id, name) VALUES ($1, 'Soba 1') RETURNING id`, [propertyId])
    ).rows[0].id;
    const reservation = (
      await pool.query<{ id: string }>(
        `INSERT INTO reservation (property_id, number, source, holder_guest_id, status)
         VALUES ($1, 'R-2026-000001', 'front_desk', $2, 'confirmed') RETURNING id`,
        [propertyId, guest],
      )
    ).rows[0].id;
    const stay = (
      await pool.query<{ id: string }>(
        `INSERT INTO stay (property_id, reservation_id, unit_id, arrival, departure, adults, rate_plan_id, status)
         VALUES ($1, $2, $3, current_date, current_date + 2, 1, $4, 'in_house') RETURNING id`,
        [propertyId, reservation, unit, plan],
      )
    ).rows[0].id;
    const folio = (
      await pool.query<{ id: string }>(
        `INSERT INTO folio (property_id, stay_id, reservation_id) VALUES ($1, $2, $3) RETURNING id`,
        [propertyId, stay, reservation],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, business_date, source_type)
       VALUES ($1, $2, 'service', $3, 123456, current_date, 'manual')`,
      [propertyId, folio, SEEDED.folioLine],
    );
    // A failed message holds the guest's address in recipient and payload.
    await pool.query(
      `INSERT INTO outbox_message (property_id, channel, template, idempotency_key, reservation_id, recipient, payload, status, next_attempt_at, last_error)
       VALUES ($1, 'email', 'reservation_confirmed', 'k1', $2, $3, $4::jsonb, 'failed', now(), $5)`,
      [propertyId, reservation, SEEDED.guestEmail, JSON.stringify({ name: SEEDED.guestFirst }), `550 no such user ${SEEDED.guestEmail}`],
    );
  }

  it('sends counts and states for three beats and none of the seeded values', async () => {
    await ta.app.get(ActivationService).activate(fake.issueCode());
    const licence = ta.app.get(LicenceService);
    await licence.reload();
    await seedHotel();

    await licence.heartbeat();
    // An error whose message quotes a guest: only the count may leave.
    ServerErrors.emit({
      kind: 'http_5xx',
      error: new Error(`duplicate key value (${SEEDED.guestEmail})`),
      route: '/gosti/:id',
    });
    await licence.heartbeat();
    await licence.heartbeat();

    const bodies = fake.requests.filter((r) => r.path === '/v1/heartbeat').map((r) => r.body);
    expect(bodies).toHaveLength(3);
    for (const raw of bodies) {
      const body = JSON.parse(raw) as Record<string, unknown>;
      // Owned keys only, at least five of them present.
      expect(Object.keys(body).length).toBeGreaterThanOrEqual(5);
      expect(Object.keys(body).sort()).toEqual(
        ['errorCount', 'metrics', 'protocolVersion', 'seq', 'services', 'uptimeSec', 'version'],
      );
      expect(body.services).toEqual({ db: 'ok', outbox: 'degraded' });
      // Strict: exactly these keys inside metrics (the lag exists only while a business day is open).
      const { business_day_lag_days: lag, ...counts } = body.metrics as Record<string, unknown>;
      expect(counts).toEqual({
        units_active: 1,
        users_active: 1,
        stays_in_house: 1,
        arrivals_today: expect.any(Number),
        outbox_failed: 1,
        licence_state: 'VALID',
      });
      if (lag !== undefined) expect(typeof lag).toBe('number');
      for (const value of Object.values(SEEDED)) expect(raw).not.toContain(value);
      for (const word of ['Zdravkolina', 'Pekmezovic', 'Tajnic', 'kikiriki', '381641234567', 'example']) {
        expect(raw).not.toContain(word);
      }
    }
    expect(bodies.map((raw) => (JSON.parse(raw) as { errorCount: number }).errorCount)).toEqual([0, 1, 0]);
  });
});
