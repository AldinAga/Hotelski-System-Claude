# Rebase faze 6 (PR #1) na `master`, 2026-12-21

Grana `phase-6-licensing-rebased` je `origin/phase-6-licensing` (`bddc55d`) prebačena na `origin/master`
(`ba54495`, sa #6 do #13). Stara grana nije dirana, ništa nije pushovano.

**Drugi rebase (isti dan):** grana je ponovo prebačena na `origin/master` `0979048` (#14, potpisana provera huba).
Jedini konflikt je bio `docs/contracts/admin-panel.md`, korak 3 podešavanja vlasnika: zadržan je masterov
`http://<NAS>:4100` i PR-ova rečenica o budućem manifestu `0.2.0`. Jedan PR-ov pomen adrese Admin Panela
pisan je drugačije od ostatka dokumenta; usklađen je na isti oblik (`<NAS>:4100`). Svi redovi mastera o hubu i potpisanoj proveri su na mestu (od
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

## Nalazi pregleda PR-a #17 (novi commitovi, bez rebase-a)

Sedam commitova na `2adcb72`, od `ebc26ae` do `71c5633`. Ništa ranije nije menjano, pa otisak lažnog JWT-a u
`.gitleaksignore` važi i dalje.

**Scrubber (`ebc26ae`, privatnost).** Okviri su se uzimali iz sirovog `stack`-a, čije zaglavlje nosi celu poruku:
red poruke oblika „    at ime (ana@primer.test:1:1)" prolazio je kao okvir. Sada se poruka seče sa `stack`-a tačnim
poređenjem pre uzimanja okvira; ako zaglavlje ne sadrži poruku, okvira nema. Ime fajla je samo `[\w.-]` (bez `@`
i `+`), ime funkcije identifikator sa opcionim `new`/`async`. Testovi koriste višeredne poruke i proveravaju i
`.message` i `.stack`.

**Seq posle 26.11.2027 (`eeba827`).** Admin Panel (`origin/master` `f8239fd`,
`apps/admin-api/src/installation-api/installation-api.service.ts`): red 19 `MAX_SEQ_JUMP = 1_000_000`, redovi 138–158
uslov `seq <= coalesce(lastHeartbeatSeq, 0) + 1_000_000`, red 157 `422 seq_out_of_range`. Hotel je prozor merio od
svog poslednjeg uzetog `seq`-a, pa su beatovi koji nikad nisu stigli do centra trošili prozor. Nova migracija
`0033_heartbeat_seq_accepted.sql` (kolona `heartbeat_seq_accepted`, upisuje se posle 200 na pun oblik tela);
sledeći `seq` je `greatest(uzet + 1, least(minuti od 2026, prihvaćen + 500_000))`. `0020` nije diran.

**Potvrda i „nije primenjeno".** Odgovor centra je uvek `{ serverTime, latestRevision, releaseChannel, target,
metricsDropped }` (red 126); ponovljen `seq` dobija isti 200, a centar ništa ne upisuje (`fresh`, red 150; upis
`lastUpdateResult` redovi 163–170, red u `heartbeat` red 176). Signala nema, pa hotel ne može da ga čita; oslanja
se na to da se `seq` nikad ne ponavlja. Testovi u `update.contributor.spec.ts` proveravaju da je beat posle kog se
briše `updateResult` centar brojao, i posle vraćanja baze iz kopije.

**Heartbeat (`58a4973`).** Spisak ključeva važi i unutar polja: `metrics` sedam ključeva (H16), `services` `db` i
`outbox`, `updateResult` tačno `{ status: 'succeeded', version, at }`. Mirno stanje je tačno 7 ključeva tela,
`updateResult` je osmi i jednokratan; oba stanja su testirana, a e2e privatnosti poredi `metrics` sa `toEqual`.

**Crash izveštaji (`e1d7689`).** Kapa od 1000 je atomska (transakcija i `pg_advisory_xact_lock`, e2e sa 40
istovremenih grešaka na 995 popunjenih). Čišćenje posle 7 dana radi i sa `HOTEL_CRASH_REPORTS=false`. Podrazumevani
spool je privatan `0700` direktorijum korisnika procesa, nikad zajednički temp; zadati direktorijum mora pripadati
tom korisniku i ne sme biti upisiv drugima. Spool se čita i prepisuje kroz jedan deskriptor otvoren sa
`O_NOFOLLOW` i proveren `fstat`-om. Neuspeo upis u spool se loguje, bez sadržaja izveštaja. Test „forgets the
fingerprint" je prolazio i bez `seen.delete`; sada greške dolaze sa jednog mesta, uz kontrolni test.

**Hosted i CI (`de0b239`).** `HOTEL_CRASH_REPORTS: ${HOTEL_CRASH_REPORTS:-true}` u `api` bloku compose-a (vrednost iz
env fajla ranije nije stizala do kontejnera). Provere README-a traže tačne rečenice. CI dobija posao `secrets`:
javna slika `zricethezav/gitleaks:v8.21.2`, bez tokena i novih tajni, nad commitovima push-a ili PR-a.

**Vlasnik spool volumena.** `infrastructure/docker/Dockerfile` u završnom stage-u (`node:20-bookworm-slim`) nema
`USER`, pa proces radi kao root, a imenovani volumen `/var/lib/hotel-spool` je root-ov: vlasnik se poklapa i
popravka nije potrebna. Rizik je sam root u kontejneru. Statička provera u `hosted-compose.test.mjs` pada ako slika
dobije ne-root `USER` bez `chown` tog direktorijuma.

**Ekran licence (`2e333f5`).** `telemetryRefusal.code` se prevodi (`TELEMETRY_REFUSALS`); svi rečnici ekrana čitaju
samo sopstvene ključeve (`Object.hasOwn`), testirano sa `constructor`, `__proto__` i `toString`. Ugovor
`/licence/details` opisuje `telemetryRefusal` i to da centar do manifesta `0.2.0` odbacuje metrike.

**`publish-release.mjs` (`71c5633`).** Izlaz 0 samo za `201 { id, version, channel }` iste verzije i kanala
(Admin Panel `releases.service.ts` `publish()`) ili `409 release_exists` sa istim digestom. Pravi `409` je
`{ code, message }` (`common/errors.ts` red 33), pa je ponovljena objava sada izlaz 1. `argValue` ne vraća sledeći
flag, kod i digest iz odgovora se ispisuju kao kratka bezbedna reč, adresa sa kredencijalima se odbija.

**Dopuna: testovi za grane spoola.** U `crash-reporter.spec.ts`, opis „what the sender does with the spool path":
- Spool stariji od 7 dana, uz `HOTEL_CRASH_REPORTS=false`: fajl star 6 dana ostaje, star 8 dana se briše. Pada
  na starom kodu (pre `e1d7689` se sa isključenim izveštajima ništa ne čisti, pa fajl od 8 dana ostaje). Obara ga
  i uklanjanje uslova starosti u `expireSpool` (briše se i fajl od 6 dana) i vraćanje provere `enabled()` ispred
  čišćenja.
- Simbolička veza na putanji spoola: veza se briše, cilj ostaje netaknut, nijedan `INSERT`. Bez `O_NOFOLLOW`
  open prati vezu, izveštaj iz cilja se uvozi (`INSERT`) i test pada.
- Direktorijum na putanji spoola: ostaje, upozorenje „not a plain file", run se završava. Open direktorijuma
  daje `EISDIR`; ta grana je dodata u ovom commitu. Bez nje greška izlazi kao „crash spool not imported",
  upozorenja nema i test pada.
- Imenovana cev (`mkfifo`) na putanji: open uspeva, pa je samo `fstat` zaustavlja. Bez provere `isFile()` čita
  se 0 bajtova, „prazan" spool se briše `rmSync`-om i test pada jer cevi više nema.
Testovi sa vezom, direktorijumom i cevi rade samo na Linuxu (`unix`), kao postojeći testovi spoola.

**Dopuna: šifre odbijanja.** Sve četiri postoje na putanji heartbeata Admin Panela (`origin/master` `f8239fd`):
`validation_error` je podrazumevana šifra `unprocessable` (`common/validation.ts:5`), koju
`installation-api/heartbeat-input.ts` baca na redovima 39, 53–59, 74–78, 97 i 123; `unknown_field`
`common/validation.ts:53` (iz `heartbeat-input.ts:76` i `121`); `invalid_timestamp` `heartbeat-input.ts:45`;
`seq_out_of_range` `installation-api.service.ts:157`. Prevod ostaje samo za te četiri. Svaka druga šifra daje
opštu rečenicu „Centralni admin je odbio telemetriju (šifra: …)", a šifra je ograničena na `[\w.-]` (ostalo
`?`) i 40 znakova; test to proverava sa HTML-om, e-mailom i dugom šifrom.

Ni ovde nisu pokretani testovi ni typecheck; prvi pravi dokaz je CI posle push-a. Poruka commita `de0b239` ima
izgubljen `${…}` (PowerShell ga je proširio); sadržaj commita je ispravan.
