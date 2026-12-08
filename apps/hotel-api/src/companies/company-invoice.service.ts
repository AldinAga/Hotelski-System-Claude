import { Injectable } from '@nestjs/common';
import { DocumentsService, type DocumentView } from '../folio/documents.service';
import type { Written } from '../folio/folio.service';
import type { Actor } from '../reservations/reservations.service';

/**
 * Invoice to the reservation's company (hotel.b2b): a non-fiscal folio_document
 * of kind company_invoice, number F-<year>-<n>, with a snapshot of the company
 * (name, PIB, address, payment terms) that is never changed afterwards. The
 * numbering, request key and locking are those of every document
 * (DocumentsService.issueKind); this only fixes the kind. Answers with the
 * `created` flag as well, so the route can tell 201 from the 200 of a repeated key.
 */
@Injectable()
export class CompanyInvoiceService {
  constructor(private readonly documents: DocumentsService) {}

  issue(stayId: string, actor: Actor, key: string): Promise<Written<DocumentView>> {
    return this.documents.issueKind(stayId, 'company_invoice', key, actor);
  }
}
