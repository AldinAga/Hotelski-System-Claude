-- Published versions of the website (plan Task 11). A version is the package
-- exactly as it was sent to the hub (site.publish); a rollback sends an older
-- number again (site.rollback) and only moves live_version.
CREATE TABLE site_version (
  property_id uuid NOT NULL REFERENCES property (id),
  version int NOT NULL CHECK (version >= 1),
  package jsonb NOT NULL CHECK (jsonb_typeof(package) = 'object'),
  -- The publish request's key: a retry of the same click returns this version instead of making another.
  idempotency_key text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  published_by uuid NOT NULL REFERENCES app_user (id),
  PRIMARY KEY (property_id, version),
  UNIQUE (property_id, idempotency_key)
);

-- The version the hub was last told to serve (by a publish or a rollback); NULL until the first publish.
ALTER TABLE site_settings ADD COLUMN live_version int NULL;
ALTER TABLE site_settings ADD FOREIGN KEY (property_id, live_version) REFERENCES site_version (property_id, version);
