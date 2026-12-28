# Ugovor hotel ↔ Centralni Admin Panel

Admin Panel (`D:\Claude\Admin Panel`, staging API `http://<NAS>:4100`, UI `:3100`) je za hotel samo
spoljni servis. Hotel koristi isključivo javne `/v1/*` rute i `@platform/licensing`; nikad ne čita bazu Admin
Panela. Sve što hotel traži, a Admin Panel nema, upisuje se ovde kao **zahtev** i radi se kao zaseban zadatak u
Admin Panel repou, unazad kompatibilan za POS, samo uz odobrenje korisnika (CLAUDE.md).

Stanje ugovora: proverene rute u Admin Panel repou (samo čitanje) 2026-10-28; strana hotela je
`apps/hotel-api/src/licensing/central-admin.client.ts`, `scripts/publish-manifest.mjs` i
`scripts/publish-release.mjs`.

Faza 6 (hotel kao licencirani proizvod) dodaje prošireni heartbeat, izveštaje o padu, objavu izdanja i
`GET /licence/details`. Ono što piše o strani Admin Panela (granice polja, ograničenja, ponašanje faze 3) je
preuzeto iz `docs/installation-api.md` Admin Panel repoa na `7e26c6b` i iz plana faze 6; u ovoj sesiji nije
ponovo proveravano i označeno je sa „nije proverano“. Sve o strani hotela je provereno u kodu.

## Podešavanje

| Promenljiva | Značenje |
|---|---|
| `CENTRAL_ADMIN_URL` | Osnovni URL API-ja (staging `http://<NAS>:4100`; produkcija i hosted `https://admin.ald1n.com`, jedna promenljiva i za hub, vidi `docs/produkcija-licenca.md`). Bez njega aktivacija daje 503 `licensing_not_configured`, a aktivirana instalacija ne šalje heartbeat (API to jednom loguje pri pokretanju). |
| `CENTRAL_ADMIN_ALLOW_HTTP` | `true` dozvoljava plain http (samo LAN staging). |
| `HOTEL_ROOT_KEYSET` | Izlaz `GET /v1/keys` (JSON ili base64), zakucan pri instalaciji: sidro poverenja. Ne čita se iz baze. |
| `HOTEL_SECRET_KEY` | 32 bajta, base64url; šifruje privatni ključ instalacije u bazi. Bez njega (ili neispravan) nema potpisanih zahteva; API to jednom loguje pri pokretanju. |
| `HOTEL_PUBLISHER_TOKEN` | Servisni token `product_publisher`, samo u okruženju pri objavi manifesta i izdanja; nikad u repou. |
| `HOTEL_CRASH_SPOOL_DIR` | Direktorijum za spool pada procesa; mora da bude privatan i da preživi ponovno pravljenje kontejnera (hosted compose ga montira kao volume). Bez nje: privremeni direktorijum sistema, samo za razvoj. |
| `HOTEL_CRASH_REPORTS` | `false`, `0`, `off` ili `no` (bez obzira na velika slova i razmake) isključuje izveštaje o padu (i slušanje i slanje, bez restarta). Svaka druga vrednost, ili bez nje, znači uključeno. Red čeka najviše 1000 neposlatih izveštaja, a poslatih i odbijenih se čuva najviše 5000 (stariji se brišu pre roka od 7 dana). 404 na `/v1/crash-reports`, sa telom ili bez njega, znači centar bez te rute: sledeći pokušaj za 6 h. |

Svi pozivi hotela idu sa `redirect: 'error'` (3xx ne prenosi aktivacioni kod ni potpise na drugu adresu),
`accept: application/json`, telo `application/json`, i vremenskim ograničenjem.

## Rute koje hotel koristi

### `POST /v1/installations/activate` (javna, kod je akreditiv)

- Zahtev: `{ "code": "<aktivacioni kod>", "publicKey": "<base64url 32 bajta Ed25519 javnog ključa>" }`.
  Hotel pravi par ključeva lokalno; privatni ključ se čuva šifrovan (`HOTEL_SECRET_KEY`).
- Odgovor 200: `{ installationId, license: <potpisan envelope>, keySet: <potpisan key set> }`.
- Kod je jednokratan: ponovna aktivacija istim kodom je odbijena. Admin Panel ograničava pokušaje po IP-u.
- Kod nastaje samo uz novu instalaciju (`pending`); aktivna instalacija ga ne prima (409 `installation_not_pending`, Admin
  Panel `origin/master` `installations.service.ts`, `activate`). Podešena instalacija (izgubljen `HOTEL_SECRET_KEY`, baza bez
  reda licence) se zato aktivira kao nova instalacija iste pretplate, sa novim `installationId`, kroz
  `dist/licensing/reactivate-cli.js` (postupak: `docs/licenca-pustanje-u-rad.md`, odeljak 4). Od Admin Panela se ništa ne traži.
- Odbijanje 4xx sa `{ code }` hotel vraća kao `422 activation_refused` sa `parentCode` i `parentStatus`; mrežna greška ili
  5xx je `503 central_admin_unavailable` (kod je verovatno još važeći).
- Hotel proverava `product === 'hotel'` u licenci, i lanac ključeva od `HOTEL_ROOT_KEYSET` (vidi `/v1/keys`).

### `GET /v1/license` (potpisan zahtev)

- `If-None-Match: "<revizija koju hotel drži>"` → `304` ako se nije promenila; inače `200` sa envelope-om i
  `ETag: "<revizija>"`. Admin Panel može da obnovi licencu pri ovom pozivu (zakup koji ističe).
- **Obnova zakupa postoji samo ovde.** Admin Panel izdaje novi zakup samo u `GET /v1/license`, i to tek kad licenci
  ostane manje od pola njenog trajanja (`installation-api.service.ts`, `refreshDue`), pretplata je `trial`, `active`
  ili `past_due`, a `valid_until` je pre kraja plaćenog perioda. Heartbeat ne obnavlja ništa i vraća samo najveću
  postojeću reviziju. Zato hotel (`licence.service.ts`, `renewalDue`, isti strogi uslov) posle pola trajanja licence
  zove ovu rutu uz heartbeat, dok ne stigne nova revizija. Posle neuspeha (mreža, 5xx, 4xx, `304` dok je obnova na
  redu, licenca koja ne prolazi proveru) čeka 5, 10, 20, 40 min, pa po 1 h (`RENEWAL_BACKOFF_MS`); revizija objavljena
  posle poslednjeg neuspeha preuzima se odmah. Daleko je ispod limita `INSTALLATION_LIMIT` = 120. Poslednji pokušaj
  hotel prikazuje u `GET /licence` (`renewal`). Do 2026-12-20 hotel to nije radio, pa je svaka licenca bez izmene plana
  isticala 30 + 7 dana posle poslednjeg izdavanja (podrazumevani `lease_days` 30, `grace_days` 7, zbir najviše 90; stvarne vrednosti za proizvod `hotel` na stagingu
  nisu proverene); izveštaj
  `docs/reports/2026-12-21-licenca-istek.md`.
- Hotel envelope proverava sa `@platform/licensing` pre nego što ga sačuva.

### `POST /v1/heartbeat` (potpisan zahtev)

Pun oblik tela (`HeartbeatBody` u `licensing/heartbeat-payload.ts`):

```
{ version, protocolVersion, seq, uptimeSec?, services?, errorCount?, updateResult?, metrics? }
```

| Polje | Šta je i ko ga piše |
|---|---|
| `version` | Verzija iz `apps/hotel-api/package.json` (sada `0.1.1`, ista kao manifest, jer `publish-release.mjs` traži da se poklapaju; `hotel-web` ima istu, `version.spec.ts` pada kad se razlikuju). |
| `protocolVersion` | `HOTEL_PROTOCOL_VERSION` iz `licensing/protocol.ts`, sada `1`. Podiže se kad izdanje ne može da radi na podacima ili ugovoru prethodnog; Admin Panel zadržava cilj čiji opseg ne obuhvata instalaciju (nije proverano). |
| `seq` | Rastući broj, vidi dole. |
| `uptimeSec` | `process.uptime()`, ceo broj (`TelemetryContributor`). |
| `services` | `db`: `ok` ako `SELECT 1` odgovori za 2 s, inače `down`. `outbox`: `degraded` dok postoji neuspela poruka, inače `ok`; ključ se izostavlja kad provera ne uspe (npr. baza ne radi). |
| `errorCount` | Broj grešaka od poslednjeg potvrđenog heartbeata: HTTP 5xx odgovori i greške koje hvata nadzor procesa (`uncaughtExceptionMonitor`). U memoriji; restart kreće od 0. Potvrđeni 200 oduzima tačno onoliko koliko je beat javio, pa greška koja stigne dok beat putuje ne gubi se. |
| `updateResult` | `{ status: 'succeeded', version, at }`, jednom, vidi „Ažuriranje“. Bez čekajućeg rezultata polja nema. |
| `metrics` | Brojevi i stanje, nikad podaci o gostima (vidi dole). Izostavlja se ako nijedna metrika nije izmerena. |

`lastBackupAt` se ne šalje i nijedan deo koda ga ne piše: hotel nema backup instalacije (backup pre deploy-a
`infrastructure/nas/backup-db.sh` nije to), pa bi datum lagao flotu o svežoj kopiji.

**Vlasništvo polja.** Telo gradi `buildHeartbeatBody`; `version`, `protocolVersion` i `seq` su uvek tu, ostala
polja daju contributori. Mapa `FIELD_OWNER` zna ko sme koje polje (`core`, `telemetry`, `metrics`, `update`).
Contributor koji vrati tuđe polje, baci grešku ili ne odgovori za 3 s se loguje i preskače, a beat ide bez
njegovih polja. Contributor-i dobijaju odgovor (`acknowledged`) samo posle 200 na pun oblik tela.
I unutar polja važi spisak: `metrics` sme da nosi samo sedam ključeva iz tabele ispod (brojevi, a
`licence_state` samo jedno od pet stanja), `services` samo `db` i `outbox` sa `ok`, `degraded` ili `down`, a
`updateResult` tačno `{ status: 'succeeded', version, at }` (`METRIC_KEYS`, `SERVICE_KEYS`,
`assertNestedShape`). Contributor koji vrati išta drugo ne doprinosi ništa, kao kod tuđeg polja.

**Broj ključeva.** U mirnom stanju telo ima tačno 7 ključeva: `version`, `protocolVersion`, `seq`, `uptimeSec`,
`services`, `errorCount`, `metrics` (polje koje contributor ne može da izmeri izostaje, pa ih može biti i manje).
`updateResult` je osmi ključ, namerno i jednokratno: samo dok čeka rezultat ažuriranja (status, verzija, vreme),
do prvog 200 na telo koje ga je nosilo.

**Ponovljen beat i potvrda.** Odgovor Admin Panela na heartbeat je uvek `{ serverTime, latestRevision,
releaseChannel, target, metricsDropped }` (`apps/admin-api/src/installation-api/installation-api.service.ts`,
`heartbeat()`); beat sa
`seq` koji nije veći od sačuvanog dobija isti 200, ali centar ništa od njega ne upisuje (u `heartbeat()` zastavica
`fresh = claimed.length > 0`; `lastUpdateResult` i red u tabeli `heartbeat` nastaju samo kad je `fresh`). Hotel to iz odgovora ne može da zna, pa sprečava uzrok: `seq` se
uzima pre slanja i nikad se ne ponavlja (i posle neuspelog slanja i posle povratka baze, pod po minutima), pa svaki
200 koji hotel potvrđuje (i posle kog briše `updateResult`) je za beat koji centar broji. Izuzetak bi bio samo
izgubljen odgovor posle kog centar ima veći `seq` od hotela; tada je sledeći `seq` ipak veći jer pod po minutima
raste.

**Metrike** (`MetricsContributor`, svaka u transakciji samo za čitanje sa `statement_timeout` 2 s; metrika
koja ne uspe se izostavlja, ostale idu):

| Ključ | Šta broji |
|---|---|
| `units_active` | aktivne jedinice |
| `users_active` | aktivni korisnici |
| `stays_in_house` | boravci u statusu `in_house` |
| `arrivals_today` | boravci sa dolaskom na današnji datum objekta, status različit od `cancelled` |
| `business_day_lag_days` | za koliko dana otvoreni poslovni dan kasni za datumom objekta; bez otvorenog dana nema vrednosti |
| `outbox_failed` | neuspele poruke u izlaznom sandučetu |
| `licence_state` | `VALID`, `GRACE`, `EXPIRED`, `INVALID` ili `NOT_ACTIVATED` |

Isti ključevi idu u `metric_types` budućeg manifesta `0.2.0` (vidi objavu manifesta ispod); manifest u repou je `0.1.1`, i dalje bez `metric_types`.

**`seq`.** Pravilo Admin Panela (provereno u kodu, `apps/admin-api/src/installation-api/installation-api.service.ts`
na `origin/master` `f8239fd`, red 19 `MAX_SEQ_JUMP = 1_000_000`, redovi 138–158, odbijanje na redu 157): beat se broji samo kad je `seq` veći od sačuvanog i najviše
`sačuvani + 1.000.000` (`coalesce(last_heartbeat_seq, 0)`, pa prvi brojani najviše 1.000.000); iznad toga je 422
`seq_out_of_range`. `seq` jednak ili manji od sačuvanog je ponovljen beat: odgovor je isti 200, ali se ništa ne
upisuje (ni `updateResult`, ni metrike), a odgovor to ne kaže.

Hotel zato drži dve vrednosti. `installation_licence.heartbeat_seq` se uzima pre svakog slanja jednom naredbom
(`nextHeartbeatSeq`): dva istovremena beata dobijaju različite vrednosti, a beat koji nije stigao nikad ne
pretvara sledeći u ponovljen. `heartbeat_seq_accepted` (migracija `0033`) se upisuje tek posle 200 na pun
oblik tela (`acceptHeartbeatSeq`). Sledeća vrednost je `max(uzeti + 1, min(minuti od 2026-01-01 UTC,
prihvaćeni + 500.000))`. Pod po minutima vodi `seq` iznad svega što je ranije poslato i kad se baza vrati iz
starijeg dump-a; ograničenje od prihvaćenog drži `seq` u prozoru centra i kad slanja padaju, uz rezervu od
500.000 neuspelih pokušaja. Do 2026-12-21 korak se računao od uzetog, pa bi posle 26.11.2027 (1.000.000 minuta)
nekoliko neuspelih slanja zauvek dalo 422 `seq_out_of_range`.

**Povratak na `{ version }` (H14).** Ako Admin Panel odbije pun oblik sa bilo kojim 422 (stariji centar kaže
`unknown_field`; greška contributora bi dala `validation_error` ili `invalid_timestamp`), hotel istog trena
šalje isti beat kao `{ "version": "<verzija>" }`, loguje kod odbijanja (jednom, dok traje) i narednih 6 h šalje
samo `{ version }`. Ako i sledeći pun oblik bude odbijen, pauza je 24 h, pa tako svaki dan dok ga centar ne
primi (u memoriji; restart pokušava pun oblik odmah). Dok traje odbijanje, `GET /licence/details` vraća
`telemetryRefusal: { code, since }`, a ekran Licenca upozorava vlasnika i menadžera da podaci o radu ne
stižu; posle prihvaćenog punog oblika polje je `null`. Ostala odbijanja (403 opozvano, 429) rade kao
ranije. Ako telo ne može da se napravi (npr. `seq` ne može da se uzme), ide `{ version }`. Zato licenca
nastavlja da se obnavlja i uz centar iz faze pre 3. Beat sa `{ version }` ne poziva `acknowledged`, pa se
`errorCount` ne gubi.

- Odgovor 200: `{ serverTime, latestRevision }` i, od faze 3, `releaseChannel` (`stable` ili `beta`) i `target`.
  Hotel čita sva četiri. Kad je `latestRevision` veća od držane, ili kad je prošla polovina trajanja držane
  licence, hotel odmah zove `GET /v1/license` (vidi gore).
- Proizvod sa `lease_days` kraćim od 29 dana daje upozorenje „ističe za 14 dana" i u redovnom radu (obnova
  počinje tek na pola zakupa). Za hotel ostaje podrazumevanih 30 dana.
  `target` koji nedostaje ili nije u dokumentovanom obliku znači „nepoznato“ (stari centar ne briše sačuvani
  cilj); `target: null` znači „nema ništa za ažuriranje“.
- Interval: 5 min (`HEARTBEAT_INTERVAL_MS`), prvi odmah pri pokretanju. Posle svakog 200 hotel upisuje
  `last_contact_at`.

**Ažuriranje: samo izveštaj.** Hotel čuva cilj iz odgovora (`installation_licence.update_target`) i prikazuje ga
vlasniku i menadžeru; ništa ne primenjuje. Ažuriranje i dalje pokreće vlasnik kroz `infrastructure/nas/deploy.sh`.
`updateResult` je uvek samo `succeeded`: pri prvom beatu posle starta hotel poredi pokrenutu verziju sa
`last_run_version`; ako se razlikuju **i** jednaka je verziji sačuvanog cilja, u red stavlja jedan rezultat, koji
se briše tek posle 200 na telo koje ga je nosilo. Prvo pokretanje samo upisuje verziju (instalacija je
aktivirana, nije ažurirana). Posledica: ažuriranje koje je donelo fazu 6 (pre nje nema `last_run_version` ni
sačuvanog cilja) se nikad ne javlja kao `succeeded`. `failed` i `rolled_back` se ne šalju nikad, jer nema ažuriranja koje bi moglo da
pukne.

**Šta napušta hotel.** Samo brojevi i stanja iz tabele iznad. Ime gosta, e-mail, telefon, stavke folija i podaci
o korisnicima nisu u telu; `test/heartbeat-privacy.e2e-spec.ts` to proverava na popunjenoj bazi.

### `POST /v1/crash-reports` (potpisan zahtev)

- Telo: `{ product: 'hotel', version, occurredAt, message, stack?, context, reportId }`. `message` najviše 2000,
  `stack` najviše 32.000 znakova. `context` je samo `{ kind, route? }`: `kind` je `http_5xx`,
  `unhandled_rejection` ili `uncaught_exception`, `route` je šablon rute (`/rezervacije/:id`), nikad putanja sa
  id-jevima ni query. Odgovor 202 sa `{ id }`; isti `reportId` na ponovljeno slanje daje isti `id` (nije
  proverano).
- Šta izlazi (`crash/scrub.ts`, „sve se skriva osim dozvoljenog“): ime klase greške, kod koji imenuje kvar
  (`ECONNREFUSED`, ili SQLSTATE sa imenom ograničenja za PostgreSQL grešku) i, samo za PostgreSQL grešku, tekst
  poruke do prvog navodnika, dvotačke, zagrade ili novog reda (to piše server, vrednosti dolaze posle), i to
  samo ako je jedna od poznatih fraza servera (spisak u `scrub.ts`); druga fraza ide kao `database error`. Tekst
  koji je napisao kod ili biblioteka ne izlazi nikad, pa ni imena, adrese, hostovi i IP brojevi iz njega.
  Drizzle „Failed query: … params: …“ se menja svojim PostgreSQL uzrokom, `detail` se ne čita, bačena vrednost
  koja nije greška javlja se samo kao tip. Frejmovi stack-a ostaju kao `at funkcija (fajl.js:red:kolona)`, bez
  direktorijuma (nema korisničkog imena ni putanje instalacije). Cena: obična greška stiže kao ime klase i
  mesto bacanja, bez teksta.
- Spool za pad procesa (`HOTEL_CRASH_SPOOL_DIR`, podrazumevano privremeni direktorijum sistema, samo za razvoj):
  fajl se pravi sa 0600 i nikad kroz symlink. U hosted compose-u to je imenovani volume
  (`/var/lib/hotel-spool`), pa ostaje posle ponovnog pravljenja kontejnera. Linija koja nije izveštaj
  (loš `reportId`, `at`, NUL bajt, pola linije) se odbacuje uz jedan `warn`, a ostale linije se uvek uvoze;
  ispravna linija koju baza nije primila ostaje u fajlu za sledeći krug.
- Obim: iste greške (sha256 poruke i prvog frejma) se spajaju 10 min, najviše 20 slanja u minutu (Admin Panel
  dozvoljava 30, nije proverano), red čeka najviše 1000 neposlatih, a redovi stariji od 7 dana se brišu bez
  obzira na status.
- Red `crash_report_outbox`: slanje na svakih 30 s; ponovni pokušaj posle 1, 5 i 30 min, zatim na sat
  (mreža, 5xx i 429; 401, 403 i 408 takođe čekaju). Odgovor 404 (centar iz faze pre 3 još nema rutu; `not_found`
  nije proveren) znači „centar još nije ažuriran“: izveštaj čeka i proba se na 6 h, do brisanja posle 7 dana, uz
  jedan `warn`. Samo 400, 413 i 422 upisuju `refused_at` i `refused_code` i više se ne šalju.
  Kad je red pun, izveštaj se odbacuje uz `warn`.
- Potpisuje se isto kao heartbeat (`LicenceService.auth()`); bez aktivacije, `CENTRAL_ADMIN_URL` ili
  `HOTEL_SECRET_KEY` ništa ne ide.

### `POST /v1/products/hotel/releases` (servisni token)

- Izdanje objavljuje vlasnik ručno kroz `scripts/publish-release.mjs`; CI ga ne zove. Skripta je samo
  testirana protiv lažnog centra; nijedno pravo izdanje nije objavljeno.
- `CENTRAL_ADMIN_URL=… HOTEL_PUBLISHER_TOKEN=… node scripts/publish-release.mjs --channel stable|beta --ref <ref slike> --digest sha256:<64 heksadecimalna znaka> [--name hotel] [--notes-file beleske.md] [--protocol-min N]`.
- Telo: `{ version, channel, artifacts: [{ name, ref, digest }], protocolMin, protocolMax, manifest, notes }`.
  `version` je iz `apps/hotel-api/package.json` (`0.0.0` se odbija), `protocolMax` je
  `HOTEL_PROTOCOL_VERSION` pročitan iz `protocol.ts`, `protocolMin` mu je jednak osim sa `--protocol-min`,
  `manifest` je `product/manifest.json` bez izmene.
- Odbija neispravan digest pre slanja, ne prati preusmeravanje (`redirect: 'error'`), ne ispisuje token.
  Izlaz 0 samo kad centar potvrdi izdanje: `201 { id, version, channel, publishedAt }` za istu verziju i kanal
  (Admin Panel `releases.service.ts`, `publish()`), ili `409 release_exists` koji navodi isti digest. Pravi
  `409` je samo `{ code, message }` (`common/errors.ts`), bez digesta, pa je to izlaz 1: nije potvrđeno koju
  sliku hoteli dobijaju, podiže se verzija. Izlaz 1 i na ostalo, sa listom problema. Kod i digest iz odgovora
  ispisuju se kao kratka bezbedna reč; adresa sa korisničkim imenom ili lozinkom se odbija i ne ispisuje.
- Registar slika nije izabran: `--ref` i `--digest` daje vlasnik. Nema korak u CI-ju.

### `GET /v1/keys` i `GET /v1/keys?since=<issued_at>` (javna)

- Bez `since`: trenutni potpisan key set (to je izvor za `HOTEL_ROOT_KEYSET` pri instalaciji). Oblik odgovora:
  `{ format: 1, key_id, payload: { keys: [{ key_id, public_key, active_from, active_until }], type: 'keyset',
  issued_at }, signature }`. Polja `expires_at` na vrhu key set-a nema; kraj važenja ključa je `active_until`
  (`null` dok je ključ aktivan).
- Sa `since`: `{ keySets: [...] }`, svi key set-ovi objavljeni posle tog trenutka, od najstarijeg.
  Hotel ih prihvata jedan po jedan (svaki potpisan prethodnim) pri aktivaciji, pri pokretanju, svaka 24 h i
  kad licenca nosi nepoznat ključ. `Cache-Control: public, max-age=300`.
- Od `@platform/licensing` 0.9.1: biblioteka zna za `expires_at` na key set-u. Kad ga poverenje dostigne, licenca je
  `INVALID` / `expired_keyset`, pa hotel odmah traži noviji set (kao kod `unknown_key`). Centar to polje danas ne
  izdaje (vidi oblik odgovora gore), pa `expired_keyset` može nastati samo iz lokalne logike ili iz novog kita.

### Memorija verifikatora licence (sat unazad)

- Posle svake uspešne evaluacije (`VALID`, `GRACE`, `EXPIRED`), ne samo pri aktivaciji, hotel upisuje memoriju
  (`highestRevision`, `maxIssuedAt`, `lastServerTime`, `highestNow`) jednom SQL naredbom (`LicenceStore.mergeMemory`) koja nijedno polje ne spušta.
  Biblioteka pomera `highestNow` najviše jednom na sat, pa je to oko jedan upis na sat.
- Sat vraćen unazad ispod `highestNow` (ili `lastServerTime`, `maxIssuedAt`) uz toleranciju 10 min daje `INVALID` / `clock_rollback`, i posle restarta; hotel nikad ne spušta `highestNow` (`acceptTrustedTime` ne koristi).
- Pogrešan, unapred pomeren sat može da blokira licencu i posle ispravke sata: `highestNow` ostaje na toj vrednosti, a evaluacija
  se odbija dok se sat ne vrati iznad nje. Bez veze sa Centralnim adminom to traje dok sat ne stigne `highestNow` (u najgorem
  slučaju skoro do `grace_until`; stvarno trajanje zavisi od toga koliko je sat bio pomeren). Sam heartbeat `highestNow` ne spušta: samo
  podiže `lastServerTime` iz odgovora (`recordServerTime`). Spušta ga tek nova licenca, vidi dole.
- Sa vezom blokada prolazi kad hotel preuzme licencu sa kasnijim `issued_at`: Centralni admin pri svakom izdavanju, i pri
  ponovnom potpisu istog roka (keepTerm), upisuje novi `issued_at`, a noviji `maxIssuedAt` poništava `highestNow` u biblioteci,
  pa `saveLicence` menja celu memoriju. Ponovni potpis licence starije od roka svežine (oko 1 h, `LICENSE_FRESHNESS_MS`) radi
  Centralni admin unutar `GET /v1/license`.
  Heartbeat taj ponovni potpis ne najavljuje (javlja revision od pre njega), pa hotel dok je licenca `INVALID` / `clock_rollback`
  traži `GET /v1/license` na svakom heartbeatu, kao da je stigao viši `revision`. Provera se ne popušta: odgovor prolazi isti put
  kao svaki drugi (`evaluateLicense`, `saveLicence`), pa otključava samo potpisana licenca sa kasnijim `issued_at`; licenca sa istim
  ili starijim `issued_at` se odbija (`invalid_licence`). `highestNow` se ne dira i `acceptTrustedTime` se ne koristi. Postojeći
  razmak posle neuspelog pokušaja (5, 10, 20, 40 pa 60 min) važi i ovde, pa je to najviše jedan poziv na sat. Hotel se tako otključava
  sam u roku od oko 1 h od ispravke sata (rok svežine plus razmak). Van `clock_rollback` hotel traži licencu kao i pre: kad heartbeat
  javi viši `revision`, kad je prošla polovina roka (`renewalDue`) i dok je opozvan. Pokriveno testom
  `licence-clock-rollback.e2e-spec.ts`.
  Vlasnik ispravlja sat servera (NTP) i, ako licenca ostane `INVALID` / `clock_rollback`, javlja se podršci.

### `POST /v1/products/hotel/manifests` (servisni token)

- `Authorization: Bearer <product_publisher token>`; telo je `product/manifest.json`.
- 2xx objavljeno; `409 manifest_version_exists` znači da je ta verzija već objavljena (nije greška za
  skriptu); ostala odbijanja nose listu problema, skripta ih ispisuje i izlazi sa 1.
- Svaka izmena manifesta traži veću `version`.
- Manifest u repou je `0.1.1` (`metric_types: []`). Od `0.1.0` se razlikuje samo po `hotel.eturista`, koji je od
  27.12.2026 dodatak (vidi „Odluke vlasnika od 27.12.2026“); `0.1.1` ide na staging, u produkciju tek uz posebno
  odobrenje vlasnika. Sedam tipiziranih `metric_types`
  (ključevi iz tabele metrika gore; svaki sa `type` i `unit`, `warnAbove` samo na brojevima) ulaze u manifest
  `0.2.0` zasebnim zadatkom, uz odobrenje vlasnika, i **objavljuju se tek kad centar na koji idu radi fazu 3**:
  stariji centar prihvata tip metrike samo kao `{ key, name, unit }` i odbija svako drugo polje, a verzija
  manifesta se ne može objaviti dvaput. Dok to ne bude, heartbeat šalje metrike koje centar odbacuje i broji
  (`metricsDropped`); to ne šteti. (Rebase faze 6 na `master` 2026-12-21 je vratio `0.1.0`: izmena manifesta nije
  deo ovog PR-a.)

### `GET /licence/details` (hotelova ruta, ne Admin Panela)

- Samo za uloge `owner` i `manager` (ostali dobijaju 403); radi u svakom stanju licence, i `NOT_ACTIVATED`,
  `EXPIRED` i `INVALID`. `GET /licence` ostaje kakav je (traka na vrhu, sve uloge).
- Odgovor: `{ installationId, state, reason, validUntil, graceUntil, expiryMode, modules, limits: [{ key, limit,
  used }], lastContactAt, update, telemetryRefusal }`. `telemetryRefusal` je `{ code, since }` dok Admin Panel
  odbija pun oblik heartbeata sa 422 (`code` je kod odbijanja, npr. `unknown_field`, `since` ISO vreme prvog
  odbijanja), inače `null`; ekran ga prikazuje srpskim tekstom (`TELEMETRY_REFUSALS`), nepoznat kod kao
  „nepoznat razlog". Svi rečnici ekrana (moduli, limiti, razlozi) čitaju samo sopstvene ključeve
  (`Object.hasOwn`), pa ključ sa servera kao `constructor` ili `__proto__` ostaje kakav jeste.
- Manifest (`0.1.1`) ima prazan `metric_types`, pa centar do objave `0.2.0` odbacuje sve metrike iz
  heartbeata (broji ih u `metricsDropped`); licenca, `services`, `errorCount` i `updateResult` stižu normalno. `expiryMode` (`safe_mode` ili `hard_lock`, `null` pre aktivacije) služi da
  rečenica o stanju na ekranu bude ista kao u traci na vrhu. `used` je popunjeno samo za `rooms` (aktivne jedinice) i `users` (aktivni korisnici),
  za ostale limite je `null`; `limit: null` znači bez ograničenja. `update` je `{ version, channel, notes }` iz
  sačuvanog cilja ili `null`; artefakti se ne vraćaju.
- Ekran: `/podesavanja/licenca` (link `Licenca` u meniju samo za vlasnika i menadžera).

## Potpisani zahtevi (kako je implementirano)

`signRequest` iz `@platform/licensing` (Platform Kit `packages/licensing/SPEC.md`, „Potpisani zahtevi"):

| Zaglavlje | Vrednost |
|---|---|
| `X-Installation-Id` | UUID instalacije iz aktivacije |
| `X-Timestamp` | ISO 8601 UTC sa `Z` |
| `X-Nonce` | `[A-Za-z0-9_-]{16,64}`, nikad ponovljen |
| `X-Signature` | base64url bez dopune, Ed25519 potpis (64 bajta) |

Potpisuje se pet redova spojenih sa `\n`: metoda (velika slova), cilj zahteva tačno kako je poslat (putanja +
query, uključujući prefiks iz `CENTRAL_ADMIN_URL`), `X-Timestamp`, `X-Nonce`, SHA-256 sirovog tela (hex). Admin
Panel odbija vreme van ±5 min i ponovljen nonce.

## Podešavanje vlasnika u Admin Panel UI (korak 4 plana)

Radi vlasnik u `http://<NAS>:3100`; Admin Panel kod se ne menja.

1. Proizvod `hotel`, podrazumevani režim isteka **`safe_mode`**.
2. Servisni token tipa **`product_publisher`** za proizvod `hotel` (prikazuje se jednom; čuva ga vlasnik).
3. Objava manifesta sa računara (koren repoa):
   `CENTRAL_ADMIN_URL=http://<NAS>:4100 HOTEL_PUBLISHER_TOKEN=<token> node scripts/publish-manifest.mjs`.
   Pre toga vlasnik potvrđuje `remote_toggle` vrednosti modula u `product/manifest.json`. Budući manifest `0.2.0`
   (tipizirane metrike) ide samo na centar sa fazom 3 (vidi „Šta mora da radi na Admin Panelu“).
4. Plan sa modulom **`hotel.core`** i limitima **`rooms`** (npr. 20) **i `users`** (npr. 10). Limit koji licenca
   ne nosi hotel tumači kao zabranu (`assertLimit`), pa bez `users` svako `POST /users` (i dodavanje osoblja)
   dobija `403 limit_exceeded`.
5. Pretplata na taj plan, instalacija u pretplati i aktivacioni kod za tu instalaciju (jednokratan).

Zatim korak 5 (`scripts/smoke-1a.mjs`, nastavljiv) i korak 6 (ručna provera) iz CLAUDE.md.

### Planovi i paketi: pravila

Hotel ne postavlja cene; planove pravi vlasnik u UI-ju. Pravila koja važe uvek:

1. Svaki plan nosi limite `rooms` **i** `users`. Ključ koji licenca ne nosi je zabrana (`assertLimit`).
2. Plan sadrži samo module koji imaju kod: jezgro (`hotel.core`, `hotel.folio`, `core: true`, pa ih nosi svaka
   licenca) i dodatke iz odeljaka faza 2, 3 i 4i ispod. Manifest navodi svih 18 ključeva i ključevi se ne menjaju
   (ugovor su), ali Admin Panel nema oznaku „još nije dostupno“: modul bez koda u planu prodaje ništa. Izuzetak je
   plan „Sve uključeno“ (ispod), koji po odluci vlasnika nosi svih 18.
3. Hotel sam sprovodi `required_by_profile` (npr. `hotel.fiscal_rs` za pravno lice i preduzetnika). Upozorenje
   u Admin Panelu kad pretplata nema takav modul još ne postoji; to je otvoren zahtev ispod.

Predlog paketa iz specifikacije hotela §4.4 (granice i cene vlasnik podešava; modula van gornje tačke 2 nema
smisla uključivati dok ne dobiju kod):

| Paket | Za koga | Moduli |
|---|---|---|
| Stan | vlasnik, 1–5 jedinica | jezgro + rentals + guest_portal + messaging + channels + door_locks |
| Agencija | upravljanje tuđim stanovima | Stan + owners + housekeeping + booking_engine + website |
| Mini | do 10 soba | jezgro + booking_engine + website + channels |
| Mali | do 30 soba | Mini + fiscal_rs + card_payments + housekeeping |
| Hotel | do 100 soba | Mali + rates_advanced + maintenance + b2b + pos_link + guest_portal + messaging |
| Pro | bez ograničenja | Hotel + door_locks + kasniji moduli |
| Custom | po dogovoru | proizvoljno |

`hotel.eturista` je dodatak (vidi ispod), pa ga nijedan paket iz tabele ne nosi sam; dodaje se paketu kad ga hotel
plati.

### Odluke vlasnika od 27.12.2026: e-Turista, prvi plan, prvi hotel

**e-Turista je dodatak.** `hotel.eturista` je u manifestu `core: false`, `remote_toggle: true`, bez zavisnosti.
Jezgro su samo `hotel.core` i `hotel.folio`. Hotel plaća e-Turistu samo ako mu treba.

| Modul | Akcije | Šta bez njega |
|---|---|---|
| `hotel.eturista` | `eturista.*` (kad modul dobije kod, plan `docs/superpowers/plans/2026-12-23-recepcija-gap.md`, Task 9) | rute `/eturista/*` 403 `module_not_licensed`; prijava gostiju ostaje `not_required`. Danas modul nema rutu, pa njegovo odsustvo ništa ne zatvara |

Manifest je zato podignut na `0.1.1` (28.12.2026), a sa njim i verzija `apps/hotel-api` i `apps/hotel-web`
(`publish-release.mjs` traži da manifest i `apps/hotel-api/package.json` imaju istu verziju, a `version.spec.ts`
da `hotel-web` ima istu kao `hotel-api`). Razlog: staging centar ima objavljen `0.1.0` sa `hotel.eturista` kao
`core: true`; ponovna objava istog broja bi vratila `409 manifest_version_exists` (skripta izlazi sa 0), a centar
bi i dalje sam dodavao e-Turistu svakoj licenci. `0.1.1` se objavljuje na staging (vlasnik, `publish-manifest.mjs`);
u produkciju ide tek uz posebno odobrenje vlasnika. Posle objave na stagingu, licenca bez `hotel.eturista` u planu
ga više ne nosi (provera `GET /licence`).

**Prvi plan: „Sve uključeno“.** Jedan plan sa svih 18 modula iz manifesta (jezgro i svi dodaci, i oni bez koda),
ograničen samo brojem soba:

- limit `rooms` sa brojem soba hotela;
- `users` i `gallery_storage_gb` moraju biti u planu kao **bez ograničenja** (`null`), jer hotel ključ koji
  licenca ne nosi tumači kao zabranu (`assertLimit`): bez `users` je `POST /users` 403 `limit_exceeded`, bez
  `gallery_storage_gb` svaki upload. `website_languages` treba isto (`null`): bez ključa sajt ima samo srpski.
  Ugovor i dalje podržava brojčani limit `users` za kasnije planove. `devices`, `lock_encoders`, `owners` i
  `installations` hotel danas ne proverava.
- Otvoreno (zahtev za Admin Panel, ne implementira se ovde): da li UI Admin Panela može da zada limit bez
  ograničenja (`null`). Ako ne može, upisuje se dovoljno velik broj, a to treba potvrditi na stagingu
  (`GET /licence/details`, `limit: null`).

**Prvi hotel radi na NAS-u, bez huba.** Hotel-api, recepcija, baza i Redis rade iz compose-a instalacije na NAS-u
hotela; hub (javni sajt, online rezervacije, portal za goste, link za karticu) se ne podiže. Dodaci huba
(`hotel.booking_engine`, `hotel.website`, `hotel.guest_portal`, `hotel.card_payments`) su u planu „Sve uključeno“,
ali bez huba ne služe ništa javno; podešavanja u recepciji rade. Zato za prvi hotel ne trebaju `hosted_service`
token, `HUB_*` promenljive ni kopija baze huba (vidi `docs/produkcija-licenca.md`).

## Šta mora da radi na Admin Panelu (faza 3)

Hotel radi i bez toga (povratak na `{ version }`, gore), ali ne vidi se sve:

| Šta | Potrebno |
|---|---|
| Pun heartbeat (`protocolVersion`, `seq`, `uptimeSec`, `services`, `errorCount`, `metrics`) | Admin Panel iz faze 3 (`phase-3-monitoring`). Stariji, prema planu, odbija sa 422 `unknown_field` (nije proverano). |
| Tipizirane metrike u floti, objava manifesta `0.2.0` | Isto. |
| `target` i `releaseChannel` u odgovoru, objava izdanja (`/v1/products/hotel/releases`) | Isto. |
| `POST /v1/crash-reports` | Isto. |

Da li faza 3 radi na stagingu (`<NAS>:4100`) nije proveravano; nije poznato koja verzija Admin Panela
tamo radi. Staging provera (zadatak 9 plana) tek sledi; dok se ne uradi, ne zna se da li se nova polja vide u floti.

## Zahtevi prema Admin Panelu (otvoreno)

Otvoren je zahtev iz faze 2 (ispod): modul `pos.hotel_link` na POS strani (u Admin Panelu nije implementiran; pominje
se samo u njegovom planu wizard-onboarding H3). Proizvod `hotel`, moduli `hotel.*`,
planovi, limiti i aktivacioni kodovi rade kroz postojeći UI i manifest. Faza 6 dodaje:

- **Upozorenje za zakonski obavezne module.** Admin Panel nema pravni oblik klijenta (`client.legal_form` nije
  implementirano), pa ne upozorava kad
  pretplata nema modul koji manifest označava `required_by_profile` (npr. `hotel.fiscal_rs` za pravno lice).
  Predlog: `client.legal_form` (`legal_entity`, `entrepreneur`, `natural_person`, prazno) i upozorenje, ne
  blokada, na ekranu pretplate. Hotel to sprovodi sam, pa je ovo udobnost operatera, ne bezbednost. Radi se kao
  zaseban zadatak u Admin Panel repou posle faze 4, uz odobrenje korisnika.

### Suspendovana ili otkazana pretplata (odluka vlasnika potvrđena)

Odluka „čitanje ostaje posle isteka" važi samo za pravi istek roka. Potpisana licenca nosi `subscription_status`
(`trial`, `active`, `past_due`, `suspended`, `cancelled`), a biblioteka `@platform/licensing` `suspended` i `cancelled`
vrednuje kao `EXPIRED` bez obzira na datume. Zato `LicenceGuard` te dve vrednosti razlikuje od isteka: svaka licencirana
ruta odgovara 403 `licence_suspended` (čitanje takođe), ruta `@Unlicensed` radi kao i pre. `GET /licence` i
`/licence/details` dobijaju polje `subscriptionStatus`, pa ekran Licenca piše „Suspendovana" umesto „Istekla".
Ništa nije traženo od Admin Panela ni Platform Kita: dovoljno je da Admin Panel izda novu reviziju sa tim statusom, što
već radi (heartbeat donosi novu licencu). „Opozvana" nema svoju vrednost u licenci; opoziv je 403 na pozivu
instalacije, a hotel ga pretvara u zaključavanje (odeljak niže).

**Opozvana instalacija (odluka vlasnika 2026-12-22: opozvana zaključava kao suspendovana, i čitanje).**
- Signal: `403` sa kodom `installation_revoked` na potpisanom pozivu instalacije (`POST /v1/heartbeat`,
  `GET /v1/license`; guard `installation-auth.guard.ts` ga daje tek posle provere potpisa). Samo taj kod: drugi 403
  (ili 429, 5xx, mreža) ništa ne menja.
- Trajnost: hotel upisuje `installation_licence.revoked_at` (migracija `0034`) i učitava ga pri startu, pa opoziv
  preživljava restart i nedostupan Admin Panel. Potpisana licenca u bazi ostaje netaknuta i može i dalje da piše
  `VALID`; `GET /licence` tada vraća `subscriptionStatus: "revoked"`, a ekran Licenca „Opozvana".
- Posledica: svaka licencirana ruta je `403 licence_revoked` (čitanje takođe); `@Unlicensed` rute rade. Odjava,
  naplata, računi i zatvaranje dana (`SUSPENDED_STILL_ALLOWED`) prate isto pravilo kao pod suspenzijom, tj. ostaju kao
  što su (odluka vlasnika niže važi i za opoziv). Hook pri odjavi (`isModuleEnabled`) ne radi ništa. Te četiri
  akcije guard zatvara samo kad je potpisana licenca i istekla u `hard_lock` (`expired_hard_lock`); opozvana a još
  važeća licenca ih zadržava. Baner i ekran Licenca zato pišu „zaključano sve" samo za opozvanu + istekla + `hard_lock`.
- Poništavanje: samo nova potpisana licenca (200 na `GET /v1/license`, proverena i sačuvana) ili ponovna
  aktivacija (novi red u `installation_licence`). Čim Admin Panel opet odgovori 200 na heartbeat, hotel odmah
  traži licencu bez `If-None-Match` (304 ne bi ništa poništio), čak i kad revizija nije nova. Sam 200 na heartbeat ne
  poništava opoziv.
- Hub je drugačiji: njegova provera tenanta (`POST /v1/licenses/check`) ne daje `installation_revoked`. Opozvana
  instalacija tenanta stiže kao potpisan `none` (200), koji hub već upisuje trajno (odeljak Faza 3).

**Odluka vlasnika potvrđena (2026-12-23): odjava, naplata, računi i zatvaranje dana gostiju koji su već u kući pod
suspenzijom ostaju kako su, bez širenja API-ja (isto važi za opoziv).**
Ostavljeno je kako je bilo (`SUSPENDED_STILL_ALLOWED` u `safe-mode.ts`: `stay.check_out`, `folio.pay`,
`folio.document`, `business_day.close`), pa rade u `safe_mode`, a u `hard_lock` su zatvoreni kao pre.
Odlukom vlasnika od 2026-12-28 (Q3) dodata je `eturista.check_out` (odjava gosta na e-Turisti, `POST
/eturista/check-out/:stayGuestId`) po istom pravilu, a istog dana i `eturista.view` (lista `GET /eturista/queue`,
samo gosti u kući i odjave tog poslovnog dana, bez napomene i reference). `eturista.check_in` i izvoz
(`eturista.export`, posebna radnja) ostaju zaključani. `SUSPENDED_STILL_ALLOWED` sada ima šest radnji.
Povraćaj novca (`POST /stays/:id/folio/refunds`) deli akciju `folio.pay`, pa pod suspenzijom prati isto pravilo.

**Odluka vlasnika (2026-12-28, L1): ekran poslovnog dana sme da pročita dan koji zatvara.** `GET /business-day` dobija
sopstvenu akciju `business_day.status` (odvojenu od `business_day.view`, koja i dalje pokriva zatvorene dane
`GET /business-days`, `GET /business-days/:day` i `GET /reports/daily`) i ona je u `SUSPENDED_STILL_ALLOWED` i u
`SAFE_MODE_ALLOWED`. Pod suspenzijom i opozivom vraća isto što i inače: otvoreni dan, današnji datum, kašnjenje,
poslednje zatvaranje, grešku automatskog zatvaranja, blokade (broj rezervacije, jedinica, odlazak; bez imena i
kontakata gostiju) i brojeve za dan. Zatvoreni dani i njihovi izveštaji ostaju zaključani. Kao i ostale akcije iz tog
skupa, ide kroz resolver, pa je pod `hard_lock` i dalje `expired_hard_lock`.
**Odluka vlasnika (2026-12-28, D1): ključ za automatizaciju ovu rutu pod suspenzijom i opozivom ne čita** (važi pravilo
od 27.12. da ključ pod zaključavanjem ne dobija ništa novo): dobija 403 `licence_suspended` / `licence_revoked` kao i
ostale rute. Prijavljena osoba je čita. Van zaključavanja ključ je čita kao i pre. U kodu: `SUSPENDED_SESSION_ONLY` u
`safe-mode.ts` i provera `req.apiKey` u `licence.guard.ts`; testovi `mcp-keys.e2e-spec.ts` (ključ i vlasnik u svakom
stanju) i `suspended-checkout-flow.e2e-spec.ts`.

**Storno probne stavke (2026-12-28, test režim, `docs/contracts/proforma-and-test-mode.md`).** Neponištena probna
stavka drži naplatu i odjavu (409 `training_charges_open`), pa bi ih bez storna pod istekom i zaključavanjem zaključala.
`POST /folio-lines/:id/reverse` zato dobija sopstvenu akciju `folio.line.reverse` (ranije `folio.correct`, koju i dalje
ima `POST /payments/:id/void`) i ona je u `SAFE_MODE_ALLOWED` i u `SUSPENDED_STILL_ALLOWED`. Guard propušta rutu, a
servis (`FolioService.reverseLine`) za pravu stavku, i za nepoznat id, pita `refusalFor(licence, folio.correct)` u
`licence.guard.ts` i vraća isti odgovor koji je guard davao do sada: `safe_mode_blocked` posle isteka, `licence_suspended`
pod suspenzijom, `licence_revoked` pod opozivom (`details: { module: "hotel.folio", action: "folio.correct" }`), pre 404 i
pre ponavljanja ključa zahteva. Probna stavka se stornira. Pod `hard_lock` (i suspendovana + `hard_lock`) ruta je
`expired_hard_lock` kao naplata i odjava. Ključ za automatizaciju ne dolazi do rute (`api_key_write_closed`).

**Odluka vlasnika (2026-12-27): „Recepcija sme da vidi goste radi odjave."** Pod suspenzijom, otkazom i opozivom
instalacije recepcija čita goste koji su sada u kući (`stay.status = in_house`) i njihove račune, koliko ekran odjave i
naplate traži. Otvoreno je tačno pet čitanja, označenih `@InHouseRead` (akcije `reservation.view` i `folio.view`,
`SUSPENDED_IN_HOUSE_READ`):

| Ruta | Šta vraća pod zaključavanjem |
|---|---|
| `GET /front-desk/board` | samo gosti u kući (odlasci i u kući); dolasci i zakasneli dolasci su prazni |
| `GET /reservations/:id` | rezervacija koja ima boravak u kući, samo sa boravcima u kući (datumi, noći, `totalMinor` samo njihov); od nosioca i gostiju boravka samo ime, prezime i jezik (bez e-adrese, telefona, napomene i podataka za e-Turistu), bez napomene rezervacije; daje `version` za odjavu |
| `GET /stays/:id/folio` | folio boravka u kući |
| `GET /stays/:id/folio/documents` | dokumenti boravka u kući |
| `GET /folio-documents/:id` | dokument čiji je boravak u kući (prikaz izdate potvrde) |

Za sve drugo isti je odgovor kao pre: 403 `licence_suspended` (opoziv: `licence_revoked`), sa istim `details`
(`module`, `action`). To važi i za nepoznat id, pa odgovor ne otkriva da li nešto postoji. Ostaje zaključano:
dolasci (`expected`), gosti koji nisu u kući i oni koji su odjavljeni (posle odjave njihov folio i potvrda više se ne
čitaju), pretraga i lista rezervacija (`GET /reservations`, i sa `q`), cena (`POST /reservations/quote`), nove
rezervacije, kalendar, lista gostiju, jedinice i tipovi, zatvoreni poslovni dani (`GET /business-days`; otvoreni dan
`GET /business-day` je otvoren od 2026-12-28, vidi gore), izveštaji i sve ostalo.
Pod suspenzijom gost u kući dakle može da se vidi, naplati i odjavi; dolasci, nove rezervacije, izmene i prijava
(check-in) ostaju zaključani. Odluka vlasnika (2026-12-27) važi i za automatizaciju: „MCP ne sme da dira novac", pa
nijedna novčana ruta (naplata, povraćaj, dokumenti, zatvaranje dana) nema `@AllowApiKey`.
Čitanja prolaze samo za prijavljenu osobu: ključ za automatizaciju (MCP) ne dobija ništa novo, a domaćinstvo do njih
ne stiže zbog uloge (`forbidden_role`, kao i pre). Čitanja idu i kroz resolver, pa `hard_lock` (suspendovana licenca
sa `hard_lock`, opozvana i istekla sa `hard_lock`) i dalje daje `expired_hard_lock`.

Kako je urađeno: guard je po akciji, a jedna akcija pokriva više ruta (`reservation.view` je i pretraga i cena), pa
spisak akcija ne bi bio dovoljan. Guard propušta samo rutu sa oznakom i na zahtev upisuje kod zaključavanja
(`licenceInHouseOnly`); `InHouseGate` pre čitanja proverava da li je boravak u kući, a tabla tada ne čita dolaske.
Testovi: `licence.guard.spec.ts`, `suspended-checkout-flow.e2e-spec.ts`, `licence-states.e2e-spec.ts` (spisak
pet ruta), `licence-revoked.e2e-spec.ts`, `licence-expiry-flows.e2e-spec.ts`, `mcp-keys.e2e-spec.ts`.

Ekran rezervacije (`components/reservation-detail.tsx`) jedinice i tipove sada čita uz `.catch`: pod suspenzijom su
zaključani, a stranica i dugme „Odjavi gosta" moraju da se otvore; ime nepoznate jedinice se ne prikazuje (umesto
pogrešnog „Jedinica nije dodeljena"). Poznata ograničenja koja nismo širili: posle odjave ekran ponovo čita
rezervaciju i dobija 403 (gost više nije u kući), pa poruka o odjavi ustupa mesto poruci o suspenziji; izdatu potvrdu
treba otvoriti pre odjave. Ekran poslovnog dana od 2026-12-28 čita otvoreni dan i pod suspenzijom i opozivom
(`business_day.status`), pa nudi „Zatvori dan"; lista zatvorenih dana ispod njega ostaje zaključana.

Baner i ekran Licenca razlikuju suspenziju (isto važi za opoziv) sa `safe_mode` (pregled i nove radnje ne rade;
odjava, naplata, računi i zatvaranje dana su na serveru dozvoljeni, ali se neki ekrani možda neće otvoriti; tekst
banera nije menjan u ovom zadatku) od
suspenzije sa `hard_lock` (ne radi ništa, ni odjava ni naplata, jer guard zatvara i te četiri akcije). Ekrani koji
čitaju zaključano (lista rezervacija, zatvoreni poslovni dani, rezervacija gosta koji nije u kući) umesto prazne strane
ili šifre greške prikazuju poruku „Pretplata je suspendovana ili otkazana. Obratite se podršci.". Pod `hard_lock`
(i suspenzija i opoziv sa njim) recepcija od 2026-12-28 gasi i odjavu, naplatu, račune i zatvaranje dana, sa razlogom.

Link čistačice: javno čitanje `GET /public/cleaning/:token` ostaje otvoreno pod pravim istekom (`cleaner.task.view`),
pa su rotiranje i deaktivacija linka (`POST /cleaners/:id/rotate`, `POST /cleaners/:id/deactivate`) izdvojeni u akciju
`cleaner.link.revoke` koja je u `SAFE_MODE_ALLOWED`. Dodavanje nove čistačice (`POST /cleaners`) i ostale izmene
ostaju zaključani. Pod suspenzijom i ovo odgovara 403 `licence_suspended` (nije u `SUSPENDED_STILL_ALLOWED`), pa se
link ne može opozvati, ali ni pročitati. Napomena: rotiranje vraća novi link; to je zahtev vlasnika ("rotacija").

Ključevi za automatizaciju (MCP, `docs/contracts/mcp-keys.md`) prate isto pravilo na `hotel.core`: lista
(`mcp_key.view`) i opoziv (`mcp_key.revoke`) su u `SAFE_MODE_ALLOWED`, pravljenje (`mcp_key.manage`) nije. Pod
`hard_lock`, suspenzijom i opozivom instalacije opoziv ključa je zaključan kao i sve ostalo, ali tada ni ključ ne
prolazi nijednu licenciranu rutu (isti `LicenceGuard`). Admin Panelu ne treba ništa novo: modul i manifest ostaju isti.

Faza 1b nije tražila ništa od Admin Panela. Nove akcije (gosti, prijava i odjava, folio, poslovni dan, pravni
profil, poruke) stoje na modulima `hotel.core` i `hotel.folio`, koji su oba već u manifestu kao core moduli
(`product/manifest.json` tada nije menjan, ostao je `0.1.0`). Spec 4.1 vodi `hotel.folio` kao jezgro,
pa plan iz koraka 4 ostaje kakav jeste. Da licenca staging instalacije zaista nosi `hotel.folio` vidi se na
`GET /licence` (to proverava korak 3 skripte `smoke-1b` iz Taska 14); ako ga ne nosi, to je zahtev za Admin Panel i upisuje
se ovde. Test `manifest.spec.ts` drži da akcije faze 1b (`ACTIONS_1B`) ne mogu da završe na modulu van `hotel.core` i
`hotel.folio`.

Faza 2, veza sa POS-om (Task 6): hotelske rute `/pos/*` stoje na modulu `hotel.pos_link`, koji je već u
`product/manifest.json`; plan hotela mora da ga nosi da bi se kasa povezala. Otvoreni zahtev: POS strana traži modul
**`pos.hotel_link`** u POS manifestu i u Admin Panelu (zaseban zadatak u POS i Admin Panel repou, unazad kompatibilan,
samo uz odobrenje korisnika). Ugovor: `docs/contracts/pos-link.md`.

### Faza 2: moduli u planu staging instalacije

Faza 2 dodaje rute na četiri dodatna modula. Svi su već u `product/manifest.json` kao dodaci (`core: false`), pa
**faza 2 nije menjala manifest** (tada `0.1.0`, od 28.12.2026 `0.1.1`; `manifest.spec.ts` drži verziju i da su modul
`hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b` i `hotel.pos_link` dodaci):

| Modul | Akcije | Šta bez njega |
|---|---|---|
| `hotel.housekeeping` | `hk.*`, `cleaner.*` | rute `/housekeeping/*`, `/cleaners/*`, `/ciscenje/*` su 403 `module_not_licensed`; hook pri odjavi ne pravi zadatak i ne prebacuje jedinicu u `dirty` |
| `hotel.maintenance` | `maint.*` | rute kvarova su 403 `module_not_licensed` |
| `hotel.b2b` | `company.*`, `invoice.*`, `sef.*` | firme, faktura firmi, SEF, `POST /reservations/:id/company` i plaćanje `company_account` su 403 `module_not_licensed` |
| `hotel.pos_link` | `pos.*` | `/pos/*` i upravljanje kasama su 403 `module_not_licensed` |

Test `manifest.spec.ts` drži da akcije sa tim prefiksima (`hk.`/`cleaner.`, `maint.`, `company.`/`invoice.`/`sef.`,
`pos.`) stoje samo na svom modulu.

Core module (`hotel.core`, `hotel.folio`, `core: true` u manifestu) centar sam dodaje u svaku
licencu: efektivni moduli su (plan ∪ dodatni ∪ core) minus uklonjeni, a uklanjanje core modula je greška
`core_module_removed`. Plan zato ne mora da ih navodi. `hotel.eturista` je od 27.12.2026 dodatak i plan ga mora
navesti.

Plan staging instalacije iz koraka 4 mora da nosi sva četiri modula (core moduli se dodaju sami), inače se faza 2
na stagingu ne vidi. Provera: `GET /licence` mora da navede `hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b` i
`hotel.pos_link`; ako neki nedostaje, vlasnik ga dodaje planu u Admin Panel UI (bez izmene koda), pa licenca stiže
sledećim heartbeat-om (do 5 min). Ako Admin Panel ne dozvoljava dodavanje, to je novi zahtev i upisuje se ovde.

Otvoren zahtev (POS i Admin Panel repo, zasebni zadaci, unazad kompatibilni, samo uz odobrenje korisnika): modul
`pos.hotel_link` u POS manifestu i u Admin Panelu. Hotel ga ne proverava i ne zavisi od njega.

### Faza 3: hotel-hub pita za module tenanta

Hub (`apps/hotel-hub`, `src/licensing/`) koristi rutu Admin Panela u potpisanom obliku (Admin Panel PR #45,
`docs/contracts/signed-license-check.md` u Admin Panel repou; od 2026-12-21).

**Redosled puštanja: hub sa hotel PR #14 sme tek posle Admin Panela sa PR #45.** Stariji Admin Panel odbija `nonce` i
`installationId` sa 422 (`rejectUnknownFields`). Hub to tretira kao ispad (tenanti drže poslednje provereno stanje do
`grace_until`), a `/health` piše „Centralni admin ne podržava potpisanu proveru N h; ažurirajte Admin Panel."

- `POST {HUB_CENTRAL_ADMIN_URL}/v1/licenses/check`, `Authorization: Bearer <token>`, telo
  `{ "clientId": "<uuid>", "installationId": "<uuid>", "nonce": "<32 znaka [A-Za-z0-9_-]>" }`.
  `clientId` je UUID klijenta u Admin Panelu (`POST /v1/clients` vraća `id`), tj. `client_id` iz licence koju je
  instalacija poslala pri uparivanju. `installationId` je `installation_id`
  žive (neopozvane) instalacije tenanta u hubu: isti UUID koji instalacija dobija pri kreiranju u centru
  (`installation.id`) i koji ulazi u `signed.payload.installation_id`; bez nje, ili kad nije UUID, polje se izostavlja. `nonce` je nov za
  svaki zahtev (`randomBytes(24)` u base64url).
- **Važi samo potpisan odgovor (`signed`).** Hub čita samo `signed.payload`; stara polja na vrhu (`status`,
  `subscriptionStatus`, `modules`, `limits`, `currentPeriodEnd`, `graceUntil`) se ne čitaju. Provera, redom: `format`
  je `1`; `payload.type` je `license_check`; `product` je `hotel`; `client_id`, `installation_id` (ili `null` kad nije
  poslat) i `nonce` su tačno ono što je hub poslao; `0 < expires_at - issued_at <= 10 min` (strože od tačke 7 ugovora
  Admin Panela: `issued_at` bira prozor ključa, pa bi duži rok pustio povučen ključ sa starim datumom); `issued_at` nije
  više od 5 min u budućnosti i `now < expires_at + 5 min` (`MAX_CLOCK_SKEW_MS`); ključ `key_id` postoji u skupu kome hub veruje i aktivan je u `issued_at` (`findKey`); potpis
  prolazi `verifyPayloadSignature` (`@platform/licensing`). Posle potpisa hub proverava i oblik: `issued_at`,
  `expires_at`, `current_period_end` i `grace_until` su strogi UTC ISO sa završnim `Z` (isti regex kao `ISO_UTC` u
  `@hotel/hub-protocol`, bez `Date.parse` popuštanja); `limits` su celi brojevi ≥ 0 ili `null`; `subscription_status`
  je `trial`, `active`, `past_due` ili `null`; `error_code` je string ili `null`. Bilo šta drugo, i odgovor bez
  `signed`, je „ne odgovara" (nikad `active`): hub ne pada nazad na nepotpisan oblik. Kad je sat huba pogrešan
  (`issued_at` u budućnosti ili `expires_at` prošao, oba za više od 5 min), poruka u logu navodi vreme huba i
  „proverite sat servera".
- **Skup ključeva:** hub kreće od `HUB_ROOT_KEYSET` i prihvata novije skupove iz `GET /v1/keys?since=<issued_at>`
  (`{ keySets: [...] }`) redom, preko `acceptKeySet` (zastareli se preskaču, svako drugo odbijanje zaustavlja hod).
  Ključ iz konfiguracije se ne koristi. Skup se drži u memoriji; nepoznat `key_id` pokreće jedan hod i jednu ponovnu
  proveru, pa odbijanje.
- `payload.result` `active` daje module i limite iz payload-a; `expired` je poseban status (samo čitanje, odeljak
  „Istek licence: čitanje ostaje" niže), `suspended` suspendovan tenant; `none` kao bez pretplate; `error`, nepoznata vrednost, ne-200 i istek (5 s) kao „ne odgovara". Odgovor se čuva 5 min po tenantu, u memoriji i u tabeli
  `tenant_licence` (migracija `0008`), pa ga zna i hub restartovan tokom ispada. Od migracije `0009` red ima
  `verified`: hub ga upisuje kao `true` samo posle potpisom proverenog odgovora i čita samo takve redove. Redovi od pre
  `0009` (nepotpisan JSON, koji je neko između huba i Admin Panela mogao da podmetne, npr. `active` do 2099) dobijaju
  `false` i nikad se ne drže kroz ispad.
- **Kako Admin Panel odgovara** (potvrđeno iz koda Admin Panela, PR #45): provera ne čita tabelu klijenata, samo
  pretplatu (`clientId` i proizvod iz tokena, status nije `cancelled`). Nepoznat, ali ispravan UUID je 200 sa
  potpisanim `none` (`modules: []`, `limits: {}`). Neispravan UUID, nepoznato polje ili loš `nonce` su 422 bez
  `signed`. Arhiviran klijent ne dira pretplatu: odgovor je normalan dok pretplata živi, a `cancelled` daje `none`.
  Klijent se ne briše niti opoziva (arhivira se; opozivaju se instalacije), pa 404 za klijenta ne postoji; 404 u hubu
  znači samo pogrešnu rutu. Suspendovana pretplata je `suspended`, van grace-a `expired` (sa `current_period_end` i
  `grace_until`), promena kataloga `error` sa `error_code`; sve je potpisano, a `error` je za hub ispad.
- **Opoziv instalacije tenanta u hubu nije 403.** Ruta provere nema guard instalacije: `installation_revoked` se na
  njoj ne javlja (proveri `hosted-api.service.ts`, Admin Panel `origin/master`). Opozvana instalacija je potpisan
  `none` (sledeća stavka), i to već zatvara tenanta trajno i kroz restart i ispad. 403 na ovoj ruti je samo
  odbijen servisni token (`forbidden_role`) i ostaje globalna greška kao pre.
- **Potpisan `none` zbog instalacije je pravo odbijanje (odluka 2026-12-21).** Ako `installationId` koji hub šalje
  nije aktivna instalacija te pretplate u Admin Panelu (opozvana, tuđa, nepoznata, npr. ponovna aktivacija bez novog
  uparivanja sa hubom), Admin Panel daje potpisan `none`. Hub ga upisuje kao i svaki proveren odgovor: tenant se odmah
  zatvara i zadržano stanje se briše, i kad Admin Panel posle toga ne odgovara. Popravka je novo uparivanje instalacije
  sa hubom.
- **Dok Admin Panel ne odgovara (od 2026-12-21, odluka orkestratora):** poslednji `active` odgovor važi po svom roku,
  do `graceUntil` (ako ga nema, do `currentPeriodEnd`), nikad duže. Globalnog prekidača od 24 h više nema: ispad sam
  ne zatvara sajt, booking, portal ni plaćanja tenanta čija licenca još traje. `active` odgovor bez ta dva datuma važi
  samo 5 min keša, osim u razmaku posle 429: ako je važio ili je prestao da važi manje od 5 min pre tog 429, važi do
  sledeće dozvoljene provere (`Retry-After`, najviše 1 h, plus 0–60 s), i kroz ponovljen 429, jer hub pre toga ne sme
  da pita, ali nikad duže od 1 h od prijema tog odgovora (posle restarta huba se to zaboravlja). Odgovor sa datumom
  429 ne produžava: važi do svog `graceUntil` (ili `currentPeriodEnd`), ni minut duže, i ne oživljava posle njega.
  Suspendovan ili istekao tenant ostaje zatvoren. Tenant bez ijednog poznatog odgovora je `none`
  (zatvoren). `GET /health` ostaje 200 i dok traje ispad vraća
  `adminPanel: { reachable: false, since, hours, message }`. Ispad se vodi po tenantu (odgovor za jednog tenanta ne
  briše ispad drugog, a obrisan tenant ne drži `/health`); `since` je najraniji početak među tenantima u ispadu, a
  poruka je za najteži ishod među njima, ne za poslednji viđen. Svih šest, od najtežeg (`OUTAGE_MESSAGE` u
  `health.controller.ts`):
  1. `not_configured`: „Provera licence na hubu nije podešena N h: HUB_ROOT_KEYSET, HUB_CENTRAL_ADMIN_URL ili
     HUB_CENTRAL_ADMIN_TOKEN nedostaje ili nije ispravan (razlog je u logu)."
  2. `untrusted`: „Potpis odgovora Centralnog admina nije prihvaćen N h (proverite sat servera i HUB_ROOT_KEYSET)."
     (odgovor 200 čiji `signed` hub odbija)
  3. `unsupported`: „Centralni admin ne podržava potpisanu proveru N h; ažurirajte Admin Panel." (422 pre #45)
  4. `rejected`: „Centralni admin odbija zahtev provere kao neispravan (422) N h; proverite client_id tenanta (razlog
     je u logu)." (422 sa drugim kodom)
  5. `unreachable`: „Centralni admin nije dostupan N h." (nema odgovora, 5xx, 404, istek)
  6. `throttled`: „Centralni admin ograničava broj provera (429) N h; tenanti zadržavaju poslednje provereno stanje."

  Svaki neuspeli
  pokušaj se loguje kao upozorenje. Isto važi za `503 no_signing_key` i `503 signing_key_unavailable` (Admin Panel nema
  aktivan ključ za potpis): to nije greška klijenta, hub drži poslednje potpisom provereno stanje do njegovog
  `grace_until` i nikad ga ne produžava. Potpisana licenca iz uparivanja samo dokazuje ko je tenant.
- **401/403 nije ispad.** Admin Panel odbija token sa 401 `token_invalid` (nepoznat ili opozvan) ili 403
  `forbidden_role` (token nije `hosted_service`). `forbidden_product` se na ovoj ruti ne javlja: ruta nema
  `:productKey` (`@ProductFromToken`), pa token drugog proizvoda dobija 200 sa odgovorom za taj proizvod. Potpisan
  payload tada nosi taj `product`, pa ga hub odbija kao „ne odgovara". Moduli van `hotel.*` u hotelskom `active`
  odgovoru se loguju jednom po promeni na nivou `error` i ništa ne otključavaju. Kod 401/403 hub drži poslednji odgovor
  kao kod ispada (po roku te licence), ali to jednom loguje na nivou `error` sa
  kodom (ponovo samo kad se kod promeni), a `GET /health` dok traje vraća
  `503 { status: "unavailable", reason: "credential_refused", adminPanel: { credential: "refused", httpStatus, code } }`
  (od pregleda #18), pa compose healthcheck vidi grešku. Prvi odgovor 200 to briše. `/health`
  ne zove Admin Panel; prikazuje poslednje viđeno stanje. Popravka: ispravan `HUB_CENTRAL_ADMIN_TOKEN` u `hotel.env`.
- **Opoziv hub tokena nije trenutni prekidač.** Tenant koji je ranije dobio odgovor zadržava ta prava do `graceUntil`
  tog odgovora (posle toga `none`); tenant bez ranijeg odgovora odmah dobija `none`. Za trenutno gašenje jednog tenanta služi
  suspenzija pretplate u Admin Panelu, ne opoziv tokena. Stiže sa sledećom proverom tenanta: najkasnije 5 min keša
  kad Admin Panel odgovara, a dok vraća 429 tek posle razmaka (`Retry-After`, najviše 1 h, plus 0–60 s).

**Ishod provere → ponašanje huba (odluka orkestratora 2026-12-21).** Tenanta zatvara samo potpisan odgovor `none`,
`suspended` ili `expired` (legitimni ishodi po ugovoru). Sve ostalo je ispad: tenant drži poslednje potpisom provereno
stanje do njegovog `grace_until` (inače `current_period_end`), nikad duže; tenant bez proverenog stanja je `none`.

| Ishod | Šta je za hub | Tenant | `/health` i log |
|---|---|---|---|
| 200, potpisan `active` | odgovor | moduli i limiti iz payload-a | — |
| 200, potpisan `none` (i nepoznat ispravan UUID), `suspended` | odgovor | zatvoren odmah, i kroz kasniji ispad i restart | — |
| 200, potpisan `expired` | odgovor | samo čitanje odmah, i kroz kasniji ispad i restart | — |
| 200, potpisan `error` (npr. promena kataloga) | ispad | drži poslednje provereno stanje | „nije dostupan N h" |
| 200 bez `signed`, nevažeći potpis, tuđ ili zastareo payload, loš oblik | ispad | drži | „Potpis … nije prihvaćen N h" |
| 401 `token_invalid`, 403 `forbidden_role` | odbijen servisni token | drži (pogrešan token ne sme tiho da gasi hotele) | glasno: `/health` 503 `credential_refused`, `error` u logu jednom po kodu |
| 404 (za klijenta ne postoji; samo pogrešna ruta ili URL) | ispad | drži | „nije dostupan N h" |
| 422 `unknown_field` (Admin Panel pre #45 ne zna `nonce` ni `installationId`), ili 422 bez koda | ispad (`SignedCheckUnsupported`) | drži | „ne podržava potpisanu proveru N h; ažurirajte Admin Panel" |
| 422 sa drugim kodom (`validation_error`: loš UUID klijenta, polje ili `nonce`, bez `signed`) | ispad (`CheckRejected`, follow-up #18) | drži | „odbija zahtev provere kao neispravan (422) N h; proverite client_id tenanta" |
| `HUB_CENTRAL_ADMIN_URL`, `HUB_CENTRAL_ADMIN_TOKEN` ili `HUB_ROOT_KEYSET` nedostaje ili nije ispravan | ispad (`HubNotConfigured`) | drži | „Provera licence na hubu nije podešena N h" |
| 429 `rate_limited` | ispad (`AdminPanelThrottled`) | drži po roku odgovora (odgovor bez datuma do sledeće provere, najviše 1 h od prijema); taj tenant se ponovo pita tek posle većeg od 5 min i `Retry-After` (najviše 1 h), plus nasumičnih 0–60 s (po tenantu, ne za ceo token); isto i za 429 na `GET /v1/keys` | „ograničava broj provera (429) N h" |
| 5xx (i `503 no_signing_key`), mreža, istek (5 s), preusmerenje | ispad | drži | „nije dostupan N h" |

**Koji odgovor važi (pregled #18).** Redosled određuje potpisan `issued_at` (sat Centralnog admina), ne sat huba ni
redosled stizanja: odgovor potpisan kasnije pobeđuje i kad stigne prvi. Kod jednakog `issued_at` zatvarajući odgovor
(`none`, `suspended`) zamenjuje `active`, nikad obrnuto (sumnja ide ka zatvaranju). Red u `tenant_licence` datiran više
od 5 min (`MAX_CLOCK_SKEW_MS`) posle sata huba (sat vraćen unazad) ne blokira nov upis. Upis je uslovan po istom
pravilu (`answered_at` = `issued_at`; `received_at` iz migracije `0010` je vreme prijema po satu huba i meri 5 min keša
`active` odgovora bez datuma); nepotvrđen red od pre `0009` (`verified = false`) se uvek prepisuje. Po tenantu je u
toku najviše jedna provera (single flight): ko stigne dok traje, čeka isti odgovor. Neuspela provera drži najnoviji
odgovor koji zna ovaj proces ili `tenant_licence` (drugi proces huba je možda upisao noviji, npr. potpisan `suspended`).
Vreme kad je zadržani odgovor poslednji put suđen (sat unazad ga ne spušta) čuva se u `tenant_licence.judged_at`
(migracija `0012`, samo raste, rutinski upis najviše jednom u minut po tenantu dok je odgovor još zadržan; upis kad
suđeno vreme prvi put pređe kraj zadržanog odgovora (`holdsUntil`, a za `active` bez datuma prijem + 5 min) ide odmah,
bez prigušenja), pa ga hub posle restarta čita nazad i sat vraćen unazad tokom ispada ne otvara ponovo zatvorenog
tenanta. Isto suđeno vreme važi i za zadržavanje posle 429: odluka se donosi prema njemu, ne prema satu huba koji je
možda vraćen unazad. Potpisan odgovor vraća `judged_at` na sat huba u istoj naredbi (upsert) kojom se odgovor upisuje, pa
neuspeh ne ostavlja budući `judged_at` uz upisan odgovor; samo kad `tenant_licence` već ima noviji odgovor (ovaj se ne
upisuje) vraćanje je zasebna naredba, a ako ona padne (upozorenje u logu) ispravlja ga sledeći potvrđen odgovor.

**`/health` 503 (pregled #18).** Pored nedostupne baze, `/health` vraća 503 dok Centralni admin odbija token (401/403,
`reason: "credential_refused"`) i dok tenanti postoje, a nijedan nema potpisom proveren odgovor u `tenant_licence`
(`reason: "licence_never_verified"`): hub nikad nije imao ispravnu proveru licence. Bez ijednog tenanta (nov hub pre
`tenant-cli create`) ostaje 200. Ispad Centralnog admina posle bar jednog proverenog odgovora ostaje 200 sa
upozorenjem. Prva 3 min posle starta (`STARTUP_GRACE_MS`, mereno monotonim satom procesa) odgovor je 200: odbijen
token je u telu kao `adminPanel: { credential: "refused", httpStatus, code }`, a umesto `licence_never_verified` u telu je samo
`adminPanel` sa porukom ispada ako je neka provera već pala (sam razlog `licence_never_verified` se u roku ne
prikazuje); `deploy.sh` čeka zdrav kontejner (`--wait`) i ne sme da padne, a `hub-web` (`depends_on:
service_healthy`) kreće. Posle toga je
503 i bez ijednog zahteva: hub pri startu i na svakih 5 min sam proverava jednog tenanta (onog koga je najdavnije
proverio), i kad proverenih redova već ima. Zato se odbijen token (503 `credential_refused`) ili nepodešen hub
(upozorenje „Provera licence na hubu nije podešena", 200 dok postoji proveren red) vidi i bez saobraćaja, a 503 se
sam povlači kad Centralni admin počne da odgovara (bez restarta). Popravka tokena ili `HUB_ROOT_KEYSET` traži restart
`hub-api`, a time i novih 3 min.

Oblik potpisanog payload-a (proveren 2026-12-21 prema Admin Panel `origin/master` `aa78f20`; potpis provere
je u `apps/admin-api/src/hosted-api/hosted-api.service.ts` (`signCheck`, a payload gradi `licenseCheckPayload`);
datoteke `signed-check.ts` nema. Sva polja su uvek prisutna, `null` znači „ne važi"). Hub čita
snake_case polja iz `signed.payload`, ne camelCase polja sa vrha. Oblik je isti kao za instalaciju:
`product`, `clientId`, `installation_id`, `nonce`, `issued_at` plus rezultat provere.

| `result` | Polja | Hub |
|---|---|---|
| `active` | `subscription_status` (`trial`, `active` ili `past_due`), `modules`, `limits`, `current_period_end`, `grace_until` | moduli i limiti važe; grace posle `current_period_end` i dalje stiže kao `active` |
| `expired` | `modules: []`, `limits: {}`, `current_period_end`, `grace_until` | `expired`: moduli poslednjeg proverenog `active` odgovora, samo za čitanje |
| `suspended`, `none` | `modules: []`, `limits: {}` | suspendovan / bez pretplate |
| `error` | `error_code` (npr. promena kataloga) | „ne odgovara" |

Uz to `type`, `product`, `client_id`, `installation_id`, `nonce`, `issued_at` i `expires_at` (`issued_at` + 10 min).
Potpis: Ed25519 nad RFC 8785 kanonskim JSON-om payload-a, base64url bez dopune.

- `limits`: broj je gornja granica, `null` je neograničeno, **ključ koji nedostaje je zabrana** (nikad neograničeno; isto
  kao `assertLimit` u `hotel-api`, `licence.service.ts`). Hub limite proverava po obliku (ceo broj ≥ 0 ili `null`, inače
  „ne odgovara") i nosi ih u `TenantModules.limits`; nijedna hub ruta ih još ne troši.
- `grace_until` (inače `current_period_end`) određuje koliko `active` odgovor važi dok Admin Panel ne odgovara; bez njih
  odgovor važi samo 5 min. `subscriptionStatus` hub ne koristi (prikaz grace/past_due nije urađen: `/health` je javan
  i nije po tenantu). **Hub traži od Admin Panela:** `active` odgovor treba uvek da nosi `graceUntil` ili
  `currentPeriodEnd` (po tabeli gore već nosi). Ako ih ne nosi, ispad Admin Panela posle 5 min zatvara i tenante
  sa važećom licencom. Provereno 2026-12-21 u `hosted-api.service.ts` (Admin Panel `master`): oba polja su uvek
  string za `active` (`graceUntil` = `currentPeriodEnd` + `graceDays` proizvoda).
- **Urađeno 2026-12-21 (ranije otvoren zahtev):** hub tokom ispada drži samo poslednje *potpisom provereno* stanje
  (`tenant_licence.verified`, migracija `0009`).
- Drugo polje u telu je 422 `unknown_field`, neispravna vrednost (ne-UUID, loš `nonce`) 422 `validation_error`; za
  hub su oba ispad sa porukom o ažuriranju Admin Panela, ne zatvaranje tenanta. Ruta ima `HostedThrottlerGuard`:
  prekoračenje je 429 `rate_limited`: za hub ispad sa razmakom po tenantu (tabela gore), nikad zatvaranje.
- `hotel-api` ovu rutu ne zove (koristi `/v1/installations/activate`, `/v1/license`, `/v1/heartbeat`, `/v1/keys`).

**Istek licence: čitanje ostaje (odluka vlasnika 2026-12-22).** Posle pravog isteka (potpisan `result: expired`)
javni sajt i portal gosta ostaju čitljivi, a sve novo i sve izmene su zaključani. Hub tada drži status `expired` i
module poslednjeg proverenog `active` odgovora (Admin Panel za `expired` šalje `modules: []`); bez ranijeg `active`
odgovora, ili posle `suspended` ili `none`, `expired` nema modula, pa je i čitanje zatvoreno. Nepotpisan ili neproveren
odgovor nikad nije istek: ostaje ispad i `active` važi po svojim rokovima. `suspended` i `none` zaključavaju sve kao
ranije. Status se čuva i u `tenant_licence` (migracija `0011` dodaje `expired` u proveru).

Svaka ruta ima oznaku pristupa: `read` radi i posle isteka, `write` traži `active`, `open` nema licencnu kapiju.
Ruta bez oznake je `write` (`TenantModule(modul, 'read')`, `grants(odgovor, modul, pristup)`); `GATES` u
`licensed-routes.e2e-spec.ts` ne propušta rutu bez oznake.

| Ruta | Pristup |
|---|---|
| `GET /v1/sites/resolve`, `GET /v1/sites/media/:sha256` (`hotel.website`) | `read` |
| `GET /v1/portal/:token` (`hotel.guest_portal`) | `read` |
| `GET /v1/payments/links/:token` (`hotel.card_payments`) | `read` |
| `POST /v1/portal/:token/checkin`, `POST /v1/payments/links/:token/start` | `write` (posle isteka `403 module_not_licensed`, ne `404`) |
| `GET config`, `GET availability`, `POST requests` na `/v1/public/:publicKey` (`hotel.booking_engine`) | `write` (služe samo novoj rezervaciji) |
| `POST /v1/sync/blobs/missing`, `PUT /v1/sync/blobs/:sha256`, svaki okvir na `WS /v1/sync` (objava sajta, `portal.invite`, `card_link.create`) | `write` (potreban `active`) |
| `POST /v1/payments/callback/:provider`, mock rute, `/health`, `/v1/pair`, `OPTIONS`, `/internal/tls/ask` | `open` (callback beleži već uzet novac bez obzira na licencu) |

Posle isteka `POST /v1/payments/links/:token/start` i `POST /v1/portal/:token/checkin` odgovaraju `403 module_not_licensed`
(gost ima važeći link, pa razlog nije tajna) umesto `404`; `suspended` i `none` ostaju jedinstveni `404`. `GET` stranice
plaćanja i portala, kao i `GET /v1/sites/resolve`, tada nose polje `licence: 'expired'`: stranice sakrivaju „Plati“ i
formu za prijavu, a stranica rezervacije prikazuje poruku da rezervacije nisu dostupne umesto forme.

**Provera pre deploya migracije `0011` (vlasnik, samo čitanje):** do `0011` je potpisan `expired` čuvan kao
`suspended` bez modula. Takvi redovi ostaju potpuno zatvoreni (ni čitanje) dok Admin Panel ne vrati novi potpisan
odgovor, a hub ga traži na svakih 5 minuta; ako Admin Panel u međuvremenu nije dostupan, ostaju zatvoreni. To nije greška:
hub ne može da razlikuje stari `expired` od pravog `suspended` dok ne dobije nov proveren odgovor. Spisak tenanta na koje
se to odnosi:

```sql
SELECT t.slug, l.status, l.answered_at
  FROM tenant_licence l JOIN tenant t ON t.id = l.tenant_id
 WHERE l.status = 'suspended' AND l.modules = '[]'::jsonb AND l.verified
 ORDER BY l.answered_at;
```

Svaki red je ili pravi `suspended`, ili stari istek. Posle prvog novog odgovora Admin Panela stari istek postaje
`expired`, ali bez modula: poslednji poznati odgovor je bio `suspended`, pa čitanje ostaje zatvoreno dok tenant ne
obnovi licencu (nova `active` pretplata). Čitanje posle isteka važi za istek koji hub dočeka sa već proverenim `active`
odgovorom. Pravi `suspended` ostaje `suspended`. Upit se pokreće ručno na bazi hub-a; sesija koja je ovo pisala nije
ništa izvršila.

**Pin korenog skupa (`HOTEL_ROOT_KEYSET`, `HUB_ROOT_KEYSET`):** isti parser (`@hotel/hub-protocol` `parseRootKeySet`,
kriptografija iz `@platform/licensing`). Posle rotacije Admin Panel potpisuje novi skup starim ključem kome u tom istom
skupu daje `active_until = issued_at`; takav skup (ono što `GET /v1/keys` tada vraća) se sada prihvata. Potpis se i dalje
proverava (`acceptKeySet`), potpisnik mora biti ključ iz tog skupa aktivan u `issued_at` po svom stvarnom prozoru.
Odbijen pin: `hotel-api` ne startuje licenciranje (`HOTEL_ROOT_KEYSET is not a valid key set (root_keyset_invalid: …)`),
hub loguje isto sa `HUB_ROOT_KEYSET` i ne uparuje. Samoprovera potpisa hvata samo oštećen ili izmenjen paste
(skup se proverava sopstvenim ključem); poverenje u pin dolazi od operatera koji ga je preneo iz Admin Panela, a goli
oblik `{issued_at, keys}` nema potpis uopšte.

**Traži od vlasnika (UI Admin Panela, bez izmene koda):** servisni token uloge **`hosted_service`** za proizvod
`hotel`. Vlasnik ga dopisuje u `/volume1/ci/hotel/hotel.env` kao `HUB_CENTRAL_ADMIN_TOKEN` (vrednost se ne ispisuje i
ne ide u repo), uz `HUB_CENTRAL_ADMIN_URL=http://<NAS>:4100`. Bez njih je svaki tenant `none`. Od potpisane
provere (2026-12-21) i `HUB_ROOT_KEYSET` je obavezan za module: bez njega hub ne može da proveri nijedan odgovor, pa
svaki tenant drži samo poslednje provereno stanje (do `grace_until`), a `/health` prikazuje ispad.

### Faza 3: moduli i limiti u planu staging instalacije

Sve je već u `product/manifest.json` (dodaci, `core: false`), pa **faza 3 nije menjala manifest** (tada `0.1.0`)
(`manifest.spec.ts` drži verziju i tačan spisak 13 akcija faze 3). Plan staging instalacije mora da nosi:

| Modul ili limit | Akcije | Šta bez njega |
|---|---|---|
| `hotel.booking_engine` | `request.*`, `widget.manage` | zahtevi i online podešavanja 403 `module_not_licensed`; na hubu pretraga i slanje zahteva 403 |
| `hotel.website` | `gallery.*`, `site.*` | galerija i sajt 403; hub prikazuje „Sajt je privremeno nedostupan.", a slike sajta su 404 (od 2026-12-21) |
| `hotel.guest_portal` | `portal.*` | portal 403 u recepciji, 404 na hubu |
| `hotel.card_payments` | `card_link.create` | link za karticu 403 u recepciji, stranica plaćanja 404 na hubu |
| limit `website_languages` | | bez ključa sajt ima samo srpski |
| limit `gallery_storage_gb` | | bez ključa svaki upload je 403 `limit_exceeded` (odsutan limit je zabrana) |

`hub.manage` je na `hotel.core`, a `ips.view` na `hotel.folio` (jezgro). Provera: `GET /licence` mora da navede četiri
modula i oba limita; ako nešto fali, vlasnik ga dodaje planu u Admin Panel UI (bez izmene koda). Hub čita module istog
klijenta preko `licenses/check`, pa ista izmena plana važi i za hub (keš do 5 min).

### Faza 4i: modul `hotel.channels` (iCal)

Modul `hotel.channels` već postoji u `product/manifest.json` kao dodatak (`core: false`, zavisi od `hotel.core`), pa
**faza 4i nije menjala manifest** (tada `0.1.0`). Akcije `ical.view`, `ical.manage`, `ical.refresh` (i `ical.convert`
sa Taskom 6) stoje samo na tom modulu; `manifest.spec.ts` to drži. Plan staging instalacije mora da nosi `hotel.channels`,
inače su rute `/ical/*` 403 `module_not_licensed`, a posao povlačenja ne radi. Provera: `GET /licence` mora da navede
`hotel.channels`; ako fali, vlasnik ga dodaje planu u Admin Panel UI (bez izmene koda), pa licenca stiže sledećim
heartbeat-om (do 5 min). Hub (izvoz, kad stigne) čita isti modul preko `licenses/check`.

Istek licence ili isključen modul zaustavlja povlačenje, a blokovi sa kanala ostaju (odluka vlasnika 3). Nema novog zahteva
za Admin Panel. Detalji: `docs/contracts/ical.md`.

### Izveštaji

Izveštaji (`/reports/*`) koriste samo `hotel.core` (popunjenost) i `hotel.folio` (prihod, noćenja i taksa, dnevni izveštaj) i nemaju novi modul ni novi zahtev prema Admin Panelu; manifest zbog njih nije menjan. Akcije `report.occupancy`, `report.revenue` i `report.tax` su samo za čitanje i rade u sigurnom režimu. Pitanje posebnog modula `hotel.reports` ostaje otvoreno do go-live (odluka vlasnika); dodavanje bi bio zaseban zadatak u Admin Panel repou.

### Recepcija

Kad se e-Turista uključi, plan staging instalacije mora nositi `hotel.eturista`; nema novog zahteva za Admin Panel (rute recepcije koriste samo `hotel.core`, vidi `docs/contracts/reception.md`).
