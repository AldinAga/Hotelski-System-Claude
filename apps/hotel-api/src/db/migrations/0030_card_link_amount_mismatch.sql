-- A paid card link whose amount the hub reports differently from the link
-- (final fix wave A-I1): nothing is posted, the link is paid with problem
-- amount_mismatch and the front desk settles it by hand. 0028 named only
-- reservation_cancelled and folio_closed.
ALTER TABLE card_link DROP CONSTRAINT card_link_problem_check;
ALTER TABLE card_link ADD CONSTRAINT card_link_problem_check
  CHECK (problem IN ('reservation_cancelled', 'folio_closed', 'amount_mismatch'));
