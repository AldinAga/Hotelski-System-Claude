import request from 'supertest';
import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

const WITH_MODULE = { modules: ['hotel.core', 'hotel.folio', 'hotel.pos_link'], limits: { rooms: 30, users: 10 } };
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';
const NIGHT = 1_000_000; // the price of one night (pricedType default)
const AMOUNT = 250_000;

interface Device {
  id: string;
  credential: string;
}

describe('POS link (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];
  let bills = 0;
  let pays = 0;
  let dev: Device;

  beforeAll(async () => {
    // 10 concurrent POS requests hold 10 transactions at once, plus the barrier's holder and poller.
    fd = await startFrontDesk({ poolMax: 30 });
  });
  afterAll(() => fd.close());

  beforeEach(async () => {
    await fd.reset(WITH_MODULE);
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 4));
    expect((await fd.put('/settings/business', { vatRatesBp: [1000, 2000] })).status).toBe(200);
    dev = await newDevice('Restoran');
  });

  const server = () => fd.app.getHttpServer();
  const anon = () => request(server());

  /** A request as a till: the device headers, JSON body. */
  const pos = (method: 'get' | 'post', path: string, body?: object, who: Device = dev) => {
    const req = request(server())[method](path).set('X-Device-Id', who.id).set('X-Device-Credential', who.credential);
    return body === undefined ? req : req.send(body);
  };

  async function newDevice(name: string, cookie = fd.manager): Promise<Device> {
    const res = await fd.post('/pos/devices', { name }, cookie);
    expect(res.status).toBe(201);
    return { id: res.body.id, credential: res.body.credential };
  }

  const bill = (stayId: string, over: Record<string, unknown> = {}) => ({
    key: `pos-bill-${String(++bills).padStart(6, '0')}`,
    stayId,
    description: 'Večera',
    amount: AMOUNT,
    vatRateBp: 2000,
    ...over,
  });
  const charge = (stayId: string, over: Record<string, unknown> = {}) => pos('post', '/pos/charges', bill(stayId, over));

  async function inHouse(unit = 0): Promise<{ stayId: string; version: number }> {
    return fd.inHouse({ typeId, planId, unitId: unitIds[unit] }, '2026-11-02', '2026-11-03');
  }

  const posLines = (stayId: string) =>
    fd.sql<{ id: string; amount_minor: string; created_by: string | null }>(
      `SELECT l.id, l.amount_minor::text AS amount_minor, l.created_by
         FROM folio_line l JOIN folio f ON f.id = l.folio_id
        WHERE f.stay_id = $1 AND l.source_type = 'pos' ORDER BY l.created_at, l.id`,
      [stayId],
    );
  const allLines = (stayId: string) =>
    fd.sql<{ id: string; kind: string; amount_minor: string }>(
      `SELECT l.id, l.kind, l.amount_minor::text AS amount_minor
         FROM folio_line l JOIN folio f ON f.id = l.folio_id WHERE f.stay_id = $1 ORDER BY l.created_at, l.id`,
      [stayId],
    );
  const folio = async (stayId: string) => (await fd.get(`/stays/${stayId}/folio`)).body;

  /** Pays what is owed and checks the stay out. */
  async function checkOut(s: { stayId: string; version: number }, owedMinor: number): Promise<void> {
    pays += 1;
    const paid = await fd.post(`/stays/${s.stayId}/folio/payments`, {
      method: 'cash',
      amountMinor: owedMinor,
      key: `pos-pay-${String(pays).padStart(6, '0')}`,
    });
    expect(paid.status).toBe(201);
    expect((await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version })).status).toBe(200);
  }

  describe('devices', () => {
    it('create: the credential is 32 bytes base64url, shown once, only its SHA-256 is stored; the list has neither', async () => {
      const res = await fd.post('/pos/devices', { name: 'Bar' }, fd.owner);
      expect(res.status).toBe(201);
      expect(res.body.credential).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Object.keys(res.body).sort()).toEqual(['credential', 'id']);
      expect(res.headers['cache-control']).toBe('no-store');
      const list = await fd.get('/pos/devices', fd.owner);
      expect(list.status).toBe(200);
      expect(list.body).toEqual([
        { id: dev.id, name: 'Restoran', createdAt: expect.any(String), revokedAt: null },
        { id: res.body.id, name: 'Bar', createdAt: expect.any(String), revokedAt: null },
      ]);
      expect(JSON.stringify(list.body)).not.toContain(res.body.credential);
      const tables = await fd.sql<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
      );
      for (const { tablename } of tables) {
        const rows = await fd.sql<{ doc: string }>(`SELECT t::text AS doc FROM "${tablename}" t`);
        for (const r of rows) expect(r.doc).not.toContain(res.body.credential);
      }
      const [row] = await fd.sql<{ credential_hash: string }>(`SELECT credential_hash FROM pos_device WHERE id = $1`, [res.body.id]);
      expect(row.credential_hash).toMatch(/^[0-9a-f]{64}$/);
      expect((await fd.post('/pos/devices', { name: '  ' }, fd.owner)).status).toBe(422);
      const audit = await fd.sql<{ actor_user_id: string | null }>(
        `SELECT actor_user_id FROM audit_log WHERE action = 'pos.device.create' AND entity_id = $1`,
        [res.body.id],
      );
      expect(audit).toHaveLength(1);
      expect(audit[0].actor_user_id).not.toBeNull();
    });

    it('management routes: owner and manager only', async () => {
      for (const cookie of [fd.receptionist, fd.housekeeping]) {
        expect((await fd.post('/pos/devices', { name: 'Zlo' }, cookie)).status).toBe(403);
        expect((await fd.get('/pos/devices', cookie)).status).toBe(403);
        expect((await fd.post(`/pos/devices/${dev.id}/revoke`, {}, cookie)).status).toBe(403);
      }
      expect((await fd.get('/pos/devices', fd.manager)).status).toBe(200);
      expect(await fd.sql(`SELECT 1 FROM pos_device`)).toHaveLength(1);
      expect((await fd.sql<{ revoked_at: Date | null }>(`SELECT revoked_at FROM pos_device`))[0].revoked_at).toBeNull();
    });

    it('revoke: the credential stops working at once; revoking again is 200 and keeps the first time; unknown is 404', async () => {
      const s = await inHouse();
      expect((await pos('get', '/pos/in-house')).status).toBe(200);
      const first = await fd.post(`/pos/devices/${dev.id}/revoke`, {}, fd.manager);
      expect(first.status).toBe(200);
      expect(first.body).toEqual({ id: dev.id, revoked: true });
      const stamp = (await fd.sql<{ revoked_at: Date }>(`SELECT revoked_at FROM pos_device WHERE id = $1`, [dev.id]))[0].revoked_at;
      const again = await fd.post(`/pos/devices/${dev.id}/revoke`, {}, fd.owner);
      expect(again.status).toBe(200);
      expect((await fd.sql<{ revoked_at: Date }>(`SELECT revoked_at FROM pos_device WHERE id = $1`, [dev.id]))[0].revoked_at).toEqual(stamp);
      expect((await fd.sql(`SELECT 1 FROM audit_log WHERE action = 'pos.device.revoke'`))).toHaveLength(1);
      expect((await fd.get('/pos/devices', fd.owner)).body[0].revokedAt).not.toBeNull();
      expect((await pos('get', '/pos/in-house')).status).toBe(401);
      expect((await charge(s.stayId)).status).toBe(401);
      expect(await posLines(s.stayId)).toHaveLength(0);
      expect((await fd.post(`/pos/devices/${ZERO_UUID}/revoke`, {}, fd.manager)).status).toBe(404);
      expect((await fd.post('/pos/devices/nije-uuid/revoke', {}, fd.manager)).status).toBe(404);
    });
  });

  describe('the device credential', () => {
    it('no, wrong, mixed-up, malformed and revoked credentials are the identical 401 on every POS route; no line is made', async () => {
      const s = await inHouse();
      const other = await newDevice('Bar');
      const revoked = await newDevice('Stari');
      await fd.post(`/pos/devices/${revoked.id}/revoke`, {}, fd.manager);
      const attempts: Array<Record<string, string>> = [
        {},
        { 'X-Device-Id': dev.id },
        { 'X-Device-Credential': dev.credential },
        { 'X-Device-Id': dev.id, 'X-Device-Credential': other.credential },
        { 'X-Device-Id': other.id, 'X-Device-Credential': dev.credential },
        { 'X-Device-Id': dev.id, 'X-Device-Credential': 'A'.repeat(43) },
        { 'X-Device-Id': ZERO_UUID, 'X-Device-Credential': dev.credential },
        { 'X-Device-Id': 'nije-uuid', 'X-Device-Credential': dev.credential },
        { 'X-Device-Id': dev.id, 'X-Device-Credential': `${dev.credential}x` },
        { 'X-Device-Id': revoked.id, 'X-Device-Credential': revoked.credential },
      ];
      const answers: unknown[] = [];
      for (const headers of attempts) {
        for (const send of [
          () => anon().get('/pos/in-house').set(headers),
          () => anon().post('/pos/charges').set(headers).send(bill(s.stayId)),
          () => anon().post(`/pos/charges/pos-bill-000001/void`).set(headers),
        ]) {
          const res = await send();
          answers.push([res.status, res.body]);
        }
      }
      expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
      expect(answers[0]).toEqual([401, { code: 'device_unauthorized', message: expect.any(String), details: null }]);
      expect(await allLines(s.stayId)).toHaveLength(0);
    });

    it('a signed-in session is no device credential', async () => {
      const s = await inHouse();
      for (const cookie of [fd.owner, fd.manager, fd.receptionist]) {
        const res = await anon().post('/pos/charges').set('Cookie', cookie).send(bill(s.stayId));
        expect(res.status).toBe(401);
      }
      expect(await posLines(s.stayId)).toHaveLength(0);
    });

    it('JSON only, and not from a browser: a body that is not JSON is 415, a foreign Origin is 403, nothing is posted', async () => {
      const s = await inHouse();
      const text = await pos('post', '/pos/charges').set('Content-Type', 'text/plain').send('x');
      expect(text.status).toBe(415);
      const cross = await pos('post', '/pos/charges', bill(s.stayId)).set('Origin', 'http://evil.example');
      expect(cross.status).toBe(403);
      expect(cross.body.code).toBe('origin_refused');
      expect(await posLines(s.stayId)).toHaveLength(0);
    });
  });

  describe('GET /pos/in-house', () => {
    it('lists only stays in the house, with unit, guest, board plan and entitlement; the search matches room and surname', async () => {
      const a = await inHouse(0); // DBL-1, Petar Petrović
      const booked = await fd.bookStay({ typeId, planId, unitId: unitIds[1] }, '2026-11-02', '2026-11-03', {
        holder: { firstName: 'Ana', lastName: 'Jovanović', email: 'ana@example.com' },
      });
      expect((await fd.post(`/stays/${booked.stayId}/check-in`, { version: booked.version })).status).toBe(200);
      await fd.bookStay({ typeId, planId, unitId: unitIds[2] }, '2026-11-02', '2026-11-03'); // expected, never checked in
      const out = await inHouse(3);
      await checkOut(out, NIGHT);

      const all = await pos('get', '/pos/in-house');
      expect(all.status).toBe(200);
      expect(all.headers['cache-control']).toBe('no-store');
      expect(all.body).toEqual([
        { stayId: a.stayId, unit: 'DBL-1', guestName: 'Petar Petrović', boardPlan: 'RO', entitlement: false },
        { stayId: booked.stayId, unit: 'DBL-2', guestName: 'Ana Jovanović', boardPlan: 'RO', entitlement: false },
      ]);
      expect((await pos('get', '/pos/in-house?q=DBL-1')).body.map((r: { stayId: string }) => r.stayId)).toEqual([a.stayId]);
      expect((await pos('get', '/pos/in-house?q=dbl-2')).body.map((r: { stayId: string }) => r.stayId)).toEqual([booked.stayId]);
      expect((await pos('get', '/pos/in-house?q=jovan')).body.map((r: { stayId: string }) => r.stayId)).toEqual([booked.stayId]);
      // An expected and a checked-out stay of a Petrović exist too: only the one in the house is found.
      expect((await pos('get', '/pos/in-house?q=petr')).body.map((r: { stayId: string }) => r.stayId)).toEqual([a.stayId]);
      // The expected stay's room and the checked-out stay's room are not found.
      expect((await pos('get', '/pos/in-house?q=DBL-3')).body).toEqual([]);
      expect((await pos('get', '/pos/in-house?q=DBL-4')).body).toEqual([]);
      expect((await pos('get', '/pos/in-house?q=nema')).body).toEqual([]);
      // % and _ are text, not wildcards.
      expect((await pos('get', '/pos/in-house?q=%25')).body).toEqual([]);
      expect((await pos('get', '/pos/in-house?q=D_L')).body).toEqual([]);
      expect((await pos('get', `/pos/in-house?q=${'x'.repeat(101)}`)).status).toBe(422);
    });

    it('entitlement is true for every board plan but RO', async () => {
      const s = await inHouse();
      for (const [board, entitlement] of [['BB', true], ['HB', true], ['FB', true], ['RO', false]] as const) {
        expect((await fd.patch(`/rate-plans/${planId}`, { board })).status).toBe(200);
        const res = await pos('get', '/pos/in-house');
        expect(res.body).toEqual([expect.objectContaining({ stayId: s.stayId, boardPlan: board, entitlement })]);
      }
    });

    it('at most 20 guests', async () => {
      const big = await fd.pricedType('BIG', 21);
      for (const unitId of big.unitIds) await fd.inHouse({ typeId: big.typeId, planId: big.planId, unitId }, '2026-11-02', '2026-11-03');
      const res = await pos('get', '/pos/in-house');
      expect(res.body).toHaveLength(20);
      expect(res.body[0].unit).toBe('BIG-1');
      expect(await fd.sql(`SELECT 1 FROM stay WHERE status = 'in_house'`)).toHaveLength(21);
    });
  });

  describe('POST /pos/charges', () => {
    it('makes a pos line on the folio and raises the balance; audit names the device, not a user', async () => {
      const s = await inHouse();
      const before = (await folio(s.stayId)).balanceMinor;
      const body = bill(s.stayId, { description: '  Ručak  ' });
      const res = await pos('post', '/pos/charges', body);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ lineId: expect.any(String) });
      expect(res.headers['cache-control']).toBe('no-store');

      const view = await folio(s.stayId);
      expect(view.balanceMinor).toBe(before + AMOUNT);
      const line = view.lines.find((l: { id: string }) => l.id === res.body.lineId);
      expect(line).toMatchObject({
        kind: 'pos',
        sourceType: 'pos',
        description: 'Ručak',
        amountMinor: AMOUNT,
        vatRateBp: 2000,
        businessDate: '2026-11-02',
        reversedBy: null,
      });
      const [row] = await fd.sql<{ source_id: string; idempotency_key: string; created_by: string | null }>(
        `SELECT source_id, idempotency_key, created_by FROM folio_line WHERE id = $1`,
        [res.body.lineId],
      );
      expect(row).toEqual({ source_id: body.key, idempotency_key: body.key, created_by: null });
      const audit = await fd.sql<{ actor_user_id: string | null; after: Record<string, unknown> }>(
        `SELECT actor_user_id, after FROM audit_log WHERE action = 'pos.charge' AND entity_id = $1`,
        [res.body.lineId],
      );
      expect(audit).toHaveLength(1);
      expect(audit[0].actor_user_id).toBeNull();
      expect(audit[0].after).toMatchObject({ deviceId: dev.id, stayId: s.stayId, key: body.key, amountMinor: AMOUNT });
    });

    it('the same bill again: 200 with the same lineId, one line, the balance raised once', async () => {
      const s = await inHouse();
      const before = (await folio(s.stayId)).balanceMinor;
      const body = bill(s.stayId);
      const first = await pos('post', '/pos/charges', body);
      const again = await pos('post', '/pos/charges', body);
      expect([first.status, again.status]).toEqual([201, 200]);
      expect(again.body.lineId).toBe(first.body.lineId);
      expect(await posLines(s.stayId)).toHaveLength(1);
      expect((await folio(s.stayId)).balanceMinor).toBe(before + AMOUNT);
      // Another device sending the same bill id gets the same answer: the key belongs to the property.
      const other = await newDevice('Bar');
      const third = await pos('post', '/pos/charges', body, other);
      expect([third.status, third.body.lineId]).toEqual([200, first.body.lineId]);
      expect(await posLines(s.stayId)).toHaveLength(1);
    });

    it('the same bill id with another amount, description, VAT rate or stay is 409 idempotency_key_reused and changes nothing', async () => {
      const s = await inHouse(0);
      const other = await inHouse(1);
      const body = bill(s.stayId);
      const first = await pos('post', '/pos/charges', body);
      expect(first.status).toBe(201);
      const before = (await folio(s.stayId)).balanceMinor;
      for (const over of [{ amount: AMOUNT + 1 }, { description: 'Doručak' }, { vatRateBp: 1000 }, { stayId: other.stayId }]) {
        const res = await pos('post', '/pos/charges', { ...body, ...over });
        expect([res.status, res.body.code]).toEqual([409, 'idempotency_key_reused']);
      }
      const lines = await posLines(s.stayId);
      expect(lines.map((l) => [l.id, l.amount_minor])).toEqual([[first.body.lineId, String(AMOUNT)]]);
      expect(await posLines(other.stayId)).toHaveLength(0);
      expect((await folio(s.stayId)).balanceMinor).toBe(before);
    });

    it('a key that a manual charge or a payment already used is 409, and no pos line is made', async () => {
      const s = await inHouse();
      const manual = await fd.post(`/stays/${s.stayId}/folio/charges`, {
        kind: 'service',
        description: 'Mini bar',
        amountMinor: 5_000,
        key: 'manual-key-0001',
      });
      expect(manual.status).toBe(201);
      const paid = await fd.post(`/stays/${s.stayId}/folio/payments`, { method: 'cash', amountMinor: 5_000, key: 'payment-key-0001' });
      expect(paid.status).toBe(201);
      for (const key of ['manual-key-0001', 'payment-key-0001']) {
        const res = await pos('post', '/pos/charges', bill(s.stayId, { key, description: 'Mini bar', amount: 5_000 }));
        expect([res.status, res.body.code]).toEqual([409, 'idempotency_key_reused']);
      }
      expect(await posLines(s.stayId)).toHaveLength(0);
    });

    it('10 concurrent copies of one bill: exactly one line, one 201 and nine 200 with the same lineId', async () => {
      const s = await inHouse();
      const body = bill(s.stayId);
      const res = await fd.raceUnderHeldDay(10, () => Array.from({ length: 10 }, () => pos('post', '/pos/charges', body)));
      expect(res.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
      expect(new Set(res.map((r) => r.body.lineId)).size).toBe(1);
      const lines = await posLines(s.stayId);
      expect(lines).toHaveLength(1);
      expect(lines[0].id).toBe(res[0].body.lineId);
    });

    it('concurrent bills with one id and two amounts: one line; the copies of the other amount are 409', async () => {
      const s = await inHouse();
      const body = bill(s.stayId);
      const res = await fd.raceUnderHeldDay(10, () =>
        Array.from({ length: 10 }, (_, i) => pos('post', '/pos/charges', { ...body, amount: i % 2 === 0 ? AMOUNT : AMOUNT + 100 })),
      );
      const lines = await posLines(s.stayId);
      expect(lines).toHaveLength(1);
      const won = Number(lines[0].amount_minor);
      expect([AMOUNT, AMOUNT + 100]).toContain(won);
      expect(res.filter((r) => r.status === 201)).toHaveLength(1);
      expect(res.filter((r) => r.status === 200)).toHaveLength(4);
      const conflicts = res.filter((r) => r.status === 409);
      expect(conflicts).toHaveLength(5);
      expect(conflicts.every((r) => r.body.code === 'idempotency_key_reused')).toBe(true);
    });

    it('one bill id sent for two stays at once: one line, the other is 409', async () => {
      const a = await inHouse(0);
      const b = await inHouse(1);
      const key = bill(a.stayId).key;
      const res = await fd.raceUnderHeldDay(2, () => [
        pos('post', '/pos/charges', bill(a.stayId, { key })),
        pos('post', '/pos/charges', bill(b.stayId, { key })),
      ]);
      expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
      expect((await posLines(a.stayId)).length + (await posLines(b.stayId)).length).toBe(1);
    });

    it('a stay that has not arrived is 409 folio_closed: no line, and no folio is made for it', async () => {
      const booked = await fd.bookStay({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-03');
      const res = await charge(booked.stayId);
      expect([res.status, res.body.code]).toEqual([409, 'folio_closed']);
      expect(await fd.sql(`SELECT 1 FROM folio_line WHERE source_type = 'pos'`)).toHaveLength(0);
      expect(await fd.sql(`SELECT 1 FROM folio WHERE stay_id = $1`, [booked.stayId])).toHaveLength(0);
    });

    it('a stay that has left is 409 folio_closed and no line; the same bill sent before the check-out still answers 200', async () => {
      const s = await inHouse();
      const sent = bill(s.stayId);
      const first = await pos('post', '/pos/charges', sent);
      expect(first.status).toBe(201);
      await checkOut(s, NIGHT + AMOUNT);
      expect((await fd.sql<{ status: string }>(`SELECT status FROM stay WHERE id = $1`, [s.stayId]))[0].status).toBe('checked_out');
      const lines = await allLines(s.stayId);

      const fresh = await charge(s.stayId);
      expect([fresh.status, fresh.body.code]).toEqual([409, 'folio_closed']);
      const retry = await pos('post', '/pos/charges', sent);
      expect([retry.status, retry.body.lineId]).toEqual([200, first.body.lineId]);
      expect(await allLines(s.stayId)).toEqual(lines);
    });

    it('a closed folio on a stay that is still in the house is 409 folio_closed and no line', async () => {
      const s = await inHouse();
      expect((await charge(s.stayId)).status).toBe(201);
      await fd.sql(`UPDATE folio SET status = 'closed', closed_at = now() WHERE stay_id = $1`, [s.stayId]);
      expect((await fd.sql<{ status: string }>(`SELECT status FROM stay WHERE id = $1`, [s.stayId]))[0].status).toBe('in_house');
      const res = await charge(s.stayId);
      expect([res.status, res.body.code]).toEqual([409, 'folio_closed']);
      expect(await posLines(s.stayId)).toHaveLength(1);
    });

    it('unknown stay is 404; a malformed bill is 422 naming the field; a VAT rate outside the settings is 422; nothing is posted', async () => {
      const s = await inHouse();
      const unknown = await charge(ZERO_UUID);
      expect([unknown.status, unknown.body.code]).toEqual([404, 'stay_not_found']);
      for (const [field, over] of [
        ['key', { key: 'kratak' }],
        ['stayId', { stayId: 'nije-uuid' }],
        ['description', { description: '' }],
        ['amount', { amount: 0 }],
        ['amount', { amount: -100 }],
        ['amount', { amount: 12.5 }],
        ['amount', { amount: '1000' }],
        ['vatRateBp', { vatRateBp: 700 }],
        ['vatRateBp', { vatRateBp: null }],
      ] as const) {
        const res = await charge(s.stayId, over);
        expect([res.status, res.body.code, res.body.details]).toEqual([422, 'validation_failed', { field }]);
      }
      expect(await allLines(s.stayId)).toHaveLength(0);
    });
  });

  describe('POST /pos/charges/:key/void', () => {
    it('reverses the line: 201 with the reversing line, the balance is back; again is 200 with the same line', async () => {
      const s = await inHouse();
      const before = (await folio(s.stayId)).balanceMinor;
      const sent = bill(s.stayId);
      const made = await pos('post', '/pos/charges', sent);
      const voided = await pos('post', `/pos/charges/${sent.key}/void`);
      expect(voided.status).toBe(201);
      expect(voided.body).toEqual({ lineId: expect.any(String) });
      const again = await pos('post', `/pos/charges/${sent.key}/void`);
      expect([again.status, again.body.lineId]).toEqual([200, voided.body.lineId]);

      const view = await folio(s.stayId);
      expect(view.balanceMinor).toBe(before);
      expect(view.lines).toHaveLength(2);
      expect(view.lines.find((l: { id: string }) => l.id === made.body.lineId)).toMatchObject({ reversedBy: voided.body.lineId });
      expect(view.lines.find((l: { id: string }) => l.id === voided.body.lineId)).toMatchObject({
        kind: 'correction',
        sourceType: 'reversal',
        amountMinor: -AMOUNT,
        vatRateBp: 2000,
        reversesLineId: made.body.lineId,
        description: 'Storno: Večera',
      });
      const audit = await fd.sql<{ actor_user_id: string | null; after: Record<string, unknown> }>(
        `SELECT actor_user_id, after FROM audit_log WHERE action = 'pos.void'`,
      );
      expect(audit).toHaveLength(1);
      expect(audit[0].actor_user_id).toBeNull();
      expect(audit[0].after).toMatchObject({ deviceId: dev.id, key: sent.key });
      // The bill id stays taken: sending the voided bill again answers the first line, it does not post a second one.
      const resend = await pos('post', '/pos/charges', sent);
      expect([resend.status, resend.body.lineId]).toEqual([200, made.body.lineId]);
      expect(await allLines(s.stayId)).toHaveLength(2);
    });

    it('5 concurrent voids: exactly one reversing line', async () => {
      const s = await inHouse();
      const sent = bill(s.stayId);
      expect((await pos('post', '/pos/charges', sent)).status).toBe(201);
      const res = await fd.raceUnderHeldDay(5, () => Array.from({ length: 5 }, () => pos('post', `/pos/charges/${sent.key}/void`)));
      expect(res.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
      expect(new Set(res.map((r) => r.body.lineId)).size).toBe(1);
      expect((await allLines(s.stayId)).filter((l) => l.kind === 'correction')).toHaveLength(1);
    });

    it('a bill that was never posted is 404 charge_not_found; a manual line with that key is not a POS bill', async () => {
      const s = await inHouse();
      const unknown = await pos('post', '/pos/charges/pos-bill-unknown/void');
      expect([unknown.status, unknown.body.code]).toEqual([404, 'charge_not_found']);
      expect((await pos('post', '/pos/charges/x/void')).status).toBe(422);
      await fd.post(`/stays/${s.stayId}/folio/charges`, { kind: 'service', description: 'Mini bar', amountMinor: 5_000, key: 'manual-key-0002' });
      const manual = await pos('post', '/pos/charges/manual-key-0002/void');
      expect([manual.status, manual.body.code]).toEqual([404, 'charge_not_found']);
      expect((await allLines(s.stayId)).filter((l) => l.kind === 'correction')).toHaveLength(0);
    });

    it('after the stay left: a bill not yet voided is 409 folio_closed; a bill voided before still answers 200', async () => {
      const s = await inHouse();
      const voidedBill = bill(s.stayId);
      const keptBill = bill(s.stayId);
      expect((await pos('post', '/pos/charges', voidedBill)).status).toBe(201);
      expect((await pos('post', '/pos/charges', keptBill)).status).toBe(201);
      const voided = await pos('post', `/pos/charges/${voidedBill.key}/void`);
      expect(voided.status).toBe(201);
      await checkOut(s, NIGHT + AMOUNT);
      const lines = await allLines(s.stayId);

      const late = await pos('post', `/pos/charges/${keptBill.key}/void`);
      expect([late.status, late.body.code]).toEqual([409, 'folio_closed']);
      const replay = await pos('post', `/pos/charges/${voidedBill.key}/void`);
      expect([replay.status, replay.body.lineId]).toEqual([200, voided.body.lineId]);
      expect(await allLines(s.stayId)).toEqual(lines);
    });
  });

  describe('training mode (0045)', () => {
    it('a POS bill in training mode is a training charge, its void too, and neither is in the real turnover', async () => {
      expect((await fd.put('/settings/training-mode', { enabled: true }, fd.owner)).status).toBe(200);
      const s = await inHouse();
      const kept = bill(s.stayId);
      const voidedBill = bill(s.stayId);
      expect((await pos('post', '/pos/charges', kept)).status).toBe(201);
      expect((await pos('post', '/pos/charges', voidedBill)).status).toBe(201);
      // Training mode off before the void: the void still takes the mark of the bill it reverses.
      expect((await fd.put('/settings/training-mode', { enabled: false }, fd.owner)).status).toBe(200);
      expect((await pos('post', `/pos/charges/${voidedBill.key}/void`)).status).toBe(201);

      const lines = (await folio(s.stayId)).lines as Array<{ kind: string; training: boolean }>;
      // Mutation: insert the POS line with false in FolioService.chargeFromPos -> the bills are real and this fails.
      // Mutation: insert the POS void with false in FolioService.voidFromPos -> the correction is real and this fails.
      expect(lines.map((l) => [l.kind, l.training])).toEqual([['pos', true], ['pos', true], ['correction', true]]);
      const close = await fd.post('/business-day/close', { day: '2026-11-02' }, fd.manager);
      expect(close.status).toBe(200);
      // The night of 2026-11-02 is real (training mode was off at the close); the POS bills are only in the training block.
      expect(close.body.report.chargesByKindMinor).toEqual({ accommodation: NIGHT });
      expect(close.body.report.trainingChargesByKind).toEqual({ pos: { count: 3, amountMinor: AMOUNT } });
    });
  });

  describe('migration 0017', () => {
    it('the database itself refuses a second pos line for one bill id and an unknown source type', async () => {
      const s = await inHouse();
      const sent = bill(s.stayId);
      expect((await pos('post', '/pos/charges', sent)).status).toBe(201);
      const insert = (sourceType: string, sourceId: string) =>
        fd.sql(
          `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, business_date, source_type, source_id)
           SELECT property_id, folio_id, 'pos', 'dup', 100, business_date, $1, $2 FROM folio_line WHERE source_id = $3`,
          [sourceType, sourceId, sent.key],
        );
      // No idempotency key on this row, so only the unique index on (property_id, source_id) can refuse it.
      await expect(insert('pos', sent.key)).rejects.toMatchObject({ code: '23505', constraint: 'folio_line_pos_source' });
      await expect(insert('bogus', 'x')).rejects.toMatchObject({ code: '23514' });
      await insert('pos', 'another-bill-id');
      expect(await posLines(s.stayId)).toHaveLength(2);
    });
  });

  describe('licence', () => {
    it('safe mode: every POS route but the device list is 403 safe_mode_blocked (the list is read only and stays), and nothing that was stored is lost', async () => {
      const s = await inHouse();
      const sent = bill(s.stayId);
      expect((await pos('post', '/pos/charges', sent)).status).toBe(201);
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
      const answers = [
        await pos('get', '/pos/in-house'),
        await pos('post', '/pos/charges', bill(s.stayId)),
        await pos('post', `/pos/charges/${sent.key}/void`),
        await fd.post('/pos/devices', { name: 'Novi' }, fd.owner),
        await fd.post(`/pos/devices/${dev.id}/revoke`, {}, fd.owner),
      ];
      expect(answers.map((r) => [r.status, r.body.code])).toEqual(Array(5).fill([403, 'safe_mode_blocked']));
      const list = await fd.get('/pos/devices', fd.owner);
      expect(list.status).toBe(200);
      expect(list.body.length).toBeGreaterThanOrEqual(1);
      expect(await fd.sql(`SELECT 1 FROM pos_device WHERE revoked_at IS NULL`)).toHaveLength(1);
      expect(await posLines(s.stayId)).toHaveLength(1);
      expect((await allLines(s.stayId)).filter((l) => l.kind === 'correction')).toHaveLength(0);
    });
  });
});

describe('POS link without hotel.pos_link (e2e)', () => {
  let fd: FrontDesk;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());
  beforeEach(() => fd.reset());

  it('module off: every POS route is 403 module_not_licensed, before the device is looked at', async () => {
    const headers = { 'X-Device-Id': ZERO_UUID, 'X-Device-Credential': 'A'.repeat(43) };
    const answers = [
      await request(fd.app.getHttpServer()).get('/pos/in-house').set(headers),
      await request(fd.app.getHttpServer()).get('/pos/in-house'),
      await request(fd.app.getHttpServer()).post('/pos/charges').set(headers).send({}),
      await request(fd.app.getHttpServer()).post('/pos/charges/pos-bill-000001/void').set(headers),
      await fd.post('/pos/devices', { name: 'Bar' }, fd.owner),
      await fd.get('/pos/devices', fd.owner),
      await fd.post(`/pos/devices/${ZERO_UUID}/revoke`, {}, fd.owner),
    ];
    expect(answers.map((r) => [r.status, r.body.code])).toEqual(Array(7).fill([403, 'module_not_licensed']));
    expect(await fd.sql(`SELECT 1 FROM pos_device`)).toHaveLength(0);
  });
});
