import { PropertyContext } from '../src/common/property-context';
import { HousekeepingService } from '../src/housekeeping/housekeeping.service';
import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

const WITH_MODULE = { modules: ['hotel.core', 'hotel.folio', 'hotel.housekeeping'] };
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';

describe('housekeeping core (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];
  let payments = 0;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  async function setUp(licence?: Parameters<FrontDesk['reset']>[0]): Promise<void> {
    await fd.reset(licence);
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 2));
  }

  /** Arrival today, one night; pays the night and checks out. */
  async function checkOutOne(unit = 0) {
    const s = await fd.inHouse({ typeId, planId, unitId: unitIds[unit] }, '2026-11-02', '2026-11-03');
    payments += 1;
    const paid = await fd.post(`/stays/${s.stayId}/folio/payments`, {
      method: 'cash',
      amountMinor: 1_000_000,
      key: `hk-pay-${String(payments).padStart(5, '0')}`,
    });
    expect(paid.status).toBe(201);
    const res = await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version });
    expect(res.status).toBe(200);
    return s;
  }

  const cleanliness = async (unitId: string) =>
    (await fd.sql<{ cleanliness: string }>('SELECT cleanliness FROM unit WHERE id = $1', [unitId]))[0].cleanliness;
  const tasks = () =>
    fd.sql<{ unit_id: string; stay_id: string | null; kind: string; status: string; created_on: string }>(
      `SELECT unit_id, stay_id, kind, status, created_on::text AS created_on FROM housekeeping_task ORDER BY created_at, id`,
    );

  describe('with hotel.housekeeping', () => {
    beforeEach(() => setUp(WITH_MODULE));

    it('check-out with the module: the unit becomes dirty and an open checkout task is made', async () => {
      const s = await checkOutOne();
      expect(await cleanliness(unitIds[0])).toBe('dirty');
      expect(await tasks()).toEqual([
        { unit_id: unitIds[0], stay_id: s.stayId, kind: 'checkout', status: 'open', created_on: '2026-11-02' },
      ]);
    });

    it('the hook repeated for the same stay does not make a second open task', async () => {
      const s = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
      const hk = fd.app.get(HousekeepingService);
      const propertyId = await fd.app.get(PropertyContext).id();
      for (let i = 0; i < 2; i++) {
        await fd.ta.testDb.db.transaction((tx) => hk.onCheckOut(tx, { propertyId, stayId: s.stayId, unitId: unitIds[0] }));
      }
      expect(await tasks()).toHaveLength(1);
      expect(await cleanliness(unitIds[0])).toBe('dirty');
    });

    it('PUT cleanliness: housekeeping may set clean and dirty, not inspected; the receptionist may set nothing', async () => {
      await fd.sql(`UPDATE unit SET cleanliness = 'dirty' WHERE id = $1`, [unitIds[0]]);
      const path = `/units/${unitIds[0]}/cleanliness`;

      const clean = await fd.put(path, { status: 'clean' }, fd.housekeeping);
      expect(clean.status).toBe(200);
      expect(clean.body).toEqual({ unitId: unitIds[0], cleanliness: 'clean' });
      expect(await cleanliness(unitIds[0])).toBe('clean');

      const inspected = await fd.put(path, { status: 'inspected' }, fd.housekeeping);
      expect(inspected.status).toBe(403);
      expect(inspected.body.code).toBe('forbidden_role');
      expect(await cleanliness(unitIds[0])).toBe('clean');

      const reception = await fd.put(path, { status: 'dirty' }, fd.receptionist);
      expect(reception.status).toBe(403);
      expect(reception.body.code).toBe('forbidden_role');
      expect(await cleanliness(unitIds[0])).toBe('clean');

      expect((await fd.put(path, { status: 'inspected' }, fd.manager)).status).toBe(200);
      expect(await cleanliness(unitIds[0])).toBe('inspected');

      const audit = await fd.sql<{ after: { cleanliness: string } }>(
        `SELECT after FROM audit_log WHERE action = 'housekeeping.cleanliness' ORDER BY id`,
      );
      expect(audit.map((a) => a.after.cleanliness)).toEqual(['clean', 'inspected']);
    });

    it('PUT cleanliness: an invalid status is 422, an unknown unit 404', async () => {
      expect((await fd.put(`/units/${unitIds[0]}/cleanliness`, { status: 'shiny' })).status).toBe(422);
      expect((await fd.put(`/units/${ZERO_UUID}/cleanliness`, { status: 'clean' })).status).toBe(404);
    });

    it('manual task: owner and manager create it, housekeeping and the receptionist cannot; housekeeping marks it done', async () => {
      const body = { unitId: unitIds[1], note: 'Zameniti zavesu' };
      expect((await fd.post('/housekeeping/tasks', body, fd.housekeeping)).status).toBe(403);
      expect((await fd.post('/housekeeping/tasks', body, fd.receptionist)).status).toBe(403);
      const created = await fd.post('/housekeeping/tasks', body, fd.manager);
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ unitId: unitIds[1], kind: 'manual', status: 'open', note: 'Zameniti zavesu' });

      const done = await fd.post(`/housekeeping/tasks/${created.body.id}/done`, {}, fd.housekeeping);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ status: 'done', doneAt: expect.any(String) });
      // A manual task leaves the cleanliness alone.
      expect(await cleanliness(unitIds[1])).toBe('clean');
      const again = await fd.post(`/housekeeping/tasks/${created.body.id}/done`, {}, fd.housekeeping);
      expect(again.status).toBe(200);
      expect((await fd.post(`/housekeeping/tasks/${ZERO_UUID}/done`, {}, fd.housekeeping)).status).toBe(404);
      const audit = await fd.sql(`SELECT 1 FROM audit_log WHERE action = 'housekeeping.task_done'`);
      expect(audit).toHaveLength(1);
    });

    it('a done checkout task makes the dirty unit clean again', async () => {
      await checkOutOne();
      const [task] = await fd.sql<{ id: string }>(`SELECT id FROM housekeeping_task`);
      const res = await fd.post(`/housekeeping/tasks/${task.id}/done`, {}, fd.housekeeping);
      expect(res.status).toBe(200);
      expect(await cleanliness(unitIds[0])).toBe('clean');
    });

    it('the board shows the stay and the task; housekeeping gets no guest name', async () => {
      await checkOutOne(0);
      const inHouse = await fd.inHouse({ typeId, planId, unitId: unitIds[1] }, '2026-11-02', '2026-11-03');

      const seen = await fd.get('/housekeeping/board', fd.receptionist);
      expect(seen.status).toBe(200);
      expect(seen.body).toEqual([
        expect.objectContaining({
          unitId: unitIds[0],
          cleanliness: 'dirty',
          openTask: expect.objectContaining({ kind: 'checkout' }),
          stay: null,
        }),
        expect.objectContaining({
          unitId: unitIds[1],
          cleanliness: 'clean',
          openTask: null,
          stay: { stayId: inHouse.stayId, departure: '2026-11-03', departsToday: false, guest: 'Petar Petrović' },
        }),
      ]);

      const hidden = await fd.get('/housekeeping/board', fd.housekeeping);
      expect(hidden.status).toBe(200);
      expect(hidden.body[1].stay).toEqual({ stayId: inHouse.stayId, departure: '2026-11-03', departsToday: false, guest: null });
      expect(JSON.stringify(hidden.body)).not.toContain('Petar');
    });

    it('safe mode: the board is readable, changing cleanliness is blocked', async () => {
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
      expect((await fd.get('/housekeeping/board', fd.housekeeping)).status).toBe(200);
      const put = await fd.put(`/units/${unitIds[0]}/cleanliness`, { status: 'dirty' }, fd.owner);
      expect(put.status).toBe(403);
      expect(put.body.code).toBe('safe_mode_blocked');
      const post = await fd.post('/housekeeping/tasks', { unitId: unitIds[0] }, fd.owner);
      expect(post.status).toBe(403);
      expect(post.body.code).toBe('safe_mode_blocked');
    });

    it('check-out still works in safe mode', async () => {
      const s = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
      await fd.post(`/stays/${s.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: 'hk-safe-mode-1' });
      fd.shiftLicence(400 * DAY_MS);
      const res = await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version });
      expect(res.status).toBe(200);
    });
  });

  describe('without hotel.housekeeping', () => {
    beforeEach(() => setUp());

    it('check-out without the module: the unit stays clean, no task, check-out succeeds', async () => {
      await checkOutOne();
      expect(await cleanliness(unitIds[0])).toBe('clean');
      expect(await tasks()).toEqual([]);
    });

    it('module off: every housekeeping route is 403 module_not_licensed', async () => {
      const answers = [
        await fd.get('/housekeeping/board', fd.owner),
        await fd.put(`/units/${unitIds[0]}/cleanliness`, { status: 'dirty' }, fd.owner),
        await fd.post('/housekeeping/tasks', { unitId: unitIds[0] }, fd.owner),
        await fd.post(`/housekeeping/tasks/${ZERO_UUID}/done`, {}, fd.owner),
      ];
      expect(answers.map((r) => [r.status, r.body.code])).toEqual(Array(4).fill([403, 'module_not_licensed']));
      expect(await cleanliness(unitIds[0])).toBe('clean');
    });
  });
});
