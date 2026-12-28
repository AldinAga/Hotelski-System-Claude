import { Inject, Injectable } from '@nestjs/common';
import { add, fromMinor, mulDivRound, subtract, zero, type Money } from '@platform/money';
import { sql } from 'drizzle-orm';
import { BusinessDayService } from '../business-day/business-day.service';
import { SettingsService, type TouristTaxMode, type TouristTaxOnReceipt } from '../business-day/settings.service';
import { AuditService } from '../common/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { DomainError } from '../common/domain-error';
import { findKey, parseKey, requestHash } from '../common/idempotency';
import { asBody, isUniqueViolation, isUuid, requireOneOf } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { LegalProfileService } from '../legal/legal-profile.service';
import type { Actor } from '../reservations/reservations.service';
import {
  CHARGEABLE,
  constraintOf,
  FolioService,
  keyReused,
  nightDescription,
  trainingChargesOpen,
  type Written,
} from './folio.service';
import { TrainingModeService } from './training-mode.service';

// Non-fiscal receipts and pro-forma invoices of a folio (Task 8). A document
// is a snapshot: its content is computed once, when it is issued, stored as
// it is and never recomputed (folio_document is append-only, trigger in 0012).
//
// Numbers: N-{year}-{000001} for a receipt, P-... for a pro forma, per kind and
// year of the business date, without gaps; in training mode T-N-..., T-P-..., T-F-... from their own
// counter rows (0044). The counter row is updated in the
// issuing transaction, so a failed issue rolls its number back too.
//
// Lock order (constraints): the open business_day FOR SHARE (point 0, which
// also gives the business date), then the counter row (point 5), then the
// folio (point 6). The counter row is locked without being raised first, and
// raised only after the request key was looked up and the content is known
// (preflight F5): a replayed key or a refused issue never takes a number.

// company_invoice (Task 9, hotel.b2b): F-{year}-{000001}, issued only through
// CompanyInvoiceService; it carries a snapshot of the company in `company`.
export type DocumentKind = 'receipt' | 'proforma' | 'company_invoice';
const KINDS = ['receipt', 'proforma'] as const;
const PREFIX: Record<DocumentKind, string> = { receipt: 'N', proforma: 'P', company_invoice: 'F' };
export const NOT_FISCAL = 'Ovo nije fiskalni račun.' as const;
/** The title of a pro forma (fiscal contract, chat 5): an open folio's charges, never a receipt. */
export const PROFORMA_TITLE = 'NIJE FISKALNI RAČUN' as const;
/** No document of a folio is a fiscal receipt: a pro forma is 'proforma', the rest 'non_fiscal'. */
export type DocumentReceiptKind = 'proforma' | 'non_fiscal';
const CURRENCY = 'RSD';

export interface DocumentLine {
  description: string;
  night: string | null;
  amountMinor: number;
  vatRateBp: number | null;
  /** A night the pro forma expects but that is not posted yet. */
  expected: boolean;
}

/** The company as it was when the invoice was issued; never changed afterwards. */
export interface CompanySnapshot {
  id: string;
  name: string;
  pib: string | null;
  registryNo: string | null;
  address: string | null;
  city: string | null;
  country: string;
  paymentTermsDays: number;
  /** businessDate + paymentTermsDays. */
  dueDate: string;
}

export interface DocumentContent {
  kind: DocumentKind;
  number: string;
  issuedAt: string;
  businessDate: string;
  notice: typeof NOT_FISCAL;
  /** Since 0043; absent on documents issued before. */
  receiptKind?: DocumentReceiptKind;
  /** Only on a pro forma, since 0043. */
  title?: typeof PROFORMA_TITLE;
  /** Whether the property was in training mode when the document was issued; since 0043. */
  trainingMode?: boolean;
  seller: {
    legalName: string | null;
    taxId: string | null;
    /** A natural person's JMBG, masked. */
    registryId: string | null;
    address: string | null;
    postalCode: string | null;
    city: string | null;
    bankAccount: string | null;
    vatPayer: boolean;
  };
  guest: { name: string; email: string | null };
  reservation: { number: string; arrival: string; departure: string; unit: string | null };
  lines: DocumentLine[];
  payments: Array<{ method: string; amountMinor: number; businessDate: string }>;
  totalMinor: number;
  paidMinor: number;
  dueMinor: number;
  /** VAT included in the prices, per rate; only when the seller is a VAT payer and every line has a rate. */
  vat: Array<{ rateBp: number; baseMinor: number; vatMinor: number }> | null;
  /** Only on a company invoice. */
  company?: CompanySnapshot;
  /**
   * The tourist tax settings when the document was issued (0040); absent while the mode is none. A copy: changing
   * the settings later never changes an issued document.
   */
  touristTax?: { mode: Exclude<TouristTaxMode, 'none'>; amountMinor: number; onReceipt: TouristTaxOnReceipt };
  /**
   * Only on a receipt issued while the display is 'excluded' and the folio has tourist tax lines: those lines (and
   * their corrections), left out of `lines` and `totalMinor`, shown separately below the total. dueMinor includes them.
   */
  touristTaxBelow?: { lines: DocumentLine[]; totalMinor: number };
}

export interface DocumentView {
  id: string;
  kind: DocumentKind;
  number: string;
  issuedAt: string;
  content: DocumentContent;
}

export interface DocumentListItem {
  id: string;
  kind: DocumentKind;
  number: string;
  issuedAt: string;
}

const stayNotFound = () => new DomainError('stay_not_found', 'Boravak ne postoji.', 404);
const documentNotFound = () => new DomainError('document_not_found', 'Dokument ne postoji.', 404);

const sum = (amounts: number[]): Money => amounts.reduce((acc, a) => add(acc, fromMinor(a, CURRENCY)), zero(CURRENCY));

/**
 * The VAT contained in the prices, per rate in ascending order: the lines of
 * a rate are summed, then vat = round(sum × rate / (10000 + rate)) once, half away
 * from zero (mulDivRound, exact integer arithmetic, preflight F32; a storno of -3 gives -1), base = sum − vat. null when
 * the seller is not a VAT payer or any line has no rate.
 */
export function vatOf(lines: Array<{ amountMinor: number; vatRateBp: number | null }>, vatPayer: boolean): DocumentContent['vat'] {
  if (!vatPayer || lines.some((l) => l.vatRateBp === null)) return null;
  const byRate = new Map<number, number[]>();
  for (const l of lines) byRate.set(l.vatRateBp as number, [...(byRate.get(l.vatRateBp as number) ?? []), l.amountMinor]);
  return [...byRate.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rateBp, amounts]) => {
      const gross = sum(amounts);
      const vat = mulDivRound(gross, rateBp, 10_000 + rateBp);
      return { rateBp, baseMinor: subtract(gross, vat).amount_minor, vatMinor: vat.amount_minor };
    });
}

type DocumentRow = { id: string; kind: DocumentKind; number: string; issued_at: string | Date; content: DocumentContent };

@Injectable()
export class DocumentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly days: BusinessDayService,
    private readonly settings: SettingsService,
    private readonly folio: FolioService,
    private readonly legal: LegalProfileService,
    private readonly training: TrainingModeService,
  ) {}

  /** Issues a receipt or a pro forma for a stay's folio (created when missing). */
  async issue(stayId: string, raw: unknown, actor: Actor): Promise<Written<DocumentView>> {
    const b = asBody(raw);
    const kind = requireOneOf(b, 'kind', KINDS);
    return this.issueKind(stayId, kind, parseKey(b), actor);
  }

  /**
   * The shared issuing path of every kind. A company invoice (kind company_invoice)
   * needs the reservation's company (422 no_company), at least one folio line
   * (409 document_empty) and takes a snapshot of the company into its content.
   */
  async issueKind(stayId: string, kind: DocumentKind, key: string, actor: Actor): Promise<Written<DocumentView>> {
    if (!isUuid(stayId)) throw stayNotFound();
    const propertyId = await this.property.id();
    const hash = requestHash('folio.document', stayId, { kind });

    try {
      return await this.db.transaction(async (tx) => {
        const businessDate = await this.days.lockOpen(tx, propertyId, 'share');
        // Lock order point 1, before the counter (5) and the folio (6): the reservation and its company, FOR SHARE.
        const company = kind === 'company_invoice' ? await this.lockCompanyOf(tx, propertyId, stayId, businessDate) : null;
        // An unknown stay is 404 from ensureFolio below; the counter row it may have made rolls back.
        const year = Number(businessDate.slice(0, 4));
        // Read once (no lock): it picks the number series and marks the snapshot, so both always agree.
        const { trainingMode } = await this.training.statusIn(tx, propertyId);
        // Lock order point 5, before the folio (6): the counter row, locked but not raised yet. A training document has
        // its own row per kind and year (0044), so it never takes a number of the real N-/P-/F- series (owner P2).
        await tx.execute(sql`
          INSERT INTO document_counter (property_id, kind, year, training, last) VALUES (${propertyId}, ${kind}, ${year}, ${trainingMode}, 0)
          ON CONFLICT (property_id, kind, year, training) DO NOTHING`);
        const { rows: locked } = await tx.execute<{ last: number }>(sql`
          SELECT last FROM document_counter
           WHERE property_id = ${propertyId} AND kind = ${kind} AND year = ${year} AND training = ${trainingMode} FOR UPDATE`);
        const folio = await this.folio.ensureFolio(tx, propertyId, stayId);

        const found = await findKey(tx, propertyId, key);
        if (found) {
          if (found.source !== 'folio_document' || found.request_hash !== hash) throw keyReused();
          return { created: false, view: await this.byId(tx, propertyId, found.id) };
        }
        // A pro forma previews an open folio only (owner P6); a receipt of a closed folio is still allowed.
        if (kind === 'proforma' && folio.status === 'closed') {
          throw new DomainError('proforma_folio_closed', 'Folio je zatvoren: predračun se izdaje samo za otvoren folio.', 409);
        }
        if (kind === 'company_invoice' && company === null) {
          throw new DomainError('no_company', 'Rezervacija nema firmu, pa se faktura firmi ne može izdati.', 422);
        }

        const issuedAt = this.clock().toISOString();
        const body = await this.contentOf(tx, propertyId, stayId, folio.id, kind, trainingMode);
        if (kind === 'company_invoice' && (body.lines.length === 0 || body.totalMinor <= 0)) {
          throw new DomainError('document_empty', 'Folio nema stavku za naplatu (zbir stavki nije veći od nule), pa faktura firmi ne može da se izda.', 409);
        }
        if (body.lines.length === 0 && body.touristTaxBelow === undefined && body.payments.length === 0) {
          throw new DomainError('document_empty', 'Folio nema nijednu stavku ni plaćanje, pa dokument ne može da se izda.', 409);
        }

        // The number comes from the row read under its lock; the lock is what keeps two issues from reading the same value.
        const next = locked[0].last + 1;
        await tx.execute(sql`
          UPDATE document_counter SET last = ${next}
           WHERE property_id = ${propertyId} AND kind = ${kind} AND year = ${year} AND training = ${trainingMode}`);
        // T-N-2026-000001: the training series of each kind; every rule above is the same as outside training mode.
        const number = `${trainingMode ? 'T-' : ''}${PREFIX[kind]}-${year}-${String(next).padStart(6, '0')}`;
        const content: DocumentContent = {
          kind, number, issuedAt, businessDate, notice: NOT_FISCAL,
          receiptKind: kind === 'proforma' ? 'proforma' : 'non_fiscal',
          ...(kind === 'proforma' ? { title: PROFORMA_TITLE } : {}),
          trainingMode,
          ...body, ...(company ? { company } : {}),
        };

        const { rows } = await tx.execute<{ id: string }>(sql`
          INSERT INTO folio_document (property_id, folio_id, kind, number, business_date, content, idempotency_key,
                                      request_hash, issued_by, issued_at)
          VALUES (${propertyId}, ${folio.id}, ${kind}, ${number}, ${businessDate}::date, ${JSON.stringify(content)}::jsonb,
                  ${key}, ${hash}, ${actor.id}, ${issuedAt}::timestamptz)
          RETURNING id`);
        const id = rows[0].id;
        await this.audit.record(tx, {
          propertyId,
          actorUserId: actor.id,
          action: 'folio.document',
          entity: 'folio_document',
          entityId: id,
          after: { folioId: folio.id, stayId, kind, number, businessDate, totalMinor: content.totalMinor, dueMinor: content.dueMinor },
        });
        return { created: true, view: { id, kind, number, issuedAt, content } };
      });
    } catch (err) {
      // The same key at once on two folios: the unique index decides (FolioService.write does the same).
      if (isUniqueViolation(err) && constraintOf(err) === 'folio_document_key') throw keyReused();
      throw err;
    }
  }

  /** The documents of a stay, oldest first; an unknown stay is 404. Writes nothing. */
  async list(stayId: string): Promise<DocumentListItem[]> {
    if (!isUuid(stayId)) throw stayNotFound();
    const propertyId = await this.property.id();
    return this.db.transaction(
      async (tx) => {
        await this.stay(tx, propertyId, stayId);
        const { rows } = await tx.execute<Omit<DocumentRow, 'content'>>(sql`
          SELECT d.id, d.kind, d.number, d.issued_at
            FROM folio_document d JOIN folio f ON f.id = d.folio_id AND f.property_id = d.property_id
           WHERE d.property_id = ${propertyId} AND f.stay_id = ${stayId}
           ORDER BY d.issued_at, d.number`);
        return rows.map((r) => ({ id: r.id, kind: r.kind, number: r.number, issuedAt: new Date(r.issued_at).toISOString() }));
      },
      { accessMode: 'read only' },
    );
  }

  /** One document as it was issued. */
  async get(id: string): Promise<DocumentView> {
    if (!isUuid(id)) throw documentNotFound();
    const propertyId = await this.property.id();
    return this.db.transaction((tx) => this.byId(tx, propertyId, id), { accessMode: 'read only' });
  }

  private async byId(tx: Tx, propertyId: string, id: string): Promise<DocumentView> {
    const { rows } = await tx.execute<DocumentRow>(sql`
      SELECT id, kind, number, issued_at, content FROM folio_document WHERE id = ${id} AND property_id = ${propertyId}`);
    const r = rows[0];
    if (!r) throw documentNotFound();
    return { id: r.id, kind: r.kind, number: r.number, issuedAt: new Date(r.issued_at).toISOString(), content: r.content };
  }

  /** The snapshot of the stay's company, read with the reservation and the company FOR SHARE; null without one, 404 for an unknown stay. */
  private async lockCompanyOf(tx: Tx, propertyId: string, stayId: string, businessDate: string): Promise<CompanySnapshot | null> {
    const { rows: res } = await tx.execute<{ company_id: string | null }>(sql`
      SELECT r.company_id FROM reservation r JOIN stay s ON s.reservation_id = r.id AND s.property_id = r.property_id
       WHERE s.id = ${stayId} AND s.property_id = ${propertyId} FOR SHARE OF r`);
    if (!res[0]) throw stayNotFound();
    if (res[0].company_id === null) return null;
    const { rows } = await tx.execute<{
      id: string;
      name: string;
      pib: string | null;
      registry_no: string | null;
      address: string | null;
      city: string | null;
      country: string;
      payment_terms_days: number;
    }>(sql`
      SELECT id, name, pib, registry_no, address, city, country, payment_terms_days
        FROM company WHERE id = ${res[0].company_id} AND property_id = ${propertyId} FOR SHARE`);
    const c = rows[0];
    if (!c) throw new DomainError('company_not_found', 'Firma ne postoji.', 404);
    const due = new Date(`${businessDate}T00:00:00Z`);
    due.setUTCDate(due.getUTCDate() + c.payment_terms_days);
    return {
      id: c.id,
      name: c.name,
      pib: c.pib,
      registryNo: c.registry_no,
      address: c.address,
      city: c.city,
      country: c.country,
      paymentTermsDays: c.payment_terms_days,
      dueDate: due.toISOString().slice(0, 10),
    };
  }

  private async stay(tx: Tx, propertyId: string, stayId: string): Promise<{ status: string }> {
    const { rows } = await tx.execute<{ status: string }>(
      sql`SELECT status FROM stay WHERE id = ${stayId} AND property_id = ${propertyId}`,
    );
    if (!rows[0]) throw stayNotFound();
    return rows[0];
  }

  /**
   * Everything of the content but its number, kind and dates, read under the locked folio.
   *
   * Training lines (0045, docs/contracts/proforma-and-test-mode.md "Mešovit folio"): a training document (T-) lists
   * every line. A real document never lists a training line: while the folio has a training charge that is not reversed
   * it is refused (409 training_charges_open, before a number is taken); a reversed training line and its correction
   * (net 0) are left out of it.
   */
  private async contentOf(
    tx: Tx,
    propertyId: string,
    stayId: string,
    folioId: string,
    kind: DocumentKind,
    trainingMode: boolean,
  ): Promise<Omit<DocumentContent, 'kind' | 'number' | 'issuedAt' | 'businessDate' | 'notice'>> {
    const settings = await this.settings.read(tx, propertyId);
    const allLines = await this.folio.folioLines(tx, propertyId, folioId);
    if (!trainingMode && allLines.some((l) => l.training && l.kind !== 'correction' && l.reversedBy === null)) {
      throw trainingChargesOpen();
    }
    const folioLines = trainingMode ? allLines : allLines.filter((l) => !l.training);
    // A tourist tax line, or the correction of one: never VAT turnover, so never in the VAT recap.
    const taxIds = new Set(folioLines.filter((l) => l.kind === 'tourist_tax').map((l) => l.id));
    const isTax = (l: { id: string; reversesLineId: string | null }) =>
      taxIds.has(l.id) || (l.reversesLineId !== null && taxIds.has(l.reversesLineId));
    // 'excluded' (owner decision: "odvojeno ispod"): on a receipt the tax leaves the lines and the total and is shown
    // separately below the total.
    const below = kind === 'receipt' && settings.touristTaxOnReceipt === 'excluded';
    const docLine = (l: (typeof folioLines)[number]): DocumentLine => ({
      description: l.description,
      night: l.night,
      amountMinor: l.amountMinor,
      vatRateBp: l.vatRateBp,
      expected: false,
    });
    const lines = folioLines.filter((l) => !(below && isTax(l))).map(docLine);
    const taxBelow = below ? folioLines.filter(isTax).map(docLine) : [];
    const vatLines = folioLines.filter((l) => !isTax(l)).map(docLine);
    if (kind === 'proforma') {
      const { status } = await this.stay(tx, propertyId, stayId);
      if (CHARGEABLE.has(status)) {
        const { accommodationVatBp } = settings;
        for (const n of await this.folio.unpostedNights(tx, propertyId, stayId)) {
          const night = { description: nightDescription(n.night), night: n.night, amountMinor: n.priceMinor, vatRateBp: accommodationVatBp, expected: true };
          lines.push(night);
          vatLines.push(night);
        }
      }
    }
    // A company invoice is what the company owes, so what was settled to its account (and the voids of it) is not "paid".
    // A real document counts real money only: a training payment (and its void or refund, which carry its kind) never
    // lowers what a real N-/P-/F- document says is owed. A training document lists every payment.
    const payments = (await this.folio.folioPayments(tx, propertyId, folioId))
      .filter((p) => !(kind === 'company_invoice' && p.method === 'company_account'))
      .filter((p) => trainingMode || p.receiptKind !== 'training')
      .map((p) => ({
        method: p.method,
        amountMinor: p.amountMinor,
        businessDate: p.businessDate,
      }));

    const profile = await this.legal.getIn(tx, propertyId); // on tx: a second pool connection could deadlock the pool
    const seller = {
      legalName: profile.legalName ?? null,
      taxId: profile.taxId ?? null,
      registryId: profile.registryId ?? null,
      address: profile.address ?? null,
      postalCode: profile.postalCode ?? null,
      city: profile.city ?? null,
      bankAccount: profile.bankAccount ?? null,
      vatPayer: profile.vatPayer === true,
    };

    const { rows } = await tx.execute<{
      number: string;
      arrival: string;
      departure: string;
      unit: string | null;
      first_name: string;
      last_name: string;
      email: string | null;
    }>(sql`
      SELECT r.number, s.arrival::text AS arrival, s.departure::text AS departure, u.name AS unit,
             coalesce(pg.first_name, hg.first_name) AS first_name, coalesce(pg.last_name, hg.last_name) AS last_name,
             (CASE WHEN pg.id IS NULL THEN hg.email ELSE pg.email END)::text AS email
        FROM stay s
        JOIN reservation r ON r.id = s.reservation_id AND r.property_id = s.property_id
        JOIN guest hg ON hg.id = r.holder_guest_id AND hg.property_id = r.property_id
        LEFT JOIN unit u ON u.id = s.unit_id AND u.property_id = s.property_id
        LEFT JOIN stay_guest sg ON sg.stay_id = s.id AND sg.property_id = s.property_id AND sg.is_primary
        LEFT JOIN guest pg ON pg.id = sg.guest_id AND pg.property_id = sg.property_id
       WHERE s.id = ${stayId} AND s.property_id = ${propertyId}`);
    const r = rows[0];

    const total = sum(lines.map((l) => l.amountMinor));
    const tax = sum(taxBelow.map((l) => l.amountMinor));
    const paid = sum(payments.map((p) => p.amountMinor));
    return {
      seller,
      guest: { name: `${r.first_name} ${r.last_name}`, email: r.email },
      reservation: { number: r.number, arrival: r.arrival, departure: r.departure, unit: r.unit },
      lines,
      payments,
      totalMinor: total.amount_minor,
      paidMinor: paid.amount_minor,
      // The guest owes the tax shown below the total as well.
      dueMinor: subtract(add(total, tax), paid).amount_minor,
      vat: vatOf(vatLines, seller.vatPayer),
      ...(taxBelow.length > 0 ? { touristTaxBelow: { lines: taxBelow, totalMinor: tax.amount_minor } } : {}),
      // The DB CHECK (0040) keeps an amount with every mode but none.
      ...(settings.touristTaxMode !== 'none' && settings.touristTaxAmountMinor !== null
        ? { touristTax: { mode: settings.touristTaxMode, amountMinor: settings.touristTaxAmountMinor, onReceipt: settings.touristTaxOnReceipt } }
        : {}),
    };
  }
}
