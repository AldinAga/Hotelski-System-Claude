-- POS link (phase 2, Task 6). A POS device is a till that posts its bills to
-- the folio of a guest in the house. It has no account: its credential is the
-- credential, and only the SHA-256 (lower-case hex) of it is stored, never the
-- credential. New table plus one widened CHECK on folio_line; no backfill, and
-- 0010 stays as it is.

CREATE TABLE pos_device (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  name text NOT NULL,
  credential_hash text NOT NULL UNIQUE CHECK (credential_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (property_id, id)
);

-- A folio line may now come from the POS (source_id is the POS bill id).
-- The CHECK of 0010 is unnamed: Postgres named it folio_line_source_type_check.
ALTER TABLE folio_line DROP CONSTRAINT folio_line_source_type_check;
ALTER TABLE folio_line ADD CONSTRAINT folio_line_source_type_check
  CHECK (source_type IN ('night_audit', 'check_out', 'no_show', 'manual', 'reversal', 'pos'));

-- One folio line per POS bill and property: the idempotency key of the POS
-- link is the POS bill id. The request-key index folio_line_key already
-- guards the same value; this one holds without the key columns.
CREATE UNIQUE INDEX folio_line_pos_source ON folio_line (property_id, source_id) WHERE source_type = 'pos';
