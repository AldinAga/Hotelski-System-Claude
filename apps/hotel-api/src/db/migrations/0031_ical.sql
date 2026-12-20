-- iCal calendar sync (phase 4i, Task 4). New tables, plus two changes to unit_block.
--
-- Import: hotel-api pulls the feed's .ics URL. The URL is a secret of the installation: only the
-- SecretBox-sealed text (url_enc) and the host for display (url_host) are stored, never the URL.
-- Export: hotel-hub serves the calendar; here only sha256 of the token (token_hash) is kept.
-- One feed belongs to one unit (a type with several units has one feed per unit).

-- Nights taken from a channel are blocks with the reason 'channel'. They have no author: created_by
-- may be empty for that reason only. The reason CHECK of 0005 has its default column-constraint name.
ALTER TABLE unit_block DROP CONSTRAINT unit_block_reason_check;
ALTER TABLE unit_block ADD CONSTRAINT unit_block_reason_check
  CHECK (reason IN ('maintenance', 'owner_use', 'other', 'channel'));
ALTER TABLE unit_block ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE unit_block ADD CONSTRAINT unit_block_created_by_check
  CHECK (created_by IS NOT NULL OR reason = 'channel');
-- UNIQUE (property_id, id) on unit_block exists since 0016 and is the target of ical_block_link's foreign key.

CREATE TABLE ical_feed (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  unit_id uuid NOT NULL,
  direction text NOT NULL CHECK (direction IN ('import', 'export')),
  channel text NOT NULL CHECK (channel IN ('airbnb', 'booking', 'expedia', 'vrbo', 'other')),
  enabled boolean NOT NULL DEFAULT true,
  url_enc text,
  url_host text,
  token_hash text CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  token_rotated_at timestamptz,
  etag text,
  last_modified text,
  last_attempt_at timestamptz,
  -- The last pull that returned a usable body (200 or 304). With ICAL_STALE_MS it marks a feed "stale".
  last_ok_at timestamptz,
  last_outcome text CHECK (last_outcome IN ('ok', 'not_modified', 'failed')),
  last_error_code text,
  warnings text[] NOT NULL DEFAULT '{}',
  consecutive_errors int NOT NULL DEFAULT 0,
  -- Counters of the release rule (ical-release.ts, FeedCounters).
  empty_streak int NOT NULL DEFAULT 0,
  first_empty_at timestamptz,
  last_body_clean boolean NOT NULL DEFAULT true,
  next_pull_at timestamptz,
  lease_until timestamptz,
  export_revision bigint NOT NULL DEFAULT 0,
  export_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, id),
  CONSTRAINT ical_feed_unit_dir_channel UNIQUE (property_id, unit_id, direction, channel),
  CONSTRAINT ical_feed_token_hash_key UNIQUE (token_hash),
  FOREIGN KEY (property_id, unit_id) REFERENCES unit (property_id, id),
  CONSTRAINT ical_feed_direction_fields CHECK (
    (direction = 'import' AND url_enc IS NOT NULL AND url_host IS NOT NULL AND token_hash IS NULL)
    OR (direction = 'export' AND url_enc IS NULL AND url_host IS NULL AND token_hash IS NOT NULL)
  )
);
CREATE INDEX ical_feed_due_idx ON ical_feed (next_pull_at) WHERE direction = 'import' AND enabled;

-- What the last pulls saw. No SUMMARY or DESCRIPTION: only the hash of the UID (key), the nights and the status.
CREATE TABLE ical_event (
  property_id uuid NOT NULL REFERENCES property (id),
  feed_id uuid NOT NULL,
  key text NOT NULL,
  night_from date NOT NULL,
  night_to date NOT NULL,
  in_last_body boolean NOT NULL DEFAULT true,
  missing_count int NOT NULL DEFAULT 0,
  first_missing_at timestamptz,
  reservation_id uuid,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (property_id, feed_id, key),
  CHECK (night_to > night_from),
  FOREIGN KEY (property_id, feed_id) REFERENCES ical_feed (property_id, id) ON DELETE CASCADE,
  FOREIGN KEY (property_id, reservation_id) REFERENCES reservation (property_id, id)
);

-- Which channels hold a block: a block of reason 'channel' covers the union of its channels' events.
-- A link without a channel would be a block nobody releases, so it cannot exist: the last channel
-- leaving removes the block instead (IcalFeedsService.releaseChannel).
-- Foreign keys: ical_event, ical_conflict (feed) and ical_block_link (block) cascade with their parent;
-- the references to unit, stay and reservation do not, so history of a conflict keeps those rows
-- (the application never deletes units, stays or reservations).
-- Lock order (see InventoryService): unit row, then the ical_feed row, then the scope locks and
-- inventory_day rows; the links are locked after the feed.
CREATE TABLE ical_block_link (
  property_id uuid NOT NULL REFERENCES property (id),
  block_id uuid NOT NULL,
  channels text[] NOT NULL CHECK (cardinality(channels) > 0),
  PRIMARY KEY (property_id, block_id),
  FOREIGN KEY (property_id, block_id) REFERENCES unit_block (property_id, id) ON DELETE CASCADE
);

-- A night a channel wants that we cannot give: shown to the front desk, never overwritten.
CREATE TABLE ical_conflict (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  unit_id uuid NOT NULL,
  feed_id uuid NOT NULL,
  night_from date NOT NULL,
  night_to date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('stay', 'type_full', 'manual_block', 'channels_overlap', 'cancelled_on_channel')),
  stay_id uuid,
  reservation_id uuid,
  detected_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (property_id, id),
  CHECK (night_to > night_from),
  FOREIGN KEY (property_id, unit_id) REFERENCES unit (property_id, id),
  FOREIGN KEY (property_id, feed_id) REFERENCES ical_feed (property_id, id) ON DELETE CASCADE,
  FOREIGN KEY (property_id, stay_id) REFERENCES stay (property_id, id),
  FOREIGN KEY (property_id, reservation_id) REFERENCES reservation (property_id, id)
);
CREATE UNIQUE INDEX ical_conflict_open ON ical_conflict (
  property_id, feed_id, kind, night_from, night_to, COALESCE(stay_id, '00000000-0000-0000-0000-000000000000'::uuid)
) WHERE resolved_at IS NULL;
