import { type Entry, held, LICENCE_CACHE_MS, MAX_THROTTLE_HOLD_MS, throttleHold } from './tenant-licence.service';

// The 429 hold has two guards for "only an active answer without dates": throttleHold() never gives an answer with
// holdsUntil a heldUntil, and held() ignores heldUntil when holdsUntil is set. Each covers the other, so the e2e
// spec cannot see one of them removed; these tests pin each on its own.
//   Mutation 1: in throttleHold() drop `|| last.holdsUntil !== null`        -> "never holds an answer with dates" fails.
//   Mutation 2: in held() drop `entry.holdsUntil === null &&`               -> "held() ignores heldUntil" fails.

const T = Date.parse('2026-12-09T10:00:00Z');
const MIN = 60_000;
const ACTIVE = { status: 'active' as const, modules: ['hotel.core'], limits: {} };
const NONE = { status: 'none', modules: [], limits: {} };

const entry = (e: Partial<Entry>): Entry => ({ answer: ACTIVE, answeredAt: T, receivedAt: T, holdsUntil: null, checkedAt: T, ...e });

describe('the 429 hold', () => {
  it('throttleHold never holds an answer with dates, also one still in force when the 429 comes', () => {
    // graceUntil T+30 min, a 429 at T+25 min with an hour of Retry-After.
    expect(throttleHold(entry({ holdsUntil: T + 30 * MIN }), undefined, T + 25 * MIN, T + 85 * MIN)).toBeUndefined();
    // graceUntil T+3 min, a 429 at T+5 min: not revived either.
    expect(throttleHold(entry({ holdsUntil: T + 3 * MIN }), undefined, T + 5 * MIN, T + 65 * MIN)).toBeUndefined();
  });

  it('held() ignores heldUntil on an answer with dates: it ends at holdsUntil', () => {
    const e = entry({ holdsUntil: T + 30 * MIN, checkedAt: T + 25 * MIN, heldUntil: T + 85 * MIN });
    expect(held(e, T + 30 * MIN - 1)).toEqual(ACTIVE);
    expect(held(e, T + 30 * MIN)).toEqual(NONE);
  });

  it('an answer without dates is held to the next attempt, capped at an hour from its receipt', () => {
    const e = entry({});
    expect(throttleHold(e, undefined, T + LICENCE_CACHE_MS, T + 20 * MIN)).toBe(T + 20 * MIN);
    expect(throttleHold(e, undefined, T + LICENCE_CACHE_MS, T + 2 * 60 * MIN)).toBe(T + MAX_THROTTLE_HOLD_MS);
    // held() honours it for an answer without dates.
    const kept = entry({ checkedAt: T + LICENCE_CACHE_MS, heldUntil: T + 20 * MIN });
    expect(held(kept, T + 20 * MIN - 1)).toEqual(ACTIVE);
    expect(held(kept, T + 20 * MIN)).toEqual(NONE);
  });

  // A hub restarted with its clock set back: `at` is what tenant_licence.judged_at says was already judged.
  //   Mutation 3: in throttleHold() use `now` instead of `at` in stillHeld       -> this test fails.
  //   Mutation 4: in held() compare the heldUntil hold with `now` instead of `at` -> this test fails.
  it('the 429 hold is judged at the latest judged time, not at a clock set back below it', () => {
    const e = entry({});
    // A 429 at T+6 min (the 5 minute window is 1 minute gone) would hold it; judged at T+2 h it is long gone.
    expect(throttleHold(e, undefined, T + 6 * MIN, T + 66 * MIN)).toBe(T + MAX_THROTTLE_HOLD_MS);
    expect(throttleHold(e, undefined, T + 6 * MIN, T + 66 * MIN, T + 120 * MIN)).toBeUndefined();
    // An entry already held to T+20 min is not held once judged at T+25 min, whatever the clock says.
    const kept = entry({ checkedAt: T + 6 * MIN, heldUntil: T + 20 * MIN });
    expect(held(kept, T + 7 * MIN, T + 7 * MIN)).toEqual(ACTIVE);
    expect(held(kept, T + 7 * MIN, T + 25 * MIN)).toEqual(NONE);
  });

  it('no hold without a 429, for a closed answer, or for one gone LICENCE_CACHE_MS before the 429', () => {
    expect(throttleHold(entry({}), undefined, T + LICENCE_CACHE_MS, undefined)).toBeUndefined();
    expect(throttleHold(entry({ answer: { status: 'suspended', modules: [], limits: {} } }), undefined, T + LICENCE_CACHE_MS, T + 20 * MIN)).toBeUndefined();
    expect(throttleHold(null, undefined, T, T + 20 * MIN)).toBeUndefined();
    expect(throttleHold(entry({}), undefined, T + 2 * LICENCE_CACHE_MS - 1, T + 60 * MIN)).toBe(T + MAX_THROTTLE_HOLD_MS);
    expect(throttleHold(entry({}), undefined, T + 2 * LICENCE_CACHE_MS, T + 60 * MIN)).toBeUndefined();
  });
});
