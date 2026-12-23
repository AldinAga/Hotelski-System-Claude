import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { ActivationService } from '../src/licensing/activation.service';
import { CentralAdminClient } from '../src/licensing/central-admin.client';
import { expiryWarningFor, LicenceService } from '../src/licensing/licence.service';
import { LicenceStore } from '../src/licensing/licence.store';
import { parseRootKeySet, type LicensingConfig } from '../src/licensing/licensing.config';
import { SecretBox } from '../src/licensing/secret-box';
import type { UserRole } from '../src/db/schema';
import { createTestApp, type TestApp } from './app';
import { ensureProperty, seedUser, sessionCookieFor } from './auth-helpers';
import { startFakeCentralAdmin, type FakeCentralAdmin } from './fake-central-admin';

const DAY_MS = 86_400_000;
const TARGET = {
  version: '0.3.0',
  channel: 'beta' as const,
  artifacts: [{ name: 'hotel', ref: 'registry.example.test/hotel:0.3.0', digest: `sha256:${'c'.repeat(64)}` }],
  protocolMin: 1,
  protocolMax: 1,
  notes: 'Nova verzija.',
};

// Review Focus 6: the licence details are for owner and manager, true in every licence state,
// and the usage numbers are the real active unit and user counts.
describe('GET /licence/details (e2e)', () => {
  let fake: FakeCentralAdmin;
  let ta: TestApp;
  let clock: Date;
  let config: LicensingConfig;

  const details = async (role: UserRole | 'anonymous', cookies: Record<string, string>) => {
    const req = request(ta.app.getHttpServer()).get('/licence/details');
    return role === 'anonymous' ? req : req.set('Cookie', cookies[role]);
  };

  /** One user per role (plus an inactive receptionist), as cookies. */
  async function signedIn(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const role of ['owner', 'manager', 'receptionist', 'housekeeping'] as const) {
      out[role] = await sessionCookieFor(ta.app, (await seedUser(ta.testDb, role)).id);
    }
    await seedUser(ta.testDb, 'receptionist', { active: false });
    return out;
  }

  /** `active` active units and one inactive one. */
  async function seedUnits(active: number): Promise<void> {
    const propertyId = await ensureProperty(ta.testDb);
    for (let i = 0; i < active; i += 1) {
      await ta.testDb.pool.query(`INSERT INTO unit (property_id, name) VALUES ($1, $2)`, [propertyId, `Soba ${i + 1}`]);
    }
    await ta.testDb.pool.query(`INSERT INTO unit (property_id, name, active) VALUES ($1, 'Stara soba', false)`, [propertyId]);
  }

  async function activate(limits: Record<string, number | null> = { rooms: 5, users: 4 }): Promise<void> {
    await ta.app.get(ActivationService).activate(fake.issueCode({ licence: { limits, expiry_mode: 'safe_mode' } }));
    await ta.app.get(LicenceService).reload();
  }

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    clock = new Date();
    config = {
      client: new CentralAdminClient({ baseUrl: fake.url, allowHttp: true }),
      rootKeySet: parseRootKeySet(JSON.stringify(fake.rootKeySet)),
      secretBox: new SecretBox(randomBytes(32)),
      now: () => clock,
    };
    ta = await createTestApp({ licensing: config });
  });
  beforeEach(async () => {
    clock = new Date();
    await ta.reset();
  });
  afterAll(async () => {
    await ta?.app.close();
    await fake.close();
  });

  it('answers 401 without a session', async () => {
    await activate();
    expect((await details('anonymous', {})).status).toBe(401);
  });

  it('refuses receptionist and housekeeping with 403 forbidden_role, while owner and manager get the details in the same state', async () => {
    await activate();
    await seedUnits(3);
    const cookies = await signedIn();

    for (const role of ['receptionist', 'housekeeping'] as const) {
      const res = await details(role, cookies);
      expect([role, res.status, res.body.code]).toEqual([role, 403, 'forbidden_role']);
      // Nothing of the details leaks in the refusal.
      expect(JSON.stringify(res.body)).not.toContain('installationId');
    }
    for (const role of ['owner', 'manager'] as const) {
      const res = await details(role, cookies);
      expect([role, res.status, res.body.state]).toEqual([role, 200, 'VALID']);
    }
  });

  it('VALID: installation id, dates, modules and limits with usage equal to the active units and users', async () => {
    await activate({ rooms: 5, users: 4 });
    await seedUnits(3);
    const cookies = await signedIn(); // owner, manager, receptionist, housekeeping active; one receptionist inactive
    const record = (await ta.app.get(LicenceStore).get())!;

    const res = await details('owner', cookies);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      installationId: record.installationId,
      state: 'VALID',
      reason: null,
      validUntil: record.envelope.payload.valid_until,
      graceUntil: record.envelope.payload.grace_until,
      expiryMode: record.envelope.payload.expiry_mode,
      subscriptionStatus: record.envelope.payload.subscription_status,
      modules: ['hotel.core'],
      limits: [
        { key: 'rooms', limit: 5, used: 3 },
        { key: 'users', limit: 4, used: 4 },
      ],
      lastContactAt: null,
      update: null,
      telemetryRefusal: null,
    });
    // The same for a manager.
    expect((await details('manager', cookies)).body).toEqual(res.body);
    // No key material or signature in it.
    const text = JSON.stringify(res.body);
    for (const secret of ['signature', 'private', 'seed', 'key_id']) expect(text).not.toContain(secret);
  });

  it('usage follows the data: a new unit and a deactivated user change the numbers', async () => {
    await activate();
    await seedUnits(2);
    const cookies = await signedIn();
    expect((await details('owner', cookies)).body.limits).toEqual([
      { key: 'rooms', limit: 5, used: 2 },
      { key: 'users', limit: 4, used: 4 },
    ]);
    await ta.testDb.pool.query(`UPDATE app_user SET active = false WHERE role = 'housekeeping'`);
    await ta.testDb.pool.query(
      `INSERT INTO unit (property_id, name) VALUES ((SELECT id FROM property LIMIT 1), 'Nova soba')`,
    );
    expect((await details('owner', cookies)).body.limits).toEqual([
      { key: 'rooms', limit: 5, used: 3 },
      { key: 'users', limit: 4, used: 3 },
    ]);
  });

  it('an unlimited limit is null, and a limit that is not measured has used null', async () => {
    await activate({ rooms: null, users: 4, devices: 2 });
    await seedUnits(1);
    const cookies = await signedIn();
    expect((await details('owner', cookies)).body.limits).toEqual([
      { key: 'rooms', limit: null, used: 1 },
      { key: 'users', limit: 4, used: 4 },
      { key: 'devices', limit: 2, used: null },
    ]);
  });

  it('lastContactAt is the time of the last heartbeat the centre answered, and update is the stored target without its artifacts', async () => {
    await activate();
    const cookies = await signedIn();
    expect((await details('owner', cookies)).body).toMatchObject({ lastContactAt: null, update: null });

    await ta.app.get(LicenceService).heartbeat();
    await ta.app.get(LicenceStore).setUpdateTarget(TARGET);
    const res = await details('owner', cookies);
    expect(res.body.lastContactAt).toBe(clock.toISOString());
    expect(res.body.update).toEqual({ version: '0.3.0', channel: 'beta', notes: 'Nova verzija.' });
  });

  // M3: a centre that refuses the full heartbeat body must not look healthy on the hotel's own screen.
  it('telemetryRefusal names the code the centre refused the full heartbeat with, since when, and clears once it takes the body again', async () => {
    await activate();
    const cookies = await signedIn();
    const service = ta.app.get(LicenceService);
    try {
      fake.setHeartbeatMode('legacy'); // 422 unknown_field to every full body
      const refusedAt = clock;
      await service.heartbeat();
      const res = await details('owner', cookies);
      expect(res.body.telemetryRefusal).toEqual({ code: 'unknown_field', since: refusedAt.toISOString() });
      // The licence itself is fine and still renews through the short body.
      expect(res.body).toMatchObject({ state: 'VALID', lastContactAt: refusedAt.toISOString() });
      // Only owner and manager see it.
      expect((await details('receptionist', cookies)).status).toBe(403);

      fake.setHeartbeatMode('phase3');
      clock = new Date(clock.getTime() + 7 * 3_600_000);
      await service.heartbeat();
      expect((await details('owner', cookies)).body.telemetryRefusal).toBeNull();
    } finally {
      fake.setHeartbeatMode('phase3');
    }
  });

  it('NOT_ACTIVATED: the owner still gets an answer, with nothing in it', async () => {
    await ta.app.get(LicenceService).reload();
    const cookies = await signedIn();
    const res = await details('owner', cookies);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      installationId: null,
      state: 'NOT_ACTIVATED',
      reason: 'not_activated',
      validUntil: null,
      graceUntil: null,
      expiryMode: null,
      subscriptionStatus: null,
      modules: [],
      limits: [],
      lastContactAt: null,
      update: null,
      telemetryRefusal: null,
    });
    // The control: a receptionist is still refused in this state.
    expect((await details('receptionist', cookies)).status).toBe(403);
  });

  it('EXPIRED: still answers, with the modules and the real usage', async () => {
    await activate();
    await seedUnits(2);
    const cookies = await signedIn();
    clock = new Date(clock.getTime() + 40 * DAY_MS); // past grace_until (issue + 37 days)
    const res = await details('owner', cookies);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      state: 'EXPIRED',
      modules: ['hotel.core'],
      limits: [
        { key: 'rooms', limit: 5, used: 2 },
        { key: 'users', limit: 4, used: 4 },
      ],
    });
    expect(res.body.installationId).toEqual(expect.any(String));
  });

  it('INVALID: still answers and names the reason, with no modules', async () => {
    await activate();
    const cookies = await signedIn();
    const root = config.rootKeySet;
    (config as { rootKeySet: unknown }).rootKeySet = null; // the pinned root is gone: nothing can be verified
    try {
      await ta.app.get(LicenceService).reload();
      const res = await details('owner', cookies);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ state: 'INVALID', reason: 'licensing_not_configured', modules: [], limits: [] });
      expect(res.body.installationId).toEqual(expect.any(String));
    } finally {
      (config as { rootKeySet: unknown }).rootKeySet = root;
    }
  });

  // The details route adds nothing to GET /licence: it is master's snapshot (expiryMode, and for a VALID licence
  // daysLeft and expiryWarning, come from master's LicenceService), with no installation id, usage or update.
  it('GET /licence is master snapshot for every role, without the fields only /licence/details has', async () => {
    await activate({ rooms: 5, users: 4 });
    const cookies = await signedIn();
    const payload = (await ta.app.get(LicenceStore).get())!.envelope.payload;
    const daysLeft = Math.ceil((Date.parse(payload.valid_until) - clock.getTime()) / DAY_MS);
    const expected = {
      activated: true,
      state: 'VALID',
      modules: ['hotel.core'],
      limits: { rooms: 5, users: 4 },
      validUntil: payload.valid_until,
      graceUntil: payload.grace_until,
      expiryMode: 'safe_mode',
      subscriptionStatus: payload.subscription_status,
      daysLeft,
      expiryWarning: expiryWarningFor(daysLeft),
    };
    for (const role of ['owner', 'manager', 'receptionist', 'housekeeping'] as const) {
      const res = await request(ta.app.getHttpServer()).get('/licence').set('Cookie', cookies[role]);
      expect([role, res.status]).toEqual([role, 200]);
      expect(res.body).toEqual(expected);
      // Nothing that names this installation or anything else: no ids, usage, contact time or update.
      for (const absent of ['installationId', 'used', 'lastContactAt', 'update', 'telemetryRefusal', 'signature']) {
        expect(JSON.stringify(res.body)).not.toContain(absent);
      }
    }
  });
});
