-- Maintenance issues (phase 2, Task 4). An issue may own one unit_block (reason
-- 'maintenance'); resolving the issue removes only that block. New table only,
-- no backfill. Composite keys (property_id, id) follow 0007 and 0014.
-- idempotency_key + request_hash: a repeated POST with the same key returns the
-- first issue; the key is unique per property.

-- unit_block (0005) had no (property_id, id) key; the issue points at it with a
-- composite foreign key. A block deleted by hand leaves the issue without a block.
ALTER TABLE unit_block ADD CONSTRAINT unit_block_property_id_key UNIQUE (property_id, id);

CREATE TABLE maintenance_issue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  unit_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description text CHECK (length(description) <= 2000),
  severity text NOT NULL CHECK (severity IN ('low', 'normal', 'high')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
  block_id uuid,
  reported_by uuid NOT NULL REFERENCES app_user (id),
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (property_id, id),
  UNIQUE (property_id, idempotency_key),
  FOREIGN KEY (property_id, unit_id) REFERENCES unit (property_id, id),
  FOREIGN KEY (property_id, block_id) REFERENCES unit_block (property_id, id) ON DELETE SET NULL (block_id),
  CONSTRAINT maintenance_issue_resolved_at CHECK ((status = 'resolved') = (resolved_at IS NOT NULL))
);

-- A block belongs to at most one issue.
CREATE UNIQUE INDEX maintenance_issue_block_idx ON maintenance_issue (block_id) WHERE block_id IS NOT NULL;

CREATE INDEX maintenance_issue_unit_idx ON maintenance_issue (property_id, unit_id, created_at);
