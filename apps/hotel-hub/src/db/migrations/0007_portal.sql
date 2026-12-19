-- Guest portal (plan Task 15). The installation makes the token and sends only
-- its sha256 (portal.invite); the guest opens /portal/<token> on hotel-hub-web,
-- reads the guide and house rules and checks in online. The check-in goes to the
-- installation as portal.checkin; once it is answered, PortalPurge empties the
-- delivery and deletes the submission, so the hub keeps no guest data.

CREATE TABLE portal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  -- The installation's portal_link id; unique per tenant only, so another
  -- tenant naming the same id never reaches this row.
  portal_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  reservation_number text NOT NULL,
  arrival date NOT NULL,
  departure date NOT NULL CHECK (departure > arrival),
  guest_count int NOT NULL CHECK (guest_count >= 1),
  guide jsonb NOT NULL CHECK (jsonb_typeof(guide) = 'object'),
  house_rules jsonb NOT NULL CHECK (jsonb_typeof(house_rules) = 'object'),
  expires_at timestamptz NOT NULL,
  -- portal.revoke: the token answers 404 at once; PortalPurge drops the row
  -- when no check-in of it waits for the installation's answer.
  revoked_at timestamptz NULL,
  submitted_at timestamptz NULL,
  -- `key` of the check-in: the same key again answers 200, another one 409.
  submit_key text NULL,
  CHECK ((submitted_at IS NULL) = (submit_key IS NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, portal_id)
);

-- A check-in on its way to the installation. Deleted (and the delivery
-- emptied) by PortalPurge once the installation acked or nacked it.
CREATE TABLE portal_submission (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  portal_id uuid NOT NULL,
  payload jsonb NOT NULL,
  delivery_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, portal_id) REFERENCES portal (tenant_id, id),
  FOREIGN KEY (tenant_id, delivery_id) REFERENCES delivery (tenant_id, id)
);
