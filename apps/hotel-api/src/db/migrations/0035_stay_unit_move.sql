-- History of the moves of an in-house guest to another unit (recepcija gap, Task 2).
-- stay.unit_id stays the current unit; this table says where the stay was before and from which business day.
-- New table only, no backfill: stays that were never moved have no row. Composite keys (property_id, id) follow 0007.
-- moved_at is written by the application from CLOCK; effective_day is the open business day of the move.

CREATE TABLE stay_unit_move (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  stay_id uuid NOT NULL,
  from_unit_id uuid NOT NULL,
  to_unit_id uuid NOT NULL,
  effective_day date NOT NULL,
  reason text,
  moved_by uuid,
  moved_at timestamptz NOT NULL,
  UNIQUE (property_id, id),
  FOREIGN KEY (property_id, stay_id) REFERENCES stay (property_id, id),
  FOREIGN KEY (property_id, from_unit_id) REFERENCES unit (property_id, id),
  FOREIGN KEY (property_id, to_unit_id) REFERENCES unit (property_id, id),
  CONSTRAINT stay_unit_move_distinct_units CHECK (from_unit_id <> to_unit_id)
);

CREATE INDEX stay_unit_move_stay_idx ON stay_unit_move (property_id, stay_id, effective_day, moved_at);
