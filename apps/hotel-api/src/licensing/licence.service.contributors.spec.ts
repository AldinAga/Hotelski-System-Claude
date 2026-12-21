import { randomBytes } from 'node:crypto';
import { createTestDb, type TestDb } from '../../test/db';
import { startFakeCentralAdmin, type FakeCentralAdmin } from '../../test/fake-central-admin';
import { AuditService } from '../common/audit.service';
import { ActivationService } from './activation.service';
import { CentralAdminClient } from './central-admin.client';
import { type HeartbeatAnswer, type HeartbeatContributor } from './heartbeat-payload';
import { LicenceService } from './licence.service';
import { LicenceStore } from './licence.store';
import { parseRootKeySet, type LicensingConfig } from './licensing.config';
import { SecretBox } from './secret-box';

// Task 0: the contributor seam of the heartbeat as LicenceService drives it, and
// the store accessors the later lanes (updates, crash) build on.

const TARGET = {
  version: '0.3.0',
  channel: 'stable' as const,
  artifacts: [{ name: 'hotel', ref: 'registry.example.test/hotel:0.3.0', digest: `sha256:${'b'.repeat(64)}` }],
  protocolMin: 1,
  protocolMax: 1,
  notes: null,
};

describe('LicenceService with heartbeat contributors', () => {
  let t: TestDb;
  let fake: FakeCentralAdmin;
  let store: LicenceStore;
  let config: LicensingConfig;
  let clock: Date;
  let service: LicenceService;

  const bodies = () =>
    fake.requests.filter((r) => r.path === '/v1/heartbeat').map((r) => JSON.parse(r.body) as Record<string, unknown>);

  function recording(name: string, fields: object, acked: HeartbeatAnswer[] = []): HeartbeatContributor {
    return {
      name,
      fields: async () => fields as never,
      acknowledged: async (answer) => {
        acked.push(answer);
      },
    };
  }

  function serviceWith(contributors: HeartbeatContributor[]): LicenceService {
    return new LicenceService(store, config, contributors);
  }

  beforeAll(async () => {
    t = await createTestDb();
  });
  beforeEach(async () => {
    fake = await startFakeCentralAdmin();
    await t.truncate();
    store = new LicenceStore(t.db);
    clock = new Date();
    config = {
      client: new CentralAdminClient({ baseUrl: fake.url, allowHttp: true }),
      rootKeySet: parseRootKeySet(JSON.stringify(fake.rootKeySet)),
      secretBox: new SecretBox(randomBytes(32)),
      now: () => clock,
    };
    await new ActivationService(t.db, store, new AuditService(), config).activate(fake.issueCode());
    service = serviceWith([]);
    await service.reload();
  });
  afterEach(async () => {
    service.stop();
    await fake.close();
  });
  afterAll(async () => {
    await t.close();
  });

  it('the fields of every contributor are in the body next to the core ones', async () => {
    service = serviceWith([
      recording('telemetry', { uptimeSec: 12, services: { db: 'ok' }, errorCount: 0 }),
      recording('metrics', { metrics: { units_active: 3 } }),
      recording('update', {}),
    ]);
    await service.reload();
    await service.heartbeat();
    const [body] = bodies();
    expect(Object.keys(body).sort()).toEqual(
      ['errorCount', 'metrics', 'protocolVersion', 'seq', 'services', 'uptimeSec', 'version'].sort(),
    );
    expect(body.metrics).toEqual({ units_active: 3 });
    expect(fake.heartbeats()).toHaveLength(1);
  });

  it('a contributor that throws does not stop the beat or the licence renewal', async () => {
    const boom: HeartbeatContributor = {
      name: 'telemetry',
      fields: async () => {
        throw new Error('db down');
      },
    };
    service = serviceWith([boom, recording('metrics', { metrics: { users_active: 2 } })]);
    await service.reload();
    fake.setLicence({ modules: ['hotel.core', 'hotel.folio'] });
    await service.heartbeat();
    expect(bodies()).toHaveLength(1);
    expect(bodies()[0].metrics).toEqual({ users_active: 2 });
    expect((await store.get())!.envelope.payload.revision).toBe(2);
  });

  it('a contributor that sends a field it does not own sends nothing at all, and the beat still goes', async () => {
    const acked: HeartbeatAnswer[] = [];
    service = serviceWith([
      recording('telemetry', { uptimeSec: 1, lastBackupAt: '2026-12-08T10:00:00Z', metrics: { guest: 'Petar' } }, acked),
    ]);
    await service.reload();
    await service.heartbeat();
    const [body] = bodies();
    expect(Object.keys(body).sort()).toEqual(['protocolVersion', 'seq', 'version']);
    expect(JSON.stringify(body)).not.toContain('Petar');
    expect(fake.heartbeats()).toHaveLength(1);
  });

  describe('acknowledged', () => {
    it('is called on every contributor after a 200, with the parsed answer', async () => {
      const a: HeartbeatAnswer[] = [];
      const b: HeartbeatAnswer[] = [];
      fake.setHeartbeatAnswer({ releaseChannel: 'beta', target: TARGET });
      service = serviceWith([recording('telemetry', { uptimeSec: 1 }, a), recording('update', {}, b)]);
      await service.reload();
      await service.heartbeat();
      expect(a).toHaveLength(1);
      expect(b).toHaveLength(1);
      expect(a[0]).toMatchObject({ latestRevision: 1, releaseChannel: 'beta', target: TARGET });
    });

    it('is not called after a refusal or an unreachable centre', async () => {
      const a: HeartbeatAnswer[] = [];
      service = serviceWith([recording('telemetry', { uptimeSec: 1 }, a)]);
      await service.reload();
      fake.setRefusal({ status: 403, code: 'installation_revoked' });
      await service.heartbeat();
      fake.setRefusal(null);
      fake.setDown(true);
      await service.heartbeat();
      expect(bodies()).toHaveLength(2);
      expect(a).toEqual([]);
      fake.setDown(false);
      await service.heartbeat();
      expect(a).toHaveLength(1);
    });

    it('a contributor whose acknowledged throws does not stop the others or the renewal', async () => {
      const b: HeartbeatAnswer[] = [];
      const bad: HeartbeatContributor = {
        name: 'telemetry',
        fields: async () => ({ uptimeSec: 1 }),
        acknowledged: async () => {
          throw new Error('bug');
        },
      };
      service = serviceWith([bad, recording('update', {}, b)]);
      await service.reload();
      fake.setLicence({ modules: ['hotel.core', 'hotel.folio'] });
      await service.heartbeat();
      expect(b).toHaveLength(1);
      expect((await store.get())!.envelope.payload.revision).toBe(2);
    });

    it('is not called for a beat that went out as {version} only: the contributors\' fields were not delivered', async () => {
      const a: HeartbeatAnswer[] = [];
      fake.setHeartbeatMode('legacy');
      service = serviceWith([recording('telemetry', { uptimeSec: 1, errorCount: 4 }, a)]);
      await service.reload();
      await service.heartbeat();
      expect(bodies()).toHaveLength(2);
      expect(Object.keys(bodies()[1])).toEqual(['version']);
      expect(a).toEqual([]);
    });
  });

  describe('LicenceStore accessors for the platform state (migration 0020)', () => {
    it('nextHeartbeatSeq returns max(taken + 1, floor), the floor cut 500,000 above the last ACCEPTED seq, and persists it', async () => {
      expect(await store.nextHeartbeatSeq(0)).toBe(1);
      expect(await store.nextHeartbeatSeq(0)).toBe(2);
      expect(await store.nextHeartbeatSeq(500_000)).toBe(500_000);
      expect(await store.nextHeartbeatSeq(500_000)).toBe(500_001);
      // A floor far above is cut at accepted + 500,000 (CA: seq <= stored + 1,000,000).
      await t.pool.query('UPDATE installation_licence SET heartbeat_seq = 10, heartbeat_seq_accepted = 10');
      expect(await store.nextHeartbeatSeq(5_000_000)).toBe(500_010);
      const { rows } = await t.pool.query('SELECT heartbeat_seq, heartbeat_seq_accepted FROM installation_licence');
      expect(Number(rows[0].heartbeat_seq)).toBe(500_010);
      expect(Number(rows[0].heartbeat_seq_accepted)).toBe(10);
    });

    // Review finding (26.11.2027): taken seq values of failed sends used to move the window, so after a few
    // failures past 1,000,000 minutes every beat was "first counted" above 1,000,000 and refused for ever.
    it('taken seq values that never reached the centre do not move the window; acceptHeartbeatSeq does, and never back', async () => {
      const floor = 1_200_000; // minutes since 2026-01-01 in 2028
      const taken: number[] = [];
      for (let i = 0; i < 5; i++) taken.push(await store.nextHeartbeatSeq(floor + i * 5));
      // All within the first-counted window of a centre that has counted nothing yet, and all different.
      expect(Math.max(...taken)).toBeLessThanOrEqual(1_000_000);
      expect(new Set(taken).size).toBe(5);
      await store.acceptHeartbeatSeq(taken[4]);
      const next = await store.nextHeartbeatSeq(floor + 30);
      // The floor is cut at accepted + 500,000: inside the centre's window of accepted + 1,000,000.
      expect(next).toBe(taken[4] + 500_000);
      expect(next - taken[4]).toBeLessThanOrEqual(1_000_000);
      await store.acceptHeartbeatSeq(3);
      const { rows } = await t.pool.query('SELECT heartbeat_seq_accepted FROM installation_licence');
      expect(Number(rows[0].heartbeat_seq_accepted)).toBe(taken[4]);
    });

    it('concurrent calls on one row never return the same value', async () => {
      const got = await Promise.all(Array.from({ length: 8 }, () => store.nextHeartbeatSeq(100)));
      expect(new Set(got).size).toBe(8);
      expect(Math.min(...got)).toBe(100);
      expect(Math.max(...got)).toBe(107);
    });

    it('setLastContact is read back by get()', async () => {
      expect((await store.get())!.lastContactAt).toBeNull();
      const at = new Date('2026-12-08T10:11:12.345Z');
      await store.setLastContact(at);
      expect((await store.get())!.lastContactAt).toEqual(at);
    });

    it('the update state starts empty and every part is written and cleared on its own', async () => {
      expect(await store.getUpdateState()).toEqual({ target: null, lastRunVersion: null, pendingResult: null });

      await store.setUpdateTarget(TARGET);
      await store.setLastRunVersion('0.2.0');
      const pending = { status: 'succeeded' as const, version: '0.3.0', at: '2026-12-08T10:00:00.000Z' };
      await store.setPendingUpdateResult(pending);
      expect(await store.getUpdateState()).toEqual({ target: TARGET, lastRunVersion: '0.2.0', pendingResult: pending });

      await store.setPendingUpdateResult(null);
      expect(await store.getUpdateState()).toEqual({ target: TARGET, lastRunVersion: '0.2.0', pendingResult: null });
      await store.setUpdateTarget(null);
      expect(await store.getUpdateState()).toEqual({ target: null, lastRunVersion: '0.2.0', pendingResult: null });
    });

    it('the accessors do not touch the licence itself', async () => {
      const before = await store.get();
      await store.nextHeartbeatSeq(10);
      await store.setUpdateTarget(TARGET);
      const after = await store.get();
      expect(after!.envelope).toEqual(before!.envelope);
      expect(after!.memory).toEqual(before!.memory);
      expect(after!.keyChain).toEqual(before!.keyChain);
    });
  });

  describe('crash_report_outbox (migration 0020)', () => {
    const insert = (extra: string, values: unknown[] = []) =>
      t.pool.query(
        `INSERT INTO crash_report_outbox (report_id, occurred_at, fingerprint, version, message ${extra ? ', ' + extra.split('|')[0] : ''})
         VALUES (gen_random_uuid(), now(), 'f', '0.2.0', 'm' ${extra ? ', ' + extra.split('|')[1] : ''})`,
        values,
      );

    it('takes a row with defaults, and refuses a row that is both sent and refused', async () => {
      await insert('');
      const { rows } = await t.pool.query('SELECT attempts, context, sent_at, refused_at FROM crash_report_outbox');
      expect(rows).toEqual([{ attempts: 0, context: {}, sent_at: null, refused_at: null }]);
      await expect(insert('sent_at, refused_at|now(), now()')).rejects.toThrow(/check/i);
      // Each alone is fine.
      await insert('refused_at, refused_code|now(), \'validation_error\'');
      await insert('sent_at|now()');
      expect((await t.pool.query('SELECT 1 FROM crash_report_outbox')).rowCount).toBe(3);
    });

    it('report_id is unique', async () => {
      await t.pool.query(
        `INSERT INTO crash_report_outbox (report_id, occurred_at, fingerprint, version, message)
         VALUES ('5f0c7f0e-3b1c-4c8e-9d58-6f1d2a7b9c11', now(), 'f', '0.2.0', 'm')`,
      );
      await expect(
        t.pool.query(
          `INSERT INTO crash_report_outbox (report_id, occurred_at, fingerprint, version, message)
           VALUES ('5f0c7f0e-3b1c-4c8e-9d58-6f1d2a7b9c11', now(), 'g', '0.2.0', 'n')`,
        ),
      ).rejects.toThrow(/unique|duplicate/i);
    });
  });
});
