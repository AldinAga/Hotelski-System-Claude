-- ARI to the hub (phase 3, Task 4): availability, price and restrictions of
-- today..today+365 per unit type and per unit without a type, sent as deltas.

-- The rate plan sold online (PUT /hub/online-plan); null: ARI carries no price.
ALTER TABLE property_settings ADD COLUMN public_rate_plan_id uuid;
ALTER TABLE property_settings ADD CONSTRAINT property_settings_public_rate_plan_fk
  FOREIGN KEY (property_id, public_rate_plan_id) REFERENCES rate_plan (property_id, id);

-- What the hub was last sent for each scope and day (AriPublisher.tick): a day
-- goes again only when its hash changes. scope_key is 'unit_type:<id>' or
-- 'unit:<id>', the same key the hub stores. Emptied when the installation pairs
-- again, so a new hub gets the whole snapshot.
CREATE TABLE hub_ari_sent (
  property_id uuid NOT NULL REFERENCES property (id),
  scope_key text NOT NULL,
  day date NOT NULL,
  hash text NOT NULL,
  revision bigint NOT NULL,
  PRIMARY KEY (property_id, scope_key, day)
);

-- The revision of each ari.delta; the hub drops a day older than what it holds.
CREATE SEQUENCE hub_ari_revision;
