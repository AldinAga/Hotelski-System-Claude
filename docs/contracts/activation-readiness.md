# Spremnost aktivacije i licenciranja (hotel-api i hub prema Admin Panelu)

Pregled od 2026-12-26, grana `phase-activation-readiness` iz `master` `d2a22a6`. Urađen je samo čitanjem koda i
dokumenata. Ništa nije pokrenuto: ni testovi, ni NAS, ni Admin Panel. Strana Admin Panela je čitana iz
`origin/master` `ee8a140` Admin Panel repoa (`git show` i `git grep`, bez fetch-a). Šta tačno radi na stagingu
`http://<NAS>:4100` nije potvrđeno. Sadržaj `hotel.env` na NAS-u nije viđen.
Nisu otvoreni: `heartbeat-payload.ts`, `restore-proof.sh`, ostali `docs/contracts/*.md`, telo `licence.store.ts` i
njegove migracije, i `infrastructure/hosted/*` van pretrage.

## Rezime

1. Aktivacija, obnova, heartbeat, opoziv i istek rade u kodu, ali su testirani samo protiv lažnog centra (`apps/hotel-api/test/fake-central-admin.ts`).
2. `hotel-env.sh` ne upisuje tri promenljive huba bez kojih je svaki tenant `none`; da li ih je vlasnik dopisao ručno nije potvrđeno.
3. `deploy.sh` podiže `web` na 4201 (`deploy.sh:169`), koji je po `go-live-prvi-hotel.md:46-47` zauzet, pa deploy verovatno pada pre provere huba.
4. Produkciju blokira prazan `PRODUCTION_ROOT_PUBLIC_KEYS`, a gubitak `HOTEL_SECRET_KEY` nema nikakav put oporavka kroz API.
5. Ugovor sa Admin Panelom se poklapa po rutama i poljima; razlikuju se verzija kita (0.9.2 prema 0.9.1) i zastareli citati u `admin-panel.md`.

## Tabela stavki

Značenje stanja: **radi** znači da je u kodu i pod testom protiv lažnog centra; **delimično** znači da je u kodu, ali nešto fali; **ne postoji** znači da toga nema u kodu.

| # | Stavka | Stanje | Dokaz | Rizik | Traži vlasnik |
|---|---|---|---|---|---|
| 1a | Aktivacija kodom | radi | Prvo `POST /setup/activate` (`auth/setup.controller.ts:22`, `setup.service.ts:117-128`), zatim `ActivationService.activate` (`licensing/activation.service.ts:96-155`) i na kraju `POST /v1/installations/activate` (`central-admin.client.ts:104-115`). Jedna transakcija sa advisory lock-om (`:106-107`). Ključ Ed25519 se pravi lokalno (`:37-43`). Instalacija se čuva samo ako lanac ključeva polazi od korena i licenca je `VALID`/`GRACE` za `hotel` (`:113-133`). Odbijanje centra je `422 activation_refused` sa `parentCode` (`setup.service.ts:254-257`), a ispad centra `503 central_admin_unavailable`. Testovi: `activation.service.spec.ts`, `licence-lifecycle.e2e-spec.ts:225` | Kod je jednokratan. Druga aktivacija je 409 `already_activated` (`licence.store.ts:99`). Jedini pozivalac van testova je `setup.service.ts:123`, posle `assertOpen` (`:119`), a posle potvrde TOTP-a svaki setup poziv je 410 `setup_done` (`:54, 71`). Na podešenoj instalaciji ponovna aktivacija dakle **ne postoji**: ni ruta ni CLI (u `src` postoje samo `reset-totp-cli.ts` i `migrate-cli.ts`). Test briše red ručno (`licence-revoked.e2e-spec.ts:390-410`) | aktivacioni kod iz Admin Panela |
| 1b | Šta se čuva | radi | Jedan red `installation_licence` (`licence.store.ts:55-99`): `installationId`, `privateSeedEnc` (AES-256-GCM, `secret-box.ts:32-38`), envelope, `keySet` i `keyChain`, memorija verifikatora, `heartbeat_seq` i `heartbeat_seq_accepted`, `last_contact_at`, `revoked_at`, cilj ažuriranja. Audit `installation.activate` (`activation.service.ts:146-153`) | Dump baze sam ne otkriva seed, a ključ je samo u env-u | — |
| 1c | `HOTEL_ROOT_KEYSET` | radi | Sidro poverenja, nikad iz baze (`licence.service.ts:507-521`). Neispravan pin zaustavlja start (`licensing.config.ts:24-29`). Na startu se sačuvani lanac ponovo proverava od korena (`key-chain.ts:74-95`) | Staging koren upisuje `hotel-env.sh:67-78` sa staging centra. Produkcija ga odbija (`production-guard.ts:181-188`) | produkcioni koren (stavka 7) |
| 1d | `HOTEL_SECRET_KEY` | delimično | Tačno 32 bajta base64url (`secret-box.ts:25-30`). Bez ključa: 503 na aktivaciji i jedan red u logu (`licence.service.ts:268-280`). Postoji samo format `v1` sa jednim ključem (`secret-box.ts:3, 41-55`) | **Rotacije nema (ne postoji).** Promenjen ključ: `open()` baca grešku, `auth()` vraća null (`licence.service.ts:541-550`), heartbeat i obnova ne idu, a licenca tiho prelazi u GRACE pa EXPIRED. Puca i kredencijal huba (`credential_unreadable`, `docs/licenca-pustanje-u-rad.md:96`). Jedini oporavak je stari ključ: nova aktivacija na podešenoj instalaciji ne postoji (stavka 1a) | ključ se čuva van repoa i nikad ne menja |
| 1e | Rotacija ključeva centra i više ključeva (`kid`) | radi | Ključ se traži po `key_id` u skupu (kit, `findKey`). Novi skupovi stižu iz `GET /v1/keys?since=` redom, svaki potpisan prethodnim (`key-chain.ts:34-65`), najviše 10 strana. Osvežavanje: na startu, na 24 h i odmah kad stigne `unknown_key` ili `expired_keyset` (`licence.service.ts:250-260, 528-534, 721-726`). Pri aktivaciji se lanac prelazi kad centar vrati skup posle dve ili više rotacija (`activation.service.ts:189-214`). Hitno povlačenje ključa u centru: `POST admin/v1/keys/:keyId/revoke` (Admin Panel `origin/master` `keys.controller.ts:27-33`) | Hotel povučen ključ vidi tek kad u novom skupu više nema tog ključa, najkasnije za 24 h ili pri sledećem `unknown_key` (zaključak iz koda, nije testirano protiv pravog centra) | — |
| 1f | Promena korena u env-u | delimično | Ponovna provera polazi od novog korena. Sačuvani lanac koji se na njega ne nastavlja odseca se na poslednjoj karici koja se nastavlja (`key-chain.ts:89-93`). Licenca potpisana ključem van novog lanca je `INVALID unknown_key` dok osvežavanje ne nađe put (`licence.service.ts:528-534`). Koren drugog centra (npr. staging umesto produkcije) ostaje trajno `INVALID` | Pogrešan koren zaključava sve licencirane rute (403 `invalid_license`) | koren menja samo vlasnik, uz restart |
| 2a | Hub: imena env promenljivih | radi u kodu | `HUB_CENTRAL_ADMIN_URL`, `HUB_CENTRAL_ADMIN_TOKEN` i `HUB_ROOT_KEYSET` čita `hotel-hub/src/licensing/central-admin.client.ts:169-171, 272`. Uparivanje traži `HUB_ROOT_KEYSET` (`tenants/tenants.service.ts:119-121`). U produkciji `HUB_CENTRAL_ADMIN_URL` izvodi compose iz `CENTRAL_ADMIN_URL` (`docker-compose.production.yml:36`) | — | `hosted_service` token proizvoda `hotel` |
| 2b | Hub: provera licence tenanta | radi | `POST /v1/licenses/check` sa telom `{clientId, installationId?, nonce}` i Bearer tokenom (`central-admin.client.ts:179-183`). Važi samo potpisan `signed`, proveren sa `verifySignedLicenseCheck` (`:220-268`). Keš 5 min, single flight, upis u `tenant_licence`, zadržavanje po `grace_until` tokom ispada, zaštita od sata unazad (`tenant-licence.service.ts:78-561`). Admin Panel prima tačno ta tri polja (`hosted-api.service.ts:210-218`, `origin/master`). Testovi: `signed-check.e2e-spec.ts`, `tenant-licence.e2e-spec.ts`, `licence-lifecycle.e2e-spec.ts` (hub) | `hub-health.sh` (korak 10 `deploy.sh`) nikad nije pokrenut na NAS-u (`docs/go-live-prvi-hotel.md:64-66`) | — |
| 2c | Hub env na stagingu | **ne postoji** (dopuna) | `hotel-env.sh:50-154` upisuje samo `HOTEL_SECRET_KEY`, `HOTEL_ROOT_KEYSET`, `DATABASE_URL`, `HUB_DATABASE_URL`, `HUB_INTERNAL_TOKEN`, `HUB_PAYMENT_MOCK_SECRET` i `HUB_WEB_INTERNAL_URL`. Compose prosleđuje prazno `HUB_ROOT_KEYSET`, `HUB_CENTRAL_ADMIN_TOKEN`, `HUB_CENTRAL_ADMIN_URL`, `HUB_PUBLIC_URL` i `HUB_PUBLIC_HOST` (`docker-compose.yml:170-174`). Za staging huba nema podrazumevanog URL-a centra, a za hotel-api ga ima (`:91`). `admin-panel.md:689-693` traži da ih vlasnik dopiše ručno; da li jeste, nije potvrđeno | Ako fale, svi tenanti su `none` i `/health` huba vraća 503 `licence_never_verified` čim postoji tenant, pa `deploy.sh` korak 10 pada | dopisati ta imena u `hotel.env` (token upisuje samo vlasnik) |
| 2d | Ostala imena koja fale | delimično | `HOTEL_CRASH_SPOOL_DIR` i `HOTEL_CRASH_REPORTS` čita `crash-reporter.ts:132, 233`. Ima ih samo hosted compose (`infrastructure/hosted/docker-compose.hosted.yml:45-47`), a nema ih staging ni produkcioni compose ni `.env.example` | Spool pada procesa je u privremenom direktorijumu i ne preživljava ponovno pravljenje kontejnera | — |
| 3a | Heartbeat | radi | Prvi heartbeat ide odmah, zatim na 5 min (`licence.service.ts:36, 250-256`), potpisan (`central-admin.client.ts:185-199`). Pun oblik tela sa povratkom na `{version}` posle 422 traje 6 h, pa 24 h (`:604-664`). `seq` ima pod po minutima (`:56-58`). Odgovor centra je `{serverTime, latestRevision, releaseChannel, target, metricsDropped}` (Admin Panel `installation-api.service.ts:218, 301-307`). Test: `heartbeat-privacy.e2e-spec.ts`, `licence.service.spec.ts` | Manifest `0.1.0` bez `metric_types`, pa centar odbacuje metrike (`admin-panel.md:257-263`) | — |
| 3b | Obnova i offline tolerancija | radi | Obnova stiže samo kroz `GET /v1/license`, posle pola trajanja (`licence.service.ts:93-97`; Admin Panel `refreshDue`, `installation-api.service.ts:91-126`). Razmak posle neuspeha je 5/10/20/40/60 min (`:104`). Bez veze licenca važi po svom `valid_until`, pa `grace_until` (GRACE), pa EXPIRED (`:213-214`). Koliko traju `lease_days` i `grace_days` proizvoda na stagingu nije potvrđeno (`admin-panel.md:56` kaže 30 i 7) | Instalacija bez veze sa centrom ostaje bez obnove | — |
| 3c | Sat unazad | radi | Memorija verifikatora se upisuje posle svake evaluacije i nikad ne spušta (`licence.service.ts:482-505`, `licence.store.ts:143`). Rollback daje `INVALID clock_rollback`; dok traje, svaki heartbeat traži licencu (`:574-582`). Test: `licence-clock-rollback.e2e-spec.ts` | `licensing-contract.spec.ts:8` zove `runLicenseContract({ describe, it })` bez `evaluate/reset/restart`, pa proverava samo biblioteku, ne put hotela. Blok „local clock contract“ uvodi tek 0.9.2 | — |
| 3d | Ciljna verzija | radi (samo izveštaj) | `target` se čuva i prikazuje, ništa se ne primenjuje. `updateResult: succeeded` ide samo kad pokrenuta verzija odgovara cilju (`contributors/update.contributor.ts:14-66`). `HOTEL_PROTOCOL_VERSION = 1` (`protocol.ts`) | Nijedno izdanje nije objavljeno (`admin-panel.md:202-203`) | `--ref` i `--digest` pri objavi izdanja |
| 3e | `@platform/licensing` | delimično | Vendor `vendor/platform/platform-licensing-0.9.1.tgz` za oba servisa (`apps/hotel-api/package.json:17`, `apps/hotel-hub/package.json:18`). `verifySignedLicenseCheck` koristi samo hub (`hotel-hub/src/licensing/central-admin.client.ts:3, 235`). hotel-api `/v1/licenses/check` ne zove | Admin Panel je na 0.9.2 (`apps/admin-api/package.json:17`, `origin/master`). Prema CHANGELOG-u Platform Kita, 0.9.2 menja samo ugovor i jedan guard u `acceptTrustedTime`, koji hotel ne koristi | odobrenje za vendor 0.9.2 (izmena lockfile-a) |
| 4a | Moduli u kodu | radi | U kodu je 11 modula. U `@LicensedAction` i `@TenantModule`: `hotel.core`, `hotel.folio`, `hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b` (`companies.service.ts:11`), `hotel.pos_link`, `hotel.booking_engine`, `hotel.website`, `hotel.guest_portal`, `hotel.card_payments`, `hotel.channels`. Manifest ima 18 (`product/manifest.json`). Bez koda: `hotel.eturista`, `hotel.fiscal_rs`, `hotel.rates_advanced`, `hotel.messaging`, `hotel.door_locks`, `hotel.rentals`, `hotel.owners`. `manifest.spec.ts:219` drži da svaki `@LicensedAction` imenuje modul iz manifesta | Modul bez koda u planu ne prodaje ništa (`admin-panel.md:320-321`) | sastav plana |
| 4b | Neslaganje manifesta i dokumenta | delimično | Manifest i test kažu da je jezgro `core`, `folio` i `eturista` (`manifest.json:24-30`, `manifest.spec.ts:177`). `admin-panel.md:319-320` navodi samo `core` i `folio` | `hotel.eturista` je `core: true`, a nijedna ruta ga ne traži. Da li ga centar sam dodaje svakoj licenci nije potvrđeno (pitanje 3 za chat 2) | — |
| 4c | Limiti | delimično | Manifest ima 8 `limit_types`, a kod koristi 4: `rooms`, `users`, `gallery_storage_gb`, `website_languages` (`licence.service.ts:145`). Limit koga nema je zabrana (`:379-396`) | Plan bez `users` ili `gallery_storage_gb` daje 403 `limit_exceeded`. `devices`, `lock_encoders`, `owners` i `installations` se ne proveravaju | plan sa sva 4 limita |
| 4d | Rute bez licencne oznake (fail-open) | radi (nema nalaza) | hotel-api: globalni `LicenceGuard` (`app.module.ts:45`). Ruta bez oznake je 403 `route_not_classified` (`licence.guard.ts:41-52`). `@Unlicensed` imaju samo auth, setup, health i licence (`auth.controller.ts:25`, `setup.controller.ts:12`, `health.controller.ts:24`, `licence.controller.ts:24, 34`). Hub: guard je po ruti (`tenant-module.guard.ts:59-60`), a `GATES` test pada na svakoj neoznačenoj ruti (`hotel-hub/test/licensed-routes.e2e-spec.ts:32-59, 92-107`) | Hub rute `open` (namerno bez licence): `/health`, `/v1/pair`, `OPTIONS` preflight, `POST /v1/payments/callback/:provider`, mock rute plaćanja, `/internal/tls/ask`. WebSocket `/v1/sync` `GATES` ne vidi; pokriva ga `sync-licence.e2e-spec.ts` | — |
| 5 | Istek, suspenzija i opoziv | radi | Stanja `VALID`, `GRACE`, `EXPIRED`, `INVALID` i `NOT_ACTIVATED` (`licence.service.ts:72`). `EXPIRED` + `safe_mode` dozvoljava `SAFE_MODE_ALLOWED` (`safe-mode.ts:8-68`). `hard_lock` zaključava sve. `suspended` i `cancelled` su 403 `licence_suspended` i za čitanje (`licence.guard.ts:63-69`). Opoziv je 403 `licence_revoked`, upisan u bazu (`:59-61`, `licence.service.ts:333-344`). Kod oba ostaju samo `stay.check_out`, `folio.pay`, `folio.document` i `business_day.close` (`safe-mode.ts:74-79`), što je odluka vlasnika iz #89 od 2026-12-23. Testovi: `licence-states`, `licence-lifecycle`, `licence-expiry-flows` (suspenzija od `:149`), `licence-revoked`, `licence-expired-readonly`, `licence-expired-writes`, `licensed-routes` | Pod suspenzijom `folio.view` i `reservation.view` su zatvoreni, pa ekran odjave i naplate možda ne može da se otvori (`admin-panel.md:397-398`) | da li se `folio.view` i `reservation.view` dodaju u `SUSPENDED_STILL_ALLOWED` |
| 6 | Automatski test ili samo smoke | delimično | CI pokreće `pnpm test` na GitHub-hosted runneru `ubuntu-24.04` (`.github/workflows/ci.yml:38`). Svi licencni testovi rade sa lažnim centrom. Protiv pravog centra postoje samo ručni `scripts/smoke-1a.mjs` (aktivacija), `smoke-1b.mjs` (`hotel.folio`) i `smoke-3.mjs` (hub, uparivanje, moduli faze 3) | Bez pravog staging centra se ne može proveriti: oblik pravog aktivacionog odgovora i ključa, obnova u `GET /v1/license`, prijem punog heartbeata (faza 3), potpisana provera huba (PR #45), da `installation_id` u hubu odgovara `installation.id` centra (`go-live-prvi-hotel.md:71-72`), opoziv, suspenzija i `hub-health.sh` na NAS-u | pokreće smoke skripte |
| 7 | Produkcija | delimično | Tabela „Produkcija: šta fali" ispod | Četiri stavke blokiraju start | koren, tajne, domen |
| 8 | Koraci za staging | spremno za izvršenje, nije izvršeno | Odeljak „Koraci za STAGING aktivaciju" | Port 4201 i hub env (stavke 2c i rezime 3) | kodovi, token, plan |
| 9 | Pitanja za Admin Panel | otvoreno | Odeljak „Pitanja za chat 2" | Verzija na stagingu nije poznata | — |

## Produkcija: šta fali

| Prioritet | Šta | Dokaz |
|---|---|---|
| blokira | Produkcioni koren: `PRODUCTION_ROOT_PUBLIC_KEYS` je prazan, pa oba produkciona starta namerno padaju | `packages/hub-protocol/src/production-root.ts:9`, `docs/produkcija-licenca.md:91-105` |
| blokira | `HOTEL_WEB_ORIGIN` (javni https origin recepcije) je obavezan u produkcionom compose-u | `docker-compose.production.yml:31` |
| blokira | TLS i reverse proxy: portovi samo na `127.0.0.1` (`production-guard.ts:218`). Proksi za NAS-produkciju nije u repou (nije potvrđeno), a hosted varijanta je u `infrastructure/hosted` | `docs/go-live-prvi-hotel.md:42` (javni domen huba čeka vlasnika) |
| blokira | Tajne van repoa: `HOTEL_SECRET_KEY`, `HOTEL_ROOT_KEYSET`, `HUB_ROOT_KEYSET`, `HUB_CENTRAL_ADMIN_TOKEN`, `HUB_INTERNAL_TOKEN` | `production-guard.ts:173-202`, hub `production-guard.ts:112-231` |
| treba | Kopija obe baze pre nove slike. `backup-db.sh` kopira samo bazu instalacije (`backup-db.sh:28`), ne bazu huba, i radi samo u `deploy.sh` | `go-live-prvi-hotel.md:73-74` |
| blokira | Oporavak instalacije: izgubljen `HOTEL_SECRET_KEY`, baza vraćena bez reda licence ili ponovo izdata instalacija nemaju put do nove aktivacije (setup je 410 posle TOTP-a, CLI ne postoji) | stavka 1a |
| treba | Rotacija `HOTEL_SECRET_KEY` (format `v2` ili više ključeva u `SecretBox`). Danas ne postoji | `secret-box.ts:3, 41-55` |
| treba | Rotacija produkcionog korena: novi javni ključ ide u `PRODUCTION_ROOT_PUBLIC_KEYS` i u novu sliku, inače nova instalacija ne startuje | `produkcija-licenca.md:103-105` |
| treba | Procedura opoziva: centar ima `POST admin/v1/installations/:id/revoke`, hotel zaključava pri sledećem potpisanom pozivu (≤5 min). Pisane procedure za operatera nema | Admin Panel `origin/master` `installations.controller.ts:27`; `licence-revoked.e2e-spec.ts` |
| treba | Nadzor licence: hotel ima samo ekran i baner. Hub ima `/health`. Telegram alarm nije u ovom repou | `go-live-prvi-hotel.md:55` |
| treba | Turnstile: produkcija odbija test ključeve (`production-guard.ts:206-208`). Pravi ključevi i hostname su odluka vlasnika | `docs/contracts/turnstile.md` |
| treba | `HOTEL_CRASH_SPOOL_DIR` kao volume u produkcionom compose-u (ima ga samo hosted) | stavka 2d |
| lepo | Vendor `@platform/licensing` 0.9.2 i `runLicenseContract` sa `evaluate/reset/restart` nad bazom | stavka 3c i 3e |
| lepo | Izdavač i sertifikat izdanja: registar slika nije izabran, `publish-release.mjs` testiran samo protiv lažnog centra | `admin-panel.md:200-215` |

## Koraci za STAGING aktivaciju (nije izvršeno)

Staging hotel je verovatno već aktiviran i podešen (smoke-1a, podaci Demo Hotela). Na podešenoj instalaciji `/setup/*` vraća
410, pa se stanje čita samo iz `GET /licence`. Ako je licenca istekla, pomaže jedino obnova kroz heartbeat (aktivna pretplata u centru),
jer nova aktivacija ne postoji (stavka 1a).

1. **Ja, samo čitanje, bez odobrenja:** `bash infrastructure/nas/deploy.sh --dry-run <sha>` proverava GitHub CI za tačan SHA i ne dira NAS.
2. **Vlasnik, port 4201:** u dogovoreno vreme restartuje Container Manager. `deploy.sh` nema opciju bez web koraka (`deploy.sh:6-7, 50-51`).
   Ako je port i dalje zauzet (nije potvrđeno), `up … api web hub-api hub-web` (`deploy.sh:169`) pada na `web`, a čišćenje starih slika i `hub-health.sh` (`deploy.sh:176-189`) se ne izvrše.
3. **Vlasnik, Admin Panel UI (`:3100`):** proizvod `hotel` sa `safe_mode`. Objava manifesta ako ga nema
   (`CENTRAL_ADMIN_URL=… HOTEL_PUBLISHER_TOKEN=… node scripts/publish-manifest.mjs`). Plan sa 11 modula iz stavke 4a i limitima
   `rooms`, `users`, `gallery_storage_gb` i `website_languages`. Zatim pretplata, instalacija i aktivacioni kod (samo ako hotel nije aktiviran),
   servisni token `hosted_service` za `hotel` i ID klijenta.
4. **Vlasnik:** dopisuje `HUB_CENTRAL_ADMIN_TOKEN` u `hotel.env`. **Ja, posle odobrenja:** dopisujem `HUB_CENTRAL_ADMIN_URL` (adresa centra),
   `HUB_ROOT_KEYSET` (ista vrednost kao `HOTEL_ROOT_KEYSET`), `HUB_PUBLIC_URL` i `HUB_PUBLIC_HOST`. Proveravam samo imena (`cut -d= -f1`), bez vrednosti.
5. **Ja, posle odobrenja:** `bash infrastructure/nas/deploy.sh <sha>`. Skripta pravi kopiju baze instalacije (ne i huba), podiže servise i čeka `hub-health.sh`.
6. **Samo ako setup još nije završen** (`GET /setup/status` daje 200 sa `activated: false`, a ne 410): vlasnik uzima kod za prvo
   podešavanje (`docker logs hotel-api-claude | grep "Kod za prvo podešavanje"`), pa radi `/aktivacija` ili `smoke-1a.mjs --setup-token … --code …`.
7. **Provera:** `GET /licence` mora pokazati `VALID`, svih 11 modula i 4 limita. Posle izmene plana nova licenca stiže sledećim
   heartbeat-om (do 5 min). Ako je stanje `EXPIRED` ili `GRACE`, vlasnik proverava pretplatu u centru; polje `renewal` kaže zašto obnova ne stiže.
8. **Hub, vlasnik:** `docker exec hotel-hub-api-claude node dist/tenants/tenant-cli.js create --client-id <uuid> --slug <slug>`, pa u recepciji
   `/podesavanja/hub` uparivanje. Posle 4 min `/health` huba mora biti tačno `{"status":"ok"}`.
9. **Vlasnik:** `smoke-1b.mjs` (bez `--allow-close`, osim ako želi trajno zatvaranje dana) i `smoke-3.mjs`.

## Pitanja za vlasnika

1. Da li je staging instalacija već aktivirana i koji plan nosi (`GET /licence`)? Od toga zavisi da li je potreban nov aktivacioni kod.
2. Kada je restart Container Managera zbog porta 4201? Do tada `deploy.sh` ne prolazi web korak.
3. Da li odobravate da dopišem `HUB_CENTRAL_ADMIN_URL`, `HUB_ROOT_KEYSET`, `HUB_PUBLIC_URL` i `HUB_PUBLIC_HOST` u `hotel.env`? Token `hosted_service` upisujete vi.
4. Pod suspenzijom: da li dodati `folio.view` i `reservation.view` u `SUSPENDED_STILL_ALLOWED`, da ekran odjave i naplate može da se otvori?
5. Da li se pre produkcije pravi rotacija `HOTEL_SECRET_KEY` i put za ponovnu aktivaciju podešene instalacije (danas ne postoji nijedno)?
6. Da li `hotel.eturista` ostaje `core: true` bez koda, ili se do go-live-a ne pominje kao funkcija?
7. Da li odobravate vendor `@platform/licensing` 0.9.2 (izmena `pnpm-lock.yaml`)?
8. Da li i kopija baze huba ulazi u `deploy.sh` pre nove slike?

## Pitanja za chat 2 (Admin Panel)

1. Koji commit Admin Panela radi na stagingu `:4100`? Da li ima fazu 3 (pun heartbeat, `target`, `/v1/crash-reports`, `/v1/products/hotel/releases`) i potpisanu proveru iz PR #45? Ništa od toga nije potvrđeno sa ove strane.
2. Koliki su `lease_days` i `grace_days` proizvoda `hotel` na stagingu? Hotel u dokumentu pretpostavlja 30 i 7.
3. Da li centar sam dodaje u licencu `core` module iz manifesta (`hotel.core`, `hotel.folio`, `hotel.eturista`), ili ih plan mora navesti?
4. Gde se u UI-ju vidi ID klijenta (`clientId` za `tenant-cli create`)?
5. Da li je `payload.installation_id` u licenci isto što i `installation.id` koji `/v1/licenses/check` poredi (hub šalje `installationId` žive instalacije)?
6. Admin Panel koristi `@platform/licensing` 0.9.2, a hotel 0.9.1. Da li centar objavljuje skup ključeva sa `expires_at` i od kada? Hotel ga razume od 0.9.1 (`admin-panel.md:223-225`).
7. `admin-panel.md` citira `apps/admin-api/src/hosted-api/signed-check.ts` (`:605-607`), a tog fajla na `origin/master` nema: potpis je u `hosted-api.service.ts` (`signCheck`, `licenseCheckPayload`, `:62-84`). Citat `heartbeat()` na redovima 138-158 je sada `:218`. Treba potvrditi da je oblik `signed.payload` ostao isti.
8. Otvoreni zahtevi iz `admin-panel.md`: `client.legal_form` sa upozorenjem za `required_by_profile` i modul `pos.hotel_link`. Da li su u planu?
