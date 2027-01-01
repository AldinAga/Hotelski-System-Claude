import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { asBody, isUuid, optionalText, requireDate, requireOneOf, validationFailed } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { localDate } from '../inventory/inventory.service';
import { LicenceService } from '../licensing/licence.service';
import { LICENSING_CONFIG, type LicensingConfig } from '../licensing/licensing.config';
import { LOCKING_SUBSCRIPTION_STATUSES } from '../licensing/safe-mode';
import type { Actor } from '../reservations/reservations.service';
import {
  ETURISTA_KINDS,
  ETURISTA_STATUSES,
  ExportProvider,
  REPORT_FIELDS,
  type EturistaKind,
  type EturistaRow,
  type EturistaStatus,
  type ExportBundle,
  type ExportRow,
  type ReportField,
} from './eturista-provider';

export const ETURISTA_MODULE = 'hotel.eturista';

// e-Turista (spec 5.4, 13.1; docs/contracts/eturista.md): the status of each guest of a stay towards the portal, for
// the check-in report (stay_guest.eturista_status) and the check-out report (eturista_out_status), the list the front
// desk works from and the export it types into the portal by hand.
//
// Rules the code keeps:
// - The hooks never refuse a check-in or check-out (R7): each is one plain UPDATE inside the caller's transaction,
//   no decryption, no validation, nothing that can throw on guest data.
// - Identity values (sex, birth date, citizenship, document, address) never go into a log, the audit trail, an error
//   message or the list; the list names missing fields only. The document number is opened only for the export.
// - Every query carries the property of PropertyContext, never one from the request.
// - mark locks the stay_guest row (FOR UPDATE), not the reservation: a report status is not a booking change and does
//   not move reservation.version. The check-out hook updates the same row, so the two serialise on it.

/** The reason written on the check-in report of a guest whose unit its owner reports (owner decision Q1, 28.12.2026). */
export const OWNER_REPORTS = 'Prijavu radi vlasnik';
const MARK_REFERENCE_MAX = 100;
const MARK_NOTE_MAX = 500;

const stayGuestNotFound = () => new DomainError('stay_guest_not_found', 'Gost nije na tom boravku.', 404);

type RowData = {
  stay_id: string;
  guest_id: string;
  number: string;
  guest_name: string;
  unit_name: string | null;
  eturista_object_id: string | null;
  status: EturistaStatus;
  arrival: string;
  departure: string;
  reference: string | null;
  note: string | null;
  sex: string | null;
  birth_date: string | null;
  citizenship: string | null;
  document_type: string | null;
  document_number_enc: string | null;
  address: string | null;
};

/** The columns of one kind of report. */
function columnsOf(kind: EturistaKind): { status: SQL; reference: SQL; day: SQL } {
  return kind === 'check_in'
    ? { status: sql`sg.eturista_status`, reference: sql`sg.eturista_checkin_ref`, day: sql`s.checked_in_business_date` }
    : { status: sql`sg.eturista_out_status`, reference: sql`sg.eturista_checkout_ref`, day: sql`s.checked_out_business_date` };
}

function missingOf(r: RowData): ReportField[] {
  const values: Record<ReportField, unknown> = {
    sex: r.sex,
    birthDate: r.birth_date,
    citizenship: r.citizenship,
    documentType: r.document_type,
    documentNumber: r.document_number_enc,
    address: r.address,
  };
  return REPORT_FIELDS.filter((f) => values[f] === null);
}

function rowOf(r: RowData, kind: EturistaKind, redact = false): EturistaRow {
  return {
    stayGuestId: `${r.stay_id}.${r.guest_id}`,
    stayId: r.stay_id,
    reservationNumber: r.number,
    guestName: r.guest_name,
    unitName: r.unit_name,
    eturistaObjectId: r.eturista_object_id,
    kind,
    status: r.status,
    arrival: r.arrival,
    departure: r.departure,
    missingFields: missingOf(r),
    reference: redact ? null : r.reference,
    note: redact ? null : r.note,
  };
}

/** `<stayId>.<guestId>`, both UUIDs, lower case; anything else is not a guest of a stay (404). */
function parseStayGuestId(raw: string): { stayId: string; guestId: string } {
  const parts = raw.split('.');
  if (parts.length !== 2 || !isUuid(parts[0]) || !isUuid(parts[1])) throw stayGuestNotFound();
  return { stayId: parts[0].toLowerCase(), guestId: parts[1].toLowerCase() };
}

@Injectable()
export class EturistaService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly licence: LicenceService,
    @Inject(LICENSING_CONFIG) private readonly config: LicensingConfig,
  ) {}

  /** Whether answers with the guests of a stay carry their report statuses (licenceIncludes: reading works in safe mode). */
  showsStatus(): boolean {
    return this.licence.licenceIncludes(ETURISTA_MODULE);
  }

  // ---- hooks (inside the caller's transaction) ----

  /** Check-in: the guests of the stay start their check-in report (see initialStatus). */
  async onCheckIn(tx: Tx, propertyId: string, stayId: string): Promise<void> {
    await this.initialStatus(tx, propertyId, stayId, null);
  }

  /** A guest put on a stay that is already in the house: the same start as at check-in, for that guest only. */
  async onGuestAdded(tx: Tx, propertyId: string, stayId: string, guestId: string): Promise<void> {
    await this.initialStatus(tx, propertyId, stayId, guestId);
  }

  /**
   * An in-house guest moved to another unit (StayUnitMoveService, after stay.unit_id changed): when the two units have
   * different reporters (unit.registration_party), the check-in reports that are not sent follow the new unit. Into an
   * owner's unit: not_required with OWNER_REPORTS. Into the hotel's unit: a report that was not_required only because
   * the owner reported (OWNER_REPORTS) becomes pending again; one the front desk decided with its own reason stays.
   */
  async onUnitMoved(tx: Tx, propertyId: string, stayId: string, fromUnitId: string, toUnitId: string): Promise<void> {
    if (!this.licence.isModuleEnabled(ETURISTA_MODULE)) return;
    const { rows } = await tx.execute<{ id: string; registration_party: string }>(
      sql`SELECT id, registration_party FROM unit WHERE property_id = ${propertyId} AND id IN (${fromUnitId}, ${toUnitId})`,
    );
    const from = rows.find((u) => u.id === fromUnitId)?.registration_party;
    const to = rows.find((u) => u.id === toUnitId)?.registration_party;
    if (!from || !to || from === to) return;
    if (to === 'owner') {
      await tx.execute(sql`
        UPDATE stay_guest SET eturista_status = 'not_required', eturista_note = ${OWNER_REPORTS}
         WHERE property_id = ${propertyId} AND stay_id = ${stayId} AND eturista_status <> 'sent'`);
    } else {
      await tx.execute(sql`
        UPDATE stay_guest SET eturista_status = 'pending', eturista_note = NULL
         WHERE property_id = ${propertyId} AND stay_id = ${stayId}
           AND eturista_status = 'not_required' AND eturista_note = ${OWNER_REPORTS}`);
    }
  }

  /**
   * Check-out: a guest whose check-in was reported (sent) now owes a check-out report (pending); the others keep
   * not_required. licenceIncludes, not isModuleEnabled: check-out works in safe mode, and so must this (spec 9).
   * A check-out report already decided (anything but the default not_required) is left alone.
   */
  async onCheckOut(tx: Tx, propertyId: string, stayId: string): Promise<void> {
    if (!this.licence.licenceIncludes(ETURISTA_MODULE)) return;
    // The stay's guest rows are locked first, so a mark of the check-in that runs at the same time either finished
    // before (this UPDATE sees its sent) or waits for this commit and then reads the stay as checked_out (mark).
    await tx.execute(sql`SELECT 1 FROM stay_guest WHERE property_id = ${propertyId} AND stay_id = ${stayId} FOR UPDATE`);
    await tx.execute(sql`
      UPDATE stay_guest SET eturista_out_status = 'pending'
       WHERE property_id = ${propertyId} AND stay_id = ${stayId}
         AND eturista_status = 'sent' AND eturista_out_status = 'not_required'`);
  }

  /**
   * With the module, an undecided row (pending, or not_required without a note: written before migration 0039, or
   * while the module was off) becomes pending, or not_required with the reason OWNER_REPORTS when the stay's unit is
   * reported by its owner (unit.registration_party, migration 0041); a row the front desk already decided (sent,
   * failed, not_required with a note) keeps its status. Without the module the hotel does not report through this
   * system: pending (the column default since 0039) becomes not_required, so the list and the business-day count
   * never fill with guests nobody could report.
   */
  private async initialStatus(tx: Tx, propertyId: string, stayId: string, guestId: string | null): Promise<void> {
    if (this.licence.isModuleEnabled(ETURISTA_MODULE)) {
      const guest = guestId ? sql`AND sg.guest_id = ${guestId}` : sql``;
      await tx.execute(sql`
        UPDATE stay_guest sg
           SET eturista_status = CASE WHEN u.registration_party = 'owner' THEN 'not_required' ELSE 'pending' END,
               eturista_note = CASE WHEN u.registration_party = 'owner' THEN ${OWNER_REPORTS} ELSE sg.eturista_note END
          FROM stay s JOIN unit u ON u.property_id = s.property_id AND u.id = s.unit_id
         WHERE s.property_id = sg.property_id AND s.id = sg.stay_id
           AND sg.property_id = ${propertyId} AND sg.stay_id = ${stayId} ${guest}
           AND (sg.eturista_status = 'pending' OR (sg.eturista_status = 'not_required' AND sg.eturista_note IS NULL))`);
    } else {
      const guest = guestId ? sql`AND guest_id = ${guestId}` : sql``;
      await tx.execute(sql`
        UPDATE stay_guest SET eturista_status = 'not_required'
         WHERE property_id = ${propertyId} AND stay_id = ${stayId} ${guest} AND eturista_status = 'pending'`);
    }
  }

  // ---- list and export ----

  /**
   * The rows of `kind` for `day` (default: the open business day, else today): every row whose event (check-in or
   * check-out business day) is that day, whatever its status, and the older ones still pending or failed. Reads only.
   */
  async queue(query: unknown): Promise<EturistaRow[]> {
    const { day, kind } = this.parseQuery(query);
    const propertyId = await this.property.id();
    // Under a suspended or cancelled subscription, or a revoked installation, the list stays readable (eturista.view in
    // SUSPENDED_STILL_ALLOWED, owner decision 28.12.2026) for the guests in the house only, as @InHouseRead: check-in
    // reports of stays in the house, check-out reports of stays that left on the open business day; no note, no reference.
    const houseOnly = this.lockedLicence();
    const scope = this.stayScope(propertyId, kind, houseOnly);
    return this.db.transaction(
      async (tx) => {
        const filter = this.dayFilter(kind, day ?? (await this.defaultDay(tx, propertyId)));
        const rows = await this.select(tx, propertyId, kind, sql`${filter} ${scope}`);
        return rows.map((r) => rowOf(r, kind, houseOnly));
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /**
   * The same rows as queue, with the identity values and the document number opened, grouped by the portal's
   * object id (ExportProvider). The only place the number leaves the server. Audited as eturista.export with who,
   * day, kind and the row count, nothing about the guests.
   */
  async export(query: unknown, actor: Actor): Promise<ExportBundle> {
    const { day: asked, kind } = this.parseQuery(query);
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const day = asked ?? (await this.defaultDay(tx, propertyId));
      const provider = new ExportProvider(async (d, k) =>
        (await this.select(tx, propertyId, k, this.dayFilter(k, d))).map((r) => this.exportRowOf(r, k)),
      );
      const bundle = await provider.export(day, kind);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'eturista.export',
        entity: 'property',
        entityId: propertyId,
        after: { day, kind, rows: bundle.objects.reduce((n, o) => n + o.rows.length, 0) },
      });
      return bundle;
    });
  }

  // ---- marking ----

  /**
   * Sets the status of one guest's report by hand. sent is final (409 eturista_status_final); a check-out report
   * needs the check-in report sent or not_required first (409 eturista_not_reported); not_required needs a note
   * (422). Marking a check-in as sent requires an arrived stay; a check-out cannot be marked sent while in house.
   * failed can be marked again, that is how a report is retried (owner decision E6). Reporting a check-in as
   * sent after the guest left opens the check-out report too (pending), as the check-out hook would have.
   */
  async mark(kind: EturistaKind, stayGuestId: string, body: unknown, actor: Actor): Promise<EturistaRow> {
    const { stayId, guestId } = parseStayGuestId(stayGuestId);
    const b = asBody(body);
    const status = requireOneOf(b, 'status', ETURISTA_STATUSES);
    const reference = optionalText(b, 'reference', MARK_REFERENCE_MAX);
    const note = optionalText(b, 'note', MARK_NOTE_MAX);
    // The reason is given with this mark: an older note (say, of a failed attempt) is not a reason for not_required.
    if (status === 'not_required' && (note === undefined || note === null)) throw validationFailed('note');
    const propertyId = await this.property.id();
    const houseOnly = this.lockedLicence();
    const scope = this.stayScope(propertyId, kind, houseOnly);
    const guestFilter = sql`sg.stay_id = ${stayId} AND sg.guest_id = ${guestId}`;

    return this.db.transaction(async (tx) => {
      const { rows: locked } = await tx.execute<{ eturista_status: EturistaStatus; eturista_out_status: EturistaStatus }>(sql`
        SELECT sg.eturista_status, sg.eturista_out_status FROM stay_guest sg
        JOIN stay s ON s.property_id = sg.property_id AND s.id = sg.stay_id
         WHERE sg.property_id = ${propertyId} AND ${guestFilter} ${scope}
           FOR UPDATE OF sg`);
      const row = locked[0];
      if (!row) throw stayGuestNotFound();
      const current = kind === 'check_in' ? row.eturista_status : row.eturista_out_status;
      if (current === 'sent') {
        throw new DomainError('eturista_status_final', 'Prijava je već uneta na e-Turistu i više se ne menja.', 409, { kind, status: current });
      }
      if (kind === 'check_out' && row.eturista_status !== 'sent' && row.eturista_status !== 'not_required') {
        throw new DomainError('eturista_not_reported', 'Odjava se beleži tek kad je prijava gosta uneta na e-Turistu.', 409, {
          checkInStatus: row.eturista_status,
        });
      }
      // Read after the row lock: a check-out that locked the stay's guest rows first (onCheckOut) has committed by
      // now, so its checked_out is seen here (and its hook saw this row before the change).
      const { rows: stays } = await tx.execute<{ status: string }>(
        sql`SELECT status FROM stay WHERE id = ${stayId} AND property_id = ${propertyId}`,
      );
      const stayStatus = stays[0]?.status;
      if (kind === 'check_out' && status === 'sent' && stayStatus === 'in_house') {
        throw new DomainError('eturista_guest_in_house', 'Gost je još u objektu; odjava na e-Turisti se unosi posle odjave gosta.', 409);
      }

      const cols = kind === 'check_in' ? { status: 'eturista_status', ref: 'eturista_checkin_ref' } : { status: 'eturista_out_status', ref: 'eturista_checkout_ref' };
      const sets: SQL[] = [sql`${sql.identifier(cols.status)} = ${status}`];
      if (reference !== undefined) sets.push(sql`${sql.identifier(cols.ref)} = ${reference}`);
      if (note !== undefined) sets.push(sql`eturista_note = ${note}`);
      // One way or the other the check-out report opens: the hook saw sent, or this sees checked_out.
      if (kind === 'check_in' && status === 'sent' && stayStatus === 'checked_out' && row.eturista_out_status === 'not_required') {
        sets.push(sql`eturista_out_status = 'pending'`);
      }
      const arrived = kind === 'check_in' && status === 'sent' ? sql`AND s.status IN ('in_house', 'checked_out')` : sql``;
      const { rows: updated } = await tx.execute(sql`
        UPDATE stay_guest sg SET ${sql.join(sets, sql`, `)}
          FROM stay s
         WHERE s.property_id = sg.property_id AND s.id = sg.stay_id
           AND sg.property_id = ${propertyId} AND ${guestFilter} ${scope} ${arrived}
        RETURNING sg.guest_id`);
      if (updated.length === 0) {
        if (!houseOnly && kind === 'check_in' && status === 'sent') {
          throw new DomainError('eturista_guest_not_checked_in', 'Prijava na e-Turisti se unosi posle prijave gosta u objekat.', 409);
        }
        throw stayGuestNotFound();
      }
      const [view] = await this.select(tx, propertyId, kind, sql`${guestFilter} ${scope}`);
      if (!view) throw stayGuestNotFound();
      // Who, which guest, which report, from and to: no reference, no note, no identity value.
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'eturista.mark',
        entity: 'stay',
        entityId: stayId,
        before: { guestId, kind, status: current },
        after: { guestId, kind, status },
      });
      return rowOf(view, kind, houseOnly);
    });
  }

  // ---- business day ----

  /**
   * Reports still owed for stays checked in (or out) on or before `day`: pending or failed, check-in and check-out
   * counted apart. Null without the module in the licence (licenceIncludes: the day screen reads in safe mode too).
   */
  async unsentCount(q: Pick<Db, 'execute'>, propertyId: string, day: string): Promise<number | null> {
    if (!this.licence.licenceIncludes(ETURISTA_MODULE)) return null;
    const { rows } = await q.execute<{ n: number }>(sql`
      SELECT (
        count(*) FILTER (WHERE sg.eturista_status IN ('pending', 'failed') AND s.checked_in_business_date <= ${day}::date)
        + count(*) FILTER (WHERE sg.eturista_out_status IN ('pending', 'failed') AND s.checked_out_business_date <= ${day}::date)
      )::int AS n
        FROM stay_guest sg
        JOIN stay s ON s.property_id = sg.property_id AND s.id = sg.stay_id
       WHERE sg.property_id = ${propertyId}`);
    return rows[0].n;
  }

  // ---- helpers ----

  /** The licence locks reading (revoked installation, or a suspended or cancelled subscription), as LicenceGuard sees it. */
  private lockedLicence(): boolean {
    if (this.licence.isRevoked()) return true;
    const evaluation = this.licence.evaluation();
    return evaluation?.state === 'EXPIRED' && LOCKING_SUBSCRIPTION_STATUSES.has(evaluation.payload.subscription_status);
  }

  /** The same stay scope for listing and marking a report under a locked licence. */
  private stayScope(propertyId: string, kind: EturistaKind, houseOnly: boolean): SQL {
    if (!houseOnly) return sql``;
    if (kind === 'check_in') return sql`AND s.status = 'in_house'`;
    return sql`AND s.checked_out_business_date = (SELECT day FROM business_day WHERE property_id = ${propertyId} AND status = 'open')`;
  }

  private parseQuery(query: unknown): { day: string | undefined; kind: EturistaKind } {
    const q = asBody(query);
    const day = q.day === undefined ? undefined : requireDate(q, 'day');
    const kind = q.kind === undefined ? 'check_in' : requireOneOf(q, 'kind', ETURISTA_KINDS);
    return { day, kind };
  }

  private dayFilter(kind: EturistaKind, day: string): SQL {
    const c = columnsOf(kind);
    return sql`${c.day} IS NOT NULL
      AND (${c.day} = ${day}::date OR (${c.day} < ${day}::date AND ${c.status} IN ('pending', 'failed')))`;
  }

  private async select(tx: Pick<Db, 'execute'>, propertyId: string, kind: EturistaKind, where: SQL): Promise<RowData[]> {
    const c = columnsOf(kind);
    const { rows } = await tx.execute<RowData>(sql`
      SELECT sg.stay_id, sg.guest_id, r.number, g.first_name || ' ' || g.last_name AS guest_name,
             u.name AS unit_name, u.eturista_object_id, ${c.status} AS status,
             s.arrival::text AS arrival, s.departure::text AS departure, ${c.reference} AS reference, sg.eturista_note AS note,
             g.sex, g.birth_date::text AS birth_date, g.citizenship, g.document_type, g.document_number_enc, g.address
        FROM stay_guest sg
        JOIN stay s ON s.property_id = sg.property_id AND s.id = sg.stay_id
        JOIN reservation r ON r.property_id = s.property_id AND r.id = s.reservation_id
        JOIN guest g ON g.property_id = sg.property_id AND g.id = sg.guest_id
        LEFT JOIN unit u ON u.property_id = s.property_id AND u.id = s.unit_id
       WHERE sg.property_id = ${propertyId} AND ${where}
       ORDER BY u.eturista_object_id NULLS LAST, u.name NULLS LAST, r.number, sg.is_primary DESC, g.last_name, g.first_name, g.id`);
    return rows;
  }

  /** The export row: identity values, the number opened with the server key (503 without it, like sealing). */
  private exportRowOf(r: RowData, kind: EturistaKind): ExportRow {
    let documentNumber: string | null = null;
    if (r.document_number_enc !== null) {
      const box = this.config.secretBox;
      if (!box) throw new DomainError('licensing_not_configured', 'Licenciranje na serveru nije podešeno.', 503);
      documentNumber = box.open(r.document_number_enc);
    }
    return {
      ...rowOf(r, kind),
      fields: {
        sex: r.sex,
        birthDate: r.birth_date,
        citizenship: r.citizenship,
        documentType: r.document_type,
        documentNumber,
        address: r.address,
      },
    };
  }

  /** The open business day; without one the property's calendar date now (CLOCK, property timezone). */
  private async defaultDay(tx: Tx, propertyId: string): Promise<string> {
    const { rows: open } = await tx.execute<{ day: string }>(sql`
      SELECT day::text AS day FROM business_day WHERE property_id = ${propertyId} AND status = 'open'`);
    if (open[0]) return open[0].day;
    const { rows } = await tx.execute<{ timezone: string }>(sql`SELECT timezone FROM property WHERE id = ${propertyId}`);
    if (!rows[0]) throw new Error(`eturista: property ${propertyId} not found`);
    return localDate(this.clock(), rows[0].timezone);
  }
}
