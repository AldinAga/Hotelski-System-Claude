// e-Turista (spec 13.1): how the per-guest reports leave the hotel. Today only ExportProvider exists, the list the
// front desk types into the portal by hand (owner decision E1, 27.12.2026). A WebServiceProvider comes only with the
// ministry's documentation and a test account; nothing here sends anything anywhere.

export type EturistaKind = 'check_in' | 'check_out';
export const ETURISTA_KINDS: readonly EturistaKind[] = ['check_in', 'check_out'];
export const ETURISTA_STATUSES = ['pending', 'sent', 'failed', 'not_required'] as const;
export type EturistaStatus = (typeof ETURISTA_STATUSES)[number];

/** The identity fields a report uses, by API name (guest columns of migration 0039). */
export const REPORT_FIELDS = ['sex', 'birthDate', 'citizenship', 'documentType', 'documentNumber', 'address'] as const;
export type ReportField = (typeof REPORT_FIELDS)[number];

/** One guest of one stay, for one kind of report. Never carries an identity value: only the names of missing fields. */
export interface EturistaRow {
  /** `<stayId>.<guestId>`: stay_guest has no id of its own (primary key stay_id, guest_id). */
  stayGuestId: string;
  stayId: string;
  reservationNumber: string;
  guestName: string;
  unitName: string | null;
  eturistaObjectId: string | null;
  kind: EturistaKind;
  status: EturistaStatus;
  arrival: string;
  departure: string;
  /** Names of the empty identity fields. Reported, never enforced (owner decision E2). */
  missingFields: ReportField[];
  reference: string | null;
  note: string | null;
}

/** A row of the export: the same row plus the identity values, the document number opened. */
export type ExportRow = EturistaRow & { fields: Record<ReportField, string | null> };

export interface ExportBundle {
  day: string;
  kind: EturistaKind;
  /** One group per unit.eturista_object_id, in the order the rows came; units without one are the group null. */
  objects: Array<{ eturistaObjectId: string | null; rows: ExportRow[] }>;
}

export interface ETuristaProvider {
  readonly name: string;
  export(day: string, kind: EturistaKind): Promise<ExportBundle>;
}

/** The list for manual entry: the rows as they are, grouped by the portal's object id. */
export class ExportProvider implements ETuristaProvider {
  readonly name = 'export';

  constructor(private readonly rowsOf: (day: string, kind: EturistaKind) => Promise<ExportRow[]>) {}

  async export(day: string, kind: EturistaKind): Promise<ExportBundle> {
    const groups = new Map<string | null, ExportRow[]>();
    for (const row of await this.rowsOf(day, kind)) {
      const list = groups.get(row.eturistaObjectId) ?? [];
      list.push(row);
      groups.set(row.eturistaObjectId, list);
    }
    return { day, kind, objects: [...groups].map(([eturistaObjectId, rows]) => ({ eturistaObjectId, rows })) };
  }
}
