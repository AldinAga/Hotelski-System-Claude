import { METHOD_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import type { LicenseEvaluation, LicensePayload } from '@platform/licensing';
import { DomainError } from '../common/domain-error';
import { LicenceGuard } from '../licensing/licence.guard';
import type { LicenceService } from '../licensing/licence.service';
import { LICENSED_ACTION, type LicensedActionMeta } from '../licensing/licensed-action';
import { IcalConflictsController } from './ical-conflicts.controller';
import { IcalConvertController } from './ical-convert.controller';
import { IcalFeedsController } from './ical-feeds.controller';
import { IcalSyncScheduler } from './ical-sync.scheduler';

// Owner decisions 3 and 4 (20.12.2026), without a database: the module hotel.channels is asked of the
// licence on every iCal route and in the sync job, and anything unknown (not activated, invalid, no
// module, expired) is a refusal, never a pass. Literal answers, not read back from the code under test.

type Controller = { prototype: object };
const ROUTES: Array<[string, Controller, string, string]> = [
  ['GET /ical/feeds', IcalFeedsController, 'list', 'ical.view'],
  ['POST /ical/feeds', IcalFeedsController, 'create', 'ical.manage'],
  ['PATCH /ical/feeds/:id', IcalFeedsController, 'update', 'ical.manage'],
  ['DELETE /ical/feeds/:id', IcalFeedsController, 'remove', 'ical.manage'],
  ['POST /ical/feeds/:id/refresh', IcalFeedsController, 'refresh', 'ical.refresh'],
  ['POST /ical/feeds/:id/rotate', IcalFeedsController, 'rotate', 'ical.manage'],
  ['GET /ical/conflicts', IcalConflictsController, 'list', 'ical.view'],
  ['POST /ical/conflicts/:id/resolve', IcalConflictsController, 'resolve', 'ical.convert'],
  ['POST /ical/events/:feedId/:key/convert', IcalConvertController, 'run', 'ical.convert'],
];

const handlerOf = (cls: Controller, method: string): (() => void) => (cls.prototype as Record<string, () => void>)[method];

function routeMethods(cls: Controller): string[] {
  const proto = cls.prototype as Record<string, unknown>;
  const reflector = new Reflector();
  return Object.getOwnPropertyNames(proto).filter(
    (n) => n !== 'constructor' && typeof proto[n] === 'function' && reflector.get(METHOD_METADATA, proto[n] as () => void) !== undefined,
  );
}

const memory = { highestRevision: 1, maxIssuedAt: null, lastServerTime: null };
function payload(modules: string[], over: Partial<LicensePayload> = {}): LicensePayload {
  return {
    type: 'license',
    license_id: 'lic-1',
    revision: 1,
    client_id: 'c',
    product: 'hotel',
    installation_id: 'i',
    subscription_status: 'active',
    modules,
    limits: {},
    issued_at: '2026-01-01T00:00:00.000Z',
    valid_until: '2026-02-01T00:00:00.000Z',
    grace_until: '2026-02-08T00:00:00.000Z',
    expiry_mode: 'safe_mode',
    claims: {},
    ...over,
  };
}

const WITH = ['hotel.core', 'hotel.channels'];
const WITHOUT = ['hotel.core', 'hotel.folio'];
const state = (s: 'VALID' | 'GRACE', modules: string[]): LicenseEvaluation => ({ state: s, payload: payload(modules), memory });
const expired = (modules: string[], over: Partial<LicensePayload> = {}): LicenseEvaluation => ({
  state: 'EXPIRED',
  payload: payload(modules, over),
  memory,
});
const INVALID: LicenseEvaluation = { state: 'INVALID', reason: 'bad_signature' };

function decide(evaluation: LicenseEvaluation | null, cls: Controller, method: string): string {
  const licence = { evaluation: () => evaluation, isRevoked: () => false, snapshot: () => ({ reason: undefined }) } as unknown as LicenceService;
  const ctx = new ExecutionContextHost([{}, {}], cls as never, handlerOf(cls, method));
  ctx.setType('http');
  try {
    return new LicenceGuard(new Reflector(), licence).canActivate(ctx) === true ? 'allow' : 'returned false';
  } catch (err) {
    if (err instanceof DomainError && err.status === 403) return err.code;
    throw err;
  }
}

describe('iCal routes and the licence (owner decisions 3 and 4)', () => {
  it('every route of the three controllers is classified for hotel.channels with the expected action', () => {
    const found = [IcalFeedsController, IcalConflictsController, IcalConvertController].flatMap((c) => routeMethods(c));
    expect(found).toHaveLength(ROUTES.length); // a route added without a row here fails this
    const reflector = new Reflector();
    for (const [, cls, method, action] of ROUTES) {
      expect(reflector.get<LicensedActionMeta | undefined>(LICENSED_ACTION, handlerOf(cls, method))).toEqual({
        module: 'hotel.channels',
        action,
      });
    }
  });

  it.each(ROUTES)('%s: unknown or unavailable is refused, a licence with hotel.channels is the only way in', (_name, cls, method, action) => {
    expect(decide(null, cls, method)).toBe('not_activated');
    expect(decide(INVALID, cls, method)).toBe('invalid_license');
    for (const s of ['VALID', 'GRACE'] as const) {
      expect(decide(state(s, WITHOUT), cls, method)).toBe('module_not_licensed');
      expect(decide(state(s, WITH), cls, method)).toBe('allow');
    }
    // A real expiry: safe mode keeps only the reading routes, hard lock none; a licence without the module is refused first.
    expect(decide(expired(WITH), cls, method)).toBe(action === 'ical.view' ? 'allow' : 'safe_mode_blocked');
    // A suspended or cancelled subscription (the signed licence evaluates to EXPIRED) is not an expiry: it locks reading too.
    expect(decide(expired(WITH, { subscription_status: 'suspended' }), cls, method)).toBe('licence_suspended');
    expect(decide(expired(WITH, { subscription_status: 'cancelled' }), cls, method)).toBe('licence_suspended');
    expect(decide(expired(WITHOUT), cls, method)).toBe('module_not_licensed');
    expect(decide(expired(WITH, { expiry_mode: 'hard_lock' }), cls, method)).toBe('expired_hard_lock');
  });
});

describe('IcalSyncScheduler licence check (owner decisions 3 and 4)', () => {
  const NOW = new Date('2026-12-20T10:00:00Z');
  const ZERO = { pulled: 0, reconciled: 0, exported: 0 };

  function build(evaluation: LicenseEvaluation | null, revoked = false) {
    const dbCall = jest.fn();
    const propertyId = jest.fn().mockRejectedValue(new DomainError('property_missing', 'x', 409));
    const scheduler = new IcalSyncScheduler(
      { execute: dbCall, transaction: dbCall } as never,
      () => NOW,
      {} as never,
      { id: propertyId } as never,
      { evaluation: () => evaluation, isRevoked: () => revoked } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { scheduler, dbCall, propertyId };
  }

  // The third value is "revoked": a revoked installation still evaluates VALID, only isRevoked() says no. Every row
  // carries all three values: jest.each hands the callback a trailing done() when a row is shorter than its parameters.
  const refused: Array<[string, LicenseEvaluation | null, boolean]> = [
    ['revoked installation (signed licence still VALID with hotel.channels)', state('VALID', WITH), true],
    ['not activated', null, false],
    ['invalid', INVALID, false],
    ['no hotel.channels (valid)', state('VALID', WITHOUT), false],
    ['no hotel.channels (grace)', state('GRACE', WITHOUT), false],
    ['expired, safe mode', expired(WITH), false],
    ['expired, hard lock', expired(WITH, { expiry_mode: 'hard_lock' }), false],
    ['suspended subscription', expired(WITH, { subscription_status: 'suspended' }), false],
  ];

  it.each(refused)('%s: the job does not even look for the property, nothing is pulled or written', async (_name, evaluation, revoked) => {
    const { scheduler, dbCall, propertyId } = build(evaluation, revoked);
    expect(await scheduler.runOnce(NOW)).toEqual(ZERO);
    expect(propertyId).not.toHaveBeenCalled();
    expect(dbCall).not.toHaveBeenCalled();
  });

  it.each(refused)('%s: the manual refresh is refused with 403 licence_expired_refresh before any lookup', async (_name, evaluation, revoked) => {
    const { scheduler, dbCall, propertyId } = build(evaluation, revoked);
    await expect(scheduler.refreshNow('3f0c7f4e-1b1d-4c43-9a49-7d2f4d3b6a10')).rejects.toMatchObject({
      code: 'licence_expired_refresh',
      status: 403,
    });
    expect(propertyId).not.toHaveBeenCalled();
    expect(dbCall).not.toHaveBeenCalled();
  });

  it.each([
    ['valid', state('VALID', WITH)],
    ['grace', state('GRACE', WITH)],
  ])('control, %s with hotel.channels: the job goes on to the property and the refresh to its own checks', async (_name, evaluation) => {
    const { scheduler, propertyId } = build(evaluation);
    expect(await scheduler.runOnce(NOW)).toEqual(ZERO);
    expect(propertyId).toHaveBeenCalledTimes(1);
    await expect(scheduler.refreshNow('not-a-uuid')).rejects.toMatchObject({ code: 'ical_feed_not_found' });
  });
});
