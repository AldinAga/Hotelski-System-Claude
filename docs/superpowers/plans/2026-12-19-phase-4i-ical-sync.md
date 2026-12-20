# Faza 4i (iCal sinhronizacija kalendara): plan implementacije

> **Za agente:** OBAVEZNA VEŠTINA: koristi superpowers:subagent-driven-development (preporučeno) ili superpowers:executing-plans. Koraci imaju polja `- [ ]`. Uz pisanje testova učitaj `tdd-extras`, uz guard, tenant i SSRF provere `backend-review-extras`.

**Cilj:** Bez channel managera i bez troška po objektu: kad gost rezerviše jedinicu na Booking.com-u, Airbnb-u ili Vrbo/Expedia-i, ta jedinica je kod nas zauzeta za te noći; i obrnuto, naše zauzete noći idu kanalu kao `.ics` feed po jedinici, pa ih kanal zatvara.

**Arhitektura:** Dva smera žive na dva mesta. **Uvoz** radi `hotel-api`: pozadinski posao povlači `.ics` URL svakog feed-a (URL je tajna instalacije, čuva se zapečaćen kroz `SecretBox`), parsira događaje sopstvenim parserom, primenjuje pravilo oslobađanja i usklađuje kalendar: noći spoljnih događaja postaju `unit_block` sa razlogom `channel`, osim noći koje već drži naš boravak (to je konflikt, vidljiv recepciji). Zato sve postojeće provere (`book`, `assignUnit`, `UnitBlocksService`, ARI ka hubu, booking engine) vide spoljnu zauzetost bez izmene. **Izvoz** služi `hotel-hub`, jer je instalacija iza NAT-a i kanal mora da povuče javni URL: instalacija šalje hubu novu poruku `ical.export` (samo heš tokena i opsezi zauzetih noći), a hub na `GET /v1/ical/<token>.ics` vraća kalendar bez ličnih podataka. Hub nikad ne zove instalaciju i nikad ne vidi URL uvoza.

**Tehnologije:** TypeScript, NestJS, PostgreSQL 16 (hotel i hub baza), Jest (pravi PostgreSQL), Next.js 15 + Vitest. Bez novih paketa: parser je sopstveni (RFC 5545 podskup), HTTP klijent je `node:https` sa `lookup` kukom, blok-lista adresa je `net.BlockList` iz Node-a.

**Spec:** `docs/specs/2026-10-10-hotel-system-design.md` (§3 pravilo veza, §4.2 `hotel.channels`, §4.5, §5.2 `unit_block` i `inventory_day`, §5.4 `source`/`channel`/`external_id`, §5.7, §6.3, §7 zajednički obrazac i red „Channel manager", §9 siguran režim, §10). Ugovori: `docs/contracts/hub-protocol.md`, `docs/contracts/admin-panel.md`. Obrasci: plan faze 4 (`2026-12-09-phase-4-channels.md`), plan faze 3 (`2026-12-09-phase-3-hub-online.md`).

## Preduslovi i okruženje

- **Faza 4i zavisi samo od faze 3** (uparivanje sa hubom, `HubOutbox`, `AriPublisher`, `hub_link.public_base_url`). Ne zavisi od izbora channel managera (§12.1), pa može pre faze 4. Taskovi 1–3 su čist TypeScript u `apps/hotel-api/src/ical/` i mogu se pisati i dok faza 3 nije u `master`-u.
- Rad ide u worktree `D:\Claude\Hotelski system-p4i`, grana `phase-4i-ical` od `master`-a posle spajanja faze 3 (pre toga od `phase-3-hub`, uz rebase posle spajanja). Worktree-ovi `system-p2*`, `system-p3*`, `system-p4` i `system-p6*` pripadaju drugim sesijama i ne diraju se.
- Na računaru nema Docker-a ni `pnpm install`. Testovi i `typecheck` idu kroz GitHub Actions na hosted runneru (`ubuntu-24.04`, `postgres:16` servis, push na `phase-**`). Zadatak je gotov kad je CI zelen za tačan SHA. Runner ima internet, ali nijedan test ne sme da zavisi od njega ni od DNS-a: resolver i transport se ubacuju u testu.
- **`pnpm-lock.yaml` se ne menja.** Plan ne dodaje zavisnost. Ako parser na stvarnim feed-ovima vlasnika (Task 1, korak 0) ne može da se dovrši bez biblioteke, jedini kandidat je `ical.js` (Mozilla, bez zavisnosti); dodaje se samo uz odobrenje korisnika i to blokira Task 1.
- Deploy, `deploy.sh`, `publish-manifest.mjs` i sve na NAS-u rade se samo uz korisnika. Redosled deploy-a: hub pre instalacije (stari hub odbija nepoznat tip `ical.export` konačnim NACK-om).
- Ne dirati: POS repo, Admin Panel repo, Platform Kit, `product/manifest.json` (`hotel.channels` postoji, `core: false`, manifest ostaje `0.1.0`).

### Pre početka: provera kanala sa vlasnikom (bez koda, blokira Task 10 i 11)

Po kanalu i po objektu vlasnik proverava u svom nalogu i zapisuje u izveštaj zadatka: (1) da li opcija za uvoz i izvoz kalendara postoji i gde je u meniju; (2) da li kanal izvozi jedan `.ics` po jedinici; (3) jedan stvaran `.ics` po kanalu, preuzet iz naloga, sa obrisanim imenima, telefonima, e-adresama i kodovima rezervacija (Task 1 ga dodaje kao fiksturu). Bez ovoga uputstva u UI-ju (Task 10) ostaju označena kao neproverena, a izveštaj (Task 11) to piše.

### Migracije (pretpostavka)

`hotel-api` na grani faze 3 ima `0001`–`0019` i `0021`–`0029`; `0020` drži grana faze 6. Hub ima `0001`–`0007`. Brojevi su simbolični: `apps/hotel-api/src/db/migrations/<H1>_ical.sql` (Task 4) i `apps/hotel-hub/src/db/migrations/<B1>_ical_export.sql` (Task 8), gde je `<H1>` prvi slobodan broj u `master`-u pri grananju (očekivano `0030`), a `<B1>` prvi slobodan u hub nizu (očekivano `0008`). Ako se faza 4, 5 ili 6 spoji pre ove, brojevi se pomeraju pre prvog commita u `master`; posle toga se fajl ne menja (`content_hash`).

## Globalna ograničenja

- Hotelski API je jedini koji piše u kalendar. Spoljna zauzetost ulazi samo kroz `UnitBlocksService.createInTx`/`removeInTx` (razlog `channel`), nikad direktnim upisom u `unit_block` ili `inventory_day`. Redosled zaključavanja iz `InventoryService` važi bez izuzetka; usklađivanje jedinice prvo vraća (`removeInTx`), pa uzima (`createInTx`).
- Mrežni poziv ka kanalu nikad nije unutar DB transakcije: povlačenje, pa kratka transakcija za upis.
- Svaka poslovna tabela hotela nosi `property_id`, jedinstven `(property_id, id)` i složene strane ključeve, kao `0005`–`0029`. Svaka hub tabela nosi `tenant_id`; tenant se uzima iz kredencijala veze ili iz reda tokena, nikad iz tela poruke.
- URL uvoza je tajna. Čuva se samo zapečaćen (`SecretBox`, `HOTEL_SECRET_KEY`) i kao ime hosta za prikaz. Nikad ne ide u log, audit, odgovor API-ja, poruku greške, `hub_outbox` ni hubu. Odgovor nosi samo `urlHost`.
- Token izvoza: 32 nasumična bajta, base64url. Hotel i hub čuvaju samo sha256; pun URL se prikazuje jednom (pri pravljenju i rotaciji). Hub poredi heš kroz `timingSafeEqual`; nepoznat, rotiran i obrisan token daju isti `404` sa istim telom.
- Izvezeni feed nema lične podatke: `SUMMARY:Zauzeto`, bez imena, broja gostiju, cene i broja rezervacije. `PRODID:-//Ald1n//Hotelski sistem//SR`.
- Iz feed-a uvoza čuvaju se samo heš UID-a, noći i status. `SUMMARY` i `DESCRIPTION` se ne čuvaju (kanal u njima može slati lične podatke; proveriti na stvarnim feed-ovima).
- Svaki kontroler-metod nosi `@LicensedAction(modul, akcija)` ili `@Unlicensed()`. Akcije (modul `hotel.channels`, prefiks `ical.`): `ical.view` (owner, manager, receptionist), `ical.manage` (owner, manager), `ical.refresh` (owner, manager, receptionist), `ical.convert` (owner, manager, receptionist). `SAFE_MODE_ALLOWED` dobija tačno `ical.view` i `ical.refresh` (R7).
- Pozadinski posao kreće samo iz `start-services.ts` posle licence i licencu proverava na svakom tiku, kao `NightAuditScheduler` (`createAccessResolver`, modul `hotel.channels`, akcija `ical.refresh`). Nema novih kontejnera ni cron-a.
- `hotel-web`: poruke i tipovi u `src/lib/ical-messages.ts` i `src/lib/ical-types.ts`; nova stranica dobija „Back to top" kroz `AppShell`. Tekst korisniku na srpskom sa dijakriticima, kodovi grešaka engleski `snake_case`.
- Pre sledećeg zadatka: commit, push, CI zelen. Sigurnosno osetljive provere (SSRF, heš tokena, pravilo oslobađanja, licenca, uloga, tenant, curenje tajne) dokazuju se mutacionim commitom: ukloni se provera, push, CI mora pasti baš na testu koji je imenuje, pa `git revert`.

### Konstante (`apps/hotel-api/src/ical/ical.constants.ts`)

| Ime | Vrednost | Značenje |
|---|---|---|
| `ICAL_TICK_MS` | 60 000 | tik posla: dospeli feed-ovi, usklađivanje, izvoz |
| `ICAL_PULL_MINUTES` | 15 | redovan razmak povlačenja po feed-u |
| `ICAL_REFRESH_MIN_SECONDS` | 120 | najmanji razmak ručnog osvežavanja po feed-u (429 `ical_refresh_too_soon`) |
| `ICAL_BACKOFF_MINUTES` | 15, 30, 60, 120, 240 | posle uzastopnih grešaka; `Retry-After` se poštuje do 24 h |
| `ICAL_STALE_HOURS` | 6 | bez uspešnog povlačenja: status `stale`, upozorenje u kalendaru |
| `ICAL_RELEASE_AFTER_MISSES` | 2 | uzastopna čista povlačenja bez događaja pre oslobađanja |
| `ICAL_EMPTY_CONFIRM_PULLS` | 3 | uzastopna prazna povlačenja pre oslobađanja svega |
| `ICAL_RELEASE_MIN_MINUTES` | 60 | najmanje vremena od prvog izostanka do oslobađanja (ručno osvežavanje ne troši prag) |
| `ICAL_HORIZON_DAYS` | 730 | uvoz i izvoz od današnjeg datuma objekta |
| `ICAL_MAX_BYTES` / `ICAL_TIMEOUT_MS` / `ICAL_MAX_REDIRECTS` | 2 MiB / 15 000 / 3 | granice jednog povlačenja |
| `ICAL_MAX_EVENTS` / `ICAL_URL_MAX` | 5 000 / 2 048 | granice feed-a i URL-a |

## Odluke (Rulings) i cena ako su pogrešne

| # | Odluka | Cena ako je pogrešna |
|---|---|---|
| R1 | Uvoz povlači `hotel-api`, izvoz služi hub. URL-ovi uvoza ostaju u instalaciji (jedno mesto za tajnu, nema novog protokola za uvoz, hotel je jedini pisac kalendara). Hub dobija samo heš tokena i opsege. | Kad je hotel bez interneta, uvoz stoji; isto bi bilo i sa hubom, jer hub ne može da isporuči hotelu. Ako jednog dana hosted instalacija hoće uvoz bez `hotel-api`, posao se seli u hub uz novu poruku. |
| R2 | Spoljna zauzetost se upisuje kao `unit_block` sa razlogom `channel`, po jedan blok za svaki neprekidan niz noći jedinice (unija svih feed-ova te jedinice, minus noći pod ručnim blokom, minus noći sa našim boravkom). Veza je `ical_block_link`. Migracija dodaje `channel` u CHECK razloga i pušta `created_by` da bude prazan samo za `channel`. | Svaka čitalačka putanja `unit_block` (`assertNotBlocked`, `assignUnit`, `units.service`, kalendar, ARI) radi bez izmene. Cena: blok sa kanala zauzima red u `unit_block_no_overlap`, pa ručni blok preko njega dobija 409 `block_overlap`. |
| R3 | Pravilo oslobađanja: greška, istek, HTML umesto kalendara, kalendar bez `END:VCALENDAR` i pull sa preskočenim neispravnim događajem nikad ne oslobađaju. Događaj koji nestane iz nepraznog feed-a oslobađa se posle 2 uzastopna čista povlačenja i najmanje 60 min. Prazan feed oslobađa sve tek posle 3 uzastopna prazna povlačenja i 60 min. `STATUS:CANCELLED` oslobađa odmah. `304` znači „isto telo kao poslednji `200`" i broji se kao čisto povlačenje. | Otkaz na kanalu otvara noć kod nas sa kašnjenjem 45–75 min umesto 15. Prodaja se gubi, dupla rezervacija ne nastaje. |
| R4 | Izvoz po paru (jedinica, kanal): feed za Airbnb ne sadrži blokade koje su stigle sa Airbnb-a ni boravke rezervacija pretvorenih iz Airbnb događaja (bez eha). Noć je zauzeta ako je jedinica dodeljena živom boravku (osim tih pretvorenih), pod ručnim blokom, pod blokom drugog kanala, ili ako opseg jedinice nema slobodnog mesta kad se izuzme sopstveni deo tog kanala. | Kanal koji ipak želi da vidi sopstvene rezervacije u našem feed-u ih ne vidi; to ne menja zauzetost kod njega. |
| R5 | Feed pripada tačno jednoj jedinici. Jedinica čiji tip ima više od jedne aktivne jedinice ne dobija feed (422 `ical_unit_type_shared`). Ako tip kasnije dobije drugu jedinicu, feed radi dalje sa statusom `unsupported_shared_type` i upozorenjem. Prodaja tipa sa više soba kroz jedan oglas ide preko channel managera (faza 4). | Hotel sa više istih soba, svaka kao zaseban oglas, ne može da koristi iCal dok vlasnik ne odluči drugačije; promena je jedna provera u Tasku 4. |
| R6 | Licenca: modul `hotel.channels`, prefiks akcija `ical.`. Nema novog modula, manifest ostaje `0.1.0`. | Ako vlasnik hoće iCal kao zaseban (jeftiniji) modul, to je novi ključ u manifestu, objava manifesta i zadatak u Admin Panelu. |
| R7 | Siguran režim: uvoz radi dalje (samo zatvara noći), `ical.view` i `ical.refresh` su dozvoljeni, a izvoz šalje kanalima ceo horizont kao zauzet (§9: nema novih rezervacija). Isključen modul na hubu: hub služi potpuno zatvoren kalendar, nikad prazan `200` i nikad `404` za postojeći token. | Istek licence zatvara prodaju na kanalima dok se licenca ne vrati i kanal ponovo ne povuče feed (Airbnb oko 3 h). |
| R8 | Hotel bez veze sa hubom: hub služi poslednje stanje. Nema automatskog zatvaranja posle 30 min (faza 4 R11 ga ima): sa kašnjenjem kanala od nekoliko sati, kratak prekid interneta bi zatvorio objekat na pola dana. | Dok je hotel offline, prodaja na recepciji se ne vidi na kanalima. Vlasnik može da traži zatvaranje (pitanje 2 u „Otvorena pitanja za vlasnika"). |
| R9 | Parser je sopstven: `VEVENT`, `UID`, `RECURRENCE-ID`, `DTSTART`/`DTEND`/`DURATION`, `VALUE=DATE`, UTC (`Z`), `TZID` i plutajuće vreme, `STATUS`, `TRANSP`, `RRULE`. `RRULE` se ne razvija: blokira se prva pojava i feed dobija upozorenje `rrule_ignored`. `TRANSP:TRANSPARENT` ipak blokira (upozorenje). | Kanal koji šalje ponavljajuće događaje ostaje delimično pokriven; upozorenje je vidljivo, a dodavanje razvijanja je jedna funkcija. |
| R10 | Rezervacija sa kanala ostaje blokada dok je recepcija ne „pretvori u rezervaciju" (Task 6): jedna transakcija skida blokadu i poziva `book` sa `source = 'ota'`, `channel = <kanal>`, `externalId = 'ical:<feedId>:<ključ događaja>'`. Ime gosta unosi recepcija (iCal ga nema). Događaj koji je već počeo pretvara se od današnje noći (`book` odbija prošli dolazak); prošle noći ostaju blokada kao istorija. Otkaz na kanalu nikad ne otkazuje našu rezervaciju; postaje stavka „Otkazano na kanalu?". | Bez pretvaranja nema check-in-a ni e-Turista prijave za tog gosta. Ako faza 4 kasnije donese istu rezervaciju sa pravim OTA brojem, to je drugi `external_id`; zato važi R11. |
| R11 | Par (jedinica, kanal) koristi ili iCal ili channel manager, nikad oba. Faza 4 (Task 2, mapiranje) odbija mapiranje jedinice za koju postoji iCal feed istog kanala (409) dok se feed ne obriše. | Bez ovoga jedna rezervacija stiže dvaput (blokada i OTA rezervacija) i pravi lažni konflikt. |

## Review Focus

1. Kanal vrati prazan feed, `200` sa HTML stranicom za prijavu, odsečen kalendar ili `304` posle otkaza: nijedna noć se ne oslobađa pre praga iz R3, a posle praga se oslobađa i bez novog `200` (Task 2, Task 5).
2. Spoljna rezervacija pada na našu rezervaciju, na ručni blok ili se dva kanala poklope za istu noć: ništa se ne prepisuje, konflikt je vidljiv u kalendaru i na listi; kad se naš boravak otkaže, noć se zatvara u sledećem tiku (≤ 60 s) (Task 5, Task 9).
3. URL feed-a pokazuje na LAN ili loopback (`http://192.168.1.199:4100`, `https://127.0.0.1`, `https://[::ffff:10.0.0.1]`), preusmerava na privatnu adresu, ime se razrešava u `0.0.0.0`/`::` (Pi-hole) ili DNS vrati javnu pa privatnu adresu: odbijeno pre konekcije, a konekcija ide baš na proverenu adresu (Task 3).
4. Eho: naš izvoz ka Airbnb-u nosi Airbnb-ovu sopstvenu rezervaciju, pa posle otkaza na Airbnb-u noć ostaje zatvorena zauvek (Task 7).
5. Curenje tajne: URL uvoza u logu, auditu, odgovoru, poruci greške ili `hub_outbox`; sirov token izvoza u bazi hotela, poruci hubu ili bazi huba; stari token radi posle rotacije (Task 4, Task 7, Task 8).

---

### Task 1: Parser iCal (hotel-api, čist TS)

**Fajlovi:**
- Create: `apps/hotel-api/src/ical/ical-parse.ts`, `ical-parse.spec.ts`, `ical.constants.ts`
- Create: `apps/hotel-api/test/fixtures/ical/*.ics` i `README.md` (izvor svake fiksture: `synthetic` ili `owner-export, očišćeno, <datum>`)

**Interfaces:**
- Produces:
  ```ts
  export interface IcalEvent {
    key: string;          // sha256(UID + '|' + (RECURRENCE-ID ?? '')), heks; bez UID-a: sha256('nouid|' + from + '|' + to)
    from: string;         // prva zauzeta noć, YYYY-MM-DD
    to: string;           // prva slobodna noć (isključivo)
    cancelled: boolean;   // STATUS:CANCELLED
  }
  export type IcalWarning = 'rrule_ignored' | 'transparent_blocked' | 'missing_uid' | 'bad_event_skipped' | 'utc_converted';
  export type IcalParseResult =
    | { ok: true; events: IcalEvent[]; warnings: IcalWarning[] }
    | { ok: false; error: 'not_icalendar' | 'truncated' | 'too_many_events' };
  export function parseIcal(text: string, opts: { timezone: string }): IcalParseResult;
  ```
- Pravila: CRLF ili LF; spajanje presavijenih redova (razmak ili tab); parametri (`;VALUE=DATE`, `;TZID=…`), imena svojstava bez obzira na velika slova; BOM i prazni redovi na početku se preskaču. Telo koje ne počinje sa `BEGIN:VCALENDAR` je `not_icalendar`; bez `END:VCALENDAR` ili sa nezatvorenim `VEVENT` je `truncated`. `VALUE=DATE`: noći `[DTSTART, DTEND)`; bez `DTEND` i `DURATION` jedna noć. `DATE-TIME` sa `TZID` ili bez zone: uzima se datum zidnog sata; sa `Z`: datum u zoni objekta (`Intl`), upozorenje `utc_converted`. `to` je datum `DTEND`; ako je `to ≤ from`, događaj zauzima jednu noć. `DURATION` (`P…D`, `PT…H`) se dodaje na `DTSTART`. Događaj bez `DTSTART` ili sa nečitljivim datumom se preskače uz `bad_event_skipped`. `VTIMEZONE`, `VALARM` i ostale komponente se preskaču. Više od `ICAL_MAX_EVENTS` događaja je `too_many_events`.

- [ ] **Korak 0:** fiksture. Sintetičke (označene u `README.md`), po jedna za obrazac: sve-dnevni događaji sa `DTSTART;VALUE=DATE`/`DTEND;VALUE=DATE` (obrazac koji Airbnb i Booking.com po javnim opisima koriste; proveriti na stvarnom feed-u), `DATE-TIME` sa `Z`, sa `TZID=Europe/Belgrade`, sa nepoznatim `TZID` (Windows ime), presavijeni redovi, `STATUS:CANCELLED`, `TRANSP:TRANSPARENT`, `RRULE`, `RECURRENCE-ID`, bez `UID`, bez `DTEND`, sa `DURATION`, prazan kalendar, HTML stranica, odsečen kalendar, 5 001 događaj (generisan u testu). Stvarni očišćeni feed-ovi vlasnika (odeljak „Pre početka") dodaju se kao `owner-export` fiksture čim stignu; Task 1 se ne zatvara bez bar jednog, ili bez zapisa u izveštaju zadatka da vlasnik nijedan nije dao.
- [ ] **Korak 1: Testovi** (`ical-parse.spec.ts`), svaki sa tačnim očekivanim nizom `{ key, from, to, cancelled }`:
  - `sve-dnevni 2027-01-05 → 2027-01-08: noći [05, 08)`
  - `DATE-TIME 2027-01-05T23:30:00Z u Europe/Belgrade: from 2027-01-06, upozorenje utc_converted`
  - `TZID zidni sat: datum iz zapisa, bez konverzije`; `nepoznat TZID: isto, bez izuzetka`
  - `presavijen UID daje isti ključ kao nepresavijen`
  - `bez DTEND i DURATION: jedna noć`; `DURATION P3D: tri noći`; `DTEND jednak DTSTART: jedna noć`
  - `RRULE: samo prva pojava, upozorenje rrule_ignored`; `RECURRENCE-ID: poseban ključ`
  - `CANCELLED: cancelled true`; `TRANSPARENT: blokira, upozorenje`
  - `HTML: not_icalendar`; `bez END:VCALENDAR: truncated`; `prazan kalendar: ok, events []` uz zaseban test da neprazna fikstura daje ≥ 1 događaj
  - `5 001 događaj: too_many_events`
  - `rezultat nikad ne sadrži SUMMARY ni DESCRIPTION` (JSON rezultata ne sadrži tekst iz fikstura koji tamo stoji)
  - svaka `owner-export` fikstura: broj događaja jednak onome koji je vlasnik prebrojao u kanalu (zapisano u `README.md`)
- [ ] **Korak 2:** pokreni u CI-ju: pada. **Korak 3:** implementacija. **Korak 4:** commit, push, CI zelen.

---

### Task 2: Pravilo oslobađanja (hotel-api, čista funkcija)

**Fajlovi:**
- Create: `apps/hotel-api/src/ical/ical-release.ts`, `ical-release.spec.ts`

**Interfaces:**
- Consumes: Task 1 (`IcalEvent`).
- Produces:
  ```ts
  export interface StoredEvent { key: string; from: string; to: string; inLastBody: boolean; missingCount: number; firstMissingAt: string | null }
  export interface FeedCounters { emptyStreak: number; firstEmptyAt: string | null }
  export type PullOutcome =
    | { kind: 'body'; events: IcalEvent[]; clean: boolean }   // clean false: bad_event_skipped u ovom telu
    | { kind: 'not_modified' }                               // 304: isto telo kao poslednji 200
    | { kind: 'failed' };                                    // greška, istek, not_icalendar, truncated, too_many_events
  export function applyPull(prev: StoredEvent[], counters: FeedCounters, outcome: PullOutcome, now: Date, today: string):
    { next: StoredEvent[]; released: string[]; counters: FeedCounters };
  ```
- Pravila (R3): `failed` ne menja ništa. `not_modified` se računa kao telo sa događajima `prev.filter(e => e.inLastBody)`. Događaji sa `to ≤ today` ispadaju iz `next` bez oslobađanja (prirodan istek). Događaj sa `cancelled` se oslobađa odmah. Telo bez ijednog budućeg događaja dok `prev` ima budućih: svima `inLastBody = false` (pa naredni `304` znači opet prazno), `emptyStreak + 1`, `firstEmptyAt` ako je prazno; sve se oslobađa tek kad je `emptyStreak ≥ ICAL_EMPTY_CONFIRM_PULLS` i `now − firstEmptyAt ≥ ICAL_RELEASE_MIN_MINUTES`. Neprazno telo: `emptyStreak = 0`; prisutni dobijaju `missingCount = 0`, `inLastBody = true`; odsutni `missingCount + 1`, `firstMissingAt` ako je prazno, `inLastBody = false`, a oslobađaju se kad je `missingCount ≥ ICAL_RELEASE_AFTER_MISSES` i `now − firstMissingAt ≥ ICAL_RELEASE_MIN_MINUTES`. Telo sa `clean: false` primenjuje dodavanja i izmene, ali ne broji izostanke i ne oslobađa. Isti ključ sa novim datumima menja `from`/`to` odmah (kanal je pomerio boravak).

- [ ] **Korak 1: Testovi:** `privremeno prazan feed jednom, pa opet pun: ništa oslobođeno, emptyStreak 0`; `tri prazna povlačenja u 30 min: ništa; četvrto posle 60 min: sve oslobođeno`; `događaj nestane iz nepraznog feed-a: prvi put ne, drugi put posle 60 min da`; `dva ručna osvežavanja u 3 min posle nestanka: ne oslobađa (vreme)`; `304 posle nestanka broji kao čisto povlačenje: posle praga oslobađa bez novog 200`; `prazan 200, pa dva 304 u 60+ min: sve oslobođeno`; `failed između dva izostanka ne resetuje i ne povećava brojač`; `clean false: novi događaj dodat, nestali ne broji`; `CANCELLED: oslobođen odmah`; `prošao događaj: nije u released`; `promena datuma istog ključa: nove noći odmah`; `UID se promeni, iste noći: novi dodat, stari oslobođen tek po pravilu, noći pokrivene sve vreme` (unija u Tasku 5).
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen; **mutacije** (tri commita, svaki pa revert): oslobađanje na prvom praznom povlačenju; oslobađanje na prvom izostanku; brisanje provere `ICAL_RELEASE_MIN_MINUTES`. Svaka mora oboriti test koji je imenuje.

---

### Task 3: Bezbedno povlačenje (SSRF zaštita, hotel-api)

**Fajlovi:**
- Create: `apps/hotel-api/src/ical/safe-fetch.ts`, `safe-fetch.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export type FetchFailure = 'url_invalid' | 'scheme_not_https' | 'port_not_allowed' | 'credentials_in_url' | 'dns_failed'
    | 'address_not_public' | 'too_many_redirects' | 'timeout' | 'too_large' | 'http_status' | 'tls_failed' | 'network';
  export function isPublicAddress(ip: string): boolean;
  /** Provera oblika bez mreže i bez DNS-a (šema, port, kredencijali, dužina, IP literal); koristi je i Task 4 pri unosu. */
  export function checkIcalUrlShape(url: string): FetchFailure | null;
  export type LookupAll = (host: string) => Promise<Array<{ address: string; family: 4 | 6 }>>;
  export function safeGetIcal(
    url: string,
    cond: { etag: string | null; lastModified: string | null },
    deps?: { lookup?: LookupAll; request?: typeof import('node:https').request },
  ): Promise<
    | { ok: true; status: 200; body: string; etag: string | null; lastModified: string | null }
    | { ok: true; status: 304 }
    | { ok: false; error: FetchFailure; httpStatus?: number; retryAfterSeconds?: number }
  >;
  ```
- Pravila: samo `https:`; port prazan ili 443; bez `user:pass@`; dužina ≤ `ICAL_URL_MAX`; IP literal u URL-u prolazi istu proveru. DNS: sve adrese imena (`dns.promises.lookup(host, { all: true })`); ako je bilo koja adresa nejavna, odbija se cela (`address_not_public`). `isPublicAddress` koristi `net.BlockList` sa: `0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4`, `240/4`; IPv6 `::/128`, `::1/128`, `fc00::/7`, `fe80::/10`, `ff00::/8`, `2001:db8::/32`, a `::ffff:0:0/96` i `64:ff9b::/96` se proveravaju po ugrađenoj IPv4 adresi. Konekcija ide kroz `https.request` sa `lookup` kukom koja vraća baš proverenu adresu (bez drugog razrešavanja; SNI i provera sertifikata po imenu hosta). Preusmerenje: ručno, najviše `ICAL_MAX_REDIRECTS`, svaki korak prolazi celu proveru, `https → http` je `scheme_not_https`. Zahtev nosi samo `Accept: text/calendar, */*;q=0.1`, `User-Agent: HotelskiSistem-iCal/1`, `If-None-Match`/`If-Modified-Since`; bez kolačića, bez `Authorization`, `Set-Cookie` se ignoriše. Telo se čita do `ICAL_MAX_BYTES` (prekid: `too_large`), ceo poziv do `ICAL_TIMEOUT_MS`. `429` i `503` vraćaju `retryAfterSeconds` iz `Retry-After`. Nijedan rezultat ni izuzetak ne sadrži URL; poruke su samo kodovi.

- [ ] **Korak 1: Testovi** (lažni `lookup` i `request`; nijedan test ne ide na mrežu):
  - `isPublicAddress`: tabela od bar 25 adresa sa očekivanim ishodom, uključujući `192.168.1.199`, `127.0.0.1`, `0.0.0.0`, `::`, `::1`, `::ffff:127.0.0.1`, `64:ff9b::a00:1`, `fe80::1`, `100.64.0.1`, `169.254.169.254` i dve javne adrese (pozitivna kontrola)
  - `http://…`, `https://…:8443`, `https://user:pw@…`, URL od 2 049 znakova: odbijeno, `request` nije pozvan
  - `ime → 0.0.0.0 (Pi-hole)`: `address_not_public`, `request` nije pozvan
  - `ime → [javna, privatna]`: odbijeno
  - `kuka lookup predata request-u vraća samo proverenu adresu` (test čita opcije poziva)
  - `302 na https://10.0.0.1/x.ics`: odbijeno; `302 na http://…`: `scheme_not_https`; četiri preusmerenja: `too_many_redirects`
  - `telo 2 MiB + 1 bajt`: `too_large`; `telo koje ne stiže 15 s`: `timeout` (lažni sat)
  - `304 sa If-None-Match`; `429 sa Retry-After: 120`; `zahtev ne nosi Cookie ni Authorization`
  - `nijedan rezultat ni poruka izuzetka ne sadrže tajni deo URL-a` (svaka grana iznad, URL sa jedinstvenim nizom u putanji)
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen; **mutacije:** (a) `isPublicAddress` vraća `true` za `10/8` i `192.168/16`; (b) preusmerenje se ne proverava ponovo; (c) `lookup` kuka se ne predaje `request`-u (Node bi razrešio ponovo). Svaka obara test koji je imenuje.

---

### Task 4: Model podataka i API feed-ova (licenca, tajne, token)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/<H1>_ical.sql`, `src/ical/ical.module.ts`, `ical-feeds.service.ts`, `ical-feeds.controller.ts`, `ical-feeds.service.spec.ts`
- Modify: `src/app.module.ts`, `src/licensing/safe-mode.ts` (samo `ical.view`), `test/manifest.spec.ts` (niz `PHASE_4I`: prefiks `ical.` samo na `hotel.channels`; tačan spisak akcija koje rute služe raste po zadatku: ovde `ical.manage` i `ical.view`, Task 5 dodaje `ical.refresh` i u `safe-mode.ts` i u spisak, Task 6 dodaje `ical.convert`; provera „neiskorišćenih stavki safe mode-a" ostaje tačna jednakost, pa stavka ulazi u `safe-mode.ts` tek sa svojom rutom)
- Test: `apps/hotel-api/test/ical-feeds.e2e-spec.ts`

**Interfaces:**
- Migracija `<H1>`:
  - `ALTER TABLE unit_block`: CHECK razloga dobija `channel` (`DROP CONSTRAINT unit_block_reason_check`, podrazumevano ime CHECK-a u koloni iz `0005`); `ALTER COLUMN created_by DROP NOT NULL`; `CHECK (created_by IS NOT NULL OR reason = 'channel')`.
  - `ical_feed(id, property_id, unit_id, direction 'import'|'export', channel 'airbnb'|'booking'|'expedia'|'vrbo'|'other', enabled bool default true, url_enc text NULL, url_host text NULL, token_hash text NULL, token_rotated_at NULL, etag text NULL, last_modified text NULL, last_attempt_at NULL, last_success_at NULL, last_outcome text NULL ('ok'|'not_modified'|'failed'), last_error_code text NULL, warnings text[] default '{}', consecutive_errors int default 0, empty_streak int default 0, first_empty_at NULL, next_pull_at timestamptz NULL, lease_until NULL, export_revision bigint default 0, export_hash text NULL, created_at, updated_at)`; `UNIQUE (property_id, id)`, `UNIQUE (property_id, unit_id, direction, channel)`, `UNIQUE (token_hash)`, složeni FK na `unit`; `CHECK` da `import` ima `url_enc` i `url_host` a nema `token_hash`, i obrnuto za `export`.
  - `ical_event(property_id, feed_id, key text, night_from date, night_to date CHECK (night_to > night_from), in_last_body bool, missing_count int default 0, first_missing_at NULL, reservation_id uuid NULL, first_seen_at, last_seen_at, PRIMARY KEY (property_id, feed_id, key))`; FK `(property_id, feed_id)` na `ical_feed` `ON DELETE CASCADE`; složeni FK `(property_id, reservation_id)` na `reservation`.
  - `ical_block_link(property_id, block_id, channels text[] NOT NULL, PRIMARY KEY (property_id, block_id))`; FK `(property_id, block_id)` na `unit_block` `ON DELETE CASCADE`.
  - `ical_conflict(id, property_id, unit_id, feed_id, night_from, night_to, kind 'stay'|'type_full'|'manual_block'|'channels_overlap'|'cancelled_on_channel', stay_id NULL, reservation_id NULL, detected_at, resolved_at NULL, UNIQUE (property_id, id))`; delimičan jedinstven indeks na otvorene konflikte `(property_id, feed_id, kind, night_from, night_to, COALESCE(stay_id, '00000000-…'))`.
- `IcalFeedsService`:
  ```ts
  type IcalChannel = 'airbnb' | 'booking' | 'expedia' | 'vrbo' | 'other';
  interface IcalFeedView {
    id: string; unitId: string; unitName: string; direction: 'import' | 'export'; channel: IcalChannel; enabled: boolean;
    urlHost: string | null;                 // nikad ceo URL
    status: 'never' | 'ok' | 'stale' | 'failing' | 'paused' | 'unsupported_shared_type' | 'unit_inactive' | 'hub_not_paired';
    lastSuccessAt: string | null; lastAttemptAt: string | null; lastErrorCode: string | null; consecutiveErrors: number;
    warnings: string[]; activeEvents: number; nextPullAt: string | null; tokenRotatedAt: string | null;
  }
  list(): Promise<IcalFeedView[]>;
  create(actor: AuthUser, body: unknown): Promise<{ feed: IcalFeedView; exportUrl?: string }>;  // exportUrl samo za izvoz, samo ovde
  update(actor: AuthUser, id: string, body: unknown): Promise<IcalFeedView>;                     // { enabled?, url? }
  remove(actor: AuthUser, id: string): Promise<void>;
  rotate(actor: AuthUser, id: string): Promise<{ feed: IcalFeedView; exportUrl: string }>;
  ```
- Pravila: `create` za uvoz proverava URL kroz `checkIcalUrlShape` iz Taska 3 (bez DNS-a; DNS se proverava pri svakom povlačenju) i zakazuje prvo povlačenje odmah. Jedinica mora biti aktivna (409 `unit_inactive`) i ne sme imati tip sa više aktivnih jedinica (422 `ical_unit_type_shared`, R5). Duplikat `(unit, direction, channel)` je 409 `ical_feed_exists`. Izvoz traži uparen hub (409 `hub_not_paired`); `exportUrl = <hub_link.public_base_url>/api/hub/v1/ical/<token>.ics`, u bazi samo `sha256(token)`. `update` sa novim URL-om zadržava događaje (pravilo iz Taska 2 važi i za novi izvor); `enabled: false` zaustavlja povlačenje, blokade ostaju (status `paused`). `remove` uvoza briše događaje i usklađuje jedinicu u istoj transakciji (oslobađanje je namerna radnja korisnika). `rotate` menja samo heš; poruku hubu za `rotate` i `remove` izvoza dodaje Task 7, u istoj transakciji kao izmena. Audit `ical.feed_create`, `ical.feed_update`, `ical.feed_delete`, `ical.token_rotate` nosi samo `urlHost`, kanal i jedinicu.
- Rute: `GET /ical/feeds` (`ical.view`), `POST /ical/feeds`, `PATCH /ical/feeds/:id`, `DELETE /ical/feeds/:id`, `POST /ical/feeds/:id/rotate` (`ical.manage`, owner i manager).

- [ ] **Korak 1: Testovi** (`reset({ modules: [..., 'hotel.channels'] })`):
  - `uvoz: GET vraća urlHost, nijedno polje odgovora ne sadrži tajni deo URL-a; url_enc otvoren SecretBox-om je tačno uneti URL` (pozitivna kontrola)
  - `tajni deo URL-a nije ni u jednoj tekstualnoj koloni audit_log, ni u hub_outbox, ni u zabeleženom izlazu Logger-a` (lažni logger beleži sve)
  - `izvoz: exportUrl jednom; u bazi samo sha256; drugi GET ne vraća token`; `bez uparenog huba: 409 hub_not_paired`
  - `rotacija: novi heš, stari heš ne postoji ni u ical_feed`
  - `http://, port 8443, user:pw@: 422 validation_failed sa poljem url`
  - `tip sa dve aktivne jedinice: 422 ical_unit_type_shared`; `neaktivna jedinica: 409`; `duplikat: 409 ical_feed_exists`
  - `brisanje uvoza: blokade tog feed-a nestaju, inventory_day.blocked vraćen`
  - `receptionist: GET 200, POST/PATCH/DELETE/rotate 403`; `housekeeping: GET 403`
  - `modul isključen: sve rute 403 module_not_licensed`; `sigurni režim: GET 200, POST 403`
  - `unit_block` bez `created_by` sa razlogom `maintenance`: baza odbija (CHECK); sa razlogom `channel`: prihvata; stari CHECK razloga više ne postoji (`pg_constraint` po imenu `unit_block_reason_check` vraća novi skup)
- [ ] **Korak 2:** migracija, servis, kontroler, safe mode, `manifest.spec.ts`.
- [ ] **Korak 3:** commit, push, CI zelen; **mutacije:** `@Roles` uklonjen sa `POST`; `urlHost` zamenjen celim URL-om u view-u; token se upisuje umesto heša. Svaka obara test koji je imenuje.

---

### Task 5: Posao sinhronizacije i usklađivanje kalendara (hotel-api)

**Fajlovi:**
- Create: `apps/hotel-api/src/ical/ical-sync.scheduler.ts`, `ical-reconciler.ts`, `ical-reconciler.spec.ts`
- Modify: `src/ical/ical.module.ts`, `src/ical/ical-feeds.controller.ts` (ruta `refresh`), `src/licensing/safe-mode.ts` (`ical.refresh`), `test/manifest.spec.ts` (`ical.refresh` u `PHASE_4I`), `src/start-services.ts` (`IcalSyncScheduler.start()` posle `HubLinkService.start()`), `src/inventory/unit-blocks.service.ts` (`BlockActor`, razlog `channel`, ručno brisanje bloka sa kanala), `src/maintenance/maintenance.service.ts` (samo prilagođen poziv), `src/units/units.service.ts` (`assertNoOpenBlocks` za blok sa kanala vraća poseban kod)
- Test: `apps/hotel-api/test/ical-sync.e2e-spec.ts`

**Interfaces:**
- Consumes: Taskovi 1–4; `InventoryService`, `UnitBlocksService`, `LicenceService.evaluation()`, `createAccessResolver`.
- `UnitBlocksService`: `type BlockActor = { kind: 'user'; user: AuthUser } | { kind: 'ical' }`; `createInTx(tx, actor: BlockActor, propertyId, unitId, input: { from; to; reason: BlockReason | 'channel'; note })` i `removeInTx(tx, actor: BlockActor, …)`. `kind: 'ical'` upisuje `created_by NULL` i audit sa `actorUserId: null`. HTTP `create` i dalje prima samo `BLOCK_REASONS`; HTTP `remove` bloka sa razlogom `channel` je 409 `block_managed_by_ical` („Blokadu je napravio iCal feed; uklonite feed ili sačekajte otkaz na kanalu."). `units.service` za takav blok vraća 409 `unit_has_ical_blocks` umesto `unit_has_blocks`.
- `IcalReconciler.reconcileUnit(tx: Tx, propertyId: string, unitId: string, opts?: { skip?: { feedId: string; key: string } }): Promise<{ changed: boolean; openConflicts: number }>` (`skip` koristi samo Task 6): zaključava red jedinice, čita sve događaje uvoznih feed-ova jedinice sa `night_to > today` i `night_from < today + ICAL_HORIZON_DAYS`, pa po noći: noć pod ručnim blokom → konflikt `manual_block`, nema bloka; noć sa živim boravkom na jedinici koji nije rezervacija vezana za taj događaj (`ical_event.reservation_id`) → konflikt `stay`; noć vezane rezervacije → ni blok ni konflikt; noć bez mesta u opsegu jedinice (`sold + blocked + 1 > total`, bez postojećeg bloka sa kanala te jedinice) → konflikt `type_full`; noć koju pokriva više kanala → blok i konflikt `channels_overlap`; ostale noći → blok. Željeni blokovi su neprekidni nizovi noći sa skupom kanala. Željene noći počinju od današnje: događaj koji je već u toku daje blok od danas (`createInTx` odbija prošlost), a blok sa kanala koji se završio pre danas nikad ne ide u `removeInTx` (istorija). Postojeći blokovi sa kanala se porede posle odsecanja na danas; ako su isti, nema upisa. Inače: `removeInTx` za suvišne, pa `createInTx` za nove, pa `ical_block_link`. Konflikti koji više ne postoje dobijaju `resolved_at`.
- `IcalSyncScheduler`: `start()`, `stop()`, `runOnce(now: Date): Promise<{ pulled: number; reconciled: number; exported: number }>`. Tik svakih `ICAL_TICK_MS`: (1) licenca (`hotel.channels`, `ical.refresh`) ne dozvoljava → ništa; (2) do 2 dospela uvozna feed-a (`enabled`, `next_pull_at ≤ now`, `lease_until` prošao; lease 2 min kroz `FOR UPDATE SKIP LOCKED` u kratkoj transakciji); povlačenje van transakcije; zatim jedna transakcija: `applyPull`, upis događaja i brojača, `reconcileUnit`; `etag`/`last_modified` se pamte samo uz telo koje je parsirano i primenjeno sa `clean: true` (stranica za prijavu sa ETag-om ne sme da proizvede večiti `304`), a posle `failed` se brišu; `next_pull_at` je `now + ICAL_PULL_MINUTES` posle uspeha, posle greške po `ICAL_BACKOFF_MINUTES[min(n−1, 4)]` ili `Retry-After` (do 24 h); (3) `reconcileUnit` za jedinice sa otvorenim konfliktom ili sa promenjenim ručnim blokom/boravkom (poređenje bez zaključavanja, upis samo kad se razlikuje), da se noć zatvori kad naš boravak nestane; (4) izvoz (Task 7). `refreshNow(actor, feedId)` (`POST /ical/feeds/:id/refresh`, `ical.refresh`): 429 `ical_refresh_too_soon` ako je poslednji pokušaj mlađi od `ICAL_REFRESH_MIN_SECONDS`, 409 `ical_pull_in_progress` dok traje lease; inače isti tok odmah, odgovor je `IcalFeedView`.
- Log: samo `feedId`, kod greške i broj događaja.

- [ ] **Korak 1: Testovi** (pravi PostgreSQL, lažni `safeGetIcal` koji vraća zadata tela):
  - `događaj 10.–13. na jedinici bez tipa: unit_block [10, 13) razlog channel, blocked 1 za tri noći, ical_block_link ['airbnb']`
  - `prvi uvoz sa događajem koji je počeo juče: blok od danas, feed ok; sutradan bez promene feed-a: nema upisa ni izuzetka`
  - `HTML stranica sa ETag-om: etag se ne pamti, sledeći zahtev ide bez If-None-Match`
  - `ARI: AriPublisher.tick posle bloka šalje available 0 za te noći` (lažni hub, kao `ari-publisher.spec.ts`); `booking engine: book za te noći 409 no_availability`; `assignUnit na tu jedinicu: 409 unit_blocked`
  - `jedinica sa tipom od jedne jedinice: blocked na opsegu tipa`
  - `događaj preko našeg boravka: nema bloka za te noći, konflikt stay sa stayId; boravak netaknut`
  - `naš boravak otkazan: sledeći runOnce zatvara noć i rešava konflikt`
  - `ručni blok preko događaja: konflikt manual_block, nema block_overlap izuzetka`; `ručni blok uklonjen: noć se zatvara u sledećem tiku`
  - `Airbnb i Booking za istu noć: jedan blok, channels oba, konflikt channels_overlap`
  - `prazan feed jednom: blok ostaje`; `događaj nestao dva puta u 60+ min: blok uklonjen, blocked vraćen` (lažni sat)
  - `greška 5 puta: backoff 15, 30, 60, 120, 240 min; blokade ostaju; posle 6 h status stale`
  - `isti feed dvaput istovremeno (dva runOnce): jedno povlačenje` (lease)
  - `ponovni runOnce bez promene: nijedan novi red u audit_log` (nema upisa bez razlike)
  - `ručno osvežavanje dvaput u 60 s: drugo 429`; `receptionist osvežava 200, housekeeping 403`
  - `licenca bez hotel.channels: runOnce ne povlači`; `sigurni režim: povlači i blokira`
  - `HTTP DELETE bloka sa kanala: 409 block_managed_by_ical`; `promena tipa jedinice sa blokom sa kanala: 409 unit_has_ical_blocks`
  - postojeći testovi održavanja i blokova ostaju zeleni
- [ ] **Korak 2:** `BlockActor`, reconciler, scheduler, ruta `refresh`.
- [ ] **Korak 3:** commit, push, CI zelen; **mutacije:** reconciler ne preskače noći sa našim boravkom (test konflikta pada na izuzetku umesto konflikta); provera licence u `runOnce` uklonjena; `lease_until` se ne proverava.

---

### Task 6: Pretvaranje blokade u rezervaciju (hotel-api)

**Fajlovi:**
- Create: `apps/hotel-api/src/ical/ical-convert.service.ts`, `ical-convert.controller.ts`
- Modify: `src/reservations/reservations.service.ts` (javni `bookWithin(tx, propertyId, input, actor)` koji poziva postojeći `parseBookInput` i `bookIn`; ponašanje `book` se ne menja), `src/ical/ical.module.ts`, `test/manifest.spec.ts` (`ical.convert` u `PHASE_4I`)
- Test: `apps/hotel-api/test/ical-convert.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 5, `ReservationsService`.
- `POST /ical/events/:feedId/:key/convert` (`ical.convert`), telo `{ holder: { firstName, lastName, email?, phone? }, adults, children, ratePlanId, note? }`. Datumi i jedinica dolaze iz događaja, nikad iz tela; dolazak je `max(from, today)`, a događaj koji se završio pre danas se ne pretvara (409 `ical_event_ended`). Jedna transakcija, redosled zaključavanja iz `ReservationsService`: advisory ključ `(channel, externalId)`, red jedinice, pa `reconcileUnit(tx, propertyId, unitId, { skip: { feedId, key } })` skida noći tog događaja, pa `bookWithin` sa `source: 'ota'`, `channel: feed.channel`, `externalId: 'ical:<feedId>:<key>'`, pa `ical_event.reservation_id = id`. Posle toga redovno usklađivanje vidi vezanu rezervaciju i ne vraća blok. Cena iz cenovnika kao kod recepcije. Ponovljen poziv istog događaja vraća istu rezervaciju (`findExternal`).
- Posle pretvaranja: noći rezervacije nisu konflikt (Task 5). Događaj koji nestane iz feed-a po pravilu iz Taska 2 ne otkazuje rezervaciju; nastaje konflikt `cancelled_on_channel` sa `reservation_id`. Promena datuma na kanalu: nove noći van rezervacije se blokiraju, a razlika je vidljiva kao konflikt `stay` dok je recepcija ne reši.

- [ ] **Korak 1: Testovi:** `pretvaranje: rezervacija source ota, channel airbnb, external_id ical:…; unit_block nestao; sold +1; ukupno sold+blocked isto kao pre`; `drugi poziv: ista rezervacija, nema druge`; `događaj počeo juče: rezervacija od danas, jučerašnja noć ostaje blok`; `događaj završen: 409 ical_event_ended`; `manifest.spec: ical.convert je na spisku PHASE_4I i nije u safe mode-u`; `datumi u telu se ignorišu`; `događaj preko tuđeg boravka: 409, blokada i dalje stoji (rollback)`; `događaj nestane posle pretvaranja: rezervacija confirmed, konflikt cancelled_on_channel`; `housekeeping 403`; `sigurni režim: 403` (§9, nova rezervacija); postojeći testovi `book` zeleni.
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen; **mutacija:** `reconcileUnit` se zove posle `bookWithin` (test „ukupno isto kao pre" pada na `no_availability`).

---

### Task 7: Poruka `ical.export` i objavljivač izvoza (protokol i hotel-api)

**Fajlovi:**
- Create: `packages/hub-protocol/src/ical.ts`, fiksture `packages/hub-protocol/fixtures/ical.export.valid.json` i `.invalid.json`, `apps/hotel-api/src/ical/ical-export.publisher.ts`, `ical-export.publisher.spec.ts`
- Modify: `packages/hub-protocol/src/index.ts` (tip u `HotelToHub` i parser), `src/parse.test.ts`, `apps/hotel-api/src/hub-link/hub-outbox.service.ts` (`streamOf`: `ical:<feedId>`), `src/ical/ical-sync.scheduler.ts` (korak 4 tika), `src/ical/ical-feeds.service.ts` (`rotate` i `remove` izvoza stavljaju poruku u outbox u svojoj transakciji), `docs/contracts/hub-protocol.md` (red u tabeli poruka, tok `ical:<feedId>`)

**Interfaces:**
- `IcalExport` (`'ical.export'`, `{ feedId: string; tokenHash: string | null /* null: feed obrisan, hub briše red */; revision: number; closed: boolean /* siguran režim */; ranges: Array<{ from: string; to: string }> }`). Parser: `tokenHash` 64 heks znaka; `ranges` rastuće, bez preklapanja, najviše 400, `from < to`; `revision` ceo broj ≥ 1.
- `IcalExportPublisher.tick(): Promise<number>`: za svaki izvozni feed (uparen hub) računa zauzete noći po R4 od danas do `ICAL_HORIZON_DAYS`, spaja ih u opsege, a u sigurnom režimu šalje `closed: true` sa jednim opsegom preko celog horizonta. Ako se heš `(tokenHash, closed, ranges)` razlikuje od `export_hash`: nova revizija, `HubOutbox.enqueue` u istoj transakciji, novi `export_hash`. Revizija je `max(export_revision + 1, Date.now())` (milisekunde), pa baza vraćena iz kopije ne šalje reviziju manju od one koju hub drži. `rotate` šalje poruku sa novim heš-om, a `remove` poruku sa `tokenHash: null`, obe u transakciji same izmene (obrisan red tik više ne vidi).

- [ ] **Korak 1: Testovi:** `parse.test.ts`: ispravna i neispravna fikstura (polje u grešci, npr. `payload.ranges.1.from`); `preklopljeni opsezi: ProtocolError`. Publisher: `Airbnb blok na jedinici: feed za Airbnb ga nema, feed za Booking ga ima` (R4, bez eha); `rezervacija pretvorena iz Airbnb događaja: nije u feed-u za Airbnb, jeste u feed-u za Booking`; `export_revision 5, sat ispred: revizija je Date.now(); posle vraćanja baze na 3: i dalje veća od poslednje poslate`; `brisanje izvoza: poruka tokenHash null u istoj transakciji`; `naš boravak, ručni blok, owner_use: u svim feed-ovima jedinice`; `tip od jedne jedinice rasprodat nedodeljenim boravkom: noć zauzeta`; `bez promene: nema nove poruke`; `promena jedne noći: jedna poruka, revision +1`; `rotacija: poruka sa novim heš-om, nikad sa tokenom` (`hub_outbox.payload` ne sadrži sirov token); `sigurni režim: closed true, ceo horizont`; `hub nije uparen: ništa u outbox-u, status hub_not_paired`.
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen; **mutacije:** izuzimanje sopstvenog kanala uklonjeno (test bez eha pada); izuzimanje pretvorenih rezervacija uklonjeno.

---

### Task 8: Hub: čuvanje izvoza i javni `.ics`

**Fajlovi:**
- Create: `apps/hotel-hub/src/db/migrations/<B1>_ical_export.sql`, `src/ical/ical.module.ts`, `ical-export.service.ts`, `ical-export.controller.ts`, `ical-render.ts`, `ical-render.spec.ts`
- Modify: `src/app.module.ts`
- Test: `apps/hotel-hub/test/ical-export.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 7, `SyncHandlers.register`, `TenantLicenceService.modules(tenantId)`.
- Tabela `ical_export(tenant_id, feed_id, token_hash text UNIQUE, revision bigint, closed bool, ranges jsonb, updated_at, PRIMARY KEY (tenant_id, feed_id))`.
- Obrađivač `ical.export`: `tenantId` iz veze; revizija manja ili jednaka sačuvanoj se ignoriše (ACK); `tokenHash: null` briše red; `token_hash` koji drži drugi tenant je `NackError('token_conflict', 'payload.tokenHash')`.
- `GET /v1/ical/:file` (javna, `@Header('Cache-Control', 'no-store')`): `file` mora biti `<43 znaka base64url>.ics`, inače isti 404. Red se traži po `sha256(token)`, poređenje `timingSafeEqual`. Nepoznat token: `404` sa istim telom kao loš format. Tenant bez `hotel.channels` (ili status `none`/`suspended`): zatvoren kalendar preko horizonta (R7). Inače `renderIcal(row, now)`: `text/calendar; charset=utf-8`, CRLF, `PRODID:-//Ald1n//Hotelski sistem//SR`, `VERSION:2.0`, `CALSCALE:GREGORIAN`, po opsegu `VEVENT` sa `UID:<from>-<feedId>@hotel-hub`, `DTSTAMP` (`updated_at`, UTC), `DTSTART;VALUE=DATE`, `DTEND;VALUE=DATE`, `SUMMARY:Zauzeto`, `TRANSP:OPAQUE`. `ETag` je heš tela; `If-None-Match` daje 304. Ograničenje 30 zahteva u minuti po tokenu (u memoriji, `shortcut:` kao R8 faze 3): 31. je 429.
- Putanja za kanale je `<publicBaseUrl>/api/hub/v1/ical/<token>.ics` kroz postojeći rewrite `hotel-hub-web` (segment `api` je već rezervisan, `hub-protocol.md`).

- [ ] **Korak 0:** proveri da `middleware` u `hotel-hub-web` pušta `/api/hub/*` na adresi huba i na domenu hotela i da rewrite prenosi `Content-Type` i `ETag`. Ako ne pušta, umesto rewrite-a ide ruta `hotel-hub-web/src/app/ical/[file]/route.ts` i novi rezervisani segment `ical` u tabeli `hub-protocol.md` i u `slugOf` (`apps/hotel-api/src/website/site-content.service.ts`); odluka se zapisuje u izveštaj zadatka.
- [ ] **Korak 1: Testovi:** `ispravan token: 200, text/calendar, tačni VEVENT-i za opsege (pozitivna kontrola)`; `nepoznat token, loš format, token posle rotacije, token posle brisanja: isti 404 i isto telo`; `token tenanta A ne vraća opsege tenanta B; poruka tenanta A sa feedId tenanta B ne menja red B`; `starija revizija posle novije: bez promene`; `modul isključen: 200 sa jednim događajem preko horizonta, nikad prazan kalendar`; `closed true: isto`; `If-None-Match: 304`; `31. zahtev u minuti: 429`; `telo ne sadrži ime jedinice, objekta ni gosta`; `renderIcal`: redovi ≤ 75 okteta, CRLF, `UID` stabilan za isti `from`.
- [ ] **Korak 2:** migracija `<B1>`, obrađivač, kontroler, render.
- [ ] **Korak 3:** commit, push, CI zelen; **mutacije:** poređenje heša zamenjeno upitom po sirovom tokenu (`token_hash = :token`); `tenant_id` uklonjen iz upisa obrađivača; grana „modul isključen" vraća prazan kalendar.

---

### Task 9: Kalendar recepcije i konflikti (API i web)

**Fajlovi:**
- Create: `apps/hotel-api/src/ical/ical-conflicts.controller.ts`, `apps/hotel-web/src/components/ical-conflicts-banner.tsx` (+ test)
- Modify: `apps/hotel-api/src/calendar/calendar.service.ts` (blok sa razlogom `channel` nosi `channels: string[]` iz `ical_block_link`; boravak sa otvorenim konfliktom nosi `icalConflict: true`), `apps/hotel-web/src/components/calendar-grid.tsx` (traka bloka sa kanala: ime kanala, drugačija boja, opis „Zauzeto na kanalu (iCal)", dugme „Pretvori u rezervaciju" sa formom iz Taska 6; oznaka konflikta na traci boravka), stranica kalendara (baner), `src/lib/ical-messages.ts`, `src/lib/ical-types.ts`
- Test: `apps/hotel-api/test/ical-calendar.e2e-spec.ts`, `apps/hotel-web/src/components/calendar-grid.test.tsx` (dopuna)

**Interfaces:**
- `GET /ical/conflicts?status=open` (`ical.view`): `{ id, unitId, unitName, channel, kind, nightFrom, nightTo, stayId, reservationNumber, detectedAt }[]`.
- Baner na kalendaru kad postoji otvoren konflikt ili feed u statusu `stale`/`failing`: „Moguća dupla rezervacija: Apartman 2, 12.–14. jan (Airbnb)" i „Airbnb za Apartman 2 nije sinhronizovan 7 h". Bez `hotel.channels` baner i dugme ne postoje.

- [ ] **Korak 1: Testovi:** API: `blok sa kanala u kalendaru nosi channels ['airbnb']; ručni blok ne nosi polje`; `konflikt na listi sa brojem naše rezervacije`; `receptionist vidi listu, housekeeping 403`. Web: `traka bloka sa kanala prikazuje „Airbnb" i dugme za pretvaranje samo uz ical.convert`; `forma ne nudi izmenu datuma`; `baner prikazuje konflikt i zastareli feed; bez modula nema banera`.
- [ ] **Korak 2:** implementacija; čitljivo na 375 px.
- [ ] **Korak 3:** commit, push, CI zelen.

---

### Task 10: Web: podešavanja iCal feed-ova i uputstvo po kanalu

**Fajlovi:**
- Create: `apps/hotel-web/src/app/podesavanja/ical/page.tsx`, `src/components/ical-feeds.tsx`, `ical-feed-form.tsx`, `ical-export-link.tsx`, `ical-channel-guide.tsx`, odgovarajući `*.test.tsx`
- Modify: `src/components/nav-links.tsx` i `app-shell.tsx` (stavka „iCal kalendari" pod `hotel.channels`, uloge owner, manager, receptionist), `src/lib/ical-messages.ts`, `src/lib/ical-types.ts`

**Interfaces:**
- Consumes: rute Taskova 4, 5, 9; `useModules`, `useRole`, `Modal`.
- Tabela po jedinici: kanal, smer, host (samo `urlHost`), status sa vremenom poslednje sinhronizacije, broj aktivnih događaja, upozorenja (`rrule_ignored`, `unsupported_shared_type`…), dugmad „Osveži sada" (sa porukom za 429), „Pauziraj", „Obriši" (potvrda kroz `Modal`: „Blokade sa ovog feed-a se odmah uklanjaju").
- Izvozni link: prikazuje se jednom posle pravljenja ili rotacije, sa dugmetom „Kopiraj" i tekstom „Sačuvajte link sada; posle zatvaranja ga ne možemo ponovo prikazati. Posle rotacije stari link prestaje da radi čim hub primi promenu (odmah dok je instalacija povezana sa hubom)." Polje za URL uvoza je `type="url"` i ne puni se postojećim URL-om.
- Uputstvo po kanalu (`ical-channel-guide.tsx`), tekstovi u `ical-messages.ts`: Airbnb (uvoz i izvoz po oglasu; Airbnb povlači naš link otprilike na 3 h, u praksi 1,5–2 h, ručno osvežavanje postoji; link mora da se završava na `.ics`, naš se završava; Airbnb uvozi do 2 godine unapred); Booking.com (Rates & Availability → Calendar → Sync calendars; opcija ne postoji kod svih objekata, prema jednom tekstu pomoći samo uz najviše 20 tipova soba i jednu jedinicu po tipu; meni se razlikuje po verziji ekstraneta); Vrbo (zvanično uputstvo postoji samo za partnere koji rade na Vrbo kontrolnoj tabli, ne preko softvera treće strane); Expedia (za hotelske partnere u Expedia Partner Central iCal nije potvrđen: „Proverite sa Expedia podrškom pre nego što se oslonite na ovo; ako opcija ne postoji, potreban je channel manager"). Svaki tekst ima napomenu o kašnjenju: „iCal nije trenutan. Između rezervacije na kanalu i zatvaranja kod drugih prođe od 15 minuta do nekoliko sati; u tom prozoru je moguća dupla rezervacija." Tekst koji vlasnik nije potvrdio (odeljak „Pre početka") nosi oznaku „Neprovereno za vaš nalog".

- [ ] **Korak 1: Testovi (Vitest):** `stavka menija nestaje bez hotel.channels i za housekeeping`; `receptionist vidi listu i „Osveži sada", ne vidi „Dodaj" ni „Obriši"`; `forma odbija http:// pre slanja i prikazuje 422 iz API-ja po polju`; `izvozni link se prikazuje jednom i nestaje posle zatvaranja; drugi prikaz stranice ga nema`; `status stale prikazuje vreme poslednje uspešne sinhronizacije`; `uputstvo za Expedia sadrži upozorenje da podrška nije potvrđena`; `tip sa više jedinica: poruka iz ical-messages.ts`.
- [ ] **Korak 2:** implementacija; čitljivo na 375 px.
- [ ] **Korak 3:** vlasnik pregleda tekstove uputstava prema svojim nalozima; neproverene ostaju označene. Commit, push, CI zelen.

---

### Task 11: Zaokruživanje faze

**Fajlovi:**
- Create: `docs/contracts/ical.md` (smerovi, tabele, R1–R11, pravilo oslobađanja, format izvoza, SSRF pravila, šta zavisi od kanala), `docs/reports/<datum>-faza-4i-izvestaj.md`
- Modify: `docs/contracts/hub-protocol.md` (već iz Taska 7; provera), `docs/contracts/admin-panel.md` (pod „Faza 4i": `hotel.channels` je u manifestu, manifest ostaje `0.1.0`, plan staging instalacije mora nositi `hotel.channels`; nema novog zahteva za Admin Panel), `CLAUDE.md` (pasus „Faza 4i — iCal": gde se podešava, redosled deploy-a hub pa instalacija, izvoz radi samo sa javnim hubom, Pi-hole može blokirati domen kanala)
- Test: `test/licensed-routes.e2e-spec.ts` mora videti sve nove rute klasifikovane; `manifest.spec.ts` iz Taska 4.

- [ ] **Korak 1:** sve nove rute klasifikovane; `SAFE_MODE_ALLOWED` ima tačno dve nove stavke; `git diff master -- product/manifest.json pnpm-lock.yaml` prazan.
- [ ] **Korak 2:** izveštaj: šta je gotovo, odluke R1–R11 sa cenom, rezultati provere kanala sa vlasnikom, šta nije provereno.
- [ ] **Korak 3:** završna recenzija grane (tri recenzenta: hotel-api, hub i protokol, web), jedan talas ispravki, push, CI zelen. Spajanje u `master` i deploy samo uz korisnika.

---

## Paralelizacija

| Talas | Taskovi | Uslov |
|---|---|---|
| A | 1, 2, 3 | čist TS, samo `src/ical/`; mogu pre spajanja faze 3 |
| B | 4 | posle A (koristi proveru URL-a iz 3) |
| C | 5, 7 | 5 posle 1–4; 7 posle 4; oba diraju `ical-sync.scheduler.ts` i `ical.module.ts`: spajati 5 pa 7 |
| D | 6, 8, 9 | 6 posle 5; 8 posle 7; 9 posle 5 i 6 (dugme za pretvaranje) |
| E | 10 | posle 4, 5, 9 |
| F | 11 | posle svih |

## Redosled u odnosu na faze 4 i 5 i zajednički delovi

Predlog: **faza 4i ide posle spajanja faze 3, a pre faza 4 i 5.** Faza 4 čeka izbor channel managera (§12.1), a 4i ne čeka ništa osim faze 3. Paket „Stan" (vlasnik sa 1–5 jedinica, faza 5) je korisnik kome iCal najviše vredi, i blokade `owner_use` iz faze 5 automatski idu u izvoz (R4).

Zajedničko sa drugim fazama, da se ne radi dvaput:

| Šta | Ko pravi | Ko kasnije koristi |
|---|---|---|
| Pisac bez korisnika: `BlockActor` u `UnitBlocksService` i `unit_block.created_by` prazan | 4i, Task 5 (`{ kind: 'ical' }`) | Faza 5, Task 10 dodaje `{ kind: 'unit_owner' }` i `created_by_owner_id`; njen CHECK postaje `num_nonnulls(created_by, created_by_owner_id) = 1 OR (reason = 'channel' AND num_nonnulls(created_by, created_by_owner_id) = 0)` |
| Javni `ReservationsService.bookWithin` i rezervacija bez korisnika (`source = 'ota'`) | 4i, Task 6 | Faza 4, Task 6 (F3-6) i Task 7 koriste isti ulaz |
| Akcije pod `hotel.channels` u `manifest.spec.ts` | 4i (`ical.*`) | Faza 4 dodaje `channel.*`; oba niza ostaju odvojena, provera „samo na `hotel.channels`" važi za oba prefiksa |
| Meni kanala u `hotel-web` | 4i („iCal kalendari", `/podesavanja/ical`) | Faza 4, Task 10 pravi `ChannelsMenu` i stavlja obe stranice pod njega |
| Lista „traži pažnju" | 4i, Task 9 (konflikti iCal-a) | Faza 4, Task 10 prikazuje iCal konflikte i rezervacije `needs_attention` u istom bloku |
| Pravilo „iCal ili channel manager po paru (jedinica, kanal)" | 4i, R11 (zapis u `docs/contracts/ical.md`) | Faza 4, Task 2: 409 pri mapiranju jedinice koja ima iCal feed istog kanala |

Izmene koje ovaj plan traži u drugim planovima (ovde se ne menjaju; vlasnik ih odobrava, a izvršava sesija te faze): faza 4, Task 2 dobija 409 za mapiranje jedinice sa iCal feed-om istog kanala (R11) i niz `channel.*` pored `ical.*` u `manifest.spec.ts`; faza 4, Task 6 koristi `bookWithin` umesto nove izmene `book`; faza 5, Task 10 proširuje postojeći `BlockActor` (`{ kind: 'unit_owner' }`) umesto da ga pravi, i piše CHECK iz tabele iznad.

## Odluke vlasnika (20.12.2026) i ostala otvorena pitanja

Odluke (izabrano doslovno kod vlasnika, preneto preko orkestratora):

1. **Kanal bez iCal opcije:** veza se isključuje (ne ručni unos `.ics`, ne čekanje channel managera). UI piše razlog (Task 10).
2. **Prekid povlačenja duži od 30 min:** zadržava se poslednje stanje, bez automatskog zatvaranja datuma (R8 ostaje). Dodaje se jasno upozorenje recepciji i vidljiva oznaka „zastarelo od …" na feed-u, na kalendaru i u listi „traži pažnju", da se rizik duple rezervacije vidi (Task 5 beleži `last_ok_at`, Task 9/10 prikazuju oznaku kad je `now - last_ok_at` veće od praga; prag je `ICAL_STALE_MS`, podrazumevano 30 min).
3. **Istek licence ili isključen `hotel.channels`:** blokovi se zadržavaju, povlačenje staje (R7 uz jednu izmenu: uvoz u sigurnom režimu stoji kad modul nije licenciran; blokovi ostaju).
4. **Modul:** `hotel.channels` (R6 ostaje).
5. **Više istih soba:** feed je po jedinici. **R5 se menja:** jedinica čiji tip ima više aktivnih jedinica takođe može da ima feed (nema 422 `ical_unit_type_shared`, nema statusa `unsupported_shared_type`); svaka jedinica je zaseban oglas. Provera iz Taska 4 se uklanja, a Task 5 mora da dokaže da blok jedne jedinice ne zatvara ostale jedinice tipa. Tačan zahtev na Task 4/5 pre implementacije potvrđuje vlasnik.
6. **Javna adresa huba (izvoz):** čeka domen/VPS. **Prva iteracija je samo uvoz** (Taskovi 1–3, 4 bez izvoza, 5, 6, 9, 10 za uvoz); izvoz (Taskovi 7, 8 i izvozni deo 4/10) ide kad hub dobije javnu adresu.

Još otvoreno:

- Po kanalu i objektu: postoji li iCal opcija u nalogu (Booking.com „Sync calendars", Airbnb, Vrbo kontrolna tabla, Expedia Partner Central) i po jedan očišćen `.ics` (fikstura za Task 1).
- Ako stvarni feed ne može da se parsira sopstvenim parserom: odobrenje za `ical.js` i izmenu `pnpm-lock.yaml`.

## Šta nije provereno / zavisi od kanala

Po kanalu, pre implementacije Taska 10 i pre nego što vlasnik ponudi iCal klijentu, proveriti sa vlasnikom da li objekat uopšte ima iCal opciju:

| Kanal | Šta znamo | Šta proveriti |
|---|---|---|
| Airbnb | Oba smera, po oglasu. Povlači naš link otprilike na 3 h (u praksi 1,5–2 h), ručno osvežavanje postoji. URL mora da se završava na `.ics`. Uvozi do 2 godine. | Tačan meni u nalogu vlasnika; da li izvoz sadrži lične podatke u `SUMMARY`/`DESCRIPTION`; kako Airbnb reaguje na `404` i na prazan kalendar (plan ih ne šalje za postojeći token, R7). |
| Booking.com | „Sync calendars" postoji u ekstraneti (Rates & Availability → Calendar), ali ne kod svih objekata; prema jednom tekstu pomoći samo uz najviše 20 tipova soba i jednu jedinicu po tipu. Meni se razlikuje po verziji. | Po objektu: da li opcija postoji; koliko često Booking.com povlači naš link (nepoznato); da li izvozi jedan feed po sobi. |
| Expedia | Za hotelske partnere u Expedia Partner Central podrška za iCal nije potvrđena. | Pre bilo kakvog oslanjanja: pitati Expedia podršku. Plan ne pretpostavlja da radi; UI to piše. |
| Vrbo | Zvanično iCal uputstvo postoji samo za partnere na Vrbo kontrolnoj tabli, ne preko softvera treće strane. | Da li vlasnik radi na kontrolnoj tabli; učestalost povlačenja. |

Opšte, za sve kanale: iCal prenosi samo zauzete datume (bez cena, minimalnog boravka, imena gosta i broja osoba); nije u realnom vremenu (15 min do 3 h), pa prozor za duplu rezervaciju postoji uvek; otkaz je nestanak događaja, a kanal ponekad privremeno vrati prazan feed (R3); više identičnih jedinica istog tipa ne može kroz iCal (R5). Izvoz sa staging-a se ne može proveriti sa pravim kanalom: `hotel-hub-web` na NAS-u je samo na LAN-u (`192.168.1.199:4211`), pa kanal ne vidi link dok hub ne radi na VPS-u sa javnom adresom. Pi-hole na LAN-u može da vrati `0.0.0.0` za domen kanala; tada feed ima kod greške `address_not_public` (uporediti `Resolve-DnsName <host> -Server 192.168.1.199` i `-Server 1.1.1.1`), a vlasnik dodaje domen na whitelist.

## Pokrivenost spec-a i svesno izostavljeno

Pokriveno: §3 (hub ne zove instalaciju; hotel otvara sve veze, uključujući povlačenje feed-ova), §4.2 i §4.5 `hotel.channels` (isključen modul: nema sinhronizacije, podaci ostaju, kanali vide zatvoren kalendar), §5.2 (`unit_block`, `inventory_day` kao jedini izvor raspoloživosti), §5.4 (`source = 'ota'`, `channel` + `external_id` pri pretvaranju), §5.7 (sve kroz `UnitBlocksService` i `book`), §6.3 (blokada smanjuje ARI i booking engine bez izmene protokola ARI), §7 zajednički obrazac (ponavljanje sa backoff-om, svaki pokušaj zapamćen u `ical_feed`, neuspeh vidljiv sa razlogom), §9 siguran režim (R7), §10 (pravi PostgreSQL, ugovorni test poruke, mutacije).

Izostavljeno: mejl menadžeru o konfliktu (baner i lista u aplikaciji; mejl traži novi šablon i CHECK u `outbox_message`); razvijanje `RRULE` (R9); automatsko zatvaranje izvoza kad je hotel offline (R8); izvoz direktno iz `hotel-api` za instalaciju sa javnom adresom (§6.4 poslednja tačka); prepoznavanje OTA broja rezervacije iz `SUMMARY` (ne čuvamo tekst); usklađivanje iCal rezervacije sa kasnijom OTA rezervacijom iz faze 4 (R11 ga sprečava).
