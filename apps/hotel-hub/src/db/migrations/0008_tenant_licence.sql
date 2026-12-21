-- The last answer the Admin Panel gave about a tenant (/v1/licenses/check),
-- kept so that a hub restarted while the Admin Panel is down still knows it.
-- An active answer keeps counting during such an outage only until holds_until
-- (graceUntil, else currentPeriodEnd of that answer), never longer; without it,
-- only for the normal 5 minute cache. TenantLicenceService writes it on every
-- answer and reads it only when the Admin Panel does not answer.
CREATE TABLE tenant_licence (
  tenant_id uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('active', 'suspended', 'none')),
  modules jsonb NOT NULL CHECK (jsonb_typeof(modules) = 'array'),
  limits jsonb NOT NULL CHECK (jsonb_typeof(limits) = 'object'),
  holds_until timestamptz NULL,
  answered_at timestamptz NOT NULL
);
