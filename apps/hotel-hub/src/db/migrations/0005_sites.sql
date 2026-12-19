-- Hotel websites on the hub (plan Task 11).
--
-- blob: image files the installations upload, addressed by their SHA-256 and
-- kept on disk (HUB_MEDIA_DIR, src/sites/blob-store.ts). The same content is one
-- row and one file whoever sent it, so this is the one table without tenant_id;
-- who may use or see a file is tenant_blob, a row per tenant that uploaded it.
CREATE TABLE blob (
  sha256 text PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- From the file's first bytes, never from the uploader's header.
  content_type text NOT NULL CHECK (content_type IN ('image/webp', 'image/jpeg', 'image/png')),
  bytes int NOT NULL CHECK (bytes > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_blob (
  tenant_id uuid NOT NULL REFERENCES tenant (id),
  sha256 text NOT NULL REFERENCES blob (sha256),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, sha256)
);

-- Every published version, as the installation sent it (site.publish).
CREATE TABLE site_version (
  tenant_id uuid NOT NULL REFERENCES tenant (id),
  version int NOT NULL CHECK (version >= 1),
  package jsonb NOT NULL CHECK (jsonb_typeof(package) = 'object'),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, version)
);

-- The version the site serves: the last site.publish or site.rollback.
ALTER TABLE tenant ADD COLUMN live_version int NULL;
ALTER TABLE tenant ADD FOREIGN KEY (id, live_version) REFERENCES site_version (tenant_id, version);
