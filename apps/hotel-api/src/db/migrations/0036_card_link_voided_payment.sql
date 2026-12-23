-- A payment that arrives on a card link the installation had already voided (change-dates expires the open link,
-- but the hub cannot withdraw it) is posted and flagged for the front desk: problem link_voided. 0030 named
-- reservation_cancelled, folio_closed and amount_mismatch.
ALTER TABLE card_link DROP CONSTRAINT card_link_problem_check;
ALTER TABLE card_link ADD CONSTRAINT card_link_problem_check
  CHECK (problem IN ('reservation_cancelled', 'folio_closed', 'amount_mismatch', 'link_voided'));
