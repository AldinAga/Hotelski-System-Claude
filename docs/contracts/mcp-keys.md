# Ključevi za automatizaciju (MCP)

Vlasnik objekta pravi ključ kojim MCP server (ili druga skripta) čita podatke hotela bez prijave u recepciju.
Ugovor važi za `apps/hotel-api`. Uzor je POS-ov dizajn MCP ključeva, prilagođen hotelu: jedna instalacija ima
jedan objekat (`property`), a uloge su `owner`, `manager`, `receptionist` i `housekeeping`.

## Model

- Ključ je `mk_` i 43 znaka base64url (32 slučajna bajta). Šalje se kao `Authorization: Bearer mk_…`.
- U bazi (`mcp_api_key`, migracija `0037_mcp_api_key.sql`) stoji samo SHA-256 ključa kao hex (`key_hash`,
  jedinstven indeks) i `key_prefix`: prvih 8 znakova posle `mk_`, da se ključevi razlikuju u listi. Pun ključ
  vraća samo odgovor na pravljenje, jednom, sa `Cache-Control: no-store`.
- Polja: `id`, `property_id`, `user_id` (vlasnik koji ga je napravio), `name` (1–100), `key_prefix`, `key_hash`,
  `scope` (`read` ili `write`), `expires_at`, `revoked_at`, `last_used_at`, `created_at`.
- Rok: podrazumevano 90 dana; `expiresInDays` se zaokružuje naniže i drži u opsegu 1–365. Tekst ili `NaN` je
  422 `validation_failed`.
- `last_used_at` se upisuje najviše jednom u minutu po ključu. Neuspeo upis ne ruši poziv.

## Ko je pozivalac

`AuthGuard` (globalni, pre `LicenceGuard`) gleda `Authorization`. Ako je to `Bearer mk_…`, kolačić se ne čita:
ključ ne postaje sesija i sesija ne postaje ključ. Bearer bez `mk_` se ignoriše kao i ranije.

Redosled provere ključa:

1. Ruta sa `@RejectApiKey` odbija svaki ključ sa 403 `api_key_rejected`, pre nego što se ključ potraži u bazi
   (i nepoznat ključ dobija 403, ne 401).
2. Ključ mora da postoji, da nije opozvan ni istekao, da mu je korisnik aktivan, da ima ulogu `owner`, da pripada
   objektu ključa i da objekat postoji. Inače 401 `session_required`, isti odgovor kao za lošu sesiju.
   Skidanje uloge vlasnika ili deaktivacija gase ključ (preko API-ja trajno, vidi dole).

Ključevi se opozivaju (`revoked_at = now()`, u istoj transakciji kao brisanje sesija; i staging skripta radi novu lozinku, brisanje sesija i opoziv u jednoj transakciji) svuda gde se korisniku gase sve sesije: reset TOTP-a
(`POST /users/:id/reset-totp` i recovery CLI), deaktivacija ili promena uloge kroz `PATCH /users/:id`, i reset
lozinke staging skriptom `scripts/staging-reset-owner.mjs`. Već opozvan ključ zadržava raniji `revoked_at`.
Ponovna aktivacija ili vraćanje uloge vlasnika ne oživljava ključ: vlasnik pravi novi. Samo ručna izmena reda
`app_user` u bazi, mimo API-ja, ostavlja ključ netaknut, pa ga vraćanje stanja ponovo uključuje.
3. Metod koji nije GET, HEAD ili OPTIONS: ključ `read` dobija 403 `api_key_read_only`; ključ `write` prolazi samo
   na ruti sa `@AllowApiKey`, inače 403 `api_key_write_closed`. Zatvoreno po defaultu: nova ruta je nedostupna
   ključu dok je neko ne označi.
4. Na `@Public` ruti važeći ključ ne donosi ništa (ruta radi kao bez njega). Na ostalim rutama `req.user` je
   vlasnik iz reda ključa, sa `propertyId` iz reda ključa (nikad iz zaglavlja, upita ni tela), `sessionId` je
   `mcp:<id ključa>` (nije prava sesija), a `req.apiKey` nosi `id` i `scope`.
5. Zatim isti `@Roles` i isti `LicenceGuard` kao za vlasnika: istek (`safe_mode`, `hard_lock`), suspenzija i opoziv
   instalacije daju ključu iste odgovore kao vlasnikovoj sesiji.

Poruke grešaka ne sadrže ključ, a nijedan log ga ne ispisuje.

Za razliku od POS-a, `@RejectApiKey` se proverava pre traženja ključa: na takvoj ruti i nepoznat ključ dobija 403,
a baza se ne pita. Ostale usluge čitaju objekat preko `PropertyContext` (jedan objekat po instalaciji, indeks
`property_singleton`), kao i za sesiju; `req.user.propertyId` iz reda ključa se sa njim slaže zato što objekat
postoji samo jedan. Rute `/mcp-keys` ga čitaju direktno iz `req.user`.

## Rute `/mcp-keys`

Samo `@Roles('owner')`, samo sesija (`@RejectApiKey`). Objekat je objekat korisnika sesije.

| Ruta | Telo / odgovor | Licenca |
|---|---|---|
| `POST /mcp-keys` | `{ name, scope, expiresInDays? }` → 201 prikaz + `key` | `mcp_key.manage`, blokirano posle isteka (B) |
| `GET /mcp-keys` | lista prikaza, bez ključa i heša | `mcp_key.view`, radi u `safe_mode` (S) |
| `DELETE /mcp-keys/:id` | 200 prikaz sa `revokedAt`; ponovni opoziv vraća isti prikaz; tuđ ili nepostojeći ključ 404 `mcp_key_not_found` | `mcp_key.revoke`, radi u `safe_mode` (S) |

Prikaz: `id`, `name`, `keyPrefix`, `scope`, `userId`, `expiresAt`, `revokedAt`, `lastUsedAt`, `createdAt`.
Pravljenje i opoziv pišu audit (`mcp_key.create`, `mcp_key.revoke`) sa imenom, prefiksom, opsegom i rokom, bez
ključa i heša. Opoziv je izuzet iz isteka kao `cleaner.link.revoke`, ali pod `hard_lock`, suspenzijom i opozivom
instalacije je zaključan kao i sve ostalo; tada ni ključ ne prolazi nijednu licenciranu rutu.

## Klasifikacija ruta

`test/mcp-keys.e2e-spec.ts` drži istu tabelu, poredi je sa dekoratorima aplikacije i šalje pravi ključ na svaku
rutu. Nova ruta pada u testu dok ne dobije red. Kategorije:

- **read-ok (R):** GET bez `@RejectApiKey`. Oba opsega čitaju.
- **rejected (X):** `@RejectApiKey`, 403 za oba opsega, svaki metod.
- **write-closed (W):** menja podatke, nema `@AllowApiKey`. `read` dobija `api_key_read_only`, `write`
  `api_key_write_closed`.

Ruta za audit log ne postoji (test to drži); kad nastane, ide u rejected.

### Rejected

| Metod | Ruta | Razlog |
|---|---|---|
| GET | `/auth/config` | prijava je za ljude |
| POST | `/auth/login` | prijava je za ljude |
| POST | `/auth/logout` | sesija, ne ključ |
| GET | `/auth/me` | sesija, ne ključ |
| GET | `/setup/status` | prvo podešavanje |
| POST | `/setup/activate` | aktivacija instalacije |
| POST | `/setup/owner` | pravi vlasnika |
| POST | `/setup/confirm` | TOTP vlasnika |
| GET | `/licence` | licenca |
| GET | `/licence/details` | licenca i instalacija |
| POST | `/users` | pravi nalog |
| PATCH | `/users/:id` | ime, uloga, aktivnost |
| POST | `/users/:id/reset-totp` | TOTP |
| POST | `/mcp-keys` | ključ ne pravi ključeve |
| GET | `/mcp-keys` | ključ ne vidi ključeve |
| DELETE | `/mcp-keys/:id` | ključ ne opoziva ključeve |
| PUT | `/settings/online` | dozvoljeni origin-i javnog API-ja |
| POST | `/settings/online/rotate-key` | izdaje ključ vidžeta |
| PUT | `/settings/business` | PDV stope (fiskalni parametri) |
| POST | `/stays/:id/folio/company-invoice` | faktura ide u SEF |
| POST | `/reservations/:id/portal-link` | pozivnica gostu, trajni pristup |
| POST | `/cleaners` | link čistačice, trajni pristup |
| POST | `/cleaners/:id/rotate` | novi link čistačice |
| POST | `/cleaners/:id/deactivate` | upravljanje linkom čistačice |
| POST | `/hub/pair` | akreditiv huba |
| POST | `/ical/feeds` | token iCal izvoza |
| POST | `/ical/feeds/:id/rotate` | novi token iCal izvoza |
| PUT | `/legal-profile` | pravni i fiskalni profil |
| POST | `/reservations/:id/card-link` | link za plaćanje, trajni pristup |
| POST | `/pos/devices` | akreditiv POS kase |
| POST | `/pos/devices/:id/revoke` | upravljanje POS kasom |
| POST | `/documents/:id/sef` | SEF |
| GET | `/documents/:id/sef` | SEF (i čitanje) |

### Read-ok

Sve su GET. Javne (`@Public`) rute ključ ne menja: proveri se, ali ruta radi kao bez njega.

| Ruta | Napomena |
|---|---|
| `/health` | javna |
| `/booking-requests`, `/booking-requests/count` | |
| `/settings/online` | `publicKey` vidžeta je javan po nameni |
| `/business-day`, `/settings/business`, `/business-days`, `/business-days/:day` | |
| `/calendar`, `/front-desk/board` | |
| `/companies`, `/companies/:id` | |
| `/stays/:id/folio`, `/stays/:id/folio/documents`, `/folio-documents/:id` | |
| `/reservations/:id/ips-qr` | |
| `/gallery`, `/media/:sha256` | |
| `/reservations/:id/online-checkin`, `/settings/portal` | bez tokena linka |
| `/guests` | |
| `/cleaners`, `/housekeeping/board` | lista bez tokena |
| `/public/cleaning/:token` | javna, token je u putanji |
| `/hub/status` | bez akreditiva |
| `/ical/conflicts`, `/ical/feeds` | samo host uvoznog URL-a |
| `/legal-profile` | čitanje |
| `/reservations/:id/messages`, `/maintenance/issues`, `/reservations/:id/card-links` | linkovi bez tokena |
| `/pos/in-house` | javna, traži akreditiv kase |
| `/pos/devices` | lista bez akreditiva |
| `/rate-plans`, `/rate-plans/:id/days` | |
| `/reports/occupancy`, `/reports/revenue`, `/reports/tourist-tax`, `/reports/daily` | |
| `/reservations`, `/reservations/:id` | |
| `/stays/:id/change-dates-preview`, `/stays/:id/check-out-preview` | |
| `/unit-types`, `/units` | |
| `/site`, `/site/preview-package`, `/site/versions` | prvo čitanje sajta upisuje podrazumevani sadržaj (postojeći nalaz u `licence-expired-readonly.e2e-spec.ts`) |

Test šalje ključ `read` na svaku read-ok rutu u kući sa podacima i pada ako odgovor nosi polje nazvano kao
lozinka, tajna, TOTP, heš tokena ili ključa, ili akreditiv, ili ako sadrži poznatu tajnu (ključ, heš lozinke,
TOTP tajnu, token čistačice, akreditiv kase, token sesije).

### Write-closed

Zatvoreno dok se ruta ne označi `@AllowApiKey`. Razlog je isti za sve: menja podatke. Nefiskalni računi
(`POST /stays/:id/folio/documents`) i zatvaranje dana (`POST /business-day/close`) su ovde, a ne u rejected: ne
izdaju trajan pristup ni fiskalni dokument, pa njihovo otvaranje ostaje odluka sledećeg koraka.

| Metod | Ruta |
|---|---|
| POST | `/booking-requests/:id/confirm`, `/booking-requests/:id/offer-alternative`, `/booking-requests/:id/decline` |
| POST | `/business-day/close` |
| POST, PUT | `/companies`, `/companies/:id`, `/companies/:id/deactivate` |
| POST | `/stays/:id/folio/charges`, `/folio-lines/:id/reverse`, `/stays/:id/folio/payments`, `/stays/:id/folio/refunds`, `/payments/:id/void`, `/stays/:id/folio/documents` |
| POST, PUT, DELETE | `/gallery/photos`, `/gallery/photos/:id`, `/gallery/categories`, `/gallery/categories/:id`, `/gallery/order` |
| POST, PUT | `/reservations/:id/online-checkin/apply`, `/settings/portal` |
| POST, PATCH, DELETE | `/guests`, `/guests/:id`, `/stays/:id/guests`, `/stays/:id/guests/:guestId`, `/stays/:id/guests/:guestId/primary` |
| POST, PUT | `/housekeeping/tasks`, `/housekeeping/tasks/:id/assign`, `/housekeeping/tasks/:id/done`, `/units/:id/cleanliness` |
| POST | `/public/cleaning/:token/tasks/:id/done` (javna; ključ je ipak zatvara) |
| PUT | `/hub/online-plan` |
| POST, PATCH, DELETE | `/ical/conflicts/:id/resolve`, `/ical/events/:feedId/:key/convert`, `/ical/feeds/:id` (PATCH, DELETE), `/ical/feeds/:id/refresh` |
| POST, DELETE | `/units/:unitId/blocks`, `/units/:unitId/blocks/:blockId` |
| POST | `/messages/:id/resend` |
| POST | `/maintenance/issues`, `/maintenance/issues/:id/status` |
| POST | `/pos/charges`, `/pos/charges/:key/void` (javne; ključ je ipak zatvara) |
| POST, PATCH, PUT | `/rate-plans`, `/rate-plans/:id`, `/rate-plans/:id/days` |
| POST | `/reservations`, `/reservations/quote` (samo računa cenu, ali je POST), `/reservations/:id/company`, `/reservations/:id/cancel` |
| POST | `/stays/:id/assign-unit`, `/stays/:id/move-unit`, `/stays/:id/change-dates`, `/stays/:id/check-in`, `/stays/:id/check-out` |
| POST, PATCH | `/unit-types`, `/unit-types/:id`, `/units`, `/units/:id` |
| PUT, POST, DELETE | `/site/settings`, `/site/pages`, `/site/pages/:id`, `/site/pages/:id/blocks`, `/site/publish`, `/site/rollback` |

## Šta ključ nikad ne može

Ne menja e-adresu ni nalog, ne pravi vlasnika, ne dira vlasnički nalog, licencu, pretplatu, module, instalaciju,
objekat, audit, fiskalizaciju ni SEF, i ne izdaje trajan pristup (link čistačice, POS kasa, pozivnica, iCal token,
link za plaćanje, ključ vidžeta, hub), koji bi nadživeo opoziv ključa. Sve to je na listi rejected i važi i kad
neka ruta kasnije dobije `@AllowApiKey` (`@RejectApiKey` ima prednost).

## Opseg ovog koraka (M-3)

Urađeno: tabela, servis, rute `/mcp-keys`, provera ključa u `AuthGuard`, `@RejectApiKey` i `@AllowApiKey`,
klasifikacija svih ruta i testovi. Nijedna produkciona ruta nema `@AllowApiKey` (lista je prazna i test je drži
praznom), pa ključ `write` za sada piše isto koliko i `read`: ništa.

Nije urađeno: ekran za ključeve u recepciji i sam MCP server.

## Sledeći korak

Označiti `@AllowApiKey` rute koje automatizacija sme da menja, uz odobrenje vlasnika, svaku posebno, uz test koji
proširuje listu u `test/mcp-keys.e2e-spec.ts`. Pre toga odlučiti kako audit beleži da je radnju uradio ključ, a ne
osoba (danas audit nosi samo korisnika; `req.apiKey` je dostupan za to).
