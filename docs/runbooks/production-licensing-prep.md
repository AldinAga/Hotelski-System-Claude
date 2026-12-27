# Licenciranje B5: priprema hotela za produkciju (kontrolna lista)

Lista za prvo puštanje hotela na produkcioni Centralni Admin (`https://admin.ald1n.com`). Sastavljena 2026-12-27
čitanjem koda i dokumenata; ništa iz nje nije izvršeno. Detalji su u dokumentima na koje lista upućuje i ovde se ne
ponavljaju:

- `docs/produkcija-licenca.md`: guard hotel-api-ja, šta vlasnik dostavlja, go-live lista;
- `docs/produkcija-hub.md`: guard huba, prvo puštanje, `/health` 503;
- `docs/licenca-pustanje-u-rad.md`: koraci za vlasnika, simptomi, ponovna aktivacija;
- `docs/contracts/admin-panel.md`: rute, planovi i paketi, potpisana provera huba („Faza 3").

Oznake: **V** radi vlasnik (sve što traži token, lozinku, TOTP, Admin UI ili produkcioni server), **S** sme sesija
(samo repo, bez mreže i tajni). `<NAS>` je staging server, `<env fajl>` env fajl produkcione instalacije.

## 0. Lokalna provera (S, bez mreže i tajni)

- [ ] `node scripts/check-licensing-prep.mjs` ispisuje samo `PASS` (izlaz 0). Proverava: manifest je ispravan JSON
      sa očekivanim poljima i limitima `rooms` i `users`; svaki modul iz `@LicensedAction` postoji u manifestu;
      `PRODUCTION_ROOT_PUBLIC_KEYS` nije prazan i nosi samo Ed25519 javne ključeve; `.env.example` ima ključeve
      licence i huba, a tajne su u njemu prazne. Ne ispisuje vrednosti. Linija `INFO` navodi module iz manifesta
      koji još nemaju kod; to nije greška.
- [ ] CI run „CI" za commit koji ide u produkciju je `success` (u njemu radi i `scripts/check-licensing-prep.test.mjs`).

## 1. Manifest i verzija

- [ ] (S) `product/manifest.json` je `0.1.0`: 18 modula, 8 tipova limita, `metric_types: []`. Ključevi modula su
      ugovor i ne menjaju se. Svaka izmena manifesta traži veću `version` i odobrenje vlasnika; manifest `0.2.0`
      (tipizirane metrike) ide tek na centar sa fazom 3 (`docs/contracts/admin-panel.md`, objava manifesta).
- [ ] (V) Potvrđene `remote_toggle` vrednosti pre prve objave na produkciji.
- [ ] (V) Objava na produkciju, iz korena repoa, token samo u okruženju:
      `CENTRAL_ADMIN_URL=https://admin.ald1n.com HOTEL_PUBLISHER_TOKEN=… node scripts/publish-manifest.mjs`.
      Izlaz 0 je „objavljeno" ili „verzija je već objavljena" (409 `manifest_version_exists`), pa je ponovno
      pokretanje bezbedno. Skripta ne prati preusmerenja i ne ispisuje token.

## 2. Servisni tokeni

- [ ] (V) Token uloge `product_publisher` za proizvod `hotel` (prikazuje se jednom). Služi samo za
      `publish-manifest.mjs` i `publish-release.mjs`; ne ide u env fajl instalacije, repo ni čet.
- [ ] (V) Token uloge `hosted_service` za proizvod `hotel`, u `<env fajl>` kao `HUB_CENTRAL_ADMIN_TOKEN`. Bez njega je
      svaki tenant huba `none`, a odbijen token je `/health` 503 `credential_refused`.

## 3. Plan

- [ ] (V) Plan proizvoda `hotel` nosi limite `rooms` **i** `users`. Limit koji licenca ne nosi je zabrana: bez
      `users` je svako `POST /users` 403 `limit_exceeded`.
- [ ] (V) Moduli: jezgro (`hotel.core`, `hotel.folio`, `hotel.eturista`, `core: true`) centar dodaje sam. Dodaci se
      biraju samo među onima koji imaju kod: `hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b`, `hotel.pos_link`,
      `hotel.booking_engine`, `hotel.website`, `hotel.guest_portal`, `hotel.card_payments`, `hotel.channels`
      (stanje 2026-12-27; korak 0 u liniji `INFO` navodi module manifesta koji još nemaju kod). Modul bez koda u
      planu prodaje ništa.
- [ ] (V) Za sajt i galeriju na hubu i limiti `website_languages` i `gallery_storage_gb` (bez drugog je svaki
      upload 403 `limit_exceeded`).
- [ ] (V) Režim isteka proizvoda: `safe_mode` (jedini u manifestu).

## 4. Aktivacioni kod

- [ ] (V) Pretplata na plan, instalacija u pretplati (`pending`) i njen aktivacioni kod. Kod je jednokratan, nije
      promenljiva okruženja i ne ide u repo ni čet.
- [ ] (V) Unosi se pri prvom podešavanju (`/aktivacija`, zajedno sa kodom za prvo podešavanje iz loga API-ja).
      Postupak i odgovori na greške: `docs/licenca-pustanje-u-rad.md`, koraci 4 i 3.

## 5. Koren produkcije

- [ ] (S) `PRODUCTION_ROOT_PUBLIC_KEYS` (`packages/hub-protocol/src/production-root.ts`) nosi jedan ključ (key_id
      `sig-20261224004300-Q23U3T`). Jedna lista važi za hotel-api i hub.
- [ ] (V) Neposredno pre puštanja `GET https://admin.ald1n.com/v1/keys` (javno): svaki `payload.keys[].public_key` je
      na toj listi. Ako je u međuvremenu bilo rotacije, novi ključ se dopisuje (commit, CI, nova slika) pre starta.
- [ ] (V) Isti potpisan izlaz, neizmenjen, kao base64 u jednom redu, u `<env fajl>` kao `HOTEL_ROOT_KEYSET` **i**
      `HUB_ROOT_KEYSET`. Ne uzima se sa staginga (`hotel-env.sh` je samo za staging).
- [ ] (V) `HOTEL_SECRET_KEY` i `HUB_INTERNAL_TOKEN`: po 32 nasumična bajta, base64url, napravljena jednom na mašini
      instalacije. `HOTEL_SECRET_KEY` se ne menja posle aktivacije.

## 6. Potpisana provera huba

- [ ] (V) Produkcioni Admin Panel ima potpisanu proveru (`POST /v1/licenses/check` vraća `signed`; Admin Panel PR #45
      ili noviji) i aktivan ključ za potpis (nema `503 no_signing_key`). Bez toga je hub `/health` 503
      `licence_never_verified` čim postoji tenant, a svaki tenant je `none`.
- [ ] (S) Hub čita samo `signed.payload`, proveren kitom (`verifySignedLicenseCheck`, `@platform/licensing`) od skupa
      ključeva iz `HUB_ROOT_KEYSET`; nepotpisan odgovor nikad nije `active` (`apps/hotel-hub/src/licensing/central-admin.client.ts`).
- [ ] (V) `HUB_PAYMENT_PROVIDER` prazan u `<env fajl>` (produkcioni guard huba odbija `mock`).

## 7. Redosled

1. Korak 0 prolazi, CI je zelen (S).
2. Admin Panel: tokeni, manifest `0.1.0` objavljen, plan, pretplata, instalacija, kod (V, koraci 1 do 4).
3. Provera korena prema `GET /v1/keys`, env fajl: koren dvaput, `HOTEL_SECRET_KEY`, tokeni huba (V, koraci 2 i 5).
4. Provera Admin Panela za potpisanu proveru (V, korak 6). Hub se ne pušta pre toga.
5. Kopija obe baze (instalacija i hub) kroz `docker exec`, sa proverom da nije prazna (V).
6. Start sa oba compose fajla (`docker-compose.yml` i `docker-compose.production.yml`) (V).
7. Aktivacija kodom u `/aktivacija`, pa veza sa hubom (`tenant-cli create`, `/podesavanja/hub`) (V).
8. Provere posle (odeljak 9).

**Hosted instalacija (VPS, `infrastructure/hosted`).** Jedan stek po klijentu (api, web, PostgreSQL), bez huba, pa
korak 6 i hub u koracima 3, 7 i 9 otpadaju. Koraci 2 do 4 važe isto (instalacija vrste `hosted`). Umesto koraka 5 i 6:
env fajl iz `hotel-hosted.env.example` (`chmod 600`, obavezan `HOTEL_WEB_ORIGIN`), kopija sa
`backup-hosted.sh <slug> … --age-recipients …` pre svakog `up -d`, pa
`docker compose -f docker-compose.hosted.yml --env-file <slug>.env up -d --wait`. Compose sam postavlja
`HOTEL_ENV=production`. Postupak, raspored kopija i povratak: `infrastructure/hosted/README.md`.

## 8. Šta radi ko

| Vlasnik | Sesija |
|---|---|
| tokeni, plan, pretplata, kod u Admin UI | korak 0 i pregled ove liste |
| objava manifesta (`publish-manifest.mjs`) | izmena koda kad se koren rotira (lista ključeva, commit, PR) |
| `GET /v1/keys` i env fajl produkcije | ništa na produkcionom serveru, Admin Panelu ni NAS-u |
| kopija baza, start, aktivacija, uparivanje sa hubom | ne pokreće publish, deploy, smoke ni pozive sa tokenima |

## 9. Provere

Pre starta (V, bez ispisa tajni):

- [ ] `docker compose -f infrastructure/docker/docker-compose.yml -f infrastructure/docker/docker-compose.production.yml config --no-interpolate | grep -E '_ENV:|CENTRAL_ADMIN_URL'`
      pokazuje `production` za oba servisa i `https://admin.ald1n.com` kao podrazumevanu adresu.
      `config` sa `--env-file` se ne koristi: ispisuje tajne.
- [ ] `CENTRAL_ADMIN_URL` u `<env fajl>` je prazan ili tačno `https://admin.ald1n.com` (prepisan `.env.example` nosi staging adresu i zaustavlja start).

Posle starta (V):

- [ ] hotel-api `/health` 200; `printenv HOTEL_ENV CENTRAL_ADMIN_URL CENTRAL_ADMIN_ALLOW_HTTP` u kontejneru daje
      `production`, `https://admin.ald1n.com`, `false`.
- [ ] Posle aktivacije `GET /licence`: `activated: true`, `state: "VALID"`, moduli plana; `/podesavanja/licenca`
      pokazuje `rooms` i `users` sa potrošnjom; Admin Panel vidi heartbeat (do 5 min).
- [ ] Hub, 4 min posle poslednjeg starta `hub-api`: `/health` je tačno `{"status":"ok"}` (prva 3 min je uvek 200).
- [ ] `/podesavanja/hub`: upareno i povezano.

## 10. Povratak

- **Manifest:** objavljena verzija se ne povlači i ne objavljuje ponovo. Greška se ispravlja većom verzijom (npr.
  `0.1.1`), uz odobrenje vlasnika.
- **Plan i moduli:** menjaju se u Admin UI; instalacija dobija izmenu sledećim heartbeat-om (do 5 min), hub posle keša (do 5 min).
- **Koren:** pogrešan unos u `PRODUCTION_ROOT_PUBLIC_KEYS` vraća se `git revert`, CI i novom slikom; pogrešan
  `HOTEL_ROOT_KEYSET` ili `HUB_ROOT_KEYSET` se zamenjuje u env fajlu, pa restart tog servisa.
- **Slika:** prethodna oznaka slike i, ako je migracija prošla, vraćanje baze iz kopije iz koraka 7.5
  (`docs/produkcija-licenca.md`, go-live lista tačka 5; za hub i `docs/produkcija-hub.md`, „Povratak slike").
  Hosted: stari `HOTEL_IMAGE` zapisan u `<slug>.env` i šifrovana kopija iz `backup-hosted.sh`
  (`infrastructure/hosted/README.md`).
- **Aktivacija:** kod je potrošen i kad hotel odbije licencu (`activation_rejected`); tada se u Admin Panelu opoziva ta
  instalacija i pravi nova. Izgubljen `HOTEL_SECRET_KEY`: `docs/licenca-pustanje-u-rad.md`, odeljak 4.
