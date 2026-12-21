import {
  acknowledgeAll,
  assertNestedShape,
  assertOwnership,
  buildHeartbeatBody,
  CONTRIBUTOR_TIMEOUT_MS,
  contributedBy,
  FIELD_OWNER,
  HEARTBEAT_CONTRIBUTORS,
  METRIC_KEYS,
  SERVICE_KEYS,
  type HeartbeatAnswer,
  type HeartbeatContributor,
} from './heartbeat-payload';
import type { LicenceState } from './licence.service';
import { HOTEL_PROTOCOL_VERSION } from './protocol';

const logger = () => ({ warn: jest.fn(), error: jest.fn() });

function contributor(name: string, fields: () => Promise<object>, acknowledged?: HeartbeatContributor['acknowledged']): HeartbeatContributor {
  return { name, fields: fields as HeartbeatContributor['fields'], acknowledged };
}

const telemetry = contributor('telemetry', async () => ({ uptimeSec: 42, services: { db: 'ok', outbox: 'ok' }, errorCount: 0 }));
const metrics = contributor('metrics', async () => ({ metrics: { units_active: 12, users_active: 4 } }));
const update = contributor('update', async () => ({
  updateResult: { status: 'succeeded', version: '0.2.0', at: '2026-12-08T10:00:00.000Z' },
}));

describe('heartbeat body', () => {
  it('always has version, protocolVersion 1 and seq, and nothing else when no contributor has anything to say', async () => {
    const body = await buildHeartbeatBody({ version: '0.2.0', seq: 7, contributors: [], logger: logger() });
    expect(body).toEqual({ version: '0.2.0', protocolVersion: 1, seq: 7 });
    expect(HOTEL_PROTOCOL_VERSION).toBe(1);
    // A contributor with nothing true to say returns {} and adds no key.
    const quiet = contributor('telemetry', async () => ({}));
    expect(await buildHeartbeatBody({ version: '0.2.0', seq: 8, contributors: [quiet], logger: logger() })).toEqual({
      version: '0.2.0',
      protocolVersion: 1,
      seq: 8,
    });
  });

  it('merges the fields of every contributor', async () => {
    const body = await buildHeartbeatBody({
      version: '0.2.0',
      seq: 9,
      contributors: [telemetry, metrics, update],
      logger: logger(),
    });
    expect(Object.keys(body).sort()).toEqual(
      ['errorCount', 'metrics', 'protocolVersion', 'seq', 'services', 'updateResult', 'uptimeSec', 'version'].sort(),
    );
    expect(body.metrics).toEqual({ units_active: 12, users_active: 4 });
    expect(body.seq).toBe(9);
  });

  // The wire contract in its two states: at rest exactly 7 keys; with a pending update result 8, once.
  it('at rest the body has exactly 7 keys; while an update result waits it has 8, and the result is only status, version, at', async () => {
    const rest = await buildHeartbeatBody({ version: '0.1.0', seq: 1, contributors: [telemetry, metrics], logger: logger() });
    expect(Object.keys(rest).sort()).toEqual(['errorCount', 'metrics', 'protocolVersion', 'seq', 'services', 'uptimeSec', 'version']);
    const pending = await buildHeartbeatBody({ version: '0.1.0', seq: 2, contributors: [telemetry, metrics, update], logger: logger() });
    expect(Object.keys(pending)).toHaveLength(8);
    expect(pending.updateResult).toEqual({ status: 'succeeded', version: '0.2.0', at: '2026-12-08T10:00:00.000Z' });
  });

  // Review finding: FIELD_OWNER guarded the top level only; any key could ride inside metrics or services.
  describe('nested allowlists (metrics, services, updateResult)', () => {
    it.each([
      ['metrics', contributor('metrics', async () => ({ metrics: { units_active: 1, guest_email: 'ana@primer.test' } }))],
      ['metrics', contributor('metrics', async () => ({ metrics: { units_active: 'Petar Petrovic' } }))],
      ['metrics', contributor('metrics', async () => ({ metrics: { licence_state: 'Petar' } }))],
      ['services', contributor('telemetry', async () => ({ uptimeSec: 1, services: { db: 'ok', 'ana@primer.test': 'ok' } }))],
      ['services', contributor('telemetry', async () => ({ services: { db: 'Petar' } }))],
      ['updateResult', contributor('update', async () => ({ updateResult: { status: 'succeeded', version: '0.2.0', at: 'x', note: 'Petar' } }))],
      ['updateResult', contributor('update', async () => ({ updateResult: { status: 'failed', version: '0.2.0', at: 'x' } }))],
    ])('a contributor with a %s key or value outside the allowlist contributes nothing', async (field, bad) => {
      const log = logger();
      const body = await buildHeartbeatBody({ version: '0.1.0', seq: 1, contributors: [bad], logger: log });
      expect(body).toEqual({ version: '0.1.0', protocolVersion: 1, seq: 1 });
      expect(JSON.stringify(body)).not.toMatch(/Petar|primer/);
      expect(String(log.error.mock.calls[0]?.[0])).toContain(field);
    });

    it('every licence state the metrics contributor can report passes (a new state fails typecheck here first)', () => {
      const states: Record<LicenceState, true> = { VALID: true, GRACE: true, EXPIRED: true, INVALID: true, NOT_ACTIVATED: true };
      for (const state of Object.keys(states)) {
        expect(() => assertNestedShape('metrics', { metrics: { units_active: 0, licence_state: state } })).not.toThrow();
      }
      expect(() => assertNestedShape('telemetry', { services: { db: 'down', outbox: 'degraded' } })).not.toThrow();
    });

    it('every metric the metrics contributor may send is on the list, and only those', () => {
      expect([...METRIC_KEYS].sort()).toEqual(
        ['arrivals_today', 'business_day_lag_days', 'licence_state', 'outbox_failed', 'stays_in_house', 'units_active', 'users_active'],
      );
      expect([...SERVICE_KEYS].sort()).toEqual(['db', 'outbox']);
    });
  });

  describe('field ownership (frozen map)', () => {
    it('every field of the wire contract has one owner, and lastBackupAt has none (H9)', () => {
      expect(Object.isFrozen(FIELD_OWNER)).toBe(true);
      expect(Object.keys(FIELD_OWNER).length).toBeGreaterThanOrEqual(8);
      expect(FIELD_OWNER).toEqual({
        version: 'core',
        protocolVersion: 'core',
        seq: 'core',
        uptimeSec: 'telemetry',
        services: 'telemetry',
        errorCount: 'telemetry',
        metrics: 'metrics',
        updateResult: 'update',
      });
      expect('lastBackupAt' in FIELD_OWNER).toBe(false);
    });

    it('assertOwnership accepts an own field and names the contributor and the key of a foreign one', () => {
      expect(() => assertOwnership('telemetry', { uptimeSec: 1, services: {}, errorCount: 0 })).not.toThrow();
      expect(() => assertOwnership('telemetry', { metrics: {} })).toThrow(/telemetry.*metrics/);
      expect(() => assertOwnership('update', { seq: 1 })).toThrow(/update.*seq/);
      expect(() => assertOwnership('telemetry', { lastBackupAt: '2026-12-08T10:00:00Z' })).toThrow(/lastBackupAt/);
      expect(() => assertOwnership('telemetry', { somethingNew: 1 })).toThrow(/somethingNew/);
    });

    it('a contributor that returns a key it does not own contributes nothing, and the violation is logged', async () => {
      const greedy = contributor('telemetry', async () => ({ uptimeSec: 5, metrics: { guest_name: 'Petar' } }));
      const log = logger();
      const body = await buildHeartbeatBody({ version: '0.2.0', seq: 1, contributors: [greedy, update], logger: log });
      expect(body.metrics).toBeUndefined();
      expect(body.uptimeSec).toBeUndefined();
      // The honest contributor next to it is not punished.
      expect(body.updateResult).toBeDefined();
      expect(log.error).toHaveBeenCalledTimes(1);
      expect(String(log.error.mock.calls[0][0])).toMatch(/telemetry.*metrics/);
    });

    it('a contributor cannot overwrite version, protocolVersion or seq', async () => {
      const forger = contributor('update', async () => ({ seq: 999, version: 'x', protocolVersion: 9 }));
      const body = await buildHeartbeatBody({ version: '0.2.0', seq: 3, contributors: [forger], logger: logger() });
      expect(body).toEqual({ version: '0.2.0', protocolVersion: 1, seq: 3 });
    });
  });

  describe('a contributor never stops the beat', () => {
    it('one that throws is skipped and logged; the other fields are still there', async () => {
      const boom = contributor('telemetry', async () => {
        throw new Error('db down');
      });
      const log = logger();
      const body = await buildHeartbeatBody({ version: '0.2.0', seq: 1, contributors: [boom, metrics, update], logger: log });
      expect(body.uptimeSec).toBeUndefined();
      expect(body.metrics).toEqual({ units_active: 12, users_active: 4 });
      expect(body.updateResult).toBeDefined();
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(String(log.warn.mock.calls[0][0])).toContain('telemetry');
    });

    it('knows which contributors made it into the body, so only they get the answer', async () => {
      const boom = contributor('telemetry', async () => {
        throw new Error('db down');
      });
      const body = await buildHeartbeatBody({ version: '0.2.0', seq: 1, contributors: [boom, metrics], logger: logger() });
      expect([...contributedBy(body)]).toEqual(['metrics']);
    });

    describe('with fake timers', () => {
      beforeEach(() => jest.useFakeTimers());
      afterEach(() => jest.useRealTimers());

      it('one that never resolves is skipped after 3 s; one that needs 2.9 s is kept', async () => {
        expect(CONTRIBUTOR_TIMEOUT_MS).toBe(3_000);
        const hang = contributor('telemetry', () => new Promise<never>(() => undefined));
        const slow = contributor(
          'metrics',
          () => new Promise((resolve) => setTimeout(() => resolve({ metrics: { units_active: 1 } }), 2_900)),
        );
        const log = logger();
        let done = false;
        const pending = buildHeartbeatBody({
          version: '0.2.0',
          seq: 1,
          contributors: [hang, slow, update],
          logger: log,
        }).then((b) => {
          done = true;
          return b;
        });
        await jest.advanceTimersByTimeAsync(2_900);
        expect(done).toBe(false);
        await jest.advanceTimersByTimeAsync(100);
        const body = await pending;
        expect(done).toBe(true);
        expect(body.uptimeSec).toBeUndefined();
        expect(body.metrics).toEqual({ units_active: 1 });
        expect(body.updateResult).toBeDefined();
        expect(log.warn).toHaveBeenCalledTimes(1);
        expect(String(log.warn.mock.calls[0][0])).toContain('telemetry');
      });
    });
  });

  describe('acknowledgeAll', () => {
    const answer: HeartbeatAnswer = { serverTime: '2026-12-08T10:00:00.000Z', latestRevision: 1 };

    it('calls acknowledged on every contributor that has it, even when one throws', async () => {
      const seen: string[] = [];
      const a = contributor('telemetry', async () => ({}), async (got) => {
        seen.push(`a:${got.serverTime}`);
      });
      const bad = contributor('metrics', async () => ({}), async () => {
        throw new Error('boom');
      });
      const c = contributor('update', async () => ({}), async () => {
        seen.push('c');
      });
      const without = contributor('x', async () => ({}));
      const log = logger();
      await acknowledgeAll([a, bad, without, c], answer, log);
      expect(seen).toEqual(['a:2026-12-08T10:00:00.000Z', 'c']);
      expect(log.warn).toHaveBeenCalledTimes(1);
    });
  });

  it('the injection token is a symbol', () => {
    expect(typeof HEARTBEAT_CONTRIBUTORS).toBe('symbol');
  });
});
