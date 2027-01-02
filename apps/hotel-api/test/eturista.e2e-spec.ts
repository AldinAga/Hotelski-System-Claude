import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { PropertyContext } from '../src/common/property-context';
import { DB, type Db } from '../src/db/tokens';
import { EturistaService } from '../src/eturista/eturista.service';
import { LicenceService } from '../src/licensing/licence.service';
import { DAY_MS, startFrontDesk, type FrontDesk } from './front-desk';

// e-Turista (recepcija plan Task 9, docs/contracts/eturista.md): the per-guest report status, the hooks at check-in
// and check-out, the list, the export, marking by hand and the count on the business day.
// Written without being run (no Docker on the machine that wrote it): CI is the first run.

jest.setTimeout(120_000);

const WITH_MODULE = { modules: ['hotel.core', 'hotel.folio', 'hotel.eturista'] };
const WITHOUT_MODULE = { modules: ['hotel.core', 'hotel.folio'] };

/** Made-up identity data; every value is obviously fake. */
const IDENTITY = {
  sex: 'F',
  birthDate: '1979-04-23',
  citizenship: 'ZZ',
  documentType: 'passport',
  documentNumber: 'TESTPASS-000987',
  address: 'Izmišljena ulica 12, Primerograd',
};
const ALL_FIELDS = ['sex', 'birthDate', 'citizenship', 'documentType', 'documentNumber', 'address'];

describe('e-Turista (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;
  let unitIds: string[];
  let payments = 0;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(async () => {
    await fd.close();
  });

  async function setUp(licence: object): Promise<void> {
    await fd.reset(licence);
    ({ typeId, planId, unitIds } = await fd.pricedType('DBL', 3));
  }

  const target = (unit: number) => ({ typeId, planId, unitId: unitIds[unit] });
  const sg = (stayId: string, guestId: string) => `${stayId}.${guestId}`;

  async function holderOf(reservationId: string): Promise<string> {
    return (await fd.sql<{ id: string }>(`SELECT holder_guest_id AS id FROM reservation WHERE id = $1`, [reservationId]))[0].id;
  }

  async function addGuest(stayId: string, firstName: string): Promise<string> {
    const res = await fd.post(`/stays/${stayId}/guests`, { guest: { firstName, lastName: 'Gostić' } });
    expect(res.status).toBe(201);
    const [{ id }] = await fd.sql<{ id: string }>(
      `SELECT g.id FROM guest g JOIN stay_guest x ON x.guest_id = g.id WHERE x.stay_id = $1 AND g.first_name = $2`,
      [stayId, firstName],
    );
    return id;
  }

  async function rowsOf(stayId: string) {
    return fd.sql<{ guest_id: string; eturista_status: string; eturista_out_status: string }>(
      `SELECT guest_id, eturista_status, eturista_out_status FROM stay_guest WHERE stay_id = $1 ORDER BY is_primary DESC, added_at, guest_id`,
      [stayId],
    );
  }

  /** Pays the one night and checks the stay out (arrival 2026-11-02, departure 2026-11-03). */
  async function checkOut(s: { stayId: string; version: number }) {
    payments += 1;
    const paid = await fd.post(`/stays/${s.stayId}/folio/payments`, { method: 'cash', amountMinor: 1_000_000, key: `et-pay-${String(payments).padStart(5, '0')}` });
    expect(paid.status).toBe(201);
    const res = await fd.post(`/stays/${s.stayId}/check-out`, { version: s.version });
    expect(res.status).toBe(200);
  }

  async function audit(action: string) {
    return fd.sql<{ entity: string; entity_id: string; before: unknown; after: unknown; text: string }>(
      `SELECT entity, entity_id, before, after, row_to_json(a)::text AS text FROM audit_log a WHERE action = $1 ORDER BY id`,
      [action],
    );
  }

  describe('hooks', () => {
    // Mutation: drop the module branch of EturistaService.initialStatus (or its call in checkIn) and the holder stays
    // not_required; drop the note condition and the decided guest turns pending.
    it('check-in with the module: an undecided not_required row turns pending, a row decided with a note keeps its status', async () => {
      await setUp(WITH_MODULE);
      const b = await fd.bookStay(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(b.reservationId);
      const other = await addGuest(b.stayId, 'Ana');
      // As written before migration 0039 (or while the module was off), and one the front desk already decided.
      await fd.sql(`UPDATE stay_guest SET eturista_status = 'not_required' WHERE stay_id = $1`, [b.stayId]);
      await fd.sql(`UPDATE stay_guest SET eturista_note = 'Ne podleže prijavi' WHERE stay_id = $1 AND guest_id = $2`, [b.stayId, other]);
      const res = await fd.post(`/stays/${b.stayId}/check-in`, { version: b.version });
      expect(res.status).toBe(200);
      expect(await rowsOf(b.stayId)).toEqual([
        { guest_id: holder, eturista_status: 'pending', eturista_out_status: 'not_required' },
        { guest_id: other, eturista_status: 'not_required', eturista_out_status: 'not_required' },
      ]);
    });

    // Mutation: drop the branch without the module and the holder keeps the column default pending; drop the onGuestAdded
    // call in addToStay and the guest added later stays pending; drop its guest filter and the holder's row is changed too.
    it('check-in without the module: the check-in passes and the guests are not_required; a guest added in house later too', async () => {
      await setUp(WITHOUT_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      expect(await rowsOf(s.stayId)).toEqual([{ guest_id: holder, eturista_status: 'not_required', eturista_out_status: 'not_required' }]);
      // A report reopened while the module was still licensed: adding another guest must not touch it.
      await fd.sql(`UPDATE stay_guest SET eturista_status = 'pending' WHERE stay_id = $1`, [s.stayId]);
      const later = await addGuest(s.stayId, 'Mila');
      expect(await rowsOf(s.stayId)).toEqual([
        { guest_id: holder, eturista_status: 'pending', eturista_out_status: 'not_required' },
        { guest_id: later, eturista_status: 'not_required', eturista_out_status: 'not_required' },
      ]);
    });

    // Mutation: drop the onCheckOut call (or its sent condition) and the first or second row fails.
    it('check-out: a guest whose check-in was sent owes a check-out report; a guest still pending does not', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      const other = await addGuest(s.stayId, 'Ana');
      await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent', reference: 'et-ref-1' }).expect(200);
      await checkOut(s);
      expect(await rowsOf(s.stayId)).toEqual([
        { guest_id: holder, eturista_status: 'sent', eturista_out_status: 'pending' },
        { guest_id: other, eturista_status: 'pending', eturista_out_status: 'not_required' },
      ]);
    });

    // An expired licence must still let an already reported guest's departure enter the queue.
    it('safe mode (EXPIRED): check-out still opens the check-out report; check_in is blocked, view and check_out work', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      const other = await addGuest(s.stayId, 'Ana');
      await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent' }).expect(200);
      fd.shiftLicence(400 * DAY_MS);
      expect((await fd.get('/licence')).body.state).toBe('EXPIRED');

      await checkOut(s);
      expect((await rowsOf(s.stayId))[0]).toEqual({ guest_id: holder, eturista_status: 'sent', eturista_out_status: 'pending' });

      const blocked = await fd.post(`/eturista/check-in/${sg(s.stayId, other)}`, { status: 'sent' });
      expect([blocked.status, blocked.body.code]).toEqual([403, 'safe_mode_blocked']);
      expect((await fd.get('/eturista/queue?kind=check_out')).status).toBe(200);
      expect((await fd.get('/eturista/export?kind=check_out')).status).toBe(200);
      const out = await fd.post(`/eturista/check-out/${sg(s.stayId, holder)}`, { status: 'sent', reference: 'et-ref-2' });
      expect([out.status, out.body.status, out.body.reference]).toEqual([200, 'sent', 'et-ref-2']);
    });

    it('revocation preserves the departure obligation for a guest already reported on arrival', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      const other = await addGuest(s.stayId, 'Ana');
      await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent', reference: 'et-ref-before-revocation' }).expect(200);
      const licence = fd.app.get(LicenceService);
      fd.fake.setRefusal({ status: 403, code: 'installation_revoked' });
      try {
        await licence.heartbeat();
        await licence.idle();
        expect((await fd.get('/licence')).body.subscriptionStatus).toBe('revoked');

        await checkOut(s);
        const queue = await fd.get('/eturista/queue?kind=check_out');
        expect(queue.status).toBe(200);
        expect(queue.body).toEqual([
          expect.objectContaining({ stayGuestId: sg(s.stayId, holder), status: 'pending', reference: null, note: null }),
          expect.objectContaining({ stayGuestId: sg(s.stayId, other), status: 'not_required' }),
        ]);
      } finally {
        fd.fake.setRefusal(null);
      }
    });
  });

  describe('owner decisions of 28.12.2026', () => {
    // Q1. Mutation: drop the owner CASE in initialStatus (or read the party of another unit) and the owner unit's guest
    // turns pending; apply it to decided rows too and the guest marked failed loses that status.
    it('a unit reported by its owner: at check-in its undecided guests are not_required with the reason; an operator unit stays pending', async () => {
      await setUp(WITH_MODULE);
      const set = await fd.patch(`/units/${unitIds[0]}`, { registrationParty: 'owner' });
      expect([set.status, set.body.registrationParty]).toEqual([200, 'owner']);
      const bad = await fd.patch(`/units/${unitIds[0]}`, { registrationParty: 'agency' });
      expect([bad.status, bad.body.details]).toEqual([422, { field: 'registrationParty' }]);
      expect((await fd.get('/units')).body.find((u: { id: string }) => u.id === unitIds[1]).registrationParty).toBe('operator');

      const owned = await fd.bookStay(target(0), '2026-11-02', '2026-11-03', { adults: 3 });
      const decided = await addGuest(owned.stayId, 'Ana');
      await fd.sql(`UPDATE stay_guest SET eturista_status = 'failed' WHERE stay_id = $1 AND guest_id = $2`, [owned.stayId, decided]);
      expect((await fd.post(`/stays/${owned.stayId}/check-in`, { version: owned.version })).status).toBe(200);
      const operated = await fd.inHouse(target(1), '2026-11-02', '2026-11-03');

      const notes = async (stayId: string) =>
        fd.sql<{ guest_id: string; eturista_status: string; eturista_note: string | null }>(
          `SELECT guest_id, eturista_status, eturista_note FROM stay_guest WHERE stay_id = $1 ORDER BY is_primary DESC, added_at, guest_id`,
          [stayId],
        );
      expect(await notes(owned.stayId)).toEqual([
        { guest_id: await holderOf(owned.reservationId), eturista_status: 'not_required', eturista_note: 'Prijavu radi vlasnik' },
        { guest_id: decided, eturista_status: 'failed', eturista_note: null },
      ]);
      expect(await notes(operated.stayId)).toEqual([{ guest_id: await holderOf(operated.reservationId), eturista_status: 'pending', eturista_note: null }]);

      // A guest added in house on the owner's unit gets the same.
      const later = await addGuest(owned.stayId, 'Mila');
      expect((await notes(owned.stayId)).find((r) => r.guest_id === later)).toEqual({ guest_id: later, eturista_status: 'not_required', eturista_note: 'Prijavu radi vlasnik' });
    });

    it('suspended subscription: only departures on the open business day are listed and can be marked', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent' }).expect(200);
      await checkOut(s);
      const older = await fd.inHouse(target(1), '2026-11-02', '2026-11-03');
      const olderGuest = await holderOf(older.reservationId);
      await fd.post(`/eturista/check-in/${sg(older.stayId, olderGuest)}`, { status: 'sent' }).expect(200);
      await checkOut(older);
      await fd.sql(`UPDATE stay SET checked_out_business_date = '2026-11-01' WHERE id = $1`, [older.stayId]);

      const licence = fd.app.get(LicenceService);
      try {
        fd.fake.setLicence({ subscription_status: 'suspended' });
        await licence.heartbeat();
        await licence.idle();
        const hidden = await fd.post(`/eturista/check-out/${sg(older.stayId, olderGuest)}`, { status: 'failed' });
        expect([hidden.status, hidden.body.code]).toEqual([404, 'stay_guest_not_found']);
        expect((await rowsOf(older.stayId))[0].eturista_out_status).toBe('pending');
        expect((await fd.get('/eturista/queue?kind=check_out&day=2026-11-01')).body).toEqual([]);

        const out = await fd.post(`/eturista/check-out/${sg(s.stayId, holder)}`, {
          status: 'sent', reference: 'et-ref-3', note: 'Odjava uneta ručno',
        });
        expect([out.status, out.body.status]).toEqual([200, 'sent']);
        expect(out.body).toMatchObject({ stayId: s.stayId, reference: null, note: null });
        expect((await fd.get('/eturista/queue?kind=check_out')).body).toEqual([out.body]);
        // The guard answers before the handler looks at the row.
        const blocked = await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent' });
        expect([blocked.status, blocked.body.code]).toEqual([403, 'licence_suspended']);
        expect((await fd.get('/eturista/export')).body.code).toBe('licence_suspended');
      } finally {
        fd.fake.setLicence({ subscription_status: 'active' });
      }
    });

    it('suspended subscription: check-in queues are empty, the departure queue is redacted, and export is locked', async () => {
      await setUp(WITH_MODULE);
      const inside = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const insideGuest = await holderOf(inside.reservationId);
      await fd.post(`/eturista/check-in/${sg(inside.stayId, insideGuest)}`, { status: 'failed', note: 'Portal nije radio' }).expect(200);
      const left = await fd.inHouse(target(1), '2026-11-02', '2026-11-03');
      const leftGuest = await holderOf(left.reservationId);
      await fd.post(`/eturista/check-in/${sg(left.stayId, leftGuest)}`, { status: 'sent', reference: 'et-ref-7' }).expect(200);
      await checkOut(left);
      // Before the suspension both stays are in today's check-in list.
      expect(((await fd.get('/eturista/queue')).body as Array<{ stayId: string }>).map((r) => r.stayId).sort()).toEqual([inside.stayId, left.stayId].sort());

      const licence = fd.app.get(LicenceService);
      try {
        fd.fake.setLicence({ subscription_status: 'suspended' });
        await licence.heartbeat();
        await licence.idle();
        for (const path of ['/eturista/queue', '/eturista/queue?kind=check_in&day=2026-11-02']) {
          const checkIns = await fd.get(path);
          expect([checkIns.status, checkIns.body]).toEqual([200, []]);
        }
        const checkOuts = await fd.get('/eturista/queue?kind=check_out');
        expect(checkOuts.status).toBe(200);
        expect(checkOuts.body).toEqual([expect.objectContaining({ stayId: left.stayId, status: 'pending', note: null, reference: null })]);
        const exported = await fd.get('/eturista/export');
        expect([exported.status, exported.body.code]).toEqual([403, 'licence_suspended']);
      } finally {
        fd.fake.setLicence({ subscription_status: 'active' });
      }
    });

    // Review: a move between units of different reporters. Mutation: drop the onUnitMoved call (or its from/to check)
    // and the holder keeps not_required after the move into the hotel's unit; let it touch sent rows and Ana changes.
    it('moving between an owner unit and a hotel unit: unsent reports follow the new unit, a sent one stays', async () => {
      await setUp(WITH_MODULE);
      expect((await fd.patch(`/units/${unitIds[0]}`, { registrationParty: 'owner' })).status).toBe(200);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      const ana = await addGuest(s.stayId, 'Ana');
      await fd.post(`/eturista/check-in/${sg(s.stayId, ana)}`, { status: 'sent' }).expect(200);
      const statuses = async () =>
        fd.sql<{ guest_id: string; eturista_status: string; eturista_note: string | null }>(
          `SELECT guest_id, eturista_status, eturista_note FROM stay_guest WHERE stay_id = $1 ORDER BY is_primary DESC, added_at, guest_id`,
          [s.stayId],
        );
      expect((await statuses())[0]).toEqual({ guest_id: holder, eturista_status: 'not_required', eturista_note: 'Prijavu radi vlasnik' });

      const toHotel = await fd.post(`/stays/${s.stayId}/move-unit`, { unitId: unitIds[1], version: s.version });
      expect(toHotel.status).toBe(200);
      expect(await statuses()).toEqual([
        { guest_id: holder, eturista_status: 'pending', eturista_note: null },
        { guest_id: ana, eturista_status: 'sent', eturista_note: 'Prijavu radi vlasnik' },
      ]);

      const back = await fd.post(`/stays/${s.stayId}/move-unit`, { unitId: unitIds[0], version: toHotel.body.version });
      expect(back.status).toBe(200);
      expect(await statuses()).toEqual([
        { guest_id: holder, eturista_status: 'not_required', eturista_note: 'Prijavu radi vlasnik' },
        { guest_id: ana, eturista_status: 'sent', eturista_note: 'Prijavu radi vlasnik' },
      ]);
    });

    // Q4. Mutation: drop the sent check in GuestsService.removeFromStay and the reported guest is removed.
    it('a guest whose check-in report is sent cannot be taken off the stay (409 guest_reported_eturista); a pending one can', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const ana = await addGuest(s.stayId, 'Ana');
      await fd.post(`/eturista/check-in/${sg(s.stayId, ana)}`, { status: 'sent' }).expect(200);
      const refused = await fd.del(`/stays/${s.stayId}/guests/${ana}`);
      expect([refused.status, refused.body.code]).toEqual([409, 'guest_reported_eturista']);
      expect((await rowsOf(s.stayId)).map((r) => r.guest_id)).toContain(ana);

      await fd.sql(`UPDATE stay_guest SET eturista_status = 'pending' WHERE stay_id = $1 AND guest_id = $2`, [s.stayId, ana]);
      expect((await fd.del(`/stays/${s.stayId}/guests/${ana}`)).status).toBe(200);
    });

    // Race (review of PR #127): a check-out whose hook already ran but has not committed, and a mark of the check-in as
    // sent at the same moment. The check-out side is held open by the test (onCheckOut inside its own transaction).
    // Mutation: drop the FOR UPDATE of the guest rows in onCheckOut (or read the stay before the row lock in mark) and
    // the mark does not wait, reads the stay as in_house and the check-out report stays not_required.
    it('race: a check-in marked sent while a check-out is committing still opens the check-out report', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      const propertyId = await fd.app.get(PropertyContext).id();
      const eturista = fd.app.get(EturistaService);

      let entered!: () => void;
      let release!: () => void;
      const ready = new Promise<void>((r) => (entered = r));
      const gate = new Promise<void>((r) => (release = r));
      const checkOutSide = fd.ta.testDb.db.transaction(async (tx) => {
        await tx.execute(sql`UPDATE stay SET status = 'checked_out' WHERE id = ${s.stayId}`);
        await eturista.onCheckOut(tx, propertyId, s.stayId);
        entered();
        await gate;
      });
      let markDone = false;
      try {
        await ready;
        const mark = fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent' }).then((res) => {
          markDone = true;
          return res;
        });
        // Wait until the mark either waits on a lock (the fix) or has already answered (no fix), at most 5 s.
        const deadline = Date.now() + 5_000;
        for (;;) {
          const [{ waiting }] = await fd.sql<{ waiting: number }>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          );
          if (waiting >= 1 || markDone || Date.now() > deadline) break;
          await new Promise<void>((r) => setTimeout(r, 20));
        }
        release();
        await checkOutSide;
        expect((await mark).status).toBe(200);
      } finally {
        release();
        await checkOutSide.catch(() => undefined);
      }
      expect((await rowsOf(s.stayId))[0]).toEqual({ guest_id: holder, eturista_status: 'sent', eturista_out_status: 'pending' });
    });
  });

  describe('statuses on the guests of a stay', () => {
    // Mutation: always add the statuses (drop the eturista option) and the answer without the module carries them;
    // never add them, or add the reference or note, and the answer with the module fails.
    it('GET /reservations/:id and the guest routes carry eturistaStatus and eturistaOutStatus only with the module, nothing else of the report', async () => {
      await setUp(WITHOUT_MODULE);
      const plain = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const plainGuest = (await fd.get(`/reservations/${plain.reservationId}`)).body.stays[0].guests[0];
      expect(plainGuest).not.toHaveProperty('eturistaStatus');
      expect(plainGuest).not.toHaveProperty('eturistaOutStatus');

      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent', reference: 'et-ref-5', note: 'Uneto ručno' }).expect(200);
      const view = await fd.get(`/reservations/${s.reservationId}`);
      expect(view.body.stays[0].guests[0]).toMatchObject({ id: holder, eturistaStatus: 'sent', eturistaOutStatus: 'not_required' });
      for (const value of ['et-ref-5', 'Uneto ručno']) expect(view.text).not.toContain(value);

      const added = await fd.post(`/stays/${s.stayId}/guests`, { guest: { firstName: 'Ana', lastName: 'Gostić' } });
      expect(added.status).toBe(201);
      expect((added.body as Array<Record<string, unknown>>).map((g) => [g.isPrimary, g.eturistaStatus, g.eturistaOutStatus])).toEqual([
        [true, 'sent', 'not_required'],
        [false, 'pending', 'not_required'],
      ]);
    });
  });

  describe('list and export', () => {
    // Mutation: compute missingFields from the wrong column (or drop one field) and the first guest's list fails; drop the
    // "older and still open" part of the day filter and the earlier pending guest disappears; drop its status condition
    // and the earlier sent guest appears.
    it('queue: the day\'s rows with missingFields by name, older ones only while pending or failed; no identity value', async () => {
      await setUp(WITH_MODULE);
      const today = await fd.inHouse(target(0), '2026-11-02', '2026-11-04');
      const holder = await holderOf(today.reservationId);
      const complete = await addGuest(today.stayId, 'Ana');
      expect((await fd.patch(`/guests/${complete}`, IDENTITY)).status).toBe(200);

      // Two stays checked in on an earlier business day: one guest still pending, one sent.
      const older = await fd.inHouse(target(1), '2026-11-02', '2026-11-04');
      const sent = await fd.inHouse(target(2), '2026-11-02', '2026-11-04');
      await fd.post(`/eturista/check-in/${sg(sent.stayId, await holderOf(sent.reservationId))}`, { status: 'sent' }).expect(200);
      await fd.sql(`UPDATE stay SET checked_in_business_date = '2026-11-01' WHERE id = ANY($1)`, [[older.stayId, sent.stayId]]);

      const res = await fd.get('/eturista/queue');
      expect(res.status).toBe(200);
      const rows = res.body as Array<Record<string, unknown>>;
      expect(rows.map((r) => [r.stayId, r.kind, r.status]).sort()).toEqual(
        [
          [today.stayId, 'check_in', 'pending'],
          [today.stayId, 'check_in', 'pending'],
          [older.stayId, 'check_in', 'pending'],
        ].sort(),
      );
      expect(rows.find((r) => r.stayGuestId === sg(today.stayId, holder))).toMatchObject({
        guestName: 'Petar Petrović',
        unitName: 'DBL-1',
        arrival: '2026-11-02',
        departure: '2026-11-04',
        missingFields: ALL_FIELDS,
        reference: null,
        note: null,
      });
      expect(rows.find((r) => r.stayGuestId === sg(today.stayId, complete))?.missingFields).toEqual([]);
      for (const value of [IDENTITY.documentNumber, IDENTITY.address, IDENTITY.birthDate]) expect(res.text).not.toContain(value);

      // An explicit day shows that day's rows whatever their status.
      const earlier = await fd.get('/eturista/queue?day=2026-11-01&kind=check_in');
      expect((earlier.body as Array<{ stayId: string }>).map((r) => r.stayId).sort()).toEqual([older.stayId, sent.stayId].sort());
      const bad = await fd.get('/eturista/queue?kind=arrival');
      expect([bad.status, bad.body.details]).toEqual([422, { field: 'kind' }]);
    });

    // Mutation (plan c): put the bundle, a row or a field value into the audit's after and the audit check fails; group by
    // something else (or drop the null group) and the object list fails; leave the number sealed and fields fails.
    it('export: full data grouped by eturistaObjectId with the number opened; units without one in the group null; audited without guest data', async () => {
      await setUp(WITH_MODULE);
      expect((await fd.patch(`/units/${unitIds[0]}`, { eturistaObjectId: 'OBJ-1' })).status).toBe(200);
      const a = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const b = await fd.inHouse(target(1), '2026-11-02', '2026-11-03');
      const guestA = await holderOf(a.reservationId);
      // Each booking made its own holder (same name, two guest rows).
      expect((await fd.patch(`/guests/${guestA}`, IDENTITY)).status).toBe(200);

      const res = await fd.get('/eturista/export?day=2026-11-02&kind=check_in');
      expect(res.status).toBe(200);
      // Mutation: drop the @Header lines on the export route and these fail.
      expect([res.headers['cache-control'], res.headers['pragma']]).toEqual(['no-store', 'no-cache']);
      expect(res.body.day).toBe('2026-11-02');
      expect(res.body.kind).toBe('check_in');
      expect(res.body.objects.map((o: { eturistaObjectId: string | null; rows: Array<{ stayId: string }> }) => [o.eturistaObjectId, o.rows.map((r) => r.stayId)])).toEqual([
        ['OBJ-1', [a.stayId]],
        [null, [b.stayId]],
      ]);
      expect(res.body.objects[0].rows[0]).toMatchObject({ stayGuestId: sg(a.stayId, guestA), missingFields: [], fields: IDENTITY });
      expect(res.body.objects[1].rows[0].fields).toEqual({
        sex: null,
        birthDate: null,
        citizenship: null,
        documentType: null,
        documentNumber: null,
        address: null,
      });

      const rows = await audit('eturista.export');
      expect(rows.map((r) => r.after)).toEqual([{ day: '2026-11-02', kind: 'check_in', rows: 2 }]);
      for (const value of [IDENTITY.documentNumber, IDENTITY.address, 'Petrović', 'OBJ-1']) expect(rows[0].text).not.toContain(value);
      // The queue (a GET that only reads) is not audited.
      await fd.get('/eturista/queue').expect(200);
      expect(await audit('eturista.export')).toHaveLength(1);
    });
  });

  describe('marking', () => {
    it('refuses to mark an expected check-in sent without changing the report or audit, then accepts it after check-in', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.bookStay(target(0), '2026-11-02', '2026-11-03');
      const holder = await addGuest(s.stayId, 'Ana');
      const path = `/eturista/check-in/${sg(s.stayId, holder)}`;
      const before = await rowsOf(s.stayId);

      const queries = jest.spyOn(PgDialect.prototype, 'sqlToQuery');
      try {
        const early = await fd.post(path, { status: 'sent', reference: 'et-ref-early' });
        expect([early.status, early.body.code, early.body.message]).toEqual([
          409, 'eturista_guest_not_checked_in', 'Prijava na e-Turisti se unosi posle prijave gosta u objekat.',
        ]);
        // A separate status read could go stale before the write. Require the predicate on the actual UPDATE.
        const statements = queries.mock.results.filter((result) => result.type === 'return').map((result) => result.value.sql);
        expect(statements).toContainEqual(expect.stringMatching(
          /UPDATE stay_guest sg\b[\s\S]*\bAND s\.status IN \('in_house', 'checked_out'\)/,
        ));
      } finally {
        queries.mockRestore();
      }
      expect(await rowsOf(s.stayId)).toEqual(before);
      expect(await audit('eturista.mark')).toEqual([]);

      await fd.post(`/stays/${s.stayId}/check-in`, { version: s.version }).expect(200);
      const sent = await fd.post(path, { status: 'sent' });
      expect(sent.status).toBe(200);
      expect(sent.body).toMatchObject({ status: 'sent', reference: null });
    });

    // Mutation: drop the sent check, the check-out precondition or the note rule in mark, and the matching line fails.
    it('pending -> sent with a reference; sent is final; check-out before the check-in report; not_required needs a note; failed can be retried', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      const other = await addGuest(s.stayId, 'Ana');

      const early = await fd.post(`/eturista/check-out/${sg(s.stayId, holder)}`, { status: 'sent' });
      expect([early.status, early.body.code]).toEqual([409, 'eturista_not_reported']);

      const sent = await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent', reference: 'et-ref-9' });
      expect(sent.status).toBe(200);
      expect(sent.body).toMatchObject({ stayGuestId: sg(s.stayId, holder), kind: 'check_in', status: 'sent', reference: 'et-ref-9' });
      // Without the stay status condition in the UPDATE, an in-house guest's departure can be marked sent.
      const stillIn = await fd.post(`/eturista/check-out/${sg(s.stayId, holder)}`, { status: 'sent' });
      expect([stillIn.status, stillIn.body.code]).toEqual([409, 'eturista_guest_in_house']);
      expect((await rowsOf(s.stayId))[0].eturista_out_status).toBe('not_required');
      for (const status of ['pending', 'failed', 'not_required', 'sent']) {
        const again = await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status, note: 'x' });
        expect([status, again.status, again.body.code]).toEqual([status, 409, 'eturista_status_final']);
      }

      const noNote = await fd.post(`/eturista/check-in/${sg(s.stayId, other)}`, { status: 'not_required' });
      expect([noNote.status, noNote.body.code, noNote.body.details]).toEqual([422, 'validation_failed', { field: 'note' }]);
      const badStatus = await fd.post(`/eturista/check-in/${sg(s.stayId, other)}`, { status: 'done' });
      expect([badStatus.status, badStatus.body.details]).toEqual([422, { field: 'status' }]);

      // E6: a failed report is marked again.
      expect((await fd.post(`/eturista/check-in/${sg(s.stayId, other)}`, { status: 'failed', note: 'Portal nije radio' })).body.status).toBe('failed');
      // The stored note of the failed attempt is not a reason for not_required.
      expect((await fd.post(`/eturista/check-in/${sg(s.stayId, other)}`, { status: 'not_required' })).body.details).toEqual({ field: 'note' });
      const retried = await fd.post(`/eturista/check-in/${sg(s.stayId, other)}`, { status: 'sent' });
      expect([retried.status, retried.body.status, retried.body.note]).toEqual([200, 'sent', 'Portal nije radio']);

      // Who, which guest, which report, from and to; never the reference or the note.
      const marks = await audit('eturista.mark');
      expect(marks[0]).toMatchObject({
        entity: 'stay',
        entity_id: s.stayId,
        before: { guestId: holder, kind: 'check_in', status: 'pending' },
        after: { guestId: holder, kind: 'check_in', status: 'sent' },
      });
      for (const m of marks) for (const value of ['et-ref-9', 'Portal nije radio']) expect(m.text).not.toContain(value);

      const missing = await fd.post(`/eturista/check-in/${sg(s.stayId, '00000000-0000-4000-8000-000000000000')}`, { status: 'sent' });
      expect([missing.status, missing.body.code]).toEqual([404, 'stay_guest_not_found']);
      const garbled = await fd.post(`/eturista/check-in/not-an-id`, { status: 'sent' });
      expect([garbled.status, garbled.body.code]).toEqual([404, 'stay_guest_not_found']);
    });

    // A condition that only excludes in-house stays would accept this expected stay.
    it('a check-out is not marked sent for a stay that is not checked out, expected included', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent' }).expect(200);
      await fd.sql(`UPDATE stay SET status = 'expected' WHERE id = $1`, [s.stayId]);
      const db = fd.app.get<Db>(DB);
      const transaction = db.transaction.bind(db);
      const dialect = new PgDialect();
      const statements: string[] = [];
      const trace = jest.spyOn(db, 'transaction').mockImplementation((run, config) =>
        transaction(async (tx) => {
          const execute = jest.spyOn(tx, 'execute');
          try {
            return await run(tx);
          } finally {
            for (const [query] of execute.mock.calls) {
              statements.push(typeof query === 'string' ? query : dialect.sqlToQuery(query.getSQL()).sql);
            }
            execute.mockRestore();
          }
        }, config),
      );
      try {
        const res = await fd.post(`/eturista/check-out/${sg(s.stayId, holder)}`, { status: 'sent' });
        expect([res.status, res.body.code]).toEqual([409, 'eturista_guest_in_house']);
      } finally {
        trace.mockRestore();
      }
      // A separate status read can produce the same 409 without guarding the write.
      const updates = statements.filter((statement) => /^\s*UPDATE\s+stay_guest\b/i.test(statement));
      expect(updates).toEqual([expect.stringMatching(/\bWHERE\b[\s\S]*\bs\.status\s*=\s*'checked_out'/i)]);
      expect((await rowsOf(s.stayId))[0].eturista_out_status).toBe('not_required');
    });

    // Mutation: return rowOf(view, kind) as it is under a suspension and the answer carries the note and the reference.
    it('suspended subscription: the answer to a check-out mark carries no note and no reference, the values are stored', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent' }).expect(200);
      await checkOut(s);
      const licence = fd.app.get(LicenceService);
      try {
        fd.fake.setLicence({ subscription_status: 'suspended' });
        await licence.heartbeat();
        await licence.idle();
        const out = await fd.post(`/eturista/check-out/${sg(s.stayId, holder)}`, { status: 'failed', reference: 'et-ref-5', note: 'Portal nije radio' });
        expect([out.status, out.body.status, out.body.note, out.body.reference]).toEqual([200, 'failed', null, null]);
        expect(out.text).not.toContain('Portal nije radio');
        expect(out.text).not.toContain('et-ref-5');
      } finally {
        fd.fake.setLicence({ subscription_status: 'active' });
        // The service keeps the last answer until the next heartbeat: without this the queue below is still read as suspended.
        await licence.heartbeat();
        await licence.idle();
      }
      const after = await fd.get('/eturista/queue?kind=check_out');
      expect(after.body).toEqual([expect.objectContaining({ stayId: s.stayId, status: 'failed', note: 'Portal nije radio', reference: 'et-ref-5' })]);
    });

    // Mutation: drop the checked_out branch of mark and the holder's check-out report stays not_required.
    it('a check-in reported as sent after the guest left opens the check-out report', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      const holder = await holderOf(s.reservationId);
      await checkOut(s);
      expect((await rowsOf(s.stayId))[0].eturista_out_status).toBe('not_required');
      await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent' }).expect(200);
      expect((await rowsOf(s.stayId))[0]).toEqual({ guest_id: holder, eturista_status: 'sent', eturista_out_status: 'pending' });
    });
  });

  describe('licence, roles and isolation', () => {
    const routes = (id: string) => [
      ['GET', '/eturista/queue'],
      ['GET', '/eturista/export'],
      ['POST', `/eturista/check-in/${id}`],
      ['POST', `/eturista/check-out/${id}`],
    ];
    const send = (method: string, path: string, cookie: string) =>
      method === 'GET' ? fd.get(path, cookie) : fd.post(path, { status: 'sent' }, cookie);

    // Mutation: put the controller on hotel.core (or drop @LicensedAction) and the module refusal fails.
    it('without hotel.eturista: all four routes 403 module_not_licensed naming the module', async () => {
      await setUp(WITHOUT_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      for (const [method, path] of routes(sg(s.stayId, await holderOf(s.reservationId)))) {
        const res = await send(method, path, fd.receptionist);
        expect([path, res.status, res.body.code, res.body.details?.module]).toEqual([path, 403, 'module_not_licensed', 'hotel.eturista']);
      }
    });

    // Mutation: drop @Roles from EturistaController and housekeeping gets through.
    it('housekeeping: 403 forbidden_role on all four routes', async () => {
      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      for (const [method, path] of routes(sg(s.stayId, await holderOf(s.reservationId)))) {
        const res = await send(method, path, fd.housekeeping);
        expect([path, res.status, res.body.code]).toEqual([path, 403, 'forbidden_role']);
      }
    });

    // Mutation (plan b): drop sg.property_id from EturistaService.select and the foreign row appears in the queue and
    // the export; drop it from the FOR UPDATE in mark and the foreign row is changed (or the answer is not 404).
    it("another property's guest: mark is 404 stay_guest_not_found and changes nothing; queue and export leave it out", async () => {
      await setUp(WITH_MODULE);
      const mine = await fd.inHouse(target(0), '2026-11-02', '2026-11-03');
      await fd.withForeignProperty(async (foreign) => {
        const [{ id: foreignGuest }] = await fd.sql<{ id: string }>(`SELECT id FROM guest WHERE property_id = $1`, [foreign.propertyId]);
        // Matches every filter of the list but the property: checked in today, pending.
        await fd.sql(`UPDATE stay SET checked_in_business_date = '2026-11-02' WHERE id = $1`, [foreign.stayId]);
        await fd.sql(
          `INSERT INTO stay_guest (property_id, stay_id, guest_id, is_primary, eturista_status) VALUES ($1, $2, $3, true, 'pending')`,
          [foreign.propertyId, foreign.stayId, foreignGuest],
        );
        const rowOf = async () =>
          (await fd.sql<{ row: string }>(`SELECT row_to_json(x)::text AS row FROM stay_guest x WHERE stay_id = $1`, [foreign.stayId]))[0].row;
        const before = await rowOf();

        const res = await fd.post(`/eturista/check-in/${sg(foreign.stayId, foreignGuest)}`, { status: 'sent' });
        expect([res.status, res.body.code]).toEqual([404, 'stay_guest_not_found']);
        expect(await rowOf()).toBe(before);

        const queue = await fd.get('/eturista/queue?day=2026-11-02');
        expect((queue.body as Array<{ stayId: string }>).map((r) => r.stayId)).toEqual([mine.stayId]);
        const exported = await fd.get('/eturista/export?day=2026-11-02');
        expect(exported.text).not.toContain(foreign.stayId);
        expect(exported.text).toContain(mine.stayId);
      });
    });
  });

  describe('business day', () => {
    // Mutation: drop the module check in unsentCount and the key appears without the module; count only one kind (or
    // drop failed) and the numbers fail; refuse the close on it and the close fails.
    it('pending.eturistaUnsent counts open reports with the module, is absent without it, and never refuses the close', async () => {
      await setUp(WITHOUT_MODULE);
      await fd.inHouse(target(0), '2026-11-02', '2026-11-04');
      expect((await fd.get('/business-day')).body.pending).not.toHaveProperty('eturistaUnsent');

      await setUp(WITH_MODULE);
      const s = await fd.inHouse(target(0), '2026-11-02', '2026-11-04');
      const holder = await holderOf(s.reservationId);
      const other = await addGuest(s.stayId, 'Ana');
      expect((await fd.get('/business-day')).body.pending.eturistaUnsent).toBe(2);
      await fd.post(`/eturista/check-in/${sg(s.stayId, holder)}`, { status: 'sent' }).expect(200);
      await fd.post(`/eturista/check-in/${sg(s.stayId, other)}`, { status: 'failed', note: 'Portal nije radio' }).expect(200);
      expect((await fd.get('/business-day')).body.pending.eturistaUnsent).toBe(1);

      const close = await fd.post('/business-day/close', { day: '2026-11-02' }, fd.manager);
      expect(close.status).toBe(200);
    });
  });
});
