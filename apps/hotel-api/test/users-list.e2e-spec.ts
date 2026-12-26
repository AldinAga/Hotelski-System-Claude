import { seedUser } from './auth-helpers';
import { startFrontDesk, type FrontDesk } from './front-desk';

// GET /users (the users screen) and the role rules of POST/PATCH /users that the screen relies on.
// Written without being run (no Docker on the machine that wrote it): CI is the first run, not mutation-verified.

const ROW_KEYS = ['active', 'createdAt', 'email', 'id', 'name', 'role', 'totpConfigured'];

describe('users list and role rules (e2e)', () => {
  let fd: FrontDesk;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  beforeEach(async () => {
    await fd.reset();
  });
  afterAll(async () => {
    await fd.close();
  });

  describe('GET /users', () => {
    // Mutation: drop 'owner' or 'manager' from @Roles on the class -> one of the 200s fails.
    it('owner and manager: 200 with the four seeded users', async () => {
      for (const cookie of [fd.owner, fd.manager]) {
        const res = await fd.get('/users', cookie);
        expect(res.status).toBe(200);
        expect(res.body.map((u: { role: string }) => u.role).sort()).toEqual(['housekeeping', 'manager', 'owner', 'receptionist']);
      }
    });

    // Mutation: put @Roles(...) with 'receptionist' on the list -> the receptionist line answers 200.
    it('receptionist and housekeeping: 403 forbidden_role', async () => {
      for (const cookie of [fd.receptionist, fd.housekeeping]) {
        const res = await fd.get('/users', cookie);
        expect([res.status, res.body.code]).toEqual([403, 'forbidden_role']);
      }
    });

    // Mutation: select() the whole row (or spread it into the answer) -> the key list and the value checks fail.
    it('has exactly the view fields, and never a password hash, a TOTP secret or a session', async () => {
      const secrets = await fd.sql<{ password_hash: string; totp_secret: string | null }>(`SELECT password_hash, totp_secret FROM app_user`);
      const hashes = secrets.map((s) => s.password_hash);
      const totp = secrets.map((s) => s.totp_secret).filter((s): s is string => Boolean(s));
      // The seeded owner and manager have armed secrets: the value checks below really compare something.
      expect(hashes).toHaveLength(4);
      expect(totp.length).toBeGreaterThanOrEqual(2);
      const sessions = (await fd.sql<{ id: string }>(`SELECT id FROM user_session`)).map((s) => s.id);
      expect(sessions.length).toBeGreaterThanOrEqual(4);

      const res = await fd.get('/users', fd.owner);
      expect(res.status).toBe(200);
      for (const row of res.body as Array<Record<string, unknown>>) expect(Object.keys(row).sort()).toEqual(ROW_KEYS);
      const text = JSON.stringify(res.body);
      for (const value of [...hashes, ...totp, ...sessions]) expect(text.includes(value)).toBe(false);
      expect(text).not.toMatch(/scrypt|password|totpSecret|totp_secret|totpState/);
    });

    // Mutation: compare totpState with 'pending' (or return the state itself) -> the pending manager reads true.
    it('totpConfigured is true only for an armed secret', async () => {
      const pending = await seedUser(fd.ta.testDb, 'manager', { email: 'pending-manager@example.com', totpState: 'pending' });
      const res = await fd.get('/users', fd.owner);
      const byId = new Map((res.body as Array<{ id: string; role: string; totpConfigured: boolean }>).map((u) => [u.id, u]));
      expect(byId.get(pending.id)?.totpConfigured).toBe(false);
      expect(byId.get(fd.managerId)?.totpConfigured).toBe(true);
      const rec = (res.body as Array<{ role: string; totpConfigured: boolean }>).find((u) => u.role === 'receptionist');
      expect(rec?.totpConfigured).toBe(false);
    });

    // The two added users sort first by name and last by e-mail (y-, z- after housekeeping-…, receptionist-…), and the
    // later-inserted one comes first, so neither insertion order nor e-mail order passes for name order.
    // Mutation: drop the orderBy, order by e-mail first, or drop the e-mail tie-break -> the order check fails.
    it('is sorted by name, then e-mail; inactive users are listed too', async () => {
      await seedUser(fd.ta.testDb, 'receptionist', { email: 'z-isto@example.com' });
      await seedUser(fd.ta.testDb, 'receptionist', { email: 'y-isto@example.com', active: false });
      await fd.sql(`UPDATE app_user SET name = 'Aaa Isto' WHERE email IN ('y-isto@example.com', 'z-isto@example.com')`);
      const res = await fd.get('/users', fd.manager);
      const rows = res.body as Array<{ name: string; email: string; active: boolean }>;
      expect(rows.map((u) => u.name)).toEqual(['Aaa Isto', 'Aaa Isto', 'Ime housekeeping', 'Ime manager', 'Ime owner', 'Ime receptionist']);
      expect(rows.slice(0, 2).map((u) => [u.email, u.active])).toEqual([
        ['y-isto@example.com', false],
        ['z-isto@example.com', true],
      ]);
    });

    // Mutation: drop the property_id predicate in UsersService.list -> the foreign user shows up.
    it("another property's user is not listed", async () => {
      await fd.withForeignProperty(async (f) => {
        const [{ id }] = await fd.sql<{ id: string }>(
          `INSERT INTO app_user (property_id, email, name, role, password_hash, totp_state)
           VALUES ($1, 'tudji-vlasnik@example.com', 'Tuđi vlasnik', 'owner', 'x', 'none') RETURNING id`,
          [f.propertyId],
        );
        try {
          const res = await fd.get('/users', fd.owner);
          expect(res.status).toBe(200);
          // Positive control: the list has this property's users, so an empty answer cannot pass.
          expect(res.body).toHaveLength(4);
          expect((res.body as Array<{ id: string }>).some((u) => u.id === id)).toBe(false);
          expect(JSON.stringify(res.body)).not.toContain('tudji-vlasnik@example.com');
        } finally {
          await fd.sql(`DELETE FROM app_user WHERE id = $1`, [id]);
        }
      });
    });
  });

  describe('role rules a manager meets on the screen', () => {
    const newUser = (role: string, email: string) => ({ email, name: 'Novi', role, password: 'nova-lozinka-123' });
    const ownerId = async () => (await fd.sql<{ id: string }>(`SELECT id FROM app_user WHERE role = 'owner'`))[0].id;
    const recId = async () => (await fd.sql<{ id: string }>(`SELECT id FROM app_user WHERE role = 'receptionist'`))[0].id;

    // Mutation: drop `role === 'owner'` from the check in UsersService.update -> the promotion answers 200.
    it('a manager cannot make anybody an owner, nor change an owner; nothing changes', async () => {
      const owner = await ownerId();
      const rec = await recId();
      const attempts = [
        await fd.post('/users', newUser('owner', 'novi-vlasnik@example.com'), fd.manager),
        await fd.patch(`/users/${rec}`, { role: 'owner' }, fd.manager),
        await fd.patch(`/users/${owner}`, { role: 'receptionist' }, fd.manager),
        await fd.patch(`/users/${owner}`, { active: false }, fd.manager),
      ];
      expect(attempts.map((r) => [r.status, r.body.code])).toEqual(Array(4).fill([403, 'role_not_allowed']));
      expect(await fd.sql(`SELECT role, active FROM app_user WHERE id IN ($1, $2) ORDER BY role`, [owner, rec])).toEqual([
        { role: 'owner', active: true },
        { role: 'receptionist', active: true },
      ]);
      expect(await fd.sql(`SELECT 1 FROM app_user WHERE email = 'novi-vlasnik@example.com'`)).toEqual([]);
    });

    // Positive control for the test above: the same requests from an owner pass, so the 403s are the role rule.
    it('an owner may make an owner and change the role of another owner', async () => {
      const created = await fd.post('/users', newUser('owner', 'drugi-vlasnik@example.com'), fd.owner);
      expect(created.status).toBe(201);
      expect(created.body.totpUri).toMatch(/^otpauth:\/\/totp\//);
      const promoted = await fd.patch(`/users/${await recId()}`, { role: 'owner' }, fd.owner);
      expect([promoted.status, promoted.body.role]).toEqual([200, 'owner']);
      const demoted = await fd.patch(`/users/${created.body.id}`, { role: 'manager' }, fd.owner);
      expect([demoted.status, demoted.body.role]).toEqual([200, 'manager']);
    });

    // The last active owner cannot be removed: only an active owner may change an owner (role_not_allowed), never
    // themselves (cannot_modify_self), and lockAsActor re-reads them under the users lock (the two-owner race is in
    // auth.e2e-spec.ts). So no request can leave the property without an active owner; this pins it.
    // Mutation: drop the id === actor.id check in UsersService.update -> the self-demotion answers 200.
    it('the only owner can neither demote nor deactivate themselves, and a manager cannot either', async () => {
      const owner = await ownerId();
      const self = [
        await fd.patch(`/users/${owner}`, { role: 'manager' }, fd.owner),
        await fd.patch(`/users/${owner}`, { active: false }, fd.owner),
      ];
      expect(self.map((r) => [r.status, r.body.code])).toEqual([
        [409, 'cannot_modify_self'],
        [409, 'cannot_modify_self'],
      ]);
      expect((await fd.patch(`/users/${owner}`, { active: false }, fd.manager)).status).toBe(403);
      expect(await fd.sql(`SELECT count(*)::int AS n FROM app_user WHERE role = 'owner' AND active`)).toEqual([{ n: 1 }]);
    });

    // A pending (unarmed) secret is the case that used to be replaced on every PATCH, deactivation included.
    // Mutation: drop `nextActive &&` from the newSecret condition in UsersService.update -> the deactivation answers
    // with a totpUri and the stored secret changes.
    it('deactivation issues no TOTP secret and leaves the stored one; reactivation and promotion issue one', async () => {
      const m = await seedUser(fd.ta.testDb, 'manager', { email: 'pending-deact@example.com', totpState: 'pending' });
      const stored = async (id: string) =>
        (await fd.sql<{ totp_secret: string | null; totp_state: string }>(`SELECT totp_secret, totp_state FROM app_user WHERE id = $1`, [id]))[0];
      const before = await stored(m.id);
      expect(before).toEqual({ totp_secret: m.totpSecret, totp_state: 'pending' });
      expect(before.totp_secret).toBeTruthy();

      const off = await fd.patch(`/users/${m.id}`, { active: false }, fd.owner);
      expect([off.status, off.body.active, off.body.totpUri]).toEqual([200, false, undefined]);
      expect(await stored(m.id)).toEqual(before);

      const on = await fd.patch(`/users/${m.id}`, { active: true }, fd.owner);
      expect([on.status, on.body.active]).toEqual([200, true]);
      const fresh = new URL(on.body.totpUri).searchParams.get('secret');
      expect(fresh).toBeTruthy();
      expect(fresh).not.toBe(before.totp_secret);
      expect(await stored(m.id)).toEqual({ totp_secret: fresh, totp_state: 'pending' });

      // Promotion of an active user still issues one; promotion together with a deactivation does not.
      const rec = await recId();
      const promoted = await fd.patch(`/users/${rec}`, { role: 'manager' }, fd.owner);
      expect([promoted.status, promoted.body.totpUri]).toEqual([200, expect.stringMatching(/^otpauth:\/\/totp\//)]);
      const other = await seedUser(fd.ta.testDb, 'receptionist', { email: 'promote-off@example.com' });
      const promotedOff = await fd.patch(`/users/${other.id}`, { role: 'manager', active: false }, fd.owner);
      expect([promotedOff.status, promotedOff.body.role, promotedOff.body.totpUri]).toEqual([200, 'manager', undefined]);
      expect(await stored(other.id)).toEqual({ totp_secret: null, totp_state: 'none' });
    });

    // Mutation: drop @Roles('owner') on resetTotp -> the manager gets 200 and a fresh secret.
    it('reset-totp: a manager gets 403 forbidden_role and the secret is unchanged', async () => {
      const owner = await ownerId();
      const secretOf = async () => (await fd.sql<{ totp_secret: string }>(`SELECT totp_secret FROM app_user WHERE id = $1`, [owner]))[0].totp_secret;
      const before = await secretOf();
      expect(before).toBeTruthy();
      const res = await fd.post(`/users/${owner}/reset-totp`, {}, fd.manager);
      expect([res.status, res.body.code]).toEqual([403, 'forbidden_role']);
      expect(await secretOf()).toBe(before);
    });
  });
});
