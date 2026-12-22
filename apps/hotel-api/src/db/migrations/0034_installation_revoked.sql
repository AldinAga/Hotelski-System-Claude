-- The Admin Panel answered a heartbeat or a licence fetch with 403 installation_revoked: the installation is
-- locked, reading too, until a new signed licence arrives (200) or the installation is activated again (a new
-- row). Kept in the database so it survives a restart and an unreachable Admin Panel.
-- 0020 and 0033 are not edited (migration fingerprint).
ALTER TABLE installation_licence
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
