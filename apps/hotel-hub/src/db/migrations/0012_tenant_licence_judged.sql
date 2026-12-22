-- The latest hub time at which a kept answer was judged (TenantLicenceService.judgedAt),
-- so a hub restarted with its clock set back does not hold an answer past its holdsUntil
-- again. Only ever raised (GREATEST), written at most once a minute per tenant. NULL on
-- rows from before this migration: judged as before, from the hub's clock alone.
ALTER TABLE tenant_licence ADD COLUMN judged_at timestamptz NULL;
