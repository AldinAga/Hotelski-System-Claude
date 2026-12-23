import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type INestApplication, Logger } from '@nestjs/common';
import type { CardLinkCancel, CardLinkCreate } from '@hotel/hub-protocol';
import request from 'supertest';
import { DB, type Db } from '../src/db/tokens';
import { LICENCE_CACHE_MS, TenantLicenceService } from '../src/licensing/tenant-licence.service';
import { MockPaymentProvider } from '../src/payments/mock-payment.provider';
import { PaymentsService } from '../src/payments/payments.service';
import { SyncHandlers } from '../src/sync/handlers';
import { createTestApp } from './app';
import type { TestDb } from './db';
import { type FakeCentralAdmin, HUB_TOKEN, startFakeCentralAdmin } from './fake-central-admin';

// Card payments at the HTTP boundary: the guest's page by token, the provider's
// signed callback with the raw body, and what the installation hears
// (payment.result rows in delivery).

const SECRET = 'm'.repeat(48);
const AMOUNT = 1_250_000;

describe('card payments (e2e)', () => {
  let app: INestApplication;
  let testDb: TestDb;
  let db: Db;
  let fake: FakeCentralAdmin;
  const mock = new MockPaymentProvider(SECRET);
  const server = () => app.getHttpServer();

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    process.env.HUB_CENTRAL_ADMIN_URL = fake.url;
    process.env.HUB_CENTRAL_ADMIN_TOKEN = HUB_TOKEN;
    // The signed licence check verifies against this key set.
    process.env.HUB_ROOT_KEYSET = JSON.stringify(fake.rootKeySet);
    process.env.HUB_PAYMENT_PROVIDER = 'mock';
    process.env.HUB_PAYMENT_MOCK_SECRET = SECRET;
    process.env.HUB_PUBLIC_URL = 'http://hub.test';
    const t = await createTestApp();
    app = t.app;
    testDb = t.testDb!;
    db = app.get(DB);
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    for (const k of ['HUB_CENTRAL_ADMIN_URL', 'HUB_CENTRAL_ADMIN_TOKEN', 'HUB_ROOT_KEYSET', 'HUB_PAYMENT_PROVIDER', 'HUB_PAYMENT_MOCK_SECRET', 'HUB_PUBLIC_URL']) delete process.env[k];
  });

  beforeEach(() => testDb.truncate());

  const q = async <T>(text: string, params: unknown[] = []) => (await testDb.pool.query(text, params)).rows as T[];

  /** A tenant whose Admin Panel answer has `modules`. */
  async function tenant(slug: string, modules = ['hotel.core', 'hotel.card_payments']): Promise<string> {
    const clientId = randomUUID();
    fake.setAnswer(clientId, { status: 'active', subscriptionStatus: 'active', modules, limits: {} });
    const [row] = await q<{ id: string }>('INSERT INTO tenant (client_id, slug) VALUES ($1, $2) RETURNING id', [clientId, slug]);
    return row.id;
  }

  /** card_link.create through the hub's own handler, as the channel calls it. Returns the guest's token and the provider ref. */
  async function link(tenantId: string, patch: Partial<CardLinkCreate['payload']> = {}): Promise<{ token: string; ref: string; linkId: string }> {
    const token = randomBytes(32).toString('base64url');
    const linkId = patch.linkId ?? randomUUID();
    const msg: CardLinkCreate = {
      id: randomUUID(),
      type: 'card_link.create',
      at: new Date().toISOString(),
      payload: {
        linkId,
        tokenHash: createHash('sha256').update(token).digest('hex'),
        reservationNumber: 'R-2026-000123',
        amountMinor: AMOUNT,
        currency: 'RSD',
        expiresAt: new Date(Date.now() + 48 * 3_600_000).toISOString(),
        language: 'sr',
        ...patch,
      },
    };
    await db.transaction((tx) => app.get(SyncHandlers).get('card_link.create')!(tx, tenantId, msg));
    const [row] = await q<{ id: string }>('SELECT id FROM payment_link WHERE tenant_id = $1 AND link_id = $2', [tenantId, linkId]);
    return { token, ref: row?.id, linkId };
  }

  // A string, never the Buffer: superagent JSON-serializes a Buffer under application/json, so the signed bytes would not arrive.
  const callback = (headers: Record<string, string>, rawBody: Buffer) =>
    request(server()).post('/v1/payments/callback/mock').set(headers).send(rawBody.toString('utf8'));
  const paid = (ref: string, amountMinor = AMOUNT, providerRef = 'mock-ok') => mock.signedCallback({ ref, status: 'paid', amountMinor, providerRef });
  const statusOf = async (ref: string) => (await q<{ status: string }>('SELECT status FROM payment_link WHERE id = $1', [ref]))[0].status;
  const results = () =>
    q<{ tenant_id: string; payload: { payload: { linkId: string; status: string; amountMinor: number; providerRef: string | null } } }>(
      `SELECT tenant_id, payload FROM delivery WHERE type = 'payment.result' ORDER BY created_at`,
    );

  describe('the callback', () => {
    it('a correct signature pays the link and tells the installation once', async () => {
      const t = await tenant('hotel-a');
      const { ref, linkId } = await link(t);
      const cb = paid(ref);
      await callback(cb.headers, cb.rawBody).expect(200);
      expect(await statusOf(ref)).toBe('paid');
      const sent = await results();
      expect(sent.map((r) => [r.tenant_id, r.payload.payload])).toEqual([[t, { linkId, status: 'paid', amountMinor: AMOUNT, providerRef: 'mock-ok', at: expect.any(String) }]]);
    });

    it.each([
      ['expired', 200, 403, 'module_not_licensed'],
      ['suspended', 404, 404, 'not_found'],
    ])('money already taken is recorded for a tenant whose licence is %s, though paying is closed', async (status, pageStatus, startStatus, startCode) => {
      const t = await tenant('hotel-a');
      const [{ client_id }] = await q<{ client_id: string }>('SELECT client_id FROM tenant WHERE id = $1', [t]);
      const { token, ref } = await link(t);
      const licence = app.get(TenantLicenceService);
      // The tenant was active first (the page is served and the hub holds that answer): an expiry keeps what the licence had.
      const page = await request(server()).get(`/v1/payments/links/${token}`).expect(200);
      expect(page.body.licence).toBeUndefined();
      fake.setAnswer(client_id, { status, modules: [], limits: {}, currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' });
      // A later signed time than the active answer.
      await new Promise((r) => setTimeout(r, 5));
      licence.now = () => Date.now() + LICENCE_CACHE_MS + 1_000;
      try {
        // The licence really is closed: after an expiry the page still reads (and says so), after a suspension it is gone ...
        const closed = await request(server()).get(`/v1/payments/links/${token}`).expect(pageStatus);
        if (status === 'expired') expect(closed.body.licence).toBe('expired');
        // ... paying is closed either way, an expiry saying why ...
        const start = await request(server()).post(`/v1/payments/links/${token}/start`).expect(startStatus);
        expect(start.body.code).toBe(startCode);
        // ... and the provider's callback is applied all the same.
        const cb = paid(ref);
        await callback(cb.headers, cb.rawBody).expect(200);
        expect(await statusOf(ref)).toBe('paid');
        expect(await results()).toHaveLength(1);
      } finally {
        licence.now = Date.now;
      }
    });

    it('pogrešan potpis: 400 and the link stays pending, no result', async () => {
      const { ref } = await link(await tenant('hotel-a'));
      const cb = paid(ref);
      const forged = new MockPaymentProvider('x'.repeat(48)).signedCallback({ ref, status: 'paid', amountMinor: AMOUNT, providerRef: 'mock-ok' });
      const res = await callback(forged.headers, forged.rawBody).expect(400);
      expect(res.body.code).toBe('invalid_callback');
      const unsigned = await callback({ 'content-type': 'application/json' }, cb.rawBody).expect(400);
      expect(unsigned.body.code).toBe('invalid_callback');
      expect(await statusOf(ref)).toBe('pending');
      expect(await results()).toEqual([]);
    });

    it('iznos različit od linka: a validly signed callback with another amount is 400, link pending', async () => {
      const { ref } = await link(await tenant('hotel-a'));
      for (const amount of [AMOUNT - 1, AMOUNT + 1, 1]) {
        const cb = paid(ref, amount);
        expect((await callback(cb.headers, cb.rawBody).expect(400)).body.code).toBe('invalid_callback');
      }
      expect(await statusOf(ref)).toBe('pending');
      expect(await results()).toEqual([]);
    });

    it('isti ispravan poziv dvaput: 200 both times, one payment.result; a different second charge is 400', async () => {
      const { ref } = await link(await tenant('hotel-a'));
      const cb = paid(ref);
      await callback(cb.headers, cb.rawBody).expect(200);
      await callback(cb.headers, cb.rawBody).expect(200);
      // Two at once as well: the row lock serialises them.
      await Promise.all([callback(cb.headers, cb.rawBody).expect(200), callback(cb.headers, cb.rawBody).expect(200)]);
      expect(await results()).toHaveLength(1);
      const other = paid(ref, AMOUNT, 'mock-second');
      await callback(other.headers, other.rawBody).expect(400);
      expect(await results()).toHaveLength(1);
    });

    it('poziv posle expires_at: the link expires (never paid), the installation hears expired, 200', async () => {
      const t = await tenant('hotel-a');
      const { ref, linkId } = await link(t);
      await q(`UPDATE payment_link SET expires_at = now() - interval '1 minute' WHERE id = $1`, [ref]);
      const cb = paid(ref);
      const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        await callback(cb.headers, cb.rawBody).expect(200);
        expect(await statusOf(ref)).toBe('expired');
        expect((await results()).map((r) => r.payload.payload)).toEqual([{ linkId, status: 'expired', amountMinor: AMOUNT, providerRef: 'mock-ok', at: expect.any(String) }]);
        // The money was taken: the provider's ref stays on the expired link and in the error log.
        expect(await q(`SELECT provider_ref FROM payment_link WHERE id = $1`, [ref])).toEqual([{ provider_ref: 'mock-ok' }]);
        expect(errors.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(new RegExp(`${ref}.*${linkId}.*mock-ok.*after the expiry`))]);
        // The same paid callback again cannot pay it now, and is logged again.
        await callback(cb.headers, cb.rawBody).expect(400);
        expect(await statusOf(ref)).toBe('expired');
        expect(errors).toHaveBeenCalledTimes(2);
      } finally {
        errors.mockRestore();
      }
    });

    it('a verified paid for an expired or failed link: 400, no result, and an error log with the refs', async () => {
      const t = await tenant('hotel-a');
      const expired = await link(t);
      await q(`UPDATE payment_link SET expires_at = now() - interval '1 second' WHERE id = $1`, [expired.ref]);
      await app.get(PaymentsService).expireDue();
      const failed = await link(t);
      const declined = mock.signedCallback({ ref: failed.ref, status: 'failed', amountMinor: AMOUNT, providerRef: 'mock-declined' });
      await callback(declined.headers, declined.rawBody).expect(200);
      const before = (await results()).length;

      const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        for (const [l, providerRef] of [[expired, 'mock-late'], [failed, 'mock-after-fail']] as const) {
          const cb = paid(l.ref, AMOUNT, providerRef);
          expect((await callback(cb.headers, cb.rawBody).expect(400)).body.code).toBe('invalid_callback');
        }
        expect(errors.mock.calls.map((c) => String(c[0]))).toEqual([
          expect.stringMatching(new RegExp(`${expired.ref}.*${expired.linkId}.*mock-late.*expired link`)),
          expect.stringMatching(new RegExp(`${failed.ref}.*${failed.linkId}.*mock-after-fail.*failed link`)),
        ]);
      } finally {
        errors.mockRestore();
      }
      expect([await statusOf(expired.ref), await statusOf(failed.ref)]).toEqual(['expired', 'failed']);
      expect(await results()).toHaveLength(before);
    });

    it('a failed callback fails the link, the same failed again is 200 with no second result; another provider name is 404', async () => {
      const { ref } = await link(await tenant('hotel-a'));
      const failed = mock.signedCallback({ ref, status: 'failed', amountMinor: AMOUNT, providerRef: 'mock-declined' });
      await request(server()).post('/v1/payments/callback/stripe').set(failed.headers).send(failed.rawBody.toString('utf8')).expect(404);
      await callback(failed.headers, failed.rawBody).expect(200);
      await callback(failed.headers, failed.rawBody).expect(200);
      expect(await statusOf(ref)).toBe('failed');
      expect((await results()).map((r) => r.payload.payload.status)).toEqual(['failed']);
      const other = mock.signedCallback({ ref, status: 'failed', amountMinor: AMOUNT, providerRef: 'mock-other' });
      await callback(other.headers, other.rawBody).expect(400);
    });
  });

  describe('the expiry job', () => {
    it('expires pending links past their expiry and tells each tenant; others stay', async () => {
      const a = await tenant('hotel-a');
      const b = await tenant('hotel-b');
      const due = await link(a);
      const later = await link(b);
      await q(`UPDATE payment_link SET expires_at = now() - interval '1 second' WHERE id = $1`, [due.ref]);
      expect(await app.get(PaymentsService).expireDue()).toBe(1);
      expect([await statusOf(due.ref), await statusOf(later.ref)]).toEqual(['expired', 'pending']);
      expect((await results()).map((r) => [r.tenant_id, r.payload.payload.linkId, r.payload.payload.status])).toEqual([[a, due.linkId, 'expired']]);
      expect(await app.get(PaymentsService).expireDue()).toBe(0);
    });
  });

  describe('the page', () => {
    it('token linka tenanta A na stranici tenanta B: each token reads only its own link; B ids in place of a token are the 404 of an unknown token', async () => {
      const a = await tenant('hotel-a');
      const b = await tenant('hotel-b');
      const la = await link(a, { reservationNumber: 'R-2026-00000A' });
      const lb = await link(b, { reservationNumber: 'R-2026-00000B' });
      // Positive control: B's link is stored and B's token reads it.
      const viewB = await request(server()).get(`/v1/payments/links/${lb.token}`).expect(200);
      expect(viewB.body).toEqual({ status: 'pending', amountMinor: AMOUNT, currency: 'RSD', reservationNumber: 'R-2026-00000B', expiresAt: expect.any(String), language: 'sr' });
      const viewA = await request(server()).get(`/v1/payments/links/${la.token}`).expect(200);
      expect(viewA.body.reservationNumber).toBe('R-2026-00000A');

      const unknown = await request(server()).get(`/v1/payments/links/${randomBytes(32).toString('base64url')}`).expect(404);
      const [hashB] = await q<{ token_hash: string }>('SELECT token_hash FROM payment_link WHERE id = $1', [lb.ref]);
      for (const notAToken of [lb.ref, lb.linkId, hashB.token_hash]) {
        const res = await request(server()).get(`/v1/payments/links/${notAToken}`).expect(404);
        expect(res.body).toEqual(unknown.body);
        await request(server()).post(`/v1/payments/links/${notAToken}/start`).expect(404);
      }
    });

    it('bez hotel.card_payments stranica 404 (same body as unknown); with it 200', async () => {
      const on = await link(await tenant('hotel-a'));
      const off = await link(await tenant('hotel-b', ['hotel.core', 'hotel.website']));
      await request(server()).get(`/v1/payments/links/${on.token}`).expect(200);
      const unknown = await request(server()).get(`/v1/payments/links/${randomBytes(32).toString('base64url')}`).expect(404);
      const res = await request(server()).get(`/v1/payments/links/${off.token}`).expect(404);
      expect(res.body).toEqual(unknown.body);
      await request(server()).post(`/v1/payments/links/${off.token}/start`).expect(404);
    });

    it('start goes to the mock with the link reference; the mock pays with the link amount; an expired link cannot start', async () => {
      const t = await tenant('hotel-a');
      const l = await link(t);
      const started = await request(server()).post(`/v1/payments/links/${l.token}/start`).expect(200);
      const url = new URL(started.body.redirectUrl, 'http://hub.test');
      expect([url.pathname, url.searchParams.get('ref'), url.searchParams.get('return')]).toEqual(['/placanje/mock', l.ref, `/placanje/${l.token}`]);

      const shown = await request(server()).get(`/v1/payments/mock/${l.ref}`).expect(200);
      expect(shown.body).toMatchObject({ status: 'pending', amountMinor: AMOUNT });
      await request(server()).post(`/v1/payments/mock/${l.ref}`).send({ outcome: 'paid' }).expect(200);
      expect(await statusOf(l.ref)).toBe('paid');
      expect((await request(server()).get(`/v1/payments/links/${l.token}`).expect(200)).body.status).toBe('paid');
      expect((await request(server()).post(`/v1/payments/links/${l.token}/start`).expect(409)).body.code).toBe('link_not_payable');

      const old = await link(t);
      await q(`UPDATE payment_link SET expires_at = now() - interval '1 minute' WHERE id = $1`, [old.ref]);
      expect((await request(server()).get(`/v1/payments/links/${old.token}`).expect(200)).body.status).toBe('expired');
      await request(server()).post(`/v1/payments/links/${old.token}/start`).expect(409);
    });
  });

  // card_link.cancel: the installation withdraws a pending link whose amount no longer fits the stay.
  // The message's own licence gate is the channel's (sync.gateway.spec.ts, licence-lifecycle upgrade 403); here the
  // page and start of a cancelled link. Mutations that should make these fail (reasoned, not yet run):
  //  - the handler does nothing: "cancels" fails (status stays pending, start redirects to the mock);
  //  - drop `AND status = 'pending'` from its UPDATE: "a paid link" fails (paid becomes cancelled);
  //  - drop `tenant_id = ...` from its UPDATE: "tenant B" fails (A's link with the same linkId is cancelled too);
  //  - start() checks the status before the licence (or byToken skips grants()): "licence" fails (409 instead of 403/404);
  //  - the callback pays a cancelled link past its expiry: the expiry rule (preflight N14) holds for it too, see below.
  describe('card_link.cancel', () => {
    async function cancel(tenantId: string, linkId: string): Promise<void> {
      const msg: CardLinkCancel = { id: randomUUID(), type: 'card_link.cancel', at: new Date().toISOString(), payload: { linkId, reason: 'stay_dates_changed' } };
      await db.transaction((tx) => app.get(SyncHandlers).get('card_link.cancel')!(tx, tenantId, msg));
    }
    const decidedAt = async (ref: string) => (await q<{ decided_at: Date | null }>('SELECT decided_at FROM payment_link WHERE id = $1', [ref]))[0].decided_at;

    it('cancels a pending link: the page says so, start is 409 link_cancelled, no result, the expiry job leaves it alone', async () => {
      const t = await tenant('hotel-a');
      const l = await link(t);
      // Control: before the cancel the link starts.
      await request(server()).post(`/v1/payments/links/${l.token}/start`).expect(200);

      await cancel(t, l.linkId);
      expect(await statusOf(l.ref)).toBe('cancelled');
      expect(await decidedAt(l.ref)).not.toBeNull();
      expect((await request(server()).get(`/v1/payments/links/${l.token}`).expect(200)).body).toMatchObject({ status: 'cancelled', amountMinor: AMOUNT });
      expect((await request(server()).post(`/v1/payments/links/${l.token}/start`).expect(409)).body.code).toBe('link_cancelled');
      expect(await results()).toEqual([]);
      await q(`UPDATE payment_link SET expires_at = now() - interval '1 minute' WHERE id = $1`, [l.ref]);
      expect(await app.get(PaymentsService).expireDue()).toBe(0);
      expect(await results()).toEqual([]);
    });

    // Never money without a posting: the guest was already at the provider when the cancel arrived. The installation
    // posts that paid flagged link_voided (apps/hotel-api/test/stay-dates-card-link.e2e-spec.ts, "a payment on a voided link").
    // Mutation (reasoned, not run): drop the cancelled-paid branch in callback(): 400 instead of 200, status stays
    // cancelled, no payment.result. Accepting any callback on a cancelled link: the failed one below pays nothing but
    // answers 200 instead of 400.
    it('a paid callback after the cancel is still taken: the link is paid, the installation hears paid once (idempotent by the provider ref)', async () => {
      const t = await tenant('hotel-a');
      const l = await link(t);
      await request(server()).post(`/v1/payments/links/${l.token}/start`).expect(200);
      await cancel(t, l.linkId);
      expect((await request(server()).post(`/v1/payments/links/${l.token}/start`).expect(409)).body.code).toBe('link_cancelled');

      const declined = mock.signedCallback({ ref: l.ref, status: 'failed', amountMinor: AMOUNT, providerRef: 'mock-declined' });
      expect((await callback(declined.headers, declined.rawBody).expect(400)).body.code).toBe('invalid_callback');
      expect(await statusOf(l.ref)).toBe('cancelled');

      const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        const cb = paid(l.ref);
        await callback(cb.headers, cb.rawBody).expect(200);
        await callback(cb.headers, cb.rawBody).expect(200);
        // Nothing to refund by hand: no error log.
        expect(errors).not.toHaveBeenCalled();
        const other = paid(l.ref, AMOUNT, 'mock-second');
        await callback(other.headers, other.rawBody).expect(400);
      } finally {
        errors.mockRestore();
      }
      expect(await statusOf(l.ref)).toBe('paid');
      expect((await results()).map((r) => [r.tenant_id, r.payload.payload])).toEqual([
        [t, { linkId: l.linkId, status: 'paid', amountMinor: AMOUNT, providerRef: 'mock-ok', at: expect.any(String) }],
      ]);
      expect((await request(server()).get(`/v1/payments/links/${l.token}`).expect(200)).body.status).toBe('paid');
      // A cancel repeated after the payment changes nothing.
      await cancel(t, l.linkId);
      expect(await statusOf(l.ref)).toBe('paid');
    });

    it('the expiry rule (preflight N14) holds for a cancelled link too: a paid callback past its expiry is refused and logged', async () => {
      const t = await tenant('hotel-a');
      const l = await link(t);
      await cancel(t, l.linkId);
      await q(`UPDATE payment_link SET expires_at = now() - interval '1 minute' WHERE id = $1`, [l.ref]);
      const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        const cb = paid(l.ref);
        expect((await callback(cb.headers, cb.rawBody).expect(400)).body.code).toBe('invalid_callback');
        expect(errors.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(new RegExp(`${l.ref}.*${l.linkId}.*mock-ok.*cancelled link`))]);
      } finally {
        errors.mockRestore();
      }
      expect(await statusOf(l.ref)).toBe('cancelled');
      expect(await results()).toEqual([]);
    });

    it('a paid link is never cancelled (stays paid, one result); a repeated cancel and an unknown link change nothing', async () => {
      const t = await tenant('hotel-a');
      const l = await link(t);
      const cb = paid(l.ref);
      await callback(cb.headers, cb.rawBody).expect(200);
      const [{ decided_at: paidAt }] = await q<{ decided_at: Date }>('SELECT decided_at FROM payment_link WHERE id = $1', [l.ref]);
      await cancel(t, l.linkId);
      await cancel(t, l.linkId);
      expect(await statusOf(l.ref)).toBe('paid');
      expect(await decidedAt(l.ref)).toEqual(paidAt);
      expect((await results()).map((r) => r.payload.payload.status)).toEqual(['paid']);

      const other = await link(t);
      await cancel(t, other.linkId);
      const [{ decided_at: cancelledAt }] = await q<{ decided_at: Date }>('SELECT decided_at FROM payment_link WHERE id = $1', [other.ref]);
      await cancel(t, other.linkId);
      expect([await statusOf(other.ref), await decidedAt(other.ref)]).toEqual(['cancelled', cancelledAt]);

      await expect(cancel(t, randomUUID())).resolves.toBeUndefined();
      expect(await q('SELECT 1 FROM payment_link WHERE tenant_id = $1', [t])).toHaveLength(2);
    });

    it("tenant B's cancel never touches tenant A's link, even with the same linkId", async () => {
      const a = await tenant('hotel-a');
      const b = await tenant('hotel-b');
      const linkId = randomUUID();
      const la = await link(a, { linkId });
      const lb = await link(b, { linkId });
      await cancel(b, linkId);
      expect([await statusOf(la.ref), await statusOf(lb.ref)]).toEqual(['pending', 'cancelled']);
      await request(server()).post(`/v1/payments/links/${la.token}/start`).expect(200);
    });

    it.each([
      ['expired', 200, 403, 'module_not_licensed'],
      ['suspended', 404, 404, 'not_found'],
    ])('licence %s: a cancelled link answers as the licence says first (no fail-open, no link_cancelled leak)', async (status, pageStatus, startStatus, startCode) => {
      const t = await tenant('hotel-a');
      const [{ client_id }] = await q<{ client_id: string }>('SELECT client_id FROM tenant WHERE id = $1', [t]);
      const l = await link(t);
      await request(server()).get(`/v1/payments/links/${l.token}`).expect(200);
      await cancel(t, l.linkId);
      fake.setAnswer(client_id, { status, modules: [], limits: {}, currentPeriodEnd: '2026-12-01T00:00:00.000Z', graceUntil: '2026-12-08T00:00:00.000Z' });
      await new Promise((r) => setTimeout(r, 5));
      const licence = app.get(TenantLicenceService);
      licence.now = () => Date.now() + LICENCE_CACHE_MS + 1_000;
      try {
        const page = await request(server()).get(`/v1/payments/links/${l.token}`).expect(pageStatus);
        if (status === 'expired') expect(page.body).toMatchObject({ status: 'cancelled', licence: 'expired' });
        expect((await request(server()).post(`/v1/payments/links/${l.token}/start`).expect(startStatus)).body.code).toBe(startCode);
      } finally {
        licence.now = Date.now;
      }
    });
  });

  describe('card_link.create', () => {
    it('the same link twice keeps one row; a token hash another tenant holds is a final nack', async () => {
      const a = await tenant('hotel-a');
      const b = await tenant('hotel-b');
      const linkId = randomUUID();
      const first = await link(a, { linkId });
      await link(a, { linkId });
      expect(await q('SELECT 1 FROM payment_link WHERE tenant_id = $1', [a])).toHaveLength(1);
      expect((await request(server()).get(`/v1/payments/links/${first.token}`).expect(200)).body.amountMinor).toBe(AMOUNT);

      const [{ token_hash }] = await q<{ token_hash: string }>('SELECT token_hash FROM payment_link WHERE id = $1', [first.ref]);
      await expect(link(b, { tokenHash: token_hash })).rejects.toMatchObject({ name: 'NackError', code: 'token_taken' });
      expect(await q('SELECT 1 FROM payment_link WHERE tenant_id = $1', [b])).toHaveLength(0);
    });
  });
});
