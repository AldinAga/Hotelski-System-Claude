# 2026-12-21: produkciona provera pri startu hotel-hub-a

Grana `phase-lic4-hub` (od `origin/master` `c7102b6`), lokalno, nije pushovana.

## Pre i posle

Pre: hub je startovao sa bilo kojim `HUB_CENTRAL_ADMIN_URL` i `HUB_ROOT_KEYSET`. `.env.example` i
compose daju staging vrednosti (Admin Panel na LAN-u, preko `http`), pa je produkcioni hub mogao tiho da
radi prema staging Admin Panelu i da uparuje instalacije potpisane staging korenom.

Posle: `HUB_ENV` je obavezan (`production`, `staging`, `development`). Bez njega, ili sa drugom
vrednošću, hub ne startuje (`/health` 503, kontejner živ). `HUB_ENV=production` traži tačno
`https://admin.ald1n.com`, ispravan koren čiji su svi ključevi u pinovanoj listi i oba tokena.
Lista je prazna do dostave vlasnika (CA go-live lista, tačka 9), pa je produkcioni start sada namerno
odbijen. Detalji: `docs/produkcija-hub.md`.

## Izmene

| Fajl | Šta |
|---|---|
| `apps/hotel-hub/src/production-guard.ts` | nova provera `assertHubProductionConfig` |
| `apps/hotel-hub/src/main.ts` | provera kao prvi korak `bootstrap()`, pre Nest-a i migracija |
| `apps/hotel-hub/src/tenants/tenant-cli.ts` | `checkCliEnvironment`: `HUB_ENV` ili `--env`, pa iste provere, pre baze |
| `apps/hotel-hub/src/tenants/tenant-cli.spec.ts` | testovi za tenant-cli |
| `apps/hotel-hub/src/production-guard.spec.ts` | jedinični testovi, uz mutacione slučajeve |
| `apps/hotel-hub/test/boot.e2e-spec.ts` | `dist/main.js` bez `HUB_ENV` i sa production + staging URL: 503, proces živ, bez tokena u logu |
| `infrastructure/docker/docker-compose.yml` | `hub-api` dobija doslovno `HUB_ENV: staging` |
| `.env.example` | `HUB_ENV=development` sa objašnjenjem; napomena da je `HUB_CENTRAL_ADMIN_URL` staging |
| `docs/produkcija-hub.md` | novi dokument |

Mutacioni slučajevi u specu: samo korisničko ime, samo lozinka (bez ispisa lozinke), korisnik i
lozinka, prazan userinfo (`https://@…`), `?x`, sam `?`, `#x`, sam `#`, putanja, drugi port, `http`,
sličan host. Prolaze `:443`, velika slova u hostu i završna kosa crta. `' production '` sa razmacima
se tretira kao production; test proverava baš poruku produkcione provere, ne samo da je bačena
greška. Prazna lista odbija svaki koren. `HUB_ENV` prazan, razmak ili nepostavljen odbija start, i
to pada ako se podrazumevano vrati na „bez provere" (i preko podrazumevane liste, kako ga zove
`main.ts`). Koren se proverava i kao potpisan, base64 i goli `{issued_at, keys}`, i kao izmenjen
potpisan skup (`root_keyset_invalid: signature…`).

## Dopuna: tenant-cli i probno plaćanje

- `HUB_ENV=production` odbija svaki neprazan `HUB_PAYMENT_PROVIDER`. Kod poznaje samo `mock`
  (`paymentProviderFrom`), a to je probni servis; pravih provajdera nema, pa je jedina produkciona
  vrednost prazna (plaćanje isključeno). Staging i dalje radi sa `mock`. Tajna `mock`-a se ne ispisuje.
- `tenant-cli` sada zove `checkCliEnvironment` pre otvaranja baze: okruženje iz `HUB_ENV` ili
  `--env <mode>` (zastavica se skida pre komande), razlika između njih odbija rad, a zatim
  `assertHubProductionConfig` kao u `main.ts`. Bez oba, i uz produkcione URL i ključeve, izlazi sa 2.
  U staging kontejneru compose daje `HUB_ENV: staging`, pa se postojeći poziv ne menja.
- Testovi: `production-guard.spec.ts` (mock, ` mock `, nepoznata vrednost, prazno, staging sa mock) i
  novi `tenants/tenant-cli.spec.ts` (bez `--env` uz produkcione ključeve odbijeno, `--env production`
  na početku i na kraju, staging/development, razlika i prazna zastavica, produkcione provere kroz CLI).

## Odluke

- „HUB tajne" su `HUB_CENTRAL_ADMIN_TOKEN` i `HUB_INTERNAL_TOKEN`. Hub nema jedan tajni ključ kao
  `HOTEL_SECRET_KEY`. `HUB_DATABASE_URL` se ne proverava ovde, jer bez njega hub ionako ne startuje.
- `https://admin.ald1n.com:443` i veliko slovo u hostu prolaze: URL parser ih svodi na isti origin.
  `' production '` se skraćuje i radi kao production, sa svim proverama; `Production` je nepoznata vrednost.
- Parser korena koji baci izuzetak (neki oblici u `acceptKeySet`) daje „nije ispravan skup ključeva"
  u istoj listi problema, ne sirovu grešku.
- Tablica URL-ova iz speca je proverena lokalno kroz Node `new URL` (sve prihvaćene i odbijene vrednosti).
- `HUB_CENTRAL_ADMIN_ALLOW_HTTP` hub ne čita. Provera ga odbija samo kad je `true` u produkciji i nije
  dodat u compose ni `.env.example`.
- Koren se čita parserom iz `@hotel/hub-protocol` direktno, da se razlikuju „nije postavljen" i „nije
  ispravan" (omotač u `tenants.service.ts` za oba vraća `null`).
- Staging compose ima doslovno `HUB_ENV: staging`, ne `${HUB_ENV:-}`: `hotel.env` na NAS-u nema
  `HUB_ENV`, pa bi sledeći deploy inače ugasio staging hub na 503. `hotel-env.sh` nije menjan.
- Nema zasebnog `docker-compose.production.yml` ni izmena `docs/produkcija-licenca.md`: oba pravi
  grana `phase-lic2-prodbuild`, pa bi spajanje dalo konflikt. Blok za hub je u `docs/produkcija-hub.md`.

## Testovi

Nisu pokrenuti: na računaru nema `pnpm install` ni Docker-a. Pokreće ih CI (`pnpm build` pre
`pnpm test`, pa `dist/main.js` za boot e2e postoji). Tipovi i uvozi su provereni čitanjem
(`parseRootKeySet` iz `@hotel/hub-protocol`, `acceptKeySet`/`findKey`/`signKeySet`/`generateSigningKeyPair`
iz `@platform/licensing` 0.3.0, isto kao u postojećim specovima huba).

## Otvoreno

- Pinovana lista postoji dva puta (hub i hotel-api). Pri dostavi ključeva obe se pune u istom commitu.
- Posle spajanja `phase-lic2-prodbuild` dodati `hub-api` blok u `docker-compose.production.yml`.
- Živi NAS nije diran. Sledeći staging deploy sa ovim commitom podiže hub sa `HUB_ENV: staging`.
