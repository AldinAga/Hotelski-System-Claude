import { seedUser } from '../../test/auth-helpers';
import { createTestDb, TestDb } from '../../test/db';
import { resetTotpCli } from './reset-totp-cli';

describe('reset-totp CLI (last-owner recovery)', () => {
  let t: TestDb;
  let out: string[];
  let err: string[];
  const run = (argv: string[]) =>
    resetTotpCli(
      argv,
      t.db,
      (l) => out.push(l),
      (l) => err.push(l),
    );

  beforeAll(async () => {
    t = await createTestDb();
  });
  beforeEach(async () => {
    await t.truncate();
    out = [];
    err = [];
  });
  afterAll(async () => {
    await t.close();
  });

  it('prints a new otpauth URI, makes the secret pending and ends the sessions', async () => {
    const owner = await seedUser(t, 'owner');
    await t.pool.query(
      `INSERT INTO user_session (user_id, token_hash, expires_at, absolute_expires_at)
       VALUES ($1, '\\x00', now() + interval '1 hour', now() + interval '1 day')`,
      [owner.id],
    );

    expect(await run(['--email', owner.email.toUpperCase()])).toBe(0);
    expect(out).toHaveLength(1);
    const uri = new URL(out[0]);
    expect(out[0].startsWith('otpauth://totp/Hotel:')).toBe(true);
    const secret = uri.searchParams.get('secret')!;
    expect(secret).not.toBe(owner.totpSecret);

    const { rows } = await t.pool.query('SELECT totp_secret, totp_state, totp_last_step FROM app_user');
    expect(rows).toEqual([{ totp_secret: secret, totp_state: 'pending', totp_last_step: null }]);
    expect((await t.pool.query('SELECT 1 FROM user_session')).rows).toHaveLength(0);
    const audit = await t.pool.query(`SELECT actor_user_id, after FROM audit_log WHERE action = 'user.totp_reset'`);
    expect(audit.rows).toEqual([{ actor_user_id: null, after: { totpState: 'pending', via: 'cli' } }]);
  });

  // Mutation: if you remove the revokeMcpKeysOf call from issuePendingTotp, this test fails.
  it('revokes the active automation keys of the user and leaves another user key alone', async () => {
    const owner = await seedUser(t, 'owner');
    const other = await seedUser(t, 'owner');
    const insertKey = async (userId: string, hash: string, revoked: string | null) =>
      (
        await t.pool.query<{ id: string }>(
          `INSERT INTO mcp_api_key (property_id, user_id, name, key_prefix, key_hash, scope, expires_at, revoked_at)
           SELECT property_id, id, 'k', 'abcdefgh', $2, 'read', now() + interval '1 day', $3::timestamptz FROM app_user WHERE id = $1
           RETURNING id`,
          [userId, hash, revoked],
        )
      ).rows[0].id;
    const active = await insertKey(owner.id, 'a'.repeat(64), null);
    const already = await insertKey(owner.id, 'b'.repeat(64), '2026-01-02T03:04:05Z');
    const bystander = await insertKey(other.id, 'c'.repeat(64), null);

    expect(await run(['--email', owner.email])).toBe(0);

    const { rows } = await t.pool.query<{ id: string; revoked: boolean; at: string | null }>(
      `SELECT id, revoked_at IS NOT NULL AS revoked, to_char(revoked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS at FROM mcp_api_key`,
    );
    const by = (id: string) => rows.find((r) => r.id === id);
    expect(rows).toHaveLength(3);
    expect(by(active)?.revoked).toBe(true);
    expect(by(already)?.at).toBe('2026-01-02T03:04:05');
    expect(by(bystander)?.revoked).toBe(false);
  });

  it('refuses a missing argument, an unknown email and a role without TOTP', async () => {
    expect(await run([])).toBe(2);
    expect(await run(['--email', 'niko@hotel.test'])).toBe(1);
    const rec = await seedUser(t, 'receptionist');
    expect(await run(['--email', rec.email])).toBe(1);
    expect(out).toEqual([]);
    expect(err).toHaveLength(3);
  });
});
