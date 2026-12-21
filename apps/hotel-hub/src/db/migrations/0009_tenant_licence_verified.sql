-- Only an answer the hub verified against the Admin Panel's signature (signed
-- /v1/licenses/check) may be held through an outage. Rows written before that
-- check existed came from unsigned JSON, which anything between the hub and the
-- Admin Panel could have forged (e.g. active until 2099), so they default to
-- false and are never read. TenantLicenceService writes true, only after a
-- verified answer, and reads only verified rows.
ALTER TABLE tenant_licence ADD COLUMN verified boolean NOT NULL DEFAULT false;
