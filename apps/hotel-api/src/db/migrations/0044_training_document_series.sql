-- Training documents get their own number series per kind and year (owner P2, docs/contracts/proforma-and-test-mode.md):
-- T-N-<year>-<n>, T-P-<year>-<n>, T-F-<year>-<n>. They never take a number of the real N-/P-/F- series.
-- Existing counter rows are the real series (training = false); folio_document numbers stay unique per property.

ALTER TABLE document_counter ADD COLUMN training boolean NOT NULL DEFAULT false;
ALTER TABLE document_counter DROP CONSTRAINT document_counter_pkey;
ALTER TABLE document_counter ADD PRIMARY KEY (property_id, kind, year, training);
