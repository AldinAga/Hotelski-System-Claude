-- Hub tenants: one row per paired installation (spec §3, plan Task 1).
-- client_id is the installation's licence client id; the hub never sees the
-- installation's database.
CREATE TABLE tenant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL UNIQUE,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'),
  -- Owned by the hotel alone: set by the settings.public message (Task 5);
  -- /v1/public/:publicKey resolves by this column.
  public_key text NULL UNIQUE,
  -- sha256 of the one-time pairing code from tenant-cli; cleared once paired.
  pairing_code_hash text NULL,
  pairing_expires_at timestamptz NULL,
  domain text NULL UNIQUE,
  domain_verified_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((pairing_code_hash IS NULL) = (pairing_expires_at IS NULL))
);
