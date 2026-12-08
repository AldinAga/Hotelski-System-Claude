-- Housekeeping tasks (phase 2, Task 1). A checkout task is made by the
-- check-out hook when hotel.housekeeping is licensed; a manual task is made by
-- the owner or manager. unit.cleanliness (0005) stays the state of the unit.
-- New table only, no backfill. Composite keys (property_id, id) follow 0007.
-- created_on is the business date; done_at is written by the application from CLOCK.

CREATE TABLE housekeeping_task (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  unit_id uuid NOT NULL,
  stay_id uuid,
  kind text NOT NULL CHECK (kind IN ('checkout', 'manual')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  cleaner_id uuid,
  note text,
  created_on date NOT NULL,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, id),
  FOREIGN KEY (property_id, unit_id) REFERENCES unit (property_id, id),
  FOREIGN KEY (property_id, stay_id) REFERENCES stay (property_id, id),
  -- A checkout task belongs to a stay; a done task has its time.
  CONSTRAINT housekeeping_task_checkout_stay CHECK (kind <> 'checkout' OR stay_id IS NOT NULL),
  CONSTRAINT housekeeping_task_done_at CHECK ((status = 'done') = (done_at IS NOT NULL))
);

-- One open checkout task per stay: a repeated hook call cannot add a second.
CREATE UNIQUE INDEX housekeeping_task_one_open_checkout
  ON housekeeping_task (property_id, stay_id)
  WHERE kind = 'checkout' AND status = 'open';

CREATE INDEX housekeeping_task_open_idx ON housekeeping_task (property_id, unit_id) WHERE status = 'open';
