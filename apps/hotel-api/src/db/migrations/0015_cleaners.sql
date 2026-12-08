-- External cleaners (phase 2, Task 2). A cleaner has no account: the link
-- /ciscenje/<token> is the credential. Only the SHA-256 of the token is stored
-- (lower-case hex), never the token. New table plus one foreign key on the
-- cleaner_id column that 0014 already added; no backfill.

CREATE TABLE cleaner (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, id)
);

ALTER TABLE housekeeping_task
  ADD CONSTRAINT housekeeping_task_cleaner_fk
  FOREIGN KEY (property_id, cleaner_id) REFERENCES cleaner (property_id, id);

CREATE INDEX housekeeping_task_cleaner_idx ON housekeeping_task (property_id, cleaner_id) WHERE status = 'open';
