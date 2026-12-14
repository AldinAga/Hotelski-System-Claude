-- Guest portal and online check-in (phase 3, Task 15). The installation makes
-- the portal token, keeps only its sha256 and sends that to the hub
-- (portal.invite); the guest's check-in comes back as portal.checkin and is
-- kept sealed (SecretBox, HOTEL_SECRET_KEY) until the front desk applies it
-- (plan R11: document fields arrive with phase 1c).

-- The guide and the house rules the portal shows: { sr: '…', en: '…' }.
ALTER TABLE property_settings
  ADD COLUMN guide jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(guide) = 'object'),
  ADD COLUMN house_rules jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(house_rules) = 'object');

-- One row per invitation; the id is the portalId the hub knows. A new
-- invitation, a cancellation and the last check-out revoke the live one.
CREATE TABLE portal_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  reservation_id uuid NOT NULL,
  -- sha256 (hex) of the token; the token itself is never stored here.
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  -- The request key of POST /reservations/:id/portal-link: the same key answers with this row.
  request_key text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NULL,
  revoked_at timestamptz NULL,
  UNIQUE (property_id, id),
  UNIQUE (property_id, request_key),
  FOREIGN KEY (property_id, reservation_id) REFERENCES reservation (property_id, id)
);
CREATE UNIQUE INDEX portal_link_live ON portal_link (property_id, reservation_id) WHERE revoked_at IS NULL;

-- The guest's online check-in, one per portal link.
CREATE TABLE online_checkin (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES property (id),
  reservation_id uuid NOT NULL,
  portal_link_id uuid NOT NULL,
  -- SecretBox-sealed JSON { guests, arrivalTime?, rulesAccepted, submittedAt }; never in clear.
  payload_enc text NOT NULL,
  received_at timestamptz NOT NULL,
  -- The front desk copied it into the stay's guests.
  applied_at timestamptz NULL,
  applied_by uuid NULL,
  UNIQUE (property_id, id),
  UNIQUE (property_id, portal_link_id),
  FOREIGN KEY (property_id, reservation_id) REFERENCES reservation (property_id, id),
  FOREIGN KEY (property_id, portal_link_id) REFERENCES portal_link (property_id, id)
);
