# Licenca u produkciji: URL Centralnog Admina i koren ključeva (2026-12-21)

Grana `phase-lic2-prodbuild` (od `origin/master` 68a96c6). Nije pushovano. Na NAS-u i živim sistemima
ništa nije menjano ni pokretano.

## Gde su bile staging vrednosti

| Mesto | Vrednost | Uloga | Posle izmene |
|---|---|---|---|
| `infrastructure/docker/docker-compose.yml`, servis `api` | `CENTRAL_ADMIN_URL: http://192.168.1.199:4100`, `CENTRAL_ADMIN_ALLOW_HTTP: 'true'` | zakucano za svaki kontejner iz ovog fajla | ostaje (staging); produkcija preko `docker-compose.production.yml` |
| `infrastructure/nas/hotel-env.sh` | `KEYS_URL=http://192.168.1.199:4100/v1/keys` | jednom upisuje staging koren u `hotel.env` na NAS-u | ostaje; u zaglavlju piše da je samo za staging |
| `.env.example` | `CENTRAL_ADMIN_URL`, `HUB_CENTRAL_ADMIN_URL` = staging, `ALLOW_HTTP=true` | primer za razvoj | ostaje, uz napomenu i novi `HOTEL_ENV` |
| `apps/hotel-api/src/licensing/licensing.config.ts` | bez podrazumevanog URL-a; prazno daje `null` | čita `CENTRAL_ADMIN_URL`, `CENTRAL_ADMIN_ALLOW_HTTP`, `HOTEL_ROOT_KEYSET`, `HOTEL_SECRET_KEY` | nije diran |
| `infrastructure/docker/Dockerfile` | ne upisuje URL ni koren (samo `HOTEL_API_URL`/`HUB_API_URL` za Next rewrite) | — | nije diran |
| `scripts/publish-manifest.mjs`, `docs/contracts/admin-panel.md`, `CLAUDE.md` | staging URL u primerima | dokumentacija | nije dirano |
| testovi (`test/fake-central-admin.ts`) | ključevi se prave u svakom pokretanju | nema zapečenog test korena | — |

Pravi naziv korena je `HOTEL_ROOT_KEYSET` (hub: `HUB_ROOT_KEYSET`), parser je `parseRootKeySet`
(`@hotel/hub-protocol`), a hotel-api ga zove iz `licensing.config.ts` kroz Nest provider pri startu.

## Šta je urađeno

- `apps/hotel-api/src/production-guard.ts` (nov, van `licensing/`): `assertProductionConfig(env)`.
  Sa `HOTEL_ENV=production` odbija URL koji nije tačno `https://admin.ald1n.com`,
  `CENTRAL_ADMIN_ALLOW_HTTP=true`, nedostajući ili neispravan `HOTEL_ROOT_KEYSET`, koren sa ijednim
  ključem van liste `PRODUCTION_ROOT_PUBLIC_KEYS` i nedostajući `HOTEL_SECRET_KEY`. Poruka je na srpskom
  i navodi sve probleme odjednom, bez vrednosti tajni. Lista je prazna: produkcija ne startuje dok
  vlasnik ne dostavi koren.
- `apps/hotel-api/src/main.ts`: jedan poziv na početku `bootstrap()`. Greška ide kroz `bootOrDegrade`,
  pa kontejner ne izlazi (nema crash-loop-a ni Synology mejlova), `/health` je 503.
- `infrastructure/docker/docker-compose.production.yml` (nov): dopuna za `api` sa `HOTEL_ENV=production`,
  produkcionim URL-om i `ALLOW_HTTP=false`. Osnovni compose dobija samo `HOTEL_ENV: ${HOTEL_ENV:-}`
  (prazno na stagingu), da `HOTEL_ENV=production` iz env fajla bez dopune odbije start umesto da tiho
  radi kao staging. `deploy.sh` nije menjan.
- `.env.example`: `HOTEL_ENV` i napomena da su licencne vrednosti staging.
- `infrastructure/nas/hotel-env.sh`: samo komentar (staging koren).
- `docs/produkcija-licenca.md`: šta vlasnik postavlja i kako se proverava.

## Testovi

Napisani, ali nisu pokrenuti ni proveravani mutacijom: na računaru nema `pnpm install`, pa ni jest ni
tsc. Presudiće CI na push. Test prazne liste prosleđuje `[]` eksplicitno, pa ostaje zelen kad vlasnik
upiše prave ključeve.

- `apps/hotel-api/src/production-guard.spec.ts`: tačno staging okruženje prolazi bez `HOTEL_ENV`;
  potpuno produkciono okruženje prolazi (pozitivna kontrola); svaki slučaj odbijanja menja samo jednu
  promenljivu tog okruženja (8 loših URL-ova, `ALLOW_HTTP`, staging koren, mešan koren, prazna lista,
  nedostajuće vrednosti, nepoznat `HOTEL_ENV`); poruka ne sadrži koren, javni ključ, tajni ključ ni
  lozinku iz URL-a.
- `apps/hotel-api/test/boot.e2e-spec.ts`: `dist/main.js` sa `HOTEL_ENV=production` i staging URL-om
  ostaje živ, `/health` 503, log sadrži „Produkcioni start odbijen" i
  „CENTRAL_ADMIN_URL pokazuje na http://192.168.1.199:4100", a ne sadrži `HOTEL_SECRET_KEY`.

Koji assert pada kad se provera ukloni:

- Uklonjena provera URL-a: `refuses CENTRAL_ADMIN_URL of %s` (svih 8 slučajeva; `not.toThrow` bi bio
  ishod, a `toThrow(/CENTRAL_ADMIN_URL pokazuje na/)` pada) i
  `expect(message).toContain('CENTRAL_ADMIN_URL pokazuje na http://192.168.1.199:4100')`. Bez provere bi
  produkcioni hotel-api slao aktivaciju i heartbeat staging Admin Panelu na LAN-u.
- Uklonjena provera korena: `refuses a staging or test root with the production URL` i
  `toContain('… nisu produkcioni koren (key_id: staging-1)')`. Bez nje bi produkcija verovala licencama
  koje potpisuje staging (ili bilo koji test) Admin Panel.
- Uklonjen poziv iz `main.ts`: jedinični testovi ostaju zeleni; pada e2e slučaj u `boot.e2e-spec.ts`
  (`/health` bi bio 503 zbog baze, ali `toContain('Produkcioni start odbijen')` pada).

## Šta vlasnik mora da dostavi

1. Produkcioni koren iz CA go-live liste, tačka 9 (`GET https://admin.ald1n.com/v1/keys`): javne ključeve
   upisati u `PRODUCTION_ROOT_PUBLIC_KEYS`, ceo JSON u `HOTEL_ROOT_KEYSET` produkcionog env fajla.
2. `HOTEL_SECRET_KEY` napravljen na mašini instalacije.
3. Aktivacioni kod iz produkcionog Centralnog Admina.

## Brige

- `main.ts` je diran (jedan import i jedan red); moguć konflikt pri spajanju sa lic1/lic3.
- Tipovi su pisani bez tsc-a: `KeySet.keys[].public_key` i `key_id` su pretpostavljeni kao `string`
  (isto kao `RootKeyEntry` u `@hotel/hub-protocol`).
- hotel-hub nema istu proveru; `HUB_CENTRAL_ADMIN_URL` u `.env.example` je i dalje staging.
- Posle rotacije korena nova instalacija ne startuje dok se novi javni ključ ne doda na listu (namerno,
  zatvara se na grešku).
