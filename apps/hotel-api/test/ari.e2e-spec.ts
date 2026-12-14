import { randomUUID } from 'node:crypto';
import type { AriDelta } from '@hotel/hub-protocol';
import { AriPublisher } from '../src/hub-link/ari-publisher';
import { HubLinkService } from '../src/hub-link/hub-link.service';
import { PAIR_CODE, startFakeHub, type FakeHub } from './fake-hub';
import { startFrontDesk, type FrontDesk } from './front-desk';

// ARI (availability, rate, restrictions) the installation sends to the hub:
// a snapshot of today..today+365 per unit type and per unit without a type,
// sent as a delta of the days that changed since the last tick.

const ONLINE = { modules: ['hotel.core', 'hotel.folio', 'hotel.booking_engine'] };
const TODAY = '2026-11-02'; // front-desk NOW in Belgrade
const LAST = '2027-11-02'; // today + 365

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('ARI publisher (e2e)', () => {
  let fd: FrontDesk;
  let ari: AriPublisher;

  beforeAll(async () => {
    fd = await startFrontDesk();
    ari = fd.app.get(AriPublisher);
  });
  afterAll(async () => {
    await fd?.close();
  });

  beforeEach(async () => {
    await fd.reset(ONLINE);
    await markPaired();
  });

  /** A hub_link row: the publisher queues ARI only for a paired installation. */
  async function markPaired(): Promise<void> {
    await fd.sql(
      `INSERT INTO hub_link (property_id, hub_url, public_base_url, credential_enc, tenant_slug)
       SELECT id, 'http://127.0.0.1:9', 'http://hub-web.example.test', 'sealed', 'demo-hotel' FROM property`,
    );
  }

  /** The ari.delta payloads queued for the hub, oldest first. */
  const deltas = async () =>
    (await fd.sql<{ payload: AriDelta['payload'] }>(`SELECT payload FROM hub_outbox WHERE type = 'ari.delta' ORDER BY created_at, id`)).map(
      (r) => r.payload,
    );
  const setPlan = (ratePlanId: string | null, cookie = fd.manager) => fd.put('/hub/online-plan', { ratePlanId }, cookie);

  it('the first tick sends 366 days; a second one without a change sends nothing', async () => {
    const { typeId, planId } = await fd.pricedType('DBL', 2, 1_200_000);
    expect((await setPlan(planId)).status).toBe(200);

    expect(await ari.tick()).toBe(366);
    const [first] = await deltas();
    expect(first.days).toHaveLength(366);
    expect(new Set(first.days.map((d) => d.date)).size).toBe(366);
    expect(first.days[0]).toEqual({
      scope: { unitTypeId: typeId },
      date: TODAY,
      available: 2,
      priceMinor: 1_200_000,
      minStay: 1,
      closed: false,
      cta: false,
      ctd: false,
    });
    expect(first.days[365].date).toBe(LAST);

    expect(await ari.tick()).toBe(0);
    expect(await deltas()).toHaveLength(1);
  });

  it('nothing is queued before the installation is paired; after pairing the snapshot goes', async () => {
    await fd.pricedType('DBL', 1);
    await fd.sql(`DELETE FROM hub_link`);
    expect(await ari.tick()).toBe(0);
    expect(await deltas()).toEqual([]);
    await markPaired();
    expect(await ari.tick()).toBe(366);
  });

  it('a booking lowers available only on its nights and sends only those', async () => {
    const t = await fd.pricedType('DBL', 2);
    expect(await ari.tick()).toBe(366);

    await fd.bookStay(t, '2026-12-10', '2026-12-13');
    expect(await ari.tick()).toBe(3);
    const delta = (await deltas())[1];
    expect(delta.days.map((d) => [d.date, d.available])).toEqual([
      ['2026-12-10', 1],
      ['2026-12-11', 1],
      ['2026-12-12', 1],
    ]);
  });

  it('a unit without a type is its own scope (available 1)', async () => {
    const unit = await fd.post('/units', { name: 'Apartman 7' }, fd.manager);
    expect(unit.status).toBe(201);
    expect(await ari.tick()).toBe(366);
    const [delta] = await deltas();
    expect(delta.days[0]).toMatchObject({ scope: { unitId: unit.body.id }, date: TODAY, available: 1, priceMinor: null });
  });

  it('tick writes neither inventory_day nor rate_day (rows and xmin unchanged)', async () => {
    const t = await fd.pricedType('DBL', 2);
    await fd.bookStay(t, '2026-12-10', '2026-12-13');
    const snapshot = async () => [
      await fd.sql(`SELECT xmin::text AS xmin, t.* FROM inventory_day t ORDER BY scope_kind, scope_id, day`),
      await fd.sql(`SELECT xmin::text AS xmin, t.* FROM rate_day t ORDER BY rate_plan_id, scope_kind, scope_id, day`),
    ];
    const before = await snapshot();
    // Positive control: the booking wrote its three nights, the price list its days.
    expect(before[0]).toHaveLength(3);
    expect(before[1].length).toBeGreaterThan(366);

    expect(await ari.tick()).toBe(366);
    expect(await snapshot()).toEqual(before);
  });

  it('the revision grows strictly from tick to tick; a price change sends its day', async () => {
    const t = await fd.pricedType('DBL', 2);
    expect((await setPlan(t.planId)).status).toBe(200);
    await ari.tick();
    await fd.bookStay(t, '2026-12-10', '2026-12-11');
    await ari.tick();
    const priced = await fd.put(`/rate-plans/${t.planId}/days`, {
      scope: { kind: 'unit_type', id: t.typeId },
      from: '2027-01-05',
      to: '2027-01-06',
      priceMinor: 1_500_000,
    });
    expect(priced.status).toBe(200);
    await ari.tick();

    const all = await deltas();
    const revisions = all.map((d) => d.revision);
    expect(revisions).toHaveLength(3);
    expect(revisions[1]).toBeGreaterThan(revisions[0]);
    expect(revisions[2]).toBeGreaterThan(revisions[1]);
    expect(all[2].days).toEqual([
      { scope: { unitTypeId: t.typeId }, date: '2027-01-05', available: 2, priceMinor: 1_500_000, minStay: 1, closed: false, cta: false, ctd: false },
    ]);
    const [sent] = await fd.sql<{ revision: string }>(`SELECT revision::text FROM hub_ari_sent WHERE day = '2027-01-05'`);
    expect(Number(sent.revision)).toBe(revisions[2]);
  });

  it('PUT /hub/online-plan: owner or manager; prices follow the plan, null clears them', async () => {
    const t = await fd.pricedType('DBL', 1, 900_000);
    expect(await ari.tick()).toBe(366);
    expect((await deltas())[0].days.every((d) => d.priceMinor === null)).toBe(true);

    for (const cookie of [fd.receptionist, fd.housekeeping]) {
      const res = await setPlan(t.planId, cookie);
      expect([res.status, res.body.code]).toEqual([403, 'forbidden_role']);
    }
    const unknown = await setPlan(randomUUID());
    expect([unknown.status, unknown.body.code]).toEqual([404, 'rate_plan_not_found']);
    expect((await setPlan('not-a-uuid')).body).toMatchObject({ code: 'validation_failed', details: { field: 'ratePlanId' } });

    const set = await setPlan(t.planId);
    expect([set.status, set.body]).toEqual([200, { ratePlanId: t.planId }]);
    expect(await ari.tick()).toBe(366);
    expect((await deltas())[1].days.every((d) => d.priceMinor === 900_000)).toBe(true);

    expect((await setPlan(null, fd.owner)).status).toBe(200);
    expect(await ari.tick()).toBe(366);
    expect((await deltas())[2].days.every((d) => d.priceMinor === null)).toBe(true);
  });

  it('after a restore rolls the revision sequence back, the next delta still outranks every earlier revision', async () => {
    const t = await fd.pricedType('DBL', 2);
    await fd.sql(`SELECT setval('hub_ari_revision', 1000)`);
    expect(await ari.tick()).toBe(366);
    // A backup taken before that tick brings the sequence back.
    await fd.sql(`SELECT setval('hub_ari_revision', 1)`);
    await fd.bookStay(t, '2026-12-10', '2026-12-11');
    expect(await ari.tick()).toBe(1);
    const [before, after] = (await deltas()).map((d) => d.revision);
    expect(after).toBeGreaterThan(before);
  });

  it('a full tick (on every connect) sends all days again, unchanged ones too', async () => {
    await fd.pricedType('DBL', 1);
    expect(await ari.tick()).toBe(366);
    expect(await ari.tick()).toBe(0);
    expect(await ari.tick(true)).toBe(366);
  });

  it('a scope taken out of sale goes to the hub once as closed at 0', async () => {
    const unit = await fd.post('/units', { name: 'Apartman 7' }, fd.manager);
    expect(await ari.tick()).toBe(366);
    expect((await fd.patch(`/units/${unit.body.id}`, { active: false })).status).toBe(200);
    expect(await ari.tick()).toBe(366);
    const days = (await deltas())[1].days;
    expect(days.every((d) => 'unitId' in d.scope && d.scope.unitId === unit.body.id && d.available === 0 && d.closed && d.priceMinor === null)).toBe(true);
    expect(await ari.tick()).toBe(0);
  });

  it('an inactive online plan sends no prices', async () => {
    const t = await fd.pricedType('DBL', 1, 900_000);
    expect((await setPlan(t.planId)).status).toBe(200);
    expect(await ari.tick()).toBe(366);
    expect((await deltas())[0].days.every((d) => d.priceMinor === 900_000)).toBe(true);
    expect((await fd.patch(`/rate-plans/${t.planId}`, { active: false })).status).toBe(200);
    expect(await ari.tick()).toBe(366);
    expect((await deltas())[1].days.every((d) => d.priceMinor === null)).toBe(true);
  });

  it('PUT /hub/online-plan needs hotel.booking_engine', async () => {
    await fd.reset();
    const t = await fd.pricedType('DBL', 1);
    const res = await setPlan(t.planId);
    expect([res.status, res.body.code]).toEqual([403, 'module_not_licensed']);
  });

  describe('through the link', () => {
    let hub: FakeHub;
    let link: HubLinkService;

    beforeAll(async () => {
      hub = await startFakeHub();
      link = fd.app.get(HubLinkService);
    });
    afterAll(async () => {
      link.stop();
      await hub.close();
    });

    it('the link sends ARI right after it connects', async () => {
      await fd.sql(`DELETE FROM hub_link`);
      const { typeId } = await fd.pricedType('DBL', 1);
      link.start();
      expect((await fd.post('/hub/pair', { hubUrl: hub.url, code: PAIR_CODE }, fd.owner)).status).toBe(201);
      const deadline = Date.now() + 8_000;
      while (!hub.received.some((m) => m.type === 'ari.delta')) {
        if (Date.now() > deadline) throw new Error('timed out waiting for: ari.delta at the hub');
        await sleep(25);
      }
      const msg = hub.received.find((m) => m.type === 'ari.delta') as AriDelta;
      expect(msg.payload.days).toHaveLength(366);
      expect(msg.payload.days[0].scope).toEqual({ unitTypeId: typeId });
    });
  });
});
