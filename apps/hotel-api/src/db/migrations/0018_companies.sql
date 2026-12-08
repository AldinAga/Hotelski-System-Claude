-- Companies (phase 2, Task 8, module hotel.b2b). A company is a bill-to party:
-- a reservation may name one, and a stay's folio may be settled to its account
-- (payment method company_account). pib is null for a foreign company; a
-- domestic one (country RS) must have it. New table, one nullable column on
-- reservation and a wider payment.method check; no backfill.

CREATE TABLE company (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  name text NOT NULL,
  pib text CHECK (pib IS NULL OR pib ~ '^[0-9]{9}$'),
  registry_no text,
  address text,
  city text,
  country text NOT NULL DEFAULT 'RS' CHECK (country ~ '^[A-Z]{2}$'),
  email text,
  payment_terms_days int NOT NULL DEFAULT 15 CHECK (payment_terms_days BETWEEN 0 AND 365),
  sef_enabled boolean NOT NULL DEFAULT false,
  note text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, id),
  CONSTRAINT company_domestic_pib CHECK (country <> 'RS' OR pib IS NOT NULL)
);
CREATE UNIQUE INDEX company_pib_key ON company (property_id, pib) WHERE pib IS NOT NULL;

ALTER TABLE reservation ADD COLUMN company_id uuid;
ALTER TABLE reservation
  ADD CONSTRAINT reservation_company_fk
  FOREIGN KEY (property_id, company_id) REFERENCES company (property_id, id);
CREATE INDEX reservation_company_idx ON reservation (property_id, company_id) WHERE company_id IS NOT NULL;

ALTER TABLE payment DROP CONSTRAINT payment_method_check;
ALTER TABLE payment
  ADD CONSTRAINT payment_method_check
  CHECK (method IN ('cash', 'card', 'card_link', 'ips_qr', 'transfer', 'advance', 'company_account'));
