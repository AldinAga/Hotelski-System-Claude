import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { SignedKeySet } from '@platform/licensing';
import { createTestDb, type TestDb } from '../../test/db';
import { startFakeCentralAdmin, type FakeCentralAdmin, type IssueCodeOptions } from '../../test/fake-central-admin';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import { ActivationService } from './activation.service';
import { CentralAdminClient, ParentRefusal } from './central-admin.client';
import { LicenceStore } from './licence.store';
import {
  APP_VERSION,
  HEARTBEAT_INTERVAL_MS,
  KEY_REFRESH_INTERVAL_MS,
  LicenceService,
  SNAPSHOT_TTL_MS,
} from './licence.service';
import { parseRootKeySet, type LicensingConfig } from './licensing.config';
import { SecretBox } from './secret-box';

const DAY_MS = 86_400_000;

function catchDomain(fn: () => void): DomainError {
  try {
    fn();
  } catch (err) {
    if (err instanceof DomainError) return err;
    throw err;
  }
  throw new Error('expected a DomainError');
}

describe('LicenceService', () => {
  let t: TestDb;
  let fake: FakeCentralAdmin;
  let store: LicenceStore;
  let config: LicensingConfig;
  // The service's clock; tests move it.
  let clock: Date;
  let service: LicenceService;

  const requestsTo = (path: string) => fake.requests.filter((r) => r.path.startsWith(path));

  async function activate(opts: IssueCodeOptions = {}): Promise<void> {
    await new ActivationService(t.db, store, new AuditService(), config).activate(fake.issueCode(opts));
  }

  function newService(): LicenceService {
    return new LicenceService(store, config);
  }

  beforeAll(async () => {
    t = await createTestDb();
  });
  beforeEach(async () => {
    // A fresh fake per test: rotations and licence patches must not leak.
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
    service = newService();
  });
  afterEach(async () => {
    service.stop();
    await fake.close();
  });
  afterAll(async () => {
    await t.close();
  });

  it('not activated: NOT_ACTIVATED, no modules, no limits, and no heartbeat is sent', async () => {
    await service.reload();
    expect(service.snapshot()).toEqual({
      activated: false,
      state: 'NOT_ACTIVATED',
      modules: [],
      limits: {},
      reason: 'not_activated',
    });
    await service.heartbeat();
    expect(requestsTo('/v1/heartbeat')).toHaveLength(0);
  });

  it('activated: VALID with the modules, limits and dates of the licence', async () => {
    await activate();
    await service.reload();
    const record = await store.get();
    // The fake issues 30 days of lease from issued_at.
    clock = new Date(Date.parse(record!.envelope.payload.issued_at));
    expect(service.snapshot()).toEqual({
      activated: true,
      state: 'VALID',
      modules: ['hotel.core'],
      limits: { rooms: 20 },
      validUntil: record!.envelope.payload.valid_until,
      graceUntil: record!.envelope.payload.grace_until,
      expiryMode: 'hard_lock',
      subscriptionStatus: record!.envelope.payload.subscription_status,
      daysLeft: 30,
      expiryWarning: null,
    });
  });

  describe('expiry warning (14, 7 and 1 days before valid_until)', () => {
    // [time left before valid_until, daysLeft, expiryWarning]
    const CASES: Array<[number, number, 14 | 7 | 1 | null]> = [
      [15 * DAY_MS, 15, null],
      [14 * DAY_MS + 1, 15, null],
      [14 * DAY_MS, 14, 14],
      [8 * DAY_MS, 8, 14],
      [7 * DAY_MS, 7, 7],
      [2 * DAY_MS, 2, 7],
      [DAY_MS, 1, 1],
      [3 * 3_600_000, 1, 1],
    ];

    it.each(CASES)('%i ms left: daysLeft %i, expiryWarning %p', async (left, daysLeft, warning) => {
      await activate();
      await service.reload();
      const validUntil = Date.parse((await store.get())!.envelope.payload.valid_until);
      clock = new Date(validUntil - left);
      expect(service.snapshot()).toMatchObject({ state: 'VALID', daysLeft, expiryWarning: warning });
    });

    it('GRACE and EXPIRED carry the expiry mode, but no daysLeft or expiryWarning', async () => {
      await activate({ licence: { expiry_mode: 'safe_mode' } });
      await service.reload();
      const payload = (await store.get())!.envelope.payload;
      for (const [at, state] of [
        [Date.parse(payload.valid_until) + 1, 'GRACE'],
        [Date.parse(payload.grace_until) + 1, 'EXPIRED'],
      ] as const) {
        clock = new Date(at);
        const snap = service.snapshot();
        expect([state, snap.state, snap.expiryMode]).toEqual([state, state, 'safe_mode']);
        expect(snap).not.toHaveProperty('daysLeft');
        expect(snap).not.toHaveProperty('expiryWarning');
      }
    });
  });

  describe('lease renewal (the fake renews only inside GET /v1/license, as the Admin Panel does)', () => {
    /** Moves the hotel's clock and the Admin Panel's clock together. */
    function at(ms: number): void {
      clock = new Date(ms);
      fake.setNow(clock);
    }
    const MIN = 60_000;

    async function activated() {
      await activate();
      await service.reload();
      const payload = (await store.get())!.envelope.payload;
      const issued = Date.parse(payload.issued_at);
      return { payload, issued, half: issued + (Date.parse(payload.valid_until) - issued) / 2 };
    }

    it('exactly at half span nothing is asked; 1 ms later the heartbeat fetches and the new lease is stored', async () => {
      const { half } = await activated();

      at(half);
      await service.heartbeat();
      expect(requestsTo('/v1/heartbeat')).toHaveLength(1);
      expect(requestsTo('/v1/license')).toHaveLength(0);

      at(half + 1);
      await service.heartbeat();
      // The heartbeat reported revision 1 (it renews nothing); only the GET renewed.
      const fetches = requestsTo('/v1/license');
      expect(fetches).toHaveLength(1);
      expect(fetches[0].headers['if-none-match']).toBe('"1"');
      const renewed = (await store.get())!.envelope.payload;
      expect(renewed.revision).toBe(2);
      expect(renewed.issued_at).toBe(new Date(half + 1).toISOString());
      expect(service.snapshot()).toMatchObject({
        state: 'VALID',
        daysLeft: 30,
        renewal: { lastAttemptAt: new Date(half + 1).toISOString(), ok: true },
      });
    });

    it('licence expired, the owner pays, the next heartbeat brings a VALID licence', async () => {
      const { payload } = await activated();
      // The paid period ends with this licence: the Admin Panel has nothing to renew.
      fake.setPeriodEnd(new Date(Date.parse(payload.valid_until)));
      const expiredAt = Date.parse(payload.grace_until) + MIN;
      at(expiredAt);
      await service.heartbeat();
      expect(requestsTo('/v1/license')).toHaveLength(1);
      expect(service.snapshot()).toMatchObject({
        state: 'EXPIRED',
        renewal: { ok: false, error: 'not_renewed', nextAttemptAt: new Date(expiredAt + 5 * MIN).toISOString() },
      });

      // The owner pays a year; the outbox issues revision 2 at once. One minute
      // later, inside the backoff, the heartbeat still fetches the new revision.
      fake.renewSubscription(new Date(expiredAt + 365 * DAY_MS));
      at(expiredAt + MIN);
      await service.heartbeat();
      expect(requestsTo('/v1/license')).toHaveLength(2);
      const held = (await store.get())!.envelope.payload;
      expect(held.revision).toBe(2);
      expect(held.issued_at).toBe(new Date(expiredAt).toISOString());
      expect(service.snapshot()).toMatchObject({ state: 'VALID', daysLeft: 30, renewal: { ok: true } });
    });

    it.each([
      ['unavailable', 'unavailable'],
      ['bad_signature', 'invalid_licence'],
    ] as const)('renewal refused (%s): the held licence stays untouched', async (fault, error) => {
      await activated();
      const before = (await store.get())!;
      fake.setLicence({ modules: ['hotel.core', 'hotel.channel'] });
      fake.setLicenceFault(fault);
      await service.heartbeat();
      expect(requestsTo('/v1/license')).toHaveLength(1);
      const after = (await store.get())!;
      expect(after.envelope).toEqual(before.envelope);
      expect(after.memory.highestRevision).toBe(before.memory.highestRevision);
      expect(service.snapshot()).toMatchObject({ state: 'VALID', modules: ['hotel.core'], renewal: { ok: false, error } });
    });

    it('failed fetches back off 5, 10, 20, 40 minutes, then every hour', async () => {
      const { payload, half } = await activated();
      // The Admin Panel answers, but cannot renew (the period ends with this licence): 304 each time.
      fake.setPeriodEnd(new Date(Date.parse(payload.valid_until)));
      const start = half + MIN;
      // [minutes after start of a heartbeat, GET /v1/license count after it]
      const STEPS: Array<[number, number]> = [
        [0, 1],
        [4, 1],
        [5, 2], // 5 min after the 1st failure
        [14, 2],
        [15, 3], // 10 min after the 2nd
        [34, 3],
        [35, 4], // 20 min after the 3rd
        [74, 4],
        [75, 5], // 40 min after the 4th
        [134, 5],
        [135, 6], // 60 min after the 5th
        [194, 6],
        [195, 7], // and 60 min again
      ];
      for (const [minutes, gets] of STEPS) {
        at(start + minutes * MIN);
        await service.heartbeat();
        expect([minutes, requestsTo('/v1/license').length]).toEqual([minutes, gets]);
      }
      expect(requestsTo('/v1/heartbeat')).toHaveLength(STEPS.length);
      expect(service.snapshot().renewal).toEqual({
        lastAttemptAt: new Date(start + 195 * MIN).toISOString(),
        ok: false,
        error: 'not_renewed',
        nextAttemptAt: new Date(start + 255 * MIN).toISOString(),
      });
    });

    it('a heartbeat that fails while renewal is due is shown as the last attempt', async () => {
      const { half } = await activated();
      fake.setDown(true);
      at(half + MIN);
      await service.heartbeat();
      expect(service.snapshot().renewal).toEqual({
        lastAttemptAt: new Date(half + MIN).toISOString(),
        ok: false,
        error: 'unavailable',
      });
    });

    describe('revocation (403 installation_revoked)', () => {
      const revokedAt = async () =>
        (await t.pool.query<{ revoked_at: Date | null }>('SELECT revoked_at FROM installation_licence')).rows[0].revoked_at;

      it('another 403 code does not revoke, and does not lift an existing revocation', async () => {
        const { half } = await activated();
        at(half + MIN);
        fake.setRefusal({ status: 403, code: 'forbidden_something' });
        await service.heartbeat();
        expect(service.isRevoked()).toBe(false);
        expect(await revokedAt()).toBeNull();

        fake.setRefusal({ status: 403, code: 'installation_revoked' });
        at(half + 2 * MIN);
        await service.heartbeat();
        expect(service.isRevoked()).toBe(true);
        const stored = await revokedAt();
        expect(stored).not.toBeNull();

        fake.setRefusal({ status: 403, code: 'forbidden_something' });
        at(half + 3 * MIN);
        await service.heartbeat();
        expect(service.isRevoked()).toBe(true);
        expect((await revokedAt())?.getTime()).toBe(stored!.getTime());
        expect(service.snapshot().subscriptionStatus).toBe('revoked');
      });

      it('the fetch that lifts a revocation is not held back by an earlier failed fetch backoff', async () => {
        const { half } = await activated();
        // A failed fetch starts the 5 minute backoff.
        fake.setLicenceFault('unavailable');
        at(half + MIN);
        await service.heartbeat();
        expect(requestsTo('/v1/license')).toHaveLength(1);

        fake.setLicenceFault(null);
        fake.setRefusal({ status: 403, code: 'installation_revoked' });
        at(half + 2 * MIN);
        await service.heartbeat();
        expect(service.isRevoked()).toBe(true);

        // The centre answers again, one minute later, still inside the backoff: the new licence is fetched at once.
        fake.setRefusal(null);
        at(half + 3 * MIN);
        await service.heartbeat();
        expect(requestsTo('/v1/license')).toHaveLength(2);
        expect(service.isRevoked()).toBe(false);
        expect(await revokedAt()).toBeNull();
      });
    });
  });

  it('a heartbeat with a higher revision fetches the new licence', async () => {
    await activate();
    await service.reload();
    expect(service.snapshot().modules).toEqual(['hotel.core']);

    fake.setLicence({ modules: ['hotel.core', 'hotel.channel'], limits: { rooms: 50, users: 10 } });
    await service.heartbeat();

    const hb = requestsTo('/v1/heartbeat');
    expect(hb).toHaveLength(1);
    expect(JSON.parse(hb[0].body)).toEqual({ version: APP_VERSION, protocolVersion: 1, seq: expect.any(Number) });
    // Asked with the held revision; the fake answered with revision 2.
    const fetches = requestsTo('/v1/license');
    expect(fetches).toHaveLength(1);
    expect(fetches[0].headers['if-none-match']).toBe('"1"');

    const record = await store.get();
    expect(record!.envelope.payload.revision).toBe(2);
    expect(record!.memory.highestRevision).toBe(2);
    expect(record!.memory.lastServerTime).not.toBeNull();
    // Visible immediately, not after the 60 s cache.
    expect(service.snapshot()).toMatchObject({
      state: 'VALID',
      modules: ['hotel.core', 'hotel.channel'],
      limits: { rooms: 50, users: 10 },
    });
  });

  it('a heartbeat with the same revision does not fetch the licence, but records serverTime', async () => {
    await activate();
    await service.reload();
    const serverTime = new Date(clock.getTime() + 60_000);
    fake.setServerTime(serverTime);
    await service.heartbeat();
    expect(requestsTo('/v1/heartbeat')).toHaveLength(1);
    expect(requestsTo('/v1/license')).toHaveLength(0);
    expect((await store.get())!.memory.lastServerTime).toBe(serverTime.toISOString());
  });

  it('Admin Panel down: VALID until valid_until, then GRACE, then EXPIRED', async () => {
    await activate();
    await service.reload();
    const payload = (await store.get())!.envelope.payload;
    fake.setDown(true);

    clock = new Date(Date.parse(payload.valid_until));
    await service.heartbeat();
    expect(service.snapshot().state).toBe('VALID');

    // Past valid_until and past the 60 s evaluation cache.
    clock = new Date(Date.parse(payload.valid_until) + SNAPSHOT_TTL_MS);
    await service.heartbeat();
    expect(service.snapshot()).toMatchObject({ state: 'GRACE', modules: ['hotel.core'] });

    clock = new Date(Date.parse(payload.grace_until) + 1);
    await service.heartbeat();
    expect(service.snapshot()).toMatchObject({ state: 'EXPIRED', modules: ['hotel.core'] });
    // Expired: the module is off for optional work, but the licence still lists it for a guard-approved route.
    expect([service.isModuleEnabled('hotel.core'), service.licenceIncludes('hotel.core'), service.licenceIncludes('hotel.b2b')]).toEqual([
      false,
      true,
      false,
    ]);

    // The heartbeats did reach the (down) Admin Panel, and nothing was stored.
    expect(requestsTo('/v1/heartbeat')).toHaveLength(3);
    const record = await store.get();
    expect(record!.envelope.payload.revision).toBe(1);
    expect(record!.memory.lastServerTime).toBeNull();
  });

  it('clock set back below the last serverTime: INVALID clock_rollback', async () => {
    await activate();
    await service.reload();
    // The Admin Panel reports a time two days ahead, well after the licence's issued_at.
    const serverTime = new Date(clock.getTime() + 2 * DAY_MS);
    fake.setServerTime(serverTime);
    clock = serverTime;
    await service.heartbeat();
    expect(service.snapshot().state).toBe('VALID');

    // One day back: still a day after issued_at, so only the serverTime can catch it.
    clock = new Date(serverTime.getTime() - DAY_MS);
    expect(service.snapshot()).toMatchObject({ state: 'INVALID', reason: 'clock_rollback', modules: [] });
    expect(service.licenceIncludes('hotel.core')).toBe(false);

    // Control: without that serverTime (and the watermark the VALID evaluation stored), the same clock is VALID.
    await service.idle();
    await store.saveMemory({ ...(await store.get())!.memory, lastServerTime: null, highestNow: null });
    const fresh = newService();
    await fresh.reload();
    expect(fresh.snapshot().state).toBe('VALID');
  });

  it('INVALID clock_rollback: every heartbeat asks for the licence, and one signed with a later issued_at opens it', async () => {
    await activate();
    await service.reload();
    const issued = Date.parse((await store.get())!.envelope.payload.issued_at);
    clock = new Date(issued + 2 * DAY_MS);
    expect(service.snapshot().state).toBe('VALID');
    await service.idle();
    clock = new Date(issued + DAY_MS);
    expect(service.snapshot()).toMatchObject({ state: 'INVALID', reason: 'clock_rollback' });

    // The heartbeat announces no newer revision; the centre signs the licence again inside GET /v1/license.
    fake.setFreshness(0);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await service.heartbeat();
    await service.idle();
    expect(requestsTo('/v1/license')).toHaveLength(1);
    expect(service.snapshot().state).toBe('VALID');
    expect((await store.get())!.envelope.payload.revision).toBe(2);

    // Not locked any more: the next heartbeat asks for nothing.
    await service.heartbeat();
    expect(requestsTo('/v1/license')).toHaveLength(1);
  });

  describe('clock watermark (highestNow) is stored after every evaluation, not only at activation', () => {
    it('a clock set back a day cannot revive the licence, also after a restart; the stored watermark stays', async () => {
      await activate();
      await service.reload();
      const issued = Date.parse((await store.get())!.envelope.payload.issued_at);
      // Two days into the lease; no heartbeat, so lastServerTime stays null and only highestNow can catch a rollback.
      const later = new Date(issued + 2 * DAY_MS);
      clock = later;
      expect(service.snapshot().state).toBe('VALID');
      await service.idle();
      expect((await store.get())!.memory.highestNow).toBe(later.toISOString());

      // The server restarts and its clock is a day back: still after issued_at, so only the stored watermark refuses it.
      const restarted = newService();
      clock = new Date(later.getTime() - DAY_MS);
      await restarted.reload();
      expect(restarted.snapshot()).toMatchObject({ state: 'INVALID', reason: 'clock_rollback', modules: [] });
      expect(restarted.licenceIncludes('hotel.core')).toBe(false);
      await restarted.idle();
      expect((await store.get())!.memory.highestNow).toBe(later.toISOString());
    });

    it('a late evaluation with a lower clock reading cannot lower the stored watermark', async () => {
      await activate();
      await service.reload();
      const issued = Date.parse((await store.get())!.envelope.payload.issued_at);
      clock = new Date(issued + 2 * DAY_MS);
      service.snapshot();
      await service.idle();
      const stored = (await store.get())!.memory;
      await store.mergeMemory({ ...stored, highestNow: new Date(issued + DAY_MS).toISOString() }, 1);
      expect((await store.get())!.memory).toEqual(stored);
    });
  });

  it('a serverTime older than the stored one does not move lastServerTime back', async () => {
    await activate();
    await service.reload();
    const later = new Date(clock.getTime() + DAY_MS);
    fake.setServerTime(later);
    clock = later;
    await service.heartbeat();
    fake.setServerTime(new Date(later.getTime() - 3_600_000));
    await service.heartbeat();
    expect((await store.get())!.memory.lastServerTime).toBe(later.toISOString());
  });

  it('key rotation: the new key set is accepted and a licence signed with the new key is VALID', async () => {
    await activate(); // trusts root-1 + k2
    await service.reload();
    const newKey = fake.rotateKeys(); // publishes a k3-signed set adding k4, re-signs the licence with k4
    expect(newKey).toBe('k4');

    await service.heartbeat();

    const record = await store.get();
    expect(record!.envelope.key_id).toBe('k4');
    expect(record!.envelope.payload.revision).toBe(2);
    expect(record!.keySet.keys.map((k) => k.key_id)).toEqual(['root-1', 'k2', 'k3', 'k4']);
    // The FULL chain from the root, in order, not only the delta.
    expect(record!.keyChain.map((s) => s.key_id)).toEqual(['root-1', 'k2', 'k3']);
    // One refresh: the walk from the trusted set, then one more page that brings nothing.
    expect(requestsTo('/v1/keys?since=').map((r) => r.path)).toEqual([
      `/v1/keys?since=${encodeURIComponent(record!.keyChain[0].payload.issued_at)}`,
      `/v1/keys?since=${encodeURIComponent(record!.keySet.issued_at)}`,
    ]);
    expect(service.snapshot().state).toBe('VALID');

    // After a restart the chain replays from HOTEL_ROOT_KEYSET, with no network.
    fake.setDown(true);
    const restarted = newService();
    await restarted.reload();
    expect(restarted.snapshot().state).toBe('VALID');
  });

  describe('expired_keyset (the trusted key set is past its expires_at)', () => {
    type Peek = { held: { trusted: { expires_at?: string } } };
    /** Makes the trusted set expired and returns a function that lifts it, as a newer accepted set would. */
    function expireTrust(svc: LicenceService): () => void {
      const held = (svc as unknown as Peek).held;
      const original = held.trusted;
      held.trusted = { ...original, expires_at: new Date(clock.getTime() - 1000).toISOString() };
      return () => {
        held.trusted = original;
      };
    }

    it('a heartbeat after which the held licence is INVALID expired_keyset refreshes the keys once', async () => {
      await activate();
      await service.reload();
      expireTrust(service);
      expect(service.snapshot()).toMatchObject({ state: 'INVALID', reason: 'expired_keyset' });
      const refresh = jest.spyOn(service, 'refreshKeys').mockResolvedValue();
      await service.heartbeat();
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('a fetched licence evaluated as expired_keyset is evaluated again after one key refresh, then stored', async () => {
      await activate();
      await service.reload();
      const lift = expireTrust(service);
      const refresh = jest.spyOn(service, 'refreshKeys').mockImplementation(async () => lift());
      fake.setLicence({ modules: ['hotel.core', 'hotel.channel'] });
      await service.heartbeat();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect((await store.get())!.envelope.payload.revision).toBe(2);
      expect(service.snapshot()).toMatchObject({ state: 'VALID', modules: ['hotel.core', 'hotel.channel'] });
    });
  });

  describe('the memory of the evaluation in the process', () => {
    it('a heartbeat stores serverTime through mergeMemory and does not lower the highestNow an evaluation raised meanwhile', async () => {
      await activate();
      await service.reload();
      const issued = Date.parse((await store.get())!.envelope.payload.issued_at);
      clock = new Date(issued + 2 * DAY_MS);
      service.snapshot();
      await service.idle();
      const serverTime = new Date(issued + DAY_MS);
      fake.setServerTime(serverTime);

      // recoverTrust re-evaluates after the heartbeat and would put highestNow back by itself; only raiseMemory may decide here.
      jest.spyOn(service as unknown as { recoverTrust(): Promise<void> }, 'recoverTrust').mockResolvedValue(undefined);

      const original = store.mergeMemory.bind(store);
      let bumped = false;
      const merge = jest.spyOn(store, 'mergeMemory').mockImplementation(async (memory, revision) => {
        if (!bumped) {
          // While the heartbeat's write is in flight an evaluation a day later raises highestNow.
          bumped = true;
          clock = new Date(issued + 3 * DAY_MS);
          service.snapshot();
        }
        return original(memory, revision);
      });
      await service.heartbeat();
      await service.idle();

      expect(merge).toHaveBeenCalledWith(expect.objectContaining({ lastServerTime: serverTime.toISOString() }), 1);
      const inProcess = (service as unknown as { held: { record: { memory: { highestNow: string } } } }).held.record.memory;
      expect(inProcess.highestNow).toBe(new Date(issued + 3 * DAY_MS).toISOString());
      const row = (await store.get())!.memory;
      expect(row.lastServerTime).toBe(serverTime.toISOString());
      expect(row.highestNow).toBe(new Date(issued + 3 * DAY_MS).toISOString());
    });

    it('a failed write is tried again by the next evaluation', async () => {
      await activate();
      await service.reload();
      const issued = Date.parse((await store.get())!.envelope.payload.issued_at);
      const merge = jest.spyOn(store, 'mergeMemory').mockRejectedValueOnce(new Error('database down'));
      const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      clock = new Date(issued + 2 * DAY_MS);
      service.snapshot();
      await service.idle();
      expect(merge).toHaveBeenCalledTimes(1);
      logged.mockRestore();

      // Past the 60 s cache; under an hour of progress, so a memory kept from the failed write would see no change.
      clock = new Date(issued + 2 * DAY_MS + SNAPSHOT_TTL_MS);
      service.snapshot();
      await service.idle();
      expect(merge).toHaveBeenCalledTimes(2);
      expect((await store.get())!.memory.highestNow).toBe(clock.toISOString());
    });
  });

  it('a licence signed by a key that no published set vouches for is not stored', async () => {
    await activate();
    await service.reload();
    // The licence is re-signed with a fresh key; the published set that vouches
    // for it is hidden, so the one key refresh finds nothing.
    fake.rotateKeys();
    const since = jest.spyOn(config.client!, 'keySetsSince').mockResolvedValue([]);
    await service.heartbeat();
    expect(requestsTo('/v1/license')).toHaveLength(1);
    expect(since).toHaveBeenCalledTimes(1);
    const record = await store.get();
    expect(record!.envelope.payload.revision).toBe(1);
    expect(service.snapshot().state).toBe('VALID');
  });

  /**
   * Rotates to k4 (licence signed by k4, chain root-1 > k2 > k3 stored), then
   * forges the signature of chain element `index`. The stored key_set still
   * holds k4, so trusting it instead of the replay would make the licence VALID.
   */
  async function rotateThenForgeChain(index: number): Promise<{ intact: SignedKeySet[] }> {
    await activate();
    await service.reload();
    fake.rotateKeys();
    await service.heartbeat();
    expect(service.snapshot().state).toBe('VALID');
    const record = (await store.get())!;
    expect(record.keyChain).toHaveLength(3);
    const chain: SignedKeySet[] = [...record.keyChain];
    const target = chain[index];
    chain[index] = { ...target, signature: (target.signature[0] === 'A' ? 'B' : 'A') + target.signature.slice(1) };
    await t.pool.query('UPDATE installation_licence SET key_chain = $1', [JSON.stringify(chain)]);
    expect((await store.get())!.keySet.keys.map((k) => k.key_id)).toContain('k4');
    return { intact: record.keyChain };
  }

  it('the database is not a trust anchor: a forged chain element is not trusted', async () => {
    await rotateThenForgeChain(2);
    fake.setDown(true);
    const restarted = newService();
    await restarted.reload();
    // Only root-1 > k2 > k3 chains, so the k4-signed licence does not verify.
    expect(restarted.snapshot()).toMatchObject({ state: 'INVALID', reason: 'unknown_key' });
  });

  it('a corrupted chain on restart recovers after start() with the fake reachable', async () => {
    const { intact } = await rotateThenForgeChain(1);
    const before = fake.requests.length;
    const restarted = newService();
    // Only start()'s own key refresh may do the recovery here.
    jest.spyOn(restarted, 'heartbeat').mockResolvedValue();
    try {
      await restarted.start();
      await restarted.idle();
      expect(restarted.snapshot().state).toBe('VALID');
      // The walk started from the prefix that did replay (the first set), not from the root.
      const walk = fake.requests.slice(before).filter((r) => r.path.startsWith('/v1/keys?since='));
      expect(walk[0].path).toBe(`/v1/keys?since=${encodeURIComponent(intact[0].payload.issued_at)}`);
      // The stored chain is rebuilt from the published sets.
      expect((await store.get())!.keyChain).toEqual(intact);
    } finally {
      restarted.stop();
    }
  });

  it('a held licence that is INVALID unknown_key after a heartbeat triggers a key refresh', async () => {
    await rotateThenForgeChain(1);
    const restarted = newService();
    await restarted.reload();
    expect(restarted.snapshot()).toMatchObject({ state: 'INVALID', reason: 'unknown_key' });
    // Same revision: the heartbeat fetches no licence, so only the recovery can help.
    await restarted.heartbeat();
    expect(restarted.snapshot().state).toBe('VALID');
  });

  it('daily key refresh appends newly published sets to the full chain', async () => {
    // Activated as after two rotations: trusts root-1, k2, k3; the licence is
    // signed by k3, the current key. (The default 'rotated' licence is signed
    // by k2 after the published second rotation retired it, so it stops
    // verifying once that set is trusted, as SPEC 5 requires.)
    await activate({ keySet: 'rotated-twice' });
    await service.reload();
    const activatedTrust = (await store.get())!.keySet.issued_at;
    const before = fake.requests.length;
    const keyRequests = () => fake.requests.slice(before).filter((r) => r.path.startsWith('/v1/keys?since='));
    fake.rotateKeys();
    // The licence is not fetched here: only the key refresh runs.
    await service.refreshKeys();
    const record = await store.get();
    expect(record!.keyChain.map((s) => s.key_id)).toEqual(['root-1', 'k2', 'k3']);
    expect(record!.keySet.keys.map((k) => k.key_id)).toEqual(['root-1', 'k2', 'k3', 'k4']);
    // Asked from the trusted set's issued_at, then once more from the newest
    // accepted set, which brings nothing.
    expect(keyRequests().map((r) => r.path)).toEqual([
      `/v1/keys?since=${encodeURIComponent(activatedTrust)}`,
      `/v1/keys?since=${encodeURIComponent(record!.keySet.issued_at)}`,
    ]);
    expect(requestsTo('/v1/license')).toHaveLength(0);
    // The held k3 licence still verifies under the new set.
    expect(service.snapshot().state).toBe('VALID');
    // The k4-signed licence verifies on the next fetch without another refresh.
    await service.heartbeat();
    expect((await store.get())!.envelope.key_id).toBe('k4');
    expect(keyRequests()).toHaveLength(2);
    expect(service.snapshot().state).toBe('VALID');
  });

  it('Admin Panel down during the key refresh: nothing changes', async () => {
    await activate();
    await service.reload();
    const before = await store.get();
    fake.setDown(true);
    await service.refreshKeys();
    const after = await store.get();
    expect(after!.keyChain).toEqual(before!.keyChain);
    expect(after!.keySet).toEqual(before!.keySet);
    expect(service.snapshot().state).toBe('VALID');
  });

  it('the evaluation is cached for 60 s', async () => {
    await activate();
    await service.reload();
    const payload = (await store.get())!.envelope.payload;
    clock = new Date(Date.parse(payload.valid_until) - 1_000);
    expect(service.snapshot().state).toBe('VALID');
    clock = new Date(clock.getTime() + 2_000); // past valid_until, inside the cache window
    expect(service.snapshot().state).toBe('VALID');
    clock = new Date(clock.getTime() + SNAPSHOT_TTL_MS);
    expect(service.snapshot().state).toBe('GRACE');
  });

  it('start() schedules the heartbeat every 5 minutes and the key refresh every 24 hours; stop() ends both', async () => {
    jest.spyOn(service, 'reload').mockResolvedValue();
    const heartbeat = jest.spyOn(service, 'heartbeat').mockResolvedValue();
    const refresh = jest.spyOn(service, 'refreshKeys').mockResolvedValue();
    jest.useFakeTimers();
    try {
      await service.start();
      expect(heartbeat).toHaveBeenCalledTimes(1); // once at start
      jest.advanceTimersByTime(HEARTBEAT_INTERVAL_MS - 1);
      expect(heartbeat).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1);
      expect(heartbeat).toHaveBeenCalledTimes(2);
      expect(HEARTBEAT_INTERVAL_MS).toBe(5 * 60_000);

      expect(refresh).toHaveBeenCalledTimes(1); // once at start
      jest.advanceTimersByTime(KEY_REFRESH_INTERVAL_MS);
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(KEY_REFRESH_INTERVAL_MS).toBe(DAY_MS);

      service.stop();
      const calls = heartbeat.mock.calls.length;
      jest.advanceTimersByTime(2 * KEY_REFRESH_INTERVAL_MS);
      expect(heartbeat).toHaveBeenCalledTimes(calls);
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  describe('start() on an activated installation that cannot reach the Admin Panel', () => {
    // Final review Minor: without a client or a secret box auth() returns null,
    // heartbeats stop and a paid renewal never arrives. start() says so once.
    const NO_CLIENT = /CENTRAL_ADMIN_URL/;
    const NO_BOX = /HOTEL_SECRET_KEY/;

    async function logsOfStart(partial: Partial<LicensingConfig>, activated = true): Promise<string[]> {
      if (activated) await activate();
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        service = new LicenceService(store, { ...config, ...partial });
        await service.start();
        await service.start(); // a second call must not repeat the line
        await service.idle();
        return error.mock.calls.map((c) => String(c[0]));
      } finally {
        error.mockRestore();
      }
    }

    it('CENTRAL_ADMIN_URL unset: exactly one line naming it', async () => {
      const lines = await logsOfStart({ client: null });
      expect(lines.filter((l) => NO_CLIENT.test(l))).toHaveLength(1);
      expect(lines.filter((l) => NO_BOX.test(l))).toHaveLength(0);
    });

    it('HOTEL_SECRET_KEY missing or malformed: exactly one line naming it, without any key material', async () => {
      const lines = await logsOfStart({ secretBox: null });
      const hit = lines.filter((l) => NO_BOX.test(l));
      expect(hit).toHaveLength(1);
      expect(lines.filter((l) => NO_CLIENT.test(l))).toHaveLength(0);
      const { rows } = await t.pool.query(`SELECT installation_id FROM installation_licence`);
      expect(hit[0]).not.toContain(rows[0].installation_id);
    });

    it('not activated: nothing to say (nothing to keep fresh yet)', async () => {
      const lines = await logsOfStart({ client: null, secretBox: null }, false);
      expect(lines.filter((l) => NO_CLIENT.test(l) || NO_BOX.test(l))).toEqual([]);
    });

    it('fully configured: no such line', async () => {
      const lines = await logsOfStart({});
      expect(lines.filter((l) => NO_CLIENT.test(l) || NO_BOX.test(l))).toEqual([]);
    });
  });

  // Review Focus 1 and 3: a refused body must never stop licence renewal, and seq only rises.
  describe('heartbeat body, older centres and seq', () => {
    const HOUR_MS = 3_600_000;
    const MINUTE_MS = 60_000;
    const bodies = () => requestsTo('/v1/heartbeat').map((r) => JSON.parse(r.body) as Record<string, unknown>);
    const storedRow = async () =>
      (await t.pool.query<{ heartbeat_seq: string; last_contact_at: Date | null }>(
        'SELECT heartbeat_seq, last_contact_at FROM installation_licence',
      )).rows[0];

    beforeEach(async () => {
      await activate();
      await service.reload();
    });

    it('a phase 3 centre gets the full body once (version, protocolVersion 1, seq) and no fallback happens', async () => {
      await service.heartbeat();
      expect(bodies()).toEqual([{ version: APP_VERSION, protocolVersion: 1, seq: expect.any(Number) }]);
      expect(bodies()[0].seq as number).toBeGreaterThanOrEqual(1);
      expect(fake.heartbeats().map((h) => h.applied)).toEqual([true]);
    });

    it('a centre from before phase 3 answers 422 unknown_field: the same beat goes again as {version}, and the new licence is still fetched and stored', async () => {
      fake.setHeartbeatMode('legacy');
      fake.setLicence({ modules: ['hotel.core', 'hotel.folio'] });
      await service.heartbeat();

      const sent = bodies();
      expect(sent).toHaveLength(2);
      expect(Object.keys(sent[0]).sort()).toEqual(['protocolVersion', 'seq', 'version']);
      expect(sent[1]).toEqual({ version: APP_VERSION });
      // Only the second one was accepted, and renewal went on.
      expect(fake.heartbeats()).toHaveLength(1);
      expect(requestsTo('/v1/license')).toHaveLength(1);
      expect((await store.get())!.envelope.payload.revision).toBe(2);
      expect(service.snapshot().modules).toEqual(['hotel.core', 'hotel.folio']);
    });

    it('after a fallback only {version} is sent for 6 h, then the full body is tried again', async () => {
      fake.setHeartbeatMode('legacy');
      const start = clock.getTime();
      await service.heartbeat(); // full (422) + {version}
      expect(bodies()).toHaveLength(2);

      clock = new Date(start + 5 * MINUTE_MS);
      await service.heartbeat();
      clock = new Date(start + 6 * HOUR_MS - 1_000);
      await service.heartbeat();
      // One request each, and the body is the short one.
      expect(bodies().slice(2)).toEqual([{ version: APP_VERSION }, { version: APP_VERSION }]);

      // The centre was updated meanwhile; 6 h are over: the full body goes again and is accepted.
      fake.setHeartbeatMode('phase3');
      clock = new Date(start + 6 * HOUR_MS + 1_000);
      await service.heartbeat();
      const sent = bodies();
      expect(sent).toHaveLength(5);
      expect(sent[4]).toEqual({ version: APP_VERSION, protocolVersion: 1, seq: expect.any(Number) });
      expect(fake.heartbeats().at(-1)!.body).toEqual(sent[4]);
    });

    // M3: a body the centre keeps refusing is not retried every 6 h for ever, and it is said once.
    it('a full body that is refused again waits 24 h before the next try, and the refusal is logged once', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        fake.setHeartbeatMode('legacy'); // answers 422 unknown_field to every full body
        const start = clock.getTime();
        await service.heartbeat(); // full (422) + {version}
        clock = new Date(start + 6 * HOUR_MS + 1_000);
        await service.heartbeat(); // 6 h over: full (422) + {version}
        expect(bodies()).toHaveLength(4);

        clock = new Date(start + 6 * HOUR_MS + 1_000 + 23 * HOUR_MS);
        await service.heartbeat();
        expect(bodies()).toHaveLength(5);
        expect(bodies()[4]).toEqual({ version: APP_VERSION });

        clock = new Date(start + 6 * HOUR_MS + 1_000 + 24 * HOUR_MS + 1_000);
        await service.heartbeat(); // the third try: full (422) + {version}
        expect(bodies()).toHaveLength(7);
        expect(bodies()[5]).toMatchObject({ protocolVersion: 1 });

        const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => /Heartbeat body refused/.test(l));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('unknown_field');
      } finally {
        warn.mockRestore();
      }
    });

    it('a body the centre takes again clears the refusal, and a later refusal is logged again', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        fake.setHeartbeatMode('legacy');
        const start = clock.getTime();
        await service.heartbeat();
        fake.setHeartbeatMode('phase3');
        clock = new Date(start + 6 * HOUR_MS + 1_000);
        await service.heartbeat(); // accepted: full body again
        expect(bodies()[2]).toMatchObject({ protocolVersion: 1 });

        fake.setHeartbeatMode('legacy');
        clock = new Date(start + 7 * HOUR_MS);
        await service.heartbeat(); // refused again, as a new first refusal: 6 h, not 24 h
        clock = new Date(start + 7 * HOUR_MS + 6 * HOUR_MS + 1_000);
        await service.heartbeat();
        expect(bodies().at(-2)).toMatchObject({ protocolVersion: 1 });
        expect(warn.mock.calls.map((c) => String(c[0])).filter((l) => /Heartbeat body refused/.test(l))).toHaveLength(2);
      } finally {
        warn.mockRestore();
      }
    });

    it.each(['unknown_field', 'validation_error', 'invalid_timestamp'])(
      'a 422 %s on the full body falls back to {version} at once',
      async (code) => {
        const beat = jest.spyOn(config.client!, 'heartbeat').mockRejectedValueOnce(new ParentRefusal(code, 422, code));
        await service.heartbeat();
        expect(beat).toHaveBeenCalledTimes(2);
        expect(beat.mock.calls[0][1]).toEqual({ version: APP_VERSION, protocolVersion: 1, seq: expect.any(Number) });
        expect(beat.mock.calls[1][1]).toEqual({ version: APP_VERSION });
        expect(fake.heartbeats()).toHaveLength(1);
        // A refused full body is not a reason to skip a licence fetch either.
        fake.setLicence({ modules: ['hotel.core', 'hotel.folio'] });
        await service.heartbeat(); // inside the 6 h: {version} only
        expect(beat.mock.calls[2][1]).toEqual({ version: APP_VERSION });
        expect((await store.get())!.envelope.payload.revision).toBe(2);
      },
    );

    it.each([
      [403, 'installation_revoked'],
      [429, 'rate_limited'],
    ])('a %i %s refusal is not a reason to fall back: one request, no retry', async (status, code) => {
      const beat = jest.spyOn(config.client!, 'heartbeat').mockRejectedValueOnce(new ParentRefusal(code, status, code));
      await service.heartbeat();
      expect(beat).toHaveBeenCalledTimes(1);
      // The next beat still tries the full body.
      await service.heartbeat();
      expect(beat.mock.calls[1][1]).toEqual({ version: APP_VERSION, protocolVersion: 1, seq: expect.any(Number) });
    });

    it('seq rises across service instances on one database (a restart never goes back)', async () => {
      const first = newService();
      await first.reload();
      await first.heartbeat();
      const second = newService(); // a restarted API: same database, new memory
      await second.reload();
      await second.heartbeat();

      const sent = fake.heartbeats();
      expect(sent).toHaveLength(2);
      const seqs = sent.map((h) => h.body.seq as number);
      expect(seqs[1]).toBeGreaterThan(seqs[0]);
      expect(sent.every((h) => h.applied)).toBe(true);
      expect(Number((await storedRow()).heartbeat_seq)).toBe(seqs[1]);
    });

    it('two instances beating at the same moment get two different seq values', async () => {
      const a = newService();
      const b = newService();
      await Promise.all([a.reload(), b.reload()]);
      await Promise.all([a.heartbeat(), b.heartbeat()]);
      const sent = fake.heartbeats();
      expect(sent).toHaveLength(2);
      expect(new Set(sent.map((h) => h.body.seq)).size).toBe(2);
      expect(sent.every((h) => h.applied)).toBe(true);
    });

    it('a database restored from an older dump still sends a seq above every one sent before', async () => {
      await service.heartbeat();
      clock = new Date(clock.getTime() + 5 * MINUTE_MS);
      await service.heartbeat();
      const sentBefore = Math.max(...fake.heartbeats().map((h) => h.body.seq as number));
      expect(fake.highestSeq((await store.get())!.installationId)).toBe(sentBefore);

      // The documented rollback: the dump knows only the first seq values.
      await t.pool.query('UPDATE installation_licence SET heartbeat_seq = 1');
      clock = new Date(clock.getTime() + 10 * MINUTE_MS); // a restore takes minutes
      const restored = newService();
      await restored.reload();
      await restored.heartbeat();

      const last = fake.heartbeats().at(-1)!;
      expect(last.body.seq as number).toBeGreaterThan(sentBefore);
      expect(last.applied).toBe(true);
    });

    it('the centre\'s seq window holds: the first counted beat stays under 1,000,000, later ones within 1,000,000 of the last accepted', async () => {
      // 2030: a clock-based floor alone (minutes since 2026-01-01) is above 2,000,000.
      clock = new Date('2030-06-01T00:00:00.000Z');
      await service.heartbeat();
      await service.heartbeat();
      const sent = fake.heartbeats();
      // The fake enforces CA's seq_out_of_range rule; nothing fell back.
      expect(requestsTo('/v1/heartbeat')).toHaveLength(2);
      expect(sent.map((h) => h.applied)).toEqual([true, true]);
      expect(sent[0].body.seq as number).toBeLessThanOrEqual(1_000_000);
      expect(sent[1].body.seq as number).toBeGreaterThan(sent[0].body.seq as number);
    });

    // Review finding (26.11.2027): every send used to take a seq and move the window, failed ones too.
    // Past 1,000,000 minutes since 2026-01-01 a few failed sends made the next "first counted" beat
    // larger than 1,000,000: 422 seq_out_of_range for ever, telemetry stopped.
    it('beats that never reached the centre past 26.11.2027 do not use up its window: the next one is counted', async () => {
      clock = new Date('2028-03-01T00:00:00.000Z');
      fake.setDown(true);
      for (let i = 0; i < 3; i++) {
        clock = new Date(clock.getTime() + 5 * MINUTE_MS);
        await service.heartbeat();
      }
      fake.setDown(false);
      clock = new Date(clock.getTime() + 5 * MINUTE_MS);
      await service.heartbeat();
      clock = new Date(clock.getTime() + 5 * MINUTE_MS);
      await service.heartbeat();

      // Three failed, two accepted as full bodies: no 422, no fallback to {version}.
      expect(requestsTo('/v1/heartbeat')).toHaveLength(5);
      const counted = fake.heartbeats();
      expect(counted.map((h) => h.applied)).toEqual([true, true]);
      expect(counted[0].body.seq as number).toBeLessThanOrEqual(1_000_000);
      expect(counted[1].body.seq as number).toBeGreaterThan(counted[0].body.seq as number);
      expect(fake.highestSeq((await store.get())!.installationId)).toBe(counted[1].body.seq);
    });

    it('last_contact_at is set on a 200 and only then', async () => {
      fake.setDown(true);
      await service.heartbeat();
      expect((await storedRow()).last_contact_at).toBeNull();

      fake.setDown(false);
      fake.setRefusal({ status: 403, code: 'installation_revoked' });
      await service.heartbeat();
      expect((await storedRow()).last_contact_at).toBeNull();

      fake.setRefusal(null);
      await service.heartbeat();
      expect((await storedRow()).last_contact_at?.getTime()).toBe(clock.getTime());
    });
  });

  describe('assertLimit', () => {
    async function withLimits(limits: Record<string, number | null>): Promise<void> {
      await activate({ licence: { limits } });
      await service.reload();
    }

    it('rooms = 2, wanted = 3: limit_exceeded with key, limit, wanted', async () => {
      await withLimits({ rooms: 2 });
      const err = catchDomain(() => service.assertLimit('rooms', 3));
      expect(err.code).toBe('limit_exceeded');
      expect(err.status).toBe(403);
      expect(err.details).toEqual({ key: 'rooms', limit: 2, wanted: 3 });
      // The boundary is allowed.
      expect(() => service.assertLimit('rooms', 2)).not.toThrow();
    });

    it('rooms = null: no limit', async () => {
      await withLimits({ rooms: null });
      expect(() => service.assertLimit('rooms', 1_000_000)).not.toThrow();
    });

    it('a key the licence does not have: limit_exceeded (unknown is closed)', async () => {
      await withLimits({ rooms: 5 });
      const err = catchDomain(() => service.assertLimit('users', 1));
      expect(err.code).toBe('limit_exceeded');
      expect(err.details).toEqual({ key: 'users', limit: 0, wanted: 1 });
    });

    it('wanted that is not a non-negative safe integer is a caller error, even with no limit', async () => {
      await withLimits({ rooms: null });
      for (const wanted of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
        expect(() => service.assertLimit('rooms', wanted)).toThrow(TypeError);
      }
      expect(() => service.assertLimit('rooms', 0)).not.toThrow();
    });

    it('not activated: limit_exceeded', async () => {
      await service.reload();
      expect(catchDomain(() => service.assertLimit('rooms', 1)).code).toBe('limit_exceeded');
    });
  });
});
