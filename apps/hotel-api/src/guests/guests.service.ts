import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import { CLOCK, type Clock } from '../common/clock';
import { asBody, EMAIL_MAX, isUuid, optionalText, requireDate, requireText, validationFailed, type Body } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { requestContext } from '../common/request-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { EturistaService } from '../eturista/eturista.service';
import { LICENSING_CONFIG, type LicensingConfig } from '../licensing/licensing.config';
import type { Actor } from '../reservations/reservations.service';

// Guests and the guests of each stay (spec 5.4). The holder of a reservation
// is the primary guest of each of its stays (book writes it, migration 0008
// backfilled it); the front desk adds the others. Guest changes never bump
// reservation.version: they are not a status change.
//
// Locks for a stay's guests: the reservation row (FOR UPDATE), then the stay
// row (FOR UPDATE), the same order as assignUnit; that is what serialises two
// additions to one stay against each other and against cancel.

export const SEXES = ['M', 'F', 'X'] as const;
export const DOCUMENT_TYPES = ['jmbg', 'id_card', 'passport', 'other'] as const;
/**
 * The e-Turista identity fields of a guest (spec 5.4, migration 0039). Personal data: never in a log, the audit trail
 * (names only), an error message or an answer to an automation key (docs/contracts/eturista.md).
 */
export const IDENTITY_FIELDS = ['sex', 'birthDate', 'citizenship', 'documentType', 'documentNumber', 'address'] as const;

export interface GuestInput {
  firstName: string;
  lastName: string;
  email?: string | null;
  phone?: string | null;
  language?: string;
  note?: string | null;
  sex?: (typeof SEXES)[number] | null;
  birthDate?: string | null;
  citizenship?: string | null;
  documentType?: (typeof DOCUMENT_TYPES)[number] | null;
  /** Input only: sealed on the way in, never given back. */
  documentNumber?: string | null;
  address?: string | null;
}

export interface GuestIdentityView {
  sex: string | null;
  birthDate: string | null;
  citizenship: string | null;
  documentType: string | null;
  documentNumberSet: boolean;
  documentNumberLast4: string | null;
  address: string | null;
}

/** The identity fields are left out of every answer to an automation key (viewOf). */
export type GuestView = {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  language: string;
  note: string | null;
} & Partial<GuestIdentityView>;

type EturistaStatusValue = 'pending' | 'sent' | 'failed' | 'not_required';

/**
 * A guest of a stay. The two e-Turista report statuses only when the licence carries hotel.eturista (absent otherwise);
 * never the references, the note or an identity value.
 */
export type StayGuestView = GuestView & { isPrimary: boolean; eturistaStatus?: EturistaStatusValue; eturistaOutStatus?: EturistaStatusValue };

export const GUEST_NOTE_MAX = 2000;
export const ADDRESS_MAX = 300;
/** In code points (Unicode characters), like LAST4_MIN_LENGTH. */
export const DOCUMENT_NUMBER_MAX = 50;
/** Shorter numbers (in code points) get no last4: four characters would give away most of the number. */
const LAST4_MIN_LENGTH = 8;
const SEARCH_LIMIT = 50;
const LANGUAGE = /^[a-z]{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CITIZENSHIP = /^[A-Z]{2}$/; // ISO 3166-1 alpha-2 format; not checked against the list of countries
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const guestNotFound = () => new DomainError('guest_not_found', 'Gost ne postoji.', 404);
const stayNotFound = () => new DomainError('stay_not_found', 'Boravak ne postoji.', 404);
const guestNotOnStay = () => new DomainError('guest_not_on_stay', 'Gost nije na ovom boravku.', 404);

function at<T>(path: string, read: () => T): T {
  try {
    return read();
  } catch {
    throw validationFailed(path);
  }
}

/**
 * The field rules of a guest, shared by POST/PATCH /guests, a guest added to
 * a stay and the holder of a booking (parseBookInput): names 1–100
 * characters, e-mail checked loosely, phone up to 50, language two lowercase
 * letters, note up to 2000. `prefix` names the field in errors
 * ('holder.firstName'). With `partial`, every field is optional (PATCH);
 * without `note`, a note is ignored (the holder has none). The identity fields
 * are read only with `identity` (today's date, for the birth date): elsewhere,
 * the holder of a booking a key makes included, they are ignored.
 */
export function parseGuestInput(
  raw: unknown,
  prefix = '',
  opts: { partial?: boolean; note?: boolean; identity?: { today: string } } = {},
): Partial<GuestInput> {
  const b: Body = asBody(raw);
  const out: Partial<GuestInput> = {};
  for (const field of ['firstName', 'lastName'] as const) {
    if (opts.partial && b[field] === undefined) continue;
    out[field] = at(prefix + field, () => requireText(b, field, 100));
  }
  const email = at(prefix + 'email', () => optionalText(b, 'email', EMAIL_MAX));
  if (email !== undefined) {
    if (email !== null && !EMAIL.test(email)) throw validationFailed(prefix + 'email');
    out.email = email;
  }
  const phone = at(prefix + 'phone', () => optionalText(b, 'phone', 50));
  if (phone !== undefined) out.phone = phone;
  const language = at(prefix + 'language', () => optionalText(b, 'language', 2));
  if (language !== undefined && language !== null) {
    if (!LANGUAGE.test(language)) throw validationFailed(prefix + 'language');
    out.language = language;
  } else if (language === null && opts.partial) {
    throw validationFailed(prefix + 'language');
  }
  if (opts.note !== false) {
    const note = at(prefix + 'note', () => optionalText(b, 'note', GUEST_NOTE_MAX));
    if (note !== undefined) out.note = note;
  }
  if (opts.identity) Object.assign(out, parseIdentity(b, prefix, opts.identity.today));
  return out;
}

/** The identity fields: absent stays undefined, null (or blank) clears. Errors name the field, never the value. */
function parseIdentity(b: Body, prefix: string, today: string): Partial<GuestInput> {
  const out: Partial<GuestInput> = {};
  const oneOf = <T extends string>(field: string, allowed: readonly T[]): T | null | undefined => {
    const v = b[field];
    if (v === undefined || v === null) return v;
    if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw validationFailed(prefix + field);
    return v as T;
  };
  const sex = oneOf('sex', SEXES);
  if (sex !== undefined) out.sex = sex;
  const documentType = oneOf('documentType', DOCUMENT_TYPES);
  if (documentType !== undefined) out.documentType = documentType;

  if (b.birthDate !== undefined) {
    if (b.birthDate === null) out.birthDate = null;
    else {
      const day = at(prefix + 'birthDate', () => requireDate(b, 'birthDate'));
      if (day > today || day < '1900-01-01') throw validationFailed(prefix + 'birthDate');
      out.birthDate = day;
    }
  }
  const citizenship = b.citizenship;
  if (citizenship === null) out.citizenship = null;
  else if (citizenship !== undefined) {
    if (typeof citizenship !== 'string' || !CITIZENSHIP.test(citizenship)) throw validationFailed(prefix + 'citizenship');
    out.citizenship = citizenship;
  }
  // The document number is measured in code points, as Postgres length() counts it (CHECK on document_last4, 0039):
  // optionalText counts UTF-16 units, so it only bounds the input here.
  for (const [field, max] of [['documentNumber', DOCUMENT_NUMBER_MAX * 2], ['address', ADDRESS_MAX]] as const) {
    const text = at(prefix + field, () => optionalText(b, field, max));
    if (text === undefined) continue;
    if (text !== null && CONTROL.test(text)) throw validationFailed(prefix + field);
    if (field === 'documentNumber' && text !== null && [...text].length > DOCUMENT_NUMBER_MAX) throw validationFailed(prefix + field);
    out[field] = text;
  }
  return out;
}

/** The last 4 code points of a document number of at least LAST4_MIN_LENGTH code points, else null. */
export function documentLast4(number: string): string | null {
  const chars = [...number];
  return chars.length >= LAST4_MIN_LENGTH ? chars.slice(-4).join('') : null;
}

type GuestRow = {
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  language: string;
  note: string | null;
  sex: string | null;
  birth_date: string | null;
  citizenship: string | null;
  document_type: string | null;
  document_number_set: boolean;
  document_last4: string | null;
  address: string | null;
};

// The sealed document number is never selected here: only whether it is set.
const GUEST_COLUMNS = sql`g.id, g.first_name, g.last_name, g.email::text AS email, g.phone, g.language, g.note,
  g.sex, g.birth_date::text AS birth_date, g.citizenship, g.document_type,
  (g.document_number_enc IS NOT NULL) AS document_number_set, g.document_last4, g.address`;

/**
 * A guest as the API answers it. An automation key (MCP) never gets the identity fields, on any route that answers
 * with a guest: the request context says whether the request came with a key (docs/contracts/eturista.md).
 */
function viewOf(r: GuestRow): GuestView {
  const base = {
    id: r.id,
    firstName: r.first_name,
    lastName: r.last_name,
    email: r.email,
    phone: r.phone,
    language: r.language,
    note: r.note,
  };
  if (requestContext.getStore()?.apiKey) return base;
  return {
    ...base,
    sex: r.sex,
    birthDate: r.birth_date,
    citizenship: r.citizenship,
    documentType: r.document_type,
    documentNumberSet: r.document_number_set,
    documentNumberLast4: r.document_last4,
    address: r.address,
  };
}

/**
 * The guests of the stays of one reservation, or of one stay: primary first,
 * then in the order they were added. Keyed by stay id. `eturista`: add the two
 * report statuses (the caller checks the licence for hotel.eturista).
 */
export async function stayGuestsOf(
  tx: Tx,
  propertyId: string,
  by: { reservationId: string } | { stayId: string },
  opts: { eturista: boolean },
): Promise<Map<string, StayGuestView[]>> {
  const where =
    'reservationId' in by
      ? sql`s.reservation_id = ${by.reservationId}`
      : sql`s.id = ${by.stayId}`;
  const { rows } = await tx.execute<
    GuestRow & { stay_id: string; is_primary: boolean; eturista_status: EturistaStatusValue; eturista_out_status: EturistaStatusValue }
  >(sql`
    SELECT sg.stay_id, sg.is_primary, sg.eturista_status, sg.eturista_out_status, ${GUEST_COLUMNS}
      FROM stay_guest sg
      JOIN stay s ON s.id = sg.stay_id AND s.property_id = sg.property_id
      JOIN guest g ON g.id = sg.guest_id AND g.property_id = sg.property_id
     WHERE sg.property_id = ${propertyId} AND ${where}
     ORDER BY sg.is_primary DESC, sg.added_at, g.id`);
  const out = new Map<string, StayGuestView[]>();
  for (const r of rows) {
    const list = out.get(r.stay_id) ?? [];
    const status = opts.eturista ? { eturistaStatus: r.eturista_status, eturistaOutStatus: r.eturista_out_status } : {};
    list.push({ ...viewOf(r), isPrimary: r.is_primary, ...status });
    out.set(r.stay_id, list);
  }
  return out;
}

type LockedStay = { id: string; status: string; adults: number; children: number };

@Injectable()
export class GuestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(LICENSING_CONFIG) private readonly config: LicensingConfig,
    private readonly eturista: EturistaService,
  ) {}

  /** First name, last name (either order), e-mail or phone containing `q`; % and _ match literally. At most 50. */
  async search(q: unknown): Promise<GuestView[]> {
    if (q !== undefined && (typeof q !== 'string' || q.trim().length > 100)) throw validationFailed('q');
    const term = typeof q === 'string' ? q.trim() : '';
    const propertyId = await this.property.id();
    let filter: SQL = sql``;
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      filter = sql`AND ((g.first_name || ' ' || g.last_name) ILIKE ${like} OR (g.last_name || ' ' || g.first_name) ILIKE ${like}
        OR g.email::text ILIKE ${like} OR g.phone ILIKE ${like})`;
    }
    const { rows } = await this.db.execute<GuestRow>(sql`
      SELECT ${GUEST_COLUMNS} FROM guest g
       WHERE g.property_id = ${propertyId} ${filter}
       ORDER BY g.last_name, g.first_name, g.id
       LIMIT ${SEARCH_LIMIT}`);
    return rows.map(viewOf);
  }

  async create(raw: unknown, actor: Actor): Promise<GuestView> {
    const input = parseGuestInput(raw) as GuestInput;
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const g = await this.insertGuest(tx, propertyId, input);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'guest.create',
        entity: 'guest',
        entityId: g.id,
        after: { firstName: g.firstName, lastName: g.lastName, language: g.language },
      });
      return g;
    });
  }

  async update(id: string, raw: unknown, actor: Actor): Promise<GuestView> {
    if (!isUuid(id)) throw guestNotFound();
    const patch = parseGuestInput(raw, '', { partial: true, identity: { today: this.clock().toISOString().slice(0, 10) } });
    // Sealed before the transaction: a server without HOTEL_SECRET_KEY refuses the number and changes nothing.
    const sealed = typeof patch.documentNumber === 'string' ? this.seal(patch.documentNumber) : null;
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<GuestRow>(
        sql`SELECT ${GUEST_COLUMNS} FROM guest g WHERE g.id = ${id} AND g.property_id = ${propertyId} FOR UPDATE`,
      );
      const row = rows[0];
      if (!row) throw guestNotFound();
      const before = viewOf(row);
      const current: Record<Exclude<keyof GuestInput, 'documentNumber'>, unknown> = {
        firstName: row.first_name,
        lastName: row.last_name,
        email: row.email,
        phone: row.phone,
        language: row.language,
        note: row.note,
        sex: row.sex,
        birthDate: row.birth_date,
        citizenship: row.citizenship,
        documentType: row.document_type,
        address: row.address,
      };
      const columns: Record<Exclude<keyof GuestInput, 'documentNumber'>, string> = {
        firstName: 'first_name',
        lastName: 'last_name',
        email: 'email',
        phone: 'phone',
        language: 'language',
        note: 'note',
        sex: 'sex',
        birthDate: 'birth_date',
        citizenship: 'citizenship',
        documentType: 'document_type',
        address: 'address',
      };
      // A new document number always counts as a change (the old one is sealed, not compared); null only when one is set.
      const fields = (Object.keys(patch) as Array<keyof GuestInput>).filter((k) =>
        k === 'documentNumber' ? patch.documentNumber !== null || row.document_number_set : patch[k] !== current[k],
      );
      if (fields.length === 0) return before;
      const sets = fields.flatMap((k) => {
        if (k !== 'documentNumber') return [sql`${sql.identifier(columns[k])} = ${patch[k] ?? null}`];
        const number = patch.documentNumber ?? null;
        return [sql`document_number_enc = ${sealed}`, sql`document_last4 = ${number === null ? null : documentLast4(number)}`];
      });
      const { rows: updated } = await tx.execute<GuestRow>(sql`
        UPDATE guest g SET ${sql.join(sets, sql`, `)}
         WHERE g.id = ${id} AND g.property_id = ${propertyId}
         RETURNING ${GUEST_COLUMNS}`);
      const after = viewOf(updated[0]);
      // Field names only: e-mail, phone and identity values (document number included, sealed or not) stay out of the
      // audit trail.
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'guest.update',
        entity: 'guest',
        entityId: id,
        before: { firstName: before.firstName, lastName: before.lastName },
        after: { firstName: after.firstName, lastName: after.lastName, fields },
      });
      return after;
    });
  }

  /**
   * Puts a guest on a stay: an existing one (`guestId`) or a new one
   * (`guest`, created here). The stay must be expected or in house
   * (409 stay_not_editable); the stay holds at most adults + children guests
   * (422 too_many_guests); a guest is on a stay once (409 guest_already_on_stay).
   */
  async addToStay(stayId: string, raw: unknown, actor: Actor): Promise<StayGuestView[]> {
    if (!isUuid(stayId)) throw stayNotFound();
    const b = asBody(raw);
    let guestId: string | null = null;
    let input: GuestInput | null = null;
    if (b.guestId !== undefined) {
      if (typeof b.guestId !== 'string' || !isUuid(b.guestId)) throw validationFailed('guestId');
      guestId = b.guestId.toLowerCase();
    } else if (b.guest !== undefined) {
      input = parseGuestInput(b.guest, 'guest.') as GuestInput;
    } else {
      throw validationFailed('guestId', 'Navedite postojećeg gosta (guestId) ili novog gosta (guest).');
    }
    const propertyId = await this.property.id();

    return this.db.transaction(async (tx) => {
      const stay = await this.lockEditableStay(tx, propertyId, stayId);
      if (guestId) {
        const { rows } = await tx.execute<{ id: string }>(
          sql`SELECT id FROM guest WHERE id = ${guestId} AND property_id = ${propertyId}`,
        );
        if (!rows[0]) throw guestNotFound();
        const { rows: on } = await tx.execute(
          sql`SELECT 1 FROM stay_guest WHERE property_id = ${propertyId} AND stay_id = ${stayId} AND guest_id = ${guestId}`,
        );
        if (on[0]) throw new DomainError('guest_already_on_stay', 'Gost je već na ovom boravku.', 409, { guestId });
      }
      const { rows: counted } = await tx.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM stay_guest WHERE property_id = ${propertyId} AND stay_id = ${stayId}`,
      );
      const limit = stay.adults + stay.children;
      if (counted[0].n + 1 > limit) {
        throw new DomainError('too_many_guests', `Na boravku može biti najviše ${limit} gostiju.`, 422, { limit });
      }
      const created = input ? await this.insertGuest(tx, propertyId, input) : null;
      const id = created ? created.id : guestId!;
      await tx.execute(sql`
        INSERT INTO stay_guest (property_id, stay_id, guest_id, is_primary)
        VALUES (${propertyId}, ${stayId}, ${id}, false)`);
      // A guest added after check-in starts the check-in report as the others did at check-in (e-Turista).
      if (stay.status === 'in_house') await this.eturista.onGuestAdded(tx, propertyId, stayId, id);
      if (created) {
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'guest.create',
          entity: 'guest',
          entityId: id,
          after: { firstName: created.firstName, lastName: created.lastName, language: created.language },
        });
      }
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'stay.guest_add',
        entity: 'stay',
        entityId: stayId,
        after: { guestId: id },
      });
      return this.guestsOfStay(tx, propertyId, stayId);
    });
  }

  /** Takes a guest off a stay (the guest record stays). The primary guest cannot go: 409 primary_guest_required. */
  async removeFromStay(stayId: string, guestId: string, actor: Actor): Promise<StayGuestView[]> {
    if (!isUuid(stayId)) throw stayNotFound();
    if (!isUuid(guestId)) throw guestNotOnStay();
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      await this.lockEditableStay(tx, propertyId, stayId);
      const row = await this.stayGuest(tx, propertyId, stayId, guestId);
      if (row.is_primary) {
        throw new DomainError('primary_guest_required', 'Nosilac boravka se ne može ukloniti; prvo odredite drugog nosioca.', 409);
      }
      // A guest reported to e-Turista stays on the stay: deleting the row would lose the report (owner decision Q4).
      if (row.eturista_status === 'sent') {
        throw new DomainError('guest_reported_eturista', 'Gost je već prijavljen na e-Turistu i ne može se ukloniti sa boravka.', 409);
      }
      await tx.execute(
        sql`DELETE FROM stay_guest WHERE property_id = ${propertyId} AND stay_id = ${stayId} AND guest_id = ${guestId}`,
      );
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'stay.guest_remove',
        entity: 'stay',
        entityId: stayId,
        before: { guestId },
      });
      return this.guestsOfStay(tx, propertyId, stayId);
    });
  }

  /** Makes a guest of the stay its primary guest, in one transaction: the old one is cleared first. */
  async setPrimary(stayId: string, guestId: string, actor: Actor): Promise<StayGuestView[]> {
    if (!isUuid(stayId)) throw stayNotFound();
    if (!isUuid(guestId)) throw guestNotOnStay();
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      await this.lockEditableStay(tx, propertyId, stayId);
      const row = await this.stayGuest(tx, propertyId, stayId, guestId);
      if (!row.is_primary) {
        // Two statements: the partial unique index (one primary per stay) is
        // not deferrable, so the old primary is cleared before the new is set.
        const { rows: old } = await tx.execute<{ guest_id: string }>(sql`
          UPDATE stay_guest SET is_primary = false
           WHERE property_id = ${propertyId} AND stay_id = ${stayId} AND is_primary
           RETURNING guest_id`);
        await tx.execute(sql`
          UPDATE stay_guest SET is_primary = true
           WHERE property_id = ${propertyId} AND stay_id = ${stayId} AND guest_id = ${guestId}`);
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'stay.guest_primary',
          entity: 'stay',
          entityId: stayId,
          before: { guestId: old[0]?.guest_id ?? null },
          after: { guestId },
        });
      }
      return this.guestsOfStay(tx, propertyId, stayId);
    });
  }

  /**
   * Gives a stay without a primary guest its reservation's holder as primary
   * (check-in, Task 5). A holder already on the stay becomes primary; a stay
   * that has one is left alone. Call inside the caller's transaction, with the
   * reservation row locked.
   */
  async ensurePrimary(tx: Tx, propertyId: string, stayId: string): Promise<void> {
    await tx.execute(sql`
      INSERT INTO stay_guest (property_id, stay_id, guest_id, is_primary)
      SELECT s.property_id, s.id, r.holder_guest_id, true
        FROM stay s JOIN reservation r ON r.id = s.reservation_id AND r.property_id = s.property_id
       WHERE s.id = ${stayId} AND s.property_id = ${propertyId}
         AND NOT EXISTS (SELECT 1 FROM stay_guest x WHERE x.property_id = s.property_id AND x.stay_id = s.id AND x.is_primary)
      ON CONFLICT (stay_id, guest_id) DO UPDATE SET is_primary = true`);
  }

  // ---- helpers ----

  private seal(documentNumber: string): string {
    const box = this.config.secretBox;
    if (!box) throw new DomainError('licensing_not_configured', 'Licenciranje na serveru nije podešeno.', 503);
    return box.seal(documentNumber);
  }

  private async insertGuest(tx: Tx, propertyId: string, g: GuestInput): Promise<GuestView> {
    const { rows } = await tx.execute<GuestRow>(sql`
      INSERT INTO guest AS g (property_id, first_name, last_name, email, phone, language, note)
      VALUES (${propertyId}, ${g.firstName}, ${g.lastName}, ${g.email ?? null}, ${g.phone ?? null}, ${g.language ?? 'sr'}, ${g.note ?? null})
      RETURNING ${GUEST_COLUMNS}`);
    return viewOf(rows[0]);
  }

  /** Locks the stay's reservation, then the stay; 404 stay_not_found, 409 stay_not_editable unless expected or in house. */
  private async lockEditableStay(tx: Tx, propertyId: string, stayId: string): Promise<LockedStay> {
    const { rows: found } = await tx.execute<{ reservation_id: string }>(
      sql`SELECT reservation_id FROM stay WHERE id = ${stayId} AND property_id = ${propertyId}`,
    );
    if (!found[0]) throw stayNotFound();
    await tx.execute(
      sql`SELECT id FROM reservation WHERE id = ${found[0].reservation_id} AND property_id = ${propertyId} FOR UPDATE`,
    );
    const { rows } = await tx.execute<LockedStay>(
      sql`SELECT id, status, adults, children FROM stay WHERE id = ${stayId} AND property_id = ${propertyId} FOR UPDATE`,
    );
    const stay = rows[0];
    if (stay.status !== 'expected' && stay.status !== 'in_house') {
      throw new DomainError('stay_not_editable', 'Gosti se ne mogu menjati na boravku u ovom stanju.', 409, {
        status: stay.status,
      });
    }
    return stay;
  }

  private async stayGuest(tx: Tx, propertyId: string, stayId: string, guestId: string): Promise<{ is_primary: boolean; eturista_status: string }> {
    const { rows } = await tx.execute<{ is_primary: boolean; eturista_status: string }>(sql`
      SELECT is_primary, eturista_status FROM stay_guest
       WHERE property_id = ${propertyId} AND stay_id = ${stayId} AND guest_id = ${guestId}
         FOR UPDATE`);
    if (!rows[0]) throw guestNotOnStay();
    return rows[0];
  }

  private async guestsOfStay(tx: Tx, propertyId: string, stayId: string): Promise<StayGuestView[]> {
    return (await stayGuestsOf(tx, propertyId, { stayId }, { eturista: this.eturista.showsStatus() })).get(stayId) ?? [];
  }
}
