import { randomUUID } from 'node:crypto';
import type { AriDay, AriDelta } from '@hotel/hub-protocol';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createTestDb, type TestDb } from '../../test/db';
import { TenantsService } from '../tenants/tenants.service';
import { AriStore } from './ari.store';

// The hub's copy of each tenant's ARI: a delta writes a day only when its
// revision is newer than the stored one; search reads one tenant's days.

const TYPE = '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02';
const OTHER_TYPE = '2d8b7e3c-4f50-4b72-8c83-9d0e1f2a3b04';

/** Nights of the stay plus the departure day, all bookable at 10.000,00 RSD unless overridden. */
function days(from: string, n: number, over: Partial<AriDay> = {}, unitTypeId = TYPE): AriDay[] {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(`${from}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    return {
      scope: { unitTypeId },
      date: d.toISOString().slice(0, 10),
      available: 3,
      priceMinor: 1_000_000,
      minStay: 1,
      closed: false,
      cta: false,
      ctd: false,
      ...over,
    };
  });
}

const delta = (revision: number, ds: AriDay[]): AriDelta => ({
  id: randomUUID(),
  type: 'ari.delta',
  at: '2026-12-09T10:00:00Z',
  payload: { revision, days: ds },
});

describe('AriStore', () => {
  let db: TestDb;
  let store: AriStore;
  let a: string;
  let b: string;

  beforeAll(async () => {
    db = await createTestDb();
    store = new AriStore(drizzle(db.pool));
  });
  afterAll(() => db.close());

  beforeEach(async () => {
    await db.truncate();
    const tenants = new TenantsService(drizzle(db.pool));
    a = (await tenants.create(randomUUID(), 'hotel-a')).tenantId;
    b = (await tenants.create(randomUUID(), 'hotel-b')).tenantId;
  });

  const apply = (tenantId: string, msg: AriDelta) => drizzle(db.pool).transaction((tx) => store.apply(tx, tenantId, msg));
  const stay = { arrival: '2027-01-10', departure: '2027-01-13', adults: 2, children: 0 };

  it('an older revision after a newer one does not change the day (nor does the same revision)', async () => {
    await apply(a, delta(10, days('2027-01-10', 1, { available: 5 })));
    await apply(a, delta(9, days('2027-01-10', 1, { available: 1 })));
    await apply(a, delta(10, days('2027-01-10', 1, { available: 2 })));
    const { rows } = await db.pool.query(`SELECT available, revision::int AS revision FROM ari_day WHERE tenant_id = $1`, [a]);
    expect(rows).toEqual([{ available: 5, revision: 10 }]);
    // A newer revision does change it (positive control).
    await apply(a, delta(11, days('2027-01-10', 1, { available: 4 })));
    expect((await db.pool.query(`SELECT available FROM ari_day WHERE tenant_id = $1`, [a])).rows).toEqual([{ available: 4 }]);
  });

  it('search: available is the lowest night, the total sums the nights; the departure day is not a night', async () => {
    const ds = days('2027-01-10', 4);
    ds[1].available = 2;
    ds[2].priceMinor = 1_500_000;
    ds[3] = { ...ds[3], available: 0, priceMinor: null, closed: true }; // departure day: closed, sold out
    await apply(a, delta(1, ds));
    expect(await store.search(a, stay)).toEqual([{ unitTypeId: TYPE, available: 2, totalMinor: 3_500_000, minStay: 1, reason: null }]);
  });

  it('search: sold_out when any night is 0 or unknown; min_stay when the stay is shorter', async () => {
    const soldOut = days('2027-01-10', 3);
    soldOut[2].available = 0;
    await apply(a, delta(1, [...soldOut, ...days('2027-01-10', 3, { minStay: 4 }, OTHER_TYPE)]));
    expect(await store.search(a, stay)).toEqual([
      { unitTypeId: TYPE, available: 0, totalMinor: 3_000_000, minStay: 1, reason: 'sold_out' },
      { unitTypeId: OTHER_TYPE, available: 3, totalMinor: 3_000_000, minStay: 4, reason: 'min_stay' },
    ]);
    // A night the hub does not know is not for sale.
    expect(await store.search(a, { ...stay, departure: '2027-01-14' })).toEqual([
      { unitTypeId: TYPE, available: 0, totalMinor: null, minStay: 1, reason: 'sold_out' },
      { unitTypeId: OTHER_TYPE, available: 0, totalMinor: null, minStay: 4, reason: 'sold_out' },
    ]);
  });

  it('search: closed, cta on arrival, ctd on departure; a night without a price gives no total', async () => {
    await apply(a, delta(1, days('2027-01-10', 4, { cta: true })));
    expect((await store.search(a, stay))[0].reason).toBe('cta');
    await apply(a, delta(2, days('2027-01-10', 4)));
    await apply(a, delta(3, days('2027-01-13', 1, { ctd: true })));
    expect((await store.search(a, stay))[0].reason).toBe('ctd');
    await apply(a, delta(4, [...days('2027-01-11', 1, { closed: true, priceMinor: null }), ...days('2027-01-13', 1)]));
    expect(await store.search(a, stay)).toEqual([{ unitTypeId: TYPE, available: 3, totalMinor: null, minStay: 1, reason: 'closed' }]);
  });

  it('search of tenant A never sees the days of tenant B', async () => {
    await apply(b, delta(1, days('2027-01-10', 3, { available: 7 })));
    // Positive control: B's own search finds them.
    expect(await store.search(b, stay)).toEqual([{ unitTypeId: TYPE, available: 7, totalMinor: 3_000_000, minStay: 1, reason: null }]);
    expect(await store.search(a, stay)).toEqual([]);
    expect(await store.freshness(a)).toBeNull();
    expect(await store.freshness(b)).toBeInstanceOf(Date);
  });

  it('only unit types are searched (a unit without a type is not sold online)', async () => {
    const unitDays = days('2027-01-10', 3).map((d) => ({ ...d, scope: { unitId: '1c7a6d2b-3e4f-4a61-9b72-8c9d0e1f2a03' } }));
    await apply(a, delta(1, unitDays));
    expect(await db.pool.query(`SELECT 1 FROM ari_day WHERE tenant_id = $1`, [a])).toMatchObject({ rowCount: 3 });
    expect(await store.search(a, stay)).toEqual([]);
  });
});
