-- Training charges (docs/contracts/proforma-and-test-mode.md, "Probna zaduženja"): a folio line made while the property
-- was in training mode is marked and left out of the real turnover and the reports; the day report shows it apart.
-- A correction takes the mark of the line it reverses. Every existing line is real (false). Additive only.

ALTER TABLE folio_line ADD COLUMN training boolean NOT NULL DEFAULT false;
