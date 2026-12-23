-- card_link.cancel: the installation withdraws a pending link (its amount no longer
-- fits the stay), so the guest's page stops offering it. A cancelled link is final
-- like paid, failed and expired: decided_at is set, no callback pays it.
ALTER TABLE payment_link DROP CONSTRAINT payment_link_status_check;
ALTER TABLE payment_link ADD CONSTRAINT payment_link_status_check
  CHECK (status IN ('pending', 'paid', 'failed', 'expired', 'cancelled'));
