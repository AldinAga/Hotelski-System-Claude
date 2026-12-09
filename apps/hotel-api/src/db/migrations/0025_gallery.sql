-- Photo gallery (phase 3, Task 7). Files live on disk under HOTEL_MEDIA_DIR,
-- addressed by their SHA-256 (src/gallery/media-store.ts); these tables hold
-- what the website needs. Composite keys (property_id, id) as in 0005-0019.
-- A photo without a Serbian caption ({} or no "sr") is a draft: the site
-- package (Task 8) leaves it out.

CREATE TABLE gallery_category (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  name jsonb NOT NULL CHECK (jsonb_typeof(name) = 'object' AND name ? 'sr'),
  position int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, id)
);

CREATE TABLE gallery_photo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  category_id uuid NOT NULL,
  unit_type_id uuid,
  unit_id uuid,
  caption jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(caption) = 'object'),
  is_cover boolean NOT NULL DEFAULT false,
  position int NOT NULL,
  original_sha256 text NOT NULL CHECK (original_sha256 ~ '^[0-9a-f]{64}$'),
  -- Size of the original; the variants carry their own.
  bytes bigint NOT NULL CHECK (bytes > 0),
  -- After rotation by EXIF orientation (what the variants show).
  width int NOT NULL CHECK (width > 0),
  height int NOT NULL CHECK (height > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, id),
  -- The same file uploaded again is the same photo.
  UNIQUE (property_id, original_sha256),
  FOREIGN KEY (property_id, category_id) REFERENCES gallery_category (property_id, id),
  FOREIGN KEY (property_id, unit_type_id) REFERENCES unit_type (property_id, id),
  FOREIGN KEY (property_id, unit_id) REFERENCES unit (property_id, id)
);

-- One cover photo per property.
CREATE UNIQUE INDEX gallery_photo_one_cover ON gallery_photo (property_id) WHERE is_cover;

-- WebP sizes of a photo (widths); a size wider than the original is not made.
CREATE TABLE gallery_variant (
  property_id uuid NOT NULL,
  photo_id uuid NOT NULL,
  size int NOT NULL CHECK (size IN (480, 960, 1600, 2400)),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes bigint NOT NULL CHECK (bytes > 0),
  PRIMARY KEY (property_id, photo_id, size),
  FOREIGN KEY (property_id, photo_id) REFERENCES gallery_photo (property_id, id) ON DELETE CASCADE
);

CREATE INDEX gallery_variant_sha_idx ON gallery_variant (property_id, sha256);
