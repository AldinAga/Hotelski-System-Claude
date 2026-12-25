import request from 'supertest';
import { seedUser, sessionCookieFor } from './auth-helpers';
import { startFrontDesk, type FrontDesk } from './front-desk';

// Automation keys (MCP) end together with the user's sessions, docs/contracts/mcp-keys.md: a TOTP reset, a
// deactivation and a role change revoke the target's keys in the same transaction, and re-activating the user
// does not bring a key back.
//
// Written without being run (no Docker on the machine that wrote it): CI is the first run.

jest.setTimeout(300_000);

interface KeyRow {
  id: string;
  user_id: string;
  revoked_at: string | null;
}

describe('automation keys end with the sessions of their user (e2e)', () => {
  let fd: FrontDesk;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  beforeEach(async () => {
    await fd.reset({ modules: ['hotel.core', 'hotel.folio'], limits: { rooms: 20, users: 10 } });
  });
  afterAll(async () => {
    await fd.close();
  });

  /** A second owner with a session and one key; `read` calls go through a route every owner key may read. */
  async function ownerWithKey() {
    const user = await seedUser(fd.ta.testDb, 'owner');
    const cookie = await sessionCookieFor(fd.app, user.id);
    const made = await fd.post('/mcp-keys', { name: 'Drugi vlasnik', scope: 'read' }, cookie);
    if (made.status !== 201) throw new Error(`mcp key: ${made.status} ${JSON.stringify(made.body)}`);
    return { id: user.id, keyId: made.body.id as string, key: made.body.key as string };
  }
  const callWith = (key: string) => request(fd.app.getHttpServer()).get('/business-day').set('Authorization', `Bearer ${key}`);
  const row = async (keyId: string) => (await fd.sql<KeyRow>(`SELECT id, user_id, revoked_at::text AS revoked_at FROM mcp_api_key WHERE id = $1`, [keyId]))[0];

  // Mutation: if you remove the revokeMcpKeysOf call from issuePendingTotp, this test fails.
  it('POST /users/:id/reset-totp revokes the target keys only, and keeps an earlier revoked_at', async () => {
    const target = await ownerWithKey();
    const bystander = await ownerWithKey();
    // A second key of the target, revoked by hand before the reset.
    const second = await fd.post('/mcp-keys', { name: 'Ranije opozvan', scope: 'read' }, await sessionCookieFor(fd.app, target.id));
    expect(second.status).toBe(201);
    expect((await fd.del(`/mcp-keys/${second.body.id}`, fd.owner)).status).toBe(200);
    const revokedBefore = (await row(second.body.id)).revoked_at;
    expect(revokedBefore).not.toBeNull();

    // Positive control: the key works before the reset.
    expect((await callWith(target.key)).status).toBe(200);
    expect((await row(target.keyId)).revoked_at).toBeNull();

    const reset = await fd.post(`/users/${target.id}/reset-totp`, {}, fd.owner);
    expect(reset.status).toBe(200);

    expect((await row(target.keyId)).revoked_at).not.toBeNull();
    const res = await callWith(target.key);
    expect([res.status, res.body.code]).toEqual([401, 'session_required']);
    // Untouched: another user's key, and the original revoked_at of the already revoked key.
    expect((await row(bystander.keyId)).revoked_at).toBeNull();
    expect((await callWith(bystander.key)).status).toBe(200);
    expect((await row(second.body.id)).revoked_at).toBe(revokedBefore);
  });

  describe('PATCH /users/:id', () => {
    // Mutation: if you remove the revokeMcpKeysOf call from UsersService.update, this test fails.
    it('a deactivation revokes the keys, and activating the user again does not bring them back', async () => {
      const target = await ownerWithKey();
      expect((await callWith(target.key)).status).toBe(200);

      expect((await fd.patch(`/users/${target.id}`, { active: false }, fd.owner)).status).toBe(200);
      expect((await row(target.keyId)).revoked_at).not.toBeNull();

      expect((await fd.patch(`/users/${target.id}`, { active: true }, fd.owner)).status).toBe(200);
      const res = await callWith(target.key);
      expect([res.status, res.body.code]).toEqual([401, 'session_required']);
    });

    // Mutation: if you remove the revokeMcpKeysOf call from UsersService.update, this test fails.
    it('a role change revokes the keys, and promoting the user back to owner does not bring them back', async () => {
      const target = await ownerWithKey();

      expect((await fd.patch(`/users/${target.id}`, { role: 'manager' }, fd.owner)).status).toBe(200);
      expect((await row(target.keyId)).revoked_at).not.toBeNull();

      expect((await fd.patch(`/users/${target.id}`, { role: 'owner' }, fd.owner)).status).toBe(200);
      const res = await callWith(target.key);
      expect([res.status, res.body.code]).toEqual([401, 'session_required']);
    });

    // Mutation: if you widen the condition to every update (drop `!nextActive || nextRole !== target.role`), this test fails.
    it('a request that changes neither role nor active leaves the keys alone', async () => {
      const target = await ownerWithKey();

      expect((await fd.patch(`/users/${target.id}`, { role: 'owner', active: true }, fd.owner)).status).toBe(200);
      expect((await row(target.keyId)).revoked_at).toBeNull();
      expect((await callWith(target.key)).status).toBe(200);
    });
  });
});
