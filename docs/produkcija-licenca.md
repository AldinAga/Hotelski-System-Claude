# Licenca u produkciji

Produkcioni hotel-api razgovara sa Centralnim Adminom na `https://admin.ald1n.com` i veruje samo
produkcionom korenu ključeva. Staging (`http://<NAS>:4100` i njegov koren) ostaje kakav je.

## `HOTEL_ENV` je obavezan

hotel-api startuje samo sa `HOTEL_ENV` tačno jednim od `production`, `staging`, `development`
(razmaci oko vrednosti se odsecaju, velika slova se ne prihvataju). Nepostavljen, prazan ili drugačiji
`HOTEL_ENV` odbija start, da zaboravljena promenljiva ne pusti produkciju bez provere. `NODE_ENV` ništa
ne bira, jer i staging kontejneri imaju `NODE_ENV=production`.

- `staging` i `development`: bez dodatnih provera. Staging compose (`docker-compose.yml`) ga postavlja
  izričito; lokalni razvoj ga zadaje u okruženju (`.env.example`: `HOTEL_ENV=development`; hotel-api ne
  čita `.env` sam). Testovi koji pokreću `dist/main.js` (`test/boot.e2e-spec.ts`) postavljaju
  `development`, osim slučajeva koji proveravaju samu promenljivu.
- `production`: provere ispod.

Slika je ista za staging i produkciju: Dockerfile ne upisuje ni URL ni koren. Produkcija se bira pri
pokretanju, produkcionom dopunom compose fajla, koja menja `HOTEL_ENV` u `production`:

```
docker compose -f infrastructure/docker/docker-compose.yml \
  -f infrastructure/docker/docker-compose.production.yml --env-file <env fajl> up -d ...
```

Dopuna postavlja `HOTEL_ENV=production`, `CENTRAL_ADMIN_URL=${CENTRAL_ADMIN_URL:-https://admin.ald1n.com}` i
`CENTRAL_ADMIN_ALLOW_HTTP=false` za servis `api`. `HOTEL_ROOT_KEYSET` i `HOTEL_SECRET_KEY` dolaze iz
env fajla. Bez dopune servis `api` je staging, bez obzira na env fajl.

**Adresa Centralnog Admina.** U produkciji postoji jedna promenljiva, `CENTRAL_ADMIN_URL`, i hotel-api
(`CENTRAL_ADMIN_URL`) i hub (`HUB_CENTRAL_ADMIN_URL`) je izvode iz nje u istoj dopuni, a isto radi
`infrastructure/hosted`. Ta promenljiva **ne menja produkcionu adresu bez builda**: oba guard-a prihvataju samo
konstantu `PRODUCTION_CENTRAL_ADMIN_URL` (`https://admin.ald1n.com`), pa svaka druga vrednost u env fajlu zaustavlja
start (`/health` 503), ne preusmerava ga. Staging adresa u produkcionom env fajlu (npr. prepisan `.env.example`) zato
ostaje prazna ili nepostavljena.

Promena produkcione adrese je izmena koda i nova slika, na ovim mestima:

1. `packages/hub-protocol/src/production-root.ts`: konstanta `PRODUCTION_CENTRAL_ADMIN_URL` (jedina u kodu; oba
   `production-guard.ts` je uvoze, a host izvode iz nje).
2. Tri compose literala, podrazumevana vrednost `${CENTRAL_ADMIN_URL:-https://admin.ald1n.com}`:
   `infrastructure/docker/docker-compose.production.yml` (dva reda: `api` i `hub-api`) i
   `infrastructure/hosted/docker-compose.hosted.yml` (jedan red). Testovi (`production-compose.spec.ts`,
   `scripts/hosted-compose.test.mjs`) padaju dok se ne slažu sa konstantom.
3. Primer `infrastructure/hosted/hotel-hosted.env.example` (`CENTRAL_ADMIN_URL=` i komentar uz `/v1/keys`).
4. Novi build i nova slika za hotel-api i hub; tek ona prihvata novu adresu.

### Predlog (nije implementirano)

Vlasnik želi da se adresa podešava u jednom koraku, pri instalaciji, a ne u kodu: hub i hotel bi je čitali iz jednog
polja (env fajl instalacije), a guard bi umesto konstante prihvatao listu dozvoljenih hostova iz jednog konfig fajla
(npr. `infrastructure/production-hosts.json`, isporučen uz sliku ili montiran read-only).

- Fajlovi koje bi to menjalo: `packages/hub-protocol/src/production-root.ts` (čitanje liste umesto konstante),
  `apps/hotel-api/src/production-guard.ts` i `apps/hotel-hub/src/production-guard.ts` (poređenje sa listom, uz ista
  pravila za https, port, korisnika, putanju i upit), oba `production-guard.spec.ts`, `production-compose.spec.ts`,
  `scripts/hosted-compose.test.mjs`, oba compose fajla (bez podrazumevane adrese ili sa njom iz liste),
  `.env.example`, `hotel-hosted.env.example` i ovaj dokument.
- Rizik: guard je zaštita od staging adrese u produkciji. Lista koju menja ista osoba koja piše env fajl tu zaštitu
  slabi: greška u oba fajla pušta produkciju na staging ili tuđ centar, a hub i hotel tada veruju njegovim
  odgovorima, uz koren koji se ionako proverava (`PRODUCTION_ROOT_PUBLIC_KEYS`). Lista zato mora biti deo slike ili
  potpisana, ne u env fajlu.
- Pre implementacije traži odobrenje vlasnika (i odluku gde lista živi); ovaj odeljak je samo predlog.

## Šta proverava produkcioni start (`apps/hotel-api/src/production-guard.ts`)

Sa `HOTEL_ENV=production` API odbija start kad:

1. `CENTRAL_ADMIN_URL` nije tačno `https://admin.ald1n.com`. Prihvata se još samo završna kosa crta,
   podrazumevani port `:443` i velika slova u hostu (URL ih svodi na isto). Odbijaju se staging
   `http://<NAS>:4100`, svaka LAN ili loopback adresa, `http`, drugi port, korisnik ili lozinka u
   URL-u, putanja, upit (`?x`, i prazan `?`), fragment (`#x`, i prazan `#`) i sličan host
   (`admin.ald1n.com.example.net`).
2. `CENTRAL_ADMIN_ALLOW_HTTP=true` (i sa razmacima).
3. `HOTEL_ROOT_KEYSET` nedostaje, nije ispravan, ili sadrži ijedan ključ čiji `public_key` nije na
   listi `PRODUCTION_ROOT_PUBLIC_KEYS` (`packages/hub-protocol/src/production-root.ts`, jedna lista za
   hotel-api i hub). Unosi se porede bez razmaka oko vrednosti, a prazni unosi se ne broje. Staging i test
   koreni imaju druge ključeve, pa ne prolaze. Od 2026-12-26 lista nosi jedini produkcioni koren; prazna lista
   zaustavlja produkcioni start (`scripts/check-licensing-prep.mjs` to proverava lokalno).
4. `HOTEL_SECRET_KEY` nedostaje.

Provera radi pre podizanja Nest-a. Greška ide kroz `bootOrDegrade` (`boot.ts`): kontejner ostaje
`Up (unhealthy)`, `/health` vraća 503, a `docker logs` hotel-api kontejnera ima red
„Produkcioni start odbijen (HOTEL_ENV=production):" i svaki problem posebno (ili „HOTEL_ENV nije
postavljen; start je odbijen"). Ispisuju se imena promenljivih, šema i host URL-a i `key_id` stranih
ključeva; vrednosti tajni, koren i korisnik ili lozinka iz URL-a nikad.

## Šta vlasnik dostavlja

1. **Produkcioni koren ključeva** iz CA go-live liste, tačka 9: izlaz
   `GET https://admin.ald1n.com/v1/keys` bez `since` (potpisan key set, `docs/contracts/admin-panel.md`).
   - Svaki `payload.keys[].public_key` iz njega se upisuje u `PRODUCTION_ROOT_PUBLIC_KEYS`
     (`packages/hub-protocol/src/production-root.ts`; istu listu čita i hub), pa commit i nova slika. To su
     javni ključevi i smeju u javni repo.
   - Isti izlaz, neizmenjen, ide u `HOTEL_ROOT_KEYSET` u produkcionom env fajlu, kao base64 u jednom
     redu (`base64 -w0`, isto kao `hotel-env.sh` na stagingu); sirov JSON sa navodnicima u env fajlu je
     krhak. Parser (`@hotel/hub-protocol` `parseRootKeySet`, kroz `licensing.config.ts`) prima taj
     potpisan oblik i posle rotacije, kad je skup potpisan ključem koji isti skup povlači
     (`docs/contracts/admin-panel.md`, „Pin korenog skupa"; testovi u `licensing.config.spec.ts` i
     `production-guard.spec.ts`), i proverava mu potpis. Prima i goli oblik `{issued_at, keys}`, ali on
     nema potpis, pa oštećen ili izmenjen paste prolazi neprimećen; zato se koristi potpisan izlaz.
   Koren se ne preuzima automatski sa mreže pri instalaciji i ne uzima se iz staginga
   (`infrastructure/nas/hotel-env.sh` je samo za staging). Posle rotacije korena u Centralnom Adminu
   novi javni ključ se dopisuje na listu, inače nova instalacija sa novim korenom ne startuje.
2. **`HOTEL_SECRET_KEY`**: 32 nasumična bajta, base64url, napravljena jednom na mašini instalacije
   (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`, izlaz direktno u
   env fajl). Ne menja se posle aktivacije i ne ide u repo.
3. **Aktivacioni kod** za instalaciju, iz produkcionog Centralnog Admina (proizvod `hotel`, plan sa
   modulima i limitima `rooms` i `users`). Unosi se pri prvom podešavanju; nije promenljiva okruženja i
   ne ide u repo.

URL se ne dostavlja: `https://admin.ald1n.com` je konstanta u kodu i podrazumevana vrednost `CENTRAL_ADMIN_URL` u
produkcionoj dopuni compose fajla.

## Kako se proverava

Nijedna komanda ispod ne ispisuje tajne. `docker compose … --env-file … config` se ne koristi: ispisuje
ceo env, i `HOTEL_SECRET_KEY` i lozinke baza.

- Pre puštanja, bez env fajla i bez zamene promenljivih, samo tri ključa:
  `docker compose -f infrastructure/docker/docker-compose.yml -f infrastructure/docker/docker-compose.production.yml config --no-interpolate | grep -E 'HOTEL_ENV|CENTRAL_ADMIN_'`
  pokazuje `HOTEL_ENV: production`, `CENTRAL_ADMIN_URL: ${CENTRAL_ADMIN_URL:-https://admin.ald1n.com}` i
  `CENTRAL_ADMIN_ALLOW_HTTP: "false"`.
- Posle starta, samo te tri promenljive iz kontejnera:
  `docker exec <hotel-api kontejner> printenv HOTEL_ENV CENTRAL_ADMIN_URL CENTRAL_ADMIN_ALLOW_HTTP`.
- `GET /health` vraća 200. Ako vraća 503, `docker logs` hotel-api kontejnera kaže zašto.
- Posle aktivacije: `GET /licence` pokazuje važeću licencu, a Centralni Admin vidi heartbeat instalacije.
- Testovi: `apps/hotel-api/src/production-guard.spec.ts` (jedinični) i tri slučaja u
  `apps/hotel-api/test/boot.e2e-spec.ts` (pokrenut `dist/main.js` bez `HOTEL_ENV`, i sa
  `HOTEL_ENV=production` i staging URL-om, ostaje živ sa 503 i navodi razlog). Napisani su za CI
  (GitHub Actions, `pnpm test`); lokalno nisu pokretani, a prolaz potvrđuje tek CI run.

## Prvi hotel: NAS, bez huba (odluka vlasnika 27.12.2026)

Prvi hotel radi iz compose-a instalacije na NAS-u hotela (gornja komanda sa produkcionom dopunom), bez huba i bez
hosted compose-a (`infrastructure/hosted`). Zato se u listi ispod za njega rade samo delovi za hotel-api: koren u
`PRODUCTION_ROOT_PUBLIC_KEYS` i `HOTEL_ROOT_KEYSET`, dopuna sa `HOTEL_ENV: production`, `HOTEL_SECRET_KEY`, kopija
baze instalacije i provera `/health` i `GET /licence` za `api`. Ne rade se: `HUB_ROOT_KEYSET`,
`HUB_CENTRAL_ADMIN_TOKEN` (`hosted_service` token), `HUB_INTERNAL_TOKEN`, kopija baze huba i provera `/health` huba;
servis `hub-api` se ne podiže. Plan je „Sve uključeno“ (svi moduli, limit `rooms`; ostali limiti koje hotel
proverava bez ograničenja), a `hotel.eturista` je dodatak koji taj plan nosi. Manifest za to je `0.1.1`: objavljuje se na staging, a na
produkcioni Centralni Admin tek uz posebno odobrenje vlasnika (`0.1.0` sa e-Turistom kao jezgrom ne ide u
produkciju). Detalji: `docs/contracts/admin-panel.md`,
„Odluke vlasnika od 27.12.2026“.

## Go-live lista

Svaka stavka je obavezna pre prvog produkcionog starta (za prvi hotel bez huba samo delovi za hotel-api, vidi
gore). Bez prve dve produkcioni start oba servisa se odbija
(namerno); bez treće oba servisa rade kao staging i ne proveravaju ništa, što je opasnije.

1. **Pinovani koren u jednoj listi za oba servisa.** Javni ključevi produkcionog korena (izlaz
   `GET https://admin.ald1n.com/v1/keys`, CA go-live lista, tačka 9) upisuju se u `PRODUCTION_ROOT_PUBLIC_KEYS`
   u `packages/hub-protocol/src/production-root.ts`. Tu listu čitaju i hotel-api i hub, pa jedan commit pokriva
   oba. Zatim nova slika.
2. **Koren u env fajlu, za oba servisa.** Isti potpisan izlaz, base64 u jednom redu, ide u `HOTEL_ROOT_KEYSET`
   i u `HUB_ROOT_KEYSET`.
3. **Produkciona dopuna compose-a.** Pokretanje uvek sa oba fajla:
   `docker compose -f infrastructure/docker/docker-compose.yml -f infrastructure/docker/docker-compose.production.yml --env-file <env fajl> up -d …`.
   Dopuna postavlja `HOTEL_ENV: production` i `CENTRAL_ADMIN_URL` za `api`, i `HUB_ENV: production` i
   `HUB_CENTRAL_ADMIN_URL` za `hub-api`, oba iz `${CENTRAL_ADMIN_URL:-https://admin.ald1n.com}`. Bez nje oba servisa
   rade kao staging i preskaču sve provere. Provera pre puštanja, bez tajni:
   `docker compose -f … -f … config --no-interpolate | grep -E '_ENV:|CENTRAL_ADMIN_URL'`.
4. **`HOTEL_SECRET_KEY`** (32 nasumična bajta, base64url, pravi se jednom na mašini instalacije, ne menja se
   posle aktivacije). Hub još traži `HUB_CENTRAL_ADMIN_TOKEN` (`hosted_service` token proizvoda `hotel` iz
   produkcionog Centralnog Admina) i `HUB_INTERNAL_TOKEN`; `HUB_PAYMENT_PROVIDER` ostaje prazan.
5. **Kopija baza** pre prvog starta nove slike, za obe baze (instalacija i hub): `pg_dump` kroz `docker exec`
   u kontejner baze, kao `infrastructure/nas/backup-db.sh` na stagingu, sa proverom da kopija nije prazna. Bez
   kopije se ne pušta nova slika: migracije i prvo zatvaranje dana se ne mogu poništiti drugačije.
6. **Posle starta:** `/health` oba servisa vraća 200; `docker exec <kontejner> printenv HOTEL_ENV` (odnosno
   `HUB_ENV`) kaže `production`; posle aktivacije `GET /licence` pokazuje važeću licencu. Hub sam proverava
   jednog tenanta pri startu i na svakih 5 min (i kad proverenih redova već ima), pa saobraćaj nije potreban:
   posle 3 min `/health` huba mora biti tačno `{"status":"ok"}`. 503 sa `reason: "credential_refused"` znači da
   Centralni admin odbija `HUB_CENTRAL_ADMIN_TOKEN` (401/403); 503 sa `reason: "licence_never_verified"` znači da
   tenanti postoje, a nijedan još nije dobio potpisom proveren odgovor (pogrešan `HUB_ROOT_KEYSET`, sat servera, URL
   ili Admin Panel bez potpisane provere; razlog je u `adminPanel.message` i u logu). Ako proveren red već postoji,
   iste greške (osim odbijenog tokena) su 200 sa upozorenjem `adminPanel`, a ne 503: i to je kvar koji se popravlja
   pre puštanja. Prva 3 min posle starta hub vraća 200 i umesto oba 503 (deploy ne pada), uz razlog u telu.

## Heartbeat posle vraćanja baze Centralnog admina (`seq_out_of_range`)

Svaki heartbeat nosi rastući `seq` (`installation_licence.heartbeat_seq`; poslednji koji je centar prihvatio je
`heartbeat_seq_accepted`). Centar odbija `seq` koji je predaleko iznad najvećeg koji zna (422 `seq_out_of_range`).
Kad se baza Centralnog admina vrati iz starije kopije, centar „zaboravi" novije `seq`-ove, pa hotel svaki heartbeat
dobija 422, sve dok se ne uskladi. Hotel se ne popravlja sam, namerno: iz 422 ne zna najveći `seq` centra ni širinu
prozora, a automatsko spuštanje brojača bi sakrilo i pravu grešku ili ponovljen zahtev. Vraćanje baze centra je
ručan događaj, pa je i popravka ručna:

1. U Centralnom adminu pročitati poslednji prihvaćen `seq` te instalacije (posle vraćanja baze).
2. U bazi instalacije (kroz `docker exec` u kontejner baze hotela):
   `UPDATE installation_licence SET heartbeat_seq = <taj seq>, heartbeat_seq_accepted = <taj seq>;`
3. Sledeći heartbeat šalje `seq` iznad toga, najviše `MAX_FLOOR_JUMP` dalje (`licence.store.ts`), dakle u prozoru
   centra, i prolazi. Licenca do tada važi po svom roku (`grace_until`).

## Šta nije pokriveno

- Hosted compose (`infrastructure/hosted`) je u `master`-u i postavlja `HOTEL_ENV: production`; ovde nije proveravan
  osim čitanjem. Prvo puštanje huba i `/health` 503: `docs/produkcija-hub.md`, „Prvo puštanje: `/health` 503
  `licence_never_verified` je očekivan".
