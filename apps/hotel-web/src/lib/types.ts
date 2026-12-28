// Shapes hotel-api returns (apps/hotel-api/src/**/*.service.ts views).

import type { IcalBlockEvent, IcalChannel } from './ical-types';

export interface LocalizedText {
  sr: string;
  en?: string;
}

export interface UnitType {
  id: string;
  code: string;
  name: LocalizedText;
  capacity: number;
  beds: string | null;
  description: Partial<LocalizedText> | null;
  active: boolean;
}

export interface Unit {
  id: string;
  name: string;
  unitTypeId: string | null;
  address: string | null;
  municipality: string | null;
  eturistaObjectId: string | null;
  /** Who reports the unit's guests to e-Turista (API since migration 0041; the settings screen is Task 10). */
  registrationParty?: 'owner' | 'operator';
  active: boolean;
  cleanliness: 'clean' | 'dirty' | 'inspected';
}

export type BlockReason = 'maintenance' | 'owner_use' | 'other';

export interface UnitBlock {
  id: string;
  unitId: string;
  /** First blocked night. */
  from: string;
  /** Exclusive: the first free night. */
  to: string;
  /** 'channel' only on blocks read from the calendar (iCal, phase 4i); the block form never sends it. */
  reason: BlockReason | 'channel';
}

/**
 * GET /calendar bars carry their real dates: a stay or block may start
 * before the first requested day or end after the last. The grid clips them
 * for drawing (spanOf in components/calendar-grid.tsx).
 */
export type CalendarBar =
  | {
      kind: 'stay';
      stayId: string;
      /** reservationId, number and guest are null for housekeeping (no guest data). */
      reservationId: string | null;
      number: string | null;
      guest: string | null;
      arrival: string;
      departure: string;
      status: string;
      /** True only when an open iCal conflict names this stay or its reservation (phase 4i). */
      icalConflict?: boolean;
      /** The booked unit type (null for a stay without one). */
      unitTypeId?: string | null;
      /** The reservation's version for move-unit; null for housekeeping. Optional so older fixtures still type-check; the API always sends both. */
      version?: number | null;
      /** Only on a moved stay: the nights on this bar's unit, [from, to). arrival and departure stay the stay's own. */
      segment?: { from: string; to: string };
      /** Only on a moved stay: a unit the guest has left (past nights). */
      movedOut?: true;
    }
  | {
      kind: 'block';
      blockId: string;
      from: string;
      to: string;
      /** 'channel': nights taken on a channel through iCal (phase 4i); never offered in the block form. */
      reason: BlockReason | 'channel';
      /** Only on a channel block: the channels that hold it. */
      channels?: IcalChannel[];
      /** Only on a channel block: its unconverted events (empty for housekeeping). */
      events?: IcalBlockEvent[];
    };

export interface UnassignedStay {
  stayId: string;
  /** reservationId, number, guest and version are null for housekeeping (no guest data). */
  reservationId: string | null;
  number: string | null;
  guest: string | null;
  unitTypeId: string;
  arrival: string;
  departure: string;
  /** The reservation's version when the calendar was read: sent with assign-unit. */
  version: number | null;
}

export interface CalendarView {
  days: string[];
  availability: Array<{ scope: Scope; label: string; free: number[] }>;
  units: Array<{ id: string; name: string; unitTypeId: string | null; cleanliness: string; bars: CalendarBar[] }>;
  unassigned: UnassignedStay[];
}

export type ReservationStatus = 'requested' | 'confirmed' | 'cancelled' | 'no_show';
export type StayStatus = 'expected' | 'in_house' | 'checked_out' | 'cancelled' | 'no_show';

export interface PricedNight {
  day: string;
  priceMinor: number;
}

/** GET /guests and the guests of a stay (guests.service.ts). */
export interface Guest {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  language: string;
  note: string | null;
  /** e-Turista identity fields (guests.service.ts GuestView). The API never gives the document number back. */
  sex?: 'M' | 'F' | 'X' | null;
  birthDate?: string | null;
  citizenship?: string | null;
  documentType?: 'jmbg' | 'id_card' | 'passport' | 'other' | null;
  documentNumberSet?: boolean;
  documentNumberLast4?: string | null;
  address?: string | null;
}

export type EturistaStatus = 'pending' | 'sent' | 'failed' | 'not_required';
/** eturistaStatus and eturistaOutStatus come only when the licence carries hotel.eturista. */
export type StayGuest = Guest & { isPrimary: boolean; eturistaStatus?: EturistaStatus; eturistaOutStatus?: EturistaStatus };

/** GET /stays/:id/check-out-preview: what check-out would do now (stay-lifecycle.service.ts). */
export interface CheckOutPreview {
  businessDate: string;
  keptUntil: string;
  earlyDeparture: boolean;
  nightsToPost: Array<{ night: string; priceMinor: number }>;
  nightsToRelease: string[];
  balanceMinor: number;
}

/** GET /stays/:id/change-dates-preview (stay-dates.service.ts): what the new dates would do, nothing is written. */
export interface ChangeDatesPreview {
  businessDate: string;
  current: { arrival: string; departure: string };
  proposed: { arrival: string; departure: string };
  /** Nights priced today; the nights the stay already has keep their agreed price. */
  nightsToAdd: Array<{ night: string; priceMinor: number }>;
  nightsToRemove: string[];
  /** Nights to remove that already carry an accommodation line on the folio; not empty = the change is refused. */
  postedNights: string[];
  /** Price of the added nights minus the agreed price of the removed ones. */
  deltaMinor: number;
}

/** POST /stays/:id/move-unit (stay-unit-move.service.ts). */
export interface MoveUnitResult {
  stayId: string;
  fromUnitId: string;
  toUnitId: string;
  effectiveDay: string;
  version: number;
  /** Cleanliness of the target before the move: 'dirty' is allowed, the screen only warns. */
  targetCleanliness: string;
}

/** GET /stays/:id/folio and the lines and payments in it (folio.service.ts). Totals come from the server. */
export type FolioStatus = 'none' | 'open' | 'closed';

export interface FolioLine {
  id: string;
  kind: 'accommodation' | 'service' | 'fee' | 'correction' | string;
  description: string;
  amountMinor: number;
  vatRateBp: number | null;
  businessDate: string;
  night: string | null;
  sourceType: string;
  reversesLineId: string | null;
  /** The correction that reverses this line. */
  reversedBy: string | null;
  reason: string | null;
  createdAt: string;
  /** Made in training mode, or the correction of such a line (0045); absent on older answers: real. */
  training?: boolean;
}

export interface FolioPayment {
  id: string;
  method: PaymentMethod | string;
  amountMinor: number;
  businessDate: string;
  reference: string | null;
  reversesPaymentId: string | null;
  /** The payment that voids this one. */
  voidedBy: string | null;
  reason: string | null;
  createdAt: string;
  /** What the desk chose at the payment (0043); null or absent: nothing chosen. */
  receiptKind?: 'fiscal' | 'training' | 'non_fiscal' | null;
}

/** GET /settings/training-mode (training-mode.service.ts). */
export interface TrainingModeView {
  trainingMode: boolean;
  trainingAvailable: boolean;
  complianceMode: string | null;
  canChooseNonFiscal: boolean;
}

/** Printed on every document and screen issued in training mode. */
export const TRAINING_MARK = 'TEST REŽIM - OBUKA, NE VAŽI';
/** The label of a training receipt (fiscal contract, chat 5). */
export const TRAINING_RECEIPT = 'PROBNI RAČUN - NIJE PRAVI FISKALNI';
/** The mark of a training charge on the folio (0045): never part of the real turnover. */
export const TRAINING_LINE = 'PROBNO';

export interface Folio {
  /** null while the stay has no folio (nothing was charged or paid yet). */
  id: string | null;
  stayId: string;
  reservationId: string;
  status: FolioStatus;
  lines: FolioLine[];
  payments: FolioPayment[];
  chargesMinor: number;
  paymentsMinor: number;
  /** Charges minus payments; negative is a credit the guest has. */
  balanceMinor: number;
  /** Agreed nights not yet posted, for the pro forma and the check-out preview. */
  unpostedNights: Array<{ night: string; priceMinor: number }>;
  /** The VAT rates (basis points) a manual charge may carry. */
  vatRatesBp: number[];
  /** Set while fiscalisation is required but not switched on. */
  fiscalNotice: 'not_available_yet' | null;
}

export type PaymentMethod = 'cash' | 'card' | 'transfer';

export const PAYMENT_METHODS: Array<{ value: PaymentMethod; label: string }> = [
  { value: 'cash', label: 'Gotovina' },
  { value: 'card', label: 'Kartica' },
  { value: 'transfer', label: 'Virman' },
];

/** Offered only on a reservation that has a company; never refundable (hotel.b2b). */
export const COMPANY_ACCOUNT = { value: 'company_account', label: 'Na račun firme' } as const;

export function paymentMethodLabel(method: string): string {
  return [...PAYMENT_METHODS, COMPANY_ACCOUNT].find((m) => m.value === method)?.label ?? method;
}

export type DocumentKind = 'receipt' | 'proforma' | 'company_invoice';

/** GET /companies (companies.service.ts CompanyView). */
export interface Company {
  id: string;
  name: string;
  pib: string | null;
  registryNo: string | null;
  address: string | null;
  city: string | null;
  country: string;
  email: string | null;
  paymentTermsDays: number;
  sefEnabled: boolean;
  note: string | null;
  active: boolean;
  createdAt: string;
}

/** GET /documents/:id/sef (sef.service.ts). */
export interface SefSubmission {
  documentId: string;
  status: 'failed' | 'sent';
  reason: string | null;
  externalId: string | null;
  attempts: number;
  lastAttemptAt: string | null;
}

/** The snapshot a document was issued with (documents.service.ts). Seller fields can be null. */
export interface FolioDocumentContent {
  kind: DocumentKind;
  number: string;
  issuedAt: string;
  businessDate: string;
  notice: string;
  /** Since 0043; absent on older documents. */
  receiptKind?: 'proforma' | 'non_fiscal';
  /** 'NIJE FISKALNI RAČUN' on a pro forma, since 0043. */
  title?: string;
  /** The property was in training mode when the document was issued. */
  trainingMode?: boolean;
  seller: {
    legalName: string | null;
    taxId: string | null;
    /** A natural person's JMBG arrives masked. */
    registryId: string | null;
    address: string | null;
    postalCode: string | null;
    city: string | null;
    bankAccount: string | null;
    vatPayer: boolean;
  };
  guest: { name: string; email: string | null };
  reservation: { number: string; arrival: string; departure: string; unit: string | null };
  lines: Array<{
    description: string;
    night: string | null;
    amountMinor: number;
    vatRateBp: number | null;
    /** A night the pro forma expects but that is not posted yet. */
    expected: boolean;
  }>;
  payments: Array<{ method: string; amountMinor: number; businessDate: string }>;
  totalMinor: number;
  paidMinor: number;
  dueMinor: number;
  /** Customer snapshot of a company invoice (hotel.b2b); absent on receipts and pro formas. */
  company?: {
    id: string;
    name: string;
    pib: string | null;
    registryNo: string | null;
    address: string | null;
    city: string | null;
    country: string;
    paymentTermsDays: number;
    dueDate: string;
  };
  /** VAT contained in the prices, per rate; null when the seller is not a VAT payer or a line has no rate. */
  vat: Array<{ rateBp: number; baseMinor: number; vatMinor: number }> | null;
  /** Receipt issued with the tourist tax "van računa": the tax lines, outside `lines` and `totalMinor`; dueMinor includes them. */
  touristTaxBelow?: { lines: Array<{ description: string; amountMinor: number }>; totalMinor: number };
}

export interface FolioDocument {
  id: string;
  kind: DocumentKind;
  number: string;
  issuedAt: string;
  content: FolioDocumentContent;
}

export interface FolioDocumentItem {
  id: string;
  kind: DocumentKind;
  number: string;
  issuedAt: string;
}

export const DOCUMENT_KIND_LABELS: Record<DocumentKind, string> = {
  receipt: 'Nefiskalni račun',
  proforma: 'Predračun',
  company_invoice: 'Faktura',
};

export type OutboxStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'skipped';

/** GET /reservations/:id/messages (mail module). */
export interface ReservationMessage {
  id: string;
  template: 'reservation_confirmed' | 'reservation_cancelled';
  recipient: string | null;
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
  sentAt: string | null;
  history: Array<{ at: string; ok: boolean; error: string | null }>;
}

export type ReservationStay = Reservation['stays'][number];

export interface Reservation {
  id: string;
  number: string;
  status: ReservationStatus;
  source: string;
  channel: string | null;
  externalId: string | null;
  note: string | null;
  /** The company the reservation is billed to (hotel.b2b), or null. */
  companyId?: string | null;
  version: number;
  createdAt: string;
  /** The property's name (for the printed confirmation); absent from the in-house view of a suspended licence. */
  propertyName?: string;
  holder: { id: string; firstName: string; lastName: string; email: string | null; phone: string | null; language: string };
  stays: Array<{
    id: string;
    unitTypeId: string | null;
    unitId: string | null;
    arrival: string;
    departure: string;
    adults: number;
    children: number;
    ratePlanId: string;
    status: StayStatus;
    nights: PricedNight[];
    totalMinor: number;
    /** Primary guest first, then in the order they were added. */
    guests: StayGuest[];
  }>;
  totalMinor: number;
}

/** POST /reservations/quote */
export interface Quote {
  stays: Array<{ nights: PricedNight[]; totalMinor: number }>;
  totalMinor: number;
}

export const RESERVATION_STATUS_LABELS: Record<ReservationStatus, string> = {
  requested: 'Na upitu',
  confirmed: 'Potvrđena',
  cancelled: 'Otkazana',
  no_show: 'Gost nije došao',
};

export const STAY_STATUS_LABELS: Record<StayStatus, string> = {
  expected: 'Očekuje se',
  in_house: 'U objektu',
  checked_out: 'Odjavljen',
  cancelled: 'Otkazan',
  no_show: 'Nije došao',
};

export type Board = 'RO' | 'BB' | 'HB' | 'FB';

export interface RatePlan {
  id: string;
  code: string;
  name: LocalizedText;
  board: Board;
  cancellationPolicy: Record<string, unknown> | null;
  discount7Pct: number;
  discount30Pct: number;
  active: boolean;
}

export interface RateDay {
  day: string;
  priceMinor: number | null;
  closed: boolean;
}

export type Scope = { kind: 'unit_type' | 'unit'; id: string };

export const BLOCK_REASONS: Array<{ value: BlockReason; label: string }> = [
  { value: 'maintenance', label: 'Održavanje' },
  { value: 'owner_use', label: 'Korišćenje vlasnika' },
  { value: 'other', label: 'Drugo' },
];

export const BOARDS: Array<{ value: Board; label: string }> = [
  { value: 'RO', label: 'Samo smeštaj' },
  { value: 'BB', label: 'Noćenje s doručkom' },
  { value: 'HB', label: 'Polupansion' },
  { value: 'FB', label: 'Pun pansion' },
];

export function typeLabel(t: Pick<UnitType, 'code' | 'name'>): string {
  return `${t.code} – ${t.name.sr}`;
}

// Housekeeping (hotel-api housekeeping/*.service.ts).

export type Cleanliness = 'clean' | 'dirty' | 'inspected';

export const CLEANLINESS_LABELS: Record<Cleanliness, string> = {
  clean: 'Čista',
  dirty: 'Prljava',
  inspected: 'Pregledana',
};

export interface BoardRow {
  unitId: string;
  name: string;
  cleanliness: Cleanliness;
  openTask: { id: string; kind: 'checkout' | 'manual'; note: string | null } | null;
  stay: { stayId: string; departure: string; departsToday: boolean; guest: string | null } | null;
}

export interface Cleaner {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
}

/** A POS device (GET /pos/devices); the credential is never in the list. */
export interface PosDevice {
  id: string;
  name: string;
  createdAt: string;
  revokedAt: string | null;
}

/** What a cleaner sees on her link (GET /public/cleaning/:token). */
export interface CleanerTasks {
  cleaner: string;
  tasks: Array<{ id: string; unitName: string; kind: 'checkout' | 'manual'; note: string | null; createdOn: string }>;
}

// Maintenance (hotel-api maintenance/maintenance.service.ts, IssueView).

export type Severity = 'low' | 'normal' | 'high';
export type IssueStatus = 'open' | 'in_progress' | 'resolved';

export const SEVERITIES: Array<{ value: Severity; label: string }> = [
  { value: 'low', label: 'Niska' },
  { value: 'normal', label: 'Obična' },
  { value: 'high', label: 'Visoka' },
];

export const ISSUE_STATUSES: Array<{ value: IssueStatus; label: string }> = [
  { value: 'open', label: 'Otvoreni' },
  { value: 'in_progress', label: 'U toku' },
  { value: 'resolved', label: 'Rešeni' },
];

export interface Issue {
  id: string;
  unitId: string;
  unitName: string;
  title: string;
  description: string | null;
  severity: Severity;
  status: IssueStatus;
  blockId: string | null;
  /** [from, to): `to` is the first night the unit is free again. */
  block: { from: string; to: string } | null;
  reportedBy: string;
  createdAt: string;
  resolvedAt: string | null;
}

/** GET /licence/details (owner and manager): the licence screen's data. `used` is filled for rooms and users only. */
export interface LicenceDetails {
  installationId: string | null;
  state: 'VALID' | 'GRACE' | 'EXPIRED' | 'INVALID' | 'NOT_ACTIVATED';
  reason: string | null;
  validUntil: string | null;
  graceUntil: string | null;
  /** safe_mode or hard_lock (null before activation). */
  expiryMode: string | null;
  /** trial, active, past_due, suspended or cancelled (null before activation). */
  subscriptionStatus?: string | null;
  modules: string[];
  limits: Array<{ key: string; limit: number | null; used: number | null }>;
  lastContactAt: string | null;
  update: { version: string; channel: string; notes: string | null } | null;
  /** Centralni admin odbija puno telo heartbeat-a (422): licenca se obnavlja, podaci o radu ne stižu. */
  telemetryRefusal: { code: string; since: string } | null;
  /** Poslednji neuspeli pokušaj preuzimanja nove licence (od starta API-ja); izostavljeno kad nije bilo neuspeha. */
  renewal?: { lastAttemptAt: string; ok: boolean; error?: 'unavailable' | 'refused' | 'not_renewed' | 'invalid_licence'; nextAttemptAt?: string };
}

/** 1 osoba, 2–4 osobe, 5+ osoba (11–14 osoba). */
export function persons(n: number): string {
  const ten = n % 10;
  const hundred = n % 100;
  if (ten === 1 && hundred !== 11) return `${n} osoba`;
  if (ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14)) return `${n} osobe`;
  return `${n} osoba`;
}

/** One stay on the front desk board (GET /front-desk/board). */
export interface BoardStay {
  stayId: string;
  reservationId: string;
  number: string;
  guest: string;
  unitId: string | null;
  unitName: string | null;
  unitTypeId: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  status: 'expected' | 'in_house';
  reservationStatus: string;
  version: number;
}

/** GET /front-desk/board?day=YYYY-MM-DD; each list is cut at 500 rows and `truncated` says so. */
export interface FrontDeskBoard {
  day: string;
  arrivals: BoardStay[];
  overdueArrivals: BoardStay[];
  departures: BoardStay[];
  inHouse: BoardStay[];
  truncated: boolean;
  /** The licence lock that left both lists of arrivals empty on purpose (hotel-api FrontDeskService.board), else null. */
  arrivalsHidden: 'licence_suspended' | 'licence_revoked' | null;
}

/** GET /reservations?q=: one row per reservation, at most RESERVATION_LIST_LIMIT rows. */
export interface ReservationSummary {
  id: string;
  number: string;
  status: ReservationStatus;
  source: string;
  holderName: string;
  arrival: string;
  departure: string;
  stayCount: number;
  version: number;
}

/** The API's cap on GET /reservations (LIST_LIMIT in hotel-api); a list of exactly this length is cut. */
export const RESERVATION_LIST_LIMIT = 500;
