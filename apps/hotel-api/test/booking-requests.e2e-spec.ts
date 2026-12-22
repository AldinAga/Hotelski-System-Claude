import { randomUUID } from 'node:crypto';
import type { RequestNew } from '@hotel/hub-protocol';
import { BookingRequestDeadlines } from '../src/booking-requests/booking-request-deadlines';
import { WidgetSettingsService } from '../src/booking-requests/widget-settings.service';
import { DB, type Db } from '../src/db/tokens';
import { HubInboundRegistry } from '../src/hub-link/hub-inbound.registry';
import { DAY_MS, NOW, startFrontDesk, type FrontDesk } from './front-desk';

const HOUR_MS = 3_600_000;
const MODULES = ['hotel.core', 'hotel.folio', 'hotel.booking_engine'];
const GUEST = { firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com', language: 'en' };

describe('booking requests (e2e)', () => {
  let fd: FrontDesk;
  let db: Db;
  let propertyId: string;
  let typeId: string;
  let planId: string;

  beforeAll(async () => {
    // Two racing confirms hold at most four connections (each its request row plus book()): the default pool of 10 is enough.
    fd = await startFrontDesk();
    db = fd.app.get(DB);
  });
  afterAll(async () => {
    await fd?.close();
  });

  beforeEach(async () => {
    await fd.reset({ modules: MODULES });
    propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
    const t = await fd.pricedType('DBL', 2);
    typeId = t.typeId;
    planId = t.planId;
  });

  /** Hands a request.new to the installation's own handler, as the hub link does (in its own transaction). */
  async function receive(payload: Partial<RequestNew['payload']> = {}, messageId = randomUUID()): Promise<string> {
    const requestId = payload.requestId ?? randomUUID();
    const msg: RequestNew = {
      id: messageId,
      type: 'request.new',
      at: NOW.toISOString(),
      payload: {
        requestId,
        source: 'website',
        guest: GUEST,
        unitTypeId: typeId,
        arrival: '2026-11-10',
        departure: '2026-11-12',
        adults: 2,
        children: 0,
        note: 'Kasni dolazak',
        quotedTotalMinor: 2_000_000,
        receivedAt: NOW.toISOString(),
        ...payload,
      },
    };
    const handler = fd.app.get(HubInboundRegistry).get('request.new');
    if (!handler) throw new Error('no request.new handler is registered');
    await db.transaction((tx) => handler(tx, propertyId, msg));
    return requestId;
  }

  /** The booking_request id of a hub request. */
  const idOf = async (requestId: string) =>
    (await fd.sql<{ id: string }>(`SELECT id FROM booking_request WHERE hub_request_id = $1`, [requestId]))[0].id;
  const rowOf = async (id: string) =>
    (await fd.sql<{ status: string; reservation_id: string | null; reminded_at: Date | null; guarantee: string | null }>(
      `SELECT status, reservation_id, reminded_at, guarantee FROM booking_request WHERE id = $1`,
      [id],
    ))[0];
  const confirm = (id: string, body: object = {}, cookie = fd.receptionist) =>
    fd.post(`/booking-requests/${id}/confirm`, { key: `k-${randomUUID()}`, guarantee: 'pay_at_hotel', ratePlanId: planId, ...body }, cookie);
  const outcomes = () =>
    fd.sql<{ payload: { requestId: string; status: string; reservationNumber?: string } }>(
      `SELECT payload FROM hub_outbox WHERE type = 'request.outcome' ORDER BY created_at`,
    );
  const mails = (template: string) =>
    fd.sql<{ recipient: string; payload: { message: string | null; language: string } }>(
      `SELECT recipient, payload FROM outbox_message WHERE template = $1`,
      [template],
    );
  const tick = (at: Date) => fd.app.get(BookingRequestDeadlines).tick(at);
  /**
   * What a confirm leaves when book() (its own transaction) committed and the request's transaction then
   * failed: a reservation channel=hub, external id = the hub request id, and the request still new.
   */
  async function bookedOutside(requestId: string): Promise<string> {
    const res = await fd.post('/reservations', {
      source: 'website',
      channel: 'hub',
      externalId: requestId,
      guarantee: 'pay_at_hotel',
      holder: { firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com' },
      stays: [{ unitTypeId: typeId, arrival: '2026-11-10', departure: '2026-11-12', adults: 2, ratePlanId: planId }],
    });
    expect(res.status).toBe(201);
    return res.body.number as string;
  }

  describe('receiving', () => {
    it('the same request.new twice (two message ids, one request): one row', async () => {
      const requestId = await receive();
      await receive({ requestId });
      const rows = await fd.sql<{ status: string; unit_type_id: string; source: string; guest: object; language: string }>(
        `SELECT status, unit_type_id, source, guest, language FROM booking_request WHERE hub_request_id = $1`,
        [requestId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'new', unit_type_id: typeId, source: 'website', language: 'en' });
      expect(rows[0].guest).toMatchObject({ firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com' });
      const count = await fd.get('/booking-requests/count');
      expect([count.status, count.body]).toEqual([200, { new: 1 }]);
    });

    it('a unit type this installation does not have is kept without one, not refused (the hub would resend for ever)', async () => {
      const requestId = await receive({ unitTypeId: randomUUID() });
      const [row] = await fd.sql<{ unit_type_id: string | null }>(`SELECT unit_type_id FROM booking_request WHERE hub_request_id = $1`, [requestId]);
      expect(row.unit_type_id).toBeNull();
      const res = await fd.get('/booking-requests');
      expect(res.body.requests[0]).toMatchObject({ status: 'new', stillAvailable: false });
    });

    it('content the protocol allows but the table cannot hold is never thrown back at the hub', async () => {
      // A NUL character: Postgres text and jsonb refuse it, so it is dropped.
      const withNul = await receive({ guest: { ...GUEST, lastName: 'An\u0000ić' }, note: 'Kasni\u0000 dolazak' });
      const [row] = await fd.sql<{ guest: { lastName: string }; note: string }>(
        `SELECT guest, note FROM booking_request WHERE hub_request_id = $1`,
        [withNul],
      );
      expect([row.guest.lastName, row.note]).toEqual(['Anić', 'Kasni dolazak']);

      // More guests than one stay takes (and than an int column holds): declined at once, nothing stored.
      const tooMany = await receive({ adults: 3_000_000_000 });
      expect(await fd.sql(`SELECT 1 FROM booking_request WHERE hub_request_id = $1`, [tooMany])).toHaveLength(0);
      // A stay no reservation may have: declined too.
      const tooLong = await receive({ departure: '9999-12-31' });
      expect(await fd.sql(`SELECT 1 FROM booking_request WHERE hub_request_id = $1`, [tooLong])).toHaveLength(0);
      const sent = (await outcomes()).map((o) => o.payload);
      expect(sent).toHaveLength(2);
      expect(sent).toEqual(
        expect.arrayContaining([
          { requestId: tooMany, status: 'declined' },
          { requestId: tooLong, status: 'declined' },
        ]),
      );
    });

    it('the limits are those of a reservation: 50 guests and 365 nights are kept, 51 and 366 declined', async () => {
      const stored = async (requestId: string) =>
        (await fd.sql(`SELECT 1 FROM booking_request WHERE hub_request_id = $1`, [requestId])).length === 1;
      const kept = [await receive({ adults: 50, children: 50 }), await receive({ departure: '2027-11-10' })];
      const declined = [
        await receive({ adults: 51 }),
        await receive({ children: 51 }),
        await receive({ departure: '2027-11-11' }),
      ];
      expect(await Promise.all(kept.map(stored))).toEqual([true, true]);
      expect(await Promise.all(declined.map(stored))).toEqual([false, false, false]);
      expect((await outcomes()).map((o) => o.payload.requestId).sort()).toEqual([...declined].sort());
    });
  });

  describe('deciding', () => {
    it('confirm makes a reservation source=website, channel=hub, takes the inventory and tells the hub', async () => {
      const requestId = await receive();
      const id = await idOf(requestId);
      // Only a guarantee the settings offer is accepted (default: pay_at_hotel).
      const refused = await confirm(id, { guarantee: 'card_link' });
      expect([refused.status, refused.body.details?.field]).toEqual([422, 'guarantee']);

      const res = await confirm(id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id, status: 'confirmed', guarantee: 'pay_at_hotel' });
      const [r] = await fd.sql<{ id: string; number: string; source: string; channel: string; external_id: string; guarantee: string }>(
        `SELECT id, number, source, channel, external_id, guarantee FROM reservation`,
      );
      expect(r).toMatchObject({ source: 'website', channel: 'hub', external_id: requestId, guarantee: 'pay_at_hotel' });
      expect(await rowOf(id)).toMatchObject({ status: 'confirmed', reservation_id: r.id });
      const days = await fd.sql<{ day: string; sold: number }>(
        `SELECT day::text AS day, sold FROM inventory_day WHERE scope_id = $1 ORDER BY day`,
        [typeId],
      );
      expect(days).toEqual([
        { day: '2026-11-10', sold: 1 },
        { day: '2026-11-11', sold: 1 },
      ]);
      expect((await outcomes()).map((o) => o.payload)).toEqual([{ requestId, status: 'confirmed', reservationNumber: r.number }]);
    });

    it('confirm without a plan books on the online plan and says when its price is not the one the guest saw', async () => {
      // No online plan yet: the plan must be chosen, as before.
      const first = await idOf(await receive());
      const none = await confirm(first, { ratePlanId: undefined });
      expect([none.status, none.body.details?.field]).toEqual([422, 'ratePlanId']);
      expect((await fd.get('/booking-requests')).body.publicRatePlanId).toBeNull();

      const web = await fd.post('/rate-plans', { code: 'WEB', name: { sr: 'Online cena' } }, fd.manager);
      expect(web.status).toBe(201);
      const webId = web.body.id as string;
      const priced = await fd.put(`/rate-plans/${webId}/days`, {
        scope: { kind: 'unit_type', id: typeId },
        from: '2026-11-01',
        to: '2027-03-01',
        priceMinor: 1_200_000,
      });
      expect(priced.status).toBe(200);
      expect((await fd.put('/hub/online-plan', { ratePlanId: webId })).status).toBe(200);
      expect((await fd.get('/booking-requests')).body.publicRatePlanId).toBe(webId);

      // The guest saw 2 × 10 000 (quotedTotalMinor 2 000 000); the online plan now books 2 × 12 000. It still confirms.
      const res = await confirm(first, { ratePlanId: undefined });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'confirmed', quotedTotalMinor: 2_000_000, bookedTotalMinor: 2_400_000, priceDiffers: true });
      const [stay] = await fd.sql<{ rate_plan_id: string }>(
        `SELECT s.rate_plan_id FROM stay s JOIN booking_request br ON br.reservation_id = s.reservation_id WHERE br.id = $1`,
        [first],
      );
      expect(stay.rate_plan_id).toBe(webId);

      // A plan the front desk chooses wins; at the price the guest saw, nothing differs.
      const second = await idOf(await receive());
      const same = await confirm(second, { ratePlanId: planId });
      expect(same.status).toBe(200);
      expect(same.body).toMatchObject({ quotedTotalMinor: 2_000_000, bookedTotalMinor: 2_000_000, priceDiffers: false });

      // The list keeps the warning on the confirmed request.
      const all = (await fd.get('/booking-requests')).body.requests as Array<{ id: string; priceDiffers: boolean }>;
      expect(all.map((r) => [r.id, r.priceDiffers]).sort()).toEqual([[first, true], [second, false]].sort());

      // An inactive online plan counts as none.
      expect((await fd.patch(`/rate-plans/${webId}`, { active: false })).status).toBe(200);
      expect((await fd.get('/booking-requests')).body.publicRatePlanId).toBeNull();
      const third = await confirm(await idOf(await receive()), { ratePlanId: undefined });
      expect([third.status, third.body.details?.field]).toEqual([422, 'ratePlanId']);
    });

    it('a double confirm of one request (two keys at once): one reservation, the other 409 request_decided; the same key again is 200', async () => {
      const id = await idOf(await receive());
      const keys = [`k-${randomUUID()}`, `k-${randomUUID()}`];
      const results = await Promise.all(keys.map((key) => confirm(id, { key })));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.code).toBe('request_decided');
      expect(await fd.sql(`SELECT 1 FROM reservation`)).toHaveLength(1);

      // Sequentially too (no race), and a retry with the winning key answers with the decision.
      const again = await confirm(id);
      expect([again.status, again.body.code]).toEqual([409, 'request_decided']);
      const retry = await confirm(id, { key: keys[results.findIndex((r) => r.status === 200)] });
      expect([retry.status, retry.body.status]).toEqual([200, 'confirmed']);
      expect(await fd.sql(`SELECT 1 FROM reservation`)).toHaveLength(1);
      expect(await outcomes()).toHaveLength(1);
    });

    it('two requests for the last room: the list shows the second as gone, its confirm is 409 no_availability and it stays new', async () => {
      const single = await fd.pricedType('SGL', 1);
      const first = await idOf(await receive({ unitTypeId: single.typeId }));
      const second = await idOf(
        await receive({ unitTypeId: single.typeId, arrival: '2026-11-11', departure: '2026-11-13', receivedAt: new Date(NOW.getTime() + 60_000).toISOString() }),
      );
      const before = (await fd.get('/booking-requests')).body.requests as Array<{ id: string; stillAvailable: boolean }>;
      expect(before.map((r) => [r.id, r.stillAvailable])).toEqual([
        [first, true],
        [second, true],
      ]);

      expect((await confirm(first, { ratePlanId: single.planId })).status).toBe(200);
      const list = (await fd.get('/booking-requests?status=new')).body.requests as Array<{ id: string; stillAvailable: boolean }>;
      expect(list.map((r) => [r.id, r.stillAvailable])).toEqual([[second, false]]);

      const res = await confirm(second, { ratePlanId: single.planId });
      expect([res.status, res.body.code]).toEqual([409, 'no_availability']);
      expect(await rowOf(second)).toMatchObject({ status: 'new', reservation_id: null });
      expect(await fd.sql(`SELECT 1 FROM reservation`)).toHaveLength(1);
    });

    it('decline and offer-alternative write to the guest in their language and tell the hub', async () => {
      const declined = await receive();
      const offered = await receive({ guest: { ...GUEST, language: 'sr' } });
      const d = await fd.post(`/booking-requests/${await idOf(declined)}/decline`, { key: 'decline-key-1', reason: 'Popunjeni smo.' });
      expect([d.status, d.body.status]).toEqual([200, 'declined']);
      const o = await fd.post(`/booking-requests/${await idOf(offered)}/offer-alternative`, {
        key: 'offer-key-1',
        message: 'Imamo slobodnu sobu nedelju dana kasnije.',
        arrival: '2026-11-17',
        departure: '2026-11-19',
      });
      expect([o.status, o.body.status]).toEqual([200, 'offered_alternative']);

      const [decline] = await mails('booking_request_declined');
      expect(decline).toMatchObject({ recipient: 'ana@example.com', payload: { message: 'Popunjeni smo.', language: 'en' } });
      const [offer] = await mails('booking_request_alternative');
      expect(offer.payload.language).toBe('sr');
      expect(offer.payload.message).toContain('Imamo slobodnu sobu nedelju dana kasnije.');
      expect(offer.payload.message).toContain('17.11.2026');
      expect((await outcomes()).map((x) => [x.payload.requestId, x.payload.status])).toEqual([
        [declined, 'declined'],
        [offered, 'offered_alternative'],
      ]);
      expect(await fd.sql(`SELECT 1 FROM reservation`)).toHaveLength(0);
      // A decided request takes no other decision.
      const late = await confirm(await idOf(declined));
      expect([late.status, late.body.code]).toEqual([409, 'request_decided']);
    });

    it('a decline of a request whose confirm booked but failed afterwards closes it as confirmed, without a mail', async () => {
      const requestId = await receive();
      const id = await idOf(requestId);
      const number = await bookedOutside(requestId);
      const res = await fd.post(`/booking-requests/${id}/decline`, { key: 'decline-booked', reason: 'Nema mesta' });
      expect([res.status, res.body.status, res.body.reservationNumber]).toEqual([200, 'confirmed', number]);
      expect(await rowOf(id)).toMatchObject({ status: 'confirmed', guarantee: 'pay_at_hotel' });
      expect(await mails('booking_request_declined')).toHaveLength(0);
      expect((await outcomes()).map((o) => o.payload)).toEqual([{ requestId, status: 'confirmed', reservationNumber: number }]);
      // The same key again answers with what it decided.
      const again = await fd.post(`/booking-requests/${id}/decline`, { key: 'decline-booked', reason: 'Nema mesta' });
      expect([again.status, again.body.status]).toEqual([200, 'confirmed']);
    });
  });

  describe('deadlines', () => {
    it('a request whose confirm booked but failed afterwards is closed as confirmed, never expired', async () => {
      const requestId = await receive();
      const id = await idOf(requestId);
      const number = await bookedOutside(requestId);
      await tick(new Date(NOW.getTime() + 24 * HOUR_MS + 60_000));
      expect(await rowOf(id)).toMatchObject({ status: 'confirmed' });
      expect((await rowOf(id)).reservation_id).not.toBeNull();
      expect(await mails('booking_request_expired')).toHaveLength(0);
      expect((await outcomes()).map((o) => o.payload)).toEqual([{ requestId, status: 'confirmed', reservationNumber: number }]);
    });

    it('after 2 h the guest gets one "still working on it" message, and not a second one', async () => {
      const id = await idOf(await receive());
      await tick(new Date(NOW.getTime() + HOUR_MS));
      expect(await mails('booking_request_pending')).toHaveLength(0);

      await tick(new Date(NOW.getTime() + 2 * HOUR_MS + 60_000));
      await tick(new Date(NOW.getTime() + 3 * HOUR_MS));
      const sent = await mails('booking_request_pending');
      expect(sent).toHaveLength(1);
      expect(sent[0].recipient).toBe('ana@example.com');
      expect(await rowOf(id)).toMatchObject({ status: 'new' });
      expect((await rowOf(id)).reminded_at).not.toBeNull();
      // The list marks the request as late.
      await fd.travel(new Date(NOW.getTime() + 3 * HOUR_MS));
      const [view] = (await fd.get('/booking-requests')).body.requests;
      expect(view.waitingMinutes).toBe(180);
    });

    it('after 24 h the request expires: the guest is told and the outcome goes to the hub', async () => {
      const requestId = await receive();
      const id = await idOf(requestId);
      await tick(new Date(NOW.getTime() + 23 * HOUR_MS));
      expect(await rowOf(id)).toMatchObject({ status: 'new' });

      await tick(new Date(NOW.getTime() + 24 * HOUR_MS + 60_000));
      expect(await rowOf(id)).toMatchObject({ status: 'expired' });
      expect(await mails('booking_request_expired')).toHaveLength(1);
      expect((await outcomes()).map((o) => o.payload)).toEqual([{ requestId, status: 'expired' }]);

      await tick(new Date(NOW.getTime() + 25 * HOUR_MS));
      expect(await outcomes()).toHaveLength(1);
      await fd.travel(new Date(NOW.getTime() + 25 * HOUR_MS));
      const late = await confirm(id);
      expect([late.status, late.body.code]).toEqual([409, 'request_decided']);
    });
  });

  describe('licence and roles', () => {
    it('safe mode: the list is 200, confirm is 403 safe_mode_blocked, and requests are still received', async () => {
      fd.shiftLicence(400 * DAY_MS);
      const id = await idOf(await receive());
      expect((await fd.get('/booking-requests')).status).toBe(200);
      const res = await confirm(id);
      expect([res.status, res.body.code]).toEqual([403, 'safe_mode_blocked']);
      expect(await rowOf(id)).toMatchObject({ status: 'new' });
      // The online settings can be read after expiry (widget.view), not changed (widget.manage).
      expect((await fd.get('/settings/online', fd.manager)).status).toBe(200);
      expect((await fd.put('/settings/online', { requestReplyHours: 3 })).body.code).toBe('safe_mode_blocked');
    });

    it('without hotel.booking_engine: the routes are 403 module_not_licensed, receiving still writes the request', async () => {
      await fd.reset({ modules: ['hotel.core', 'hotel.folio'] });
      propertyId = (await fd.sql<{ id: string }>(`SELECT id FROM property`))[0].id;
      const t = await fd.pricedType('DBL', 1);
      typeId = t.typeId;
      planId = t.planId;
      const id = await idOf(await receive());
      const answers = [
        await fd.get('/booking-requests'),
        await confirm(id),
        await fd.post(`/booking-requests/${id}/decline`, { key: 'decline-key-2', reason: 'x' }),
        await fd.get('/settings/online', fd.manager),
        await fd.put('/settings/online', { requestReplyHours: 3 }),
      ];
      expect(answers.map((r) => [r.status, r.body.code])).toEqual(Array(5).fill([403, 'module_not_licensed']));
      expect(await rowOf(id)).toMatchObject({ status: 'new' });
    });

    it('housekeeping neither sees nor decides requests; the receptionist does', async () => {
      const id = await idOf(await receive());
      const list = await fd.get('/booking-requests', fd.housekeeping);
      expect([list.status, list.body.code]).toEqual([403, 'forbidden_role']);
      const denied = await confirm(id, {}, fd.housekeeping);
      expect([denied.status, denied.body.code]).toEqual([403, 'forbidden_role']);
      expect(await rowOf(id)).toMatchObject({ status: 'new' });
      expect(await fd.sql(`SELECT 1 FROM reservation`)).toHaveLength(0);

      expect((await fd.get('/booking-requests')).status).toBe(200);
      expect((await confirm(id)).status).toBe(200);
    });
  });

  describe('online settings and settings.public', () => {
    it('owner and manager set the options; the key is made by the installation and can be rotated', async () => {
      expect((await fd.put('/settings/online', { requestReplyHours: 3 }, fd.receptionist)).body.code).toBe('forbidden_role');
      const bad = await fd.put('/settings/online', { allowedOrigins: ['http://hotel.example.com'] });
      expect([bad.status, bad.body.details?.field]).toEqual([422, 'allowedOrigins']);
      const hours = await fd.put('/settings/online', { requestReplyHours: 30, requestExpireHours: 24 });
      expect([hours.status, hours.body.details?.field]).toEqual([422, 'requestExpireHours']);

      const res = await fd.put('/settings/online', {
        guaranteeOptions: ['pay_at_hotel', 'bank_transfer'],
        requestReplyHours: 3,
        requestExpireHours: 48,
        allowedOrigins: ['https://hotel.example.com'],
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        guaranteeOptions: ['pay_at_hotel', 'bank_transfer'],
        requestReplyHours: 3,
        requestExpireHours: 48,
        allowedOrigins: ['https://hotel.example.com'],
      });
      const key = res.body.publicKey as string;
      expect(key).toMatch(/^[A-Za-z0-9_-]{32}$/);
      const rotated = await fd.post('/settings/online/rotate-key', {}, fd.owner);
      expect(rotated.status).toBe(201);
      expect(rotated.body.publicKey).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(rotated.body.publicKey).not.toBe(key);

      // The receptionist reads the guarantees the confirm offers through the list.
      expect((await fd.get('/booking-requests')).body).toMatchObject({ guaranteeOptions: ['pay_at_hotel', 'bank_transfer'], replyHours: 3 });
    });

    it('tick sends settings.public once per change, and only when paired and with a key', async () => {
      const widget = fd.app.get(WidgetSettingsService);
      const sent = () => fd.sql<{ payload: Record<string, unknown> }>(`SELECT payload FROM hub_outbox WHERE type = 'settings.public' ORDER BY created_at`);
      await fd.put('/settings/online', { allowedOrigins: ['https://hotel.example.com'] });
      await widget.tick();
      expect(await sent()).toHaveLength(0); // not paired yet

      await fd.sql(
        `INSERT INTO hub_link (property_id, hub_url, public_base_url, credential_enc, tenant_slug)
         VALUES ($1, 'http://hub.example.test', 'http://hub-web.example.test', 'sealed', 'demo-hotel')`,
        [propertyId],
      );
      await widget.tick();
      await widget.tick();
      const once = await sent();
      expect(once).toHaveLength(1);
      expect(once[0].payload).toMatchObject({
        allowedOrigins: ['https://hotel.example.com'],
        requestReplyHours: 2,
        maxGuests: 3,
        domain: null,
        unitTypes: [{ id: typeId, name: { sr: 'Tip DBL' }, capacity: 3 }],
      });
      // The hub names the hotel on the booking page and in the guest's mail.
      const [property] = await fd.sql<{ name: string }>(`SELECT name FROM property WHERE id = $1`, [propertyId]);
      expect(once[0].payload.propertyName).toBe(property.name);

      // A new unit type is a change the tick finds by itself.
      await fd.pricedType('APT', 1);
      await widget.tick();
      expect(await sent()).toHaveLength(2);
    });
  });
});
