import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import {
  AdminPanelUnavailable,
  CentralAdminClient,
  CheckRejected,
  MAX_RETRY_AFTER_MS,
  retryAfterMs,
  SignedAnswerRefused,
  SignedCheckUnsupported,
} from '../src/licensing/central-admin.client';
import { CHECK_MAX_AGE_MS, type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// The hub side of the signed POST /v1/licenses/check (Admin Panel
// docs/contracts/signed-license-check.md). The fake signs with a real Ed25519
// key (k2, reached from the root key set through GET /v1/keys); each negative
// case breaks exactly one thing and must never come back `active`.

const MIN = 60_000;
const ISSUED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('signed licence check (CentralAdminClient)', () => {
  let fake: FakeCentralAdmin;
  let client: CentralAdminClient;
  const clientId = randomUUID();
  const installationId = randomUUID();
  const ACTIVE = { status: 'active', subscriptionStatus: 'active', modules: ['hotel.core', 'hotel.website'], limits: { rooms: 20, users: null } };

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    process.env.HUB_CENTRAL_ADMIN_URL = fake.url;
    process.env.HUB_CENTRAL_ADMIN_TOKEN = HUB_TOKEN;
    process.env.HUB_ROOT_KEYSET = JSON.stringify(fake.rootKeySet);
  });

  afterAll(async () => {
    await fake.close();
    for (const k of ['HUB_CENTRAL_ADMIN_URL', 'HUB_CENTRAL_ADMIN_TOKEN', 'HUB_ROOT_KEYSET']) delete process.env[k];
  });

  beforeEach(() => {
    client = new CentralAdminClient();
    fake.setTamper(null);
    fake.setRefusal(null);
    fake.setKeysOverride(null);
    fake.setDelay(0);
    fake.setAnswer(clientId, { ...ACTIVE, currentPeriodEnd: '2027-01-31T00:00:00.000Z', graceUntil: '2027-02-07T00:00:00.000Z' });
  });

  const refused = (what: RegExp) => expect(client.check(clientId, installationId)).rejects.toThrow(what);

  it('a valid signature passes: modules, limits and the hold come from the signed payload, through the rotated key k2', async () => {
    // The unsigned top-level fields lie; only the payload counts.
    fake.setTamper({ body: (b) => ({ ...b, modules: ['hotel.everything'], limits: {}, graceUntil: '2099-01-01T00:00:00.000Z' }) });
    await expect(client.check(clientId, installationId)).resolves.toEqual({
      status: 'active',
      modules: ['hotel.core', 'hotel.website'],
      limits: { rooms: 20, users: null },
      holdsUntil: '2027-02-07T00:00:00.000Z',
      issuedAt: expect.stringMatching(ISSUED),
    });
    const sent = fake.checks[fake.checks.length - 1];
    expect(sent).toEqual({ clientId, installationId, nonce: expect.stringMatching(/^[A-Za-z0-9_-]{16,64}$/) });
  });

  // Review of #18, finding 2: answers are ordered by the Admin Panel's signed issued_at, not by the hub's clock.
  it('carries the signed payload.issued_at as issuedAt, for every result', async () => {
    const issued = new Date(Date.now() - 2 * MIN).toISOString();
    fake.setTamper({ payload: (p) => ({ ...p, issued_at: issued, expires_at: new Date(Date.parse(issued) + CHECK_MAX_AGE_MS).toISOString() }) });
    await expect(client.check(clientId, installationId)).resolves.toMatchObject({ status: 'active', issuedAt: issued });
    fake.setAnswer(clientId, { status: 'suspended' });
    await expect(client.check(clientId, installationId)).resolves.toEqual({ status: 'suspended', issuedAt: issued });
  });

  // Review of #18, finding 4: Retry-After is honoured (capped), and a 429 on GET /v1/keys backs off like one on the check.
  it('429 on the check is AdminPanelThrottled with its Retry-After, capped at MAX_RETRY_AFTER_MS', async () => {
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': '120' } });
    await expect(client.check(clientId, installationId)).rejects.toMatchObject({ name: 'AdminPanelThrottled', retryAfterMs: 120_000 });
    fake.setRefusal({ status: 429, code: 'rate_limited', headers: { 'retry-after': String(24 * 3600) } });
    await expect(client.check(clientId, installationId)).rejects.toMatchObject({ retryAfterMs: MAX_RETRY_AFTER_MS });
    fake.setRefusal({ status: 429, code: 'rate_limited' });
    await expect(client.check(clientId, installationId)).rejects.toMatchObject({ name: 'AdminPanelThrottled', retryAfterMs: null });
  });

  it('retryAfterMs reads seconds and an HTTP date, and ignores what it cannot read', () => {
    const now = Date.parse('2026-12-21T10:00:00Z');
    expect(retryAfterMs('30', now)).toBe(30_000);
    expect(retryAfterMs('Mon, 21 Dec 2026 10:02:00 GMT', now)).toBe(120_000);
    expect(retryAfterMs('Mon, 21 Dec 2026 09:00:00 GMT', now)).toBe(0);
    expect(retryAfterMs('soon', now)).toBeNull();
    expect(retryAfterMs(null, now)).toBeNull();
  });

  it('429 on GET /v1/keys (walking to an unknown key) is AdminPanelThrottled too, not a plain outage', async () => {
    fake.setTamper({ signer: 'stranger' });
    fake.setKeysOverride({ status: 429, raw: JSON.stringify({ code: 'rate_limited' }), headers: { 'retry-after': '60' } });
    await expect(client.check(clientId, installationId)).rejects.toMatchObject({ name: 'AdminPanelThrottled', retryAfterMs: 60_000 });
  });

  it('maps result: expired and suspended pass through, error and unknown values are no answer', async () => {
    fake.setAnswer(clientId, { status: 'expired', currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' });
    await expect(client.check(clientId, installationId)).resolves.toEqual({ status: 'expired', issuedAt: expect.stringMatching(ISSUED) });
    fake.setAnswer(clientId, { status: 'suspended' });
    await expect(client.check(clientId, installationId)).resolves.toEqual({ status: 'suspended', issuedAt: expect.stringMatching(ISSUED) });
    fake.setAnswer(clientId, { status: 'error', code: 'catalogue_drift' });
    await refused(/result error/);
    // An unknown result is refused by the kit's shape check, before the hub maps it.
    fake.setAnswer(clientId, { status: 'ACTIVE', modules: ['hotel.core'], limits: {} });
    await refused(/signed answer refused: format/);
  });

  it('an answer without signed is refused (no fallback to the unsigned fields)', async () => {
    fake.setTamper({ body: ({ signed: _signed, ...rest }) => rest });
    await refused(/signed answer refused: missing/);
  });

  // The test that fails when the signature check is left out: everything else in the answer is right.
  it('a wrong signature is refused: signed under key_id k2 with a key nobody vouched for', async () => {
    fake.setTamper({ signer: 'foreign' });
    await refused(/signed answer refused: signature/);
  });

  it('a payload changed after signing is refused', async () => {
    fake.setTamper({ body: (b) => ({ ...b, signed: { ...(b.signed as object), payload: { ...(b.signed as { payload: object }).payload, modules: ['hotel.everything'] } } }) });
    await refused(/signed answer refused: signature/);
  });

  it('a wrong nonce is refused (a replayed answer to another request)', async () => {
    fake.setTamper({ payload: (p) => ({ ...p, nonce: 'replayed_nonce_from_yesterday' }) });
    await refused(/signed answer refused: nonce/);
  });

  it('another client, installation, product or type is refused', async () => {
    fake.setTamper({ payload: (p) => ({ ...p, client_id: randomUUID() }) });
    await refused(/client_id/);
    fake.setTamper({ payload: (p) => ({ ...p, installation_id: null }) });
    await refused(/installation_id/);
    fake.setTamper({ payload: (p) => ({ ...p, product: 'pos' }) });
    await refused(/product/);
    // The kit reports a wrong type, a bad date, a lifetime over 10 minutes and a bad shape alike as bad_format.
    fake.setTamper({ payload: (p) => ({ ...p, type: 'license' }) });
    await refused(/signed answer refused: format/);
    fake.setTamper({ body: (b) => ({ ...b, signed: { ...(b.signed as object), format: 2 } }) });
    await refused(/format/);
  });

  it('an expired answer is refused past expires_at plus 5 minutes of skew, and accepted inside it', async () => {
    const at = (ms: number) => new Date(ms).toISOString();
    // Signed 16 minutes ago (after k2's active_from, 59 minutes ago), so the key is valid and only the age fails.
    // One clock read per answer: two reads a millisecond apart made the lifetime 10 min + 1 ms, refused as `lifetime`.
    const dated = (issued: number, expires: number) => fake.setTamper({ payload: (p) => ({ ...p, issued_at: at(issued), expires_at: at(expires) }) });
    let t = Date.now();
    dated(t - 16 * MIN, t - 16 * MIN + CHECK_MAX_AGE_MS);
    await refused(/signed answer refused: expired/);
    // After #20, finding 2: the message names the answer's expires_at next to the hub clock.
    await expect(client.check(clientId, installationId)).rejects.toThrow(`expired (expires_at ${at(t - 16 * MIN + CHECK_MAX_AGE_MS)}, hub clock `);
    t = Date.now();
    dated(t - 14 * MIN, t - 14 * MIN + CHECK_MAX_AGE_MS);
    await expect(client.check(clientId, installationId)).resolves.toMatchObject({ status: 'active' });
    // Issued more than the skew in the future.
    t = Date.now();
    dated(t + 6 * MIN, t + 16 * MIN);
    await refused(/issued_at in the future/);
  });

  // Vendoring @platform/licensing 0.5.2: the hub verifies through the kit's verifySignedLicenseCheck. Each case below
  // fails if the hub trusted `ok` as "licensed", ignored the nonce or the skew, or read the unsigned top-level fields.
  it('a genuine suspended or none answer opens nothing, whatever the unsigned fields claim', async () => {
    const lie = { body: (b: Record<string, unknown>) => ({ ...b, status: 'active', result: 'active', modules: ['hotel.core'], limits: { rooms: 99 } }) };
    fake.setAnswer(clientId, { status: 'suspended' });
    fake.setTamper(lie);
    await expect(client.check(clientId, installationId)).resolves.toEqual({ status: 'suspended', issuedAt: expect.stringMatching(ISSUED) });
    fake.setAnswer(clientId, { status: 'none' });
    await expect(client.check(clientId, installationId)).resolves.toEqual({ status: 'none', issuedAt: expect.stringMatching(ISSUED) });
  });

  it('a signed answer with no nonce, or naming an installation the hub did not send, is refused', async () => {
    fake.setTamper({ payload: (p) => ({ ...p, nonce: null }) });
    await refused(/signed answer refused: nonce/);
    // An installation id that is not a UUID is not sent, so the answer must say null.
    fake.setTamper({ payload: (p) => ({ ...p, installation_id: installationId }) });
    await expect(client.check(clientId, 'not-a-uuid')).rejects.toThrow(/signed answer refused: installation_id/);
  });

  it('issued_at up to 5 minutes ahead of the hub clock is accepted, 6 minutes is not', async () => {
    const at = (ms: number) => new Date(ms).toISOString();
    // One clock read per answer: two reads a millisecond apart make the lifetime 10 min + 1 ms (refused as `format`).
    let t = Date.now();
    fake.setTamper({ payload: (p) => ({ ...p, issued_at: at(t + 4 * MIN), expires_at: at(t + 14 * MIN) }) });
    await expect(client.check(clientId, installationId)).resolves.toMatchObject({ status: 'active' });
    t = Date.now();
    fake.setTamper({ payload: (p) => ({ ...p, issued_at: at(t + 6 * MIN), expires_at: at(t + 16 * MIN) }) });
    await refused(/signed answer refused: issued_at in the future/);
  });

  it('an unknown key_id is refused after one walk of GET /v1/keys finds nothing new', async () => {
    // A first answer makes the client trust the rotation (root, then k2).
    await client.check(clientId, installationId);
    fake.setTamper({ signer: 'stranger' });
    const before = fake.hits();
    await refused(/signed answer refused: unknown key_id/);
    // The check, then one GET /v1/keys?since= (nothing newer than the trusted set).
    expect(fake.hits() - before).toBe(2);
  });

  it('a trusted key set past its expires_at (expired_keyset) walks GET /v1/keys once, then is refused if nothing newer exists', async () => {
    await client.check(clientId, installationId);
    const trusted = (client as unknown as { trusted: { keySet: { expires_at?: string } } }).trusted;
    trusted.keySet = { ...trusted.keySet, expires_at: new Date(Date.now() - 1000).toISOString() } as typeof trusted.keySet;
    const before = fake.hits();
    await refused(/signed answer refused: trusted key set expired/);
    // The check, then one GET /v1/keys?since= (the walk); without it the answer is refused after one hit.
    expect(fake.hits() - before).toBe(2);
  });

  it('the retired root key no longer signs once the rotation is trusted', async () => {
    await client.check(clientId, installationId);
    fake.setTamper({ signer: 'root' });
    await refused(/unknown key_id/);
    // Backdated into root-1's window (before the rotation 59 minutes ago) with a lifetime long enough to be "fresh" now.
    const at = (ms: number) => new Date(ms).toISOString();
    fake.setTamper({ signer: 'root', payload: (p) => ({ ...p, issued_at: at(Date.now() - 2 * 60 * MIN), expires_at: at(Date.now() + CHECK_MAX_AGE_MS) }) });
    await refused(/signed answer refused: format/);
  });

  it('without HUB_ROOT_KEYSET nothing verifies', async () => {
    const saved = process.env.HUB_ROOT_KEYSET;
    delete process.env.HUB_ROOT_KEYSET;
    try {
      await refused(/HUB_ROOT_KEYSET/);
      // Follow-up of #18, A6: its own class, so /health can name it instead of "Centralni admin nije dostupan".
      await expect(client.check(clientId, installationId)).rejects.toMatchObject({ name: 'HubNotConfigured' });
    } finally {
      process.env.HUB_ROOT_KEYSET = saved;
    }
  });

  it('503 no_signing_key is AdminPanelUnavailable naming the code, not a refused credential', async () => {
    fake.setRefusal({ status: 503, code: 'no_signing_key' });
    const err = await client.check(clientId, installationId).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdminPanelUnavailable);
    expect((err as Error).name).toBe('AdminPanelUnavailable');
    expect((err as Error).message).toMatch(/HTTP 503 no_signing_key/);
  });

  describe('the key set changes only through the signed chain', () => {
    it('a published set signed with a forged k2 that adds k9 is not trusted: an answer signed by k9 is refused', async () => {
      const forged = fake.forgedKeySet();
      fake.setKeysOverride({ extra: [forged.set] });
      fake.setTamper({ signer: forged.signer });
      await refused(/signed answer refused: unknown key_id/);
    });

    it(`walks at most ${10} pages: the key 9 rotations past k2 is reached, the 10th is not`, async () => {
      const chain = fake.rotations(12);
      fake.setKeysOverride({ extra: chain.sets, onePerPage: true });
      // Page 1 brings k2, pages 2-10 bring c1..c9.
      fake.setTamper({ signer: chain.signers[8] });
      await expect(client.check(clientId, installationId)).resolves.toMatchObject({ status: 'active' });
      client = new CentralAdminClient();
      fake.setTamper({ signer: chain.signers[9] });
      await refused(/unknown key_id/);
    });

    // Follow-up of #18, A5: 10 pages of 5 s each would hold one tenant's check for almost a minute.
    it('stops a key walk that takes longer than its budget, all pages together', async () => {
      const chain = fake.rotations(5);
      fake.setKeysOverride({ extra: chain.sets, onePerPage: true, delayMs: 60 });
      // c5 is six pages away: about 360 ms, over a 200 ms budget though every page is far inside timeoutMs.
      client.keyWalkBudgetMs = 200;
      fake.setTamper({ signer: chain.signers[4] });
      await expect(client.check(clientId, installationId)).rejects.toThrow(/key walk took longer than 200 ms/);
      // The same walk inside its budget is accepted (positive control).
      client = new CentralAdminClient();
      await expect(client.check(clientId, installationId)).resolves.toMatchObject({ status: 'active' });
    });

    // Follow-up of #14 review: a keySets body on an error status is still no answer.
    it('GET /v1/keys 500 whose body carries keySets is no answer, never a trusted set', async () => {
      const chain = fake.rotations(1);
      fake.setKeysOverride({ status: 500, extra: chain.sets });
      fake.setTamper({ signer: chain.signers[0] });
      await refused(/GET \/v1\/keys HTTP 500/);
    });

    it('GET /v1/keys 5xx or not JSON is no answer, never a trusted set', async () => {
      fake.setKeysOverride({ status: 500, raw: '{"code":"internal"}' });
      await refused(/GET \/v1\/keys HTTP 500/);
      fake.setKeysOverride({ raw: 'not json' });
      await refused(/GET \/v1\/keys HTTP 200/);
    });
  });

  describe('transport failures are outages, not licence answers', () => {
    const outage = async (what: RegExp) => {
      const err = await client.check(clientId, installationId).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AdminPanelUnavailable);
      expect(err).not.toBeInstanceOf(SignedAnswerRefused);
      expect((err as Error).message).toMatch(what);
    };

    it('500, 503 signing_key_unavailable and a timeout', async () => {
      fake.setRefusal({ status: 500, code: 'internal' });
      await outage(/HTTP 500 internal/);
      fake.setRefusal({ status: 503, code: 'signing_key_unavailable' });
      await outage(/HTTP 503 signing_key_unavailable/);
      fake.setRefusal(null);
      client.timeoutMs = 100;
      fake.setDelay(500);
      await outage(/timeout|abort/i);
    });

    it('200 that is not JSON is a refused signed answer (nothing signed in it)', async () => {
      fake.setTamper({ raw: '{"status":"active",' });
      await refused(/signed answer refused: missing/);
    });

    it('422 (an Admin Panel before PR #45 rejects nonce and installationId) is SignedCheckUnsupported', async () => {
      fake.setRefusal({ status: 422, code: 'unknown_field' });
      const err = await client.check(clientId, installationId).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SignedCheckUnsupported);
      expect((err as Error).message).toMatch(/HTTP 422 unknown_field.*PR #45/);
    });

    // Follow-up of #14 review: a 422 for our own bad request is not "update the Admin Panel".
    it('422 validation_error (e.g. a client id that is not a UUID) is CheckRejected, without the update advice', async () => {
      fake.setRefusal({ status: 422, code: 'validation_error' });
      const err = await client.check(clientId, installationId).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CheckRejected);
      expect(err).not.toBeInstanceOf(SignedCheckUnsupported);
      expect((err as Error).message).not.toMatch(/PR #45|update/i);
    });

    // Follow-up of #14 review: a 404 is a wrong route or URL, never "no such client" (that is a signed none).
    it('404 is an outage (AdminPanelUnavailable naming HTTP 404), never an answer', async () => {
      fake.setRefusal({ status: 404, code: 'not_found' });
      const err = await client.check(clientId, installationId).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AdminPanelUnavailable);
      expect((err as Error).message).toMatch(/HTTP 404 not_found/);
    });

    // Follow-up of #14 review: freshness checks written so that NaN fails them.
    it('a hub clock that is not a number refuses every answer instead of letting it through', async () => {
      client.now = () => Number.NaN;
      await refused(/signed answer refused: (issued_at in the future|expired).*not a time/);
    });

    // After #20: freshness is the kit's alone (the hub's second check was the same comparison, so no test could tell
    // it apart). What the kit cannot judge never reaches it as a pass: an infinite clock is refused before it, a
    // finite one past the Date range is refused when the kit throws.
    it('an infinite or out-of-range hub clock refuses every answer', async () => {
      client.now = () => Number.POSITIVE_INFINITY;
      await refused(/signed answer refused: expired.*not a time/);
      client.now = () => 1e16;
      await refused(/signed answer refused: verifier threw TypeError.*not a time/);
    });
  });

  describe('strict shapes inside the signed payload', () => {
    const patch = (fields: Record<string, unknown>) => fake.setTamper({ payload: (p) => ({ ...p, ...fields }) });

    it('issued_at and expires_at must be UTC with Z (no Date.parse leniency)', async () => {
      const issued = new Date();
      patch({ issued_at: issued.toISOString().replace('Z', '') });
      await refused(/signed answer refused: format/);
      patch({ expires_at: new Date(issued.getTime() + 60_000).toISOString().replace('Z', '+00:00') });
      await refused(/signed answer refused: format/);
    });

    // These shape rules are the kit's now (bad_format); the tests pin that the hub still refuses each of them.
    it('grace_until and current_period_end must be UTC with Z on an active answer', async () => {
      patch({ grace_until: '2027-02-07' });
      await refused(/signed answer refused: format/);
      patch({ current_period_end: 'soon' });
      await refused(/signed answer refused: format/);
      patch({ grace_until: null });
      await refused(/signed answer refused: format/);
    });

    it('limits are whole numbers of at least 0, or null', async () => {
      patch({ limits: { rooms: 1.5 } });
      await refused(/signed answer refused: format/);
      patch({ limits: { rooms: -1 } });
      await refused(/signed answer refused: format/);
      patch({ limits: { rooms: 0, users: null } });
      await expect(client.check(clientId, installationId)).resolves.toMatchObject({ limits: { rooms: 0, users: null } });
    });

    it('subscription_status is trial, active or past_due; error_code a string or null', async () => {
      patch({ subscription_status: 'cancelled' });
      await refused(/signed answer refused: format/);
      patch({ subscription_status: 'trial' });
      await expect(client.check(clientId, installationId)).resolves.toMatchObject({ status: 'active' });
      patch({ error_code: 42 });
      await refused(/signed answer refused: format/);
    });

    it('a stale or future answer names the hub clock', async () => {
      const at = (ms: number) => new Date(ms).toISOString();
      // One clock read: two could differ by a millisecond and make the lifetime 10 min + 1 ms (`lifetime`).
      const t = Date.now();
      patch({ issued_at: at(t + 6 * MIN), expires_at: at(t + 16 * MIN) });
      await refused(/issued_at in the future.*proverite sat servera/);
      // After #20, finding 2: the answer's issued_at, to see how far the clocks drift.
      await refused(new RegExp(`issued_at in the future \\(${at(t + 6 * MIN).replace(/\./g, '\\.')}, hub clock `));
    });
  });

  it('an installation id that is not a UUID is left out of the request (and the payload must say null)', async () => {
    await expect(client.check(clientId, 'not-a-uuid')).resolves.toMatchObject({ status: 'active' });
    expect(Object.keys(fake.checks[fake.checks.length - 1]).sort()).toEqual(['clientId', 'nonce']);
  });

  // Follow-up of #18, A6: not silently; the log says so, without the value.
  it('an installation id that is not a UUID is logged as a warning, without its value', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await client.check(clientId, 'not-a-uuid-SECRETISH');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toMatch(/not a UUID/);
      expect(String(warn.mock.calls[0][0])).not.toContain('SECRETISH');
      warn.mockClear();
      await client.check(clientId, installationId);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
