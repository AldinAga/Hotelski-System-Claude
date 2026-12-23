import request from 'supertest';
import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

const WITH_MODULE = { modules: ['hotel.core', 'hotel.folio', 'hotel.housekeeping'] };
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';

describe('external cleaners (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];
  let payments = 0;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  const anon = () => request(fd.app.getHttpServer());
  const link = (token: string) => `/public/cleaning/${token}`;

  async function setUp(licence?: Parameters<FrontDesk['reset']>[0]): Promise<void> {
    await fd.reset(licence);
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 3));
  }

  async function newCleaner(name: string): Promise<{ id: string; token: string }> {
    const res = await fd.post('/cleaners', { name }, fd.manager);
    expect(res.status).toBe(201);
    return { id: res.body.id, token: res.body.token };
  }

  async function manualTask(unit: number, note: string): Promise<string> {
    const res = await fd.post('/housekeeping/tasks', { unitId: unitIds[unit], note }, fd.manager);
    expect(res.status).toBe(201);
    return res.body.id;
  }

  const assign = (taskId: string, cleanerId: string, cookie = fd.manager) =>
    fd.post(`/housekeeping/tasks/${taskId}/assign`, { cleanerId }, cookie);

  /** Arrival today, one night; pays the night and checks out: the unit is dirty and has an open checkout task. */
  async function checkOutOne(unit: number): Promise<string> {
    const s = await fd.inHouse({ typeId, planId, unitId: unitIds[unit] }, '2026-11-02', '2026-11-03');
    payments += 1;
    const paid = await fd.post(`/stays/${s.stayId}/folio/payments`, {
      method: 'cash',
      amountMinor: 1_000_000,
      key: `cl-pay-${String(payments).padStart(5, '0')}`,
    });
    expect(paid.status).toBe(201);
    expect((await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version })).status).toBe(200);
    const [task] = await fd.sql<{ id: string }>(`SELECT id FROM housekeeping_task WHERE stay_id = $1`, [s.stayId]);
    return task.id;
  }

  describe('with hotel.housekeeping', () => {
    beforeEach(() => setUp(WITH_MODULE));

    it('valid token: only her own open tasks (unit, kind, note)', async () => {
      const ana = await newCleaner('Ana');
      const bojan = await newCleaner('Bojan');
      const t1 = await manualTask(0, 'Zameniti zavesu');
      const t2 = await manualTask(1, 'Dopuniti minibar');
      const t3 = await manualTask(2, 'Tuđi zadatak');
      await manualTask(2, 'Nedodeljen');
      const doneTask = await manualTask(0, 'Već završen');
      for (const [task, who] of [[t1, ana], [t2, ana], [t3, bojan], [doneTask, ana]] as const) {
        expect((await assign(task, who.id)).status).toBe(200);
      }
      expect((await fd.post(`/housekeeping/tasks/${doneTask}/done`, {}, fd.housekeeping)).status).toBe(200);

      const res = await anon().get(link(ana.token));
      expect(res.status).toBe(200);
      expect(res.body.cleaner).toBe('Ana');
      expect(res.body.tasks).toEqual([
        { id: t1, unitName: 'DBL-1', kind: 'manual', note: 'Zameniti zavesu', createdOn: '2026-11-02' },
        { id: t2, unitName: 'DBL-2', kind: 'manual', note: 'Dopuniti minibar', createdOn: '2026-11-02' },
      ]);
      expect((await anon().get(link(bojan.token))).body.tasks.map((t: { id: string }) => t.id)).toEqual([t3]);
    });

    it('create: the token is 32 bytes base64url, shown once; the list has no token or hash', async () => {
      const res = await fd.post('/cleaners', { name: 'Ana' }, fd.owner);
      expect(res.status).toBe(201);
      expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(res.body.path).toBe(`/ciscenje/${res.body.token}`);
      expect(res.headers['cache-control']).toBe('no-store');
      const list = await fd.get('/cleaners', fd.owner);
      expect(list.status).toBe(200);
      expect(list.body).toEqual([{ id: res.body.id, name: 'Ana', active: true, createdAt: expect.any(String) }]);
      expect(JSON.stringify(list.body)).not.toContain(res.body.token);
      expect((await fd.post('/cleaners', { name: '  ' }, fd.owner)).status).toBe(422);
    });

    it('unknown, rotated and deactivated tokens give the identical 404 (same status, same body)', async () => {
      const ana = await newCleaner('Ana');
      const rotated = await newCleaner('Rota');
      const gone = await newCleaner('Gone');
      const task = await manualTask(0, 'x');
      await assign(task, gone.id);

      const rotate = await fd.post(`/cleaners/${rotated.id}/rotate`, {}, fd.manager);
      expect(rotate.status).toBe(200);
      expect(rotate.body.token).not.toBe(rotated.token);
      expect((await fd.post(`/cleaners/${gone.id}/deactivate`, {}, fd.manager)).status).toBe(200);

      const unknown = await anon().get(link('A'.repeat(43)));
      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe('not_found');
      for (const bad of [rotated.token, gone.token, 'kratak', `${ana.token}x`]) {
        const res = await anon().get(link(bad));
        expect([res.status, res.body]).toEqual([unknown.status, unknown.body]);
      }
      const unknownDone = await anon().post(`${link('A'.repeat(43))}/tasks/${task}/done`);
      for (const bad of [rotated.token, gone.token]) {
        const res = await anon().post(`${link(bad)}/tasks/${task}/done`);
        expect([res.status, res.body]).toEqual([unknownDone.status, unknownDone.body]);
      }
      expect(unknownDone.status).toBe(404);
      // The deactivated cleaner's done did not touch the task.
      expect((await fd.sql(`SELECT 1 FROM housekeeping_task WHERE id = $1 AND status = 'open'`, [task]))).toHaveLength(1);
      // The rotated cleaner's new token works.
      expect((await anon().get(link(rotate.body.token))).status).toBe(200);
      expect((await fd.post(`/cleaners/${gone.id}/rotate`, {}, fd.manager)).status).toBe(409);
    });

    it("another cleaner's task, an unassigned task and an unknown task are the same 404", async () => {
      const ana = await newCleaner('Ana');
      const bojan = await newCleaner('Bojan');
      const bojans = await manualTask(0, 'B');
      const loose = await manualTask(1, 'nedodeljen');
      await assign(bojans, bojan.id);
      const answers = [];
      for (const id of [bojans, loose, ZERO_UUID, 'nije-uuid']) {
        const res = await anon().post(`${link(ana.token)}/tasks/${id}/done`);
        answers.push([res.status, res.body]);
      }
      expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
      expect(answers[0][0]).toBe(404);
      expect(await fd.sql(`SELECT 1 FROM housekeeping_task WHERE status = 'done'`)).toHaveLength(0);
    });

    it('done: the task is done, the dirty unit is clean (not inspected), the audit names cleaner:<id>', async () => {
      const ana = await newCleaner('Ana');
      const task = await checkOutOne(0);
      await assign(task, ana.id);
      expect((await fd.sql<{ cleanliness: string }>(`SELECT cleanliness FROM unit WHERE id = $1`, [unitIds[0]]))[0].cleanliness).toBe('dirty');

      const res = await anon().post(`${link(ana.token)}/tasks/${task}/done`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: task, status: 'done' });
      const [t] = await fd.sql<{ status: string; done_at: Date }>(`SELECT status, done_at FROM housekeeping_task WHERE id = $1`, [task]);
      expect(t.status).toBe('done');
      expect(t.done_at).not.toBeNull();
      expect((await fd.sql<{ cleanliness: string }>(`SELECT cleanliness FROM unit WHERE id = $1`, [unitIds[0]]))[0].cleanliness).toBe('clean');
      const audit = await fd.sql<{ actor_user_id: string | null; after: { actor: string; status: string } }>(
        `SELECT actor_user_id, after FROM audit_log WHERE action = 'housekeeping.task_done' AND entity_id = $1`,
        [task],
      );
      expect(audit).toHaveLength(1);
      expect(audit[0].actor_user_id).toBeNull();
      expect(audit[0].after).toMatchObject({ status: 'done', actor: `cleaner:${ana.id}` });
      expect((await anon().get(link(ana.token))).body.tasks).toEqual([]);
    });

    it('done again is 404, same as any other failure', async () => {
      const ana = await newCleaner('Ana');
      const task = await manualTask(0, 'x');
      await assign(task, ana.id);
      expect((await anon().post(`${link(ana.token)}/tasks/${task}/done`)).status).toBe(200);
      const again = await anon().post(`${link(ana.token)}/tasks/${task}/done`);
      const unknown = await anon().post(`${link(ana.token)}/tasks/${ZERO_UUID}/done`);
      expect([again.status, again.body]).toEqual([404, unknown.body]);
    });

    it('the token is in no column of any table in clear text (only its hash is stored)', async () => {
      const ana = await newCleaner('Ana');
      const task = await manualTask(0, 'x');
      await assign(task, ana.id);
      await anon().post(`${link(ana.token)}/tasks/${task}/done`);
      await fd.post(`/cleaners/${ana.id}/rotate`, {}, fd.manager);
      const tables = await fd.sql<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
      );
      expect(tables.map((t) => t.tablename)).toEqual(expect.arrayContaining(['cleaner', 'audit_log', 'housekeeping_task']));
      for (const { tablename } of tables) {
        const rows = await fd.sql<{ doc: string }>(`SELECT t::text AS doc FROM "${tablename}" t`);
        for (const r of rows) expect(r.doc).not.toContain(ana.token);
      }
      const [c] = await fd.sql<{ token_hash: string }>(`SELECT token_hash FROM cleaner WHERE id = $1`, [ana.id]);
      expect(c.token_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('management routes: owner and manager only; assign needs an open task and an active cleaner', async () => {
      const ana = await newCleaner('Ana');
      const task = await manualTask(0, 'x');
      for (const cookie of [fd.receptionist, fd.housekeeping]) {
        expect((await fd.post('/cleaners', { name: 'Zlo' }, cookie)).status).toBe(403);
        expect((await fd.get('/cleaners', cookie)).status).toBe(403);
        expect((await fd.post(`/cleaners/${ana.id}/rotate`, {}, cookie)).status).toBe(403);
        expect((await fd.post(`/cleaners/${ana.id}/deactivate`, {}, cookie)).status).toBe(403);
        expect((await assign(task, ana.id, cookie)).status).toBe(403);
      }
      expect((await fd.get('/cleaners', fd.owner)).status).toBe(200);
      expect((await assign(ZERO_UUID, ana.id)).status).toBe(404);
      expect((await assign(task, ZERO_UUID)).body.code).toBe('cleaner_not_found');
      expect((await assign(task, 'nije-uuid')).status).toBe(422);
      expect((await fd.post(`/cleaners/${ZERO_UUID}/rotate`, {}, fd.manager)).status).toBe(404);
      await fd.post(`/cleaners/${ana.id}/deactivate`, {}, fd.manager);
      expect((await fd.post(`/cleaners/${ana.id}/deactivate`, {}, fd.manager)).status).toBe(200);
      const toInactive = await assign(task, ana.id);
      expect([toInactive.status, toInactive.body.code]).toEqual([409, 'cleaner_inactive']);
    });

    it('the public route needs no cookie; a POST that is not JSON is 415', async () => {
      const ana = await newCleaner('Ana');
      const task = await manualTask(0, 'x');
      await assign(task, ana.id);
      expect((await anon().get(link(ana.token))).status).toBe(200);
      const text = await anon().post(`${link(ana.token)}/tasks/${task}/done`).set('Content-Type', 'text/plain').send('done');
      expect(text.status).toBe(415);
      const form = await anon().post(`${link(ana.token)}/tasks/${task}/done`).type('form').send({ a: 'b' });
      expect(form.status).toBe(415);
      const cross = await anon().post(`${link(ana.token)}/tasks/${task}/done`).set('Origin', 'http://evil.example');
      expect(cross.status).toBe(403);
      expect((await fd.sql(`SELECT 1 FROM housekeeping_task WHERE status = 'done'`))).toHaveLength(0);
    });

    it('safe mode: the cleaner sees her tasks (reading stays), marking one done is blocked, and the manager list stays', async () => {
      const ana = await newCleaner('Ana');
      const task = await manualTask(0, 'x');
      await assign(task, ana.id);
      fd.shiftLicence(400 * DAY_MS);
      const res = await anon().get(link(ana.token));
      expect([res.status, res.body.tasks?.length]).toEqual([200, 1]);
      const done = await anon().post(`${link(ana.token)}/tasks/${task}/done`);
      expect([done.status, done.body.code]).toEqual([403, 'safe_mode_blocked']);
      expect(await fd.sql(`SELECT 1 FROM housekeeping_task WHERE status = 'done'`)).toHaveLength(0);
      expect((await fd.get('/cleaners', fd.owner)).status).toBe(200);
      expect((await fd.post('/cleaners', { name: 'Bojana' }, fd.owner)).body.code).toBe('safe_mode_blocked');
    });

    it('safe mode: the link can still be rotated and deactivated, so a readable link is never uncancellable', async () => {
      const ana = await newCleaner('Ana');
      const bojana = await newCleaner('Bojana');
      fd.shiftLicence(400 * DAY_MS);
      const rotate = await fd.post(`/cleaners/${ana.id}/rotate`, {}, fd.owner);
      expect(rotate.status).toBe(200);
      expect((await anon().get(link(ana.token))).status).toBe(404);
      expect((await fd.post(`/cleaners/${bojana.id}/deactivate`, {}, fd.owner)).status).toBe(200);
      expect((await anon().get(link(bojana.token))).status).toBe(404);
    });
  });

  describe('without hotel.housekeeping', () => {
    beforeEach(() => setUp());

    it('module off: the public routes and the management routes are 403 module_not_licensed', async () => {
      const answers = [
        await anon().get(link('A'.repeat(43))),
        await anon().post(`${link('A'.repeat(43))}/tasks/${ZERO_UUID}/done`),
        await fd.post('/cleaners', { name: 'Ana' }, fd.owner),
        await fd.get('/cleaners', fd.owner),
        await fd.post(`/cleaners/${ZERO_UUID}/rotate`, {}, fd.owner),
        await fd.post(`/cleaners/${ZERO_UUID}/deactivate`, {}, fd.owner),
        await assign(ZERO_UUID, ZERO_UUID, fd.owner),
      ];
      expect(answers.map((r) => [r.status, r.body.code])).toEqual(Array(7).fill([403, 'module_not_licensed']));
      expect(await fd.sql('SELECT 1 FROM cleaner')).toHaveLength(0);
    });
  });
});
