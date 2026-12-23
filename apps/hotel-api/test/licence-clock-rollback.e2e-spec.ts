import { LicenceService } from '../src/licensing/licence.service';
import { LicenceStore } from '../src/licensing/licence.store';
import { LICENSING_CONFIG, type LicensingConfig } from '../src/licensing/licensing.config';
import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

// A server clock set far ahead and then back. The library keeps a watermark (memory.highestNow, capped at
// grace_until + 1 ms) and answers INVALID / clock_rollback while the clock is below it. The watermark ends
// only for a licence whose issued_at is later than memory.maxIssuedAt (SPEC rule 7). These specs run the real
// path (app, LicenceService, LicenceStore on a real database, the fake Admin Panel signing with the real SDK)
// and state what is RIGHT: once the Admin Panel sends a newer signed licence, the installation opens again,
// also after a restart. A spec that fails here names a lock the installation cannot leave without support.
//
// Lease of the fake Admin Panel: valid_until = issued_at + 30 d, grace_until = valid_until + 7 d.
jest.setTimeout(300_000);

const settle = (fd: FrontDesk) => fd.app.get(LicenceService).idle();
const stored = async (fd: FrontDesk) => (await fd.app.get(LicenceStore).get())!;
const licence = async (fd: FrontDesk) => (await fd.get('/licence', fd.owner)).body;
/** A licensed read route (hotel.core, unit.view): 200 when the licence lets it through. */
const reading = async (fd: FrontDesk) => {
  const res = await fd.get('/units', fd.owner);
  return [res.status, res.body?.code ?? null];
};
/** A second LicenceService on the same database and config, as after a restart (no timers). */
async function restart(fd: FrontDesk): Promise<LicenceService> {
  const service = new LicenceService(fd.app.get(LicenceStore), fd.app.get(LICENSING_CONFIG) as LicensingConfig);
  await service.reload();
  return service;
}

/** The clock `days` ahead (one evaluation, so the watermark is stored), then back on the real time. */
async function aheadThenBack(fd: FrontDesk, days: number) {
  await fd.reset();
  fd.shiftLicence(days * DAY_MS);
  const ahead = await licence(fd);
  await settle(fd);
  const highestNow = (await stored(fd)).memory.highestNow ?? null;
  fd.shiftLicence(0);
  return { ahead, highestNow };
}

const AHEAD = [
  { name: 'VALID', days: 20, state: 'VALID', minAheadDays: 19 },
  { name: 'GRACE', days: 33, state: 'GRACE', minAheadDays: 32 },
  // 400 days is far past grace_until (37 d), so the watermark is capped at grace_until + 1 ms.
  { name: 'EXPIRED', days: 400, state: 'EXPIRED', minAheadDays: 36 },
];

describe.each(AHEAD)('clock set $days days ahead ($name) and back, then a newer signed licence (e2e)', ({ days, state, minAheadDays }) => {
  let fd: FrontDesk;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  it('(a) the evaluation at the far clock keeps its state and stores the watermark', async () => {
    const { ahead, highestNow } = await aheadThenBack(fd, days);
    expect(ahead.state).toBe(state);
    expect(highestNow).not.toBeNull();
    const mark = Date.parse(highestNow as string);
    const grace = Date.parse((await stored(fd)).envelope.payload.grace_until);
    expect(mark - Date.now()).toBeGreaterThan(minAheadDays * DAY_MS);
    expect(mark).toBeLessThanOrEqual(grace + 1);
  });

  it('(b) back on the real clock: INVALID clock_rollback, routes refused, and the same after a restart', async () => {
    const { highestNow } = await aheadThenBack(fd, days);
    expect(await licence(fd)).toMatchObject({ state: 'INVALID', reason: 'clock_rollback', modules: [] });
    expect(await reading(fd)).toEqual([403, 'invalid_license']);
    const restarted = await restart(fd);
    expect(restarted.snapshot()).toMatchObject({ state: 'INVALID', reason: 'clock_rollback' });
    await restarted.idle();
    expect((await stored(fd)).memory.highestNow).toBe(highestNow);
  });

  it('(c) the Admin Panel sends a newer signed licence (higher revision, later issued_at): the installation opens again', async () => {
    await aheadThenBack(fd, days);
    const before = await stored(fd);
    expect(await licence(fd)).toMatchObject({ state: 'INVALID', reason: 'clock_rollback' });

    await new Promise<void>((resolve) => setTimeout(resolve, 20)); // issued_at must be later in milliseconds
    fd.fake.setLicence({});
    const service = fd.app.get(LicenceService);
    await service.heartbeat();
    await service.idle();

    const after = await stored(fd);
    expect(after.envelope.payload.revision).toBe(before.envelope.payload.revision + 1);
    expect(Date.parse(after.envelope.payload.issued_at)).toBeGreaterThan(Date.parse(before.envelope.payload.issued_at));
    expect(await licence(fd)).toMatchObject({ state: 'VALID', activated: true });
    expect(await reading(fd)).toEqual([200, null]);
    // The watermark starts over from the real clock; it is no longer in the future.
    expect(Math.abs(Date.parse(after.memory.highestNow as string) - Date.now())).toBeLessThan(5 * 60_000);

    const restarted = await restart(fd);
    expect(restarted.snapshot().state).toBe('VALID');
    await restarted.idle();
  });

  it('(c, restart) a service started while locked fetches the newer licence by itself', async () => {
    await aheadThenBack(fd, days);
    const restarted = await restart(fd);
    expect(restarted.snapshot()).toMatchObject({ state: 'INVALID', reason: 'clock_rollback' });

    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    fd.fake.setLicence({});
    await restarted.heartbeat();
    await restarted.idle();

    expect(restarted.snapshot().state).toBe('VALID');
    const again = await restart(fd);
    expect(again.snapshot().state).toBe('VALID');
    await again.idle();
  });
});

// When does the hotel ask for the licence? runHeartbeat (licence.service.ts) calls GET /v1/license when the
// heartbeat announces a higher revision, when the licence is past half its span (renewalDue), while revoked, and
// while INVALID / clock_rollback: the Admin Panel signs a licence older than about an hour again inside that very
// call (new issued_at, which is what ends the watermark), and the heartbeat does not announce it. Nothing else
// makes it ask. The failed-fetch backoff (5, 10, 20, 40, then 60 minutes) holds in every case.
describe('when a heartbeat asks for the licence (e2e)', () => {
  let fd: FrontDesk;

  beforeEach(async () => {
    fd = await startFrontDesk();
  });
  afterEach(() => fd.close());

  const licenceFetches = () => fd.fake.requests.filter((r) => r.path.startsWith('/v1/license')).length;
  const beat = async () => {
    const service = fd.app.get(LicenceService);
    await service.heartbeat();
    await service.idle();
  };
  const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const MINUTE_MS = 60_000;

  it.each([
    { name: 'a licence issued just now', ageMs: 0, freshnessMs: 0 },
    { name: 'a licence issued two hours ago', ageMs: 2 * 3_600_000, freshnessMs: 3_600_000 },
  ])('clock_rollback, $name: the heartbeat asks, the Admin Panel signs it again, the lock ends (also after a restart)', async ({ ageMs, freshnessMs }) => {
    // Activation needs a licence issued after its signing key became active, so the licence is activated fresh and
    // ages afterwards: both clocks move ahead by ageMs together (still far below the watermark of day 20, so locked).
    await aheadThenBack(fd, 20);
    if (ageMs > 0) {
      fd.shiftLicence(ageMs);
      fd.fake.setNow(new Date(Date.now() + ageMs));
    }
    fd.fake.setFreshness(freshnessMs);
    expect(await licence(fd)).toMatchObject({ state: 'INVALID', reason: 'clock_rollback' });
    await later(20); // the new issued_at must be later in milliseconds

    const before = licenceFetches();
    await beat();
    expect(licenceFetches()).toBe(before + 1);
    expect(await licence(fd)).toMatchObject({ state: 'VALID' });
    expect(await reading(fd)).toEqual([200, null]);
    const restarted = await restart(fd);
    expect(restarted.snapshot().state).toBe('VALID');
    await restarted.idle();

    // Unlocked: the next beat asks for nothing again.
    await beat();
    expect(licenceFetches()).toBe(before + 1);
  });

  it.each([
    { name: 'the same issued_at', shiftMs: 0 },
    // Not an hour: the fake's signing key k2 is active from 59 minutes before the fake started. A licence issued before
    // that is unknown_key, which makes the hotel refresh the keys, and the fake's second rotation then retires k2
    // before the held licence was issued. That is the fake's key history, not the clock rollback under test.
    { name: 'an older issued_at', shiftMs: -30 * 60_000 },
  ])('clock_rollback, a licence with $name does not open it; the heartbeat keeps asking, by the backoff', async ({ shiftMs }) => {
    await aheadThenBack(fd, 20);
    const { issued_at } = (await stored(fd)).envelope.payload;
    fd.fake.setLicence({ issued_at: new Date(Date.parse(issued_at) + shiftMs).toISOString() });

    const before = licenceFetches();
    await beat();
    expect(licenceFetches()).toBe(before + 1);
    expect(await licence(fd)).toMatchObject({ state: 'INVALID', reason: 'clock_rollback', renewal: { ok: false, error: 'invalid_licence' } });
    expect((await stored(fd)).envelope.payload.issued_at).toBe(issued_at);

    await beat(); // inside the 5 minute backoff
    expect(licenceFetches()).toBe(before + 1);
    fd.shiftLicence(6 * MINUTE_MS); // the lock holds (the watermark is days ahead); the backoff is over
    await beat();
    expect(licenceFetches()).toBe(before + 2);
    expect(await licence(fd)).toMatchObject({ state: 'INVALID', reason: 'clock_rollback' });
  });

  it('clock_rollback, nothing newer at the Admin Panel (304): asks once per backoff step, the lock stays', async () => {
    await aheadThenBack(fd, 20);
    const before = licenceFetches();
    await beat();
    expect(licenceFetches()).toBe(before + 1);
    expect(await licence(fd)).toMatchObject({ state: 'INVALID', reason: 'clock_rollback', renewal: { ok: false, error: 'not_renewed' } });
    await beat();
    expect(licenceFetches()).toBe(before + 1);
  });

  it('VALID with nothing new: no GET /v1/license on any beat', async () => {
    await fd.reset();
    expect((await licence(fd)).state).toBe('VALID');
    const before = licenceFetches();
    await beat();
    await beat();
    expect(licenceFetches()).toBe(before);
  });

  it('INVALID for another reason (no trusted key set): no GET /v1/license on any beat', async () => {
    await fd.reset();
    const config = fd.app.get(LICENSING_CONFIG) as { rootKeySet: unknown };
    const root = config.rootKeySet;
    config.rootKeySet = null;
    await fd.app.get(LicenceService).reload();
    expect(await licence(fd)).toMatchObject({ state: 'INVALID', reason: 'licensing_not_configured' });
    const before = licenceFetches();
    await beat();
    await beat();
    config.rootKeySet = root;
    expect(licenceFetches()).toBe(before);
  });

  it.each([
    { name: 'GRACE', days: 33 },
    { name: 'EXPIRED', days: 400 },
  ])('$name (past half the span): one GET /v1/license, then none inside the backoff, as before', async ({ days }) => {
    await fd.reset();
    fd.shiftLicence(days * DAY_MS);
    expect((await licence(fd)).state).not.toBe('VALID');
    const before = licenceFetches();
    await beat();
    expect(licenceFetches()).toBe(before + 1);
    await beat();
    expect(licenceFetches()).toBe(before + 1);
  });

  it('a higher revision announced: one GET /v1/license, the new licence is taken', async () => {
    await fd.reset();
    fd.fake.setLicence({ modules: ['hotel.core', 'hotel.folio', 'hotel.housekeeping'] });
    const before = licenceFetches();
    await beat();
    expect(licenceFetches()).toBe(before + 1);
    expect((await stored(fd)).envelope.payload.revision).toBe(2);
  });

  it('past half the span (15 of 30 days) the heartbeat asks, the Admin Panel renews, and the lock ends (also after a restart)', async () => {
    await fd.reset();
    fd.shiftLicence(20 * DAY_MS);
    expect((await licence(fd)).state).toBe('VALID');
    await settle(fd);
    // The clock goes back to day 16: below the watermark of day 20, but past half the span. Both clocks agree on day 16.
    fd.shiftLicence(16 * DAY_MS);
    fd.fake.setNow(new Date(Date.now() + 16 * DAY_MS));
    expect(await licence(fd)).toMatchObject({ state: 'INVALID', reason: 'clock_rollback' });

    const before = licenceFetches();
    const service = fd.app.get(LicenceService);
    await service.heartbeat();
    await service.idle();
    expect(licenceFetches()).toBe(before + 1);
    expect(await licence(fd)).toMatchObject({ state: 'VALID' });
    const restarted = await restart(fd);
    expect(restarted.snapshot().state).toBe('VALID');
    await restarted.idle();
  });
});

// The Admin Panel re-signs a licence and keeps its term (keepTerm): the same valid_until and grace_until, but
// always a new issued_at (license-issuer.ts) and a higher revision. The library ends the watermark for a later
// issued_at, so the installation opens again, also after a restart.
describe('clock set 20 days ahead and back, then the same term re-signed (e2e)', () => {
  let fd: FrontDesk;

  // A fresh app per test: the fake keeps a licence patch (the term) for every later activation.
  beforeEach(async () => {
    fd = await startFrontDesk();
  });
  afterEach(() => fd.close());

  async function lockedThenResigned() {
    await aheadThenBack(fd, 20);
    expect(await licence(fd)).toMatchObject({ state: 'INVALID', reason: 'clock_rollback' });
    const { issued_at, valid_until, grace_until } = (await stored(fd)).envelope.payload;
    await new Promise<void>((resolve) => setTimeout(resolve, 20)); // the new issued_at must be later in milliseconds
    fd.fake.setLicence({ valid_until, grace_until });
    return issued_at;
  }

  it('(d) the installation opens again', async () => {
    const oldIssued = await lockedThenResigned();
    const service = fd.app.get(LicenceService);
    await service.heartbeat();
    await service.idle();
    const after = (await stored(fd)).envelope.payload;
    expect(Date.parse(after.issued_at)).toBeGreaterThan(Date.parse(oldIssued));
    expect(await licence(fd)).toMatchObject({ state: 'VALID' });
    expect(await reading(fd)).toEqual([200, null]);
  });

  it('(d, restart) a restarted service opens again too', async () => {
    await lockedThenResigned();
    const restarted = await restart(fd);
    await restarted.heartbeat();
    await restarted.idle();
    expect(restarted.snapshot()).toMatchObject({ state: 'VALID' });
    const again = await restart(fd);
    expect(again.snapshot()).toMatchObject({ state: 'VALID' });
    await again.idle();
  });
});
