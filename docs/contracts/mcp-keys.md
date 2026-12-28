# Ključevi za automatizaciju (MCP)

Vlasnik objekta pravi ključ kojim MCP server (ili druga skripta) čita podatke hotela bez prijave u recepciju, a ključ
`write` menja i rute talasa 1 i 2 i dodelu sobe (ispod).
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
   `mcp:<id ključa>` (nije prava sesija), a `req.apiKey` nosi `id`, `scope` i `keyPrefix` (za audit).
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

Pravljenje ključa u svojoj transakciji prvo zaključava red korisnika (`FOR UPDATE`), pa ponovo proverava da sesija
kojom je zahtev prošao `AuthGuard` još postoji i nije istekla i da je korisnik aktivan vlasnik. Inače 401
`session_required` i ključ ne nastaje. Tako reset TOTP-a ili deaktivacija koji brišu sesije i opozivaju ključeve
pod istim zaključavanjem ne mogu da se prepletu sa pravljenjem ključa, pa ukradena sesija za vreme reseta ne
ostavlja živ ključ.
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
- **write-open (A):** menja podatke i ima `@AllowApiKey` (talas 1 i 2 i dodela sobe, ispod). `read` dobija
  `api_key_read_only`, `write` stiže do rute kao vlasnik. Spisak je u testu tačno pinovan (`WAVE_1`, `WAVE_2` i
  `ROOM_ASSIGN`).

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
| GET | `/eturista/queue` | e-Turista, podaci gosta (`docs/contracts/eturista.md`) |
| GET | `/eturista/export` | e-Turista, podaci gosta i broj dokumenta |
| POST | `/eturista/check-in/:stayGuestId` | e-Turista, prijava gosta |
| POST | `/eturista/check-out/:stayGuestId` | e-Turista, odjava gosta |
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
| `/users` | samo `id`, `name`, `role`, `active`; za ključ bez e-adrese, TOTP-a i datuma (sesija vlasnika ili menadžera dobija pun odgovor kao ranije) |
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
izdaju trajan pristup ni fiskalni dokument, pa je njihovo otvaranje odluka kasnijeg talasa (novac, talas 3).

| Metod | Ruta |
|---|---|
| POST | `/business-day/close` |
| POST | `/stays/:id/folio/charges`, `/folio-lines/:id/reverse`, `/stays/:id/folio/payments`, `/stays/:id/folio/refunds`, `/payments/:id/void`, `/stays/:id/folio/documents` |
| POST, PUT, DELETE | `/gallery/photos`, `/gallery/photos/:id`, `/gallery/categories`, `/gallery/categories/:id`, `/gallery/order` |
| POST, PUT | `/reservations/:id/online-checkin/apply`, `/settings/portal` |
| POST, DELETE | `/guests` (POST), `/stays/:id/guests`, `/stays/:id/guests/:guestId`, `/stays/:id/guests/:guestId/primary` |
| POST | `/public/cleaning/:token/tasks/:id/done` (javna; ključ je ipak zatvara) |
| PUT | `/hub/online-plan` |
| PATCH, DELETE | `/ical/feeds/:id` |
| DELETE | `/units/:unitId/blocks/:blockId` (brisanje, čeka opseg `sensitive`) |
| POST | `/messages/:id/resend` |
| POST | `/pos/charges`, `/pos/charges/:key/void` (javne; ključ je ipak zatvara) |
| POST | `/reservations/quote` (samo računa cenu, ali je POST), `/reservations/:id/company`, `/reservations/:id/note` |
| POST | `/stays/:id/move-unit`, `/stays/:id/change-dates`, `/stays/:id/check-in`, `/stays/:id/check-out` |
| PUT, POST, DELETE | `/site/settings` (PUT), `/site/pages/:id` (DELETE), `/site/publish`, `/site/rollback` |

### Write-open (talas 1)

Samo ključ `write`; ključ `read` dobija `api_key_read_only`. Ključ prolazi isti `@Roles` i isti `LicenceGuard` kao
vlasnik (istek, suspenzija i opoziv instalacije daju isti odgovor; test to proverava za svaku rutu ispod).

| Grupa | Metod | Ruta | Licenca |
|---|---|---|---|
| sobe i tipovi | POST | `/unit-types` | `hotel.core` `unit.manage` |
| sobe i tipovi | PATCH | `/unit-types/:id` | `hotel.core` `unit.manage` |
| sobe i tipovi | POST | `/units` | `hotel.core` `unit.manage` |
| sobe i tipovi | PATCH | `/units/:id` (i deaktivacija, `active: false`) | `hotel.core` `unit.manage` |
| status i čišćenje | PUT | `/units/:id/cleanliness` | `hotel.housekeeping` `hk.update` |
| cene i cenovnici | POST | `/rate-plans` | `hotel.core` `rate.manage` |
| cene i cenovnici | PATCH | `/rate-plans/:id` (i popusti `discount7Pct`, `discount30Pct`; bez `board`) | `hotel.core` `rate.manage` |
| cene i cenovnici | PUT | `/rate-plans/:id/days` (cene po danima, sezone) | `hotel.core` `rate.manage` |
| rezervacije | POST | `/reservations` (bez `companyId` i `guarantee`, vidi ispod) | `hotel.core` `reservation.create` |
| rezervacije | POST | `/reservations/:id/cancel` (ne kad rezervacija ima uplatu, vidi „Novac“) | `hotel.core` `reservation.cancel` |
| gosti | PATCH | `/guests/:id` (ime, telefon, jezik, napomena; bez `email` i bez polja za e-Turistu) | `hotel.core` `guest.manage` |
| sadržaj sajta | POST | `/site/pages` | `hotel.website` `site.edit` |
| sadržaj sajta | PUT | `/site/pages/:id` | `hotel.website` `site.edit` |
| sadržaj sajta | PUT | `/site/pages/:id/blocks` | `hotel.website` `site.edit` |

### Write-open (talas 2, bez novca)

Isto pravilo kao za talas 1: samo ključ `write`, isti `@Roles` i isti `LicenceGuard` kao vlasnik (istek, suspenzija i
opoziv daju isti odgovor; test petlja po svakoj ruti sa `A`). Spisak je u testu pinovan (`WAVE_2`), 15 ruta.

| Grupa | Metod | Ruta | Licenca |
|---|---|---|---|
| domaćinstvo | POST | `/housekeeping/tasks` | `hotel.housekeeping` `hk.update` |
| domaćinstvo | POST | `/housekeeping/tasks/:id/assign` | `hotel.housekeeping` `cleaner.manage` |
| domaćinstvo | POST | `/housekeeping/tasks/:id/done` | `hotel.housekeeping` `hk.update` |
| održavanje | POST | `/maintenance/issues` | `hotel.maintenance` `maint.manage` |
| održavanje | POST | `/maintenance/issues/:id/status` | `hotel.maintenance` `maint.manage` |
| blokade jedinica | POST | `/units/:unitId/blocks` (ne i `DELETE`) | `hotel.core` `unit.manage` |
| zahtevi za rezervaciju | POST | `/booking-requests/:id/confirm` (ključ samo sa `guarantee: pay_at_hotel`; šalje e-poruku gostu, admin-mcp je uvek traži uz potvrdu) | `hotel.booking_engine` `request.decide` |
| zahtevi za rezervaciju | POST | `/booking-requests/:id/offer-alternative` (šalje e-poruku gostu, admin-mcp je uvek traži uz potvrdu) | `hotel.booking_engine` `request.decide` |
| zahtevi za rezervaciju | POST | `/booking-requests/:id/decline` (šalje e-poruku gostu, admin-mcp je uvek traži uz potvrdu) | `hotel.booking_engine` `request.decide` |
| firme | POST | `/companies` (bez `sefEnabled` i `paymentTermsDays`) | `hotel.b2b` `company.manage` |
| firme | PUT | `/companies/:id` (bez `sefEnabled` i `paymentTermsDays`; ostaju kakvi su) | `hotel.b2b` `company.manage` |
| firme | POST | `/companies/:id/deactivate` | `hotel.b2b` `company.manage` |
| iCal | POST | `/ical/conflicts/:id/resolve` | `hotel.channels` `ical.convert` |
| iCal | POST | `/ical/events/:feedId/:key/convert` | `hotel.channels` `ical.convert` |
| iCal | POST | `/ical/feeds/:id/refresh` | `hotel.channels` `ical.refresh` |

### Write-open (dodela sobe, bez novca)

Isto pravilo kao za talase 1 i 2. Spisak je u testu pinovan (`ROOM_ASSIGN`), jedna ruta.

| Grupa | Metod | Ruta | Licenca |
|---|---|---|---|
| rezervacije | POST | `/stays/:id/assign-unit` (samo boravak u statusu `expected`, jedinica istog tipa) | `hotel.core` `reservation.update` |

## Dodela sobe

Sobe, tipovi soba, cenovnici (`/rate-plans`), pravljenje i otkaz rezervacije bili su otvoreni već u talasu 1, pa ih ovaj
korak ne dira. Nova je samo dodela sobe: rezervacija napravljena po tipu dobija konkretnu jedinicu tog tipa pre
prijave gosta. Usluga upisuje `stay.unit_id`, novu verziju rezervacije i audit (`stay.assign_unit`, `via = 'mcp'` i
prefiks); ne dira folio, uplate, stavke ni cene noći (`stay_night.price_minor`). Gost u kući dobija `409
stay_in_house_use_move`, kao i sesija.

Rezervacija sa uplatom sme da dobije sobu i preko ključa: dodela ne prenosi novac i ne menja iznos, pa ovde nema
provere `api_key_reservation_has_payment` (ona važi samo za otkaz). Test to pokazuje na rezervaciji sa depozitom:
redovi `payment`, `folio_line` i `stay_night` posle dodele su isti. Ruta nije nova, pa red u
`licence-states.e2e-spec.ts` ostaje (`B`, blokirana posle isteka), a ključ pod istekom dobija isti odgovor kao vlasnik.

Ostaje zatvoreno:

- `POST /stays/:id/move-unit`: radi nad gostom koji je u kući, upisuje premeštaj, pravi zadatak čišćenja stare sobe i
  menja broj sobe po kom kasa nalazi gosta (`GET /pos/in-house`); zaduženje kase ide na boravak, ne na sobu, ali
  kasir bira gosta po sobi;
- `POST /stays/:id/change-dates`: dodaje i skida noći sa cenom;
- `POST /reservations/quote`, `POST /reservations/:id/company`, prijava i odjava: talas 3;
- `DELETE /units/:unitId/blocks/:blockId`: čeka opseg `sensitive`.

## Šta ključ nikad ne može

Ne menja e-adresu ni nalog, ne pravi vlasnika, ne dira vlasnički nalog, licencu, pretplatu, module, instalaciju,
objekat, audit, fiskalizaciju ni SEF, i ne izdaje trajan pristup (link čistačice, POS kasa, pozivnica, iCal token,
link za plaćanje, ključ vidžeta, hub), koji bi nadživeo opoziv ključa. Sve to je na listi rejected i važi i kad
neka ruta kasnije dobije `@AllowApiKey` (`@RejectApiKey` ima prednost).

## Opseg koraka M-3

Urađeno: tabela, servis, rute `/mcp-keys`, provera ključa u `AuthGuard`, `@RejectApiKey` i `@AllowApiKey`,
klasifikacija svih ruta i testovi. Ekran u recepciji je dodat kasnije (ispod). Nije urađeno: sam MCP server.

## Ekran u recepciji

`/podesavanja/mcp-kljucevi` u `apps/hotel-web` (komponenta `components/mcp-keys.tsx`, tekstovi opsega u
`lib/mcp-keys.ts`). Stavku „MCP ključevi“ u meniju vidi samo vlasnik, i to tek kad `GET /auth/me` potvrdi ulogu.
Ostale uloge koje otvore adresu dobijaju rečenicu da ključeve vidi samo vlasnik, a ekran ne traži listu; i 403
`forbidden_role` sa liste daje istu rečenicu.

Lista pokazuje ime, opseg, `mk_` i prefiks, rok, poslednju upotrebu i stanje (aktivan, istekao, opozvan). Opoziv
traži potvrdu sa imenom ključa i napomenom da se ne može poništiti, pa šalje `DELETE` i ponovo čita listu. Forma
„Novi ključ“ šalje ime, opseg i rok (1–365 dana, podrazumevano 90). Opis opsega „Pisanje“ nabraja otvorene stavke
talasa 1 i 2 i dodele sobe i zatvorene radnje iz ovog dokumenta, uz to da ključ može da isključi sobu, tip sobe i cenovnik
(`active: false`), da ključ ne otkazuje rezervaciju sa uplatom i da pravljenje i otkaz rezervacije šalju gostu e-poruku (potvrda ili otkaz iz izlaznog
sandučeta). Izmena tog spiska ide zajedno sa izmenom ovog dokumenta (test ekrana drži oba spiska doslovno). U
`safe_mode` pravljenje je odbijeno porukom licence, a lista i opoziv rade.

Posle svakog odbijenog ili prekinutog `POST /mcp-keys` ekran ponovo čita listu, da vlasnik vidi da li je ključ
ipak napravljen. Lista nikad ne nosi ključ. Kad odgovor nije stigao (mreža, istek od 30 s) ili je greška servera,
poruka kaže da pun ključ ne može ponovo da se prikaže: novi red iz liste treba opozvati i napraviti novi ključ.

Pun ključ se prikazuje jednom, u dijalogu, u polju samo za čitanje, sa dugmetom „Kopiraj“, upozorenjem da se
prikazuje samo sada i uputstvom da se preda administratoru sistema bezbednim putem (ne e-poštom i ne u četu). Dok
ključ nije kopiran, Escape ne zatvara dijalog. Ključ postoji samo u stanju tog dijaloga: ne ide u storage, kolačić,
URL ni konzolu, a zatvaranjem dijaloga ili odlaskom sa stranice nestaje.

## Talas 1

Ključ `write` sme da menja 14 ruta iz tabele „Write-open“: sobe i tipove, čistoću sobe, cenovnike i cene po danima,
pravljenje i otkaz rezervacije, osnovne podatke gosta i nacrt sajta (stranice i blokovi). Svaka nosi `@AllowApiKey`,
a test drži tačno taj spisak. Nijedna ruta sa `@RejectApiKey` nije otvorena i nijedna ruta nema oba dekoratora.

Popusti i promocije nemaju svoje rute: popust za 7 i 30 noći su polja cenovnika (`PATCH /rate-plans/:id`). Sezone su
cene po danima (`PUT /rate-plans/:id/days`).

**Polja zatvorena ključu.** Na otvorenim rutama iz tabele ispod ključ ne sme da pošalje određena polja. Dovoljno je da polje
postoji u telu, i sa vrednošću `null`: 403 `api_key_field_closed` (`details.field`), pre bilo kakve izmene. Isti
zahtev sesijom radi kao pre. Provera je zajednički helper `refuseKeyFields` (`auth/api-key-fields.ts`), koji
kontroler zove pre usluge.

| Ruta | Polja | Zašto |
|---|---|---|
| `POST /reservations` | `companyId`, `guarantee` | vode ka naplati: plaćanje na račun firme, faktura, garancija i link za plaćanje |
| `PATCH /rate-plans/:id` | `board` | POS veza čita pansion uživo za već prijavljene goste, pa izmena menja šta kasa naplaćuje |
| `POST /units`, `PATCH /units/:id` | `registrationParty` | obveznik e-Turista prijave: `owner` izuzima goste jedinice iz prijave hotela (`docs/contracts/eturista.md`) |
| `PATCH /guests/:id` | `email` | na tu adresu idu potvrde, linkovi za plaćanje i pozivnice za portal |
| `PATCH /guests/:id` | `sex`, `birthDate`, `citizenship`, `documentType`, `documentNumber`, `address` | lični podaci za e-Turistu (`docs/contracts/eturista.md`) |
| `POST /booking-requests/:id/confirm` | `guarantee` osim vrednosti `pay_at_hotel` (talas 2) | `card_link` i `bank_transfer` vode ka plaćanju |
| `POST /maintenance/issues/:id/status` | `status: resolved` (talas 2) | `resolved` skida i blokadu jedinice koju je možda napravila osoba; `open` i `in_progress` rade |
| `POST /companies`, `PUT /companies/:id` | `sefEnabled`, `paymentTermsDays` (talas 2) | podešavanja faktura i SEF-a; `PUT` ključa ih ne dira |

Polja `email`, `companyId`, `guarantee` i `board` ostaju zatvorena i u talasu 2 (idu uz novac, talas 3). Polja za
e-Turistu ostaju zatvorena ključu i dalje.

**Lični podaci gosta se ne čitaju ključem.** Odgovor sa gostom (`GET /guests`, gosti boravka u
`GET /reservations/:id`, odgovor na `PATCH /guests/:id`) ključu nikad ne nosi polja za e-Turistu
(`sex`, `birthDate`, `citizenship`, `documentType`, `documentNumberSet`, `documentNumberLast4`, `address`); sesija
ih dobija. Usluga to odlučuje na jednom mestu (`viewOf` u `guests.service.ts`, po `requestContext`). Test čitanja
ključem (`what a read key can read`) proverava svaku read-ok rutu i na imena tih polja i na izmišljene vrednosti.
Rezervacija koju ključ pravi ne upisuje ta polja ni kad ih telo nosi u `holder` (čitaju se samo na
`PATCH /guests/:id`).

Namerno zatvoreno u ovom talasu (u nedoumici zatvoreno):

- `PUT /site/settings`: polje `domain` odmah ide hubu kao deo podešavanja vidžeta za rezervacije, bez objave;
- `DELETE /site/pages/:id`, `POST /site/publish`, `POST /site/rollback`: brisanje i objava javnog sajta;
- galerija (`/gallery/*`): sirovi upload slike i javni sadržaj;
- `POST /reservations/:id/company`: firma na rezervaciji vezana je za plaćanje na račun firme i fakturu;
- `POST /reservations/:id/note`: napomenu piše recepcija; slobodan tekst ključ ne menja;
- `POST /stays/:id/change-dates`, `/move-unit`: promena datuma menja noći i njihove cene, a premeštanje radi nad
  gostom u kući (`/assign-unit` je otvoren kasnije, vidi „Dodela sobe“);
- `POST /guests` i gosti na boravku (`/stays/:id/guests…`): zadatak traži samo izmenu postojećeg gosta;
- `PUT /hub/online-plan`;
- zadaci čišćenja, blokade jedinica i zahtevi za rezervaciju su ovde bili zatvoreni; otvoreni su u talasu 2 (ispod).

**Audit oznaka.** `audit_log` ima dve nove kolone (migracija `0038_mcp_write_wave1.sql`): `via` (`'mcp'` ili NULL)
i `api_key_prefix` (8 znakova posle `mk_`), uvek zajedno (CHECK). `configureHttp` pokreće svaki zahtev u
`AsyncLocalStorage` (`common/request-context.ts`, posle parsera tela), a `AuditService.record` čita `req.apiKey` koji
je `AuthGuard` postavio. Zato se nijedan poziv `record` ne menja: svaka promena preko ključa nosi `via = 'mcp'` i
prefiks, promena preko sesije, posao u pozadini i CLI nose NULL. Ključ ni heš nikad ne ulaze u audit. `actor_user_id`
ostaje vlasnik ključa.

**Opoziv starih ključeva.** Ista migracija postavlja `revoked_at = now()` svakom ključu `write` koji nije opozvan.
Pravljen je kad ključ nije mogao ništa da menja, a sada može. Vlasnik pravi novi ključ svesno. Ključevi `read` i
ranije opozvani ključevi ostaju kakvi su.

**Tenant.** Usluge čitaju objekat iz `PropertyContext`, ne iz `req.user.propertyId`. Ključ zato ne može da menja
redove drugog objekta (test: 404 i red nepromenjen). Obrnut slučaj, ključ drugog objekta u istoj instalaciji, danas
ne postoji zbog indeksa `property_singleton`; kad instalacija dobije više objekata, usluge moraju da čitaju objekat
iz `req.user`.

## Talas 2 (bez novca)

Ključ `write` sme dodatnih 15 ruta iz druge tabele „Write-open“: domaćinstvo (zadatak, dodela čistačici, završetak),
održavanje (kvar i status), pravljenje blokade jedinice, odluke o zahtevima za rezervaciju, firme (pravljenje, izmena,
deaktivacija; bez faktura) i iCal razrešenje (zatvaranje sukoba, pretvaranje u rezervaciju, osvežavanje kanala). Svaka
nosi `@AllowApiKey`, `@Roles` i licencna radnja su nepromenjeni, a audit nosi isti pečat kao u talasu 1 (`via = 'mcp'`
i prefiks; isti mehanizam, bez nove migracije). Test drži tačan spisak (`WAVE_2`), po grupi s tačnim redovima i
pečatom, i negativnu kontrolu za susede.

Šta ključ pri tome ne dobija:

- brisanje blokade (`DELETE /units/:unitId/blocks/:blockId`) i izmena ili brisanje iCal kanala (`PATCH`, `DELETE
  /ical/feeds/:id`): čekaju opseg `sensitive`;
- sve što je novac ili dokument: folio, uplate, povraćaji, nefiskalni računi, faktura firmi, prijava i odjava,
  premeštanje jedinice, promena datuma, zatvaranje dana, POS rute i javne rute (`/public/cleaning/…`); dodela
  jedinice je otvorena posle talasa 2 („Dodela sobe“);
- sve što je već `@RejectApiKey` (iCal token, linkovi čistačica, POS kasa, SEF…).

Posebne napomene:

- `confirm` zahtevu traži polje `guarantee`. Ključ sme samo `pay_at_hotel`: `card_link` i `bank_transfer` su 403
  `api_key_field_closed` (`details.field = guarantee`), isti kod kao na `POST /reservations`, pre nego što se zahtev
  potraži. Sesija sme sve vrednosti koje je vlasnik dozvolio.
- `confirm`, `offer-alternative` i `decline` šalju e-poruku gostu (izlazno sanduče). Ostaju otvoreni, a admin-mcp ih
  uvek traži uz potvrdu.
- `POST /ical/events/:feedId/:key/convert` pravi rezervaciju iz `holder`, `adults`, `children`, `ratePlanId` i
  `note`; firma i garancija se ne čitaju iz tela, pa ne postoji put do plaćanja na račun firme. Poruka gostu se ne
  šalje (kanal je već potvrdio boravak).
- `sefEnabled` i `paymentTermsDays` na `POST /companies` i `PUT /companies/:id` ključ ne sme da pošalje (403
  `api_key_field_closed`, polje je i `null` dovoljno). `POST` bez njih uzima podrazumevane vrednosti nove firme.
  `PUT` je pun opis, pa za ključ servis zadrži postojeće vrednosti ta dva polja (ne postaju `false` i 15); sesija
  se ponaša kao pre.

## Novac (odluka vlasnika: „MCP ne sme da dira novac“)

Ključ nema nijednu rutu koja naplaćuje, stornira, menja folio ili cenu računa ili zatvara dan. Proverili smo svaku
rutu sa `@AllowApiKey` i njen servis: nijedna ne piše u `folio`, `folio_line`, `payment`, `folio_document` ni
`business_day`. Test `a write key never reaches money` drži spisak novčanih ruta (izveden i iz rute koje aplikacija
služi, pa nova novčana ruta pada dok se ne upiše) i za svaku traži 403 `api_key_write_closed`, odnosno
`api_key_rejected` za fakturu firmi, SEF i link za plaćanje (`@RejectApiKey`).

Jedini dodir bio je otkaz: `POST /reservations/:id/cancel` ne gleda uplate, a ključ je sme. Zato ključ dobija 409
`api_key_reservation_has_payment` kad bilo koji boravak rezervacije ima uplatu, depozit ili povraćaj koji nije
poništen (`payment` bez `reverses_payment_id` i bez kasnijeg storna), pre bilo kakve izmene. Rezervaciju sa novcem
otkazuje recepcija; sesija radi kao pre. Uplata (`POST /stays/:id/folio/payments`, svaki način plaćanja) uzima
rezervaciju `FOR SHARE` pre folija, kao zaduženje, pa ne može da upadne između provere i potvrde otkaza: čeka da
se otkaz potvrdi i tek onda se upisuje (uplata na otkazanu rezervaciju radi kao i pre; test sa dve istovremene
transakcije). Rezervaciju bez uplate ključ i dalje otkazuje (to poništava i link za
plaćanje koji čeka, bez prenosa novca).

Granični slučaj: cenovnici (`rate.manage`, `POST /rate-plans`, `PATCH /rate-plans/:id`, `PUT /rate-plans/:id/days`)
su tarifa, ne račun. Cena nove rezervacije se iz njih računa, ali ključ ne menja nijedan već napravljen boravak ni
folio. Ostaju otvoreni; polje `board` je i dalje zatvoreno. Test (`rates changed by a key leave an existing reservation
alone`) to drži: posle izmene dnevne cene i popusta ključem noći postojeće rezervacije i njen zbir u
`GET /reservations/:id` ostaju isti, a nova rezervacija dobija novu cenu.

## Talas 3 (nije sada)

Ostaje zatvoreno dok vlasnik ne odobri posebno, svaku rutu uz test: folio stavke i storno
(`/stays/:id/folio/charges`, `/folio-lines/:id/reverse`), uplate i poništavanje uplata (`/stays/:id/folio/payments`,
`/payments/:id/void`), povraćaji (`/stays/:id/folio/refunds`), nefiskalni računi (`/stays/:id/folio/documents`),
zatvaranje dana (`/business-day/close`), `POST /reservations/quote`, polja `companyId` i `guarantee` pri pravljenju
rezervacije, pansion cenovnika (`board`) i e-adresa gosta (`email`), prijava i odjava gosta, POS zaduženja. Sve što je
danas `@RejectApiKey` ostaje odbijeno i u talasu 2.
