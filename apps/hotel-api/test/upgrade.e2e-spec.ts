import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { DEFAULT_MIGRATIONS_DIR, migrate } from '../src/db/migrate';
import { databaseAt, queryOf, seedPhase1a, type Phase1aSeed } from './upgrade';

// Staging holds real phase 1a data (Ruling 3). One database at 0007 with rows
// shaped like 1a, migrated once to the end; every migration of phase 1b adds
// its own it('00NN: ...') here (preflight F35).
describe('migrations 0008+ on a database holding phase 1a data', () => {
  let pool: Pool;
  let seed: Phase1aSeed;

  beforeAll(async () => {
    pool = await databaseAt('0007', `hotel_upgrade_${process.env.JEST_WORKER_ID ?? '1'}`);
    seed = await seedPhase1a(pool);
    const applied = await migrate(pool);
    expect(applied[0]).toBe('0008_guests.sql');
  });
  afterAll(() => pool.end());

  it('0008: every stay that is not cancelled has its holder as the one primary guest', async () => {
    const { rows } = await pool.query<{ stay_id: string; guest_id: string; is_primary: boolean; property_id: string }>(
      'SELECT stay_id, guest_id, is_primary, property_id FROM stay_guest ORDER BY stay_id',
    );
    expect(rows).toEqual(
      [
        { stay_id: seed.pastStayId, guest_id: seed.pastHolderId, is_primary: true, property_id: seed.propertyId },
        { stay_id: seed.futureStayId, guest_id: seed.futureHolderId, is_primary: true, property_id: seed.propertyId },
      ].sort((a, b) => a.stay_id.localeCompare(b.stay_id)),
    );
    // The cancelled stay exists in the seed and is the one left out.
    const cancelled = await pool.query(`SELECT status FROM stay WHERE id = $1`, [seed.cancelledStayId]);
    expect(cancelled.rows).toEqual([{ status: 'cancelled' }]);
    // guest.note is new and empty for 1a guests.
    const notes = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM guest WHERE note IS NOT NULL`);
    expect(notes.rows[0].n).toBe(0);
  });

  it('0009: one open business day (the property\'s date at migration), a settings row, and stay status no_show', async () => {
    const days = await pool.query<{ property_id: string; day: string; status: string }>(
      'SELECT property_id, day::text AS day, status FROM business_day',
    );
    // Oracle: the database's own Belgrade date, not the service's.
    const { rows: oracle } = await pool.query<{ day: string }>(`SELECT (now() AT TIME ZONE 'Europe/Belgrade')::date::text AS day`);
    expect(days.rows).toEqual([{ property_id: seed.propertyId, day: oracle[0].day, status: 'open' }]);

    const settings = await pool.query(
      'SELECT property_id, auto_close_time, no_show_charge, accommodation_vat_bp, array_to_json(vat_rates_bp) AS vat_rates_bp FROM property_settings',
    );
    expect(settings.rows).toEqual([
      { property_id: seed.propertyId, auto_close_time: null, no_show_charge: 'none', accommodation_vat_bp: null, vat_rates_bp: [] },
    ]);

    // Rolled back: later cases (and tasks) still see the seeded past stay as expected.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const ok = await client.query(`UPDATE stay SET status = 'no_show' WHERE id = $1 RETURNING status`, [seed.pastStayId]);
      expect(ok.rows).toEqual([{ status: 'no_show' }]);
      await client.query('SAVEPOINT bad');
      await expect(client.query(`UPDATE stay SET status = 'gone' WHERE id = $1`, [seed.pastStayId])).rejects.toMatchObject({
        constraint: 'stay_status_check',
      });
      await client.query('ROLLBACK TO SAVEPOINT bad');
      // A second open day for the property is refused by the partial unique index.
      await expect(
        client.query(`INSERT INTO business_day (property_id, day, status) VALUES ($1, '2000-01-01', 'open')`, [seed.propertyId]),
      ).rejects.toMatchObject({ constraint: 'business_day_one_open' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    const after = await pool.query(`SELECT status, checked_in_at, checked_out_business_date FROM stay WHERE id = $1`, [seed.pastStayId]);
    expect(after.rows).toEqual([{ status: 'expected', checked_in_at: null, checked_out_business_date: null }]);
  });

  it('0010: the folio tables exist and are empty (folios are created lazily); lines and payments are append-only', async () => {
    for (const table of ['folio', 'folio_line', 'payment']) {
      const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      expect({ table, n: rows[0].n }).toEqual({ table, n: 0 });
    }
    // A 1a stay takes a folio, a line and a payment; rolled back so later cases see empty tables.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const folio = await client.query<{ id: string }>(
        `INSERT INTO folio (property_id, stay_id, reservation_id) VALUES ($1, $2, $3) RETURNING id`,
        [seed.propertyId, seed.pastStayId, seed.pastReservationId],
      );
      await client.query(
        `INSERT INTO folio_line (property_id, folio_id, kind, description, amount_minor, business_date, source_type)
         VALUES ($1, $2, 'service', 'Mini bar', 1000, '2026-11-02', 'manual')`,
        [seed.propertyId, folio.rows[0].id],
      );
      await client.query(
        `INSERT INTO payment (property_id, folio_id, method, amount_minor, business_date, idempotency_key, request_hash)
         VALUES ($1, $2, 'cash', 1000, '2026-11-02', 'upgrade-key-1', 'h')`,
        [seed.propertyId, folio.rows[0].id],
      );
      await client.query('SAVEPOINT change');
      await expect(client.query(`UPDATE payment SET amount_minor = 1`)).rejects.toThrow(/append_only/);
      await client.query('ROLLBACK TO SAVEPOINT change');
      await expect(client.query(`DELETE FROM folio_line`)).rejects.toThrow(/append_only/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM folio`);
    expect(rows[0].n).toBe(0);
  });

  it('0011: the 1a legal profile row keeps its ids, gets fiscal_compliance_mode required and empty new fields', async () => {
    const { rows } = await pool.query<Record<string, unknown>>(`SELECT * FROM legal_profile WHERE property_id = $1`, [seed.propertyId]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'legal_entity',
      tax_id: '100000024',
      registry_id: '12345678',
      vat_payer: true,
      fiscal_compliance_mode: 'required',
    });
    for (const column of [
      'legal_name',
      'address',
      'postal_code',
      'city',
      'activity_code',
      'bank_account',
      'email',
      'phone',
      'accommodation_category',
      'categorization_number',
    ]) {
      expect({ column, value: rows[0][column] }).toEqual({ column, value: null });
    }
    expect(rows[0].updated_at).toBeInstanceOf(Date);
    await expect(pool.query(`UPDATE legal_profile SET fiscal_compliance_mode = 'sometimes'`)).rejects.toThrow(/legal_profile_fiscal_compliance_mode_check/);
    await expect(pool.query(`UPDATE legal_profile SET accommodation_category = 'castle'`)).rejects.toThrow(
      /legal_profile_accommodation_category_check/,
    );
  });

  it('0011: the backfill leaves a natural person without required fiscalisation', async () => {
    // The seed holds a legal entity only; run the migration's own UPDATE over the other kinds.
    const file = readFileSync(join(DEFAULT_MIGRATIONS_DIR, '0011_legal_profile.sql'), 'utf8');
    const backfill = file.split(';').map((statement) => statement.trim()).filter((statement) => statement.startsWith('UPDATE legal_profile'));
    expect(backfill).toHaveLength(1);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // One property per installation: turn the seeded row into a natural person, then backfill it.
      await client.query(`UPDATE legal_profile SET kind = 'natural_person', fiscal_compliance_mode = 'required'`);
      await client.query(backfill[0]);
      const { rows } = await client.query<{ kind: string; fiscal_compliance_mode: string }>(`SELECT kind, fiscal_compliance_mode FROM legal_profile`);
      expect(rows).toEqual([{ kind: 'natural_person', fiscal_compliance_mode: 'disabled' }]);
      await client.query(`UPDATE legal_profile SET kind = 'entrepreneur'`);
      await client.query(backfill[0]);
      expect((await client.query(`SELECT fiscal_compliance_mode FROM legal_profile`)).rows).toEqual([{ fiscal_compliance_mode: 'required' }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('0013: an empty outbox (no belated mails for 1a reservations); keys, checks and composite keys hold', async () => {
    for (const table of ['outbox_message', 'outbox_attempt']) {
      const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      expect({ table, n: rows[0].n }).toEqual({ table, n: 0 });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const insert = (key: string, over: { template?: string; status?: string; channel?: string; reservationId?: string | null } = {}) =>
        client.query<{ id: string }>(
          `INSERT INTO outbox_message (property_id, channel, template, idempotency_key, reservation_id, recipient, payload, status, next_attempt_at)
           VALUES ($1, $2, $3, $4, $5, 'gost@example.com', '{}', $6, '2026-11-02T08:00:00Z') RETURNING id`,
          [seed.propertyId, over.channel ?? 'email', over.template ?? 'reservation_confirmed', key, over.reservationId === undefined ? seed.futureReservationId : over.reservationId, over.status ?? 'pending'],
        );
      const first = await insert('upgrade-key-1');
      await client.query('SAVEPOINT s');
      await expect(insert('upgrade-key-1')).rejects.toMatchObject({ constraint: 'outbox_message_property_id_idempotency_key_key' });
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(insert('upgrade-key-2', { template: 'newsletter' })).rejects.toMatchObject({ constraint: 'outbox_message_template_check' });
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(insert('upgrade-key-3', { status: 'lost' })).rejects.toMatchObject({ constraint: 'outbox_message_status_check' });
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(insert('upgrade-key-4', { channel: 'sms' })).rejects.toMatchObject({ constraint: 'outbox_message_channel_check' });
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(insert('upgrade-key-5', { reservationId: randomUUID() })).rejects.toMatchObject({
        constraint: 'outbox_message_property_id_reservation_id_fkey',
      });
      await client.query('ROLLBACK TO SAVEPOINT s');
      // A message without a reservation is allowed (the column is nullable).
      await insert('upgrade-key-6', { reservationId: null });
      // 0021: the six phase 3 templates are accepted next to the two of 0013.
      for (const template of ['booking_request_pending', 'booking_request_alternative', 'booking_request_declined', 'booking_request_expired', 'card_link', 'portal_invite']) {
        await insert(`upgrade-0021-${template}`, { template, reservationId: null });
      }
      // An attempt belongs to a message of its own property: a composite key (preflight F19). A second
      // property cannot exist (property_singleton), so the key is read from the catalog instead.
      const { rows: defs } = await client.query<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'outbox_attempt'::regclass AND contype = 'f' ORDER BY 1`,
      );
      expect(defs.map((d) => d.def)).toContain('FOREIGN KEY (property_id, message_id) REFERENCES outbox_message(property_id, id)');
      const ok = await client.query(`INSERT INTO outbox_attempt (property_id, message_id, at, ok) VALUES ($1, $2, '2026-11-02T08:00:00Z', true) RETURNING id`, [
        seed.propertyId,
        first.rows[0].id,
      ]);
      expect(ok.rowCount).toBe(1);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('0012: empty document tables; a document of a 1a stay is append-only and its number and key are unique', async () => {
    for (const table of ['document_counter', 'folio_document']) {
      const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      expect({ table, n: rows[0].n }).toEqual({ table, n: 0 });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: folios } = await client.query<{ id: string }>(
        `INSERT INTO folio (property_id, stay_id, reservation_id)
         SELECT property_id, id, reservation_id FROM stay WHERE id = $1 RETURNING id`,
        [seed.futureStayId],
      );
      const insert = (number: string, key: string) =>
        client.query<{ id: string }>(
          `INSERT INTO folio_document (property_id, folio_id, kind, number, business_date, content, idempotency_key, request_hash)
           VALUES ($1, $2, 'receipt', $3, '2026-11-02', '{}', $4, 'h') RETURNING id`,
          [seed.propertyId, folios[0].id, number, key],
        );
      await insert('N-2026-000001', 'upgrade-doc-1');
      await client.query('SAVEPOINT s');
      await expect(insert('N-2026-000001', 'upgrade-doc-2')).rejects.toMatchObject({ constraint: 'folio_document_property_id_number_key' });
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(insert('N-2026-000002', 'upgrade-doc-1')).rejects.toMatchObject({ constraint: 'folio_document_key' });
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(client.query(`UPDATE folio_document SET number = 'x'`)).rejects.toThrow(/append_only/);
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(client.query(`DELETE FROM folio_document`)).rejects.toThrow(/append_only/);
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(
        client.query(`INSERT INTO document_counter (property_id, kind, year, last) VALUES ($1, 'invoice', 2026, 0)`, [seed.propertyId]),
      ).rejects.toThrow(/document_counter_kind_check/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('0035: stay_unit_move exists and is empty after the migration of 1a data; a move between two units is accepted, the same unit twice is not', async () => {
    const { rows: count } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM stay_unit_move`);
    expect(count[0].n).toBe(0);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const insert = (from: string, to: string) =>
        client.query(
          `INSERT INTO stay_unit_move (property_id, stay_id, from_unit_id, to_unit_id, effective_day, moved_at)
           VALUES ($1, $2, $3, $4, '2026-11-02', '2026-11-02T08:00:00Z')`,
          [seed.propertyId, seed.pastStayId, from, to],
        );
      await client.query('SAVEPOINT s');
      await expect(insert(seed.unitIds[0], seed.unitIds[0])).rejects.toMatchObject({ constraint: 'stay_unit_move_distinct_units' });
      await client.query('ROLLBACK TO SAVEPOINT s');
      expect((await insert(seed.unitIds[0], seed.unitIds[1])).rowCount).toBe(1);
      // The keys are composite (property_id, ...) plus the plain key to property; compared sorted so the collation of the catalog does not matter.
      const { rows: defs } = await client.query<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'stay_unit_move'::regclass AND contype = 'f' ORDER BY 1`,
      );
      expect(defs.map((d) => d.def).sort()).toEqual([
        'FOREIGN KEY (property_id) REFERENCES property(id)',
        'FOREIGN KEY (property_id, from_unit_id) REFERENCES unit(property_id, id)',
        'FOREIGN KEY (property_id, stay_id) REFERENCES stay(property_id, id)',
        'FOREIGN KEY (property_id, to_unit_id) REFERENCES unit(property_id, id)',
      ].sort());
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  // Mutation: give the new columns a default (e.g. via DEFAULT 'mcp') or backfill them in 0038 and this fails.
  it('0038: the audit rows of 1a carry no automation-key mark', async () => {
    const { rows } = await pool.query<{ via: string | null; p: string | null }>(`SELECT DISTINCT via, api_key_prefix AS p FROM audit_log`);
    expect(rows).toEqual([{ via: null, p: null }]);
  });

  // Mutation: backfill the old stay_guest rows with 'pending' (or drop the SET DEFAULT 'pending'), or give a new guest
  // column a default, and this fails.
  it('0039: 1a guests have no identity data and their stay_guest rows are not_required; a new stay_guest row starts pending', async () => {
    const { rows: guests } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM guest
        WHERE sex IS NOT NULL OR birth_date IS NOT NULL OR citizenship IS NOT NULL OR document_type IS NOT NULL
           OR document_number_enc IS NOT NULL OR document_last4 IS NOT NULL OR address IS NOT NULL`,
    );
    expect(guests[0].n).toBe(0);
    expect((await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM guest`)).rows[0].n).toBeGreaterThanOrEqual(2);

    const { rows: links } = await pool.query(
      `SELECT DISTINCT eturista_status, eturista_out_status, eturista_checkin_ref, eturista_checkout_ref, eturista_note FROM stay_guest`,
    );
    expect(links).toEqual([
      { eturista_status: 'not_required', eturista_out_status: 'not_required', eturista_checkin_ref: null, eturista_checkout_ref: null, eturista_note: null },
    ]);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: added } = await client.query(
        `INSERT INTO stay_guest (property_id, stay_id, guest_id) VALUES ($1, $2, $3) RETURNING eturista_status, eturista_out_status`,
        [seed.propertyId, seed.futureStayId, seed.pastHolderId],
      );
      expect(added).toEqual([{ eturista_status: 'pending', eturista_out_status: 'not_required' }]);
      await client.query('SAVEPOINT s');
      await expect(
        client.query(`UPDATE stay_guest SET eturista_status = 'unknown' WHERE stay_id = $1`, [seed.futureStayId]),
      ).rejects.toMatchObject({ constraint: 'stay_guest_eturista_status_check' });
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(client.query(`UPDATE guest SET citizenship = 'srb' WHERE id = $1`, [seed.pastHolderId])).rejects.toMatchObject({
        constraint: 'guest_citizenship_check',
      });
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(client.query(`UPDATE guest SET document_last4 = '1234' WHERE id = $1`, [seed.pastHolderId])).rejects.toMatchObject({
        constraint: 'guest_document_last4_check',
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  // Mutation: default the column to 'owner' (or drop the CHECK) and this fails.
  it('0041: 1a units report through the operator; registration_party takes only owner or operator', async () => {
    const { rows } = await pool.query(`SELECT DISTINCT registration_party FROM unit`);
    expect(rows).toEqual([{ registration_party: 'operator' }]);
    await expect(pool.query(`UPDATE unit SET registration_party = 'agency' WHERE id = $1`, [seed.unitIds[0]])).rejects.toMatchObject({
      constraint: 'unit_registration_party_check',
    });
  });

  // Mutation: give tourist_tax_mode another default, drop 'optional' from the new CHECK, or rename the CHECK, and this fails.
  it('0040: the existing settings row has no tourist tax and shows it as a line; the legal row keeps its mode and accepts optional', async () => {
    const { rows: settings } = await pool.query(
      `SELECT tourist_tax_mode, tourist_tax_amount_minor, tourist_tax_on_receipt FROM property_settings WHERE property_id = $1`,
      [seed.propertyId],
    );
    expect(settings).toEqual([{ tourist_tax_mode: 'none', tourist_tax_amount_minor: null, tourist_tax_on_receipt: 'line' }]);
    const { rows: legal } = await pool.query(`SELECT fiscal_compliance_mode FROM legal_profile WHERE property_id = $1`, [seed.propertyId]);
    expect(legal).toEqual([{ fiscal_compliance_mode: 'required' }]);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      expect((await client.query(`UPDATE legal_profile SET fiscal_compliance_mode = 'optional'`)).rowCount).toBe(1);
      await client.query('SAVEPOINT s');
      await expect(client.query(`UPDATE legal_profile SET fiscal_compliance_mode = 'sometimes'`)).rejects.toMatchObject({
        constraint: 'legal_profile_fiscal_compliance_mode_check',
      });
      await client.query('ROLLBACK TO SAVEPOINT s');
      await expect(client.query(`UPDATE property_settings SET tourist_tax_mode = 'flat_per_stay'`)).rejects.toMatchObject({
        constraint: 'property_settings_tourist_tax_amount_set',
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

// Wave 1 opens writes to automation keys, so 0038 revokes the write keys made before it. A database at 0037 with keys
// of each kind, migrated once.
describe('0038 on a database at 0037 holding automation keys', () => {
  let pool: Pool;
  afterAll(() => pool?.end());

  // Mutation: drop `scope = 'write'` (read keys die too) or `revoked_at IS NULL` (an old revocation moves) from the
  // UPDATE in 0038, or drop the UPDATE, and this fails.
  it('0038: live write keys are revoked; read keys and earlier revocations stay; via and api_key_prefix go together', async () => {
    pool = await databaseAt('0037', `hotel_upgrade_mcp_${process.env.JEST_WORKER_ID ?? '1'}`);
    const q = queryOf(pool);
    const [{ id: propertyId }] = await q<{ id: string }>(`INSERT INTO property (name) VALUES ('Demo Hotel') RETURNING id`);
    const [{ id: ownerId }] = await q<{ id: string }>(
      `INSERT INTO app_user (property_id, email, name, role, password_hash, totp_state, active)
       VALUES ($1, 'vlasnik@hotel.test', 'Vlasnik', 'owner', 'x', 'none', true) RETURNING id`,
      [propertyId],
    );
    const key = async (prefix: string, scope: 'read' | 'write', revokedAt: string | null) =>
      (
        await q<{ id: string }>(
          `INSERT INTO mcp_api_key (property_id, user_id, name, key_prefix, key_hash, scope, expires_at, revoked_at)
           VALUES ($1, $2, $3, $3, $4, $5, now() + interval '30 days', $6) RETURNING id`,
          [propertyId, ownerId, prefix, createHash('sha256').update(prefix).digest('hex'), scope, revokedAt],
        )
      )[0].id;
    const liveWrite = await key('pisanje1', 'write', null);
    const liveRead = await key('citanje1', 'read', null);
    const oldWrite = await key('opozvan1', 'write', '2026-10-01T00:00:00Z');
    const oldRead = await key('opozvan2', 'read', '2026-10-01T00:00:00Z');

    const applied = await migrate(pool);
    expect(applied[0]).toBe('0038_mcp_write_wave1.sql');

    const rows = await q<{ id: string; revoked: boolean; kept: boolean | null }>(
      `SELECT id, revoked_at IS NOT NULL AS revoked, revoked_at = '2026-10-01T00:00:00Z'::timestamptz AS kept FROM mcp_api_key`,
    );
    const by = new Map(rows.map((r) => [r.id, [r.revoked, r.kept]]));
    expect([by.get(liveWrite), by.get(liveRead), by.get(oldWrite), by.get(oldRead)]).toEqual([
      [true, false],
      [false, null],
      [true, true],
      [true, true],
    ]);

    // The two columns exist and go together: a mark without a prefix (or the reverse) is refused.
    const audit = (via: string | null, prefix: string | null) =>
      q(
        `INSERT INTO audit_log (property_id, actor_user_id, action, entity, entity_id, via, api_key_prefix)
         VALUES ($1, $2, 'unit.update', 'unit', 'x', $3, $4)`,
        [propertyId, ownerId, via, prefix],
      );
    await expect(audit('mcp', null)).rejects.toMatchObject({ constraint: 'audit_log_via_prefix_check' });
    await expect(audit(null, 'pisanje1')).rejects.toMatchObject({ constraint: 'audit_log_via_prefix_check' });
    await expect(audit('mcp', 'pisanje1')).resolves.toEqual([]);
  });
});
