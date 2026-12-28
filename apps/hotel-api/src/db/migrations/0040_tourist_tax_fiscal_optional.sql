-- Owner decisions of 2026-12-27 (docs/contracts/tax-fiscal-settings.md).
--
-- Tourist tax, per property and changeable at any time: how it is charged
-- (none, per guest and night, flat per stay), the amount in minor units, and
-- how a document shows it (its own line, or outside the receipt). Only the
-- settings: nothing posts tourist_tax lines yet. A document issued while a
-- mode is set carries a copy of these values in its content and keeps it.
--
-- Fiscal receipt: a fourth mode, 'optional' (a household that may, but need
-- not, issue fiscal receipts). Until a fiscal provider exists it behaves like
-- 'disabled'. The constraint keeps its name (upgrade test 0011).
--
-- Applies on top of existing data: new columns have defaults ('none', 'line'),
-- existing rows and modes stay as they are.
ALTER TABLE property_settings
  ADD COLUMN tourist_tax_mode text NOT NULL DEFAULT 'none'
    CHECK (tourist_tax_mode IN ('none', 'per_guest_night', 'flat_per_stay')),
  ADD COLUMN tourist_tax_amount_minor int CHECK (tourist_tax_amount_minor BETWEEN 1 AND 100000000),
  ADD COLUMN tourist_tax_on_receipt text NOT NULL DEFAULT 'line'
    CHECK (tourist_tax_on_receipt IN ('line', 'excluded')),
  ADD CONSTRAINT property_settings_tourist_tax_amount_set
    CHECK (tourist_tax_mode = 'none' OR tourist_tax_amount_minor IS NOT NULL);

ALTER TABLE legal_profile DROP CONSTRAINT legal_profile_fiscal_compliance_mode_check;
ALTER TABLE legal_profile ADD CONSTRAINT legal_profile_fiscal_compliance_mode_check
  CHECK (fiscal_compliance_mode IN ('required', 'optional', 'invoice_only', 'disabled'));
