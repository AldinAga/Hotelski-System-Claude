import { randomBytes } from 'node:crypto';
import { createTestDb, type TestDb } from '../../../test/db';
import { startFakeCentralAdmin, type FakeCentralAdmin } from '../../../test/fake-central-admin';
import { AuditService } from '../../common/audit.service';
import { ActivationService } from '../activation.service';
import { CentralAdminClient } from '../central-admin.client';
import type { UpdateTarget } from '../heartbeat-payload';
import { APP_VERSION, LicenceService } from '../licence.service';
import { LicenceStore } from '../licence.store';
import { parseRootKeySet, type LicensingConfig } from '../licensing.config';
import { SecretBox } from '../secret-box';
import { UpdateContributor } from './update.contributor';

// Review Focus 4: the target is reported, never applied, and an old centre never
// erases it. Real PostgreSQL, the fake centre of the other licensing specs.

const target = (version: string): UpdateTarget => ({
  version,
  channel: 'stable',
  artifacts: [{ name: 'hotel', ref: `registry.example.test/hotel:${version}`, digest: `sha256:${'c'.repeat(64)}` }],
  protocolMin: 1,
  protocolMax: 1,
  notes: 'Ispravke',
});

describe('UpdateContributor', () => {
  let t: TestDb;
  let fake: FakeCentralAdmin;
  let store: LicenceStore;
  let config: LicensingConfig;

  const bodies = () =>
    fake.requests.filter((r) => r.path === '/v1/heartbeat').map((r) => JSON.parse(r.body) as Record<string, unknown>);

  beforeAll(async () => {
    t = await createTestDb();
  });
  beforeEach(async () => {
    fake = await startFakeCentralAdmin();
    await t.truncate();
    store = new LicenceStore(t.db);
    config = {
      client: new CentralAdminClient({ baseUrl: fake.url, allowHttp: true }),
      rootKeySet: parseRootKeySet(JSON.stringify(fake.rootKeySet)),
      secretBox: new SecretBox(randomBytes(32)),
      now: () => new Date(),
    };
    await new ActivationService(t.db, store, new AuditService(), config).activate(fake.issueCode());
  });
  afterEach(async () => {
    await fake.close();
  });
  afterAll(async () => {
    await t.close();
  });

  describe('the target from the heartbeat answer', () => {
    it('a target is stored, an answer without the field keeps it, null clears it', async () => {
      const update = new UpdateContributor(store);
      await update.acknowledged({ serverTime: '2026-12-08T10:00:00.000Z', latestRevision: 1, target: target('0.3.0') });
      expect((await store.getUpdateState()).target).toEqual(target('0.3.0'));

      // An older centre: the key is missing, which means unknown.
      await update.acknowledged({ serverTime: '2026-12-08T10:05:00.000Z', latestRevision: 1 });
      expect((await store.getUpdateState()).target).toEqual(target('0.3.0'));

      await update.acknowledged({ serverTime: '2026-12-08T10:10:00.000Z', latestRevision: 1, target: null });
      expect((await store.getUpdateState()).target).toBeNull();
    });

    it('through a real beat: the answer of the centre is stored, a later answer without target keeps it', async () => {
      const service = new LicenceService(store, config, [new UpdateContributor(store)]);
      await service.reload();
      fake.setHeartbeatAnswer({ target: target('0.3.0') });
      await service.heartbeat();
      expect((await store.getUpdateState()).target).toEqual(target('0.3.0'));

      // The phase 3 fake answers target: null by default; undefined leaves the key out, like an old centre.
      fake.setHeartbeatAnswer({ target: undefined });
      await service.heartbeat();
      expect((await store.getUpdateState()).target).toEqual(target('0.3.0'));
    });
  });

  describe('updateResult succeeded (H20)', () => {
    async function afterUpdate(from: string, targetVersion: string | null): Promise<void> {
      await store.setLastRunVersion(from);
      await store.setUpdateTarget(targetVersion ? target(targetVersion) : null);
    }

    it('is queued once when the running version differs from the last run and equals the target', async () => {
      await afterUpdate('0.1.0', '0.2.0');
      const update = new UpdateContributor(store);
      await update.announceRunningVersion('0.2.0');

      const state = await store.getUpdateState();
      expect(state.lastRunVersion).toBe('0.2.0');
      expect(state.pendingResult).toMatchObject({ status: 'succeeded', version: '0.2.0' });
      expect(Number.isNaN(Date.parse(state.pendingResult!.at))).toBe(false);
      expect(await update.fields()).toEqual({ updateResult: state.pendingResult });
    });

    it('goes into one beat only: after the 200 the next body has none', async () => {
      await afterUpdate('0.0.1', APP_VERSION);
      const service = new LicenceService(store, config, [new UpdateContributor(store)]);
      await service.reload();
      await service.heartbeat();
      await service.heartbeat();

      const [first, second] = bodies();
      expect(first.updateResult).toMatchObject({ status: 'succeeded', version: APP_VERSION });
      expect(second).not.toHaveProperty('updateResult');
      expect((await store.getUpdateState()).pendingResult).toBeNull();
    });

    it('stays queued while the centre has not answered 200 to it', async () => {
      await afterUpdate('0.0.1', APP_VERSION);
      const service = new LicenceService(store, config, [new UpdateContributor(store)]);
      await service.reload();
      fake.setDown(true);
      await service.heartbeat();
      expect((await store.getUpdateState()).pendingResult).not.toBeNull();

      fake.setDown(false);
      await service.heartbeat();
      const sent = bodies().filter((b) => b.updateResult);
      expect(sent.length).toBeGreaterThanOrEqual(1);
      expect(sent[sent.length - 1].updateResult).toMatchObject({ status: 'succeeded', version: APP_VERSION });
      expect((await store.getUpdateState()).pendingResult).toBeNull();
      // CA answers a repeated seq with the same 200 and stores nothing; the hotel cannot see that in the answer.
      // So the beat after which the result was cleared must be one the centre counted (a fresh seq).
      const carried = fake.heartbeats().filter((h) => h.body.updateResult);
      expect(carried.map((h) => h.applied)).toEqual([true]);
    });

    it('is not cleared by a 200 to a repeated seq: after a database restored from a dump the next seq is still fresh', async () => {
      let at = Date.now();
      config.now = () => new Date(at);
      const service = new LicenceService(store, config, [new UpdateContributor(store)]);
      await service.reload();
      await service.heartbeat();
      // The dump is taken here; one more beat is counted after it.
      const dump = (await t.pool.query('SELECT heartbeat_seq, heartbeat_seq_accepted FROM installation_licence')).rows[0];
      at += 5 * 60_000;
      await service.heartbeat();
      await t.pool.query('UPDATE installation_licence SET heartbeat_seq = $1, heartbeat_seq_accepted = $2', [
        dump.heartbeat_seq,
        dump.heartbeat_seq_accepted,
      ]);
      at += 10 * 60_000; // a restore takes minutes
      await afterUpdate('0.0.1', APP_VERSION);
      const restored = new LicenceService(store, config, [new UpdateContributor(store)]);
      await restored.reload();
      await restored.heartbeat();
      const carried = fake.heartbeats().filter((h) => h.body.updateResult);
      expect(carried).toHaveLength(1);
      expect(carried[0].applied).toBe(true);
      expect((await store.getUpdateState()).pendingResult).toBeNull();
    });

    it('a restart on the same version queues nothing', async () => {
      await afterUpdate('0.1.0', '0.2.0');
      await new UpdateContributor(store).announceRunningVersion('0.2.0');
      await store.setPendingUpdateResult(null);

      await new UpdateContributor(store).announceRunningVersion('0.2.0');
      await new UpdateContributor(store).announceRunningVersion('0.2.0');

      expect((await store.getUpdateState()).pendingResult).toBeNull();
    });

    it('a version change that is not the target queues nothing, with another target or with none', async () => {
      await afterUpdate('0.1.0', '0.9.0');
      await new UpdateContributor(store).announceRunningVersion('0.2.0');
      expect(await store.getUpdateState()).toMatchObject({ lastRunVersion: '0.2.0', pendingResult: null });

      await afterUpdate('0.2.0', null);
      await new UpdateContributor(store).announceRunningVersion('0.3.0');
      expect(await store.getUpdateState()).toMatchObject({ lastRunVersion: '0.3.0', pendingResult: null });
    });

    it('a first run only records the version: an installation that was activated was not updated', async () => {
      await store.setUpdateTarget(target('0.2.0'));
      expect((await store.getUpdateState()).lastRunVersion).toBeNull();

      await new UpdateContributor(store).announceRunningVersion('0.2.0');

      expect(await store.getUpdateState()).toMatchObject({ lastRunVersion: '0.2.0', pendingResult: null });
    });

    it('never reports anything but succeeded', async () => {
      await afterUpdate('0.1.0', '0.2.0');
      const update = new UpdateContributor(store);
      await update.announceRunningVersion('0.2.0');
      const fields = await update.fields();
      expect(Object.keys(fields)).toEqual(['updateResult']);
      expect(fields.updateResult!.status).toBe('succeeded');
    });
  });
});
