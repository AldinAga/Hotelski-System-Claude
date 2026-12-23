# Licence states: test coverage matrix (2026-12-23)

Goal: expired = read only (safe_mode) or locked (hard_lock), suspended and revoked = locked, on the front desk
(`apps/hotel-api`), the hub (`apps/hotel-hub`) and the guest side (`apps/hotel-hub-web`). Written from reading the
specs; nothing was run (no pnpm or Docker on this machine, CI is the check). A cell names the test that covers it
(file, then test or describe) or says NEDOSTAJE. "NEW" marks a test added with this matrix.

On the hub, "revoked" is the signed `none` answer (the Admin Panel no longer has this installation active) and a
cancelled subscription is answered as one of the four hub statuses, so those columns are shared.

## Files

| Key | File |
|---|---|
| S | `apps/hotel-api/test/licence-states.e2e-spec.ts` (every route x every state, `every route answers as the rules say`) |
| R | `apps/hotel-api/test/licence-expired-readonly.e2e-spec.ts` |
| W | `apps/hotel-api/test/licence-expired-writes.e2e-spec.ts` |
| F | `apps/hotel-api/test/licence-expiry-flows.e2e-spec.ts` |
| V | `apps/hotel-api/test/licence-revoked.e2e-spec.ts` |
| L | `apps/hotel-api/test/licence-lifecycle.e2e-spec.ts` (steps 1-8) |
| HR | `apps/hotel-hub/test/licensed-routes.e2e-spec.ts` (`as the licence ends`) |
| HL | `apps/hotel-hub/test/licence-lifecycle.e2e-spec.ts` (steps 1-7) |
| HG | `apps/hotel-hub/test/licence-expired-guest.e2e-spec.ts` |
| HB | `apps/hotel-hub/test/blobs-licence.e2e-spec.ts` |
| HS | `apps/hotel-hub/test/sync-licence.e2e-spec.ts` |
| HT | `apps/hotel-hub/test/tenant-licence.e2e-spec.ts` |

## hotel-api routes

| Surface | active | expired safe_mode | expired hard_lock | suspended | revoked |
|---|---|---|---|---|---|
| Reads (lists, folio, calendar) | S `VALID`, `GRACE`; L step 1 (`routes(ALLOWED)`) | S `EXPIRED, safe_mode`; R `safe_mode: the reports, calendar...` (no table changes, except the two site reads below) | S `EXPIRED, hard_lock`; R `hard_lock: every licensed read` (no table changes) | S `suspended subscription...` (both modes), L step 3 (`GET /guests`, `GET /units`); NEW F (`GET /guests`, folio, business day, no table changes) | S `revoked installation...` (both modes), V `every read and every new action is 403 licence_revoked` |
| Reports and CSV (`format=csv`) | S (`GET /reports/*`); reports tests | R `safe_mode: the reports...` (JSON and CSV answer 200, no table changes) | R `hard_lock: every licensed read, JSON and CSV` (`expired_hard_lock`) | S only, route level with zero ids (no `format=csv` request; the guard answers before the handler, so JSON and CSV share the refusal) | S only, same as suspended |
| Site preview (`GET /site`, `GET /site/preview-package`) | S class S | S; R `NALAZ: ... writes the default site on its first read after expiry` (a read that WRITES: it seeds the site once; pinned, owner decides) | S; R hard_lock sweep (refused) | S (`licence_suspended`) | S (`licence_revoked`) |
| Writes, real payloads, no table changes | W test 2 (renewal, `silent` control) | W test 1 (16 requests, whole-database fingerprint); F `safe_mode: new sales and changes` | W test 1; F `hard_lock: the same requests` | NEW W test 1 and 2 (suspended, both modes); L step 3 only counts guests | NEW W test 1 and 2 (revoked, both modes; adds the whole-database fingerprint and 15 requests to V's 5 requests and 4 counts); V `every read and every new action...` |
| Business day (view, close) | L step 1 | F `safe_mode: the day closes`; S (`S` class) | F `hard_lock`; V (revoked, expired hard_lock) | NEW F `a suspended subscription` (safe_mode close works, hard_lock `expired_hard_lock`) | V `the day closes and posts the night`; V night audit |
| Payment, refund, document, check-out | L step 1 (`pay`) | F `safe_mode: reading, payment, documents and check-out...` | F `hard_lock`; S (`H`) | NEW F `a suspended subscription` (real payment, receipt, check-out); S, L step 3 only with zero ids | V `the guest in the house under revocation` (4 rows) |
| Open routes (health, licence, auth, setup) | S class O | S class O; R | S class O | S class O, L `openRoutesAnswer` | V `routes that need no licence` |
| Clock, restart, renewal | L steps 1, 2, 4, 8; `licence-clock-rollback` | L step 7a; W test 2 | L step 7b | L steps 3, 4, 5 (restart, outage, reactivation) | L step 6; V `survives a restart`, `lifted only by a signed licence` |
| Route table complete (new route needs a row) | S `the table` (4 tests) | same | same | same | same |

## hotel-web (receptionist screens)

| Surface | Covered by |
|---|---|
| Banner text per state and mode | `licence-banner.test.tsx`: EXPIRED safe_mode, EXPIRED hard_lock, GRACE, suspended and cancelled (both modes), revoked (safe_mode, hard_lock, VALID licence); nothing shown while valid |
| Texts for every refusal code | `licence-texts.test.ts`: every guard code, hard_lock that is really suspended, cancelled or revoked |
| Licence screen | `app/podesavanja/licenca/page.test.tsx`: state sentence equals banner sentence, `Istekla` versus `Suspendovana`, `403 licence_suspended` is not a role refusal |

No gap found in hotel-web.

## hotel-hub (public site, booking engine, guest portal, sync, blobs)

The hub has no preview of its own (no route or page named preview in `hotel-hub` or `hotel-hub-web`); the site preview is
the hotel-api `GET /site/preview-package` row above.

| Surface | active | expired | suspended | none (revoked) |
|---|---|---|---|---|
| Public site (`GET /v1/sites/resolve`, media) | HR `read` probes; HL `routes('active')` | HR `a real expiry` (served); HL step 6 | HR `suspended` (refused: `available: false`, media 404); HL step 3; NEW HG (real request, no table changes) | HR `none`; HL step 5; NEW HG |
| Booking engine (config, availability, request) | HR probes (200, 422); HG renewal test (request stored) | HR (403 `module_not_licensed`); HG test 1 (real bodies, no table changes) | HR `suspended`; HL step 3 (`{}` bodies); NEW HG (real bodies, no table changes) | HR `none`; HL step 5; NEW HG |
| Guest portal (guide, check-in) | HR probes; HG renewal (check-in stored) | HR (guide served with `licence: 'expired'`, check-in 403); HG test 1 | HR `suspended` (404); HL step 3; NEW HG (real check-in body, no table changes) | HR `none`; HL step 5; NEW HG |
| Payment page and start | HR probes; HG renewal | HR; HG test 1 (page readable, start 403) | HR `suspended` (404); HL step 3; NEW HG | HR `none`; HL step 5; NEW HG |
| Sync (`/v1/sync` upgrade, frames) | HS `an active tenant connects` | HS `expired` (403 at upgrade); HS `a licence that lapses while connected` (close 4403, frame not stored) | HS `suspended`; HL (`WebSocket /v1/sync`) | HS `none`; HL step 5 |
| Blobs (`missing`, `PUT`) | HB `an active tenant uploads` | HB `expired` (403, nothing stored) | HB `suspended`, `a licence that is suspended later closes the upload` | HB `none` |
| Licence rules (cache, outage, signature, 429, restart) | HT | HT `a signed expired keeps the modules...` and the neighbours | HT `@TenantModule: ... suspended 403`, `a 429 after a signed suspended` | HT `a signed none because...` |

hotel-hub-web renders what the hub says: `b/[publicKey]/page.test.tsx` (403 and `licence: 'expired'`),
`portal/[token]/page.test.tsx`, `placanje/[token]/page.test.tsx`, `checkin-form.test.tsx`, `booking-app.test.tsx`,
`site-page.test.tsx` and `middleware.test.ts` (unavailable site), `unavailable-text.test.ts` (no licence word reaches a guest).
No gap found there.

## Gaps found and what was added

1. hotel-api, suspended and revoked, real payloads and a whole-database fingerprint. Before: codes with zero ids (S),
   guest counts (L step 3), five requests and four counts (V). Added: the 15 requests of W run in `suspended` and
   `revoked` x `safe_mode` and `hard_lock`, refused with `licence_suspended` / `licence_revoked`, no table changed, and the
   same requests succeed after a signed active licence (suspended) or a signed 200 licence (revoked).
2. hotel-api, suspended, the four in-house actions as real work (F). Before: guard level only (S, L step 3, zero ids). Added:
   safe_mode (payment of the exact balance, receipt, check-out, day close work; folio, receipt read and business day are
   `licence_suspended`; new work refused, row counts unchanged) and hard_lock (the four are `expired_hard_lock` with
   `licenceStatus: suspended`, the house unchanged). This pins the current rule, which the owner still has as an open
   question (`docs/contracts/admin-panel.md`).
3. hub, suspended and none, real bodies and a fingerprint (HG). Before: `{}` bodies and no database check (HR, HL). Added: one
   test per status in HG; the renewal test that follows it is the control that the same bodies succeed when active.

Everything else in both tables is covered by the named test.
