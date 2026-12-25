-- Wave 1 of writes for automation keys (docs/contracts/mcp-keys.md, "Talas 1").
--
-- 1. audit_log marks a change made through a key: via = 'mcp' and the key's 8-character prefix. Both stay NULL for
--    a person's session, a background job and every row written before this migration (no existing row changes).
--    Never the key or its hash: the prefix is what the owner's key list shows anyway.
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS via text CHECK (via IN ('mcp'));
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS api_key_prefix text CHECK (api_key_prefix IS NULL OR char_length(api_key_prefix) = 8);
ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_via_prefix_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_via_prefix_check CHECK ((via IS NULL) = (api_key_prefix IS NULL));

-- 2. A write key made before this migration was made when it could change nothing; from now on it can change the
--    routes of wave 1. It is revoked, so the owner makes a new one knowingly. Read keys keep working.
UPDATE mcp_api_key SET revoked_at = now() WHERE scope = 'write' AND revoked_at IS NULL;
