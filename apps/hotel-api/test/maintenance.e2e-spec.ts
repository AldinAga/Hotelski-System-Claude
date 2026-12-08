import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

const WITH_MODULE = { modules: ['hotel.core', 'hotel.folio', 'hotel.maintenance'] };
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';

describe('maintenance (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];
  let keys = 0;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  async function setUp(licence?: Parameters<FrontDesk['reset']>[0]): Promise<void> {
    await fd.reset(licence);
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 2));
  }

  /** Reports an issue (the business date is 2026-11-02); a fresh key unless one is given. */
  const report = (unit: number, extra: Record<string, unknown> = {}, cookie = fd.receptionist) =>
    fd.post(
      '/maintenance/issues',
      { unitId: unitIds[unit], title: 'Slavina curi', severity: 'normal', key: `mt-key-${String(++keys).padStart(5, '0')}`, ...extra },
      cookie,
    );
  const setStatus = (id: string, status: string, cookie = fd.manager) =>
    fd.post(`/maintenance/issues/${id}/status`, { status }, cookie);

  /** Nights with blocked > 0 in the unit type's scope, as [day, blocked]. */
  const blockedDays = async () =>
    (
      await fd.sql<{ day: string; blocked: number }>(
        `SELECT day::text AS day, blocked FROM inventory_day WHERE scope_id = $1 AND blocked > 0 ORDER BY day`,
        [typeId],
      )
    ).map((r) => [r.day, r.blocked]);
  const blocks = () =>
    fd.sql<{ id: string; unit_id: string; reason: string; from: string; to: string }>(
      `SELECT id, unit_id, reason, lower(period)::text AS "from", upper(period)::text AS "to" FROM unit_block ORDER BY lower(period), id`,
    );
  const issueRows = () => fd.sql<{ id: string; status: string; block_id: string | null }>(`SELECT id, status, block_id FROM maintenance_issue`);

  describe('with hotel.maintenance', () => {
    beforeEach(() => setUp(WITH_MODULE));

    it('an issue with outOfOrderUntil makes a maintenance block and lowers availability for those nights', async () => {
      const res = await report(0, { outOfOrderUntil: '2026-11-05' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        unitId: unitIds[0],
        title: 'Slavina curi',
        severity: 'normal',
        status: 'open',
        block: { from: '2026-11-02', to: '2026-11-05' },
        resolvedAt: null,
      });
      const [b] = await blocks();
      expect(b).toMatchObject({ unit_id: unitIds[0], reason: 'maintenance', from: '2026-11-02', to: '2026-11-05' });
      expect(res.body.blockId).toBe(b.id);
      expect((await issueRows())[0].block_id).toBe(b.id);
      expect(await blockedDays()).toEqual([['2026-11-02', 1], ['2026-11-03', 1], ['2026-11-04', 1]]);
      const audit = await fd.sql(`SELECT 1 FROM audit_log WHERE entity = 'maintenance_issue' AND action = 'maintenance.issue_created'`);
      expect(audit).toHaveLength(1);
    });

    it('an issue without outOfOrderUntil makes no block; the list shows it to every role', async () => {
      const res = await report(0, { description: 'Kaplje' });
      expect(res.status).toBe(201);
      expect(res.body.blockId).toBeNull();
      expect(await blocks()).toHaveLength(0);
      for (const cookie of [fd.owner, fd.manager, fd.receptionist, fd.housekeeping]) {
        const list = await fd.get('/maintenance/issues', cookie);
        expect(list.status).toBe(200);
        expect(list.body.map((i: { id: string }) => i.id)).toEqual([res.body.id]);
      }
    });

    it('resolving an issue gives back only its own block; a manual block of the same unit stays', async () => {
      const manual = await fd.post(`/units/${unitIds[0]}/blocks`, { from: '2026-11-10', to: '2026-11-12', reason: 'owner_use' }, fd.owner);
      expect(manual.status).toBe(201);
      const issue = (await report(0, { outOfOrderUntil: '2026-11-05' })).body;
      expect(await blockedDays()).toHaveLength(5);

      const res = await setStatus(issue.id, 'resolved');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'resolved', blockId: null, block: null });
      expect(res.body.resolvedAt).not.toBeNull();
      expect((await blocks()).map((b) => b.id)).toEqual([manual.body.id]);
      expect(await blockedDays()).toEqual([['2026-11-10', 1], ['2026-11-11', 1]]);
    });

    it('two issues of one unit: resolving one keeps the block of the other and the blocked counter exact', async () => {
      const withBlock = (await report(0, { outOfOrderUntil: '2026-11-05' })).body;
      const withoutBlock = (await report(0, { title: 'Klima buči' })).body;
      expect(withoutBlock.blockId).toBeNull();

      // A second block on the same unit overlaps the first: refused, and no second issue is made.
      const overlap = await report(0, { title: 'Pukao prozor', outOfOrderUntil: '2026-11-04' });
      expect(overlap.status).toBe(409);
      expect(overlap.body.code).toBe('block_overlap');
      expect(await issueRows()).toHaveLength(2);

      // The issue without a block is resolved first: the block of the other issue must stay.
      expect((await setStatus(withoutBlock.id, 'resolved')).status).toBe(200);
      expect((await blocks()).map((b) => b.id)).toEqual([withBlock.blockId]);
      expect(await blockedDays()).toEqual([['2026-11-02', 1], ['2026-11-03', 1], ['2026-11-04', 1]]);
      expect((await fd.get('/maintenance/issues')).body.find((i: { id: string }) => i.id === withBlock.id).blockId).toBe(withBlock.blockId);

      expect((await setStatus(withBlock.id, 'resolved')).status).toBe(200);
      expect(await blocks()).toHaveLength(0);
      expect(await blockedDays()).toEqual([]);
    });

    it('issues on two units of one type: resolving the first leaves the second unit blocked (counter 2 -> 1)', async () => {
      const first = (await report(0, { outOfOrderUntil: '2026-11-04' })).body;
      const second = (await report(1, { title: 'Brava', outOfOrderUntil: '2026-11-04' })).body;
      expect(await blockedDays()).toEqual([['2026-11-02', 2], ['2026-11-03', 2]]);

      expect((await setStatus(first.id, 'resolved')).status).toBe(200);
      expect((await blocks()).map((b) => [b.id, b.unit_id])).toEqual([[second.blockId, unitIds[1]]]);
      expect(await blockedDays()).toEqual([['2026-11-02', 1], ['2026-11-03', 1]]);
    });

    it('a block over a unit held by a stay: 409 and no row in maintenance_issue', async () => {
      await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
      const inHouse = await report(0, { outOfOrderUntil: '2026-11-05' });
      expect(inHouse.status).toBe(409);
      expect(inHouse.body.code).toBe('unit_occupied');

      await fd.bookStay({ typeId, planId, unitId: unitIds[1] }, '2026-11-04', '2026-11-06');
      const expected = await report(1, { outOfOrderUntil: '2026-11-05' });
      expect(expected.status).toBe(409);
      expect(expected.body.code).toBe('unit_occupied');

      expect(await issueRows()).toHaveLength(0);
      expect(await blocks()).toHaveLength(0);
      expect(await blockedDays()).toEqual([]);
      // Without a block the same unit can still be reported.
      expect((await report(0)).status).toBe(201);
    });

    it('the same key does not make a second issue or block; another request under the key is refused', async () => {
      const body = { unitId: unitIds[0], title: 'Slavina curi', severity: 'high', outOfOrderUntil: '2026-11-04', key: 'mt-same-key-1' };
      const first = await fd.post('/maintenance/issues', body, fd.receptionist);
      const again = await fd.post('/maintenance/issues', body, fd.receptionist);
      expect(first.status).toBe(201);
      expect(again.status).toBe(200);
      expect(again.body.id).toBe(first.body.id);
      expect(await issueRows()).toHaveLength(1);
      expect(await blocks()).toHaveLength(1);

      const other = await fd.post('/maintenance/issues', { ...body, title: 'Nešto drugo' }, fd.receptionist);
      expect(other.status).toBe(409);
      expect(other.body.code).toBe('idempotency_key_reused');
      expect(await issueRows()).toHaveLength(1);
    });

    it('housekeeping reports an issue but cannot change its status; the receptionist cannot either', async () => {
      const res = await report(0, {}, fd.housekeeping);
      expect(res.status).toBe(201);
      for (const cookie of [fd.housekeeping, fd.receptionist]) {
        const denied = await setStatus(res.body.id, 'resolved', cookie);
        expect(denied.status).toBe(403);
        expect(denied.body.code).toBe('forbidden_role');
      }
      expect((await issueRows())[0].status).toBe('open');
      expect((await setStatus(res.body.id, 'in_progress', fd.owner)).body.status).toBe('in_progress');
    });

    it('resolved is final; repeating it is a no-op; a block removed by hand does not stop resolving', async () => {
      const issue = (await report(0, { outOfOrderUntil: '2026-11-05' })).body;
      const del = await fd.del(`/units/${unitIds[0]}/blocks/${issue.blockId}`, fd.owner);
      expect(del.status).toBe(204);
      expect((await fd.get('/maintenance/issues')).body[0].blockId).toBeNull();

      expect((await setStatus(issue.id, 'resolved')).status).toBe(200);
      const repeat = await setStatus(issue.id, 'resolved');
      expect(repeat.status).toBe(200);
      const reopen = await setStatus(issue.id, 'open');
      expect(reopen.status).toBe(409);
      expect(reopen.body.code).toBe('issue_resolved');
      expect(await blockedDays()).toEqual([]);
    });

    it('validation: outOfOrderUntil must be after today and within a year; unknown unit; missing key', async () => {
      for (const until of ['2026-11-02', '2026-11-01', '2028-01-01', '2026-02-30', 'sutra']) {
        const res = await report(0, { outOfOrderUntil: until });
        expect([until, res.status, res.body.code]).toEqual([until, 422, 'validation_failed']);
      }
      const unknown = await report(0, { unitId: ZERO_UUID });
      expect([unknown.status, unknown.body.code]).toEqual([404, 'unit_not_found']);
      const noKey = await report(0, { key: undefined });
      expect([noKey.status, noKey.body.code, noKey.body.details]).toEqual([422, 'validation_failed', { field: 'key' }]);
      const badSeverity = await report(0, { severity: 'critical' });
      expect(badSeverity.status).toBe(422);
      expect(await issueRows()).toHaveLength(0);
    });

    it('safe mode: the list is readable, reporting and changing status are blocked', async () => {
      const issue = (await report(0)).body;
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
      expect((await fd.get('/maintenance/issues', fd.housekeeping)).status).toBe(200);
      const post = await report(0, {}, fd.owner);
      expect([post.status, post.body.code]).toEqual([403, 'safe_mode_blocked']);
      const status = await setStatus(issue.id, 'resolved', fd.owner);
      expect([status.status, status.body.code]).toEqual([403, 'safe_mode_blocked']);
      expect(await issueRows()).toHaveLength(1);
    });
  });

  describe('without hotel.maintenance', () => {
    beforeEach(() => setUp());

    it('module off: every maintenance route is 403 module_not_licensed and nothing is written', async () => {
      const answers = [
        await fd.get('/maintenance/issues', fd.owner),
        await report(0, {}, fd.owner),
        await setStatus(ZERO_UUID, 'resolved', fd.owner),
      ];
      expect(answers.map((r) => [r.status, r.body.code])).toEqual(Array(3).fill([403, 'module_not_licensed']));
      expect(await issueRows()).toHaveLength(0);
    });
  });
});
