-- Booking requests from the hub (phase 3, Task 6): the website, widget and
-- REST API send `request.new`; the front desk confirms, offers something else
-- or declines, and the hub hears the outcome. The row is written by the
-- inbound handler (also in safe mode and without hotel.booking_engine).
--
-- Guarantee kinds (preflight N42): pay_at_hotel, card_link, bank_transfer.

CREATE TABLE booking_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  -- The hub's request id: one row per request, however often the hub sends it.
  hub_request_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('website', 'widget', 'api')),
  -- { firstName, lastName, email, phone? } as the guest typed it.
  guest jsonb NOT NULL CHECK (jsonb_typeof(guest) = 'object'),
  -- Null when the hub named a type or unit this installation does not have (then never available).
  unit_type_id uuid,
  unit_id uuid,
  arrival date NOT NULL,
  departure date NOT NULL CHECK (departure > arrival),
  adults int NOT NULL CHECK (adults >= 1),
  children int NOT NULL DEFAULT 0 CHECK (children >= 0),
  note text,
  language text NOT NULL,
  quoted_total_minor bigint,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'confirmed', 'offered_alternative', 'declined', 'expired')),
  reservation_id uuid,
  guarantee text CHECK (guarantee IN ('pay_at_hotel', 'card_link', 'bank_transfer')),
  -- When the hub received it from the guest: both deadlines count from here.
  received_at timestamptz NOT NULL,
  decided_at timestamptz,
  decided_by uuid,
  -- The request key of the decision: the same key again answers with the decision (200), another one 409.
  decision_key text,
  reminded_at timestamptz,
  UNIQUE (property_id, id),
  UNIQUE (property_id, hub_request_id),
  FOREIGN KEY (property_id, unit_type_id) REFERENCES unit_type (property_id, id),
  FOREIGN KEY (property_id, unit_id) REFERENCES unit (property_id, id),
  FOREIGN KEY (property_id, reservation_id) REFERENCES reservation (property_id, id),
  CHECK ((status = 'confirmed') = (reservation_id IS NOT NULL))
);
CREATE INDEX booking_request_new_idx ON booking_request (property_id, received_at) WHERE status = 'new';

ALTER TABLE property_settings
  ADD COLUMN request_reply_hours int NOT NULL DEFAULT 2 CHECK (request_reply_hours BETWEEN 1 AND 168),
  ADD COLUMN request_expire_hours int NOT NULL DEFAULT 24 CHECK (request_expire_hours BETWEEN 1 AND 720),
  ADD COLUMN guarantee_options text[] NOT NULL DEFAULT '{pay_at_hotel}'
    CHECK (cardinality(guarantee_options) >= 1 AND guarantee_options <@ ARRAY['pay_at_hotel', 'card_link', 'bank_transfer']),
  -- Made only by this installation (24 random bytes, base64url); null until the first PUT /settings/online.
  ADD COLUMN widget_public_key text,
  ADD COLUMN widget_allowed_origins text[] NOT NULL DEFAULT '{}',
  -- sha256 of the last settings.public sent to the hub (WidgetSettingsService).
  ADD COLUMN public_settings_hash text;
