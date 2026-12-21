-- From here on answered_at is the Admin Panel's signed issued_at (it orders
-- answers: an answer to a check that started earlier but was signed later is the
-- newer one), and received_at is when the hub got it, on the hub's own clock (the
-- 5 minute window of an active answer without dates). Rows written before this
-- migration have answered_at on the hub's clock and no received_at; the hub then
-- reads answered_at as the time received, as before.
ALTER TABLE tenant_licence ADD COLUMN received_at timestamptz NULL;
