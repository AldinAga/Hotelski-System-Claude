import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import { isUuid } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db } from '../db/tokens';
import type { DocumentContent } from '../folio/documents.service';
import { SEF_PROVIDER, type SefProvider, type SefResult } from './sef.provider';

// Submitting a company invoice to SEF (hotel.b2b). One sef_submission row per
// document keeps the status of the last attempt and the number of attempts;
// a document already sent is never submitted again. The row is locked while
// the provider is called, so two submissions of one document run one after the
// other. shortcut: the provider call runs inside the transaction (one pooled
// connection held for its duration), fine for the Noop provider; give a real
// network provider its own timeout before it is wired in.

export interface SefSubmissionView {
  documentId: string;
  status: 'failed' | 'sent';
  reason: string | null;
  externalId: string | null;
  attempts: number;
  lastAttemptAt: string | null;
}

type SubmissionRow = {
  document_id: string;
  status: 'failed' | 'sent';
  reason: string | null;
  external_id: string | null;
  attempts: number;
  last_attempt_at: Date | string | null;
};

const documentNotFound = () => new DomainError('document_not_found', 'Dokument ne postoji.', 404);

function view(r: SubmissionRow): SefSubmissionView {
  return {
    documentId: r.document_id,
    status: r.status,
    reason: r.reason,
    externalId: r.external_id,
    attempts: r.attempts,
    lastAttemptAt: r.last_attempt_at === null ? null : new Date(r.last_attempt_at).toISOString(),
  };
}

@Injectable()
export class SefService {
  private readonly logger = new Logger(SefService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SEF_PROVIDER) private readonly provider: SefProvider,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
  ) {}

  /**
   * One attempt. 404 document_not_found, 422 not_company_invoice, 409 sef_training_document, 409 sef_not_enabled;
   * a failed attempt is 200 with status failed.
   */
  async submit(documentId: string, actor: AuthUser): Promise<SefSubmissionView> {
    if (!isUuid(documentId)) throw documentNotFound();
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows: docs } = await tx.execute<{ id: string; kind: string; number: string; issued_at: Date | string; content: DocumentContent }>(sql`
        SELECT id, kind, number, issued_at, content FROM folio_document WHERE id = ${documentId} AND property_id = ${propertyId}`);
      const doc = docs[0];
      if (!doc) throw documentNotFound();
      if (doc.kind !== 'company_invoice' || !doc.content.company) {
        throw new DomainError('not_company_invoice', 'Samo faktura firmi može da se pošalje na SEF.', 422);
      }
      // A training invoice (owner P4, proforma-and-test-mode.md) never reaches SEF, whatever the mode is now.
      if (doc.content.trainingMode === true) {
        throw new DomainError('sef_training_document', 'Faktura izdata u test režimu (obuka) se ne šalje na SEF.', 409);
      }
      const { rows: companies } = await tx.execute<{ sef_enabled: boolean }>(sql`
        SELECT sef_enabled FROM company WHERE id = ${doc.content.company.id} AND property_id = ${propertyId}`);
      if (!companies[0]?.sef_enabled) {
        throw new DomainError('sef_not_enabled', 'Slanje na SEF nije uključeno za ovu firmu.', 409);
      }

      await tx.execute(sql`
        INSERT INTO sef_submission (property_id, document_id, status, attempts) VALUES (${propertyId}, ${documentId}, 'failed', 0)
        ON CONFLICT (property_id, document_id) DO NOTHING`);
      const { rows: current } = await tx.execute<SubmissionRow>(sql`
        SELECT document_id, status, reason, external_id, attempts, last_attempt_at FROM sef_submission
         WHERE property_id = ${propertyId} AND document_id = ${documentId} FOR UPDATE`);
      if (current[0].status === 'sent') return view(current[0]);

      let result: SefResult;
      try {
        result = await this.provider.submit({
          id: doc.id,
          number: doc.number,
          issuedAt: new Date(doc.issued_at).toISOString(),
          content: doc.content,
        });
      } catch (err) {
        // Only the error's name and message; the document content is never logged.
        this.logger.error(`SEF provider failed for ${doc.number}: ${err instanceof Error ? `${err.name}: ${err.message}` : 'unknown error'}`);
        result = { ok: false, reason: 'SEF nije dostupan.', retryable: true };
      }

      const { rows } = await tx.execute<SubmissionRow>(sql`
        UPDATE sef_submission
           SET status = ${result.ok ? 'sent' : 'failed'}, reason = ${result.ok ? null : result.reason},
               external_id = ${result.ok ? result.externalId : null}, attempts = attempts + 1, last_attempt_at = now()
         WHERE property_id = ${propertyId} AND document_id = ${documentId}
        RETURNING document_id, status, reason, external_id, attempts, last_attempt_at`);
      await this.audit.record(tx, {
        propertyId,
        actorUserId: actor.id,
        action: 'sef.submit',
        entity: 'folio_document',
        entityId: documentId,
        after: { status: rows[0].status, reason: rows[0].reason, attempts: rows[0].attempts },
      });
      return view(rows[0]);
    });
  }

  /** The state of the document's submission; 404 sef_not_submitted when nobody tried yet. */
  async get(documentId: string): Promise<SefSubmissionView> {
    if (!isUuid(documentId)) throw documentNotFound();
    const propertyId = await this.property.id();
    const { rows: docs } = await this.db.execute(sql`SELECT 1 FROM folio_document WHERE id = ${documentId} AND property_id = ${propertyId}`);
    if (!docs[0]) throw documentNotFound();
    const { rows } = await this.db.execute<SubmissionRow>(sql`
      SELECT document_id, status, reason, external_id, attempts, last_attempt_at FROM sef_submission
       WHERE property_id = ${propertyId} AND document_id = ${documentId}`);
    if (!rows[0]) throw new DomainError('sef_not_submitted', 'Dokument još nije poslat na SEF.', 404);
    return view(rows[0]);
  }
}
