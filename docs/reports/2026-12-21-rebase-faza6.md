# Rebase faze 6 (PR #1) na `master`, 2026-12-21

Grana `phase-6-licensing-rebased` je `origin/phase-6-licensing` (`bddc55d`) prebačena na `origin/master`
(`ba54495`, sa #6 do #13). Stara grana nije dirana, ništa nije pushovano.

**Drugi rebase (isti dan):** grana je ponovo prebačena na `origin/master` `0979048` (#14, potpisana provera huba).
Jedini konflikt je bio `docs/contracts/admin-panel.md`, korak 3 podešavanja vlasnika: zadržan je masterov
`http://<NAS>:4100` i PR-ova rečenica o budućem manifestu `0.2.0`. Jedna PR-ova pomena `192.168.1.199:4100` je
usklađena na `<NAS>:4100` kao ostatak dokumenta. Svi redovi mastera o hubu i potpisanoj proveri su na mestu (od
redova mastera fale samo oni koje je PR namerno zamenio: stari opis heartbeata `{ version }`, napomena o `0.0.0` i
uvod odeljka zahteva). Hub migracija `0009` iz mastera ne sudara se ni sa čim iz PR-a; `0020` ostaje. Otisak
lažnog JWT-a u `.gitleaksignore` je osvežen na novi SHA. SHA-ovi u tabeli ispod su iz prvog prolaza.

## Kako

Običan `git rebase origin/master`, commit po commit, sa `rerere`. PR je imao 40 commitova, od toga 8 spajanja
pod-grana (`phase-6-telemetry`, `-crash`, `-web`, ...). Svih 8 spajanja je bilo čisto (`git show --remerge-diff`
prazan), pa linearni rebase ne gubi nijedno ručno rešenje. Ostalo je 32 commita PR-a, istim redom i sa istim
porukama, plus jedan završni commit (dole). Nijedan commit nije preskočen ni spojen. Par „MUTATION CHECK” i njegov
revert su ostali kao u PR-u; zajedno ne menjaju ništa.

## Konflikti i rešenja

Pravilo: ono što je master doneo u #8, #9 i #10 (HOTEL_ENV guard, obnova licence, `licenceIncludes`) ostaje kako
jeste, a faza 6 se dodaje oko toga.

| Fajl (commit) | Rešenje |
|---|---|
| `test/fake-central-admin.ts` (`d8f0b43`) | Unija: masterov sat, kraj perioda i greške licence (`setNow`, `setPeriodEnd`, `renewSubscription`, `setLicenceFault`) plus režimi heartbeata i izveštaji o padu iz PR-a. `serverTime` heartbeata koristi masterov `nowMs()`. |
| `licensing/licence.service.ts` (`84913fa`) | Polja obnove iz mastera (`retry`, `renewal`) i `versionOnlyUntil` iz PR-a. `runHeartbeat` zove PR-ov `sendHeartbeat`; masterova logika obnove posle odgovora (pola zakupa, backoff) ostaje. Masterovo beleženje neuspele obnove kad heartbeat ne prođe prešlo je u `heartbeatNotAnswered`. Kasniji commitovi PR-a (`54df6fe`, `ebbaf10`) su se primenili bez konflikta. |
| `common/domain-error.ts` (`b02aac1`) | Masterov log (`errorSummary`, bez poruke greške) plus PR-ov `announce5xx` za brojač grešaka i izveštaj o padu. |
| `main.ts` (`b02aac1`) | Oba importa; `installProcessMonitor()` na vrhu, `assertProductionConfig(process.env)` iz mastera i dalje prvi korak `bootstrap`-a. |
| `start-services.ts` (`b02aac1`) | Hub veza, iCal i rokovi zahteva iz mastera, pa `CrashReporter.start()` iz PR-a. |
| `hotel-web/src/lib/types.ts` (`69c959d`) | Unija (domaćinstvo i održavanje iz mastera, `LicenceDetails` iz PR-a). |
| `licence-banner.test.tsx` (`e25e757`) | Masterovi testovi isteka po režimu ostaju; dodati su PR-ovi testovi razloga za `INVALID` i test da traka ne pominje poslednju vezu. |
| `licence-banner.tsx` (`5c0a67d`) | Masterova traka (upozorenja 14/7/1, režim isteka, uloga, poslednji pokušaj obnove). Dodat je PR-ov `licenceSentence`, ali sa masterovim rečenicama za `GRACE` i `EXPIRED` (po `expiryMode`), i PR-ovim razlozima za `INVALID`. Traka i ekran Licenca sada koriste istu funkciju. |
| `docs/contracts/admin-panel.md` (`430373b`) | PR-ov opis punog heartbeata, izveštaja o padu i objave izdanja; zadržana masterova pravila obnove (pola zakupa, `lease_days`). Zahtevi prema Admin Panelu: masterov zahtev za `pos.hotel_link` plus PR-ov zahtev za upozorenje o zakonski obaveznim modulima. |

**Nova površina API-ja (moja odluka, ubačena u `5c0a67d` tokom rešavanja konflikta):** `GET /licence/details` vraća i
`expiryMode` (`safe_mode`, `hard_lock` ili `null` pre aktivacije). Bez njega ekran Licenca ne bi mogao da kaže istu
rečenicu kao traka, jer masterova traka zavisi od režima isteka. Promenjeni su `licence-details.ts`,
`licence-details.e2e-spec.ts` (oba `toEqual`), `types.ts`, `page.test.tsx` (rečenice za oba režima) i ugovor.

## Manifest i verzija

PR je podigao `product/manifest.json` na `0.2.0` sa sedam `metric_types`. Po nalogu je vraćen masterov manifest
(`0.1.0`, `metric_types: []`) i masterov `manifest.spec.ts`. Posledice, rešene u završnom commitu `6a7d95d`:

- `apps/hotel-api` i `apps/hotel-web` su `0.1.0`, ne `0.2.0`. `publish-release.mjs` odbija izdanje čija verzija nije
  verzija manifesta, a test „defaults to the real package version” radi na pravim fajlovima. `version.spec.ts` traži
  samo istu x.y.z verziju u oba paketa, različitu od `0.0.0`; to važi.
- `metrics.contributor.spec.ts` više ne čita ključeve iz manifesta, nego proverava tačan spisak od sedam dogovorenih
  ključeva (H16).
- Ugovor i CLAUDE.md kažu da manifest `0.2.0` sa tipiziranim metrikama ide zasebnim zadatkom, uz odobrenje vlasnika,
  tek na Admin Panel sa fazom 3. Do tada centar broji metrike kao odbačene (`metricsDropped`); licenca se obnavlja
  normalno.

**Za kontrolora:** ako se želi `0.2.0` u ovom PR-u, treba vratiti manifest PR-a, oba `package.json` na `0.2.0` i
H16 test manifesta. To je jedan commit.

## Migracija

`0020_platform_telemetry.sql` ostaje `0020`. Broj je slobodan u `master`-u (on ima `0019`, pa `0021`–`0032`), a
izveštaj faze 3 (`docs/reports/2026-12-19-faza-3-izvestaj.md`, P1) ga čuva za fazu 6. Preimenovanje nije bilo
potrebno. Na stagingu, gde su `0021`–`0032` već primenjene, migrator (`migrate.ts`, primenjuje svaki nezabeležen fajl
po imenu) pokreće `0020` posle `0032`. To radi: `0020` samo dodaje kolone u `installation_licence` (`ADD COLUMN IF NOT
EXISTS`) i pravi novu tabelu `crash_report_outbox`, a nijedna migracija `0021`–`0032` ne dira te tabele. CI ne
proverava redosled (korak „Check migrations are built” traži samo `0001`).

Provera: `git diff --name-status origin/master HEAD -- apps/hotel-api/src/db/migrations apps/hotel-hub/src/db/migrations`
daje samo `A 0020_platform_telemetry.sql`. Nijedna postojeća migracija nije menjana, brojevi su jedinstveni u oba niza.

## Hosted compose (obavezno u ovom rebase-u)

- `infrastructure/hosted/docker-compose.hosted.yml`: `api` ima `HOTEL_ENV: production` (fiksno, ne iz env fajla).
  Hub servisa u tom compose-u nema, pa `HUB_ENV` nije dodat; test traži `HUB_ENV: production` ako se hub ikad doda.
- Jedna promenljiva za centar: `CENTRAL_ADMIN_URL: ${CENTRAL_ADMIN_URL:-https://admin.ald1n.com}`, bez builda.
  `hotel-hosted.env.example` je postavlja na istu adresu (ranije je bilo samo `https://`, što bi produkcioni guard
  odbio). `HUB_CENTRAL_ADMIN_URL` ne postoji u ovom compose-u.
- `scripts/hosted-compose.test.mjs`: dva nova testa. Jedan proverava `HOTEL_ENV: production`. Drugi proverava da je
  jedini red `CENTRAL_ADMIN_URL:` tačno taj podrazumevani, sa vrednošću pročitanom iz `PRODUCTION_CENTRAL_ADMIN_URL` u
  `production-guard.ts`, i da env primer ima istu adresu.
- `production-guard.ts` nije menjan. Dok vlasnik ne upiše produkcioni koren u `PRODUCTION_ROOT_PUBLIC_KEYS`, svaki
  hosted start se odbija (kontejner ostaje gore, `/health` 503). To piše u `infrastructure/hosted/README.md`.
- Telemetrija i izveštaji o padu koriste isti `CENTRAL_ADMIN_URL` i isti potpis: `CrashReporter` uzima
  `LicenceService.auth()`, a to je isti klijent i ključ instalacije kao kod heartbeata. Lanac ključeva ide od
  `HOTEL_ROOT_KEYSET` (masterov `parseRootKeySet`, potpisan skup). Ništa posebno nije trebalo dodati.

## Privatnost

- Scrubber (`crash/scrub.ts`) je po principu dozvoljenog: šalje klasu greške, kod, PostgreSQL tekst sa liste do
  prvog navodnika ili dvotačke i frejmove bez direktorijuma. Postojeći testovi su pokrivali e-mail, IP, JWT, Windows
  i POSIX putanju u frejmovima. Dodat je test u `scrub.spec.ts` koji odjednom šalje korisnika, e-mail, IPv4 i IPv6,
  Windows i POSIX putanju, `Bearer` token i URL sa `?token=...&email=...` kroz četiri oblika greške (obična,
  sistemska sa kodom, PostgreSQL, Drizzle „Failed query” sa PostgreSQL uzrokom). Pada ako bilo šta od toga izađe ili
  ako poruka bude išta osim klase ili koda.
- Heartbeat: `test/heartbeat-privacy.e2e-spec.ts` već poredi ključeve tela sa tačnim spiskom (`errorCount`,
  `metrics`, `protocolVersion`, `seq`, `services`, `uptimeSec`, `version`) na bazi sa podacima gosta i proverava da
  nijedna vrednost gosta nije u telu. Novi test metrika poredi ključeve `metrics` sa tačnim spiskom od sedam.
- `licence.service.ts` sada loguje `errorSummary` umesto poruke greške kad telo heartbeata ili `last_contact_at`
  ne uspe (masterovo pravilo za Drizzle poruke).

## Ostale provere

- Konfliktni markeri: `git grep` na `HEAD` ne nalazi nijedan.
- Importi: `licenceIncludes`, `isModuleEnabled`, `LicenceSnapshot`, `LicenceState`, `APP_VERSION` postoje u
  `licence.service.ts`; `LICENSING_CONFIG`, `LicensingConfig`, `parseRootKeySet` u masterovom `licensing.config.ts`.
  Oblik `LicensingConfig` (`client`, `rootKeySet`, `secretBox`, `now?`) se poklapa sa objektima u testovima PR-a. Svi
  pozivi `client.heartbeat` šalju telo (novi potpis), svi `new LicenceService` odgovaraju konstruktoru sa
  opcionim contributor-ima.
- Rebase nije izgubio ništa: od 38 fajlova koje menja samo PR (ne i master), `git diff --stat
  origin/phase-6-licensing HEAD` pokazuje razliku u 10, i sve su namerne izmene opisane gore (`expiryMode`,
  test metrika, scrub test, hosted compose sa testom i uputstvom). Ostalih 28 je bajt za bajt kao u PR-u.
- Verzija `0.1.0`: testovi `update.contributor.spec.ts` koriste `'0.1.0'` samo kao zadat string, ne kao
  `APP_VERSION`; testovi sa `APP_VERSION` kao prethodnu verziju koriste `'0.0.1'`. Nijedan test ne proverava tekst
  logova koje sam promenio na `errorSummary`. Masterovi testovi obnove rade sa punim telom heartbeata: `seq` je
  ograničen korakom od 999.999 (`licence.store.ts`), pa i sat pomeren u 2030. ostaje u prozoru lažnog centra.
- U ugovoru je osvežena tačka 2 „Planovi i paketi” (više ne tvrdi da kod imaju samo jezgro moduli).
- `pnpm-lock.yaml`, `vendor/` i `product/manifest.json` su isti kao u `master`-u. PR ne uvodi nove zavisnosti
  (u `package.json` menja samo `version`).
- `gitleaks detect --no-banner --redact --log-opts "origin/master..HEAD"`: no leaks found. Izmišljeni JWT iz testa
  scrubbera (commit `56f5642` posle drugog rebase-a, iz PR-a) je u `.gitleaksignore` po otisku, kao ostali lažni
  pozitivi.

## Šta nije urađeno

- Testovi, `typecheck` i build nisu pokretani (na računaru se ne pokreću; to radi CI posle push-a). Rešenja konflikta
  su proverena čitanjem i grep-om, ne kompajlerom.
- Međucommitovi rebase-a nisu pojedinačno proveravani da se grade; i u originalnom PR-u neki ne bi (npr. `b02aac1`
  importuje `CrashReporter` pre commita koji ga dodaje).
- Unos u `.gitleaksignore` je vezan za SHA `56f5642`; novi rebase ili squash ga menja i unos treba osvežiti.
- Nova grana prati `origin/phase-6-licensing` (tako je napravljena); push mora sa eksplicitnim refspec-om
  (`git push origin phase-6-licensing-rebased`), inače bi `git push` ciljao staru granu.
- Ručno je izmenjena jedna rečenica u `CLAUDE.md` grane (manifest ostaje `0.1.0`) i dodat jedan red u
  `.gitleaksignore`; vlasnik treba da ih vidi.
- Contributor-i (`metrics`, `update`, `heartbeat-payload.ts`) i dalje loguju poruku greške lokalno. Upiti su samo
  brojanja bez vrednosti gostiju, pa nije menjano.
