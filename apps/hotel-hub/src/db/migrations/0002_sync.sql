-- The sync channel (plan Task 2): paired installations, received message ids
-- and messages waiting for the installation's ack.

-- One row per pairing. A new pairing revokes the previous one, so a tenant has
-- at most one live credential (partial unique index below).
CREATE TABLE installation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  -- installation_id of the licence presented at pairing.
  installation_id text NOT NULL,
  -- sha256 (hex) of the credential; the credential itself is never stored.
  credential_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz NULL,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX installation_one_live ON installation (tenant_id) WHERE revoked_at IS NULL;

-- Ids of handled messages: a message received twice is handled once.
CREATE TABLE inbound_message (
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  message_id uuid NOT NULL,
  type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, message_id)
);

-- Hub -> installation messages, resent until acked. A nack is final
-- (preflight N21): failed_at and last_error are set and the row is not resent.
CREATE TABLE delivery (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  type text NOT NULL,
  -- The whole message ({ id, type, at, payload }); emptied by DeliveryService.purge after the ack.
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  acked_at timestamptz NULL,
  failed_at timestamptz NULL,
  last_error text NULL,
  UNIQUE (tenant_id, id)
);
CREATE INDEX delivery_pending ON delivery (tenant_id, created_at) WHERE acked_at IS NULL AND failed_at IS NULL;
