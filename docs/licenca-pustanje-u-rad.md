# Kako se licenca hotela pušta u rad

Vodič za vlasnika. Sastavljen 22.12.2026 prema kodu i dokumentima u repou; ništa od ovoga nije izvršeno na živom
sistemu, pa je ono što nisam mogao da potvrdim u izvoru označeno sa „nepotvrđeno". Detalji: `docs/produkcija-licenca.md`,
`docs/produkcija-hub.md`, `docs/contracts/admin-panel.md`. Adresa servera ispod je `<NAS>` (staging), a `<env fajl>` je
env fajl instalacije.

Pre svega: lista `PRODUCTION_ROOT_PUBLIC_KEYS` u `packages/hub-protocol/src/production-root.ts` nosi od 2026-12-26 jedini
produkcioni koren (key_id `sig-20261224004300-Q23U3T`, potvrdio vlasnik). Posle svake rotacije u Admin UI dodaje se novi
ključ u listu (korak 2). Staging taj uslov nema.

## 1. Šta radite, redom

**Korak 1. Plan i aktivacioni kod u Centralnom adminu** (staging `http://<NAS>:4100`, produkcija `https://admin.ald1n.com`).
Proizvod `hotel`, plan sa modulima i limitima `rooms` **i** `users` (bez `users` svako dodavanje osoblja je 403
`limit_exceeded`), pretplata, instalacija u pretplati i aktivacioni kod. Kod je jednokratan. Za sajt, portal i plaćanje na
hubu plan nosi `hotel.booking_engine`, `hotel.website`, `hotel.guest_portal`, `hotel.card_payments` i limite
`website_languages` i `gallery_storage_gb`. Za hub vam treba i servisni token uloge `hosted_service` za proizvod `hotel`
(prikazuje se jednom) i ID klijenta. Gde se ID klijenta vidi u Centralnom adminu: nepotvrđeno.

**Korak 2. Ključevi u env fajlu.** Vrednosti ne ispisujte i ne šaljite u repo ni u čet.

| Ključ | Odakle dolazi | Ko ga upisuje |
|---|---|---|
| `HOTEL_ROOT_KEYSET` | izlaz `GET <adresa centra>/v1/keys`, base64 u jednom redu (`base64 -w0`) | produkcija: vi; staging: `hotel-env.sh` sam, jednom |
| `HUB_ROOT_KEYSET` | isti izlaz kao gore | vi (`hotel-env.sh` ga ne dopisuje ni na stagingu) |
| javni ključevi iz tog izlaza (`keys[].public_key`) | isti izlaz | ulaze u `PRODUCTION_ROOT_PUBLIC_KEYS`, pa commit i nova slika (samo produkcija) |
| `HOTEL_SECRET_KEY` | 32 nasumična bajta, base64url, napravljena jednom na mašini instalacije | produkcija: vi; staging: `hotel-env.sh`. Ne menja se posle aktivacije |
| `HUB_CENTRAL_ADMIN_TOKEN` | `hosted_service` token iz Centralnog admina | vi |
| `HUB_INTERNAL_TOKEN` | 32 nasumična bajta, base64url | produkcija: vi; staging: `hotel-env.sh` |
| `CENTRAL_ADMIN_URL`, `HUB_CENTRAL_ADMIN_URL` | produkcija: ne upisujete, dopuna compose-a ih izvodi iz konstante `https://admin.ald1n.com`; staging: adresa `http://<NAS>:4100` uz `CENTRAL_ADMIN_ALLOW_HTTP=true` | staging env |
| `HOTEL_ENV`, `HUB_ENV` | produkcija: `production` postavlja dopuna compose-a | compose |

**Samo produkcija:** `PRODUCTION_ROOT_PUBLIC_KEYS` u `packages/hub-protocol/src/production-root.ts` već nosi
jedini produkcioni koren Centralnog admina, pa produkcioni start ne pada zbog praznog korena. `HOTEL_ROOT_KEYSET`
(i `HUB_ROOT_KEYSET`) mora nositi isti ključ. Pri rotaciji dopunite listu javnim ključevima iz izlaza
`GET /v1/keys` (`keys[].public_key`), commitujte i napravite novu sliku.

Svaka druga adresa centra od `https://admin.ald1n.com` u produkciji zaustavlja start. `HUB_PAYMENT_PROVIDER` ostaje prazan.
Nasumična vrednost: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` direktno u env fajl.

**Korak 3. Kopija obe baze i pokretanje.** Pre prvog starta nove slike `pg_dump` obe baze kroz `docker exec` (u produkciji
nije automatski). Produkcija se pokreće uvek sa oba fajla:
`docker compose -f infrastructure/docker/docker-compose.yml -f infrastructure/docker/docker-compose.production.yml --env-file <env fajl> up -d ...`.
Staging: `bash infrastructure/nas/deploy.sh`.

**Korak 4. Aktivacija kodom.** Kod za prvo podešavanje je u logu API-ja:
`docker logs hotel-api-claude 2>&1 | grep "Kod za prvo podešavanje"`. U recepciji otvorite `/aktivacija`: korak „1. Aktivacija"
traži kod za prvo podešavanje i aktivacioni kod iz Centralnog admina; zatim podaci objekta i vlasnika, pa prvi kod iz
aplikacije za autentifikaciju. Aktivacija nije na ekranu Licenca, taj ekran je samo pregled. Posle potvrde TOTP-a
`/aktivacija` je zatvoren (410 `setup_done`).

**Korak 5. Veza sa hubom.** U kontejneru huba:
`docker exec hotel-hub-api-claude node dist/tenants/tenant-cli.js create --client-id <uuid> --slug <slug>`.
Ispisuje jednokratni kod za uparivanje, važi 24 h. Zatim kao vlasnik u recepciji `/podesavanja/hub`: adresa huba i kod,
„Upari". Instalacija mora biti već aktivirana (inače 409 `not_activated`).

## 2. Provera da radi

| Šta | Kako | Očekivano |
|---|---|---|
| API živ | `GET /health` hotel-api | 200. Ako je 503, `docker logs hotel-api-claude` navodi razlog („Produkcioni start odbijen (HOTEL_ENV=production):") |
| Okruženje | `docker exec hotel-api-claude printenv HOTEL_ENV CENTRAL_ADMIN_URL CENTRAL_ADMIN_ALLOW_HTTP` | `production`, `https://admin.ald1n.com`, `false` |
| Licenca | prijavljeni korisnik, `GET /licence` (u pregledaču `/api/licence`) | `activated: true`, `state: "VALID"`, `modules` sa svim modulima plana, `validUntil` |
| Ekran | `/podesavanja/licenca` (vlasnik, menadžer) | ID instalacije, moduli, limiti sa potrošnjom (`rooms`, `users`), poslednji kontakt ne stariji od nekoliko minuta (heartbeat na 5 min), bez upozorenja o podacima o radu |
| Centar | Centralni admin | vidi heartbeat instalacije |
| Hub | na hostu `curl -s http://127.0.0.1:4210/health`, 4 min posle poslednjeg starta `hub-api` | tačno `{"status":"ok"}`. Prva 3 min je uvek 200, pa to ništa ne dokazuje |
| Veza | `/podesavanja/hub` | uparena i povezana, bez razloga greške |
| Moduli na hubu | ako javni sajt ili portal odgovara 403 `module_not_licensed`, plan nema modul | keš do 5 min posle izmene plana |

Opciono, samo na stagingu sa probnim klijentom, nikad na pravim podacima: suspendujte pretplatu u Centralnom adminu i posle
najviše 5 min proverite da hub zatvara tenanta (sajt „Sajt je privremeno nedostupan.", portal i plaćanje 404). Vratite pretplatu.
Ovaj test nisam pokretao; ponašanje je iz `docs/contracts/admin-panel.md`.

## 3. Kad nešto ne radi

| Simptom | Uzrok | Šta uraditi |
|---|---|---|
| Aktivacija 503 `licensing_not_configured` | `CENTRAL_ADMIN_URL`, `HOTEL_ROOT_KEYSET` ili `HOTEL_SECRET_KEY` nedostaje | dopisati u env fajl, restart |
| Aktivacija 422 `activation_refused` (`parentCode`) | Centralni admin je odbio kod: već iskorišćen ili pogrešan | novi aktivacioni kod iz Centralnog admina |
| Aktivacija 503 `central_admin_unavailable` | centar nedostupan; kod je verovatno još važeći | ponoviti kasnije |
| Aktivacija 422 `activation_rejected` (`wrong_product` i drugi) | dobijena licenca nije prošla proveru, ništa nije sačuvano | kod mora biti za proizvod `hotel`; inače podrška |
| 409 `already_activated` | instalacija je već aktivirana | ništa, kod se ne ponavlja. Ako je ključ izgubljen: odeljak 4 |
| `INVALID` `clock_rollback` | sat servera je pomeren unazad | ispraviti vreme (NTP). Sa vezom prolazi kad stigne sveže potpisana licenca, rok „oko sat" nije potvrđen; ako ostane, podrška |
| `INVALID` `expired_keyset` | isteklo poverenje u skup ključeva, noviji nije stigao | proveriti vezu sa centrom, hotel sam traži noviji skup; ako ostane, podrška |
| `INVALID` `unknown_key` | licenca potpisana ključem koji instalacija ne poznaje | hotel sam traži ključeve; ako ostane, podrška. Da li je uzrok pogrešan `HOTEL_ROOT_KEYSET`: nepotvrđeno |
| `INVALID` `wrong_product` | licenca nije za proizvod `hotel` | podrška |
| `INVALID` `licensing_not_configured` | `HOTEL_ROOT_KEYSET` nedostaje | upisati, restart |
| `INVALID` bez poznatog razloga (npr. `memory_corrupt`) | ekran piše opštu poruku | podrška |
| Poslednji kontakt star, licenca se ne obnavlja | nema `CENTRAL_ADMIN_URL`, ili se `HOTEL_SECRET_KEY` ne poklapa (log: „The installation key cannot be opened") | vratiti pravu vrednost; izgubljen ključ: odeljak 4 |
| `GRACE` | licenca je istekla, sve radi do `graceUntil` | produžiti pretplatu; hotel traži obnovu posle polovine trajanja licence |
| Istekla (`EXPIRED`), `safe_mode` | posle `graceUntil` rade pregled, odjava gostiju, naplata, računi, zatvaranje dana i izveštaji; nove rezervacije, prijave, zaduženja i podešavanja ne rade | produžiti pretplatu |
| Istekla, `hard_lock` | ne radi ništa osim prijave i obaveštenja | produžiti pretplatu |
| Hub: sajt, portal, plaćanje posle isteka | pravi istek: čitanje ostaje, nove rezervacije, prijava gosta i početak plaćanja su 403 | produžiti pretplatu |
| Hub: `suspended` ili `none` | sve zaključano: sajt „privremeno nedostupan", portal i plaćanje 404 | proveriti pretplatu. Potpisan `none` daje i ponovna aktivacija bez novog uparivanja |
| Hub 403 `module_not_licensed` | plan nema modul, ili hub nema `HUB_CENTRAL_ADMIN_TOKEN` | dodati modul u plan (do 5 min), proveriti token |
| „Uparite instalaciju ponovo" (`hub_refused`), `hub_pairing_failed` | hub odbija pristupni ključ ili kod (važi jednom, 24 h) | `tenant-cli rotate-code --slug <slug>`, pa `/podesavanja/hub` |
| `credential_unreadable` | promenjen `HOTEL_SECRET_KEY` | vratiti staru vrednost ili ponovo upariti |
| `hub_not_licensed` | licenca nije aktivna na hubu | podrška |
| Hub `/health` 503 `credential_refused` | Centralni admin odbija `HUB_CENTRAL_ADMIN_TOKEN` (401/403) | ispraviti token, restart `hub-api` |
| Hub `/health` 503 `licence_never_verified` duže od 10 min | pogrešan `HUB_ROOT_KEYSET`, sat servera, pogrešna adresa ili centar bez potpisane provere; razlog je u `adminPanel.message` i u logu | ispraviti, restart `hub-api`; ne menjati bazu ručno |
| Hub `/health` 200 sa `adminPanel` | centar ne odgovara ili odbija potpis; tenanti drže poslednje provereno stanje do `graceUntil` | pročitati `message` |

## 4. Ponovna aktivacija podešene instalacije

Kada: `HOTEL_SECRET_KEY` je izgubljen ili promenjen, a stara vrednost ne može da se vrati (log „The installation key
cannot be opened", heartbeat i obnova staju, licenca prelazi u `GRACE` pa `EXPIRED`), ili je baza vraćena bez reda
`installation_licence`. Posle potvrde TOTP-a `/aktivacija` je 410, pa ovo ide komandom u kontejneru API-ja. Ako stara
vrednost ključa postoji, vratite nju: ista instalacija nastavlja, bez novog koda i bez novog uparivanja sa hubom.

Centralni admin ne izdaje nov kod za postojeću instalaciju. Kod nastaje samo uz novu instalaciju u stanju `pending`,
važi jednom i do roka, a aktivna instalacija kod ne prima (`installation_not_pending`). Ponovna aktivacija je zato nova
instalacija u istoj pretplati, sa novim ID-jem instalacije.

Isti ključ šifruje i druge podatke u bazi, koji uz nov ključ ostaju nečitljivi i ova komanda ih ne vraća: brojeve
ličnih dokumenata gostiju (`guests.service.ts`), podatke onlajn prijave sa portala (`guest-portal.service.ts`), adrese
iCal feedova (`ical-feeds.service.ts`, upisuju se ponovo u podešavanjima kanala) i kredencijal huba (korak 8). Zato je
vraćanje stare vrednosti ključa uvek prvi izbor.

1. **Vlasnik, Centralni admin.** U istoj pretplati napravite novu instalaciju i uzmite njen aktivacioni kod. Staru
   instalaciju opozovite tek posle koraka 8: hub posle opoziva odmah zatvara sajt, booking, portal i plaćanja tenanta.
   Samo ako nova instalacija ne može da se napravi zbog limita `installations` (409 `installation_limit`), opozovite
   staru prvo (opozvana oslobađa mesto) i računajte da je hub zatvoren do koraka 8.
2. **Operater, samo ako se ključ menja.** Nova nasumična vrednost `HOTEL_SECRET_KEY` u env fajlu (vrednost se ne ispisuje),
   pa ponovo podignite samo `api` (web ostaje kako radi; `deploy.sh` bi dok recepcija radi na 4202 pokušao i `web`):
   `/usr/local/bin/docker compose -f /volume1/ci/hotel/deploy/infrastructure/docker/docker-compose.yml --env-file /volume1/ci/hotel/hotel.env up -d --no-deps --wait api`.
   Compose vidi promenjeno okruženje i pravi `hotel-api-claude` ponovo. `docker exec` vidi okruženje kontejnera, ne env
   fajl, pa komanda iz koraka 5 bez ovoga radi sa starim ključem.
3. **Operater, kopija reda licence.** Pre brisanja, na NAS-u, izvoz samo te tabele:
   ```
   umask 077
   F=/volume1/ci/hotel/backup/installation_licence-pre-reaktivacije-$(date -u +%Y%m%dT%H%M%SZ).sql
   echo "$F"
   docker exec hotel-postgres-claude sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --data-only -t installation_licence' > "$F"
   grep -q 'COPY public.installation_licence' "$F" && tail -n 5 "$F" | grep -q 'PostgreSQL database dump complete' && echo 'kopija u redu'
   ```
   Zapišite ime koje ispiše `echo "$F"`: treba za vraćanje, a nova SSH sesija promenljivu nema. Datum i vreme (UTC) u
   imenu znače da ponovljen izvoz ne prepisuje dobru kopiju.
   Bez ispisa `kopija u redu` ne idite dalje: prazan ili prekinut izvoz takođe napravi fajl. Ime ne završava na `.sql.gz`, pa ga
   čišćenje `backup-db.sh` (zadržava 3 najnovija `*.sql.gz`) ne briše. Fajl sadrži šifrovan ključ instalacije; čuva se kao
   ostale kopije baze.
   **Vraćanje** (npr. stara vrednost ključa ipak nađena, a nova aktivacija nije urađena ili se odbacuje), pa restart API-ja
   iz koraka 6. `F` je ime zapisano u koraku 3:
   ```
   F=<ime zapisano u koraku 3>
   : "${F:?postavi F na ime kopije iz koraka 3}" && grep -q 'COPY public.installation_licence' "$F" && tail -n 5 "$F" | grep -q 'PostgreSQL database dump complete' \
     && { echo 'DELETE FROM installation_licence;'; cat "$F"; } \
     | docker exec -i hotel-postgres-claude sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" --single-transaction -v ON_ERROR_STOP=1'
   ```
   Bez `F` komanda staje pre ičega, a kopija koja ne prođe proveru ne briše red. `DELETE` i vraćanje idu u jednoj
   transakciji: greška ostavlja tabelu kakva je bila.
4. **Operater, samo ako red postoji.** Komanda iz koraka 5 ništa ne briše: dok red postoji odgovara `already_activated`,
   centar ne zove i kod ostaje nepotrošen. Brisanje:
   `docker exec hotel-postgres-claude sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DELETE FROM installation_licence"'`.
   Sa redom odlaze i šifrovani ključ, brojač heartbeat-a, cilj ažuriranja i oznaka opoziva stare instalacije; nova
   instalacija počinje od nule. Korisnici, sesije i podaci hotela ostaju.
5. **Operater, aktivacija.** `docker exec -i hotel-api-claude node dist/licensing/reactivate-cli.js --code-stdin`, nalepite kod,
   Enter, pa Ctrl-D. Ovo je podrazumevani način. Bez `-i` kod ne stiže. `--code <kod>` je samo rezerva: kod se tada vidi u
   listi procesa (`ps`) na NAS-u i u kontejneru dok komanda radi, i ostaje u istoriji shell-a.
   Izlazni kodovi: **0** aktivirano; **1** ništa nije upisano (prvo podešavanje nije završeno, `HOTEL_SECRET_KEY`
   nedostaje ili nije ispravan, produkciona provera pri startu ne prolazi, red iz koraka 4 postoji, ili je centar odbio
   kod, navodeći samo njegov kod: `activation_code_unknown`, `activation_code_used`, `subscription_not_live`,
   `installation_not_pending`); **2** pogrešni argumenti (usage); **3** aktivacija je upisana (red postoji, kod je
   potrošen), ali čitanje stanja posle nje nije uspelo: ne ponavljajte komandu, idite na korake 6 i 7. Uspeh ispisuje
   ID nove instalacije, stanje licence i rokove; kod, ključ i odgovor centra se nikad ne ispisuju. Audit: `installation.activate`.
6. **Restart API-ja.** API koji radi drži staro stanje u memoriji dok se ne pokrene ponovo: `docker restart hotel-api-claude`,
   u vreme koje vlasnik odobri (Container Manager za zaustavljanje šalje obaveštenje).
7. **Provera.** `GET /licence`: `activated: true`, `state: "VALID"`, moduli plana. Ekran `/podesavanja/licenca` pokazuje
   nov ID instalacije, a Centralni admin heartbeat nove instalacije u roku od 5 min.
8. **Hub.** Hub novu instalaciju ne poznaje (potpisan `none`, a kredencijal huba je šifrovan starim ključem): 
   `docker exec hotel-hub-api-claude node dist/tenants/tenant-cli.js rotate-code --slug <slug>`, pa u recepciji `/podesavanja/hub` ponovo „Upari". Hub tada opoziva staru instalaciju tenanta i upisuje novu
   (`tenants.service.ts`, `pair`; licenca mora biti istog klijenta), a recepcija prepisuje svoj kredencijal i stari ne čita.
   Zatim opozovite staru instalaciju u Centralnom adminu, ako to niste uradili u koraku 1.

Ako centar prihvati kod, a hotel odbije dobijenu licencu (`activation_rejected`), kod je potrošen i u Centralnom adminu
ostaje aktivna instalacija bez hotela: opozovite je i napravite novu (korak 1).

Nepotvrđeno u ovom vodiču: gde se u Centralnom adminu vidi ID klijenta, imena kontejnera u `infrastructure/hosted` (ovde su imena iz `docker-compose.yml`), i da li je ijedan
korak izvršen na živom sistemu.
