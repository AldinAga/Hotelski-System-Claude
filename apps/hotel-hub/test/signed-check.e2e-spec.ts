import { randomUUID } from 'node:crypto';
import { AdminPanelUnavailable, CentralAdminClient } from '../src/licensing/central-admin.client';
import { CHECK_MAX_AGE_MS, type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// The hub side of the signed POST /v1/licenses/check (Admin Panel
// docs/contracts/signed-license-check.md). The fake signs with a real Ed25519
// key (k2, reached from the root key set through GET /v1/keys); each negative
// case breaks exactly one thing and must never come back `active`.

const MIN = 60_000;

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
    });
    const sent = fake.checks[fake.checks.length - 1];
    expect(sent).toEqual({ clientId, installationId, nonce: expect.stringMatching(/^[A-Za-z0-9_-]{16,64}$/) });
  });

  it('maps result: expired and suspended pass through, error and unknown values are no answer', async () => {
    fake.setAnswer(clientId, { status: 'expired', currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' });
    await expect(client.check(clientId, installationId)).resolves.toEqual({ status: 'expired' });
    fake.setAnswer(clientId, { status: 'suspended' });
    await expect(client.check(clientId, installationId)).resolves.toEqual({ status: 'suspended' });
    fake.setAnswer(clientId, { status: 'error', code: 'catalogue_drift' });
    await refused(/result error/);
    fake.setAnswer(clientId, { status: 'ACTIVE', modules: ['hotel.core'], limits: {} });
    await refused(/result ACTIVE/);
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
    fake.setAnswer(clientId, { status: 'suspended' });
    fake.setTamper({ body: (b) => ({ ...b, signed: { ...(b.signed as object), payload: { ...(b.signed as { payload: object }).payload, result: 'active' } } }) });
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
    fake.setTamper({ payload: (p) => ({ ...p, type: 'license' }) });
    await refused(/type/);
    fake.setTamper({ body: (b) => ({ ...b, signed: { ...(b.signed as object), format: 2 } }) });
    await refused(/format/);
  });

  it('an expired answer is refused past expires_at plus 5 minutes of skew, and accepted inside it', async () => {
    const at = (ms: number) => new Date(ms).toISOString();
    // Signed 16 minutes ago (after k2's active_from, 59 minutes ago), so the key is valid and only the age fails.
    fake.setTamper({ payload: (p) => ({ ...p, issued_at: at(Date.now() - 16 * MIN), expires_at: at(Date.now() - 16 * MIN + CHECK_MAX_AGE_MS) }) });
    await refused(/signed answer refused: expired/);
    fake.setTamper({ payload: (p) => ({ ...p, issued_at: at(Date.now() - 14 * MIN), expires_at: at(Date.now() - 14 * MIN + CHECK_MAX_AGE_MS) }) });
    await expect(client.check(clientId, installationId)).resolves.toMatchObject({ status: 'active' });
    // Issued more than the skew in the future.
    fake.setTamper({ payload: (p) => ({ ...p, issued_at: at(Date.now() + 6 * MIN), expires_at: at(Date.now() + 16 * MIN) }) });
    await refused(/issued_at in the future/);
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

  it('the retired root key no longer signs once the rotation is trusted', async () => {
    await client.check(clientId, installationId);
    fake.setTamper({ signer: 'root' });
    await refused(/unknown key_id/);
    // Backdated into root-1's window (before the rotation 59 minutes ago) with a lifetime long enough to be "fresh" now.
    const at = (ms: number) => new Date(ms).toISOString();
    fake.setTamper({ signer: 'root', payload: (p) => ({ ...p, issued_at: at(Date.now() - 2 * 60 * MIN), expires_at: at(Date.now() + CHECK_MAX_AGE_MS) }) });
    await refused(/signed answer refused: lifetime/);
  });

  it('without HUB_ROOT_KEYSET nothing verifies', async () => {
    const saved = process.env.HUB_ROOT_KEYSET;
    delete process.env.HUB_ROOT_KEYSET;
    try {
      await refused(/HUB_ROOT_KEYSET/);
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

  it('an installation id that is not a UUID is left out of the request (and the payload must say null)', async () => {
    await expect(client.check(clientId, 'not-a-uuid')).resolves.toMatchObject({ status: 'active' });
    expect(Object.keys(fake.checks[fake.checks.length - 1]).sort()).toEqual(['clientId', 'nonce']);
  });
});
