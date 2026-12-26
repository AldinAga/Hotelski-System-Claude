# Produkcioni start hotel-hub-a

Hub pri startu proverava okruženje u `apps/hotel-hub/src/production-guard.ts`, pre nego što se
podigne Nest i pre migracija. Isti princip važi za hotel-api (`apps/hotel-api/src/production-guard.ts`,
grana `phase-lic2-prodbuild`, `docs/produkcija-licenca.md`).

## HUB_ENV je obavezan

`HUB_ENV` mora biti tačno `production`, `staging` ili `development` (razmaci oko vrednosti se
skidaju, velika slova se ne prihvataju). Prazno, nepostavljeno ili bilo šta drugo odbija start.
Zaboravljena promenljiva zato ne pušta produkciju bez provere. `NODE_ENV` ništa ne bira: staging
slika ima `NODE_ENV=production`.

Odbijen start ne gasi kontejner. Greška ide kroz `bootOrDegrade` (`apps/hotel-hub/src/boot.ts`):
kontejner ostaje `Up (unhealthy)`, svaki zahtev, i `/health`, dobija 503, a `docker logs
hotel-hub-api-claude` kaže šta ne valja, bez vrednosti tajni.

| Okruženje | Gde se postavlja | Provere |
|---|---|---|
| `staging` | `infrastructure/docker/docker-compose.yml`, servis `hub-api`, kao doslovna vrednost | nema |
| `development` | `.env.example` (lokalni razvoj) | nema |
| `production` | drugi `-f` fajl preko compose-a (dole) | sve iz sledećeg odeljka |

Staging na NAS-u radi kao i pre: compose sam daje `HUB_ENV: staging`, pa `hotel.env` ne treba menjati.

## Šta production proverava

Sve greške se skupljaju i ispisuju zajedno:

1. `HUB_CENTRAL_ADMIN_URL` je tačno `https://admin.ald1n.com`. Završna kosa crta, `:443` i velika
   slova u imenu hosta prolaze, jer ih URL parser svodi na isto. Odbija se `http`, drugi host ili
   port, putanja, upit (`?x`, i sam `?`), fragment (`#x`, i sam `#`) i svaki `@` (korisnik, lozinka
   ili prazan userinfo). U poruci su samo šema i host, nikad korisnik ili lozinka.
2. `HUB_CENTRAL_ADMIN_ALLOW_HTTP=true` se odbija. Hub ovu promenljivu ne čita; proverava se da staging
   navika iz hotel-api-ja ne pređe u produkciju.
3. `HUB_ROOT_KEYSET` je postavljen i ispravan. Čita ga isti parser kao uparivanje
   (`@hotel/hub-protocol` `parseRootKeySet`): izlaz `GET https://admin.ald1n.com/v1/keys` (potpisan skup)
   ili goli `{issued_at, keys}`, kao JSON ili base64 tog JSON-a. Poruka navodi samo razlog
   (`root_keyset_invalid: …`).
4. Svaki ključ u `HUB_ROOT_KEYSET` (polje `public_key`) mora biti u listi
   `PRODUCTION_ROOT_PUBLIC_KEYS` u `packages/hub-protocol/src/production-root.ts` (ista lista kao za
   hotel-api; razmaci oko unosa se odsecaju, prazni unosi se ne broje). Staging koren ili test koren zato
   ne prolazi, ni pomešan sa produkcionim ključem. Poruka navodi `key_id` stranih ključeva.
5. `HUB_CENTRAL_ADMIN_TOKEN` i `HUB_INTERNAL_TOKEN` su postavljeni. Bez prvog je svaki tenant bez
   modula (javne rute 403 `module_not_licensed`), bez drugog hotel-hub-web ne dobija nijedan sajt.
6. `HUB_PAYMENT_PROVIDER` je prazan. Jedini postojeći provajder je probni `mock`
   (`apps/hotel-hub/src/payments/mock-payment.provider.ts`), pa se u produkciji odbija on i svaka druga
   vrednost. Prazno znači da je plaćanje karticom isključeno (503). Na stagingu `mock` i dalje radi.

## tenant-cli

`node dist/tenants/tenant-cli.js` ne prolazi kroz `main.ts`, pa okruženje proverava sam, pre nego što
otvori vezu sa bazom. Okruženje dolazi iz `HUB_ENV` ili iz zastavice `--env <production|staging|development>`
(bilo gde među argumentima). Bez oba se ne pokreće, ni kad su u okruženju produkcioni URL i ključevi.
Kad su oba zadata i razlikuju se, takođe se ne pokreće. Zatim važe iste provere kao za `main.ts`
(`assertHubProductionConfig`), pa sa `production` traži sve iz prethodnog odeljka.

U staging kontejneru compose već daje `HUB_ENV: staging`, pa `docker exec hotel-hub-api-claude node
dist/tenants/tenant-cli.js …` radi kao i pre. Odbijen poziv izlazi sa kodom 2 i porukom `tenant-cli failed: …`.

## Koren poverenja u produkciji

`PRODUCTION_ROOT_PUBLIC_KEYS` nosi jedini produkcioni koren Centralnog admina, pa `HUB_ENV=production` start ne
pada zbog praznog korena. Ako lista ostane prazna ili `HUB_ROOT_KEYSET` nosi ključ koji nije na njoj, start se
odbija porukom koja imenuje tu listu. `HUB_ROOT_KEYSET` mora nositi isti ključ. Pri rotaciji javne ključeve
dostavlja vlasnik iz CA go-live liste, tačka 9. Ključevi se ne preuzimaju automatski i ne izmišljaju se.

Novi ključevi se upisuju u `packages/hub-protocol/src/production-root.ts`: hub i hotel-api
čitaju tu jednu listu (oba `production-guard.spec.ts` to proveravaju), pa se ne mogu razići.

## Produkciona dopuna compose-a

Produkcija koristi staging `docker-compose.yml` sa drugim `-f` fajlom koji prepisuje okruženje huba:

```yaml
services:
  hub-api:
    environment:
      HUB_ENV: production
      HUB_CENTRAL_ADMIN_URL: ${CENTRAL_ADMIN_URL:-https://admin.ald1n.com}
```

Adresa Centralnog Admina je jedna promenljiva, `CENTRAL_ADMIN_URL`, zajednička za hotel-api i hub (vidi
`docs/produkcija-licenca.md`, „Adresa Centralnog Admina"). U produkciji se `HUB_CENTRAL_ADMIN_URL` iz env fajla
ne koristi: dopuna je izvodi iz `CENTRAL_ADMIN_URL`. Guard i dalje prihvata samo `https://admin.ald1n.com`.

`HUB_ROOT_KEYSET`, `HUB_CENTRAL_ADMIN_TOKEN` i `HUB_INTERNAL_TOKEN` i dalje dolaze imenom iz env fajla
produkcije. Blok je u `infrastructure/docker/docker-compose.production.yml`, zajedno sa blokom za hotel-api,
pa jedno pokretanje sa oba `-f` fajla prebacuje oba servisa u produkciju. `hub-web` dobija `HUB_ENV: production`,
iako ga danas ne čita. `apps/hotel-hub/src/production-compose.spec.ts` pada ako `hub-api` u tom fajlu izgubi
`HUB_ENV: production` ili produkcioni URL.

## Go-live lista

Obavezni koraci pre produkcije, zajednički za hotel-api i hub, su u `docs/produkcija-licenca.md`, odeljak
„Go-live lista": pinovani koren u `packages/hub-protocol/src/production-root.ts`, `HOTEL_ROOT_KEYSET` i
`HUB_ROOT_KEYSET`, pokretanje sa `docker-compose.production.yml` (`HOTEL_ENV` i `HUB_ENV` = `production`,
jedna `CENTRAL_ADMIN_URL`, podrazumevano `https://admin.ald1n.com`, za oba servisa), `HOTEL_SECRET_KEY`, tokeni huba i
kopija obe baze pre prvog starta.

## Licenca tenanata: prvo puštanje, povratak slike i povučen ključ

### Prvo puštanje posle `0009`

Posle `0009` nijedan red u `tenant_licence` nije `verified`, pa hub nema šta da drži: ako prva potpisana provera ne
uspe (Centralni admin bez potpisane provere, bez aktivnog ključa za potpis, pogrešan `HUB_ROOT_KEYSET`, sat), **svaki
tenant je `none`** dok prva provera ne uspe: sajtovi, booking, portal i plaćanja su zatvoreni. Zato pre deploy-a:

1. Centralni admin sa potpisanom proverom (Admin Panel PR #45 ili noviji) radi, i ima aktivan ključ za potpis
   (`GET /v1/keys` vraća skup sa aktivnim ključem; `POST /v1/licenses/check` ne vraća `503 no_signing_key`).
2. `HUB_ROOT_KEYSET` je postavljen u env fajlu (potpisan koren iz `GET /v1/keys`, kao za hotel-api).
3. Probna potpisana provera pre puštanja: na stagingu isti Centralni admin i isti koren, jedan tenant sa pravom
   licencom, `/health` huba posle prvog zahteva na sajt tenanta.
4. Posle deploy-a: posle 3 min (`STARTUP_GRACE_MS`) `/health` huba je 200 bez `licence_never_verified`; hub sam
   proverava jednog tenanta pri startu, pa ne treba čekati saobraćaj. Vidi „Provera posle starta" ispod.

### Prvo puštanje: `/health` 503 `licence_never_verified` je očekivan

Hub vraća 503 `licence_never_verified` kad postoji bar jedan tenant, a nijedan red u `tenant_licence` nije `verified`
(`TenantLicenceService.neverVerified`). Posle migracije `0009` svi redovi počinju sa `verified = false`, pa to važi za
svaki hub koji već ima tenante, dok prva potpisana provera ne uspe. Hub bez ijednog tenanta (nov hub pre
`tenant-cli create`) vraća 200.

- Prva 3 min posle starta (`STARTUP_GRACE_MS`) odgovor je 200, a razlog stoji u telu. 503 se vidi najranije posle toga.
- Hub sam proverava jednog tenanta odmah pri startu i na svakih 5 min, pa 503 nestaje bez saobraćaja čim Centralni
  admin odgovori potpisom koji hub prihvata. Kad je sve podešeno, prva provera uspeva za nekoliko sekundi i 503 se
  uopšte ne vidi; vidi se samo dok prva provera ne uspeva (npr. Centralni admin još nije ažuriran). Tačno vreme nije
  merenjem proveravano.
- Ako 503 traje duže od 10 min posle starta (grace plus dve probe), uzrok je podešavanje, ne očekivano stanje: čitati
  `adminPanel.message` u telu i `docker logs hotel-hub-api-claude`. Uzroci su pogrešan `HUB_ROOT_KEYSET`, sat servera,
  pogrešan URL ili Centralni admin bez potpisane provere ili bez aktivnog ključa za potpis.
- 503 `credential_refused` je druga stvar i nije prolazan: Centralni admin odbija `HUB_CENTRAL_ADMIN_TOKEN`.
- Ne pušta se saobraćaj niti se menja `verified` ručno da bi se 503 ugasio.

### Provera posle starta

Prva 3 min posle starta (`STARTUP_GRACE_MS`) hub na `/health` imenuje grešku licence, ali odgovara 200. Zato
`docker compose up --wait` prolazi pre nego što bi se `unhealthy` uopšte mogao pojaviti. Na stagingu
`infrastructure/nas/deploy.sh` zato na kraju pokreće `infrastructure/nas/hub-health.sh`: čeka `POST_GRACE_WAIT`
sekundi (240 kad promenljiva nije postavljena; postavljena a prazna se odbija) i jednom čita `/health` huba. Prolazi samo 200 sa tačno `{"status":"ok"}`; 200 sa
upozorenjem (`adminPanel`, odbijen token), drugi status ili restart `hub-api` tokom čekanja (startni rok tada kreće
ispočetka, pa 200 ništa ne dokazuje) ispisuju razlog i izlaze sa 1. `POST_GRACE_WAIT` mora biti `0` (preskače
proveru) ili ceo broj sekundi od najmanje 180; drugu vrednost `deploy.sh` odbija pre nego što išta dira na NAS-u.
Ništa se ne vraća; kontejneri ostaju kako su pušteni. U produkciji, ili kad je `POST_GRACE_WAIT=0`, to je ručni
korak: 4 min posle poslednjeg starta `hub-api` pročitati `/health` huba (`curl -s http://127.0.0.1:4210/health` na
hostu) i očekivati tačno `{"status":"ok"}`. Inače je razlog u telu (`reason`, `adminPanel`), a lek u odeljcima ispod.

### Povučen ili rotiran ključ

Hub veruje samo ključevima do kojih stigne od `HUB_ROOT_KEYSET` kroz `GET /v1/keys?since=`. Kad Centralni admin
povuče ključ ili zameni koren, odgovori potpisani novim ključem do kog lanac ne vodi se odbijaju („Potpis … nije
prihvaćen" na `/health`), a tenanti drže poslednje provereno stanje do svog `grace_until`. Lek: novi potpisan koren
iz `GET /v1/keys` upisati u `HUB_ROOT_KEYSET` (i u `PRODUCTION_ROOT_PUBLIC_KEYS` ako se promenio koren), pa restart
`hub-api`.

### Povratak slike posle migracija `0009` i `0010`

Migracije se ne vraćaju: kolone `verified` (`0009`) i `received_at` (`0010`) ostaju, a starija slika ih ne čita.
Starija slika (pre `0009`) upisuje nepotpisane odgovore. Novi red dobija `verified = false` (podrazumevano) i nova
slika ga nikad ne čita. Ali `ON CONFLICT … DO UPDATE` starije slike ne dira `verified`: red koji je već bio
`verified = true` dobija nepotpisan sadržaj, a ostaje označen kao proveren. Zato, pre nego što se posle povratka
ponovo pusti nova slika, vlasnik u bazi huba izvrši
`UPDATE tenant_licence SET verified = false;` (kroz `docker exec` u kontejner baze huba). Tako se svaki red ponovo
proverava, a do prvog potpisanog odgovora tenant je `none` (isto kao prvo puštanje posle `0009`, gore). Slika
između `0009` i `0010` ne upisuje `received_at`: postojeća vrednost ostaje stara, pa je prozor od 5 min za
`active` bez datuma kraći dok sledeća provera ne upiše novu. To ne otvara ništa što ne bi trebalo.

## Testovi

- `apps/hotel-hub/src/production-guard.spec.ts`: sva pravila gore, pojedinačno. Svaki odbijeni slučaj
  menja jednu vrednost prihvaćenog produkcionog okruženja.
- `apps/hotel-hub/src/production-compose.spec.ts`: produkciona dopuna compose-a daje `hub-api` servisu
  `HUB_ENV: production` i produkcioni URL.
- `apps/hotel-hub/src/tenants/tenant-cli.spec.ts`: bez `--env` i `HUB_ENV` uz produkcione ključeve
  odbijeno; `--env production` sa ispravnim okruženjem prolazi; staging i development prolaze; razlika
  `--env`/`HUB_ENV` i prazna zastavica odbijeni.
- `apps/hotel-hub/test/boot.e2e-spec.ts`: pokreće izgrađeni `dist/main.js` bez `HUB_ENV` i sa
  `HUB_ENV=production` i staging URL-om. Proces ostaje živ, `/health` vraća 503, a log ne sadrži token.
