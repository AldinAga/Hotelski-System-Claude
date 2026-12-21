-- Phase 6 follow-up: the highest heartbeat seq the centre answered 200 to. heartbeat_seq (0020) is taken
-- before every send, failed ones too, so a step measured from it ran out of the centre's window
-- (seq <= stored + 1,000,000, the first counted beat <= 1,000,000) after a few failed sends once the
-- clock floor passed 1,000,000 minutes (26.11.2027). The jump is now measured from this column.
-- 0020 is not edited (migration fingerprint).
ALTER TABLE installation_licence
  ADD COLUMN IF NOT EXISTS heartbeat_seq_accepted bigint NOT NULL DEFAULT 0;
