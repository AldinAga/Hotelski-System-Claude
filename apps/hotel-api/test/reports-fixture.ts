import type request from 'supertest';
import { PropertyContext } from '../src/common/property-context';
import { UnitBlocksService } from '../src/inventory/unit-blocks.service';
import { DB, type Db } from '../src/db/tokens';
import type { FrontDesk } from './front-desk';

// The shared fixture of the reports specs (docs/superpowers/plans/2026-12-23-izvestaji.md).
// Built through the API like a hotel would: the clock walks 2026-11-02 -> 11-03 -> 11-04, the days
// 11-02 and 11-03 are closed, 11-04 is the open business day. Blocks: A-2 owner_use 11-02, A-2 maintenance
// 11-03, B1 channel 11-02..11-03, B1 other 11-04. Unit names come from fd.pricedType
// ('A-1', 'A-2'), so the plan's A1 and A2 are 'A-1' and 'A-2' here.

export interface ReportsFixture {
  propertyId: string;
  typeId: string;
  planId: string;
  /** Unit ids: a1 and a2 are of type A, b1 has no type. */
  a1: string;
  a2: string;
  b1: string;
  /** S1: A-1, 11-02 -> 11-05, 2 adults and 1 child, in house. */
  s1: { stayId: string; reservationId: string; version: number };
  /** S2: type A, no unit, 11-04 -> 11-06, 2 adults, expected. */
  s2: { stayId: string; reservationId: string; version: number };
  /** The manual service charge of 110_000 on S1 (business date 11-03). */
  chargeLineId: string;
}

const LEGAL = {
  kind: 'legal_entity',
  legalName: 'Demo d.o.o.',
  taxId: '100002887',
  registryId: '07036540',
  vatPayer: true,
  address: 'Glavna 1',
  postalCode: '11000',
  city: 'Beograd',
};

function ok(res: request.Response, status: number, what: string): request.Response {
  if (res.status !== status) throw new Error(`reports-fixture: ${what} ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

/**
 * A block of the reason 'channel' for [from, to), made the way the iCal sync makes it
 * (UnitBlocksService, so inventory_day.blocked stays in step); never SQL into unit_block.
 * The nights must not be before the property's today (the clock of the app).
 */
export async function blockChannelNights(fd: FrontDesk, unitId: string, from: string, to: string): Promise<void> {
  const propertyId = await fd.app.get(PropertyContext).id();
  await fd.app
    .get<Db>(DB)
    .transaction((tx) =>
      fd.app.get(UnitBlocksService).createInTx(tx, { kind: 'ical' }, propertyId, unitId, { from, to, reason: 'channel', note: null }),
    );
}

/** An empty installation with the fixture of the plan; leaves the clock on 2026-11-04T08:00Z. */
export async function buildReportsFixture(fd: FrontDesk): Promise<ReportsFixture> {
  await fd.reset();
  ok(await fd.put('/legal-profile', LEGAL), 200, 'legal profile');
  ok(await fd.put('/settings/business', { accommodationVatBp: 2000, vatRatesBp: [1000, 2000] }), 200, 'settings');
  const a = await fd.pricedType('A', 2, 1_000_000);
  const [a1, a2] = a.unitIds;
  const b1 = ok(await fd.post('/units', { name: 'B1' }, fd.manager), 201, 'unit B1').body.id as string;

  const s1Booked = await fd.bookStay({ typeId: a.typeId, planId: a.planId, unitId: a1 }, '2026-11-02', '2026-11-05', {
    adults: 2,
    children: 1,
  });
  const checkedIn = ok(await fd.post(`/stays/${s1Booked.stayId}/check-in`, { version: s1Booked.version }), 200, 'check-in');
  const s1 = { ...s1Booked, version: checkedIn.body.version as number };
  const s2 = await fd.bookStay({ typeId: a.typeId, planId: a.planId }, '2026-11-04', '2026-11-06');

  ok(await fd.post(`/units/${a2}/blocks`, { from: '2026-11-03', to: '2026-11-04', reason: 'maintenance' }, fd.manager), 201, 'maintenance block');
  ok(await fd.post(`/units/${a2}/blocks`, { from: '2026-11-02', to: '2026-11-03', reason: 'owner_use' }, fd.manager), 201, 'owner_use block');
  await blockChannelNights(fd, b1, '2026-11-02', '2026-11-04');
  ok(await fd.post(`/units/${b1}/blocks`, { from: '2026-11-04', to: '2026-11-05', reason: 'other' }, fd.manager), 201, 'other block');

  await fd.travel(new Date('2026-11-03T08:00:00Z'));
  ok(await fd.post('/business-day/close', { day: '2026-11-02' }), 200, 'close 11-02');
  const charge = ok(
    await fd.post(`/stays/${s1.stayId}/folio/charges`, {
      kind: 'service',
      description: 'Mini bar',
      amountMinor: 110_000,
      vatRateBp: 1000,
      key: 'reports-fixture-charge-01',
    }),
    201,
    'charge',
  );
  await fd.travel(new Date('2026-11-04T08:00:00Z'));
  ok(await fd.post('/business-day/close', { day: '2026-11-03' }), 200, 'close 11-03');

  return {
    propertyId: await fd.app.get(PropertyContext).id(),
    typeId: a.typeId,
    planId: a.planId,
    a1,
    a2,
    b1,
    s1,
    s2,
    chargeLineId: charge.body.id as string,
  };
}

/**
 * Runs `fn` with a second property in the same database that has a unit, a live stay, a folio with
 * an accommodation line of 9_999_999 and a tourist tax line of 7_777_777, ledger rows and a channel
 * block, all on 2026-11-02..03. A query that loses its property_id filter on a table or on a join
 * then returns different numbers. The singleton index is lifted for the call (as in gallery.e2e-spec.ts)
 * and put back, and the rows are removed, even when `fn` throws.
 */
export async function withForeignProperty<T>(fd: FrontDesk, fn: (foreignPropertyId: string) => Promise<T>): Promise<T> {
  // PropertyContext takes the first row without ORDER BY: cache the real id before a second row exists.
  await fd.app.get(PropertyContext).id();
  await fd.sql(`DROP INDEX property_singleton`);
  let other: string | undefined;
  try {
    [{ id: other }] = await fd.sql<{ id: string }>(`INSERT INTO property (name) VALUES ('Drugi objekat') RETURNING id`);
    await insertForeignData(fd, other);
    return await fn(other);
  } finally {
    try {
      if (other) await removeForeignData(fd, other);
    } finally {
      await fd.sql(`CREATE UNIQUE INDEX IF NOT EXISTS property_singleton ON property ((true))`);
    }
  }
}

async function insertForeignData(fd: FrontDesk, p: string): Promise<void> {
  const one = async (text: string, params: unknown[]) => (await fd.sql<{ id: string }>(text, params))[0].id;
  const guest = await one(`INSERT INTO guest (property_id, first_name, last_name) VALUES ($1, 'Tuđ', 'Gost') RETURNING id`, [p]);
  const plan = await one(`INSERT INTO rate_plan (property_id, code, name) VALUES ($1, 'BAR', '{"sr":"Tuđ"}') RETURNING id`, [p]);
  const type = await one(`INSERT INTO unit_type (property_id, code, name, capacity) VALUES ($1, 'T', '{"sr":"Tuđ tip"}', 2) RETURNING id`, [p]);
  const unit = await one(`INSERT INTO unit (property_id, name, unit_type_id) VALUES ($1, 'Tuđa jedinica', $2) RETURNING id`, [p, type]);
  const reservation = await one(
    `INSERT INTO reservation (property_id, number, source, holder_guest_id, status)
     VALUES ($1, 'R-2026-999999', 'front_desk', $2, 'confirmed') RETURNING id`,
    [p, guest],
  );
  const stay = await one(
    `INSERT INTO stay (property_id, reservation_id, unit_type_id, unit_id, arrival, departure, adults, children, rate_plan_id, status)
     VALUES ($1, $2, $3, $4, '2026-11-02', '2026-11-04', 4, 2, $5, 'in_house') RETURNING id`,
    [p, reservation, type, unit, plan],
  );
  // A stay without a unit, announced, of the foreign type: the only row that reaches the "Bez jedinice"
  // branch through the `nights` CTE, so a lost s.property_id there shows in our units(). The ledger
  // below counts it in `sold` (the ledger counts every live stay), hence 4 and not 3.
  await fd.sql(
    `INSERT INTO stay (property_id, reservation_id, unit_type_id, unit_id, arrival, departure, adults, children, rate_plan_id, status)
     VALUES ($1, $2, $3, NULL, '2026-11-02', '2026-11-04', 1, 0, $4, 'expected')`,
    [p, reservation, type, plan],
  );
  const folio = await one(`INSERT INTO folio (property_id, stay_id, reservation_id) VALUES ($1, $2, $3) RETURNING id`, [p, stay, reservation]);
  await fd.sql(
    `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, vat_rate_bp, business_date, night, source_type)
     VALUES ($1, $2, 'accommodation', 'Smeštaj', 9999999, 2000, '2026-11-02', '2026-11-02', 'night_audit'),
            ($1, $2, 'tourist_tax', 'Taksa', 7777777, NULL, '2026-11-03', NULL, 'manual')`,
    [p, folio],
  );
  await fd.sql(
    `INSERT INTO inventory_day (property_id, scope_kind, scope_id, day, total, sold, blocked)
     VALUES ($1, 'unit_type', $2, '2026-11-02', 5, 4, 1), ($1, 'unit_type', $2, '2026-11-03', 5, 4, 1)`,
    [p, type],
  );
  await fd.sql(
    `INSERT INTO unit_block (property_id, unit_id, period, reason) VALUES ($1, $2, daterange('2026-11-02', '2026-11-04'), 'channel')`,
    [p, unit],
  );
  // The business days of the foreign property: a closed day on the SAME date as our first closed day (2026-11-02) with
  // the recognisable room revenue FOREIGN_DAY_REVENUE, and an open day on a different, later date (2026-11-20, past
  // every report range here, so a lost filter moves throughDay). Our open day is 2026-11-04 in the reports fixture.
  await fd.sql(
    `INSERT INTO business_day (property_id, day, status, opened_at, closed_at, close_mode, report) VALUES
       ($1, '2026-11-02', 'closed', now(), now(), 'manual', $2::jsonb)`,
    [
      p,
      JSON.stringify({
        day: '2026-11-02',
        mode: 'manual',
        arrivals: 0,
        departures: 0,
        inHouse: 0,
        postedNights: 0,
        noShows: [],
        roomRevenueMinor: FOREIGN_DAY_REVENUE,
        chargesByKindMinor: { accommodation: FOREIGN_DAY_REVENUE },
        paymentsByMethodMinor: { cash: FOREIGN_DAY_REVENUE },
      }),
    ],
  );
  await fd.sql(`INSERT INTO business_day (property_id, day, status) VALUES ($1, '2026-11-20', 'open')`, [p]);
  // Rewrite our own rows so their tuples sit after the foreign ones: a query that lost its property_id filter and
  // reads rows[0] without ORDER BY would otherwise still meet our row first and the mutation would go unseen.
  await fd.sql(`UPDATE business_day SET opened_at = opened_at WHERE property_id <> $1`, [p]);
}

/** The room revenue of the foreign property's closed day; no real report of the fixtures has this amount. */
export const FOREIGN_DAY_REVENUE = 8_888_888;

async function removeForeignData(fd: FrontDesk, p: string): Promise<void> {
  // folio_line is append-only (trigger); the rows of the foreign property are test data.
  await fd.sql(`ALTER TABLE folio_line DISABLE TRIGGER folio_line_append_only`);
  try {
    await fd.sql(`DELETE FROM folio_line WHERE property_id = $1`, [p]);
  } finally {
    await fd.sql(`ALTER TABLE folio_line ENABLE TRIGGER folio_line_append_only`);
  }
  for (const table of ['business_day', 'folio', 'stay', 'reservation', 'guest', 'unit_block', 'inventory_day', 'unit', 'unit_type', 'rate_plan']) {
    await fd.sql(`DELETE FROM ${table} WHERE property_id = $1`, [p]);
  }
  await fd.sql(`DELETE FROM property WHERE id = $1`, [p]);
}
