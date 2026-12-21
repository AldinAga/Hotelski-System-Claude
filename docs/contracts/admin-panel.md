# Ugovor hotel ↔ Centralni Admin Panel

Admin Panel (`D:\Claude\Admin Panel`, staging API `http://192.168.1.199:4100`, UI `:3100`) je za hotel samo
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
| `CENTRAL_ADMIN_URL` | Osnovni URL API-ja (staging `http://192.168.1.199:4100`). Bez njega aktivacija daje 503 `licensing_not_configured`, a aktivirana instalacija ne šalje heartbeat (API to jednom loguje pri pokretanju). |
| `CENTRAL_ADMIN_ALLOW_HTTP` | `true` dozvoljava plain http (samo LAN staging). |
| `HOTEL_ROOT_KEYSET` | Izlaz `GET /v1/keys` (JSON ili base64), zakucan pri instalaciji: sidro poverenja. Ne čita se iz baze. |
| `HOTEL_SECRET_KEY` | 32 bajta, base64url; šifruje privatni ključ instalacije u bazi. Bez njega (ili neispravan) nema potpisanih zahteva; API to jednom loguje pri pokretanju. |
| `HOTEL_PUBLISHER_TOKEN` | Servisni token `product_publisher`, samo u okruženju pri objavi manifesta i izdanja; nikad u repou. |
| `HOTEL_CRASH_SPOOL_DIR` | Direktorijum za spool pada procesa; mora da bude privatan i da preživi ponovno pravljenje kontejnera (hosted compose ga montira kao volume). Bez nje: privremeni direktorijum sistema, samo za razvoj. |
| `HOTEL_CRASH_REPORTS` | `false` isključuje izveštaje o padu (i slušanje i slanje, bez restarta). Svaka druga vrednost, ili bez nje, znači uključeno. |

Svi pozivi hotela idu sa `redirect: 'error'` (3xx ne prenosi aktivacioni kod ni potpise na drugu adresu),
`accept: application/json`, telo `application/json`, i vremenskim ograničenjem.

## Rute koje hotel koristi

### `POST /v1/installations/activate` (javna, kod je akreditiv)

- Zahtev: `{ "code": "<aktivacioni kod>", "publicKey": "<base64url 32 bajta Ed25519 javnog ključa>" }`.
  Hotel pravi par ključeva lokalno; privatni ključ se čuva šifrovan (`HOTEL_SECRET_KEY`).
- Odgovor 200: `{ installationId, license: <potpisan envelope>, keySet: <potpisan key set> }`.
- Kod je jednokratan: ponovna aktivacija istim kodom je odbijena. Admin Panel ograničava pokušaje po IP-u.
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
  isticala 30 + 7 dana posle poslednjeg izdavanja (podrazumevani `lease_days` 30, `grace_days` 7); izveštaj
  `docs/reports/2026-12-21-licenca-istek.md`.
- Hotel envelope proverava sa `@platform/licensing` pre nego što ga sačuva.

### `POST /v1/heartbeat` (potpisan zahtev)

Pun oblik tela (`HeartbeatBody` u `licensing/heartbeat-payload.ts`):

```
{ version, protocolVersion, seq, uptimeSec?, services?, errorCount?, updateResult?, metrics? }
```

| Polje | Šta je i ko ga piše |
|---|---|
| `version` | Verzija iz `apps/hotel-api/package.json` (sada `0.1.0`, ista kao manifest, jer `publish-release.mjs` traži da se poklapaju; `hotel-web` ima istu, `version.spec.ts` pada kad se razlikuju). |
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

Isti ključevi idu u `metric_types` budućeg manifesta `0.2.0` (vidi objavu manifesta ispod); manifest u repou je i dalje `0.1.0`.

**`seq`.** Čuva se u `installation_licence.heartbeat_seq` i uzima pre svakog slanja jednom naredbom
(`nextHeartbeatSeq`), pa dva istovremena beata dobijaju različite vrednosti. Sledeća vrednost je
`max(seq + 1, minuti od 2026-01-01 UTC)`, a korak je ograničen na 999.999. Minuti, a ne sekunde epohe, jer
Admin Panel odbija prvi brojani `seq` iznad 1.000.000 (`docs/installation-api.md` na `7e26c6b`, nije
proverano). Zbog poda baza vraćena iz starijeg dump-a ipak šalje `seq` iznad svega što je ranije poslato.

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
  Izlaz 0 na uspeh i na `409 release_exists`; izlaz 1 na ostalo, sa listom problema.
- Registar slika nije izabran: `--ref` i `--digest` daje vlasnik. Nema korak u CI-ju.

### `GET /v1/keys` i `GET /v1/keys?since=<issued_at>` (javna)

- Bez `since`: trenutni potpisan key set (to je izvor za `HOTEL_ROOT_KEYSET` pri instalaciji).
- Sa `since`: `{ keySets: [...] }`, svi key set-ovi objavljeni posle tog trenutka, od najstarijeg.
  Hotel ih prihvata jedan po jedan (svaki potpisan prethodnim) pri aktivaciji, pri pokretanju, svaka 24 h i
  kad licenca nosi nepoznat ključ. `Cache-Control: public, max-age=300`.

### `POST /v1/products/hotel/manifests` (servisni token)

- `Authorization: Bearer <product_publisher token>`; telo je `product/manifest.json`.
- 2xx objavljeno; `409 manifest_version_exists` znači da je ta verzija već objavljena (nije greška za
  skriptu); ostala odbijanja nose listu problema, skripta ih ispisuje i izlazi sa 1.
- Svaka izmena manifesta traži veću `version`.
- Manifest u repou ostaje `0.1.0` (`metric_types: []`), isti kao objavljeni. Sedam tipiziranih `metric_types`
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
  used }], lastContactAt, update }`. `expiryMode` (`safe_mode` ili `hard_lock`, `null` pre aktivacije) služi da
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

Radi vlasnik u `http://192.168.1.199:3100`; Admin Panel kod se ne menja.

1. Proizvod `hotel`, podrazumevani režim isteka **`safe_mode`**.
2. Servisni token tipa **`product_publisher`** za proizvod `hotel` (prikazuje se jednom; čuva ga vlasnik).
3. Objava manifesta sa računara (koren repoa):
   `CENTRAL_ADMIN_URL=http://192.168.1.199:4100 HOTEL_PUBLISHER_TOKEN=<token> node scripts/publish-manifest.mjs`.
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
2. Plan sadrži samo module koji imaju kod. Na ovoj grani to su `hotel.core`, `hotel.folio` i `hotel.eturista`
   (sva tri `core: true`, pa ih nosi svaka licenca; za `hotel.eturista` kod još ne postoji, faza 1c). Manifest
   navodi svih 18 ključeva i ključevi se ne menjaju (ugovor su), ali Admin Panel nema oznaku „još nije
   dostupno“: plan sa `hotel.channels` danas prodaje ništa.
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

## Šta mora da radi na Admin Panelu (faza 3)

Hotel radi i bez toga (povratak na `{ version }`, gore), ali ne vidi se sve:

| Šta | Potrebno |
|---|---|
| Pun heartbeat (`protocolVersion`, `seq`, `uptimeSec`, `services`, `errorCount`, `metrics`) | Admin Panel iz faze 3 (`phase-3-monitoring`). Stariji, prema planu, odbija sa 422 `unknown_field` (nije proverano). |
| Tipizirane metrike u floti, objava manifesta `0.2.0` | Isto. |
| `target` i `releaseChannel` u odgovoru, objava izdanja (`/v1/products/hotel/releases`) | Isto. |
| `POST /v1/crash-reports` | Isto. |

Da li faza 3 radi na stagingu (`192.168.1.199:4100`) nije proveravano; nije poznato koja verzija Admin Panela
tamo radi. Staging provera (zadatak 9 plana) tek sledi; dok se ne uradi, ne zna se da li se nova polja vide u floti.

## Zahtevi prema Admin Panelu (otvoreno)

Otvoren je zahtev iz faze 2 (ispod): modul `pos.hotel_link` na POS strani. Proizvod `hotel`, moduli `hotel.*`,
planovi, limiti i aktivacioni kodovi rade kroz postojeći UI i manifest. Faza 6 dodaje:

- **Upozorenje za zakonski obavezne module.** Admin Panel nema pravni oblik klijenta, pa ne upozorava kad
  pretplata nema modul koji manifest označava `required_by_profile` (npr. `hotel.fiscal_rs` za pravno lice).
  Predlog: `client.legal_form` (`legal_entity`, `entrepreneur`, `natural_person`, prazno) i upozorenje, ne
  blokada, na ekranu pretplate. Hotel to sprovodi sam, pa je ovo udobnost operatera, ne bezbednost. Radi se kao
  zaseban zadatak u Admin Panel repou posle faze 4, uz odobrenje korisnika.

Faza 1b nije tražila ništa od Admin Panela. Nove akcije (gosti, prijava i odjava, folio, poslovni dan, pravni
profil, poruke) stoje na modulima `hotel.core` i `hotel.folio`, koji su oba već u manifestu kao core moduli
(`product/manifest.json` ostaje `0.1.0`, nova verzija se ne objavljuje). Spec 4.1 vodi `hotel.folio` kao jezgro,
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
**manifest ostaje `0.1.0` i ne objavljuje se ponovo** (`manifest.spec.ts` drži verziju `0.1.0` i da su modul
`hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b` i `hotel.pos_link` dodaci):

| Modul | Akcije | Šta bez njega |
|---|---|---|
| `hotel.housekeeping` | `hk.*`, `cleaner.*` | rute `/housekeeping/*`, `/cleaners/*`, `/ciscenje/*` su 403 `module_not_licensed`; hook pri odjavi ne pravi zadatak i ne prebacuje jedinicu u `dirty` |
| `hotel.maintenance` | `maint.*` | rute kvarova su 403 `module_not_licensed` |
| `hotel.b2b` | `company.*`, `invoice.*`, `sef.*` | firme, faktura firmi, SEF, `POST /reservations/:id/company` i plaćanje `company_account` su 403 `module_not_licensed` |
| `hotel.pos_link` | `pos.*` | `/pos/*` i upravljanje kasama su 403 `module_not_licensed` |

Test `manifest.spec.ts` drži da akcije sa tim prefiksima (`hk.`/`cleaner.`, `maint.`, `company.`/`invoice.`/`sef.`,
`pos.`) stoje samo na svom modulu.

Plan staging instalacije iz koraka 4 mora da nosi sva četiri modula (plus `hotel.folio` iz jezgra), inače se faza 2
na stagingu ne vidi. Provera: `GET /licence` mora da navede `hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b` i
`hotel.pos_link`; ako neki nedostaje, vlasnik ga dodaje planu u Admin Panel UI (bez izmene koda), pa licenca stiže
sledećim heartbeat-om (do 5 min). Ako Admin Panel ne dozvoljava dodavanje, to je novi zahtev i upisuje se ovde.

Otvoren zahtev (POS i Admin Panel repo, zasebni zadaci, unazad kompatibilni, samo uz odobrenje korisnika): modul
`pos.hotel_link` u POS manifestu i u Admin Panelu. Hotel ga ne proverava i ne zavisi od njega.

### Faza 3: hotel-hub pita za module tenanta

Hub (`apps/hotel-hub`, `src/licensing/`) koristi postojeću rutu Admin Panela, bez izmene koda tamo:

- `POST {HUB_CENTRAL_ADMIN_URL}/v1/licenses/check`, `Authorization: Bearer <token>`, telo tačno `{ "clientId": "<uuid>" }`.
  `clientId` je `client_id` iz licence koju je instalacija poslala pri uparivanju.
- Odgovor `active` daje module; `expired` i `suspended` hub tretira kao suspendovan tenant; `none` kao bez pretplate;
  `error`, ne-200 i istek (5 s) kao „ne odgovara". Odgovor se čuva 5 min po tenantu, u memoriji i u tabeli
  `tenant_licence` (migracija `0008`), pa ga zna i hub restartovan tokom ispada.
- **Dok Admin Panel ne odgovara (od 2026-12-21, odluka orkestratora):** poslednji `active` odgovor važi po svom roku,
  do `graceUntil` (ako ga nema, do `currentPeriodEnd`), nikad duže. Globalnog prekidača od 24 h više nema: ispad sam
  ne zatvara sajt, booking, portal ni plaćanja tenanta čija licenca još traje. `active` odgovor bez ta dva datuma važi
  samo 5 min keša. Suspendovan ili istekao tenant ostaje zatvoren. Tenant bez ijednog poznatog odgovora je `none`
  (zatvoren). `GET /health` ostaje 200 i dok traje ispad vraća
  `adminPanel: { reachable: false, since, hours, message: "Centralni admin nije dostupan N h." }`. Svaki neuspeli
  pokušaj se loguje kao upozorenje. Odgovor nije potpisan: hub mu veruje jer stiže od Admin Panela uz `hosted_service`
  token. Potpisana licenca iz uparivanja samo dokazuje ko je tenant.
- **401/403 nije ispad.** Admin Panel odbija token sa 401 `token_invalid` (nepoznat ili opozvan) ili 403
  `forbidden_role` (token nije `hosted_service`). `forbidden_product` se na ovoj ruti ne javlja: ruta nema
  `:productKey` (`@ProductFromToken`), pa token drugog proizvoda dobija 200 sa odgovorom za taj proizvod (hotelski
  tenant ispadne `none`, ili stignu tuđi moduli npr. `pos.*`). Hub to prepoznaje po modulima van `hotel.*` u `active`
  odgovoru: loguje jednom po promeni na nivou `error`; takvi moduli ništa ne otključavaju. Hub tada drži poslednji odgovor
  kao kod ispada (po roku te licence), ali to jednom loguje na nivou `error` sa
  kodom (ponovo samo kad se kod promeni), a `GET /health` dok traje vraća
  `200 { status: "ok", adminPanel: { credential: "refused", httpStatus, code } }`. Prvi odgovor 200 to briše. `/health`
  ne zove Admin Panel; prikazuje poslednje viđeno stanje. Popravka: ispravan `HUB_CENTRAL_ADMIN_TOKEN` u `hotel.env`.
- **Opoziv hub tokena nije trenutni prekidač.** Tenant koji je ranije dobio odgovor zadržava ta prava do `graceUntil`
  tog odgovora (posle toga `none`); tenant bez ranijeg odgovora odmah dobija `none`. Za trenutno gašenje jednog tenanta služi
  suspenzija pretplate u Admin Panelu (stiže u roku od 5 min keša), ne opoziv tokena.

Oblik odgovora (proveren 2026-12-19 prema lokalnom Admin Panel `master` `fa2bb0e`,
`apps/admin-api/src/hosted-api/hosted-api.service.ts`; postavljeni Admin Panel može biti stariji):

| `status` | Polja | Hub |
|---|---|---|
| `active` | `subscriptionStatus` (`trial`, `active` ili `past_due`), `modules`, `limits`, `currentPeriodEnd`, `graceUntil` | moduli i limiti važe; grace posle `currentPeriodEnd` i dalje stiže kao `active` |
| `expired` | `modules: []`, `limits: {}`, `currentPeriodEnd`, `graceUntil` | suspendovan |
| `suspended`, `none` | `modules: []`, `limits: {}` | suspendovan / bez pretplate |
| `error` | `code` (npr. promena kataloga) | „ne odgovara" |

- `limits`: broj je gornja granica, `null` je neograničeno, **ključ koji nedostaje je zabrana** (nikad neograničeno; isto
  kao `assertLimit` u `hotel-api`, `licence.service.ts`). Hub limite proverava po obliku (broj ≥ 0 ili `null`, inače
  „ne odgovara") i nosi ih u `TenantModules.limits`; nijedna hub ruta ih još ne troši.
- `graceUntil` (inače `currentPeriodEnd`) određuje koliko `active` odgovor važi dok Admin Panel ne odgovara; bez njih
  odgovor važi samo 5 min. `subscriptionStatus` hub ne koristi (prikaz grace/past_due nije urađen: `/health` je javan
  i nije po tenantu). **Hub traži od Admin Panela:** `active` odgovor treba uvek da nosi `graceUntil` ili
  `currentPeriodEnd` (po tabeli gore već nosi). Ako ih ne nosi, ispad Admin Panela posle 5 min zatvara i tenante
  sa važećom licencom. Provereno 2026-12-21 u `hosted-api.service.ts` (Admin Panel `master`): oba polja su uvek
  string za `active` (`graceUntil` = `currentPeriodEnd` + `graceDays` proizvoda).
- **Otvoren zahtev (nije urađeno, traži odobrenje):** orkestrator je tražio da hub tokom ispada drži poslednje
  *potpisom provereno* stanje licence. Hub ga danas nema: `/v1/licenses/check` nije potpisan, a licenca iz uparivanja
  je stara. Za pravi potpis je potreban potpisan odgovor po tenantu (npr. `licenses/check` vraća i potpisanu licencu
  instalacije, proverljivu sa `HUB_ROOT_KEYSET`), ili da instalacija hubu preko sync kanala šalje svoju tekuću
  potpisanu licencu. To je zaseban zadatak u Admin Panel repou ili u protokolu huba.
- Telo koje nije tačno `{ clientId: <UUID> }` (drugo polje, ne-UUID) je 422. Ruta ima `HostedThrottlerGuard`: prekoračenje
  je 429 `rate_limited`, za hub „ne odgovara".
- `hotel-api` ovu rutu ne zove (koristi `/v1/installations/activate`, `/v1/license`, `/v1/heartbeat`, `/v1/keys`).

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
ne ide u repo), uz `HUB_CENTRAL_ADMIN_URL=http://192.168.1.199:4100`. Bez njih je svaki tenant `none`.

### Faza 3: moduli i limiti u planu staging instalacije

Sve je već u `product/manifest.json` (dodaci, `core: false`), pa **manifest ostaje `0.1.0`** i ne objavljuje se ponovo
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
**manifest ostaje `0.1.0`** i ne objavljuje se ponovo. Akcije `ical.view`, `ical.manage`, `ical.refresh` (i `ical.convert`
sa Taskom 6) stoje samo na tom modulu; `manifest.spec.ts` to drži. Plan staging instalacije mora da nosi `hotel.channels`,
inače su rute `/ical/*` 403 `module_not_licensed`, a posao povlačenja ne radi. Provera: `GET /licence` mora da navede
`hotel.channels`; ako fali, vlasnik ga dodaje planu u Admin Panel UI (bez izmene koda), pa licenca stiže sledećim
heartbeat-om (do 5 min). Hub (izvoz, kad stigne) čita isti modul preko `licenses/check`.

Istek licence ili isključen modul zaustavlja povlačenje, a blokovi sa kanala ostaju (odluka vlasnika 3). Nema novog zahteva
za Admin Panel. Detalji: `docs/contracts/ical.md`.
