import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import type { LicenseEvaluation, LicensePayload } from '@platform/licensing';
import { DomainError } from '../common/domain-error';
import { LicenceGuard, refusalFor } from './licence.guard';
import type { LicenceService } from './licence.service';
import { InHouseRead, LicensedAction, Unlicensed } from './licensed-action';
import { SAFE_MODE_ALLOWED, SUSPENDED_IN_HOUSE_READ, SUSPENDED_SESSION_ONLY, SUSPENDED_STILL_ALLOWED } from './safe-mode';

// Routes as a controller would declare them.
class Reservations {
  @LicensedAction('hotel.core', 'reservation.view')
  view(): void {}

  @LicensedAction('hotel.core', 'reservation.create')
  create(): void {}

  // A safe action of a module the licence does not include.
  @LicensedAction('hotel.channel', 'reservation.view')
  channelView(): void {}

  @Unlicensed()
  open(): void {}

  unannotated(): void {}
}

class InHouse {
  @LicensedAction('hotel.core', 'stay.check_out')
  checkOut(): void {}
}

// The reads a front desk makes before a check-out, marked as the real routes are (GET /reservations/:id, the folio).
class Desk {
  @InHouseRead()
  @LicensedAction('hotel.core', 'reservation.view')
  reservation(): void {}

  @InHouseRead()
  @LicensedAction('hotel.folio', 'folio.view')
  folio(): void {}

  // Marked, but its action is not one the owner opened: stays locked.
  @InHouseRead()
  @LicensedAction('hotel.core', 'guest.view')
  guests(): void {}
}

// The cleaners controller: the class action is cleaner.manage, rotate and deactivate override it.
@LicensedAction('hotel.core', 'cleaner.manage')
class Cleaners {
  create(): void {}

  @LicensedAction('hotel.core', 'cleaner.link.revoke')
  rotate(): void {}
}

// The folio corrections as folio.controller.ts declares them: the line storno has its own action.
class FolioLines {
  @LicensedAction('hotel.folio', 'folio.correct')
  correct(): void {}

  @LicensedAction('hotel.folio', 'folio.line.reverse')
  reverse(): void {}
}

@Unlicensed()
class OpenByClass {
  inherits(): void {}

  @LicensedAction('hotel.core', 'reservation.create')
  overridden(): void {}
}

function payload(over: Partial<LicensePayload> = {}): LicensePayload {
  return {
    type: 'license',
    license_id: 'lic-1',
    revision: 1,
    client_id: 'c',
    product: 'hotel',
    installation_id: 'i',
    subscription_status: 'active',
    modules: ['hotel.core'],
    limits: {},
    issued_at: '2026-01-01T00:00:00.000Z',
    valid_until: '2026-02-01T00:00:00.000Z',
    grace_until: '2026-02-08T00:00:00.000Z',
    expiry_mode: 'safe_mode',
    claims: {},
    ...over,
  };
}

const memory = { highestRevision: 1, maxIssuedAt: null, lastServerTime: null };

const STATES: Record<string, LicenseEvaluation | null> = {
  VALID: { state: 'VALID', payload: payload(), memory },
  GRACE: { state: 'GRACE', payload: payload(), memory },
  'EXPIRED safe_mode': { state: 'EXPIRED', payload: payload({ expiry_mode: 'safe_mode' }), memory },
  'EXPIRED hard_lock': { state: 'EXPIRED', payload: payload({ expiry_mode: 'hard_lock' }), memory },
  INVALID: { state: 'INVALID', reason: 'bad_signature' },
  'not activated': null,
};

function guardFor(evaluation: LicenseEvaluation | null, revoked = false, snapshotReason?: string): LicenceGuard {
  const licence = {
    evaluation: () => evaluation,
    isRevoked: () => revoked,
    snapshot: () => ({ reason: snapshotReason }),
  } as unknown as LicenceService;
  return new LicenceGuard(new Reflector(), licence);
}

/** The 403 the guard throws, or null when it lets the route through. */
function refusal(evaluation: LicenseEvaluation | null, cls: new () => object, method: string, revoked = false, snapshotReason?: string, signedIn = true): DomainError | null {
  const handler = (cls.prototype as Record<string, () => void>)[method];
  // AuthGuard sets req.user for a live session only; @Public, token and POS-till routes have none.
  const ctx = new ExecutionContextHost([signedIn ? { user: { id: 'u1', role: 'receptionist' } } : {}, {}], cls as never, handler);
  ctx.setType('http');
  try {
    guardFor(evaluation, revoked, snapshotReason).canActivate(ctx);
    return null;
  } catch (err) {
    if (err instanceof DomainError && err.status === 403) return err;
    throw err;
  }
}

/** 'allow' or the 403 code the guard answered with. */
function decide(evaluation: LicenseEvaluation | null, cls: new () => object, method: string, revoked = false): string {
  return refusal(evaluation, cls, method, revoked)?.code ?? 'allow';
}

describe('LicenceGuard', () => {
  // SPEC section 7, first hit wins. Columns: reservation.view (in the safe
  // set), reservation.create (not in it), reservation.view of a module the
  // licence does not include.
  const table: Array<[string, string, string, string]> = [
    ['VALID', 'allow', 'allow', 'module_not_licensed'],
    ['GRACE', 'allow', 'allow', 'module_not_licensed'],
    ['EXPIRED safe_mode', 'allow', 'safe_mode_blocked', 'module_not_licensed'],
    ['EXPIRED hard_lock', 'expired_hard_lock', 'expired_hard_lock', 'module_not_licensed'],
    ['INVALID', 'invalid_license', 'invalid_license', 'invalid_license'],
    ['not activated', 'not_activated', 'not_activated', 'not_activated'],
  ];

  it.each(table)('%s: view %s, create %s, unlicensed module %s', (state, view, create, channel) => {
    const evaluation = STATES[state];
    expect(decide(evaluation, Reservations, 'view')).toBe(view);
    expect(decide(evaluation, Reservations, 'create')).toBe(create);
    expect(decide(evaluation, Reservations, 'channelView')).toBe(channel);
  });

  it('EXPIRED + safe_mode: reservation.view allowed, reservation.create 403 safe_mode_blocked', () => {
    const expired = STATES['EXPIRED safe_mode'];
    expect(decide(expired, Reservations, 'view')).toBe('allow');
    expect(decide(expired, Reservations, 'create')).toBe('safe_mode_blocked');
  });

  // A suspended or cancelled subscription evaluates as EXPIRED but is not an expiry: reading is locked too.
  // Only the in-house actions (SUSPENDED_STILL_ALLOWED) keep their old answer, whatever the expiry_mode says.
  it.each(['suspended', 'cancelled'] as const)('%s subscription: reading and changes are 403 licence_suspended, in-house actions keep working', (status) => {
    for (const expiry_mode of ['safe_mode', 'hard_lock'] as const) {
      const evaluation: LicenseEvaluation = { state: 'EXPIRED', payload: payload({ subscription_status: status, expiry_mode }), memory };
      expect(decide(evaluation, Reservations, 'view')).toBe('licence_suspended');
      expect(decide(evaluation, Reservations, 'create')).toBe('licence_suspended');
      expect(decide(evaluation, Reservations, 'open')).toBe('allow');
      expect(decide(evaluation, InHouse, 'checkOut')).toBe(expiry_mode === 'safe_mode' ? 'allow' : 'expired_hard_lock');
    }
  });

  // Revoked by the Admin Panel: the signed licence itself may still say VALID, the stored revocation locks it.
  it('revoked: reading and changes are 403 licence_revoked even on a VALID licence, @Unlicensed and in-house actions as when suspended', () => {
    const valid = STATES.VALID;
    expect(decide(valid, Reservations, 'view', true)).toBe('licence_revoked');
    expect(decide(valid, Reservations, 'create', true)).toBe('licence_revoked');
    expect(decide(valid, Reservations, 'open', true)).toBe('allow');
    expect(decide(valid, InHouse, 'checkOut', true)).toBe('allow');
    const hardLock: LicenseEvaluation = { state: 'EXPIRED', payload: payload({ expiry_mode: 'hard_lock' }), memory };
    expect(decide(hardLock, InHouse, 'checkOut', true)).toBe('expired_hard_lock');
    expect(decide(valid, Reservations, 'view', false)).toBe('allow');
  });

  // Owner decision 2026-12-27 ("Recepcija sme da vidi goste radi odjave"): under a suspension or revocation a marked
  // read (@InHouseRead) with an action in SUSPENDED_IN_HOUSE_READ passes for a session, and the request carries the
  // refusal the handler gives for anything not in the house (InHouseGate). The in-house filter itself is e2e
  // (suspended-checkout-flow.e2e-spec.ts).
  describe('in-house reads under a suspension or revocation', () => {
    /** The guard's answer for one request object (it may be written to). */
    function pass(evaluation: LicenseEvaluation, cls: new () => object, method: string, req: Record<string, unknown>, revoked = false): string {
      const handler = (cls.prototype as Record<string, () => void>)[method];
      const ctx = new ExecutionContextHost([req, {}], cls as never, handler);
      ctx.setType('http');
      try {
        guardFor(evaluation, revoked).canActivate(ctx);
        return 'allow';
      } catch (err) {
        if (err instanceof DomainError && err.status === 403) return err.code;
        throw err;
      }
    }
    const session = () => ({ user: { id: 'u1', role: 'receptionist' } });
    const suspendedIn = (expiry_mode: 'safe_mode' | 'hard_lock'): LicenseEvaluation => ({
      state: 'EXPIRED',
      payload: payload({ subscription_status: 'suspended', expiry_mode, modules: ['hotel.core', 'hotel.folio'] }),
      memory,
    });
    const validWithFolio: LicenseEvaluation = { state: 'VALID', payload: payload({ modules: ['hotel.core', 'hotel.folio'] }), memory };

    // Mutation: drop the @InHouseRead branch from the guard (the two reads answer licence_suspended / licence_revoked),
    // or set licenceInHouseOnly without the lock code (the toEqual on the request fails).
    it('a session passes the marked reads and the request names the lock; suspended and revoked', () => {
      for (const method of ['reservation', 'folio']) {
        const req: Record<string, unknown> = session();
        expect(pass(suspendedIn('safe_mode'), Desk, method, req)).toBe('allow');
        expect(req.licenceInHouseOnly).toEqual({
          code: 'licence_suspended',
          module: method === 'folio' ? 'hotel.folio' : 'hotel.core',
          action: method === 'folio' ? 'folio.view' : 'reservation.view',
        });
        const revokedReq: Record<string, unknown> = session();
        expect(pass(validWithFolio, Desk, method, revokedReq, true)).toBe('allow');
        expect(revokedReq.licenceInHouseOnly).toMatchObject({ code: 'licence_revoked' });
      }
    });

    // Mutation: drop the req.apiKey or the signed-in condition (a key or an anonymous call passes), the
    // SUSPENDED_IN_HOUSE_READ check (the marked guest.view passes), or the marker check (the unmarked view passes).
    it('an automation key, a call without a session, an unmarked read and a marked read of another action stay locked', () => {
      const evaluation = suspendedIn('safe_mode');
      const key: Record<string, unknown> = { ...session(), apiKey: { id: 'k1', scope: 'read', keyPrefix: 'abcd1234' } };
      expect(pass(evaluation, Desk, 'reservation', key)).toBe('licence_suspended');
      expect(key.licenceInHouseOnly).toBeUndefined();
      expect(pass(validWithFolio, Desk, 'folio', { ...key }, true)).toBe('licence_revoked');
      expect(pass(evaluation, Desk, 'reservation', {})).toBe('licence_suspended');
      expect(pass(evaluation, Reservations, 'view', session())).toBe('licence_suspended');
      expect(pass(evaluation, Desk, 'guests', session())).toBe('licence_suspended');
    });

    // Mutation: return before the resolver for a marked read (hard_lock would let it through).
    it('hard_lock still locks them (expired_hard_lock), as it locks check-out', () => {
      expect(pass(suspendedIn('hard_lock'), Desk, 'reservation', session())).toBe('expired_hard_lock');
      expect(pass(suspendedIn('hard_lock'), Desk, 'folio', session())).toBe('expired_hard_lock');
    });

    // Mutation: set licenceInHouseOnly outside the `lock !== null` branch (a VALID or merely expired licence would
    // mark the request and InHouseGate would hide every guest not in the house).
    it('without a lock nothing is marked: a valid licence and a real expiry in safe mode read as before', () => {
      const valid: Record<string, unknown> = session();
      expect(pass(validWithFolio, Desk, 'reservation', valid)).toBe('allow');
      expect(valid.licenceInHouseOnly).toBeUndefined();
      const expired: Record<string, unknown> = session();
      expect(pass({ state: 'EXPIRED', payload: payload({ modules: ['hotel.core', 'hotel.folio'] }), memory }, Desk, 'folio', expired)).toBe('allow');
      expect(expired.licenceInHouseOnly).toBeUndefined();
    });

    // Mutation: add any action to SUSPENDED_IN_HOUSE_READ (e.g. guest.view, calendar.view, business_day.view), or move
    // one of the two into SUSPENDED_STILL_ALLOWED (then hard_lock and keys would no longer lock it as above).
    it('SUSPENDED_IN_HOUSE_READ is the reservation and folio reads only, inside SAFE_MODE_ALLOWED and apart from SUSPENDED_STILL_ALLOWED', () => {
      expect([...SUSPENDED_IN_HOUSE_READ].sort()).toEqual(['folio.view', 'reservation.view']);
      for (const action of SUSPENDED_IN_HOUSE_READ) {
        expect(SAFE_MODE_ALLOWED.has(action)).toBe(true);
        expect(SUSPENDED_STILL_ALLOWED.has(action)).toBe(false);
      }
    });
  });

  it('an ordinary expiry and past_due are not a suspension: reading stays in safe mode', () => {
    const expired: LicenseEvaluation = { state: 'EXPIRED', payload: payload({ subscription_status: 'active' }), memory };
    expect(decide(expired, Reservations, 'view')).toBe('allow');
    const pastDue: LicenseEvaluation = { state: 'VALID', payload: payload({ subscription_status: 'past_due' }), memory };
    expect(decide(pastDue, Reservations, 'view')).toBe('allow');
  });

  // The public cleaner link stays readable after a real expiry, so cutting it off must too; issuing a link must not.
  it.each([
    ['VALID', 'allow', 'allow'],
    ['EXPIRED safe_mode', 'safe_mode_blocked', 'allow'],
    ['EXPIRED hard_lock', 'expired_hard_lock', 'expired_hard_lock'],
  ])('%s: cleaner.manage %s, cleaner.link.revoke %s', (state, manage, revoke) => {
    expect(decide(STATES[state], Cleaners, 'create')).toBe(manage);
    expect(decide(STATES[state], Cleaners, 'rotate')).toBe(revoke);
  });

  it('a suspended subscription keeps the cleaner link revocation locked too (hard)', () => {
    for (const expiry_mode of ['safe_mode', 'hard_lock'] as const) {
      const evaluation: LicenseEvaluation = { state: 'EXPIRED', payload: payload({ subscription_status: 'suspended', expiry_mode }), memory };
      expect(decide(evaluation, Cleaners, 'rotate')).toBe('licence_suspended');
    }
  });

  // business_day.status (GET /business-day, the open day the close sends) joined on 2026-12-28 (owner decision L1);
  // business_day.view (the closed days and their reports) must stay out.
  // folio.line.reverse joined on 2026-12-28 (training lines): the storno of a training line, which the payment and the
  // check-out wait for; a real line is still held to folio.correct (refusalFor, tested below and in training-mode.e2e-spec).
  // eturista.check_out and eturista.view: owner decisions of 2026-12-28 (a guest who leaves is still reported out; the
  // list stays readable, cut to the guests in the house by the service). eturista.export and eturista.check_in are not here.
  // Mutation: drop business_day.status, folio.line.reverse or an eturista action from SUSPENDED_STILL_ALLOWED, or add
  // business_day.view, eturista.export or folio.correct (payment voids) to it -> this fails.
  it('SUSPENDED_STILL_ALLOWED is only the in-house actions, the open day the close needs and the e-Turista check-out and list, a subset of SAFE_MODE_ALLOWED', () => {
    expect([...SUSPENDED_STILL_ALLOWED].sort()).toEqual([
      'business_day.close',
      'business_day.status',
      'eturista.check_out',
      'eturista.view',
      'folio.document',
      'folio.line.reverse',
      'folio.pay',
      'stay.check_out',
    ]);
    for (const action of SUSPENDED_STILL_ALLOWED) expect(SAFE_MODE_ALLOWED.has(action)).toBe(true);
  });

  // FolioService.reverseLine holds a real line to folio.correct with refusalFor; it must give exactly what the guard gives
  // that action, in every state, while the route's own action (folio.line.reverse) is let through wherever payment is.
  // Mutations: refusalFor without the lock branch (suspended answers allow) or without why() (hard_lock loses
  // licenceStatus); folio.line.reverse out of either set -> the second half fails.
  it('refusalFor answers what the guard answers a signed-in person, and folio.line.reverse opens where folio.correct does not', () => {
    const FOLIO = ['hotel.core', 'hotel.folio'];
    const cases: Array<[string, LicenseEvaluation | null, boolean]> = [
      ['VALID', { state: 'VALID', payload: payload({ modules: FOLIO }), memory }, false],
      ['GRACE', { state: 'GRACE', payload: payload({ modules: FOLIO }), memory }, false],
      ['EXPIRED safe_mode', { state: 'EXPIRED', payload: payload({ modules: FOLIO }), memory }, false],
      ['EXPIRED hard_lock', { state: 'EXPIRED', payload: payload({ modules: FOLIO, expiry_mode: 'hard_lock' }), memory }, false],
      ['suspended safe_mode', { state: 'EXPIRED', payload: payload({ modules: FOLIO, subscription_status: 'suspended' }), memory }, false],
      ['suspended hard_lock', { state: 'EXPIRED', payload: payload({ modules: FOLIO, subscription_status: 'suspended', expiry_mode: 'hard_lock' }), memory }, false],
      ['revoked', { state: 'VALID', payload: payload({ modules: FOLIO }), memory }, true],
      ['INVALID', STATES.INVALID, false],
      ['not activated', null, false],
      ['VALID without hotel.folio', STATES.VALID, false],
    ];
    const seen = cases.map(([name, evaluation, revoked]) => {
      const licence = { evaluation: () => evaluation, isRevoked: () => revoked, snapshot: () => ({ reason: undefined }) } as unknown as LicenceService;
      const service = refusalFor(licence, { module: 'hotel.folio', action: 'folio.correct' });
      const guard = refusal(evaluation, FolioLines, 'correct', revoked);
      expect([name, service?.code, service?.details]).toEqual([name, guard?.code, guard?.details]);
      return [name, guard?.code ?? 'allow', decide(evaluation, FolioLines, 'reverse', revoked)];
    });
    expect(seen).toEqual([
      ['VALID', 'allow', 'allow'],
      ['GRACE', 'allow', 'allow'],
      ['EXPIRED safe_mode', 'safe_mode_blocked', 'allow'],
      ['EXPIRED hard_lock', 'expired_hard_lock', 'expired_hard_lock'],
      ['suspended safe_mode', 'licence_suspended', 'allow'],
      ['suspended hard_lock', 'licence_suspended', 'expired_hard_lock'],
      ['revoked', 'licence_revoked', 'allow'],
      ['INVALID', 'invalid_license', 'invalid_license'],
      ['not activated', 'not_activated', 'not_activated'],
      ['VALID without hotel.folio', 'module_not_licensed', 'module_not_licensed'],
    ]);
  });

  // Owner decision D1 (2026-12-28): under a lock a key does not read the open day. Mutation: empty SUSPENDED_SESSION_ONLY.
  it('SUSPENDED_SESSION_ONLY is the open day alone, inside SUSPENDED_STILL_ALLOWED', () => {
    expect([...SUSPENDED_SESSION_ONLY]).toEqual(['business_day.status']);
    for (const action of SUSPENDED_SESSION_ONLY) expect(SUSPENDED_STILL_ALLOWED.has(action)).toBe(true);
  });

  it('module not in the licence: 403 module_not_licensed even in safe mode', () => {
    expect(SAFE_MODE_ALLOWED.has('reservation.view')).toBe(true);
    expect(decide(STATES['EXPIRED safe_mode'], Reservations, 'channelView')).toBe('module_not_licensed');
  });

  it('not activated: 403 not_activated', () => {
    expect(decide(null, Reservations, 'view')).toBe('not_activated');
  });

  it('the denial is a DomainError with a user message and the reason as code', () => {
    const handler = Reservations.prototype.create;
    const ctx = new ExecutionContextHost([{}, {}], Reservations as never, handler);
    let caught: unknown;
    try {
      guardFor(STATES['EXPIRED safe_mode']).canActivate(ctx);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(DomainError);
    expect(caught).toMatchObject({ code: 'safe_mode_blocked', status: 403, details: { module: 'hotel.core', action: 'reservation.create' } });
    expect((caught as DomainError).message).toMatch(/siguran režim|sigurnom režimu/i);
  });

  // The recepcija screens turn these details into the sentence for the person at the desk.
  describe('details that explain the refusal', () => {
    it('INVALID: the real reason of the snapshot, not the placeholder of the synthesised evaluation', () => {
      const placeholder: LicenseEvaluation = { state: 'INVALID', reason: 'bad_format' };
      expect(refusal(placeholder, Reservations, 'view', false, 'clock_rollback')?.details).toEqual({
        module: 'hotel.core',
        action: 'reservation.view',
        reason: 'clock_rollback',
      });
      expect(refusal(placeholder, Reservations, 'view')?.details).toEqual({ module: 'hotel.core', action: 'reservation.view' });
    });

    it.each(['suspended', 'cancelled'] as const)('hard_lock + %s: the in-house refusal names the status', (status) => {
      const evaluation: LicenseEvaluation = { state: 'EXPIRED', payload: payload({ subscription_status: status, expiry_mode: 'hard_lock' }), memory };
      const denied = refusal(evaluation, InHouse, 'checkOut');
      expect(denied?.code).toBe('expired_hard_lock');
      expect(denied?.details).toMatchObject({ licenceStatus: status });
    });

    it('hard_lock + revoked names the revocation; a plain expiry names nothing', () => {
      const hardLock: LicenseEvaluation = { state: 'EXPIRED', payload: payload({ expiry_mode: 'hard_lock' }), memory };
      expect(refusal(hardLock, InHouse, 'checkOut', true)?.details).toMatchObject({ licenceStatus: 'revoked' });
      expect(refusal(hardLock, InHouse, 'checkOut')?.details).toEqual({ module: 'hotel.core', action: 'stay.check_out' });
      expect(refusal(STATES['EXPIRED safe_mode'], Reservations, 'create')?.details).toEqual({ module: 'hotel.core', action: 'reservation.create' });
    });

    // Token links (the cleaner's page) and the POS till are @Public: no session, so the caller gets the code and the
    // generic sentence only, never why the licence is locked.
    it('a request without a session (public, token or POS till) never gets the reason or the status', () => {
      const placeholder: LicenseEvaluation = { state: 'INVALID', reason: 'bad_format' };
      const invalid = refusal(placeholder, Reservations, 'view', false, 'clock_rollback', false);
      expect(invalid?.code).toBe('invalid_license');
      expect(invalid?.details).toEqual({ module: 'hotel.core', action: 'reservation.view' });

      for (const status of ['suspended', 'cancelled'] as const) {
        const evaluation: LicenseEvaluation = { state: 'EXPIRED', payload: payload({ subscription_status: status, expiry_mode: 'hard_lock' }), memory };
        const denied = refusal(evaluation, InHouse, 'checkOut', false, undefined, false);
        expect(denied?.code).toBe('expired_hard_lock');
        expect(denied?.details).toEqual({ module: 'hotel.core', action: 'stay.check_out' });
      }
      const hardLock: LicenseEvaluation = { state: 'EXPIRED', payload: payload({ expiry_mode: 'hard_lock' }), memory };
      expect(refusal(hardLock, InHouse, 'checkOut', true, undefined, false)?.details).toEqual({ module: 'hotel.core', action: 'stay.check_out' });
    });

    it('a signed-in user gets them (same cases, session present)', () => {
      const placeholder: LicenseEvaluation = { state: 'INVALID', reason: 'bad_format' };
      expect(refusal(placeholder, Reservations, 'view', false, 'clock_rollback', true)?.details).toMatchObject({ reason: 'clock_rollback' });
      const suspended: LicenseEvaluation = { state: 'EXPIRED', payload: payload({ subscription_status: 'suspended', expiry_mode: 'hard_lock' }), memory };
      expect(refusal(suspended, InHouse, 'checkOut', false, undefined, true)?.details).toMatchObject({ licenceStatus: 'suspended' });
    });

    it('every refusal the guard can throw has its own sentence, none is the generic fallback', () => {
      const cases: Array<[LicenseEvaluation | null, new () => object, string, boolean?]> = [
        [null, Reservations, 'view'],
        [STATES.INVALID, Reservations, 'view'],
        [STATES.VALID, Reservations, 'channelView'],
        [STATES['EXPIRED safe_mode'], Reservations, 'create'],
        [STATES['EXPIRED hard_lock'], Reservations, 'view'],
        [STATES.VALID, Reservations, 'view', true],
        [{ state: 'EXPIRED', payload: payload({ subscription_status: 'suspended' }), memory }, Reservations, 'view'],
        [STATES.VALID, Reservations, 'unannotated'],
      ];
      const seen = new Set<string>();
      for (const [evaluation, cls, method, revoked] of cases) {
        const denied = refusal(evaluation, cls, method, revoked);
        expect(denied).not.toBeNull();
        expect(denied!.message).not.toBe('Pristup nije dozvoljen licencom.');
        expect(denied!.message).not.toBe(denied!.code);
        seen.add(denied!.code);
      }
      expect([...seen].sort()).toEqual(
        ['expired_hard_lock', 'invalid_license', 'licence_revoked', 'licence_suspended', 'module_not_licensed', 'not_activated', 'route_not_classified', 'safe_mode_blocked'],
      );
    });
  });

  it('@Unlicensed routes pass in every state, including not activated and INVALID', () => {
    for (const evaluation of Object.values(STATES)) {
      expect(decide(evaluation, Reservations, 'open')).toBe('allow');
      expect(decide(evaluation, OpenByClass, 'inherits')).toBe('allow');
    }
  });

  it('a method annotation overrides the class annotation', () => {
    expect(decide(STATES['EXPIRED safe_mode'], OpenByClass, 'overridden')).toBe('safe_mode_blocked');
  });

  it('a route with neither annotation is denied in every state (fail closed)', () => {
    for (const evaluation of Object.values(STATES)) {
      expect(decide(evaluation, Reservations, 'unannotated')).toBe('route_not_classified');
    }
  });

  it('SAFE_MODE_ALLOWED is exactly the five 1a view actions, the ten 1b actions (business_day.view split into it and business_day.status), folio.line.reverse (the storno of a training line), hk.view, maint.view, company.view, the five phase 3 view actions, ical.view, the three read-only report actions and six read-only list actions (cleaners, cleaner link, hub status, POS devices, online settings, card links), cleaner.link.revoke and the automation key list and revocation', () => {
    expect([...SAFE_MODE_ALLOWED].sort()).toEqual(
      [
        'business_day.close',
        'business_day.status',
        'business_day.view',
        'calendar.view',
        'card_link.view',
        'cleaner.link.revoke',
        'cleaner.task.view',
        'cleaner.view',
        'company.view',
        'eturista.check_out',
        'eturista.export',
        'eturista.view',
        'folio.document',
        'folio.line.reverse',
        'folio.pay',
        'folio.view',
        'gallery.view',
        'guest.view',
        'hk.view',
        'hub.view',
        'ical.view',
        'ips.view',
        'legal_profile.view',
        'maint.view',
        'mcp_key.revoke',
        'mcp_key.view',
        'message.view',
        'portal.view',
        'pos.device.view',
        'rate.view',
        'report.occupancy',
        'report.revenue',
        'report.tax',
        'request.view',
        'reservation.view',
        'settings.view',
        'site.view',
        'stay.check_out',
        'unit.view',
        'user.view',
        'widget.view',
      ],
    );
    // Changes that are not legal or operational necessities stay out (plan Task 3; phase 3: request.decide is blocked).
    for (const action of ['stay.check_in', 'guest.manage', 'folio.charge', 'folio.correct', 'settings.manage', 'legal_profile.manage', 'message.resend', 'hk.update', 'maint.manage', 'company.manage', 'invoice.issue', 'sef.submit', 'hub.manage', 'request.decide', 'widget.manage', 'gallery.manage', 'site.edit', 'site.publish', 'card_link.create', 'portal.manage', 'ical.refresh', 'ical.manage', 'ical.convert', 'cleaner.manage', 'cleaner.task', 'pos.device.manage', 'pos.charge', 'pos.in_house', 'mcp_key.manage']) {
      expect(SAFE_MODE_ALLOWED.has(action)).toBe(false);
    }
  });
});
