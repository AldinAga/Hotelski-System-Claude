# Licenca u produkciji: URL Centralnog Admina i koren ključeva (2026-12-21)

Grana `phase-lic2-prodbuild` (od `origin/master` 68a96c6), PR #8. Ispravke posle nezavisnog pregleda su
komitovane lokalno i nisu pushovane. Na NAS-u i živim sistemima ništa nije menjano ni pokretano.

## Gde su bile staging vrednosti

| Mesto | Vrednost | Uloga | Posle izmene |
|---|---|---|---|
| `infrastructure/docker/docker-compose.yml`, servis `api` | `CENTRAL_ADMIN_URL: http://192.168.1.199:4100`, `CENTRAL_ADMIN_ALLOW_HTTP: 'true'` | zakucano za svaki kontejner iz ovog fajla | ostaje; fajl dobija `HOTEL_ENV: staging`, produkcija ide preko `docker-compose.production.yml` |
| `infrastructure/nas/hotel-env.sh` | `KEYS_URL=http://192.168.1.199:4100/v1/keys` | jednom upisuje staging koren u `hotel.env` na NAS-u | ostaje; u zaglavlju piše da je samo za staging |
| `.env.example` | `CENTRAL_ADMIN_URL`, `HUB_CENTRAL_ADMIN_URL` = staging, `ALLOW_HTTP=true` | primer za razvoj | ostaje, uz napomenu i `HOTEL_ENV=development` |
| `apps/hotel-api/src/licensing/licensing.config.ts` | bez podrazumevanog URL-a; prazno daje `null` | čita `CENTRAL_ADMIN_URL`, `CENTRAL_ADMIN_ALLOW_HTTP`, `HOTEL_ROOT_KEYSET`, `HOTEL_SECRET_KEY` | nije diran |
| `infrastructure/docker/Dockerfile` | ne upisuje URL ni koren (samo `HOTEL_API_URL`/`HUB_API_URL` za Next rewrite) | — | nije diran |
| `scripts/publish-manifest.mjs`, `docs/contracts/admin-panel.md`, `CLAUDE.md` | staging URL u primerima | dokumentacija | nije dirano |
| testovi (`test/fake-central-admin.ts`) | ključevi se prave u svakom pokretanju | nema zapečenog test korena | — |

Pravi naziv korena je `HOTEL_ROOT_KEYSET` (hub: `HUB_ROOT_KEYSET`). `licensing.config.ts` `parseRootKeySet`
vraća `KeySet` iz `@platform/licensing` (`{ issued_at, keys: PublicKeyEntry[] }`, Platform Kit
`packages/licensing/src/types.ts`), dakle već raspakovan skup, ne omotač sa `payload`. `root.keys[].public_key`
i `key_id` su `string`; tip u `production-guard.ts` je usklađen i ne treba izmenu.

## Šta je urađeno

- `apps/hotel-api/src/production-guard.ts` (nov, van `licensing/`): `assertProductionConfig(env)`.
  - `HOTEL_ENV` je obavezan i mora biti `production`, `staging` ili `development` (odsecaju se razmaci).
    Nepostavljen, prazan ili drugačiji: start odbijen sa srpskom porukom.
  - Samo `production` proverava: URL tačno `https://admin.ald1n.com` (dozvoljeni samo završna `/`, `:443`
    i velika slova u hostu; odbijeni `http`, drugi port, korisnik, lozinka, putanja, `?`, `#`, LAN,
    loopback, sličan host), `CENTRAL_ADMIN_ALLOW_HTTP` nije `true`, `HOTEL_ROOT_KEYSET` postoji, ispravan je
    i svi njegovi ključevi su na listi `PRODUCTION_ROOT_PUBLIC_KEYS` (oba strana odsečena), i
    `HOTEL_SECRET_KEY` postoji. Lista je prazna dok vlasnik ne dostavi koren.
- `apps/hotel-api/src/main.ts`: jedan poziv na početku `bootstrap()`. Greška ide kroz `bootOrDegrade`,
  pa kontejner ne izlazi (nema crash-loop-a ni Synology mejlova), `/health` je 503.
- `infrastructure/docker/docker-compose.yml`: `HOTEL_ENV: staging` (zakucano, kao i URL).
- `infrastructure/docker/docker-compose.production.yml` (nov): `HOTEL_ENV: production`, produkcioni URL,
  `ALLOW_HTTP=false`.
- `.env.example`: `HOTEL_ENV=development` i opis.
- `infrastructure/nas/hotel-env.sh`: samo komentar.
- `docs/produkcija-licenca.md`: šta vlasnik postavlja i kako se proverava bez ispisa tajni.
- `.gitleaksignore`: jedan fingerprint (vidi dole).

### Staging putevi sa obaveznim `HOTEL_ENV`

- `deploy.sh`: koristi `docker-compose.yml` iz istog ref-a (`git archive`), pa novi `api` dobija
  `HOTEL_ENV: staging` iz fajla; `hotel.env` ne treba ništa novo. Provera config-hash-a važi samo za baze i
  Redis, pa izmena `api` servisa ne zaustavlja deploy.
- `hotel-env.sh`: ne dira `HOTEL_ENV` (compose ga zadaje), radi kao pre.
- `docker-compose.4202.yml` na NAS-u je kopija za `web` (`--no-deps web`); `api` se ne podiže iz nje.
- CI (`.github/workflows/ci.yml`): `HOTEL_ENV` ne postavlja, i ne mora. `main.ts` pokreće samo
  `test/boot.e2e-spec.ts`, čiji `start()` sada zadaje `HOTEL_ENV=development` (slučaj ga može prepisati).
  Ostali e2e testovi podižu aplikaciju kroz `test/app.ts` (bez `main.ts`), pa ih provera ne dotiče.
- Lokalni razvoj: hotel-api ne čita `.env`; `HOTEL_ENV=development` se zadaje u okruženju.

## Oblik `HOTEL_ROOT_KEYSET` (tačka 3 pregleda)

Pregled tvrdi da potpisan omotač posle prve rotacije ne prolazi. Kod i ugovor kažu suprotno:
`docs/contracts/admin-panel.md` („Pin korenog skupa") i `@hotel/hub-protocol` `parseRootKeySet` primaju
skup koji `GET /v1/keys` vraća posle rotacije (potpisan ključem koji isti skup povlači), a
`licensing.config.spec.ts` to proverava („accepts what GET /v1/keys prints after two rotations"). Dokument
zato ostaje pri potpisanom izlazu `GET /v1/keys` (base64 u env fajlu), jer mu parser proverava potpis; goli
oblik `{issued_at, keys}` se prima, ali bez potpisa. Dodat je i test u `production-guard.spec.ts` sa
rotiranim potpisanim skupom i sa golim oblikom. Ako pregled ima drugi izvor (npr. Admin Panel koji objavljuje
drugačiji oblik), treba ga navesti; iz ovog repoa ga ne nalazim.

## Testovi

Napisani, nisu pokrenuti ni proveravani mutacijom: na računaru nema `pnpm install`, pa ni jest ni tsc.
Prolaz potvrđuje tek CI run.

- `apps/hotel-api/src/production-guard.spec.ts`: `HOTEL_ENV` (nepostavljen, prazan, razmaci, nepoznat,
  velika slova, `' production '`), staging i development prolaze sa tačnim staging vrednostima, potpuno
  produkciono okruženje prolazi (pozitivna kontrola: `/`, `:443`, veliki host, razmaci, base64,
  `ALLOW_HTTP=false`), 15 loših URL-ova (svaki menja samo URL), samo korisnik i samo lozinka, `?x`, `?`,
  `#x`, `#`, `ALLOW_HTTP` sa razmacima, staging, mešan i rotiran koren, goli oblik, odsecanje javnih
  ključeva, eksplicitno prazna lista i podrazumevana lista `PRODUCTION_ROOT_PUBLIC_KEYS`.
- `apps/hotel-api/test/boot.e2e-spec.ts`: `dist/main.js` bez `HOTEL_ENV` i sa `HOTEL_ENV=production` i
  staging URL-om ostaje živ, `/health` 503, log navodi razlog i ne sadrži `HOTEL_SECRET_KEY`.

### Koji test hvata koju mutaciju

| Mutacija | Test koji pada | Šta bi bilo bez provere |
|---|---|---|
| Prazan/nepostavljen `HOTEL_ENV` ponovo znači „bez provere" | `refuses to start when HOTEL_ENV is unset or blank` (svi `toThrow(/HOTEL_ENV nije postavljen/)`, i za potpuno produkciono okruženje) i e2e `HOTEL_ENV unset` (`toContain('HOTEL_ENV nije postavljen; start je odbijen')`) | zaboravljen `HOTEL_ENV` pušta produkciju sa staging URL-om ili korenom |
| Nepoznata vrednost prolazi kao staging | `refuses an unknown value instead of guessing` | `prod` ili `Production` radi bez provera |
| Uklonjena provera URL-a | 15 slučajeva `refuses CENTRAL_ADMIN_URL with %s`, `toContain('CENTRAL_ADMIN_URL pokazuje na http://192.168.1.199:4100')`, e2e produkcioni slučaj | aktivacija i heartbeat idu staging Admin Panelu na LAN-u |
| Uklonjena provera `?`/`#` (regex) | slučajevi `a query`, `an empty query`, `a fragment`, `an empty fragment` | URL sa upitom ili fragmentom prolazi kao produkcioni |
| Uklonjena provera korisnika/lozinke | `a username only`, `a password only` | kredencijal u URL-u prolazi |
| Uklonjena provera `ALLOW_HTTP` ili njen trim | `refuses CENTRAL_ADMIN_ALLOW_HTTP=true …` (oba asserta) | produkcija dozvoljava http |
| Uklonjena provera korena | `refuses a staging or test root …`, `refuses a root that mixes …`, `toContain('… (key_id: staging-1)')` | produkcija veruje licencama staging ili test Admin Panela |
| Uklonjena provera prazne liste | `refuses every root while the pinned production list is empty`, `uses PRODUCTION_ROOT_PUBLIC_KEYS when no list is passed` | produkcija startuje sa bilo kojim korenom dok lista nije upisana |
| Uklonjen trim pinovanih ključeva | `compares pinned public keys after trimming them` | ključ sa razmakom u listi odbija pravi koren |
| Uklonjen poziv iz `main.ts` | jedinični testovi ostaju zeleni; padaju oba nova e2e slučaja (`toContain('HOTEL_ENV nije postavljen…')` i `toContain('Produkcioni start odbijen')`) | provera postoji, ali se nikad ne zove |

## gitleaks

`gitleaks detect --log-opts "origin/master..HEAD"` (lokalno, v. iz WinGet) je našao jedan nalaz
`generic-api-key`: base64 teksta „not-a-keyset" u testu, u commitu 99885b2, koji je već u PR #8. U
trenutnom stablu literal je zamenjen vrednošću sklopljenom u testu iz delova; isto važi za lažne tajne u
e2e testu. Za stari commit je u `.gitleaksignore` dodat tačno taj fingerprint sa komentarom (bez široke
allowlist). Posle toga gitleaks nema nalaza.

## Šta vlasnik mora da dostavi

1. Produkcioni koren iz CA go-live liste, tačka 9 (`GET https://admin.ald1n.com/v1/keys`): javne ključeve
   upisati u `PRODUCTION_ROOT_PUBLIC_KEYS`, isti potpisan izlaz kao base64 u `HOTEL_ROOT_KEYSET`.
2. `HOTEL_SECRET_KEY` napravljen na mašini instalacije.
3. Aktivacioni kod iz produkcionog Centralnog Admina.

## Brige

- `main.ts` je diran (jedan import i jedan red); moguć konflikt pri spajanju sa lic1/lic3.
- Hosted compose iz PR #1 (`infrastructure/hosted`, nije u `master`-u) ovde nije diran. Pri rebase-u
  PR #1 servis hotel-api tamo mora dobiti `HOTEL_ENV` (`production` za hosted produkciju, uz produkcioni
  URL i koren), inače posle ovog PR-a ne startuje.
- Svaki drugi način pokretanja hotel-api-ja bez `HOTEL_ENV` (ručni `node dist/main.js`, stari compose fajl)
  sada daje 503 dok se promenljiva ne zada. To je namera, ali treba je znati pri prvom deploy-u.
- hotel-hub nema istu proveru; `HUB_CENTRAL_ADMIN_URL` u `.env.example` je i dalje staging.
- Posle rotacije korena nova instalacija ne startuje dok se novi javni ključ ne doda na listu (namerno).
- `origin/master` je u međuvremenu otišao na c7102b6; grana nije rebase-ovana.
