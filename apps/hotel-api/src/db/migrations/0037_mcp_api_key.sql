-- Automation keys (MCP) of the property's owner (docs/contracts/mcp-keys.md). A key acts as the owner who made it,
-- inside this row's property, and only while that user is an active owner. Only the SHA-256 of the key is stored
-- (hex, unique), so the table cannot be replayed; key_prefix is the 8 characters after "mk_", for the list.
-- The property comes from this row, never from the request. Additive: nothing reads it until AuthGuard meets
-- an "Authorization: Bearer mk_..." header.
CREATE TABLE IF NOT EXISTS mcp_api_key (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  user_id uuid NOT NULL REFERENCES app_user (id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  key_prefix text NOT NULL CHECK (char_length(key_prefix) = 8),
  key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  scope text NOT NULL CHECK (scope IN ('read', 'write')),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  -- Written at most once a minute per key; a failed write does not fail the call.
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS mcp_api_key_hash_idx ON mcp_api_key (key_hash);
CREATE INDEX IF NOT EXISTS mcp_api_key_property_idx ON mcp_api_key (property_id, created_at);
