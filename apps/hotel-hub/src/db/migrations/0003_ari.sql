-- ARI of each tenant (plan Task 4), written by ari.delta from the installation.
-- scope_key is 'unit_type:<id>' or 'unit:<id>' (the installation's key). A day
-- is overwritten only by a delta with a higher revision, so an older delta that
-- arrives late never undoes a newer one.
CREATE TABLE ari_day (
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  scope_key text NOT NULL CHECK (scope_key ~* '^(unit_type|unit):[0-9a-f-]{36}$'),
  day date NOT NULL,
  available int NOT NULL CHECK (available >= 0),
  price_minor bigint NULL CHECK (price_minor >= 0),
  min_stay int NOT NULL CHECK (min_stay >= 1),
  closed boolean NOT NULL,
  cta boolean NOT NULL,
  ctd boolean NOT NULL,
  revision bigint NOT NULL,
  -- When this day last changed here (AriStore.freshness).
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, scope_key, day)
);
