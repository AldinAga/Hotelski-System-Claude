-- Phase 6: heartbeat state that must survive a restart (seq never goes back, CA rule),
-- the update target the centre announced (H7, report only) and the crash queue (H21).
ALTER TABLE installation_licence
  ADD COLUMN IF NOT EXISTS heartbeat_seq bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_contact_at timestamptz,
  ADD COLUMN IF NOT EXISTS update_target jsonb,
  ADD COLUMN IF NOT EXISTS last_run_version text,
  ADD COLUMN IF NOT EXISTS pending_update_result jsonb;
CREATE TABLE IF NOT EXISTS crash_report_outbox (
  id bigserial PRIMARY KEY,
  report_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  occurred_at timestamptz NOT NULL,
  fingerprint text NOT NULL,
  version text NOT NULL,
  message text NOT NULL,
  stack text,
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  -- Refused by the centre (4xx other than 429): terminal, never resent, never "sent".
  refused_at timestamptz,
  refused_code text,
  CHECK (sent_at IS NULL OR refused_at IS NULL)
);
CREATE INDEX IF NOT EXISTS crash_report_outbox_due_idx ON crash_report_outbox (next_attempt_at) WHERE sent_at IS NULL AND refused_at IS NULL;
