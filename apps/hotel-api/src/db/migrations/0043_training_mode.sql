-- Training mode per property (owner rule 2026-12-28, docs/contracts/proforma-and-test-mode.md). Additive only.
-- training_mode: switched by the owner (PUT /settings/training-mode); it only marks documents and payments, it never
-- turns a rule off. It counts only while the property has no real fiscal document (payment.fiscal_document_id).
-- payment.receipt_kind: what the front desk chose at the payment; NULL for every payment made without a choice
-- (all rows before this migration, refunds and voids).

ALTER TABLE property_settings ADD COLUMN training_mode boolean NOT NULL DEFAULT false;

ALTER TABLE payment ADD COLUMN receipt_kind text
  CONSTRAINT payment_receipt_kind_check CHECK (receipt_kind IN ('fiscal', 'training', 'non_fiscal'));
