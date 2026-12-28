import { startFrontDesk, type FrontDesk } from './front-desk';

// POST /reservations/:id/note: the front desk changes the note of a live reservation. The automation key is refused
// in mcp-keys.e2e-spec.ts (closed neighbours) and the licence states in licence-states.e2e-spec.ts (class B).
describe('reservation note (e2e)', () => {
  let fd: FrontDesk;
  let typeId: string;
  let planId: string;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());
  beforeEach(async () => {
    await fd.reset();
    ({ typeId, planId } = await fd.pricedType('DBL', 2));
  });

  const noteOf = async (id: string) =>
    (await fd.sql<{ note: string | null; version: number }>(`SELECT note, version FROM reservation WHERE id = $1`, [id]))[0];
  const send = (id: string, body: object, cookie?: string) => fd.post(`/reservations/${id}/note`, body, cookie);

  // Mutation: drop the UPDATE of note (or of version) in setNote and the first expectations fail; return the old
  // shape { id, version } and the body check fails.
  it('sets the note, bumps the version and answers with the reservation; blank and null clear it', async () => {
    const b = await fd.bookStay({ typeId, planId }, '2026-11-05', '2026-11-07');
    const set = await send(b.reservationId, { note: '  Kasni dolazak, posle 22h  ', version: b.version });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ id: b.reservationId, note: 'Kasni dolazak, posle 22h', version: b.version + 1 });
    expect(set.body.holder.firstName).toBe('Petar');
    expect(await noteOf(b.reservationId)).toEqual({ note: 'Kasni dolazak, posle 22h', version: b.version + 1 });

    // Mutation: store the raw string instead of textOf's result (no trim, blank kept) and this fails.
    const blank = await send(b.reservationId, { note: '   ', version: b.version + 1 }, fd.receptionist);
    expect([blank.status, blank.body.note]).toEqual([200, null]);
    expect((await send(b.reservationId, { note: 'Opet', version: b.version + 2 }, fd.manager)).status).toBe(200);
    const cleared = await send(b.reservationId, { note: null, version: b.version + 3 }, fd.owner);
    expect([cleared.status, cleared.body.note]).toEqual([200, null]);
    expect(await noteOf(b.reservationId)).toEqual({ note: null, version: b.version + 4 });
  });

  // Mutation: raise the 2000 limit, or drop the "note === undefined" check, and a line below fails.
  it('a note over 2000 characters, a missing note, a non-string or a missing version is 422; nothing changes', async () => {
    const b = await fd.bookStay({ typeId, planId }, '2026-11-05', '2026-11-07');
    const cases: Array<[object, string]> = [
      [{ note: 'x'.repeat(2001), version: b.version }, 'note'],
      [{ version: b.version }, 'note'],
      [{ note: 42, version: b.version }, 'note'],
      [{ note: 'Ok' }, 'version'],
    ];
    for (const [body, field] of cases) {
      const res = await send(b.reservationId, body);
      expect([res.status, res.body.code, res.body.details]).toEqual([422, 'validation_failed', { field }]);
    }
    expect(await noteOf(b.reservationId)).toEqual({ note: null, version: b.version });
    expect((await send(b.reservationId, { note: 'x'.repeat(2000), version: b.version })).status).toBe(200);
  });

  // Mutation: drop the version check in setNote and the stale request is 200.
  it('a stale version is 409 version_conflict naming the current one', async () => {
    const b = await fd.bookStay({ typeId, planId }, '2026-11-05', '2026-11-07');
    expect((await send(b.reservationId, { note: 'Prva', version: b.version })).status).toBe(200);
    const stale = await send(b.reservationId, { note: 'Druga', version: b.version });
    expect([stale.status, stale.body.code, stale.body.details]).toEqual([409, 'version_conflict', { version: b.version + 1 }]);
    expect((await noteOf(b.reservationId)).note).toBe('Prva');
  });

  // Same rule as the company (setCompany): only requested and confirmed reservations change.
  // Mutation: drop the status check in setNote and the cancelled reservation takes the note.
  it('a cancelled reservation is 409 reservation_not_editable and keeps its note', async () => {
    const b = await fd.bookStay({ typeId, planId }, '2026-11-05', '2026-11-07');
    const cancel = await fd.post(`/reservations/${b.reservationId}/cancel`, { version: b.version });
    expect(cancel.status).toBe(200);
    const res = await send(b.reservationId, { note: 'Posle otkaza', version: cancel.body.version });
    expect([res.status, res.body.code]).toEqual([409, 'reservation_not_editable']);
    expect(await noteOf(b.reservationId)).toEqual({ note: null, version: cancel.body.version });
  });

  // Mutation: drop "AND property_id" from lockReservation and this fails (the UPDATE alone is not reached: the lock
  // answers 404 first, so its own predicate is not what this test proves).
  it("another property's reservation is 404 and its note does not change", async () => {
    await fd.withForeignProperty(async (foreign) => {
      const res = await send(foreign.reservationId, { note: 'Tuđa', version: foreign.version });
      expect([res.status, res.body.code]).toEqual([404, 'reservation_not_found']);
      expect(await noteOf(foreign.reservationId)).toEqual({ note: null, version: foreign.version });
    });
  });

  // The view carries the property's name for the printed confirmation (property.name, nothing of the legal profile).
  // With a second property in the database each reservation answers with the name of its own property, and the other
  // property's reservation stays 404.
  // Mutation: drop "AND p.id = r.property_id"-style join (JOIN property p ON true) or read another column and the names
  // disagree; drop propertyName from the view and the first expectation fails.
  it("GET /reservations/:id carries its own property's name, never the other property's", async () => {
    await fd.sql(`UPDATE property SET name = 'Hotel Jezero'`);
    const b = await fd.bookStay({ typeId, planId }, '2026-11-05', '2026-11-07');
    expect((await fd.get(`/reservations/${b.reservationId}`)).body.propertyName).toBe('Hotel Jezero');
    await fd.withForeignProperty(async (foreign) => {
      const own = await fd.get(`/reservations/${b.reservationId}`);
      expect([own.status, own.body.propertyName]).toEqual([200, 'Hotel Jezero']);
      const other = await fd.get(`/reservations/${foreign.reservationId}`);
      expect([other.status, other.body.code]).toEqual([404, 'reservation_not_found']);
      expect(JSON.stringify(other.body)).not.toContain('Drugi objekat');
    });
  });

  // Mutation: put @Roles('housekeeping') on the route (or remove the controller's @Roles) and this fails.
  it('housekeeping cannot change a note', async () => {
    const b = await fd.bookStay({ typeId, planId }, '2026-11-05', '2026-11-07');
    const res = await send(b.reservationId, { note: 'Sobarica', version: b.version }, fd.housekeeping);
    expect([res.status, res.body.code]).toEqual([403, 'forbidden_role']);
    expect((await noteOf(b.reservationId)).note).toBeNull();
  });

  // Mutation: write the note itself into before/after of the audit row and the LIKE finds it.
  it('the change is audited with lengths only, never the text', async () => {
    const b = await fd.bookStay({ typeId, planId }, '2026-11-05', '2026-11-07');
    const text = 'Gost Marko alergican na orahe';
    expect((await send(b.reservationId, { note: text, version: b.version })).status).toBe(200);
    const rows = await fd.sql<{ before: unknown; after: unknown }>(
      `SELECT before, after FROM audit_log WHERE action = 'reservation.set_note' AND entity_id = $1`,
      [b.reservationId],
    );
    expect(rows).toEqual([
      { before: { noteLength: 0, version: b.version }, after: { noteLength: text.length, version: b.version + 1 } },
    ]);
    expect(await fd.sql(`SELECT 1 FROM audit_log WHERE before::text LIKE $1 OR after::text LIKE $1`, ['%orahe%'])).toHaveLength(0);
  });
});
