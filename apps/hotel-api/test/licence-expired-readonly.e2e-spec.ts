import request from 'supertest';
import { LicenceService } from '../src/licensing/licence.service';
import { SAFE_MODE_ALLOWED } from '../src/licensing/safe-mode';
import { changedTables, fingerprint } from './db-fingerprint';
import { DAY_MS, DEFAULT_HOLDER, startFrontDesk, type FrontDesk } from './front-desk';
import { discoverRoutes, type RouteInfo } from './routes';

// After the licence expired, every read must be a read. licence-states.e2e-spec.ts proves which routes the guard
// lets through; reports.e2e-spec.ts has a "read writes nothing" test, but on a new installation, in the VALID state,
// over three tables. This spec runs on a house with data (a guest in the house, a payment, a receipt, a closed day,
// a cleaner with a task, a POS till, an iCal feed) and compares EVERY table (row count and a hash of the rows, so an
// UPDATE shows too) before and after a whole round of reads, in both expiry modes.
//
// What the code does (found while writing this, not invented here): an expired licence is refused with 403 and a code,
// safe_mode_blocked or expired_hard_lock, never 402. The reports, the calendar, the folio and its documents, the closed
// days and the lists stay readable in safe_mode (SAFE_MODE_ALLOWED); in hard_lock every licensed route, reading too,
// is expired_hard_lock.

jest.setTimeout(300_000);

const ALL_MODULES = [
  'hotel.core',
  'hotel.folio',
  'hotel.housekeeping',
  'hotel.maintenance',
  'hotel.b2b',
  'hotel.pos_link',
  'hotel.channels',
  'hotel.booking_engine',
  'hotel.website',
  'hotel.guest_portal',
  'hotel.card_payments',
  'hotel.eturista',
];
const SITE_SEEDING_READS = ['GET /site', 'GET /site/preview-package'];
// The e-Turista export is a read that is audited by design (who took the guests' data out, docs/contracts/eturista.md):
// it writes one audit_log row and nothing else, pinned by its own test below.
const AUDITED_READS = ['GET /eturista/export'];
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';
const URL_FEED = 'https://cal.example.test/ical/readonly-spec-token.ics';
const LICENCE_CODES = new Set(['not_activated', 'invalid_license', 'module_not_licensed', 'safe_mode_blocked', 'expired_hard_lock', 'licence_suspended', 'licence_revoked', 'route_not_classified']);
const concretePath = (path: string) => path.replace(/:day\b/, '2026-11-02').replace(/:[A-Za-z0-9]+/g, ZERO_UUID);

interface House {
  stayId: string;
  reservationId: string;
  version: number;
  typeId: string;
  planId: string;
  unitIds: string[];
  docId: string | null;
  cleanerToken: string;
}

describe('an expired licence: reads write nothing (e2e)', () => {
  let fd: FrontDesk;
  let served: Array<RouteInfo & { key: string }>;

  beforeAll(async () => {
    fd = await startFrontDesk();
    served = discoverRoutes(fd.app).map((r) => ({ ...r, key: `${r.method} ${r.path}` }));
  });
  afterAll(() => fd.close());

  /** A write of the setup must work, or the test would run on an empty house and prove nothing. */
  const must = (what: string, res: { status: number; body: unknown }, ...statuses: number[]) => {
    if (!statuses.includes(res.status)) throw new Error(`setup ${what}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  };

  async function house(expiry_mode: 'safe_mode' | 'hard_lock'): Promise<House> {
    await fd.reset({ modules: ALL_MODULES, limits: { rooms: 30, users: 10 }, expiry_mode });
    const { typeId, planId, unitIds } = await fd.pricedType('DBL', 4);
    const guest = await fd.inHouse({ typeId, planId, unitId: unitIds[0] }, '2026-11-02', '2026-11-04');
    must('payment', await fd.post(`/stays/${guest.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: 'ro-pay-00001' }), 201);
    // A receipt may need a settled folio; if it is refused the document reads below are left out, not failed.
    const doc = await fd.post(`/stays/${guest.stayId}/folio/documents`, { kind: 'receipt', key: 'ro-doc-00001' });
    must('vat rates', await fd.put('/settings/business', { vatRatesBp: [1000, 2000] }), 200);
    must('pos device', await fd.post('/pos/devices', { name: 'Restoran' }, fd.manager), 201);
    const cleaner = must('cleaner', await fd.post('/cleaners', { name: 'Ana' }, fd.manager), 201);
    const task = must('task', await fd.post('/housekeeping/tasks', { unitId: unitIds[1], note: 'Zameniti zavesu' }, fd.manager), 201);
    must('assign', await fd.post(`/housekeeping/tasks/${task.id}/assign`, { cleanerId: cleaner.id }, fd.manager), 200);
    must('ical feed', await fd.post('/ical/feeds', { unitId: unitIds[3], direction: 'import', channel: 'airbnb', url: URL_FEED }, fd.manager), 201);
    must('close day', await fd.post('/business-day/close', { day: '2026-11-02' }), 200);
    return { ...guest, typeId, planId, unitIds, docId: doc.status === 201 ? (doc.body.id as string) : null, cleanerToken: cleaner.token as string };
  }

  async function expire(): Promise<void> {
    fd.shiftLicence(400 * DAY_MS);
    expect((await fd.get('/licence')).body.state).toBe('EXPIRED');
    // The licence memory is written after an evaluation; let it land so it is not part of what the reads change.
    await fd.app.get(LicenceService).idle();
  }

  /** The reads a hotel does after expiry, with the ids of the house. `strict`: must be 200 in safe_mode. */
  function reads(h: House): Array<{ url: string; strict: boolean; anon?: boolean }> {
    const range = 'from=2026-11-02&to=2026-11-05';
    const urls: Array<{ url: string; strict: boolean; anon?: boolean }> = [
      ...['occupancy?from=2026-11-02&to=2026-11-06', `revenue?${range}`, `tourist-tax?${range}`, `daily?${range}`].flatMap((r) => [
        { url: `/reports/${r}`, strict: true },
        { url: `/reports/${r}&format=csv`, strict: true },
      ]),
      { url: '/business-day', strict: true },
      { url: '/business-days?from=2026-11-01&to=2026-11-04', strict: true },
      { url: '/business-days/2026-11-02', strict: true },
      { url: '/calendar?from=2026-10-30&to=2026-11-05', strict: true },
      { url: `/stays/${h.stayId}/folio`, strict: true },
      { url: `/stays/${h.stayId}/folio/documents`, strict: true },
      { url: `/stays/${h.stayId}/check-out-preview`, strict: true },
      { url: `/reservations/${h.reservationId}`, strict: true },
      { url: '/guests', strict: true },
      { url: '/units', strict: true },
      { url: '/rate-plans', strict: true },
      { url: '/cleaners', strict: true },
      { url: '/pos/devices', strict: true },
      { url: `/public/cleaning/${h.cleanerToken}`, strict: true, anon: true },
      { url: '/reservations', strict: false },
      { url: '/housekeeping/board', strict: false },
      { url: '/ical/feeds', strict: false },
      { url: '/ical/conflicts', strict: false },
      { url: '/settings/business', strict: false },
      { url: '/legal-profile', strict: false },
      { url: '/maintenance/issues', strict: false },
      { url: '/companies', strict: false },
      { url: '/booking-requests', strict: false },
      { url: '/hub/status', strict: false },
      { url: `/reservations/${h.reservationId}/messages`, strict: false },
      { url: `/reservations/${h.reservationId}/ips-qr`, strict: false },
      { url: `/reservations/${h.reservationId}/online-checkin`, strict: false },
      { url: `/reservations/${h.reservationId}/card-links`, strict: false },
    ];
    if (h.docId) urls.push({ url: `/folio-documents/${h.docId}`, strict: true }, { url: `/documents/${h.docId}/sef`, strict: false });
    return urls;
  }

  const get = (url: string, anon = false) => (anon ? request(fd.app.getHttpServer()).get(url) : fd.get(url, fd.owner));
  const quoteBody = (h: House) => ({
    source: 'front_desk',
    holder: DEFAULT_HOLDER,
    stays: [{ unitTypeId: h.typeId, arrival: '2026-11-10', departure: '2026-11-11', adults: 2, children: 0, ratePlanId: h.planId }],
  });
  const refused = (res: { status: number; body?: { code?: string } }) => res.status === 403 && LICENCE_CODES.has(res.body?.code ?? '');

  // Mutations: a read route that creates a row (a business day opened by a GET, a view counter, an audit line), updates
  // one (a "last seen" stamp on a token), or a report that saves what it computed; a quote that books.
  it('safe_mode: the reports, calendar, folio, closed days, lists and the cleaner link answer and change no table', async () => {
    const h = await house('safe_mode');
    await expire();
    const before = await fingerprint(fd);
    expect(Object.keys(before).length).toBeGreaterThan(30); // not vacuous: the whole schema was read
    expect(before.payment).toMatch(/^1 rows/);
    expect(before.business_day).toMatch(/^[1-9]\d* rows/);

    const wrong: string[] = [];
    for (const { url, strict, anon } of reads(h)) {
      const res = await get(url, anon);
      const ok = strict ? res.status === 200 : res.status < 500 && !refused(res);
      if (!ok) wrong.push(`${url}: ${res.status} ${res.body?.code ?? ''}`);
    }
    expect(wrong).toEqual([]);

    // A quote is a POST but a read: it must work after expiry and book nothing.
    const quote = await fd.post('/reservations/quote', quoteBody(h));
    expect([quote.status, quote.body.code]).toEqual([200, undefined]);

    // Every GET the app serves, with zero ids: the licence refuses what it must and nothing writes.
    // Without the two site reads that seed the default site on first use: they are the finding of the next test, which
    // pins what they do; leaving them here would make this one red for a reason it is not about.
    const gets = served.filter((r) => r.method === 'GET' && !SITE_SEEDING_READS.includes(r.key) && !AUDITED_READS.includes(r.key));
    // 50 GET routes are served once the two seeding reads are left out; a floor, so a sweep that silently shrinks fails.
    expect(gets.length).toBeGreaterThanOrEqual(50);
    const sweep: string[] = [];
    for (const r of gets) {
      const res = await get(concretePath(r.path));
      const allowed = r.unlicensed || SAFE_MODE_ALLOWED.has(r.action ?? '');
      const ok = res.status < 500 && (allowed ? !refused(res) : res.status === 403 && res.body.code === 'safe_mode_blocked');
      if (!ok) sweep.push(`${r.key}: ${res.status} ${res.body?.code ?? ''}`);
    }
    expect(sweep).toEqual([]);

    await fd.app.get(LicenceService).idle();
    expect(changedTables(before, await fingerprint(fd))).toEqual([]);
  });

  // NALAZ: GET piše u safe_mode. GET /site and GET /site/preview-package run SiteContentService.ensure(), which inserts
  // the settings row, the home page and its default blocks the first time anyone reads the site (site-content.service.ts,
  // get() and buildPackage()). The licence lets them through after expiry (site.view is in SAFE_MODE_ALLOWED), so on an
  // installation whose site was never opened, the first read after expiry writes. Not hidden by skipping the tables: the
  // behaviour is pinned here, and the owner decides whether a read should seed (or the site be seeded at set-up).
  it.each(SITE_SEEDING_READS)('NALAZ: %s writes the default site on its first read after expiry, and the second read writes nothing', async (route) => {
    await house('safe_mode');
    await expire();
    const url = route.replace('GET ', '');
    const before = await fingerprint(fd);
    expect(before.site_settings).toMatch(/^0 rows/); // nobody has opened the site yet
    expect((await get(url)).status).toBe(200);
    await fd.app.get(LicenceService).idle();
    const afterFirst = await fingerprint(fd);
    expect(changedTables(before, afterFirst)).toEqual(['site_block', 'site_page', 'site_settings']);
    expect((await get(url)).status).toBe(200);
    expect(changedTables(afterFirst, await fingerprint(fd))).toEqual([]);
  });

  // The control that makes the test above mean something: the same fingerprint does see a write, and a payment (the
  // one thing the guest in the house still does after expiry, SAFE_MODE_ALLOWED folio.pay) is such a write.
  it('positive control: a payment after expiry (allowed in safe_mode) changes the fingerprint, in the payment table and not in the guest table', async () => {
    const h = await house('safe_mode');
    await expire();
    const before = await fingerprint(fd);
    const paid = await fd.post(`/stays/${h.stayId}/folio/payments`, { method: 'cash', amountMinor: 100_000, key: 'ro-pay-00002' });
    expect(paid.status).toBe(201);
    const changed = changedTables(before, await fingerprint(fd));
    expect(changed).toContain('payment');
    expect(changed).not.toContain('guest');
  });

  // Mutation: write anything else in EturistaService.export (or drop its audit) and the list of changed tables fails.
  it('safe_mode: the e-Turista export answers and writes exactly one audit_log row', async () => {
    await house('safe_mode');
    await expire();
    const before = await fingerprint(fd);
    const res = await get('/eturista/export?day=2026-11-02');
    expect(res.status).toBe(200);
    await fd.app.get(LicenceService).idle();
    expect(changedTables(before, await fingerprint(fd))).toEqual(['audit_log']);
    expect(await fd.sql(`SELECT action FROM audit_log WHERE action = 'eturista.export'`)).toEqual([{ action: 'eturista.export' }]);
  });

  // Mutations: the guard letting a licensed GET through in hard_lock (a report or the quote answers 200); a read that
  // writes before the guard (a view counter in a middleware).
  it('hard_lock: every licensed read, JSON and CSV, and the quote are expired_hard_lock, and no table changes', async () => {
    const h = await house('hard_lock');
    await expire();
    const before = await fingerprint(fd);

    const wrong: string[] = [];
    for (const { url, anon } of reads(h)) {
      const res = await get(url, anon);
      if (!(res.status === 403 && res.body?.code === 'expired_hard_lock')) wrong.push(`${url}: ${res.status} ${res.body?.code ?? ''}`);
    }
    expect(wrong).toEqual([]);
    const quote = await fd.post('/reservations/quote', quoteBody(h));
    expect([quote.status, quote.body.code]).toEqual([403, 'expired_hard_lock']);

    const sweep: string[] = [];
    for (const r of served.filter((s) => s.method === 'GET')) {
      const res = await get(concretePath(r.path));
      const ok = res.status < 500 && (r.unlicensed ? !refused(res) : res.status === 403 && res.body.code === 'expired_hard_lock');
      if (!ok) sweep.push(`${r.key}: ${res.status} ${res.body?.code ?? ''}`);
    }
    expect(sweep).toEqual([]);

    await fd.app.get(LicenceService).idle();
    expect(changedTables(before, await fingerprint(fd))).toEqual([]);
  });
});
