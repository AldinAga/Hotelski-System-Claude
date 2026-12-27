# Hotelski sistem

Spec: `docs/specs/2026-10-10-hotel-system-design.md`.

## Okruženje

Hotelski sistem, Ugostiteljski POS i Centralni Admin Panel dele isti računar i isti NAS:

- **Računar (Windows)** ima izvorni kod, ali nema Docker. Na njemu se ne pokreću baze, testovi ni builds.
- **NAS `192.168.1.199`** (Synology) pokreće sve: Docker, testove, staging, Verdaccio registar.
  Pristup: `ssh -i ~/.ssh/synology_claude_ci claude-ci@192.168.1.199`; Docker je
  `/usr/local/bin/docker`. Obrazac za slanje koda i testiranje je `D:\Claude\Admin Panel\infra\staging\deploy.sh`
  (`git archive` na NAS, build i testovi kroz `docker exec` u dugotrajnom kontejneru).

## Centralni Admin Panel (zajednički za hotel i POS)

Admin Panel (`D:\Claude\Admin Panel`, staging `http://192.168.1.199:3100`, API `:4100`) upravlja
licencama i za POS i za hotel. Kvar u njemu pogađa oba proizvoda, zato:

1. **Admin Panel repo je samo za čitanje** iz hotelskih sesija, isto kao POS repo. Isto važi za
   `D:\Claude\Admin Panel-liquid-glass`.
2. Hotel koristi Admin Panel samo preko javnog ugovora: `@platform/licensing` i `/v1/licenses/check`,
   aktivacija kodom, heartbeat, ciljna verzija za ažuriranje. Hotel nikad ne čita bazu Admin Panela.
3. Sve što hotel traži od Admin Panela (proizvod `hotel`, moduli `hotel.*`, paketi, aktivacioni kodovi)
   je **zaseban zadatak u Admin Panel repou**, unazad kompatibilan za POS, samo uz odobrenje korisnika.
   Hotelska sesija takve potrebe zapisuje u `docs/contracts/admin-panel.md` i ne implementira ih.
4. Na NAS-u se ne diraju `admin-api-claude`, `admin-web-claude`, `admin-worker-claude`, projekti
   `claude-staging` i `claude-ci`, ni njihove baze (`postgres-claude`, `postgres-test-claude`).

## Granice prema Ugostiteljskom POS-u

1. **POS repo je samo za čitanje.** Nikad ne piši, ne commituj, ne menjaj granu i ne pravi ni ne briši
   worktree u `D:\Claude\Ugostiteljski POS` (ni u `repo\.claude\worktrees\*`). Čitanje radi
   razumevanja ugovora je dozvoljeno.
2. **Zasebna baza.** Hotel nikad ne čita ni ne piše u POS bazu. Veza sa POS-om ide samo preko ugovora
   `hotel.pos_link` (lokalni API), nikad preko baze.
3. **Ugovor POS ↔ hotel** (endpointi, format, ključ idempotentnosti = ID POS računa) piše se u ovom
   repou pod `docs/contracts/`. Strana POS-a je poseban zadatak u POS repou.

## Docker na NAS-u

1. **Samo hotelski projekti.** Hotel radi isključivo u Docker projektima `claude-hotel`
   (`docker compose -f infrastructure/docker/docker-compose.yml`, ime je u fajlu) i `claude-hotel-ci`
   (`infrastructure/nas/ci-compose.yml`: stara test baza `hotel-postgres-test-claude`, više nije deo CI-ja). Kontejneri, volume-i i mreže su `hotel-*-claude`.
2. **Tuđe se ne dira.** Nikad `stop`, `restart`, `rm`, `down`, `docker volume rm`, `docker network rm`
   ni `docker system/volume/image prune` nad bilo čim što nije `hotel-*-claude` / `claude-hotel` / `claude-hotel-ci`.
   Na NAS-u rade i: `claude-pos`, `claude-pos-ci`, `pos-nas-dev`, `claude-staging`, `claude-ci`,
   `claude-gh-runner`, `rustdesk-server`, `isponsorblocktv`, `portainer`.
3. **Zamka: projekat `hotelski_system` NIJE hotel.** To je zajednički Verdaccio registar
   (`platform-verdaccio`, `:4873`) od kog zavise svi projekti. Nikad ne koristi to ime projekta.
4. **Nijedan kontejner ne sme sam da se ugasi.** Synology Container Manager šalje mejl za svaki stop,
   i sa `--rm`. Jednokratni poslovi (testovi, migracije, build) idu kroz `docker exec` u dugotrajnom
   hotelskom kontejneru, nikad kroz `docker run`.
5. **Testovi** koriste posebnu test bazu hotela (tmpfs), nikad razvojnu ni bazu drugog projekta.

### Testovi

**GitHub Actions** (`.github/workflows/ci.yml`) je glavni CI: na push (`master`, `phase-**`), PR ka `master` i ručno
radi na GitHub hosted runneru (`ubuntu-24.04`) install, build, proveru migracija, `pnpm test` i `pnpm typecheck`.
Test baza je `postgres:16` servis kontejner posla (baca se sa poslom); baze dobijaju prefiks
`HOTEL_TEST_DB_PREFIX=gh<run_id>_<attempt>_`. Paketi `@platform/*` su u repou kao tarball (`vendor/platform/`,
`file:` zavisnosti u `apps/hotel-api/package.json`), pa CI ne traži LAN registar ni token. Repo je javan: ne koristiti
`pull_request_target`, a odobravanje PR-ova sa forkova ostaje uključeno.

`pnpm-lock.yaml` se menja ručno, uz odobrenje korisnika (CI radi `pnpm install --frozen-lockfile`). Na računaru se ne pokreće
`pnpm install`. Stari put (`ci.sh`, kontejner `hotel-ci-runner-claude`, `/volume1/ci/hotel/src` i `pnpm-store`) je uklonjen.
Kontejner `hotel-postgres-test-claude` (projekat `claude-hotel-ci`) na NAS-u više nije deo CI-ja, jer CI koristi
`postgres:16` servis kontejner; ostaje dok ga vlasnik ne ukloni. `/volume1/ci/hotel/hotel.env` i `/volume1/ci/hotel/deploy` koristi `deploy.sh`.

### Pokretanje i ažuriranje `claude-hotel`

- **Deploy (staging faze 1a):** `bash infrastructure/nas/deploy.sh [ref]` (podrazumevano `HEAD`).
  `ref` se jednom razrešava u pun SHA. Prvo `gh run list --commit <sha>`: GitHub run "CI" za taj tačan SHA mora imati
  zaključak `success` (bez njega deploy staje s porukom; commit mora biti pushovan na `master` ili `phase-**`).
  Zatim `git archive <sha>` u `/volume1/ci/hotel/deploy` (nikad radno stablo, nikad `src`), dopuna `hotel.env`
  (`hotel-env.sh` iz tog ref-a, samo dodaje), pa `docker buildx build --secret id=npmrc,src=/volume1/ci/.npmrc`
  u `hotel-claude:<sha>`. Install i build rade u build stage-u `infrastructure/docker/Dockerfile` (BuildKit, bez
  kontejnera, pa bez Synology mejlova); registry token je samo secret mount, nikad sloj, ARG, ENV ni log; web se gradi
  sa `HOTEL_API_URL=http://hotel-api-claude:4200`. Na NAS-u je `docker buildx` v0.14.1 (plugin korisnika `claude-ci`
  u `~/.docker/cli-plugins`); klasični `docker build` ne zna secrete. Zatim provera da se baze i Redis ne bi ponovo
  napravili, pa tek onda oznaka `hotel-claude:staging`. `deploy.sh --dry-run [ref]` samo proverava GitHub run
  (NAS se ne dira); `deploy.sh --build-check [ref]` posle te provere gradi `hotel-claude:buildx-check` iz
  `/volume1/ci/hotel/buildx-check` i staje (bez `hotel.env`, `:staging` i kontejnera); posle toga ručno
  `docker rmi hotel-claude:buildx-check` i `rm -rf /volume1/ci/hotel/buildx-check`. Baze i Redis se samo pokreću ako nedostaju
  (`up -d --no-recreate --wait postgres hub-postgres redis`, nikad se ne prave ponovo), a `api`, `web`,
  `hub-api` i `hub-web` idu sa `up -d --no-deps --remove-orphans --wait api web hub-api hub-web`. Čišćenje: ostaju 3 najnovije
  `hotel-claude:<sha>` oznake. Ne dira ništa van `claude-hotel`, `hotel-claude` `/volume1/ci/hotel/deploy` i `/volume1/ci/hotel/backup`.
- **Kopija baze pre nove slike:** posle provere baza, a pre oznake `:staging`, `deploy.sh` pokreće
  `infrastructure/nas/backup-db.sh <sha>`: `pg_dump` kroz `docker exec hotel-postgres-claude` (nikad `docker run`,
  kontejner se ne gasi) u `/volume1/ci/hotel/backup/<sha>.sql.gz` (direktorijum `700`, fajl `600`; korisnik, baza i
  lozinka dolaze iz okruženja kontejnera i ne ispisuju se). Prazan, prekinut ili neuspeo dump zaustavlja deploy pre
  bilo koje promene oznake ili kontejnera. Ostaju 3 najnovije kopije. Prvi deploy, bez kontejnera baze, korak
  preskače. `--dry-run` i `--build-check` ne stižu do njega (NAS ostaje netaknut). Ime kopije je SHA nove slike,
  a sadrži stanje baze pre njenog prvog starta. Ponovni deploy istog SHA (npr. posle izmene `hotel.env`) postojeću nepraznu kopiju
  ne dira i preskače dump, da se ne prepiše stanje pre migracije.
  **Povratak (ručno, vlasnik):** (1) ako nijedna migracija nije prošla: `docker tag hotel-claude:<prethodni sha>
  hotel-claude:staging` (`docker images hotel-claude` pokazuje oznake), pa isti `docker compose … up -d --no-deps api web`
  kao u deploy-u. (2) Ako je neka migracija već prošla: isti povratak slike, pa vraćanje baze iz kopije:
  `gunzip -c /volume1/ci/hotel/backup/<sha>.sql.gz | docker exec -i hotel-postgres-claude sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`
  (kopija ima `--clean --if-exists`, pa prepisuje postojeće objekte). Kopija je i jedini način da se poništi prvo
  zatvaranje poslovnog dana. Ništa od toga ne radi skripta.
- **Migracije imaju otisak:** `schema_migrations.content_hash` (sha256 fajla, krajevi redova normalizovani). Primenjen
  fajl koji je kasnije izmenjen zaustavlja start API-ja greškom koja ga imenuje; izmena ide u novu migraciju. Redovi iz
  1a bez otiska dobijaju otisak fajla sa diska pri prvom startu (log `Migrate`).
- **Rokovi baze:** pool čeka vezu 10 s, naredba traje najviše 60 s, čekanje na zaključan red 30 s (`db/pool.ts`);
  migrator te rokove sam skida. Istek je `503 database_busy`, a `/health` pita bazu (2 s) i bez nje vraća 503.
- **Neuspelo pokretanje API-ja:** `hotel-api-claude` se ne gasi (nema crash-loop-a ni mejlova). Greška
  (bez tajni) je u `docker logs hotel-api-claude`, a do popravke i restarta kontejner je `Up (unhealthy)`
  i `/health` vraća 503.
- **Staging adrese:** API `http://192.168.1.199:4200` (`/health`), recepcija `http://192.168.1.199:4201`.
  **Privremeno (od 2026-12-09):** recepcija radi na `http://192.168.1.199:4202`, jer Docker daemon na NAS-u
  posle deploy-a faze 2 odbija bind na 4201 (`port is already allocated`) iako ništa ne sluša; zaostali
  `docker-proxy` starog `hotel-web-claude` je uklonjen, ali stanje daemona nije. Web je podignut iz
  `/volume1/ci/hotel/deploy/infrastructure/docker/docker-compose.4202.yml` (kopija compose fajla sa `4202:3000`,
  `docker compose -f docker-compose.4202.yml --env-file /volume1/ci/hotel/hotel.env up -d --no-deps --wait web`).
  Do povratka `deploy.sh` ne dovršava web korak. Povratak na 4201: vlasnik restartuje Container Manager (obara
  sve kontejnere na NAS-u, zato u dogovoreno vreme), pa `bash infrastructure/nas/deploy.sh`; tada se briše
  `docker-compose.4202.yml` i ovaj pasus. Linkovi čistačica (`/ciscenje/<token>`) važe na portu na kom radi web.
  Kod za prvo podešavanje: `docker logs hotel-api-claude 2>&1 | grep "Kod za prvo podešavanje"`.
  Smoke (koraci 4–6 plana, sa vlasnikom): `HOTEL_SMOKE_PASSWORD=… node scripts/smoke-1a.mjs --api http://192.168.1.199:4200
  --email <pravi email vlasnika> --property-name "<pravo ime objekta>" --setup-token … --code … --totp-out ~/owner-totp.txt`.
  Nastavljiv je: čita `/setup/status` i preskače urađeno (aktivacija je jednokratna, baze se ne prave ponovo);
  posle završenog podešavanja prijavljuje vlasnika sa `--totp <kod>` ili `--totp-file owner-totp.txt` umesto da ga pravi.
  Ostavlja prave podatke: ime objekta i vlasnika (nema podrazumevanih), tip i cenovnik `SMOKE` (jedinice S-1, S-2) i
  otkazane rezervacije. TOTP URI nikad ne ispisuje. Plan u Admin Panelu (korak 4) mora imati limite `rooms` **i**
  `users` (bez `users` je `POST /users` 403 `limit_exceeded`); ručna provera (korak 6) nema „aktivaciju", jer je
  smoke već aktivirao instalaciju. Ugovor i podešavanje vlasnika: `docs/contracts/admin-panel.md`.
  Smoke se pokreće samo dok je Turnstile isključen (nema `TURNSTILE_*` ključeva u `hotel.env`): ne šalje token,
  pa bi prijava bila 403 `captcha_failed` i sa test ključevima.
- **CSRF:** API prima samo JSON tela (ostalo je 415; jedini izuzetak je `POST /gallery/photos`, sirova slika
  JPEG/PNG/WebP do 20 MB, faza 3) i odbija POST/PUT/PATCH/DELETE kad `Origin` (ili, bez njega,
  `Sec-Fetch-Site`) pokazuje tuđu adresu (403 `origin_refused`), jer SameSite ne razlikuje portove na istom hostu
  (Admin Panel, POS, Portainer). Bez `HOTEL_WEB_ORIGIN` dozvoljen je samo `Origin` jednak hostu kome je zahtev
  poslat (kroz Next rewrite to je `X-Forwarded-Host`, tj. adresa recepcije); sa njim samo navedeni origin-i
  (lista sa zarezima). Skripte i klijenti bez `Origin` i `Sec-Fetch-Site` prolaze. Produkcija dobija svoj hostname.
- **Secure kolačić:** API veruje `X-Forwarded-Proto` od proksija sa privatnih adresa (trust proxy), pa je kolačić
  `Secure` kad recepcija radi preko HTTPS-a; HTTP na LAN-u (staging) ostaje kako jeste.
- **Cloudflare Turnstile na prijavi:** isključen dok u `/volume1/ci/hotel/hotel.env` nisu oba ključa,
  `TURNSTILE_SITE_KEY` i `TURNSTILE_SECRET_KEY` (samo jedan: ostaje isključen, a log API-ja imenuje onaj koji
  nedostaje). Uključuje se ručno: oba reda se dopisuju u `hotel.env` (vrednosti se ne ispisuju i ne idu u repo),
  pa `bash infrastructure/nas/deploy.sh` ponovo podiže `api`; web čita site key iz `GET /auth/config` u toku rada,
  bez novog builda. U Cloudflare-u widget mora da ima hostname recepcije (npr. `192.168.1.199` ili produkcijski
  domen), inače se ne prikazuje. Za probu na stagingu Cloudflare-ovi test ključevi koji uvek prolaze: site
  `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`. Opciono `TURNSTILE_HOSTNAMES` (lista sa
  zarezima): token rešen na drugom hostu se odbija (test ključevi vraćaju `example.com`, pa uz njih ostaje prazno).
  Prazan `action` u odgovoru prihvata se samo uz test site key. Smoke radi samo dok je Turnstile isključen (gore).
  Ugovor i odluke: `docs/contracts/turnstile.md`.
- **Manifest proizvoda:** `product/manifest.json`; objava `CENTRAL_ADMIN_URL=http://192.168.1.199:4100
  HOTEL_PUBLISHER_TOKEN=… node scripts/publish-manifest.mjs` (servisni token `product_publisher`,
  samo uz odobrenje korisnika; svaka izmena manifesta traži veću `version`). Manifest u repou je `0.1.0`; budući `0.2.0`
  (tipizirane metrike faze 6) je zaseban zadatak uz odobrenje i ide tek na Admin Panel koji radi fazu 3; stariji ga
  odbija, a verzija se ne objavljuje dvaput.
- **Licenciranje, faza 6:** heartbeat je pun (`version`, `protocolVersion`, `seq`, `uptimeSec`, `services`,
  `errorCount`, `updateResult`, `metrics`), a pri 422 vraća se na `{ version }` na 6 h, da se licenca obnavlja i uz
  stariji Admin Panel. Hotel ne šalje podatke o gostima ni `lastBackupAt`. Verzija proizvoda je u
  `apps/hotel-api/package.json` i `apps/hotel-web/package.json` (moraju biti iste; podiže se ručno u commit-u
  izdanja), `HOTEL_PROTOCOL_VERSION` je u `licensing/protocol.ts`. Izveštaji o padu idu na Admin Panel osim sa
  `HOTEL_CRASH_REPORTS=false` u `hotel.env`. Ažuriranje je samo izveštaj: cilj se prikazuje na `/podesavanja/licenca`,
  a primenjuje ga vlasnik kroz `deploy.sh`. Izdanje objavljuje samo vlasnik, uz odobrenje:
  `HOTEL_PUBLISHER_TOKEN=… node scripts/publish-release.mjs --channel stable|beta --ref … --digest sha256:…`.
  Hosted instalacija: `infrastructure/hosted/` (compose, uputstvo, `backup-hosted.sh` za lokalnu kopiju baze po klijentu,
  uvek šifrovanu `age` javnim ključevima vlasnika (isti primaoci kao backup Centralnog admina, obavezan
  `--age-recipients`), i `restore-proof-hosted.sh` za mesečni probni povrat (privatni ključ samo kroz stdin);
  bez kopije van VPS-a; ništa nije postavljeno).
  Svi detalji: `docs/contracts/admin-panel.md`.
- **E-mail (SMTP), faza 1b:** potvrde i otkazi rezervacija idu kroz izlazno sanduče. Vlasnik sam dopisuje
  `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` i `MAIL_FROM` u
  `/volume1/ci/hotel/hotel.env` (imena su u `.env.example`; vrednosti se ne ispisuju i ne idu u repo), pa
  `bash infrastructure/nas/deploy.sh` ponovo podiže `api`. Bez `SMTP_HOST` ili `MAIL_FROM` poruke se čuvaju,
  ali se ne šalju, a ekran rezervacije piše „Nije poslato: SMTP nije podešen." Kad se ključevi dopišu, na
  poruci se koristi „Pošalji ponovo".
- **Pozadinski poslovi:** `hotel-api` sam pokreće dispečer izlaznog sandučeta (`OutboxDispatcher`) i
  automatsko zatvaranje dana (`NightAuditScheduler`), samo iz `main.ts` posle migracija i provere licence.
  Poseban kontejner ili cron ne postoji i ne sme da se dodaje. Zatvaranje se uključuje vremenom
  `auto_close_time` u podešavanjima objekta (prazno: nema automatskog zatvaranja). Licenca koja bi odbila
  ručno zatvaranje isključuje i automatsko.
- **Poslovni dan posle deploy-a 1b:** migracija `0009` otvara poslovni dan na dan migracije (današnji datum objekta). Prvo
  zatvaranje dana (tog dana migracije) prevodi u no-show svaki boravak u statusu `expected` sa dolaskom do tog
  dana uključujući, i to samo kad je njegova rezervacija potvrđena; zato i gost koji je trebalo da stigne baš
  na dan migracije, a nije prijavljen, postaje no-show. Navodi ih u izveštaju i skida ih sa kalendara. Zatvaranje je trajno, pa ga na stagingu (prave podatke Demo Hotela) pokreće samo
  korisnik; sesija implementera ga ne zatvara.
- **`smoke-1b`:** `HOTEL_SMOKE_PASSWORD=… node scripts/smoke-1b.mjs --api http://192.168.1.199:4200
  --email <vlasnik> (--totp <6 cifara> | --totp-file ~/owner-totp.txt) [--allow-close] [--mail-to <adresa>]
  [--mail-wait <sekundi>]`. Lozinka se čita samo iz `HOTEL_SMOKE_PASSWORD` (nema `--password`). Radi samo dok je
  Turnstile isključen. Licenca na stagingu mora imati `hotel.folio`. Pokreće ga samo vlasnik, ne implementer.
  Prvo izmiruje ostatke gosta „Smoke Test 1b" na jedinicama S-1 i S-2. Nema pokretanja „samo za pregled": bez
  `--allow-close` staje sa greškom kad poslovni dan kasni, a na danu koji ne kasni ipak rezerviše, zadužuje,
  naplaćuje i izdaje račun `N-…`. Sa `--allow-close` zatvara svaki dan koji kasni i današnji poslovni dan, trajno:
  potvrđeni dolasci do tog dana (uključujući njega) koji nisu prijavljeni postaju no-show, prva noć se može
  naplatiti, a recepcija prelazi na sutra. Treće pokretanje na istom poslovnom danu pada jer su S-1 i S-2
  zauzete. Ostavlja prave podatke (gost „Smoke Test 1b", zatvoreni dani, nefiskalni računi `N-…`).
- Lozinke: `/volume1/ci/hotel/hotel.env` (`600`, nasumične, napravljene 2026-10-26). Pravi se samo jednom
  i posle se ne menja, jer baze već imaju podatke sa tim lozinkama. Lozinke se ne ispisuju i ne kopiraju
  u repo. `deploy.sh` mu samo dodaje `HOTEL_SECRET_KEY`, `HOTEL_ROOT_KEYSET` i `DATABASE_URL` kad
  nedostaju; postojeće vrednosti ne menja. Proverava se samo po imenima ključeva (`cut -d= -f1`).
- Ručno pokretanje baza i Redisa (samo ta tri servisa; `api`, `web`, `hub-api` i `hub-web` podiže isključivo `deploy.sh`):
  `/usr/local/bin/docker compose -f /volume1/ci/hotel/deploy/infrastructure/docker/docker-compose.yml
  --env-file /volume1/ci/hotel/hotel.env up -d --no-recreate --wait postgres hub-postgres redis`.
- Redis nema lozinku; dostupan je samo na `127.0.0.1` NAS-a i u mreži `hotel-network-claude`.
- Provera lozinke radi se preko Docker mreže (iz drugog kontejnera). Unutar Postgres kontejnera
  `127.0.0.1` prolazi bez lozinke, pa test tu ne dokazuje ništa.

### Oporavak TOTP-a

Vlasnik resetuje TOTP menadžeru ili drugom vlasniku kroz `POST /users/:id/reset-totp`. Ako je poslednji
vlasnik izgubio aplikaciju za autentifikaciju, na NAS-u:
`docker exec hotel-api-claude node dist/auth/reset-totp-cli.js --email <email>`. Komanda ispisuje novi
`otpauth://` URI (QR), gasi sve sesije tog korisnika, a nova tajna postaje aktivna prvom prijavom sa kodom iz nje.
URI je tajna: ne čuva se u logu ni u repou.

## Faza 2 — operativa

- **Licenca:** moduli `hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b` i `hotel.pos_link` su dodaci (`core: false`) i
  moraju biti u planu staging instalacije; bez njih rute faze 2 odgovaraju 403 `module_not_licensed`, a hook pri
  odjavi ne radi ništa. Provera na `GET /licence`. Manifest ostaje `0.1.0`. Detalji: `docs/contracts/admin-panel.md`.
- **Migracije `0014`–`0019`** prolaze pri prvom pokretanju API-ja posle deploy-a faze 2; `backup-db.sh` već radi pre toga.
- **Linkovi za čistačice** su nosilački URL-ovi `http://192.168.1.199:4201/ciscenje/<token>` (recepcija sluša na svim
  adresama NAS-a, pa je link dostupan ko god ga ima). Token se menja ili gasi u panelu čistačica; deaktivirana
  čistačica zadržava otvorene zadatke dok ih menadžer ne prebaci.
- **POS kasa na stagingu:** `/podesavanja/pos` pravi uređaj, akreditiv se vidi samo jednom. Dok `vatRatesBp` u
  podešavanjima objekta nije popunjen, svako POS zaduženje je 422 `validation_failed` (polje `vatRateBp`).
- **SEF:** postoji samo `NoopSefProvider`, fakture ne stižu do SEF-a. Poziv provajdera je unutar DB transakcije, pa
  pravi provider traži vremensko ograničenje pre uključivanja. Jedna faktura firmi (`F-`) može da se izda više puta po
  foliju (nije ograničeno); sa pravim SEF-om to postaje pitanje duplih dokumenata.
- **`company_account`:** plaćanje na račun firme traži `hotel.b2b`; firma na rezervaciji se ne menja dok postoji
  neponišteno takvo plaćanje (409 `company_account_in_use`). Faktura firmi to plaćanje ne računa kao uplaćeno.

## Faza 3 — hub i online rezervacije

- **Servisi:** `hotel-hub-api-claude` (Nest, `:4210`, baza `hotel-hub-postgres-claude`, volume slika
  `hotel-hub-media-claude` na `/data/media`) i `hotel-hub-web-claude` (Next, `:4211`, sajtovi, booking stranica,
  plaćanje, portal). Galerija instalacije je u volume-u `hotel-media-claude` (`HOTEL_MEDIA_DIR`). Oba hub servisa
  podiže `deploy.sh` zajedno sa `api` i `web`. `backup-db.sh` kopira samo bazu instalacije, ne i bazu huba.
- **Licenca:** moduli `hotel.booking_engine`, `hotel.website`, `hotel.guest_portal` i `hotel.card_payments` (dodaci) i
  limiti `website_languages` i `gallery_storage_gb` moraju biti u planu staging instalacije; hub module tenanta pita
  Admin Panel tokenom `hosted_service` (`HUB_CENTRAL_ADMIN_TOKEN`). Detalji: `docs/contracts/admin-panel.md`.
- **Uparivanje:** vlasnik softvera pravi tenanta na hubu:
  `docker exec hotel-hub-api-claude node dist/tenants/tenant-cli.js create --client-id <client_id licence> --slug <slug>`
  (kod važi 24 h i ispisuje se jednom; `rotate-code`, `revoke-installation`). Vlasnik objekta ga upisuje u
  `/podesavanja/hub`. Kod i kredencijal se ne ispisuju i ne idu u repo. Hub bez `HUB_ROOT_KEYSET` odbija svako uparivanje.
- **Sajt na stagingu:** `http://192.168.1.199:4211/_t/<slug>` (nema Let's Encrypt-a na NAS-u). Domen hotela i
  Caddy on-demand TLS su za VPS (`infrastructure/hub-vps/Caddyfile`); tamo `HUB_TRUSTED_PROXY` navodi i Caddy i
  `hotel-hub-web`.
- **Turnstile i SMTP huba** su odvojeni od hotel-api: `HUB_TURNSTILE_SITE_KEY`/`HUB_TURNSTILE_SECRET_KEY` (obe ili
  isključeno) i `HUB_SMTP_*`/`HUB_MAIL_FROM` (bez njih mejl „Zahtev je primljen" ostaje neposlat). Vlasnik ih
  dopisuje u `hotel.env`, pa `deploy.sh`.
- **Plaćanje karticom:** postoji samo probni servis (`HUB_PAYMENT_PROVIDER=mock`, `HUB_PAYMENT_MOCK_SECRET` od 32+
  znaka), **samo na stagingu**. Bez njih plaćanje je 503. Pravi servis: `docs/contracts/hub-protocol.md`, „Pre pravog
  platnog servisa".
- **Lični podaci na hubu:** online prijava se briše posle ack-a (najkasnije 30 dana posle odlaska); zahtev za
  rezervaciju (sa hešom), poruka `request.new` i mejl gostu ostaju 30 dana od prijema, pa se brišu
  (`public-request-purge.ts`, pri startu huba i na sat). Posle toga isti ključ zahteva daje 409.
- **`smoke-3`:** `HOTEL_SMOKE_PASSWORD=… node scripts/smoke-3.mjs --api http://192.168.1.199:4200 --hub
  http://192.168.1.199:4210 --hub-web http://192.168.1.199:4211 --email <vlasnik> (--totp … | --totp-file …)
  --guest-email <adresa> [--pair-code <kod>]`. Pokreće ga samo vlasnik; ostavlja prave podatke (uparivanje, objava,
  potvrđena rezervacija gosta „Smoke Test 3", link za karticu i portal). Gostov deo (mock plaćanje, online prijava)
  radi se ručno iz mejla, pa se skripta pokrene ponovo. Radi samo dok je Turnstile isključen na API-ju i hubu.

## Faza 4i — iCal

- **Šta radi:** uvoz kalendara kanala (Booking.com, Airbnb, Vrbo/Expedia) bez channel managera. `hotel-api` svakih 15 min
  povlači `.ics` URL feed-a (jedan feed po jedinici) i zatvara te noći blokom sa razlogom `channel`. Pravila, pragovi i
  SSRF zaštita: `docs/contracts/ical.md`. Samo uvoz je izgrađen; izvoz je isključen (`409 ical_export_unavailable`).
- **Gde se podešava:** `podešavanja/ical` u recepciji (feed-ovi, osvežavanje, uputstva po kanalu); konflikti i pretvaranje u rezervaciju su na kalendaru.
  URL feed-a je tajna: čuva se zapečaćen, a odgovor nosi samo ime hosta.
- **Licenca:** modul `hotel.channels` (dodatak) mora biti u planu staging instalacije. Manifest ostaje `0.1.0`.
  Istek licence zaustavlja povlačenje, i ručno osvežavanje (`403 licence_expired_refresh`); blokovi ostaju. Detalji: `docs/contracts/admin-panel.md`.
- **Izvoz tek sa javnim hubom i domenom.** Kanal mora da vidi link, a `hotel-hub-web` na NAS-u je samo na LAN-u. Redosled
  deploy-a kad izvoz stigne: prvo hub, pa instalacija (stari hub odbija poruku `ical.export` konačnim NACK-om).
- **Pi-hole** može da blokira domen kanala (vraća `0.0.0.0`); feed tada ima grešku `address_not_public`. Vlasnik dodaje
  domen na whitelist, ne menjamo DNS.
- **Migracija `0031`** prolazi pri prvom pokretanju API-ja posle deploy-a; `backup-db.sh` već radi pre toga.
  **Migracija `0032`** dodaje vrstu konflikta `rrule_ignored` (događaj sa `RRULE` koji ne razvijamo); isti postupak.
- **Neproveren deo:** nema stvarnog `.ics` vlasnika, fikstre su sintetičke, a uputstva po kanalima ostaju neproverena dok
  vlasnik ne potvrdi da opcija postoji u njegovom nalogu.

## Izveštaji

- **Šta radi:** `GET /reports/occupancy`, `/reports/revenue`, `/reports/tourist-tax` i `/reports/daily` (opseg `from`–`to`,
  najviše 366 dana, `granularity=day|month`); isti metodi daju CSV sa `format=csv`, posebne rute za CSV nema. Stranica
  `izvestaji` u recepciji. Samo čita: nema tabele, migracije ni modula u manifestu. Plan: `docs/superpowers/plans/2026-12-23-izvestaji.md`.
- **Uloge:** popunjenost, noćenja i dnevni izveštaj vide `owner`, `manager` i `receptionist`; prihod samo `owner` i `manager`.
  Iznose (polja `*Minor`, kolona „Zaduženo“) dobijaju samo `owner` i `manager`: za recepciju ih servis ne gradi, ključ ne
  postoji u JSON-u, a kolone nema u CSV-u. `housekeeping` ne vidi nijedan izveštaj.
- **Licenca:** popunjenost je na `hotel.core`, ostalo na `hotel.folio`; akcije `report.occupancy`, `report.revenue` i
  `report.tax` su u `SAFE_MODE_ALLOWED` (samo čitanje, odluka vlasnika), pa pregled i CSV rade i posle isteka licence.
  Modul se i dalje proverava. Poseban modul `hotel.reports` ne postoji; pitanje je otvoreno do go-live.
- **Tačnost:** novac se čita po poslovnom datumu; ADR i RevPAR ne računaju otvoren dan (`throughDay`) ni no-show naknadu.
  Najavljeni boravak (`expected`) nije prodaja, a noći koje koristi vlasnik (`ownerUse`) nisu raspoložive. Boravišna taksa
  je „zaduženo“ (`chargedMinor`), ne naplaćeno, i do e-Turiste (1c) je nula osim onoga što je ručno uneto.

## Recepcija

- **Gde se vidi:** `/rezervacije` (dolasci, odlasci, kasni dolasci, gosti u kući, pretraga; API `GET /front-desk/board`).
  Promena datuma i premeštanje su na stranici rezervacije; u kalendaru se dodeljen boravak prevlači na jedinicu istog tipa.
- **Migracije:** `0035` (`stay_unit_move`), `0036` (kartični link `link_voided`), `0037`–`0038` (MCP ključevi), `0039` (polja gosta za e-Turistu).
- **Nema još:** e-Turista rute i ekrani (`/eturista/*`); čekaju odgovore vlasnika (`docs/plans/eturista-uvodjenje.md`). Ugovor: `docs/contracts/reception.md`.

## Portovi

Novi servis dobija sledeći slobodan port iz opsega `4200–4299` i upisuje se u tabelu, `.env.example` i
compose. Infrastrukturni portovi su vezani na `127.0.0.1` NAS-a; sa računara se dolazi SSH tunelom.
Staging `hotel-api` (`4200:4200`) i `hotel-web` (`4201:3000` u kontejneru) slušaju na svim adresama NAS-a, kao i
`hotel-hub-api` (`4210:4210`) i `hotel-hub-web` (`4211:3000`). Kontejneri huba su `hotel-hub-api-claude` i
`hotel-hub-web-claude`; `infrastructure/hub-vps/Caddyfile` je primer za VPS i u njemu su imena servisa samo zamena.
`hotel-env.sh` dopisuje `HUB_WEB_INTERNAL_URL=http://hotel-hub-web-claude:3000` kad nedostaje (samo dodaje).

| Servis | Port na NAS-u |
|---|---|
| `hotel-api` | 4200 |
| `hotel-web` (recepcija) | 4201 |
| `hotel-hub` API | 4210 |
| `hotel-hub` web (sajtovi, booking engine, guest portal) | 4211 |
| `hotel-device-agent` | 4220 |
| Adminer (`tools` profil) | 4280 |
| PostgreSQL instalacije (`hotel-postgres-claude`) | 5442 |
| PostgreSQL huba (`hotel-hub-postgres-claude`) | 5443 |
| Redis (`hotel-redis-claude`) | 6390 |

Zauzeto na NAS-u (provereno 2026-10-26), ne koristiti: `3003`, `3100`, `3306`, `4100`, `4873`,
`5000`, `5001`, `5432`, `5433`, `6379`, `8000`, `8417`, `9000`, `13000`, `13001`, `13005`, `13006`,
`13100`, `18081`, `18082`, `21115–21119`. U POS compose fajlu za lokalni razvoj su još `3000–3002`,
`8080–8085`, `9090`, `9093`, `9100`, `9121`, `9187`. Pre dodele novog porta proveri NAS:
`ss -tln` ili `docker ps --format '{{.Ports}}'`.

## Imena

Redis ključevi i BullMQ redovi imaju prefiks `hotel:`.

## `platform-kit`

Hotel koristi objavljene verzije `@platform/*` paketa sa Verdaccia (`http://192.168.1.199:4873`), commitovane kao
tarball u `vendor/platform/` (`npm pack @platform/<ime>@<verzija> --registry http://192.168.1.199:4873
--pack-destination vendor/platform`, pa `file:` putanja u `apps/hotel-api/package.json` i lockfile).
Izmena u `D:\Claude\Platform Kit` je zaseban, unazad kompatibilan zadatak sa novom verzijom, samo uz
odobrenje korisnika, jer od istih paketa zavise POS i Admin Panel.
