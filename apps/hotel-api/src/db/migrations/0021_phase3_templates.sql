-- Phase 3 e-mails (Task 1): the outbox accepts the templates of booking
-- requests, card payment links and the guest portal. The texts are in
-- src/mail/templates.ts; the tasks that queue them are 6, 14 and 15.
-- Same pattern as 0018 (payment_method_check): drop and re-add the CHECK.

ALTER TABLE outbox_message DROP CONSTRAINT outbox_message_template_check;
ALTER TABLE outbox_message
  ADD CONSTRAINT outbox_message_template_check
  CHECK (template IN (
    'reservation_confirmed',
    'reservation_cancelled',
    'booking_request_pending',
    'booking_request_alternative',
    'booking_request_declined',
    'booking_request_expired',
    'card_link',
    'portal_invite'
  ));
