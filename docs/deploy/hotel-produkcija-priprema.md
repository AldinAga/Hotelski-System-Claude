# Hotel u produkciji: priprema za chat 13

Dokument za vlasnika infrastrukture NAS-a (chat 13). Sadrži ono što hotel traži, šta kod danas radi i
pitanja na koja treba odgovor pre prvog produkcionog deploy-a. Ništa ovde nije pokrenuto; sve je čitanje koda i
dokumenata na `master` (22.12.2026). Šta nisam mogao da potvrdim, piše "nije provereno".

Adresa NAS-a se u ovom repou piše `<NAS>`. Vrednosti tajni se nikad ne upisuju u repo ni u chat.

Povezani dokumenti: `docs/produkcija-licenca.md` (guard hotel-api-ja), `docs/produkcija-hub.md` (guard huba),
`docs/go-live-prvi-hotel.md` (šta čeka vlasnika), `infrastructure/hosted/README.md` (VPS varijanta, jedan stek po klijentu).

## 1. Servisi za produkciju

Compose: `infrastructure/docker/docker-compose.yml`, projekat `claude-hotel`, uz produkcionu dopunu
`docker-compose.production.yml` kao drugi `-f` fajl. Svi servisi su u mreži `hotel-network-claude`.

| Servis | Kontejner | Port | Zavisi od | Health |
|---|---|---|---|---|
| hotel-api | `hotel-api-claude` | 4200 | postgres (healthy), Centralni Admin (https) | `GET /health`, 200; 503 kad baza ne odgovara ili start odbijen |
| hotel-web (recepcija) | `hotel-web-claude` | 4201 (3000 u kontejneru) | hotel-api (healthy) | `GET /`, status ispod 500 |
| hub-api | `hotel-hub-api-claude` | 4210 | hub-postgres (healthy), Centralni Admin | `GET /health`; 200 samo uz `{"status":"ok"}` |
| hub-web (sajtovi, booking, portal) | `hotel-hub-web-claude` | 4211 (3000 u kontejneru) | hub-api (healthy) | `GET /`, status ispod 500 |
| postgres instalacije | `hotel-postgres-claude` | 5442, samo `127.0.0.1` | nema | `pg_isready` |
| postgres huba | `hotel-hub-postgres-claude` | 5443, samo `127.0.0.1` | nema | `pg_isready` |
| redis | `hotel-redis-claude` | 6390, samo `127.0.0.1` | nema | `redis-cli ping` |
| adminer (profil `tools`) | `hotel-adminer-claude` | 4280, samo `127.0.0.1` | postgres | nema; ne diže se u produkciji |

Volume-i: `hotel-postgres-data-claude`, `hotel-hub-postgres-data-claude`, `hotel-redis-data-claude`,
`hotel-media-claude` (galerija hotel-api-ja), `hotel-hub-media-claude` (slike sajtova). Svi nose podatke i
nikad se ne brišu pri deploy-u.

Šta sam primetio u compose-u:

- hotel-api u compose-u ne dobija `REDIS_URL`. Nisam proverio da li ga kod uopšte čita. Ako ne, Redis u produkciji
  nema šta da radi (hosted stek ga nema). Pitanje 12.
- Hub zove `hotel-hub-web` na `HUB_WEB_INTERNAL_URL` (`http://hotel-hub-web-claude:3000`) da obriše keš sajta.
  Ta ruta (`/internal/*`) ne sme izaći na internet (primer: `infrastructure/hub-vps/Caddyfile`).
- Portove api, web, hub-api i hub-web veže `docker-compose.yml` na `${HOTEL_BIND_ADDR:-0.0.0.0}`. Staging bez promenljive
  ostaje na svim adresama NAS-a, kao pre. Produkcija postavlja `HOTEL_BIND_ADDR=127.0.0.1` u env fajlu: dopuna je traži
  (`:?`, compose staje bez nje), guard api-ja i huba odbija drugu vrednost, a `web` i `hub-web` (bez guard-a) pri startu
  odbijaju drugu vrednost i ostaju `Up (unhealthy)`. Adresa mora biti `127.0.0.1`, nikad `0.0.0.0` ni LAN adresa, i za
  `up --no-deps web` važi isto. Pitanje 3.
- Pokretanje je uvek sa oba fajla:
  `docker compose -f docker-compose.yml -f docker-compose.production.yml --env-file <env> up -d --no-deps --wait api web hub-api hub-web`.
  Bez dopune oba servisa rade kao staging i preskaču sve provere.
- Redosled ažuriranja: prvo hub (`hub-api`, `hub-web`), pa tek onda hotel (`api`, `web`). Hotel šalje hubu poruku
  `card_link.cancel` (razlozi `stay_dates_changed`, `reservation_cancelled`, `no_show`); stari hub je ne poznaje i
  odbija je sa `invalid_message`. Odbijena poruka je konačna: vidi se u izlaznom sandučetu, ostali tokovi se ne
  blokiraju, ali link ostaje otvoren na starom hubu do isteka roka, pa gost može da plati stari iznos (uplata se
  proknjiži sa oznakom `link_voided`).

## 2. Env šabloni po servisu (bez tajni)

Jedan env fajl na NAS-u (staging: `/volume1/ci/hotel/hotel.env`, `600`). Compose svakom servisu prosleđuje samo
njegove ključeve, imenom. Produkcija treba svoj fajl; staging fajl se ne kopira (ima staging koren i adrese).

"Ko" znači ko vrednost pravi. "Gde" je mesto na kom živi.

### Zajedničko za bazu i Redis

| Ključ | Ko | Obavezno | Napomena |
|---|---|---|---|
| `HOTEL_POSTGRES_DB`, `HOTEL_POSTGRES_USER` | vlasnik | da | samo slova, cifre, `_`, `-` (ide u URL bez enkodiranja) |
| `HOTEL_POSTGRES_PASSWORD` | vlasnik, nasumična | da | compose ima podrazumevanu `hotel_dev` (vidi 4.2) |
| `HOTEL_HUB_POSTGRES_DB`, `_USER`, `_PASSWORD` | vlasnik | da | isto; podrazumevana `hotel_hub_dev` |
| `HOTEL_POSTGRES_PORT`, `HOTEL_HUB_POSTGRES_PORT`, `HOTEL_REDIS_PORT` | vlasnik | ne | 5442, 5443, 6390 |

### hotel-api

| Ključ | Ko | Obavezno | Napomena |
|---|---|---|---|
| `HOTEL_ENV` | dopuna compose-a | da | `production`; dopuna ga postavlja, ne env fajl |
| `DATABASE_URL` | vlasnik ili `hotel-env.sh` | da | `postgres://<korisnik>:<lozinka>@hotel-postgres-claude:5432/<baza>` |
| `HOTEL_SECRET_KEY` | vlasnik, jednom | da | 32 nasumična bajta, base64url; ne menja se posle aktivacije (šifruje privatni ključ instalacije u bazi) |
| `HOTEL_ROOT_KEYSET` | vlasnik | da | izlaz `GET https://admin.ald1n.com/v1/keys`, base64 u jednom redu; guard proverava ključeve |
| `CENTRAL_ADMIN_URL` | dopuna compose-a | da | prazno ili tačno `https://admin.ald1n.com`; svaka druga vrednost zaustavlja start |
| `CENTRAL_ADMIN_ALLOW_HTTP` | dopuna compose-a | ne | `false`; `true` zaustavlja start |
| `HOTEL_WEB_ORIGIN` | vlasnik | da | javni https origin recepcije (CSRF); lista sa zarezima, bez zvezdice; guard i produkciona dopuna compose-a ga zahtevaju |
| `HOTEL_API_PORT`, `HOTEL_MEDIA_DIR` | compose | ne | 4200, `/data/media` |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | vlasnik (Cloudflare) | ne | uključuje se tek kad su oba; `TURNSTILE_HOSTNAMES` opciono |
| `SMTP_HOST`, `_PORT`, `_SECURE`, `_USER`, `_PASSWORD`, `MAIL_FROM` | vlasnik | ne | bez `SMTP_HOST` ili `MAIL_FROM` potvrde se čuvaju, ali ne šalju |
| `HOTEL_CRASH_REPORTS`, `HOTEL_CRASH_SPOOL_DIR` | compose | ne | samo u hosted steku; u `claude-hotel` compose-u ih nema |

### hotel-web

| Ključ | Ko | Obavezno | Napomena |
|---|---|---|---|
| `HOTEL_API_URL` | build | da | upisuje se pri `next build` (`http://hotel-api-claude:4200`); ne menja se u radu |

Nema tajni. Promena adrese API-ja je nov build slike.

### hub-api

| Ključ | Ko | Obavezno | Napomena |
|---|---|---|---|
| `HUB_ENV` | dopuna compose-a | da | `production` |
| `HUB_DATABASE_URL` | vlasnik ili `hotel-env.sh` | da | baza huba; nikad `DATABASE_URL` |
| `HUB_INTERNAL_TOKEN` | vlasnik, jednom | da | 32 nasumična bajta, base64url; ista vrednost kod hub-web |
| `HUB_ROOT_KEYSET` | vlasnik | da | isti potpisan izlaz kao `HOTEL_ROOT_KEYSET` |
| `HUB_CENTRAL_ADMIN_TOKEN` | vlasnik, iz Admin Panela | da | `hosted_service` token proizvoda `hotel`; bez njega svaki tenant je bez modula |
| `HUB_CENTRAL_ADMIN_URL` | dopuna compose-a | da | izvodi se iz `CENTRAL_ADMIN_URL` |
| `HUB_PAYMENT_PROVIDER`, `HUB_PAYMENT_MOCK_SECRET` | dopuna compose-a | ne | prazno; provajder `mock` se odbija |
| `HUB_PUBLIC_URL`, `HUB_PUBLIC_HOST` | vlasnik | da | javni origin i host huba; `.env.example` nosi LAN vrednosti |
| `HUB_WEB_INTERNAL_URL` | `hotel-env.sh` ili vlasnik | preporučeno | `http://hotel-hub-web-claude:3000`; bez nje keš sajta ističe za 60 s |
| `HUB_TRUSTED_PROXY` | vlasnik | da, uz proksi | adrese proksija; bez njih svi gosti dele jedan rate limit |
| `HUB_WEB_ORIGIN` | vlasnik | da | javni https origin huba (CSRF); isto pravilo kao `HOTEL_WEB_ORIGIN` |
| `HUB_TURNSTILE_SITE_KEY`, `_SECRET_KEY` | vlasnik | ne | uključuje se tek kad su oba |
| `HUB_SMTP_*`, `HUB_MAIL_FROM` | vlasnik | ne | mejl "Zahtev je primljen" gostu |
| `HOTEL_HUB_API_PORT`, `HUB_MEDIA_DIR` | compose | ne | 4210, `/data/media` |

### hub-web

| Ključ | Ko | Obavezno | Napomena |
|---|---|---|---|
| `HUB_API_URL` | build | da | upisuje se pri `next build` (`http://hotel-hub-api-claude:4210`) |
| `HUB_INTERNAL_TOKEN` | isti kao hub-api | da | bez njega hub-web ne dobija nijedan sajt |
| `HUB_ENV` | dopuna compose-a | ne | danas se ne čita |

Pravilo `hotel-env.sh` (samo staging): dopisuje ključeve koji nedostaju, nikad ne prepisuje postojeće, ne ispisuje
vrednosti. `HOTEL_ROOT_KEYSET` skida sa staging Admin Panela, pa se za produkciju ta skripta ne pokreće. Produkcioni
koren dolazi od vlasnika i mora biti i u `PRODUCTION_ROOT_PUBLIC_KEYS` u kodu (od 2026-12-26 nosi jedini produkcioni koren; posle rotacije
dopuniti listu, `docs/go-live-prvi-hotel.md`, odeljak 3).

## 3. Backup

### 3.1 Šta hotel radi danas

`infrastructure/nas/backup-db.sh <sha>` pokreće `deploy.sh`, posle provere baza, a pre oznake `:staging`.

- `pg_dump --clean --if-exists` kroz `docker exec` u `hotel-postgres-claude` (nikad `docker run`, kontejner se ne gasi),
  gzip, u `/volume1/ci/hotel/backup/<sha>.sql.gz`. Direktorijum `700`, fajl `600`.
- Prazan, prekinut ili neuspeo dump zaustavlja deploy (provera zaglavlja i završne linije dump-a).
- Ime je SHA nove slike, a sadržaj je stanje pre njenog prvog starta. Ponovni deploy istog SHA ne prepisuje kopiju.
- Čuvaju se 3 najnovije. Prvi deploy (bez kontejnera baze) korak preskače.
- Povratak je ručan, opisan u `CLAUDE.md`: povratak oznake slike, pa `gunzip | psql`.

Šta ne radi:

- Samo baza instalacije. Baza huba (`hotel-hub-postgres-claude`) nema kopiju, iako ga `docs/produkcija-licenca.md`,
  go-live stavka 5, traži za obe baze.
- Nema rasporeda. Kopija nastaje samo pri deploy-u, ne svake noći.
- Nema kopije van NAS-a, nema šifrovanja, nema probnog restore-a, nema alarma.
- Volume-i `hotel-media-claude` i `hotel-hub-media-claude` nisu pokriveni. Slike galerije i sajtova se gube sa diskom.
- Produkcija `deploy.sh` ne koristi (staging proverava GitHub run i radi `git archive`), pa u produkciji nema ni te kopije.

### 3.2 Predlog po uzoru na Admin Panel (#84)

Admin Panel ima backup u `infra/production/backup` (grana `infra-backup-encrypted`, pročitano bez izmena). Nije
pokretan na pravom serveru, i ta skripta to sama kaže. Uzimam obrazac, ne kod.

| Šta | Admin Panel | Predlog za hotel |
|---|---|---|
| Alat | `pg_dump -Fc`, šifrovanje `age` javnim ključem | isto; `-Fc` umesto čistog SQL-a, da `pg_restore -l` može da proveri sadržaj |
| Ključ | NAS drži samo javni primalac, privatni je kod vlasnika | isto, poseban par za hotel |
| Šta se čuva | baza + potpisni ključevi (drugi par ključeva) | baza instalacije, baza huba, oba media volume-a; `HOTEL_SECRET_KEY` posebno, u menadžeru lozinki |
| Raspored | DSM Task Scheduler, svaki dan 02:30 | isto, ali 03:15, da se ne preklopi sa Admin Panelom |
| Retencija | 14 dnevnih i 8 nedeljnih, lokalno i na Drive-u; najnovija se nikad ne briše | isto |
| Van NAS-a | rclone na Google Drive, provera `rclone check` pre brisanja | isto |
| Provera | provera čitljivosti pre šifrovanja (`pg_restore -l`), sha256 uz svaku kopiju | isto |
| Restore test | mesečno i posle rotacije ključa; privremena baza `<baza>_restoretest`, privatni ključ kroz stdin | isto, za obe baze; prolazi tek kad `schema_migrations` ima redova i `reservation` i `folio_document` nisu prazni (ime tabele nije provereno) |
| Alarm | `BACKUP FAILED` u log i Telegram | isto; hub `/health` alarm (Telegram) u ovom repou ne postoji |

Posebno za hotel:

- `HOTEL_SECRET_KEY` šifruje privatni ključ instalacije u bazi. Kopija baze bez njega je neupotrebljiva za aktivaciju
  (nije provereno da li bi se tada tražila nova aktivacija). Vlasnik ga drži u menadžeru lozinki, odvojeno od kopija.
- Migracije i prvo zatvaranje poslovnog dana ne mogu se poništiti drugačije nego iz kopije. Zato i dalje treba kopija
  pred svaku novu sliku (kao `backup-db.sh` danas), pored noćne.
- Backup mora ići kroz `docker exec` u postojeći kontejner. Kontejner se ne gasi (mejl Container Managera).
- Restore se nikad ne radi preko žive baze bez zaustavljanja `api` i `hub-api`. Isti postupak kao Admin Panel: nova
  baza, provera redova, preimenovanje, stara ostaje dok se ne potvrdi rad.

Posle vraćanja stare baze Admin Panela hotel dobija `seq_out_of_range` na heartbeat-u; popravka je u
`docs/produkcija-licenca.md`.

## 4. Bezbednost pri startu

### 4.1 Šta guard danas radi

`HOTEL_ENV` i `HUB_ENV` su obavezni. Sa `production` start se odbija (kontejner ostaje `Up (unhealthy)`, `/health` 503,
razlog u `docker logs`, bez vrednosti tajni) kad:

- `CENTRAL_ADMIN_URL` nije tačno `https://admin.ald1n.com`, ili je `CENTRAL_ADMIN_ALLOW_HTTP=true`;
- `HOTEL_ROOT_KEYSET` / `HUB_ROOT_KEYSET` nedostaje, nije ispravan ili nosi ključ koji nije u `PRODUCTION_ROOT_PUBLIC_KEYS`;
- `HOTEL_SECRET_KEY`, `HUB_CENTRAL_ADMIN_TOKEN` ili `HUB_INTERNAL_TOKEN` nedostaje;
- `HUB_PAYMENT_PROVIDER` nije prazan;
- `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `HUB_TURNSTILE_SITE_KEY` ili `HUB_TURNSTILE_SECRET_KEY` je Cloudflare test ključ (počinje sa `1x`, `2x` ili `3x` i nulama);
- `HOTEL_SMOKE_PASSWORD` je postavljen u okruženju hotel-api-ja;
- `DATABASE_URL` ili `HUB_DATABASE_URL` nosi lozinku koja se završava na `_dev` (`hotel_dev`, `hotel_hub_dev`);
- `DATABASE_URL` ili `HUB_DATABASE_URL` pokazuje na lokalnu adresu (`localhost`, `*.localhost`, `127.x.x.x`, `[::1]`, `0.0.0.0`) ili na test bazu
  (ime sadrži reč `test`, npr. `hotel_test_3`, ili počinje CI prefiksom `gh<run>_<pokušaj>_`). Produkcija i hosted koriste ime servisa
  (`hotel-postgres-claude`, `hotel-hub-postgres-claude`, `postgres`), pa legitimna konfiguracija prolazi. URL koji se ne može pročitati
  guard u produkciji odbija („nije moguće proveriti adresu baze"). Odbija se i prazna adresa (`postgres:///baza`, `?host=`: driver bi uzeo `PGHOST`
  ili lokalnu), a adresa se računa kao u driveru: poslednji `?host=` pobeđuje adresu iz URL-a (`?host=127.0.0.1`, direktorijum soketa). Parametri
  `hostaddr`, `service`, `dbname` i `database` menjaju cilj ili bazu pa se odbijaju. Poruka nikad ne sadrži ni deo URL-a;
- `HOTEL_WEB_ORIGIN` / `HUB_WEB_ORIGIN` je prazan, ima `http`, zvezdicu, putanju ili nije lista origin-a (isto pravilo kao CSRF u `http.ts`, uz obavezan https).

Tajne i tokeni: `HOTEL_SECRET_KEY` mora biti kanonski base64url od tačno 32 bajta (isto pravilo kao `SecretBox.fromEnv`) i ne sme biti
ponovljen znak ni konstantni bajtovi. `HUB_INTERNAL_TOKEN` (i `HOTEL_SECRET_KEY`) ne sme biti ponovljen znak ni poznata probna vrednost:
cela reč (`changeme`, `secret`, `password`, `test`, `dev`, `your`, `here`, `insert`, `token`...) u vrednosti od najviše 4 reči razdvojenih
`-`, `_` ili razmakom, ili `change-me`, `replace-me`, `placeholder` bilo gde. `HUB_INTERNAL_TOKEN` ima najmanje 24 znaka (preporuka 32 nasumična
bajta). Nasumičan base64url token retko ima cele reči između crtica (verovatnoća oko 1e-6 po tokenu; test proverava 1000 tokena).
`HUB_CENTRAL_ADMIN_TOKEN` mora biti oblika servisnog tokena Admin Panela, `pk_` i još 43 znaka base64url (regex je kopiran iz
`service-token.guard.ts` Admin Panela, ne uvozi se), a deo posle `pk_` ne sme biti ponovljen znak.
`HUB_PAYMENT_MOCK_SECRET` mora biti prazan. Poruke imenuju promenljivu, nikad vrednost.

Šta nije pokriveno i zašto:
- `HOTEL_PUBLISHER_TOKEN` i `REDIS_URL` servisi ne čitaju (koristi ih samo skripta `publish-manifest.mjs`), pa ih guard ne gleda.
- Koren poverenja: guard već odbija svaki ključ van `PRODUCTION_ROOT_PUBLIC_KEYS` (api i hub); negativne kontrole su generisani
  staging i test koren u `production-guard.spec.ts`. Koren iz `fake-central-admin` nije posebno nabrojan; važi isto pravilo.
- `hotel-web` i `hub-web` (Next) nemaju guard. Adrese API-ja upisuju se pri `next build` (`HOTEL_API_URL`, `HUB_API_URL`, Docker mreža),
  pa se u toku rada ne mogu proveriti; test nad `docker-compose.yml` i `Dockerfile` drži da ostanu na imenima Docker mreže.
  Pokretanje web-a sa pogrešnom adresom portova brani `HOTEL_BIND_ADDR` iz dopune.
- Hosted stack (`infrastructure/hosted`) već nema dev podrazumevanih vrednosti (`:?` za sve tajne); `hosted-compose.test.mjs` to drži.

Kad je `HUB_PUBLIC_URL` zadat, `HUB_WEB_ORIGIN` mora sadržati njegov origin (porede se parsirani origin-i, ne stringovi); inače portal gosta dobija 403 pri prijavi dolaska. Poruka imenuje obe promenljive.

Session kolačić hotel-api-ja je u produkciji uvek `Secure` (`HOTEL_ENV=production`), bez obzira na `X-Forwarded-Proto`.

`docker-compose.production.yml` dodatno zaustavlja compose kad `HOTEL_POSTGRES_PASSWORD`, `HOTEL_HUB_POSTGRES_PASSWORD`, `HOTEL_WEB_ORIGIN` ili `HUB_WEB_ORIGIN`
nedostaje (bez podrazumevanih vrednosti), i staje kad nedostaje `HOTEL_BIND_ADDR`. Osnovni `docker-compose.yml` veže portove api, web, hub-api i hub-web na `${HOTEL_BIND_ADDR:-0.0.0.0}` (staging bez promenljive: isto mapiranje kao pre); produkcija postavlja `HOTEL_BIND_ADDR=127.0.0.1`, a guard odbija svaku drugu vrednost. Ne koristi se `!override`, jer NAS ima Docker Compose 2.20.1, koji liste portova iz drugog fajla dodaje umesto da ih zameni. Poruke imenuju promenljivu, nikad vrednost.

Fajlovi: `apps/hotel-api/src/production-guard.ts`, `apps/hotel-hub/src/production-guard.ts`.

### 4.2 Šta guard ne hvata (nalazi iz čitanja koda)

Redovi "Podrazumevane lozinke baza" i "Cloudflare test ključevi" su zatvoreni u 4.1 (guard i produkciona dopuna compose-a).
Ostaje otvoreno: demo oznaka u bazi, Turnstile isključen, `TRUSTED_PROXIES`, Adminer. Obavezan Turnstile i `TRUSTED_PROXIES` su opisani ispod, bez implementacije.

**Obavezan Turnstile (nije implementirano).** Bez ključeva prijava nema captcha, a smoke skripte rade samo tada. Od vlasnika treba par pravih Cloudflare ključeva za hostname recepcije (za hub `HUB_TURNSTILE_*`). Uključuje se dopisivanjem oba ključa u env fajl i ponovnim podizanjem `api`. Guard bi mogao da zahteva oba ključa u produkciji tek posle te odluke (pitanje 8); do tada ostaje opcioni.

**`TRUSTED_PROXIES` (nije implementirano).** Danas je konstanta u `apps/hotel-api/src/http.ts` (`loopback, linklocal, uniquelocal`), pa API veruje `X-Forwarded-For` i `X-Forwarded-Proto` sa svake privatne adrese. Portovi produkcije su na `127.0.0.1`, pa to ostaje rizik samo ako se port ikad otvori ili ako na istom hostu radi tuđ proces. Od vlasnika treba tačna lista adresa proksija (kao `HUB_TRUSTED_PROXY` kod huba); tada bi `TRUSTED_PROXIES` postao env promenljiva koju guard zahteva neprazno u produkciji.

| Rizik | Stanje u kodu | Predlog |
|---|---|---|
| Demo podaci | Nema seed-a pri startu. Demo podatke piše skripta preko API-ja, `scripts/staging-demo-seed.mjs`, i ostavlja prave redove (izmišljeni gosti, tip i cenovnik `SMOKE`). Skripte `smoke-1a`, `smoke-1b`, `smoke-3` ostavljaju gosta "Smoke Test 1b" i jedinice S-1, S-2. U `apps/*/src` pogodaka za seed nema, samo u testovima. | Dve zaštite. (a) Skripte odbijaju metu koja nije staging: čitaju `GET /health` ili `/licence` i staju ako odgovor kaže `production` (zahteva polje u odgovoru, nije provereno da ga ima). (b) Provera pri startu, posle migracija: kad je `HOTEL_ENV=production` i baza ima red sa oznakom demo/smoke, start se odbija. Oznaka danas ne postoji, pa traži malu migraciju i izmenu skripti da je upisuju. |
| `LEGACY_PIN` | Pretraga cele repo stabla daje 0 pogodaka za `LEGACY_PIN` (pominje se samo reč "legacy" u testovima licence). To je pojam iz POS-a, ne iz hotela. Prijava hotela ide lozinkom + TOTP. | Nije potrebna provera u hotelu. Ako chat 13 misli na nešto drugo, treba tačno ime promenljive. |
| Podrazumevane lozinke baza | `docker-compose.yml`: `${HOTEL_POSTGRES_PASSWORD:-hotel_dev}`, `${HOTEL_HUB_POSTGRES_PASSWORD:-hotel_hub_dev}`. Produkcioni env bez tih ključeva tiho koristi razvojnu lozinku. | U `docker-compose.production.yml` zameniti sa `${...:?postavite}` za oba. Mala izmena, jedan test kao `production-compose.spec.ts`. |
| Cloudflare test ključevi | `.env.example` navodi `1x00000000000000000000AA` i secret koji uvek prolazi. U produkciji bi isključili stvarnu zaštitu prijave. | Guard odbija `TURNSTILE_SITE_KEY` koji počinje sa `1x`, `2x` ili `3x` (Cloudflare-ovi test ključevi). Isto za `HUB_TURNSTILE_SITE_KEY`. |
| Turnstile isključen | Dok nema oba ključa, prijava nema captcha. Smoke skripte rade samo tada. | Odluka vlasnika (pitanje 8). U produkciji uključiti; smoke skripte se ne pokreću. |
| `HOTEL_WEB_ORIGIN` prazan | Zatvoreno: guard u produkciji zahteva https origin-e (4.1). | Postaviti javni origin recepcije. |
| `TRUSTED_PROXIES` | Konstanta u `apps/hotel-api/src/http.ts`: `loopback, linklocal, uniquelocal`. Nije env promenljiva. Veruje `X-Forwarded-For` i `X-Forwarded-Proto` sa svake privatne adrese. Port 4200 sluša na svim adresama NAS-a, pa svaki LAN klijent može da pošalje lažan `X-Forwarded-For` (`docs/contracts/turnstile.md`). | Ne pustiti 4200 na LAN u produkciji: vezati na `127.0.0.1` ili samo na mrežu proksija. Hub: `HUB_TRUSTED_PROXY` navodi tačne adrese. |
| Secure kolačić | Zatvoreno: u produkciji je kolačić uvek `Secure` (`cookieOptions` u `auth.controller.ts`). | Proksi i dalje treba da radi preko HTTPS-a. |
| Adminer | Profil `tools`, samo `127.0.0.1`. | U produkciji se ne uključuje. |

Predlog za mesto provere: nova funkcija u istom `production-guard.ts` (hotel-api i hub), isti obrazac `problems.push`,
isti test stil (`production-guard.spec.ts`). Lozinke baza i test ključevi su provere koje zavise samo od env-a, pa
ulaze u guard bez migracije. Demo oznaka traži bazu, pa ide posle migracija, u `main.ts`, ne u guard pre Nest-a.

## 5. Otvorena pitanja za chat 13

Svako pitanje ima podrazumevani predlog; odgovor "da, kako piše" je dovoljan.

1. Javni domen i TLS. Booking, guest portal i iCal izvoz čekaju javni domen huba. Predlog: dva imena, `recepcija.<domen>`
   (samo za osoblje) i `hub.<domen>`; sertifikat preko Cloudflare-a ili Let's Encrypt-a na proksiju. Ko drži DNS?
2. Reverse proxy. Porti 80 i 443 na Synology-ju pripadaju DSM-u. Predlog: Synology Reverse Proxy ili Caddy kao novi
   kontejner `hotel-proxy-claude` u projektu `claude-hotel`, na portu iz opsega 4200-4299. Primer za VPS je
   `infrastructure/hub-vps/Caddyfile` (on-demand TLS za domene hotela; `/internal/*` vraća 404).
3. Mreže i portovi. Predlog: u produkciji `api`, `web`, `hub-api`, `hub-web` vezani na `127.0.0.1` ili samo na mrežu
   proksija; van NAS-a vidljiv samo proksi. Baze i Redis ostaju na `127.0.0.1`.
4. Gde radi produkcija: NAS ili VPS? `infrastructure/hosted` je stek po klijentu na VPS-u, a `claude-hotel` je jedan stek
   na NAS-u. Predlog: prvi hotel na NAS-u u projektu `claude-hotel`, hosted stek tek za klijente van lokalne mreže.
5. Staging i produkcija na istom NAS-u. Predlog: produkcija je zasebni Docker projekat `claude-hotel-prod` sa
   `hotel-*-prod` kontejnerima, volume-ima i mrežom, i drugim portovima (npr. 4300-4399), da ne pomeša staging bazu.
   Nije proverena zauzetost tog opsega. Potrebna je odluka o novom prefiksu, jer `CLAUDE.md` danas dozvoljava samo
   `claude-hotel` i `claude-hotel-ci`.
6. Ko pokreće deploy. Predlog: vlasnik, ručno, sa računara kroz SSH, sa tačnim SHA koji je prošao CI. Hotel ne pokreće
   produkciju sam. Treba skripta `infrastructure/nas/deploy-production.sh` (nije napisana): isti koraci kao `deploy.sh`,
   ali sa produkcionom dopunom, bez `hotel-env.sh`, uz obaveznu kopiju obe baze.
7. Rollback. Predlog: slika po SHA (zadržati 3 poslednje), povratak oznake `:production` na prethodni SHA, pa
   `up -d --no-deps api web hub-api hub-web`. Ako je migracija prošla: vraćanje baze iz kopije pre te slike (jedini put).
   Odluka: ko sme da vrati bazu i uz koju potvrdu.
8. Turnstile u produkciji. Predlog: uključen na prijavi recepcije i na javnom zahtevu huba, sa pravim ključevima za
   domen. Ko pravi Cloudflare widget?
9. SMTP. Bez njega potvrde rezervacija se ne šalju. Predlog: poseban nalog sa jednim pošiljaocem (`MAIL_FROM` i
   `HUB_MAIL_FROM`), SPF i DKIM na domenu pošiljaoca. Koji provajder?
10. Backup. Predlog iz odeljka 3.2: age + rclone na Drive, 14 dnevnih i 8 nedeljnih, mesečni restore test. Ko drži
    privatni ključ, i da li dva primaoca (vlasnik i rezerva)?
11. Nadzor. Predlog: spoljna provera `/health` oba API-ja svake minute (hub vraća 503 kad licenca nije proverena), alarm
    na Telegram. Hotel nema nijednu takvu proveru danas. Gde živi i ko prima alarm?
12. Redis. Da li ga produkcija treba? hotel-api u compose-u ne dobija `REDIS_URL`; nije provereno da li ga kod čita.
    Predlog: pre odluke proveriti kod; ako ne čita, ne podizati ga u produkciji.
13. Produkcioni koren ključeva. ZATVORENO 2026-12-26: lista `PRODUCTION_ROOT_PUBLIC_KEYS` nosi koren koji je vlasnik rotirao
    24.12. i potvrdio u Admin UI. Svaka nova rotacija traži commit i novu sliku.
14. Tokeni. `HUB_CENTRAL_ADMIN_TOKEN` izdaje se u Admin Panelu (zahtev za hotel ide kroz `docs/contracts/admin-panel.md`).
    Rotacija: predlog jednom godišnje i posle svakog odlaska osobe sa pristupom.
15. Licenca prvog hotela. Plan mora imati limite `rooms` i `users` i module koje hotel koristi (`hotel.housekeeping`,
    `hotel.maintenance`, `hotel.b2b`, `hotel.pos_link`, `hotel.folio`, `hotel.channels`). Ko pravi plan i aktivacioni kod?
16. Port 4201 na NAS-u. Staging recepcija radi na 4202 jer Docker daemon odbija bind na 4201 (`CLAUDE.md`). Produkcija
    ne sme na isti problem. Predlog: restart Container Managera u dogovoreno vreme pre produkcionog deploy-a. Kada?

## 6. Šta hotel ne sme da dirne na NAS-u

Prepis pravila iz `CLAUDE.md`; važe i za produkciju.

- Samo hotelski Docker projekti (`claude-hotel`, `claude-hotel-ci`, i `claude-hotel-prod` kad ga chat 13 odobri).
  Imena kontejnera, volume-a i mreža su `hotel-*-claude`.
- Nikad `stop`, `restart`, `rm`, `down`, `docker volume rm`, `docker network rm` ni `docker system/volume/image prune`
  nad bilo čim što nije hotelsko.
- Tuđe na NAS-u: `claude-pos`, `claude-pos-ci`, `pos-nas-dev`, `claude-staging`, `claude-ci`, `claude-gh-runner`,
  `rustdesk-server`, `isponsorblocktv`, `portainer`, kao i `admin-api-claude`, `admin-web-claude`,
  `admin-worker-claude` i njihove baze (`postgres-claude`, `postgres-test-claude`).
- Projekat `hotelski_system` nije hotel: to je zajednički Verdaccio registar (`platform-verdaccio`, `:4873`).
- Nijedan kontejner ne sme sam da se ugasi (Synology šalje mejl za svaki stop, i sa `--rm`). Jednokratni poslovi idu kroz
  `docker exec` u dugotrajan hotelski kontejner, nikad kroz `docker run`.
- Hotel ne čita bazu Admin Panela ni POS-a. Sa Admin Panelom priča samo preko javnog ugovora (`@platform/licensing`,
  `/v1/licenses/check`, heartbeat); sa POS-om samo preko `hotel.pos_link`.
- Zauzeti portovi, ne koristiti: `3003`, `3100`, `3306`, `4100`, `4873`, `5000`, `5001`, `5432`, `5433`, `6379`, `8000`,
  `8417`, `9000`, `13000`, `13001`, `13005`, `13006`, `13100`, `18081`, `18082`, `21115-21119`. Proveriti na NAS-u
  (`ss -tln`) pre dodele novog.
- Produkciona kopija baze ide u poseban direktorijum sa `700`; lozinke i ključevi se ne ispisuju i ne kopiraju u repo.
