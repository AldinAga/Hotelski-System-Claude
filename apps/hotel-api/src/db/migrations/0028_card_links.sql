-- Card payment links (phase 3, Task 14). The front desk sends the guest a link
-- to the hub's payment page; the hub hears it as card_link.create (token sha256
-- only, never the token) and answers payment.result. A paid link becomes a
-- card_link payment on the stay's folio (FolioService.payFromHub, keyed by the
-- link id). No card data is ever stored here.
--
-- status: pending until payment.result (paid, failed, expired).
-- problem: why a paid link needs the front desk: reservation_cancelled (the
-- money was taken for a cancelled reservation; no automatic refund) or
-- folio_closed (the folio was closed, so the payment is not posted).
CREATE TABLE card_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  reservation_id uuid NOT NULL,
  stay_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'expired')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  payment_id uuid,
  provider_ref text,
  problem text CHECK (problem IN ('reservation_cancelled', 'folio_closed')),
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  created_by uuid REFERENCES app_user (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  UNIQUE (property_id, id),
  CONSTRAINT card_link_key UNIQUE (property_id, idempotency_key),
  FOREIGN KEY (property_id, reservation_id) REFERENCES reservation (property_id, id),
  FOREIGN KEY (property_id, stay_id) REFERENCES stay (property_id, id),
  FOREIGN KEY (property_id, payment_id) REFERENCES payment (property_id, id),
  CHECK (payment_id IS NULL OR status = 'paid'),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
-- One live link per reservation: the protocol cannot withdraw a link, so a second one could be paid twice.
CREATE UNIQUE INDEX card_link_one_pending ON card_link (property_id, reservation_id) WHERE status = 'pending';
CREATE INDEX card_link_reservation_idx ON card_link (property_id, reservation_id, created_at);
