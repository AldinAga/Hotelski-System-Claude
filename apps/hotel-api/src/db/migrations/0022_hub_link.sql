-- The installation's link to hotel-hub (phase 3, Task 3). The installation
-- pairs once with a one-time code and then keeps a WebSocket open to the hub;
-- the hub never calls in. New tables only.

-- One row per property: where the hub is and the credential it issued. The
-- credential is kept SecretBox-sealed (HOTEL_SECRET_KEY), never in clear.
-- hub_url is the hub API origin as http(s); the WebSocket is the same origin
-- with ws(s) and the path /v1/sync (src/hub-link/hub-link.service.ts, syncUrl).
-- public_base_url is the origin of hotel-hub-web, for links in guest mail.
-- last_error is a short code (hub-link.service.ts, HubLinkError), never a message.
CREATE TABLE hub_link (
  property_id uuid PRIMARY KEY REFERENCES property (id),
  hub_url text NOT NULL,
  public_base_url text NOT NULL,
  credential_enc text NOT NULL,
  tenant_slug text NOT NULL,
  paired_at timestamptz NOT NULL DEFAULT now(),
  last_connected_at timestamptz,
  last_error text
);

-- Messages to the hub, written in the transaction of the change they report.
-- Sent in created_at order (clock_timestamp, so two messages of one transaction
-- keep their order) and again after every reconnect until the hub answers:
-- ack sets acked_at, nack (refused for content or ownership) sets failed_at and
-- last_error and ends the resending. The id is the message id the hub dedupes on.
-- stream (hub-outbox.service.ts, streamOf): only the oldest unanswered message of
-- a stream is out at a time, so an older site.publish never lands after a newer one.
CREATE TABLE hub_outbox (
  id uuid PRIMARY KEY,
  property_id uuid NOT NULL REFERENCES property (id),
  type text NOT NULL,
  stream text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  acked_at timestamptz,
  failed_at timestamptz,
  last_error text,
  UNIQUE (property_id, id)
);
CREATE INDEX hub_outbox_pending ON hub_outbox (property_id, stream, created_at) WHERE acked_at IS NULL AND failed_at IS NULL;

-- Messages from the hub already handled: a message delivered twice is handled once.
-- The row is written in the same transaction as the handler, so a handler that
-- fails leaves no row and the message is handled when the hub sends it again.
CREATE TABLE hub_inbound (
  property_id uuid NOT NULL REFERENCES property (id),
  message_id uuid NOT NULL,
  type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (property_id, message_id)
);
