# Licenca u produkciji

Produkcioni hotel-api razgovara sa Centralnim Adminom na `https://admin.ald1n.com` i veruje samo
produkcionom korenu ključeva. Staging (`http://192.168.1.199:4100` i njegov koren) ostaje kakav je.

## Kako se bira produkcija

Samo eksplicitno, sa `HOTEL_ENV=production`. `NODE_ENV=production` imaju i staging kontejneri, pa on
ništa ne bira. Prazan `HOTEL_ENV` ili `staging` znači staging bez dodatnih provera; svaka druga
vrednost (npr. `prod`) odbija start, da greška u kucanju ne pokrene staging ponašanje.

Slika je ista za staging i produkciju: Dockerfile ne upisuje ni URL ni koren. Produkcija se bira pri
pokretanju, produkcionom dopunom compose fajla:

```
docker compose -f infrastructure/docker/docker-compose.yml \
  -f infrastructure/docker/docker-compose.production.yml --env-file <env fajl> up -d ...
```

Dopuna postavlja `HOTEL_ENV=production`, `CENTRAL_ADMIN_URL=https://admin.ald1n.com` i
`CENTRAL_ADMIN_ALLOW_HTTP=false` za servis `api`. `HOTEL_ROOT_KEYSET` i `HOTEL_SECRET_KEY` dolaze iz
env fajla. Osnovni compose prosleđuje i `HOTEL_ENV` iz env fajla: `HOTEL_ENV=production` bez produkcione
dopune ne radi kao staging, nego odbija start zbog staging URL-a.

## Šta proverava start (`apps/hotel-api/src/production-guard.ts`)

Sa `HOTEL_ENV=production` API odbija start kad:

1. `CENTRAL_ADMIN_URL` nije tačno `https://admin.ald1n.com` (dozvoljena je samo završna kosa crta).
   Odbija se staging `http://192.168.1.199:4100`, svaka LAN ili loopback adresa, `http`, drugi port,
   putanja i sličan host (`admin.ald1n.com.example.net`).
2. `CENTRAL_ADMIN_ALLOW_HTTP=true`.
3. `HOTEL_ROOT_KEYSET` nedostaje, nije ispravan, ili sadrži ijedan ključ čiji `public_key` nije na
   listi `PRODUCTION_ROOT_PUBLIC_KEYS` u istom fajlu. Staging i test koreni imaju druge ključeve, pa
   ne prolaze. Lista je u repou prazna, pa produkcija ne startuje dok se produkcioni koren ne upiše.
4. `HOTEL_SECRET_KEY` nedostaje.

Provera radi pre podizanja Nest-a. Greška ide kroz `bootOrDegrade` (`boot.ts`): kontejner ostaje
`Up (unhealthy)`, `/health` vraća 503, a `docker logs hotel-api-…` počinje sa
„Produkcioni start odbijen (HOTEL_ENV=production):" i navodi svaki problem posebno. Ispisuju se imena
promenljivih, šema i host URL-a i `key_id` stranih ključeva; vrednosti tajni, koren i lozinke iz URL-a
nikad.

## Šta vlasnik dostavlja

1. **Produkcioni koren ključeva** iz CA go-live liste, tačka 9: izlaz
   `GET https://admin.ald1n.com/v1/keys` (potpisan JSON). Iz njega:
   - svaki `payload.keys[].public_key` se upisuje u `PRODUCTION_ROOT_PUBLIC_KEYS`
     (`apps/hotel-api/src/production-guard.ts`), commit i nova slika. To je javni ključ, sme u javni repo;
   - ceo JSON ide u `HOTEL_ROOT_KEYSET` u produkcionom env fajlu kao base64 u jednom redu
     (`base64 -w0`, isto kao `hotel-env.sh` na stagingu); sirov JSON sa navodnicima u env fajlu je krhak.
   Koren se ne preuzima automatski sa mreže pri instalaciji i ne uzima se iz staginga
   (`infrastructure/nas/hotel-env.sh` je samo za staging). Posle rotacije korena u Centralnom Adminu
   novi javni ključ se dopisuje na listu, inače nova instalacija sa novim korenom ne startuje.
2. **`HOTEL_SECRET_KEY`**: 32 nasumična bajta, base64url, napravljena jednom na mašini instalacije
   (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`). Ne menja se
   posle aktivacije i ne ide u repo.
3. **Aktivacioni kod** za instalaciju, iz produkcionog Centralnog Admina (proizvod `hotel`, plan sa
   modulima i limitima `rooms` i `users`). Unosi se pri prvom podešavanju recepcije; nije promenljiva
   okruženja i ne ide u repo.

URL se ne dostavlja: `https://admin.ald1n.com` je upisan u kodu i u produkcionoj dopuni compose fajla.

## Kako se proverava

- Pre puštanja: `docker compose -f docker-compose.yml -f docker-compose.production.yml config`
  pokazuje za `api` `HOTEL_ENV: production` i `CENTRAL_ADMIN_URL: https://admin.ald1n.com`.
- Posle starta: `GET /health` vraća 200. Ako vraća 503, `docker logs` hotel-api kontejnera kaže zašto
  (red „Produkcioni start odbijen" sa spiskom).
- Posle aktivacije: `GET /licence` pokazuje važeću licencu, a Centralni Admin vidi heartbeat instalacije.
- Testovi: `apps/hotel-api/src/production-guard.spec.ts` (jedinični) i slučaj u
  `apps/hotel-api/test/boot.e2e-spec.ts` (pokrenut `dist/main.js` sa `HOTEL_ENV=production` i staging
  URL-om ostaje živ sa 503 i navodi `CENTRAL_ADMIN_URL`). Oba rade u CI-ju.

## Šta nije pokriveno

hotel-hub (`HUB_CENTRAL_ADMIN_URL`, `HUB_ROOT_KEYSET`) nema ovu proveru; `.env.example` mu i dalje
daje staging URL. Produkcioni hub treba istu proveru kao zaseban zadatak.
