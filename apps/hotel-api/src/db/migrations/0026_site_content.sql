-- Website content (phase 3, Task 8): the look, the pages and their blocks. The
-- package the hub receives is built from these rows plus the property, the
-- legal profile, the unit types and the gallery (src/website/site-package.ts).
-- The settings row and the home page are created by the API on first use
-- (SiteContentService), so a property set up after this migration gets them too.

CREATE TABLE site_settings (
  property_id uuid PRIMARY KEY REFERENCES property (id),
  theme text NOT NULL DEFAULT 'grand' CHECK (theme IN ('grand', 'atelier', 'retreat')),
  colors jsonb NOT NULL DEFAULT '{"primary": "#1f2933", "accent": "#b08d57"}',
  fonts jsonb NOT NULL DEFAULT '{"heading": "Cormorant Garamond", "body": "Inter"}',
  logo_photo_id uuid,
  -- sr first; the package keeps as many as the licence limit website_languages allows.
  languages text[] NOT NULL DEFAULT '{sr,en}',
  domain text,
  -- Raised by every content change; PUT /site/pages/:id/blocks must send the current one.
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Deleting the logo photo in the gallery clears the logo, nothing else.
  FOREIGN KEY (property_id, logo_photo_id) REFERENCES gallery_photo (property_id, id) ON DELETE SET NULL (logo_photo_id)
);

CREATE TABLE site_page (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  -- '' is the home page; others are lowercase words joined by - (packages/hub-protocol site.ts).
  slug text NOT NULL CHECK (slug ~ '^(|[a-z0-9]+(-[a-z0-9]+)*)$' AND length(slug) <= 100),
  title jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(title) = 'object'),
  position int NOT NULL,
  is_home boolean NOT NULL DEFAULT false,
  UNIQUE (property_id, id),
  -- With the slug unique, this also allows one home page per property.
  UNIQUE (property_id, slug),
  CHECK (is_home = (slug = ''))
);

CREATE TABLE site_block (
  id uuid PRIMARY KEY,
  property_id uuid NOT NULL REFERENCES property (id),
  page_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('hero', 'story', 'rooms', 'gallery', 'restaurant', 'offers', 'testimonials', 'location', 'faq', 'text')),
  hidden boolean NOT NULL DEFAULT false,
  position int NOT NULL,
  -- The block's own fields (title, text, photo, items …) as the hub protocol names them.
  content jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(content) = 'object'),
  UNIQUE (property_id, id),
  FOREIGN KEY (property_id, page_id) REFERENCES site_page (property_id, id) ON DELETE CASCADE
);

CREATE INDEX site_block_page_idx ON site_block (property_id, page_id, position);
