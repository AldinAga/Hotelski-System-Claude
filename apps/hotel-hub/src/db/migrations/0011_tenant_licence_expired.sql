-- A signed `expired` answer is kept as its own status (it keeps the modules of the
-- last active answer for read-only routes); until now it was stored as `suspended`.
ALTER TABLE tenant_licence DROP CONSTRAINT tenant_licence_status_check;
ALTER TABLE tenant_licence ADD CONSTRAINT tenant_licence_status_check CHECK (status IN ('active', 'expired', 'suspended', 'none'));
