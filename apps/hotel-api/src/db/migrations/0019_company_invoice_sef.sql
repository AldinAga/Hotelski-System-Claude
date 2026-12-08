-- Company invoices and SEF submissions (phase 2, Task 9, module hotel.b2b).
-- A company invoice is a folio_document of kind company_invoice, numbered
-- F-<year>-<n> from its own document_counter row, append-only like the others.
-- The snapshot of the company lives in the document content. sef_submission
-- keeps one row per document: the status of the last attempt and the number
-- of attempts. Widens two CHECKs, adds one table; no backfill.

ALTER TABLE document_counter DROP CONSTRAINT document_counter_kind_check;
ALTER TABLE document_counter
  ADD CONSTRAINT document_counter_kind_check CHECK (kind IN ('receipt', 'proforma', 'company_invoice'));

ALTER TABLE folio_document DROP CONSTRAINT folio_document_kind_check;
ALTER TABLE folio_document
  ADD CONSTRAINT folio_document_kind_check CHECK (kind IN ('receipt', 'proforma', 'company_invoice'));

ALTER TABLE folio_document ADD CONSTRAINT folio_document_property_id_key UNIQUE (property_id, id);

CREATE TABLE sef_submission (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  document_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('failed', 'sent')),
  reason text,
  external_id text,
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_attempt_at timestamptz,
  UNIQUE (property_id, document_id),
  FOREIGN KEY (property_id, document_id) REFERENCES folio_document (property_id, id)
);
