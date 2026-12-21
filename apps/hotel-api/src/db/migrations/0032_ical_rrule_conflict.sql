-- Phase 4i follow-up: an event with a RRULE that we do not expand is shown to the front desk as an open
-- conflict of kind 'rrule_ignored' (the sync closes it when the RRULE or the event is gone).
-- 0031 is not edited (migration fingerprint); its inline CHECK got the default name ical_conflict_kind_check.
ALTER TABLE ical_conflict DROP CONSTRAINT ical_conflict_kind_check;
ALTER TABLE ical_conflict ADD CONSTRAINT ical_conflict_kind_check
  CHECK (kind IN ('stay', 'type_full', 'manual_block', 'channels_overlap', 'cancelled_on_channel', 'rrule_ignored'));
