# iCal sinhronizacija kalendara (faza 4i)

Plan: `docs/superpowers/plans/2026-12-19-phase-4i-ical-sync.md`. Modul `hotel.channels`, akcije `ical.*`.
Ovaj ugovor opisuje šta kod stvarno radi. Gde se razlikuje od plana, važi kod, a razlika je navedena.

**Stanje grane:** izgrađeni su uvoz, pretvaranje blokade u rezervaciju (Task 6), kalendar sa konfliktima (Task 9) i ekrani
(Task 10). Nisu izgrađeni poruka `ical.export` i hub ruta (Taskovi 7 i 8), pa je izvoz isključen. Ono što u ovom
dokumentu stoji o izvozu je plan, i tako je označeno.

## Smerovi

| Smer | Ko radi | Stanje |
|---|---|---|
| Uvoz (kanal → hotel) | `hotel-api` povlači `.ics` URL svakog feed-a | radi |
| Izvoz (hotel → kanal) | `hotel-hub` služi `GET /v1/ical/<token>.ics`, instalacija mu šalje poruku `ical.export` | šema postoji, **isključeno** |

Izvoz je isključen konstantom `ICAL_EXPORT_ENABLED = false` u `ical-feeds.service.ts`. Dok je isključen, pravljenje i
rotacija tokena vraćaju `409 ical_export_unavailable`, a status izvoznog feed-a je `export_unavailable`, nikad `ok`.
Uključuje se tek kad stignu poruka `ical.export` i hub ruta, a hub dobije javnu adresu (odluka vlasnika 6: čeka domen ili
VPS). Hub nikad ne zove instalaciju i nikad ne vidi URL uvoza.

## Tabele (migracija `0031_ical.sql`)

Svaka nosi `property_id` i složene strane ključeve kao `0005`–`0029`.

| Tabela | Čemu služi |
|---|---|
| `ical_feed` | jedan feed jedne jedinice, smer `import` ili `export`, kanal `airbnb`, `booking`, `expedia`, `vrbo`, `other`. Uvoz nosi `url_enc` (zapečaćeno kroz `SecretBox`) i `url_host`; izvoz nosi samo `token_hash` (sha256, 64 heks znaka). Još: `etag`, `last_modified`, `last_ok_at`, `last_outcome`, `last_error_code`, `warnings`, `consecutive_errors`, brojači pravila oslobađanja (`empty_streak`, `first_empty_at`, `last_body_clean`), `next_pull_at`, `lease_until`. Jedinstveno po (jedinica, smer, kanal). |
| `ical_event` | šta su videla poslednja povlačenja: heš UID-a (`key`), noći od–do, `in_last_body`, `missing_count`, `first_missing_at`, `reservation_id` (veza sa pretvorenom rezervacijom). `SUMMARY` i `DESCRIPTION` se ne čuvaju. |
| `ical_block_link` | koji kanali drže blok `unit_block` sa razlogom `channel`. Veza bez kanala ne postoji: kad poslednji kanal ode, blok se skida. |
| `ical_conflict` | noć koju kanal traži a mi je ne možemo dati. Vrste: `stay`, `type_full`, `manual_block`, `channels_overlap`, `cancelled_on_channel`, `rrule_ignored` (migracija `0032`). `rrule_ignored` upisuje posao povlačenja po događaju sa `RRULE` (jedan red po noćima događaja, bez boravka i rezervacije) i sam ga zatvara kad `RRULE`, događaj, njegove noći ili feed nestanu; recepcija ga ne zatvara (`409 ical_conflict_automatic`), a baner piše: „Događaj se ponavlja po pravilu koje ne podržavamo". `cancelled_on_channel` upisuje posao povlačenja kad nestane događaj pretvoren u rezervaciju, a zatvara je recepcija (`POST /ical/conflicts/:id/resolve`) ili sam povratak događaja. Ostale vrste zatvara usklađivanje samo. Otvoren konflikt je jedinstven po (feed, vrsta, noći, boravak). |

Uz to, `unit_block.reason` dobija vrednost `channel`, a `created_by` sme da bude prazan samo za taj razlog. Ručna ruta
`POST /units/:id/blocks` ne prima `channel`.

Prava (`@LicensedAction`, modul `hotel.channels`): `ical.view` (owner, manager, receptionist), `ical.manage` (owner,
manager), `ical.refresh` (owner, manager, receptionist; nije u sigurnom režimu). `ical.convert` (owner, manager, receptionist; nije u sigurnom režimu). `SAFE_MODE_ALLOWED` ima
tačno `ical.view`.

Rute: `GET /ical/feeds`, `POST /ical/feeds`, `PATCH /ical/feeds/:id`, `DELETE /ical/feeds/:id`,
`POST /ical/feeds/:id/refresh`, `POST /ical/feeds/:id/rotate`. Odgovor nosi samo `urlHost`, nikad URL. Nevažeći URL je
`422 validation_failed` sa `details.reason` (kod provere oblika). `webcal://` se pri unosu pretvara u `https://`.
`POST /ical/feeds/:id/refresh` vraća `200` i pogled feed-a i kad povlačenje ne uspe: neuspeh je u polju `status: failing` i
`lastErrorCode`, ne u HTTP statusu. Greške rute su `404`, `409 ical_feed_paused`, `409 ical_pull_in_progress`,
`429 ical_refresh_too_soon` i `403 licence_expired_refresh` (licenca ne dozvoljava `ical.refresh`; poziv ka kanalu se ne šalje).
Feed pauziran ili obrisan dok traje povlačenje: telo se odbacuje, blokovi i `next_pull_at` ostaju kakvi su bili.
Jedinica mora biti aktivna (`409 unit_inactive`); drugi feed istog kanala za istu jedinicu je `409 ical_feed_exists`.

## Odluke vlasnika (20.12.2026)

1. **Kanal bez iCal opcije:** veza se isključuje. Nema ručnog unosa `.ics` i nema čekanja na channel manager. UI
   piše razlog.
2. **Prekid povlačenja duži od 30 min:** zadržava se poslednje stanje, ništa se ne zatvara automatski. Feed dobija status
   `stale` kad je `now - last_ok_at` veće od `ICAL_STALE_MS` (30 min), a recepcija vidi upozorenje i oznaku „zastarelo od …"
   (polje `lastSuccessAt`). Prikazuju ga kalendar i `/podesavanja/ical`. Neuspeh nikad ne pomera `last_ok_at`. Dok traju greške status je
   `failing` (proverava se pre `stale`), a `lastSuccessAt` i dalje pokazuje od kada je stanje staro.
3. **Istek licence ili isključen `hotel.channels`:** blokovi ostaju, povlačenje staje. Posao ne radi kad resolver ne dozvoljava
   `ical.refresh` (istekla licenca u sigurnom režimu i u `hard_lock`, bez `hotel.channels`, bez aktivacije). Ni ručno
   osvežavanje ne radi: `ical.refresh` nije u `SAFE_MODE_ALLOWED` (potvrdio vlasnik 20.12.2026). Ruta vraća `403
   safe_mode_blocked` (ili odbijanje `hard_lock`), a servis sam proverava istu licencu i vraća `403
   licence_expired_refresh` pre ikakvog poziva ka kanalu. Blokovi ostaju netaknuti. Ovo menja R7 iz plana.
4. **Modul:** `hotel.channels`, bez novog ključa.
5. **Feed je po jedinici.** Tip sa više aktivnih jedinica takođe može da ima feed za svaku jedinicu, svaka je zaseban oglas.
   Nema `422 ical_unit_type_shared` ni statusa `unsupported_shared_type`. Blok jedne jedinice ne zatvara ostale jedinice
   tipa (dokazano testom u `ical-sync.e2e-spec.ts`). Ovo menja R5 iz plana.
6. **Izvoz čeka javnu adresu huba.** Prva iteracija je samo uvoz.

## Pravila R1–R11 kako stoje u kodu

| # | Pravilo | Stanje |
|---|---|---|
| R1 | Uvoz povlači `hotel-api`, izvoz služi hub. URL uvoza ostaje u instalaciji i ne ide hubu. Samo `hotel-api` piše u kalendar. | uvoz radi, izvoz plan |
| R2 | Spoljna zauzetost je `unit_block` sa razlogom `channel`, po jedan blok za svaki neprekidan niz noći sa istim skupom kanala (unija feed-ova jedinice). Upis ide samo kroz `UnitBlocksService.createInTx` i `removeInTx` (akter `ical`: `created_by` prazan, audit bez korisnika). Ručno brisanje takvog bloka je `409 block_managed_by_ical`, a deaktivacija jedinice sa njim `409 unit_has_ical_blocks`. Oba odbijanja važe samo dok je `hotel.channels` licenciran (`LicenceService.isModuleEnabled`): bez modula posao ne radi, pa blok sa kanala recepcija sme da obriše ručno, a deaktivacija daje običan `409 unit_has_blocks`. Blok sa kanala nije ograničen na 366 noći kao ručni; prati feed do horizonta. | radi |
| R3 | Pravilo oslobađanja, vidi niže. | radi |
| R4 | Izvoz po paru (jedinica, kanal) bez eha: feed za kanal X ne sadrži blokade stigle sa X ni boravke rezervacija pretvorenih iz događaja X. | plan, nije izgrađeno |
| R5 | Izmenjeno odlukom 5: feed po jedinici, bez zabrane za tip sa više jedinica. | radi |
| R6 | Modul `hotel.channels`, prefiks `ical.`. Manifest zbog iCal-a nije menjan (tada `0.1.0`). | radi |
| R7 | Izmenjeno odlukom 3: posao staje van punog pristupa licenci, blokovi ostaju. Izvoz bi u sigurnom režimu slao ceo horizont kao zauzet, a hub sa isključenim modulom služio potpuno zatvoren kalendar, nikad prazan `200` ni `404` za postojeći token. | uvoz radi, izvoz plan |
| R8 | Hotel bez veze sa hubom: hub služi poslednje stanje, bez automatskog zatvaranja. Za uvoz važi odluka 2 (upozorenje, bez zatvaranja). | uvoz radi, izvoz plan |
| R9 | Parser je sopstven (`ical-parse.ts`). Razume `VEVENT`, `UID`, `RECURRENCE-ID`, `DTSTART`/`DTEND`/`DURATION`, `VALUE=DATE`, UTC (`Z`), `TZID` i plutajuće vreme, `STATUS`, `TRANSP`, `RRULE`. `RRULE` se ne razvija: blokira se prva pojava, feed dobija upozorenje `rrule_ignored`, a recepcija otvoren konflikt iste vrste za taj događaj (vidi `ical_conflict`). `TRANSP:TRANSPARENT` ipak blokira (`transparent_blocked`). Ostala upozorenja: `missing_uid`, `bad_event_skipped`, `utc_converted`. Kraj pre ili jednak početku, kao i događaj bez kraja, zauzima jednu noć. Ključ događaja je sha256 od `UID|RECURRENCE-ID`; bez UID-a sha256 od `nouid|od|do`. Greške tela: `not_icalendar`, `truncated` (nema `END:VCALENDAR`), `too_many_events`. | radi |
| R10 | Blokada sa kanala postaje rezervacija tek kad je recepcija „pretvori" (jedna transakcija: skine blok, pozove `book` sa `source = 'ota'`, `channel`, `externalId = 'ical:<feedId>:<ključ>'`). Otkaz na kanalu nikad ne otkazuje našu rezervaciju. Usklađivanje već zna za vezu `ical_event.reservation_id` (noć te rezervacije ne pravi konflikt `stay`). | radi |
| R11 | Par (jedinica, kanal) koristi iCal ili channel manager, nikad oba. Faza 4 odbija mapiranje jedinice koja ima iCal feed istog kanala (409). Provera je u kodu faze 4, ne ovde. | plan, faza 4 |

## Pravilo oslobađanja (R3) i pragovi

Čista funkcija `applyPull` u `ical-release.ts`. Konstante su u `ical.constants.ts`.

| Konstanta | Vrednost | Značenje |
|---|---|---|
| `ICAL_TICK_MS` | 60 000 | tik posla |
| `ICAL_PULL_MINUTES` | 15 | redovan razmak povlačenja po feed-u |
| `ICAL_REFRESH_MIN_SECONDS` | 120 | najmanji razmak ručnog osvežavanja (`429 ical_refresh_too_soon`, `details.retryAfterSeconds`) |
| `ICAL_BACKOFF_MINUTES` | 15, 30, 60, 120, 240 | posle uzastopnih grešaka; `Retry-After` važi do 24 h i uzima se kad je duži |
| `ICAL_STALE_MS` | 30 min | bez uspešnog povlačenja feed je `stale` (plan je imao 6 h) |
| `ICAL_RELEASE_AFTER_MISSES` | 2 | uzastopna čista povlačenja bez događaja pre oslobađanja |
| `ICAL_EMPTY_CONFIRM_PULLS` | 3 | uzastopna prazna povlačenja pre oslobađanja svega |
| `ICAL_RELEASE_MIN_MINUTES` | 60 | najmanje vremena od prvog izostanka do oslobađanja |
| `ICAL_HORIZON_DAYS` | 730 | uvoz i izvoz od današnjeg datuma objekta |
| `ICAL_HORIZON_SLACK_DAYS` | 30 | blok odsečen na horizontu ostaje dok mu je kraj najviše toliko dana kraći od horizonta, pa se pravi nov (bez dnevnog prepisivanja) |
| `ICAL_MAX_BYTES` / `ICAL_TIMEOUT_MS` / `ICAL_MAX_REDIRECTS` | 2 MiB / 15 000 / 3 | granice jednog povlačenja |
| `ICAL_MAX_EVENTS` / `ICAL_URL_MAX` | 5 000 / 2 048 | granice feed-a i URL-a |

U posebnim konstantama posla (`ical-sync.scheduler.ts`): zakup feed-a (`lease`) traje 2 min. Tik zakupljuje dospele feed-ove aktivnih jedinica po `ICAL_PULL_BATCH` = 3 (povlače se
istovremeno, `SKIP LOCKED`) dok ne istekne budžet `ICAL_TICK_BUDGET_MS` = 30 s (stvarno vreme) ili dok ne stigne do
`ICAL_MAX_PULLS_PER_TICK` = 30. Feed se u jednom tiku povlači najviše jednom. Zaostatak od N feed-ova se tako čisti za
nekoliko tikova, ne za N/2 minuta. Feed neaktivne jedinice se ne povlači; njegovi otvoreni konflikti ostaju dok se jedinica ne
uključi ili feed ne obriše.

Kako pravilo radi:

- Greška, istek, HTML umesto kalendara, kalendar bez `END:VCALENDAR` i prekoračenje veličine ili broja događaja ne
  oslobađaju ništa. Događaji i blokovi ostaju, `last_ok_at` se ne pomera, feed ide na backoff.
- Događaj koji nestane iz nepraznog tela oslobađa se tek posle 2 uzastopna čista povlačenja i najmanje 60 min od prvog
  izostanka. Ručno osvežavanje ne skraćuje prag, jer se vreme računa od prvog izostanka.
- Prazno telo dok postoje budući događaji oslobađa sve tek posle 3 uzastopna prazna povlačenja i 60 min od prvog praznog.
- `STATUS:CANCELLED` oslobađa odmah, i kad telo ima preskočen neispravan događaj.
- Telo sa preskočenim neispravnim događajem (`bad_event_skipped`) je „nečisto": izostanci se ne broje i brojači se ne diraju,
  jer je preskočeni događaj možda baš onaj koji nedostaje.
- `304` znači „isto telo kao poslednji `200`" i nasleđuje njegovu čistoću. `304` bez uslovnog zahteva (nema `etag` ni
  `last_modified`) nema šta da poredi i broji se kao greška `http_status`.
- `etag` i `last_modified` se čuvaju samo uz čisto telo, a brišu se posle svake greške.
- Događaji kojima je kraj do danas ispadaju bez oslobađanja (prirodan istek).
- Posledica: otkaz na kanalu otvara noć kod nas sa kašnjenjem 45–75 min umesto 15. Prodaja se gubi, dupla rezervacija ne
  nastaje.

## Usklađivanje kalendara

`IcalReconciler.reconcileUnit` poredi šta kalendar treba da drži sa onim što drži i menja samo razliku. Noći idu od danas
do `ICAL_HORIZON_DAYS`; blok nikad ne ide unazad. Po noći, prvi pogodak odlučuje:

1. noć pod ručnim blokom (`maintenance`, `owner_use`, `other`): konflikt `manual_block`, ništa se ne piše;
2. jedinica ima živ boravak (`expected`, `in_house`): konflikt `stay`, osim kad je događaj vezan za rezervaciju tog boravka;
3. u opsegu jedinice nema mesta (sopstveni blok sa kanala se ne računa): konflikt `type_full`;
4. inače blok. Ako noć drže dva kanala ili više, blok nosi oba i upisuje se konflikt `channels_overlap`.

Ništa se ne prepisuje: boravak i ručni blok pobeđuju, konflikt je vidljiv. Kad se boravak otkaže ili ručni blok skine,
posao to hvata u sledećem tiku (do 60 s), bez novog povlačenja. Konflikt koji nestane dobija `resolved_at`.

Redosled zaključavanja, bez izuzetka: red `unit`, pa redovi `ical_feed` te jedinice (po `id`), pa `ical_block_link`, pa
zaključavanja opsega i redovi `inventory_day` (kroz `lockDays`, `removeInTx`, `createInTx`). Usklađivanje jedinice prvo
vraća (`removeInTx`), pa uzima (`createInTx`). Mrežni poziv nikad nije unutar transakcije: povlačenje, pa jedna kratka
transakcija za primenu (jedinica, feed, `applyPull`, upis događaja, brojači, usklađivanje).

Blok koji je počeo pre danas, a mora da se promeni, skida se ceo i pravi se nov od danas (kao i ručno brisanje, prošle noći
nestaju iz `unit_block`).

Događaj koji ide preko horizonta se seče na `danas + ICAL_HORIZON_DAYS`, a to se pomera za dan. Blok odsečen na ranijem kraju
(najviše `ICAL_HORIZON_SLACK_DAYS` kraći) smatra se istim blokom: ne pravi se iznova svaki dan i ne piše se audit. Kraći od toga
se pravi nov, pa noći koje ulaze u horizont ne ostaju otvorene (najviše 30 dana, pa su zatvorene mnogo ranije nego što stignu).

`POST /ical/events/:feedId/:key/convert` za događaj koji je već pretvoren vraća istu rezervaciju samo dok je `confirmed`. Ako je
otkazana, odgovor je `409 ical_reservation_cancelled` (isti `externalId` ne daje drugu rezervaciju); kalendar takav događaj
ionako ne nudi, jer je vezan za rezervaciju. Za te noći recepcija pravi novu rezervaciju ručno.

## Bezbedno povlačenje (SSRF), `safe-fetch.ts`

URL feed-a je tajna instalacije. Čuva se samo zapečaćen (`SecretBox`, `HOTEL_SECRET_KEY`) i kao ime hosta za prikaz. Ne
ide u log, audit, odgovor, poruku greške, `hub_outbox` ni hubu; greške su samo kodovi, a log nosi id feed-a, kod i broj
događaja. Ako ključa nema ili `open` ne uspe, kod je `secret_unavailable`.

- Samo `https`, bez korisnika i lozinke u URL-u, port prazan ili 443, najviše 2 048 znakova. Kodovi: `url_invalid`,
  `scheme_not_https`, `credentials_in_url`, `port_not_allowed`.
- IP literal (i oblici koje URL parser svodi na njega, npr. `2130706433`, `0x7f.1`) mora biti javna adresa.
- Ime se razrešava, i cela lista adresa mora biti javna, ne samo prva. Odbijaju se: `0.0.0.0/8`, `10/8`, `100.64/10`,
  `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`, `198.18/15`, `198.51.100/24`,
  `203.0.113/24`, multicast i rezervisano (`224/4`, `240/4`); IPv6 `::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`,
  `2001:db8::/32`, Teredo `2001::/32`, `64:ff9b:1::/48`, site-local `fec0::/10`, `100::/64`, `2001:2::/48`,
  ORCHID `2001:10::/28` i `2001:20::/28`, 6bone `3ffe::/16` i `5f00::/8`, dokumentacija `3fff::/20`. IPv4-mapped, NAT64 `64:ff9b::/96`, IPv4-translated i 6to4 se
  proveravaju po ugrađenoj IPv4 adresi. Adresa sa zonom (`%`), vodećim nulama ili skraćenim IPv4 oblikom nije javna.
- Greška je `address_not_public` i kad Pi-hole vrati `0.0.0.0` ili `::` za domen kanala.
- Konekcija ide baš na proverenu adresu: `lookup` kuka vraća samo nju (pojedinačno ili kao niz zbog `autoSelectFamily`), a
  SNI i sertifikat idu po imenu hosta. Protiv DNS rebinding-a, ime se ne razrešava drugi put. `agent: false`.
- Preusmerenja su ručna: početni zahtev i do 3 praćena, četvrto je `too_many_redirects`. Svaki korak prolazi punu proveru
  oblika i DNS.
- Telo do 2 MiB (i po `Content-Length`), jedan tajmer od 15 s za ceo poziv uključujući DNS i preusmerenja. Zaglavlja:
  samo `Accept`, `User-Agent` i uslovna (`If-None-Match`, `If-Modified-Since`); bez `Cookie` i `Authorization`.
- `429` i `503` poštuju `Retry-After` (sekunde ili datum), do 24 h. Ostali kodovi: `dns_failed`, `timeout`, `too_large`,
  `http_status`, `tls_failed`, `network`.
- Neproveren: stvarna konekcija preko `https.request` sa pravim socketom (testovi koriste lažni transport).

## Format izvoza (plan, nije izgrađeno)

Za Taskove 7 i 8. Token izvoza: 32 nasumična bajta, base64url; hotel i hub čuvaju samo sha256, pun URL se prikazuje jednom
(pri pravljenju i rotaciji). Hub poredi heš kroz `timingSafeEqual`; nepoznat, rotiran i obrisan token daju isti `404` sa
istim telom. Feed ne nosi lične podatke: `SUMMARY:Zauzeto`, bez imena, broja gostiju, cene i broja rezervacije,
`PRODID:-//Ald1n//Hotelski sistem//SR`. Poruka `ical.export` nosi heš tokena i opsege zauzetih noći. Deploy: hub pre
instalacije, jer stari hub odbija nepoznat tip poruke konačnim NACK-om.

## Šta zavisi od kanala (neproveren deo)

Vlasnik nije dao nijedan stvaran `.ics`. Sve fikstre u `apps/hotel-api/test/fixtures/ical/` su sintetičke, pisane po javno
dokumentovanom obliku feed-ova Booking.com-a, Airbnb-a i Vrbo/Expedia-e. Parser nije proveren na stvarnom feed-u, a
pretpostavke da `SUMMARY` i `DESCRIPTION` ne nose lične podatke, da se koristi `VALUE=DATE` i kako izgleda `UID` ostaju
neproverene. Nijedan od sledećih navoda nije potvrđen u nalogu vlasnika:

- Airbnb: oba smera po oglasu, povlači naš link otprilike na 3 h, URL mora da se završava na `.ics`. Tačan meni nepoznat.
- Booking.com: „Sync calendars" postoji u ekstraneti, ali ne kod svih objekata; učestalost povlačenja nepoznata.
- Expedia: podrška za iCal kod hotelskih partnera nije potvrđena; ne pretpostavlja se da radi.
- Vrbo: zvanično uputstvo samo za partnere na Vrbo kontrolnoj tabli.

Uputstva u UI-ju moraju ostati označena kao neproverena dok vlasnik ne potvrdi po kanalu i objektu da opcija postoji i da
kanal izvozi jedan `.ics` po jedinici. Opšte: iCal prenosi samo zauzete datume (bez cena, minimalnog boravka, imena i broja
osoba), nije u realnom vremenu (15 min do nekoliko sati), pa prozor za duplu rezervaciju postoji uvek.

Pi-hole na LAN-u (`192.168.1.199`) može da blokira domen kanala i vrati `0.0.0.0`; tada feed ima kod greške
`address_not_public`. Uporediti `Resolve-DnsName <host> -Server 192.168.1.199` i `-Server 1.1.1.1`, a vlasnik dodaje domen
na whitelist.

## Nepokriveno testovima i mutacijama

Mutacioni dokazi (SSRF, pravilo oslobađanja, licenca, uloga, curenje tajne) nisu urađeni; odloženi su (vidi izveštaj faze).
Nijedan test ne zavisi od interneta ni od DNS-a: resolver i transport se ubacuju.
