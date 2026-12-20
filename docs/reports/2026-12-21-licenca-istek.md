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

Popravljeno u ovoj grani: hotel sada sam traži obnovu od pola trajanja licence, `GET /licence` vraća broj
preostalih dana i prag upozorenja (14, 7, 1), a baner u recepciji upozorava svaku ulogu i kaže ko treba da reaguje.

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
   - `renewalDue()` (red 59): prošla je polovina trajanja držane licence (`issued_at` do `valid_until`).
   - `runHeartbeat()` (red 395-396): `GET /v1/license` kad je revizija novija **ili** `renewalDue`. Neizmenjena
     licenca je `304`, pa posle polovine trajanja hotel pita na svakih 5 min dok ne stigne nova revizija. Isto važi u
     grace-u i posle isteka: čim vlasnik produži pretplatu, licenca stiže sledećim heartbeat-om.
2. `GET /licence` (`LicenceSnapshot`, red 332): nova polja `expiryMode` (`safe_mode`/`hard_lock`, za VALID, GRACE i
   EXPIRED), a samo za VALID još `daysLeft` (celi dani do `validUntil`, zaokruženo naviše) i `expiryWarning`
   (`14`, `7`, `1` ili `null`).
3. Baner (`apps/hotel-web/src/components/licence-banner.tsx`), vidljiv svim ulogama na svakom ekranu sa `AppShell`:
   - 14 i 7 dana: „Licenca ističe za N dana (datum)." Dugme „Sakrij do sutra" ga sakriva do kraja dana (po zoni
     objekta, `localStorage`); novi prag istog dana se ipak prikazuje.
   - 1 dan: crveni `role="alert"`, bez dugmeta.
   - GRACE: do kada sistem radi bez ograničenja i šta dolazi posle (siguran režim ili zaključavanje).
   - EXPIRED: `safe_mode` zadržava postojeći tekst; `hard_lock` sada kaže da je sistem zaključan (ranije je pogrešno
     pisalo da je pregled dozvoljen).
   - Uz svaki od ovih vlasnik i menadžer čitaju „Obnovite pretplatu kod dobavljača sistema; nova licenca stiže sama u
     roku od 5 minuta.", a recepcija i čišćenje „Obavestite vlasnika ili menadžera." Uloga se pita samo dok je baner
     prikazan; dok je nepoznata, rečenica o ulozi izostaje.
4. Testovi:
   - jest `licence.service.spec.ts`: pragovi 15/14/8/7/2/1 dan i 3 sata; GRACE i EXPIRED bez `daysLeft`; obnova na
     pola trajanja (kontrola: minut ranije nema `GET /v1/license`); odbijena obnova (`304`) ostavlja licencu i ulazi u
     GRACE. Lažni Admin Panel dobio je `setRenewOnFetch` (obnova pri `GET`, heartbeat i dalje javlja staru reviziju,
     kao pravi).
   - jest e2e `licensed-routes.e2e-spec.ts`: tačan spisak polja `GET /licence`.
   - vitest `licence-banner.test.tsx`: tekst po ulozi, 1 dan bez dugmeta, sakrivanje po danu i po pragu, `hard_lock`,
     GRACE, oblici „dan/dana".
   - Testovi su napisani, ali nisu pokrenuti (na računaru nema `pnpm install`), pa nisu ni mutaciono provereni. Prvi
     dokaz je CI na ovoj grani.
5. Ugovor `docs/contracts/admin-panel.md`: gde i kada Admin Panel obnavlja zakup i kako ga hotel traži.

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
