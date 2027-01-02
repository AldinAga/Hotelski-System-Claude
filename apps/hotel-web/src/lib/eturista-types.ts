import type { EturistaStatus } from './types';
import type { UserRole } from './use-role';

/** e-Turista list and export (hotel-api eturista-provider.ts, docs/contracts/eturista.md). */

export const ETURISTA_MODULE = 'hotel.eturista';
/** @Roles on /eturista in hotel-api: housekeeping sees no guests. */
export const ETURISTA_ROLES: ReadonlySet<UserRole> = new Set<UserRole>(['owner', 'manager', 'receptionist']);

export type EturistaKind = 'check_in' | 'check_out';
export type { EturistaStatus };
export type ReportField = 'sex' | 'birthDate' | 'citizenship' | 'documentType' | 'documentNumber' | 'address';

export interface EturistaRow {
  /** `<stayId>.<guestId>` */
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
  /** Names of the empty fields, never their values. */
  missingFields: ReportField[];
  reference: string | null;
  note: string | null;
}

export type ExportRow = EturistaRow & { fields: Record<ReportField, string | null> };

export interface ExportBundle {
  day: string;
  kind: EturistaKind;
  objects: Array<{ eturistaObjectId: string | null; rows: ExportRow[] }>;
}

export const KIND_LABEL: Record<EturistaKind, string> = { check_in: 'Prijave', check_out: 'Odjave' };

export const STATUS_LABEL: Record<EturistaStatus, string> = {
  pending: 'čeka',
  sent: 'uneto',
  failed: 'neuspelo',
  not_required: 'nije obavezno',
};

export const SEX_LABEL: Record<string, string> = { M: 'muški', F: 'ženski', X: 'drugo' };

export const DOCUMENT_TYPE_LABEL: Record<string, string> = {
  jmbg: 'JMBG',
  id_card: 'Lična karta',
  passport: 'Pasoš',
  other: 'Drugi dokument',
};

/** The heading of one object group: units without a portal object id come last, as the null group. */
export function objectLabel(id: string | null): string {
  return id === null ? 'Jedinice bez šifre objekta' : `Objekat ${id}`;
}

/** The flat queue grouped by eturistaObjectId in the order the rows came (the API sorts null last). */
export function groupByObject<T extends { eturistaObjectId: string | null }>(rows: T[]): Array<{ eturistaObjectId: string | null; rows: T[] }> {
  const groups = new Map<string | null, T[]>();
  for (const row of rows) groups.set(row.eturistaObjectId, [...(groups.get(row.eturistaObjectId) ?? []), row]);
  return [...groups].map(([eturistaObjectId, list]) => ({ eturistaObjectId, rows: list }));
}
