-- The public booking API (plan Task 5): what the installation lets the public
-- side know, guests' booking requests and the "request received" mail.

-- The last settings.public of each tenant (the parsed payload). Written only by
-- the sync handler, together with tenant.public_key and tenant.domain.
CREATE TABLE tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenant(id),
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One row per guest request. `key` from the request body is the idempotency
-- key: the same key twice is one row (the unique constraint is the only
-- protection; the service inserts with ON CONFLICT DO NOTHING).
CREATE TABLE public_request (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  idempotency_key text NOT NULL,
  -- sha256 of what was asked (without key and Turnstile token): same key with another body is 409.
  request_hash text NOT NULL,
  -- The request.new payload sent to the installation.
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'confirmed', 'offered_alternative', 'declined', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key)
);

-- "Request received" mails to guests, sent by the hub's SMTP (HUB_SMTP_*).
-- A mail that could not leave keeps the reason in last_error.
CREATE TABLE hub_mail (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  public_request_id uuid NOT NULL,
  to_address text NOT NULL,
  language text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz NULL,
  last_error text NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, public_request_id) REFERENCES public_request (tenant_id, id)
);
