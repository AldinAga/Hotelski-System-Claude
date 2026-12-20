-- Card payment links (plan Task 14). The installation makes the link and its
-- token; the hub keeps only the token's sha256 (card_link.create) and never any
-- card data: the guest types the card on the payment provider's page.
--
-- id is what the provider gets as its reference (preflight N14): globally
-- unique, so a callback finds its tenant from the row. link_id is the
-- installation's id of the link, unique per tenant (one link per pro forma).
-- status: pending until the provider's signed callback (paid, failed) or the
-- expiry (expired); every change sends payment.result to the installation.
CREATE TABLE payment_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  link_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  reservation_number text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL CHECK (currency = 'RSD'),
  language text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'expired')),
  provider_ref text NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, link_id),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX payment_link_pending ON payment_link (expires_at) WHERE status = 'pending';
