# Istek licence staging instalacije 87c686a5

Datum: 2026-12-20. Grana `phase-lic3-expiry` (iz `origin/master` 68a96c6).

## Ukratko

Kod dokazuje grešku: hotel nikad nije sam tražio obnovu licence. Admin Panel produžava zakup samo kad instalacija
pozove `GET /v1/license`, a hotel tu rutu zove samo kad heartbeat javi noviju reviziju. Heartbeat noviju reviziju
javlja samo posle izmene pretplate ili rotacije ključeva. Bez takve izmene svaka licenca ističe 30 dana posle
poslednjeg izdavanja, a posle još 7 dana grace-a prelazi u `EXPIRED`. Recepcija pre toga nije dobijala nikakvo
upozorenje: baner se pojavljivao tek u grace-u.

Da li je baš ova greška oborila 87c686a5, ili je istekao plaćeni period pretplate, kod ne može da kaže. To razlikuju
podaci iz Admin Panel UI-ja (vidi „Komande za vlasnika", korak 3). Vremenska linija ispod ostavlja oba objašnjenja
mogućim.

Popravljeno u ovoj grani: hotel sada sam traži obnovu od pola trajanja licence, sa razmakom 5/10/20/40/60 min posle
neuspeha. `GET /licence` vraća broj preostalih dana, prag upozorenja (14, 7, 1) i poslednji pokušaj obnove, a baner u
recepciji upozorava svaku ulogu, kaže ko treba da reaguje i tačno šta posle isteka radi.

## Uzrok, iz koda

Strana Admin Panela (repo samo za čitanje, lokalni `master`; postavljeni staging može biti stariji):

- `D:\Claude\Admin Panel\apps\admin-api\src\installation-api\installation-api.service.ts:69-88`:
  `currentLicense()` (ruta `GET /v1/license`) jedino je mesto gde se zakup obnavlja (`refreshDue`, red 50-67:
  pretplata `trial`/`active`/`past_due`, manje od pola trajanja licence, `valid_until` pre kraja perioda).
- Isti fajl, red 106-125: `heartbeat()` upisuje `lastHeartbeatAt` i vraća `max(revision)`. Ne obnavlja.
- `apps/admin-worker/src/main.ts:67`: worker izdaje licencu samo za događaje iz outbox-a (izmena pretplate), ne po
  rasporedu. Drugih poziva `issueLicense` nema (osim aktivacije, `installations.service.ts:233`).
- `apps/admin-api/src/licenses/license-issuer.ts:72-84` i `db/migrations/0001_init.sql:130-131`: zakup je
  `lease_days` (podrazumevano 30), grace `grace_days` (podrazumevano 7).

Strana hotela, pre popravke (`apps/hotel-api/src/licensing/licence.service.ts` na 68a96c6):

- Red 359-362: `fetchLicence` samo kad je `latestRevision > heldRevision`. Ovo je greška.
- Red 123-136 i 23: heartbeat radi (prvi odmah pri `start()`, zatim na 5 min), a `start-services.ts:24` ga pokreće
  posle migracija. Heartbeat, dakle, radi, ali ne vodi do obnove.
- Red 350-353: `ParentRefusal` i `ParentUnavailable` se samo loguju (`Heartbeat not answered`), sledeći heartbeat
  pokušava ponovo. Gašenja na grešku nema; backoff ne postoji, ali ni ne treba (5 min je dovoljno retko).

Posledica: od aktivacije (ili poslednje izmene plana, npr. dodavanja modula za fazu 2/3) licenca važi 30 dana, grace
7 dana, pa `EXPIRED`. Rok licence (30 dana) nije kraći od intervala heartbeat-a; problem je što heartbeat ne traži
obnovu.

Šta kod ne može da presudi: da li je istekao i plaćeni period pretplate (`currentPeriodEnd`). Tada `refreshDue`
vraća `false` i nijedna popravka hotela ne pomaže; pretplatu produžava vlasnik u Admin Panelu. Kako se to razlikuje,
vidi „Komande za vlasnika".

## Vremenska linija (iz git istorije i izveštaja)

| Datum | Događaj | Šta kaže o licenci |
|---|---|---|
| 2026-10-26 | lozinke u `hotel.env`, početak faze 1a na stagingu | aktivacija je posle ovoga |
| 2026-11-13 | `e8693c6`, `da56a76`: beleške o sigurnom režimu 1b na stagingu | |
| 2026-12-08 | izveštaj faze 2: plan mora da nosi module faze 2 | izmena plana bi izdala novu licencu sa novim zakupom |
| 2026-12-09 | `d637b9c`, `de69df8`: demo podaci upisani na staging | upis je radio, pa licenca tog dana nije bila `EXPIRED` |
| 2026-12-20 | licenca istekla | |

Ako je poslednje izdavanje bilo pre otprilike 2026-11-13 (aktivacija ili izmena plana iz faze 1b), zakup bez obnove
daje tačno ovu sliku: `VALID` ili `GRACE` 9. decembra, isteklo do 20. decembra. Ako su moduli faze 2 dodati planu
oko 8. decembra i to je izdalo novu licencu, ona bi važila do početka januara, pa bi uzrok bio kraj plaćenog
perioda (ili probne pretplate). Repo ne beleži kada je plan menjan ni kada je pretplata počela.

## Šta je popravljeno

1. Obnova (`apps/hotel-api/src/licensing/licence.service.ts`):
   - `renewalDue()` (red 61): strogo posle polovine trajanja držane licence, isto kao `refreshDue` u Admin Panelu
     (`valid_until - now < span / 2`).
   - `runHeartbeat()` (red 427-455): `GET /v1/license` kad je revizija novija **ili** `renewalDue`.
   - Razmak posle neuspeha (`RENEWAL_BACKOFF_MS`, red 72; primena red 441-452): posle 1., 2., 3., 4. neuspešnog
     preuzimanja zaredom čeka se 5, 10, 20, 40 min, zatim po 1 h. Neuspeh je mrežna greška ili 5xx, odbijanje 4xx,
     `304` dok je obnova na redu (Admin Panel nije izdao novi zakup) i licenca koja ne prolazi proveru. Revizija koju
     Admin Panel objavi posle poslednjeg neuspeha (vlasnik je platio) preuzima se odmah, bez čekanja. Heartbeat i dalje
     ide na 5 min; samo dodatni `GET` se proređuje.
   - Na neuspeh držana licenca ostaje netaknuta (`fetchLicence`, red 473, vraća razlog i ništa ne upisuje).
2. `GET /licence` (`LicenceSnapshot`): `expiryMode` (`safe_mode`/`hard_lock`, za VALID, GRACE i EXPIRED); samo za
   VALID `daysLeft` (celi dani do `validUntil`, naviše) i `expiryWarning` (`14`, `7`, `1` ili `null`); `renewal`
   (red 251) kad je od starta API-ja bilo pokušaja: `lastAttemptAt`, `ok`, `error` (`unavailable`, `refused`,
   `not_renewed`, `invalid_licence`) i `nextAttemptAt` posle neuspelog preuzimanja. `renewal` je u memoriji procesa i
   posle restarta je prazno.
3. Baner (`apps/hotel-web/src/components/licence-banner.tsx`), vidljiv svim ulogama na svakom ekranu sa `AppShell`,
   osvežava se na 5 min i kad tab ponovo postane vidljiv:
   - 14 i 7 dana: „Licenca ističe za N dana (datum)." Dugme „Sakrij do sutra" ga sakriva do kraja dana (po zoni
     objekta, `localStorage`); fokus prelazi na skrivenu belešku „Upozorenje o licenci je sakriveno do sutra." na
     mestu banera, pa Tab nastavlja na stranicu. Novi prag istog dana se ipak prikazuje.
   - Poslednja 24 sata: „Licenca ističe za manje od 24 sata (datum i vreme)." (ne „1 dan" ni „0 dana"); crveni
     `role="alert"`, bez dugmeta, i sačuvano sakrivanje ga ne skriva.
   - Posle isteka tekst prati stvarnu listu `SAFE_MODE_ALLOWED` (`safe-mode.ts`): u `safe_mode` pregled, odjava gostiju,
     naplata, izdavanje računa i zatvaranje dana rade; nove rezervacije, prijave gostiju, zaduženja i izmene podešavanja
     ne. U `hard_lock` čuvar odbija sve licencirane rute, pa baner kaže da ne radi ni pregled. GRACE kaže isto za
     vreme posle `graceUntil`. Nepoznat režim se prikazuje kao `hard_lock` (resolver ga tako i tretira).
   - Vlasnik i menadžer: „Obnovite pretplatu kod dobavljača sistema. Kad je obnovljena, hotel preuzima novu licencu pri
     sledećoj proveri (na svakih 5 minuta), ako je Centralni admin dostupan." Ostali: „Obavestite vlasnika ili
     menadžera." Obećanja „u roku od 5 minuta" više nema.
   - Neuspeo poslednji pokušaj: „Poslednja provera licence <vreme> nije uspela: <razlog>. Sledeća provera oko <vreme>."
4. Lažni Admin Panel (`apps/hotel-api/test/fake-central-admin.ts`) sada je verna kopija pravila obnove (vidi sledeće
   poglavlje): zakup produžava samo `GET /v1/license`, heartbeat ništa; sat Admin Panela (`setNow`), kraj perioda
   (`setPeriodEnd`), plaćanje (`renewSubscription`, kao outbox `subscription.changed`) i kvar samo na `GET`
   (`setLicenceFault`: 503 ili izmenjen potpis) kontroliše test, ne `Date.now()`.
5. Ugovor `docs/contracts/admin-panel.md`: gde i kada Admin Panel obnavlja zakup i kako ga hotel traži.

## Ugovor obnove u Admin Panelu (dokaz, samo čitanje, lokalni `master`)

| Šta | Admin Panel fajl:linija | U lažnom Admin Panelu |
|---|---|---|
| Ruta: `GET /v1/license`, guard `InstallationThrottlerGuard` + `InstallationAuthGuard` (potpisan zahtev: `X-Installation-Id`, `X-Timestamp`, `X-Nonce`, `X-Signature`) | `apps/admin-api/src/installation-api/installation-api.controller.ts:20-31` | ista putanja, provera potpisa (`authenticate`) |
| Obnova samo ovde, pre poređenja ETag-a; `ETag: "<revizija>"`, `Cache-Control: private, no-cache`, `304` kad se poklapa | `installation-api.controller.ts:31-44` | isto, obnova pre poređenja |
| Kada se obnavlja: status `trial`/`active`/`past_due`, `valid_until` pre `currentPeriodEnd`, `valid_until - now < (valid_until - issued_at) / 2` | `apps/admin-api/src/installation-api/installation-api.service.ts:14, 50-67, 69-88` | isti uslov (status je uvek `active`) |
| Heartbeat: telo tačno `{version}`, upisuje `lastHeartbeatAt`, vraća `{serverTime, latestRevision = max(revision)}`, ne obnavlja | `installation-api.service.ts:106-125` | isto |
| Novi zakup: `issued_at = now`, `valid_until = min(now + lease_days, currentPeriodEnd)`, `grace_until = valid_until + grace_days` | `apps/admin-api/src/licenses/license-issuer.ts:66-84, 105-107` | isto (bez skraćivanja na 90 dana, 30 + 7 je ispod) |
| Podrazumevano `lease_days` 30, `grace_days` 7 | `apps/admin-api/src/db/migrations/0001_init.sql:130-131` | `LEASE_DAYS`, `GRACE_DAYS` |
| Plaćanje: worker izdaje licencu za događaj iz outbox-a, ne po rasporedu | `apps/admin-worker/src/main.ts:67` | `renewSubscription` |
| Limit zahteva instalacije | `apps/admin-api/src/common/rate-limit.ts:24` (`INSTALLATION_LIMIT` 120) | nije modelovan |

Odgovor `GET /v1/license` je goli potpisan envelope `{format, key_id, payload, signature}`; polja zakupa su
`payload.issued_at`, `payload.valid_until`, `payload.grace_until`, `payload.expiry_mode`.

## Testovi i mutacije koje hvataju

Testovi su napisani, ali nisu pokrenuti (na računaru nema `pnpm install`), pa ni mutacije nisu stvarno izvedene. Tabela
kaže koji test po svojoj konstrukciji pada na koju mutaciju; potvrdu daje CI.

| Mutacija | Test koji pada (i zašto) |
|---|---|
| `>` u `renewalDue` postane `>=` | `licence.service.spec.ts` „exactly at half span nothing is asked…": tačno na polovini očekuje 0 `GET /v1/license` |
| `renewalDue` uvek `false` (ili brisanje `\|\| renewalDue`) | isti test, drugi deo (1 ms kasnije očekuje 1 `GET` i reviziju 2); „failed fetches back off…" |
| brisanje razmaka (`return` u backoff uslovu) | „failed fetches back off 5, 10, 20, 40 minutes, then every hour": u minutu 4, 14, 34, 74, 134, 194 očekuje isti broj `GET` |
| pogrešan niz razmaka ili bez gornje granice | isti test: tačni minuti 5, 15, 35, 75, 135, 195 i `nextAttemptAt` = +60 min |
| backoff zadržava i novu reviziju (brisanje `newer && latest !== retry.revision`) | „licence expired, the owner pays…": drugi heartbeat je 1 min posle neuspeha i očekuje `VALID` |
| neuspeh upisuje licencu ili menja memoriju | „renewal refused (unavailable / bad_signature)…": envelope i `highestRevision` jednaki pre i posle |
| brisanje grane `hard_lock` u baneru (EXPIRED ili GRACE) | `licence-banner.test.tsx` „EXPIRED hard_lock…" i „GRACE hard_lock…" (traže tekst zaključavanja, zabranjuju „siguran režim") |
| brisanje grane `safe_mode` | „EXPIRED safe_mode…" i „GRACE safe_mode…" |
| 1 dan dobija dugme ili poštuje sakrivanje | „last day: …cannot be hidden" (sakrivanje za `1:<danas>` je unapred upisano) |
| „1 dan" umesto „manje od 24 sata" | isti test (`not.toHaveTextContent('1 dan')`) |
| brisanje intervala ili slušaoca vidljivosti | „asks again every 5 minutes…", „asks again when the tab becomes visible", „a tab that turns hidden does not ask" |
| fokus se ne vraća posle „Sakrij do sutra" | „Sakrij do sutra hides … keeps the focus" (`document.activeElement`) |
| pragovi 14/7/1 pomereni | `licence.service.spec.ts` „expiry warning" tabela (15/14/8/7/2/1 dan, 3 sata) |

Gitleaks (`gitleaks git --log-opts=68a96c6..HEAD`, 2026-12-21): 3 commita grane, bez nalaza.

Ostali testovi: e2e `licensed-routes.e2e-spec.ts` drži tačan spisak polja `GET /licence`; neuspeo heartbeat dok je
obnova na redu upisuje `renewal` bez `nextAttemptAt`.

Od Admin Panela se ne traži ništa novo: ruta i pravilo obnove već postoje.

## Komande za vlasnika

Sesija ništa od ovoga nije pokrenula.

1. Stanje licence u hotelu (prijavljen vlasnik u recepciji, ili kroz API sa kolačićem sesije):
   `http://192.168.1.199:4202/api/licence` u pregledaču posle prijave. Polja `state`, `validUntil`, `graceUntil`.
2. Log heartbeat-a i licence na NAS-u:
   `ssh -i ~/.ssh/synology_claude_ci claude-ci@192.168.1.199 '/usr/local/bin/docker logs hotel-api-claude 2>&1 | grep -E "Heartbeat not answered|Licence not fetched|New licence refused|CENTRAL_ADMIN_URL|HOTEL_SECRET_KEY|HOTEL_ROOT_KEYSET" | tail -n 50'`
   Prazan izlaz znači samo da su heartbeat-ovi prolazili; to važi za oba objašnjenja, pa ne presuđuje. Log seže
   samo do poslednjeg ponovnog pravljenja kontejnera. `401 request_unauthenticated` znači pogrešan sat NAS-a (Admin
   Panel prihvata ±5 min); `403 installation_revoked` znači opozvanu instalaciju.
3. U Admin Panel UI (`http://192.168.1.199:3100`), instalacija 87c686a5: `lastHeartbeatAt`, poslednja licenca
   (`issued_at`, `valid_until`), pretplata (`status`, `currentPeriodEnd`) i proizvod `hotel` (`lease_days`,
   `grace_days`). Čitanje:
   - `valid_until` = `issued_at` + `lease_days` i pre `currentPeriodEnd`: uzrok je greška hotela iz ovog izveštaja.
     Posle deploy-a ove grane prvi heartbeat sam povlači novu licencu (do 5 min).
   - `valid_until` = `currentPeriodEnd`: istekao je plaćeni period. Vlasnik produžava pretplatu u Admin Panelu; nova
     licenca stiže kroz outbox i heartbeat i bez ove popravke.
   - `lastHeartbeatAt` star: odluku daje log iz koraka 2.
4. Posle deploy-a (`bash infrastructure/nas/deploy.sh`, kad je CI zelen): ponovo korak 1; očekivano `VALID`, a
   `daysLeft` oko 30. Dok recepcija radi na 4202, `deploy.sh` ne dovršava web korak (CLAUDE.md), pa novi baner traži
   i ručno podizanje weba iz `docker-compose.4202.yml`.
