# Hosted hotel installation

One isolated stack (api, web, PostgreSQL) per client on the VPS. It is not multi-tenant and shares
nothing with other clients. The repo deploys nothing: the operator runs these steps.

## Before you start

- There is no backup. The installation backup job does not exist yet (plan H9), so the database
  volume `hotel-<slug>-postgres-data` is the only copy. Do not host a client who needs one until it does.
- The image: the owner publishes a release image and passes its ref as `HOTEL_IMAGE`. No registry
  is chosen yet (plan H8).

## Steps

1. In the Centralni admin create the client and a subscription for product `hotel`, then an
   installation with kind `hosted` and copy its activation code. The plan must carry the limits
   `rooms` and `users`.
2. Copy `hotel-hosted.env.example` to `<slug>.env`, set `chmod 600`, fill every value. Take
   `HOTEL_ROOT_KEYSET` from `GET /v1/keys` of the centre and generate a fresh `HOTEL_SECRET_KEY`
   and database password for this client.
3. Start it: `docker compose -f docker-compose.hosted.yml --env-file <slug>.env up -d --wait`.
4. Read the setup token from the API log: `docker compose -f docker-compose.hosted.yml --env-file <slug>.env logs api | grep "Kod za prvo podešavanje"`.
5. Put the reverse proxy (HTTPS) in front of `127.0.0.1:<HOTEL_WEB_PORT>`, open the reception
   site, go to `/aktivacija`, enter the setup token and the activation code.

## Notes

- Ports are bound to `127.0.0.1` on purpose; only the reverse proxy reaches them.
- `CENTRAL_ADMIN_ALLOW_HTTP` is not set: the centre must be reached over https.
- The api runs with `HOTEL_ENV=production` (fixed in the compose file). `apps/hotel-api/src/production-guard.ts`
  then refuses to start unless `CENTRAL_ADMIN_URL` is exactly `https://admin.ald1n.com` (the compose default),
  `HOTEL_ROOT_KEYSET` holds only the production root keys and `HOTEL_SECRET_KEY` is set. A refused start keeps the
  container up with `/health` 503 and the reason in `docker compose … logs api`. `PRODUCTION_ROOT_PUBLIC_KEYS`
  holds the single production root key, so an empty root list no longer blocks a hosted start; `HOTEL_ROOT_KEYSET`
  must carry the same key, and the list must be extended when the root is rotated.
- `HOTEL_WEB_ORIGIN` is required: the public https origin of the reception site, e.g. `https://recepcija.hotel.rs`
  (a comma-separated list is allowed; no http, wildcard or path). Compose refuses to start without it, and the
  guard refuses any value that is not a list of https origins.
- Several clients on one VPS need different `HOTEL_API_PORT` and `HOTEL_WEB_PORT`.
- Updating is manual: set the new `HOTEL_IMAGE` and run `up -d` again. Take a copy of the volume first.
  The volume `hotel-<slug>-spool` holds crash reports written while the process was dying; it survives the
  recreated container, so a crash of the old version is still reported by the new one.
