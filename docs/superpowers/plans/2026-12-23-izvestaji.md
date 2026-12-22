# Izveštaji: plan implementacije

> **Za agente:** OBAVEZNA VEŠTINA: koristi superpowers:subagent-driven-development (preporučeno) ili superpowers:executing-plans. Koraci imaju polja `- [ ]`.

**Cilj:** Četiri izveštaja za menadžment hotela: popunjenost, prihod po jedinici i periodu (sa i bez PDV-a, ADR i RevPAR), broj noćenja sa boravišnom taksom, i CSV izvoz svakog od njih. Dnevni izveštaj poslovnog dana već postoji (`GET /business-days/:day`, `AuditReport`) i ne pravi se ponovo; dobija samo CSV izvoz zatvorenih dana.

**Arhitektura:** Jedan novi Nest modul `reports` u `apps/hotel-api` (`src/reports`): čiste SQL funkcije koje primaju upitnik (`Pick<Db, 'execute'>`), `propertyId` i opseg, pa servis koji ih poziva u jednoj read-only transakciji (`repeatable read`, kao `BusinessDayService.view`). Jedna nova stranica `/izvestaji` u `apps/hotel-web`. Nema nove tabele, nema migracije, nema novog modula u manifestu: svi brojevi se čitaju iz tabela koje već postoje.

**Tehnologije:** TypeScript, NestJS, PostgreSQL 16, Jest (pravi PostgreSQL), Next.js 15 + Vitest. Bez novih paketa.

**Spec:** `docs/specs/2026-10-10-hotel-system-design.md` (§4 moduli, §5.5 folio, §5.6 poslovni dan, §5.7 inventar, §9 sigurni režim). Dnevni izveštaj: `apps/hotel-api/src/business-day/night-audit.service.ts` (`AuditReport`).

## Preduslovi i okruženje

- Rad ide u poseban worktree od `master`, grana `phase-izvestaji` (okida CI, `phase-**`). Ovaj dokument živi na grani `phase-plan-izvestaji`.
- Na računaru nema Docker-a ni `pnpm install`: testovi i `typecheck` rade samo u GitHub Actions. Zadatak je gotov kad je CI zelen za tačan SHA.
- Deploy, `deploy.sh`, `publish-manifest.mjs` i sve na NAS-u rade se samo uz korisnika; plan ih ne pokriva.
- Ne dirati: POS repo, Admin Panel repo, `pnpm-lock.yaml`, `product/manifest.json`, postojeće migracije.
- Novi nalaz o Admin Panelu (ako vlasnik odluči za poseban modul `hotel.reports`) upisuje se u `docs/contracts/admin-panel.md`, ne implementira se ovde.

## Šta već postoji (utvrđeno čitanjem koda)

| Šta | Gde | Posledica za izveštaje |
|---|---|---|
| Dnevni izveštaj zatvorenog dana: dolasci, odlasci, noći, no-show, smeštaj, zaduženja po vrsti, uplate po načinu | `business_day.report` (jsonb, nepromenljiv), `GET /business-days`, `GET /business-days/:day` | Ne pravi se novi. Izvoz u CSV i provera da se period slaže sa njim. |
| Raspoloživost: `inventory_day(property_id, scope_kind, scope_id, day, total, sold, blocked)`, red nastaje tek kad neko rezerviše ili blokira taj dan | `0005_units_inventory.sql`, `InventoryService` | Izvor za popunjenost. Dan bez reda: `sold = 0`, `blocked = 0`, `total` = trenutno aktivne jedinice (isto pravilo kao `CalendarService`). |
| Blok jedinice sa razlogom `maintenance`, `owner_use`, `other`, `channel` | `unit_block` (`0005`, `0031`), svaki blok drži `blocked = 1` u opsegu jedinice | Razlog dolazi samo odavde; `inventory_day.blocked` ga ne razlikuje. |
| Noćenja: `stay` (`arrival`, `departure`, `adults`, `children`, `status`, `unit_id`, `unit_type_id`), `stay_night(price_minor)` | `0007`, `0009` | `sold` se vraća kod otkaza, no-show-a i ranog odlaska, pa je `sold` = noći živih boravaka. |
| Zaduženja: `folio_line(kind, amount_minor, vat_rate_bp, business_date, night, source_type, reverses_line_id)`, nepromenljiva; ispravka je nova linija sa suprotnim znakom | `0010`, `0017` | Iznos je **sa PDV-om** (`vatOf` u `documents.service.ts` deli bruto sa `10000 + stopa`). Stopa se čuva na liniji u trenutku knjiženja. |
| Boravišna taksa kao vrsta linije `tourist_tax` | `0010` (CHECK) | **Nijedan kod ne piše takvu liniju**: ručno zaduženje dozvoljava samo `service` i `fee` (`CHARGE_KINDS`), a `hotel.eturista` (1c) nije izgrađen. Izveštaj o taksi je do tada tačan, ali prikazuje 0 zaduženo. |
| Pravni profil: `legal_profile.vat_payer` | `0001`, `LegalProfileService` | Bez PDV obveznika nema razdvajanja PDV-a. |
| Vremenska zona i valuta objekta: `property.timezone`, `property.currency` | `0001`, `localDate` u `inventory.service.ts` | Svi datumi u izveštajima su datumi objekta (`date`), ne trenuci. |
| Opseg i datum u zahtevu: `rangeOf(from, to, max)` (422 `range_too_long`, `validation_failed`) | `rates.service.ts` | Koristi se bez izmene, sa novim maksimumom. |
| Licenca: `@LicensedAction(modul, akcija)`; ruta bez toga je 403 `route_not_classified`; `SAFE_MODE_ALLOWED` je izričita lista | `licence.guard.ts`, `safe-mode.ts`, `test/routes.ts` | Nove akcije ne ulaze u `SAFE_MODE_ALLOWED`, pa su u sigurnom režimu 403 `safe_mode_blocked`. |
| Uloge: `owner`, `manager`, `receptionist`, `housekeeping`; `@Roles(...)` | `auth.guard.ts` | Prihod samo `owner` i `manager`. |
| Jedan objekat po instalaciji; sve poslovne tabele nose `property_id` | `PropertyContext` | Izolacija je filter `property_id` u svakom upitu i svakom spoju (složeni ključevi). |

## Odluke (važe za sve zadatke)

**O1. Izvor istine po broju.**

| Broj | Tabela i kolone |
|---|---|
| Jedinice u prodaji (`total`) | `inventory_day.total`; bez reda: broj aktivnih jedinica tog opsega (`unit.active`) |
| Prodate noći (`sold`) | `inventory_day.sold` |
| Van prodaje (`outOfService` za `maintenance` i `other`, `ownerUse` za `owner_use`) | `unit_block` po danu (`period @> dan`), opseg preko `unit.unit_type_id` |
| Noći prodate preko kanala (`channel`) | `unit_block` sa razlogom `channel` |
| Prihod | `folio_line`, po `business_date`, vrsta ispravke je vrsta originala (`reverses_line_id`) |
| PDV | stopa sa linije (`vat_rate_bp`) i `legal_profile.vat_payer`; računa ga `vatOf` |
| Jedinica prihoda | `folio.stay_id` → `stay.unit_id` (bez jedinice: `stay.unit_type_id`) |
| Noćenja po osobi | `stay.adults`, `stay.children` × noći boravka u statusu `in_house` ili `checked_out` |
| Zadužena taksa | `folio_line` vrste `tourist_tax` po `business_date`, sa ispravkama |
| Dnevni izveštaj | `business_day.report` |

`inventory_day.blocked` se ne čita za brojke; kontrolni test traži da je `channel + outOfService + ownerUse` jednako njemu na svakom redu.

**O2. Popunjenost.** Po danu i za opseg:
- `outOfService` je samo `maintenance` i `other`; `owner_use` je zasebno (`ownerUse`, po jedinici `ownerUseNights`); `channel` je zasebno i ne smanjuje `available`.
- `available = total − outOfService − ownerUse` (jedinica van prodaje zbog kvara, vlasnika ili ručnog bloka nije na raspolaganju).
- Boravak u statusu `expected` nije prodaja: ne ulazi u `sold` ni u popunjenost, nego u `expected` (po danu) i `expectedNights` (po jedinici). Dnevni upit uzima `inventory_day.sold` (svi živi boravci) i oduzima najavljene noći iz `stay`.
- `occupancyBp = round((sold + channel) × 10000 / available)`, u bazisnim poenima, polovina naviše; `null` kad je `available = 0`. Noć koju je prodao kanal je zauzeta noć, pa ulazi u brojilac i ostaje u imeniocu.
- `soldOnlyBp = round(sold × 10000 / available)`: samo naše rezervacije. Prikazuju se oba, jer prihod od kanala u ovom sistemu ne postoji.
- Opseg se sabira po noćima (zbir brojilaca / zbir imenilaca), nikad prosek dnevnih procenata.
- Noć je kalendarski datum objekta; opseg je `[from, to)` kao u kalendaru. Dan sa najavljenim boravkom iz budućnosti prikazuje `expected`, ne `sold`.
- Po jedinici: prodate noći iz `stay` (status `in_house`, `checked_out`), najavljene (`expected`) posebno; presek `[arrival, departure)` sa opsegom, jedinice van prodaje, vlasnik i kanal iz `unit_block`. Boravak bez dodeljene jedinice ide u red „Bez jedinice“ po tipu (nosi najavljene noći). Zbir prodatih, najavljenih i raspoloživih noći po redovima jednak je zbiru po danima samo dok se broj aktivnih jedinica u opsegu ne menja: `availableNights` po jedinici je stanje jedinica SADA, ne iz `inventory_day`. Servis ne sme da prikaže oba zbira kao usaglašena.

**O3. Prihod.**
- Osnova je `business_date` (dan knjiženja), isto kao `AuditReport`, jer se tako slaže sa računima i zatvorenim danom. Noć koja je proknjižena pri odjavi ide na dan odjave.
- Prihod čine vrste `accommodation`, `service`, `fee`, `pos`. `tourist_tax` i `deposit` nisu prihod objekta; prikazuju se zasebno.
- Linije otvorenog dana su delimične (noć se knjiži tek zatvaranjem). `ADR` i `RevPAR` računaju se samo do `throughDay = min(to, otvoreni poslovni dan)`; period koji sadrži otvoreni dan nosi `complete: false`.
- Sa PDV-om (bruto) je ono što stoji na liniji. Bez PDV-a: grupa `(dan, jedinica, vrsta, stopa)` se sabere, pa `vatOf` izdvoji PDV jednom (polovina naviše), osnovica je razlika. Zbir grupa je tačan zbir svih prikaza (po periodu, po jedinici, po vrsti). Razlika prema zbiru pojedinačnih dokumenata može biti nekoliko minor jedinica; to je poznato i piše se u napomeni uz izveštaj.
- Ne-obveznik PDV-a: `net = gross`, `vat = 0`. Obveznik sa linijom bez stope: ta grupa ostaje bruto, ulazi u `unratedGrossMinor`, a izveštaj nosi `vatIncomplete: true`.
- `ADR = round(smeštaj bez PDV-a bez no-show linija / prodate noći)`; `RevPAR = round(smeštaj bez PDV-a bez no-show linija / available)`, oba za `[from, throughDay)`. No-show naknada (`source_type = 'no_show'`) je prihod, ali nije prodata noć, pa se vodi posebno (`noShowNetMinor`).
- Novac je celobrojan (minor); izvor ga vraća kao `bigint`/tekst, pretvara se samo kroz proveru `Number.isSafeInteger` (kao `minorFrom`).
- Valuta je `property.currency`; izveštaj je ne preračunava.

**O4. Vreme.** Izveštaji rade samo sa datumima (`date`) i nikad ne zovu SQL `now()`. „Danas“ i otvoreni poslovni dan se čitaju kao u `BusinessDayService` (`localDate(CLOCK, property.timezone)`, red `business_day` sa `status = 'open'`; bez njega je to danas). Čitanje ne piše ništa i ne otvara dan. Zatvorenost dana je granica tačnosti novca, a ne kalendar: dan koji kasni zatvaranjem ima nepoknjižene noći i izveštaj to pokazuje kroz `throughDay`.

**O5. Performanse.**
- Najviše `REPORT_MAX_DAYS = 366` dana po zahtevu (422 `range_too_long`); prihod i taksa mogu da se grupišu po danu ili po mesecu. Dnevni raspored po jedinici se ne vraća (366 × broj jedinica); po jedinici je jedan red za ceo opseg.
- Opseg `[from, to)`: `folio_line_business_date_idx (property_id, business_date)`, `stay_dates_idx (property_id, arrival, departure)`, primarni ključ `inventory_day` (`property_id` je prefiks, broj redova je mali: tipova × dana), `unit_block_no_overlap` (gist nad `unit_id, period`). Nema nove migracije; test iz Zadatka 3 dokazuje da planer **može** da koristi `folio_line_business_date_idx` (sa `enable_seqscan = off`), a ne da ga uvek koristi.
- Jedna transakcija `repeatable read`, `read only`, sa `SET LOCAL statement_timeout = '15s'`: brojevi u odgovoru potiču iz istog snimka, a sporo čitanje ne drži vezu iz pula duže od toga.
- Redovi se sabiraju u bazi (`GROUP BY`); u aplikaciju stižu grupe, ne linije.

**O6. Uloge i licenca.** Nema novog modula u manifestu: `hotel.reports` ne postoji u `product/manifest.json` i dodaje se samo kao zaseban zadatak u Admin Panel repou, uz odobrenje korisnika.

| Ruta | Modul | Akcija | Uloge |
|---|---|---|---|
| `GET /reports/occupancy` | `hotel.core` | `report.occupancy` | `owner`, `manager`, `receptionist` |
| `GET /reports/revenue` | `hotel.folio` | `report.revenue` | `owner`, `manager` |
| `GET /reports/tourist-tax` | `hotel.folio` | `report.tax` | `owner`, `manager` |
| `GET /reports/daily` | `hotel.folio` | `business_day.view` | `owner`, `manager`, `receptionist` |

- Svaki metod nosi i `@Roles` i `@LicensedAction` na sebi (bez klasnog podrazumevanog), da zaboravljena anotacija ne nasledi širi pristup. `housekeeping` ne vidi nijedan izveštaj.
- `report.*` nisu u `SAFE_MODE_ALLOWED`: posle isteka licence 403 `safe_mode_blocked`. `daily` koristi postojeću akciju koja jeste u sigurnom režimu, jer čita zatvorene dane kao `GET /business-days/:day`, uz isto pravilo o iznosima (samo `owner` i `manager`).
- CSV je isti metod (`?format=csv`), pa nema druge, nezaštićene rute. Nepoznata vrednost `format` je 422.

**O7. CSV.** UTF-8 sa BOM-om, razdvajač `;`, decimalni zarez, `CRLF`, svaki tekst pod navodnicima. Tekst koji počinje znakom `=`, `+`, `-`, `@`, tabom ili `CR` (posle eventualnih razmaka) dobija prefiks `'` (zaštita od ubacivanja formule; imena jedinica i tipova unosi korisnik). Brojevi se ne šalju kao tekst: iznos, ceo broj i procenat idu kroz tipizirane ćelije, pa negativan iznos `-0,05` ne dobija prefiks, a tekst `-5` dobija. Odgovor nosi `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` i `Content-Disposition: attachment` sa imenom iz proverenih datuma.

**O8. Izolacija.** Svaki upit ima `property_id = $1` iz `PropertyContext`, i na tabeli i na svakom spoju preko složenog ključa `(property_id, id)`. Zadatak 5 sadrži test sa drugim objektom u istoj bazi.

## Globalna ograničenja

- Svaki kontroler-metod nosi `@LicensedAction`; `test/licensed-routes.e2e-spec.ts` mora ostati zelen sa novim rutama.
- Nijedan izveštaj ne piše u bazu: nema audit reda, nema otvaranja ni zaključavanja `business_day`. Test u Zadatku 5 broji redove pre i posle.
- Tekstovi korisniku i poruke grešaka na srpskom (latinica) sa punim dijakriticima; kodovi grešaka su engleski, `snake_case`.
- Svaka nova stranica unutar aplikacije dobija „Back to top“ kroz `AppShell`; test to proverava.
- Pre prelaska na sledeći zadatak: zadatak je commitovan, push-ovan, CI zelen. Zaštitni testovi (uloga, licenca, izolacija, CSV) dokazuju se jednim mutacionim commitom po zadatku: u zasebnom commitu se uklone provere koje taj zadatak testira, push, CI mora pasti na tim testovima, pa `git revert` tog commita.
- Test ne izvodi očekivanu vrednost iz koda koji proverava: sve očekivane brojke u zadacima ispod su izračunate ručno iz fiksture.

## Zajednička fikstura (`test/reports-fixture.ts`, pravi se u Zadatku 2)

Sat `NOW = 2026-11-02T08:00Z` (`front-desk.ts`), pa `fd.reset()` (moduli `hotel.core`, `hotel.folio`).
- Tip `A` sa jedinicama `A1`, `A2` (`fd.pricedType('A', 2, 1_000_000)`), jedinica `B1` bez tipa (`scope_kind = 'unit'`, cena 1_000_000 u istom planu).
- `S1`: `A1`, dolazak `2026-11-02`, odlazak `2026-11-05`, 2 odrasla i 1 dete, prijavljen (`fd.inHouse`).
- `S2`: tip `A`, bez jedinice, `2026-11-04` → `2026-11-06`, 2 odrasla (`fd.bookStay`, ostaje `expected`).
- Blokovi: `maintenance` na `A2` za `[2026-11-03, 2026-11-04)`, `owner_use` na `A2` za `[2026-11-02, 2026-11-03)`, `channel` na `B1` za `[2026-11-02, 2026-11-04)`, `other` na `B1` za `[2026-11-04, 2026-11-05)`.
- Pravni profil: `vatPayer = true`; podešavanja: `accommodationVatBp = 2000`, `vatRatesBp = [1000, 2000]`.
- Sat na `2026-11-03T08:00Z`: zatvara se dan `2026-11-02` (otvoren postaje `2026-11-03`).
- Dok je otvoren `2026-11-03`: ručno zaduženje na `S1`, `service`, 110_000, stopa 1000 (dobija poslovni datum `2026-11-03`).
- Sat na `2026-11-04T08:00Z`: zatvara se dan `2026-11-03`. Otvoreni poslovni dan je `2026-11-04`. `S1` je i dalje `in_house`.
- Pomoćnik za blok sa razlogom `channel` (`blockChannelNights(fd, unitId, from, to)`) ide istim putem kao `test/ical-calendar.e2e-spec.ts`; ako to ne radi bez fidla, blok se pravi servisom `UnitBlocksService` iz `app.get(...)`, nikad SQL-om u `unit_block` (inače `inventory_day.blocked` ostaje netačan).

Očekivane vrednosti (ručno): vidi Zadatke 2, 3, 4.

---

### Task 1: Pomoćne funkcije (opseg, računica, CSV)

**Fajlovi:**
- Create: `apps/hotel-api/src/reports/report-range.ts`, `report-math.ts`, `csv.ts`, `report-range.spec.ts`, `report-math.spec.ts`, `csv.spec.ts`

**Interfaces:**
- Produces:
  - `export const REPORT_MAX_DAYS = 366;`
  - `export function reportRange(from: unknown, to: unknown): { from: string; to: string; days: number }` (preko `rangeOf(from, to, REPORT_MAX_DAYS)`).
  - `export function eachDay(from: string, to: string): string[]` (`[from, to)`, UTC aritmetika kao `addDays`).
  - `export function periodOf(day: string, granularity: 'day' | 'month'): string` (`'2026-11-17'` → `'2026-11-17'` ili `'2026-11-01'`).
  - `export function ratioBp(numerator: number, denominator: number): number | null` (polovina naviše, `null` za `denominator <= 0`).
  - `export function perUnitMinor(totalMinor: number, units: number): number | null` (polovina naviše po apsolutnoj vrednosti, `null` za `units <= 0`).
  - `export function safeMinor(raw: string): number` (baca ako nije bezbedan ceo broj).
  - `export type CsvCell = { k: 'text'; v: string } | { k: 'minor'; v: number } | { k: 'int'; v: number } | { k: 'bp'; v: number | null };`
  - `export function formatMinor(minor: number): string` (`123456` → `1234,56`, `-5` → `-0,05`, `0` → `0,00`).
  - `export function toCsv(header: string[], rows: CsvCell[][]): string` (BOM, `;`, `CRLF`, tekst pod navodnicima, formula zaštita iz O7).

- [ ] **Korak 1: Testovi.**
  - `report-range.spec.ts`: `366 dana prolazi, 367 je 422 range_too_long`; `to <= from je 422 validation_failed`; `neispravan datum 2026-02-30 je 422`; `eachDay('2026-02-27','2026-03-02') daje 3 dana i prelazi mesec`; `periodOf('2026-11-17','month') je '2026-11-01'`.
  - `report-math.spec.ts`: `ratioBp(7, 11) = 6364`, `ratioBp(1, 3) = 3333`, `ratioBp(2, 3) = 6667`, `ratioBp(0, 5) = 0`, `ratioBp(5, 0) = null`; `perUnitMinor(1_666_666, 2) = 833_333`, `perUnitMinor(1_666_666, 5) = 333_333`, `perUnitMinor(5, 2) = 3`, `perUnitMinor(-5, 2) = -3`, `perUnitMinor(1, 0) = null`; `safeMinor('9007199254740993') baca`.
  - `csv.spec.ts`: `tekst =HYPERLINK("http://x","y") dobija prefiks '`; `+1`, `-2+3`, `@SUM(1)`, `\t=1`, `\r=1` i ` =1` (razmak pa znak) dobijaju prefiks; `negativan iznos -5 minor je -0,05 bez prefiksa i bez navodnika`; `tekst "-5" postaje "'-5"`; `navodnik u tekstu se udvostručuje, ; i novi red ne razbijaju red` (novi red u tekstu postaje razmak); `izlaz počinje BOM-om i svaki red se završava CRLF`; `bp 6364 je 63,64`, `bp null je prazna ćelija`; `formatMinor(100) = 1,00` i `formatMinor(123456789012) = 1234567890,12`.
- [ ] **Korak 2: Implementacija.**
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: `toCsv` ne dodaje prefiks.

**Commit:** `Add report range, ratio and CSV helpers with formula-injection guard`

---

### Task 2: Popunjenost (SQL funkcije)

**Fajlovi:**
- Create: `apps/hotel-api/src/reports/occupancy.queries.ts`, `apps/hotel-api/test/reports-fixture.ts`, `apps/hotel-api/test/reports-occupancy.e2e-spec.ts`

**Interfaces:**
- Consumes: Zadatak 1.
- Produces:
  ```ts
  export type Queryable = Pick<Db, 'execute'>;
  export interface OccupancyDay {
    day: string; total: number; outOfService: number; ownerUse: number; channel: number; sold: number; expected: number;
    available: number; occupancyBp: number | null; soldOnlyBp: number | null;
  }
  export interface OccupancyUnitRow {
    unitId: string | null; unitTypeId: string | null; name: string; typeName: string | null;
    soldNights: number; expectedNights: number; outOfServiceNights: number; ownerUseNights: number; channelNights: number; availableNights: number;
    occupancyBp: number | null;
  }
  export function occupancyDays(q: Queryable, propertyId: string, from: string, to: string): Promise<OccupancyDay[]>;
  export function occupancyByUnit(q: Queryable, propertyId: string, from: string, to: string): Promise<OccupancyUnitRow[]>;
  export function sumOccupancy(days: OccupancyDay[]): Omit<OccupancyDay, 'day'>;
  ```
- `occupancyDays`: jedan upit. Dani `generate_series(from, to − 1)`, opsezi = aktivne jedinice grupisane po `(scope_kind, scope_id)` sa brojem, plus opsezi koji imaju red u `inventory_day` u opsegu (neaktivan tip sa istorijom); `total` = red iz `inventory_day` ili broj aktivnih; `sold` iz `inventory_day`; blokovi po razlogu iz `unit_block ⋈ unit` uslovom `period @> dan`. Vraća po jedan red za svaki dan opsega (i dan bez ijednog reda), sortirano po danu.
- `occupancyByUnit`: aktivne jedinice plus jedinice koje imaju noći u opsegu; red „Bez jedinice“ po tipu za boravke bez `unit_id` (`name = 'Bez jedinice'`). `availableNights` neaktivne jedinice je 0.
- Nijedna funkcija ne piše i ne uzima zaključavanja.

**Očekivano za fikturu, opseg `[2026-11-02, 2026-11-06)`:**

| Dan | total | outOfService | ownerUse | channel | sold | expected | available | occupancyBp | soldOnlyBp |
|---|---|---|---|---|---|---|---|---|---|
| 11-02 | 3 | 0 | 1 | 1 | 1 | 0 | 2 | 10000 | 5000 |
| 11-03 | 3 | 1 | 0 | 1 | 1 | 0 | 2 | 10000 | 5000 |
| 11-04 | 3 | 1 | 0 | 0 | 1 | 1 | 2 | 5000 | 5000 |
| 11-05 | 3 | 0 | 0 | 0 | 0 | 1 | 3 | 0 | 0 |
| Zbir | 12 | 2 | 1 | 2 | 3 | 2 | 9 | 5556 | 3333 |

Po jedinici: `A1` prodato 3, dostupno 4; `A2` van prodaje 1 (maintenance), vlasnik 1, dostupno 2; `B1` van prodaje 1 (other), kanal 2, dostupno 3; „Bez jedinice“ (tip `A`) najavljeno 2. Zbir prodatih po redovima = 3, najavljenih 2, raspoloživih 9. Prosek dnevnih procenata je 6250, pogrešna formula.

- [ ] **Korak 1: Testovi** (`reports-occupancy.e2e-spec.ts`, upiti se zovu direktno nad bazom kroz `fd.sql`/`app.get(DB)`):
  - `dnevni redovi se slažu sa tabelom iz plana` (svih 4 reda, sve kolone)
  - `zbir za opseg je 3 prodate i 2 najavljene noći, 9 raspoloživih, 5556 bp (zbir brojilaca, ne prosek procenata)`; prosek dnevnih (10000+10000+5000+0)/4 = 6250 mora da se razlikuje od 5556, pa test pada na pogrešnoj formuli
  - `maintenance i other smanjuju available kao outOfService, owner_use kao ownerUse, channel ga ne smanjuje` (11-03: available 2, ne 1)
  - `channel + outOfService + ownerUse je jednako inventory_day.blocked na svakom redu` (nezavisna kontrola ledgera)
  - `sold je broj noći boravaka u kući ili odjavljenih, expected broj noći najavljenih` (`stay` presek)
  - `po jedinici: period koji seče boravak i blokove` i zbir po jedinicama = zbir po danima za sva tri perioda; `expectedNights` jedinice sa dodeljenom jedinicom (S1 u `expected`: A-1 prodato 0, najavljeno 3)
  - `jedinica deaktivirana usred opsega: po danu 9, po jedinici 7` (fiksira razliku, ne usklađuje je)
  - `dan bez reda u inventory_day ima total aktivnih jedinica i sold 0` (opseg `[2026-12-01, 2026-12-03)`, 3 i 3)
  - `otkazan boravak, no-show i rani odlazak ne ulaze u sold` (otkaži `S2`: `expected` na 11-04 i 11-05 pada na 0, `sold` ostaje 1)
  - `deaktivirana jedinica sa istorijom: red postoji, availableNights 0, occupancyBp null`
  - `po jedinici: zbir prodatih noći jednak je zbiru po danima` i red „Bez jedinice“ sa 2 najavljene noći
  - `A2 ima outOfServiceNights 1 i ownerUseNights 1, B1 ima outOfServiceNights 1 i channelNights 2`
  - `noć odlaska nije prodata noć` (`S1` odlazi 11-05, na 11-05 sold nema `S1`)
  - `tuđi objekat ne menja rezultat` (vidi Zadatak 5; ovde samo da svaki upit ima `property_id`: drugi `propertyId` daje nule)
- [ ] **Korak 2:** fikstura i pomoćnik za blok sa kanalom; implementacija.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: izbaci se uslov `property_id` iz spoja `unit_block ⋈ unit`, pa se zameni `outOfService` zbirom svih razloga.

**Commit:** `Add occupancy report queries over inventory_day and unit_block`

---

### Task 3: Prihod, PDV, ADR i RevPAR (SQL funkcije)

**Fajlovi:**
- Create: `apps/hotel-api/src/reports/revenue.queries.ts`, `apps/hotel-api/test/reports-revenue.e2e-spec.ts`

**Interfaces:**
- Consumes: Zadaci 1 i 2, `vatOf` iz `src/folio/documents.service.ts` (izvozi se već).
- Produces:
  ```ts
  export type RevenueKind = 'accommodation' | 'service' | 'fee' | 'pos';
  export interface RevenueRow {
    day: string; unitId: string | null; unitTypeId: string | null; kind: RevenueKind;
    vatRateBp: number | null; noShow: boolean; grossMinor: number;
  }
  export interface Money3 { grossMinor: number; netMinor: number; vatMinor: number }
  export function revenueRows(q: Queryable, propertyId: string, from: string, to: string): Promise<RevenueRow[]>;
  export function splitRow(row: RevenueRow, vatPayer: boolean): Money3 & { unrated: boolean };
  export function otherChargesRows(q: Queryable, propertyId: string, from: string, to: string): Promise<Array<{ day: string; kind: 'tourist_tax' | 'deposit'; grossMinor: number }>>;
  ```
- `revenueRows`: `folio_line l LEFT JOIN folio_line o ON (o.property_id, o.id) = (l.property_id, l.reverses_line_id)`, `JOIN folio f ON (f.property_id, f.id) = (l.property_id, l.folio_id)`, `JOIN stay s ON (s.property_id, s.id) = (f.property_id, f.stay_id)`, `LEFT JOIN unit u`. Filter: `l.property_id = $1 AND l.business_date >= $from AND l.business_date < $to AND coalesce(o.kind, l.kind) IN ('accommodation','service','fee','pos')`. Grupa: `(l.business_date, s.unit_id, coalesce(u.unit_type_id, s.unit_type_id), coalesce(o.kind, l.kind), l.vat_rate_bp, coalesce(o.source_type, l.source_type) = 'no_show')`, `sum(l.amount_minor)::text`. Ispravka se broji uz vrstu, stopu i izvor originala, a po svom `business_date`.
- `splitRow`: za obveznika sa stopom `vatOf([{ amountMinor: grossMinor, vatRateBp }], true)[0]`; bez stope ili bez obveznika `net = gross`, `vat = 0`; `unrated = payer && rate === null`.

**Očekivano za fikturu, opseg `[2026-11-02, 2026-11-05)` (otvoren je 11-04):**

| Stavka | Bruto | PDV | Osnovica |
|---|---|---|---|
| Smeštaj 11-02 (noć S1) | 1_000_000 | 166_667 | 833_333 |
| Smeštaj 11-03 (noć S1) | 1_000_000 | 166_667 | 833_333 |
| Usluga 11-03 (stopa 1000) | 110_000 | 10_000 | 100_000 |
| Ukupno | 2_110_000 | 343_334 | 1_766_666 |

`throughDay = 2026-11-04`. Prodate noći u `[11-02, 11-04)`: 2; available: 2 + 2 = 4 (11-02: 3 − 1 owner_use, 11-03: 3 − 1 maintenance). `ADR = 833_333`, `RevPAR = round(1_666_666 / 4) = 416_667` (416_666,5 zaokruženo od nule). Posle zatvaranja 11-04 sa no-show naknadom: ADR bez naknade 833_333, sa njom 1_111_111 (3_333_332 / 3).

- [ ] **Korak 1: Testovi** (`reports-revenue.e2e-spec.ts`):
  - `bruto, PDV i osnovica po danu slažu se sa tabelom` (166_667 je 1_000_000 × 2000 / 12000 = 166_666,67 zaokruženo naviše; pada ako je PDV računat kao `bruto × stopa / 10000`, što daje 200_000)
  - `splitRow se poklapa sa vatOf za iste linije` (tri uzorka: 3 pri 2000 bp, 120_000 pri 2000, 1_000_000 pri 1000)
  - `ne-obveznik PDV-a: osnovica je jednaka bruto, PDV 0`
  - `obveznik sa linijom bez stope: grupa ostaje bruto i splitRow vraća unrated true`
  - `ispravka linije ulazi uz vrstu originala` (storniraj uslugu 110_000 na 11-03: `service` bruto za opseg je 0, `accommodation` se ne menja; pada ako se ispravka broji kao posebna vrsta `correction`)
  - `ispravka sa kasnijim poslovnim datumom ulazi na svoj dan, ne na dan originala`
  - `no-show naknada nosi noShow true i ne ulazi u ADR` (`S2` no-show posle zatvaranja 11-04 sa `no_show_charge = first_night`)
  - `boravišna taksa i depozit nisu prihod` (SQL umetnuta `tourist_tax` linija ne ulazi u `revenueRows`, ulazi u `otherChargesRows`)
  - `prihod po jedinici: A1 ima 1_000_000 + 1_000_000 smeštaja i 110_000 usluge, red bez jedinice nema ništa`
  - `zbir po jedinicama jednak je zbiru po danima na minor` (grupe istog nivoa, bez razlike u zaokruživanju)
  - `ADR 833_333 i RevPAR 416_667 za [11-02, 11-04), a otvoreni dan 11-04 ne ulazi u imenilac`
  - `zbir roomRevenue iz business_day.report za zatvorene dane jednak je smeštaju (bruto) iz revenueRows` (11-02 i 11-03: 2_000_000; kontrola protiv postojećeg `AuditReport`)
  - `plan upita može da koristi folio_line_business_date_idx` (u transakciji `SET LOCAL enable_seqscan = off`, `EXPLAIN` sadrži naziv indeksa; dokazuje da indeks postoji i služi opsegu, ne da ga planer uvek bira)
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: ispravka se računa kao posebna vrsta; PDV se deli sa `10000`.

**Uslov za kasnije:** razlika PDV-a do 1 minor po grupi prema zbiru izdatih dokumenata je prihvaćena dok hotelski fiskalni dokumenti ne postoje. Kad postanu izvor, PDV u izveštaju se računa po dokumentu, ne po grupi (nov zadatak uz fiskal). Storno neparnog iznosa zavisi od pitanja 11 za računovođu i od zaokruživanja „od nule" u `@platform/money`.

**Commit:** `Add revenue report queries with VAT split, ADR and RevPAR`

---

### Task 4: Noćenja i boravišna taksa (SQL funkcije)

**Fajlovi:**
- Create: `apps/hotel-api/src/reports/tax.queries.ts`, `apps/hotel-api/test/reports-tax.e2e-spec.ts`

**Interfaces:**
- Consumes: Zadaci 1 i 3 (`otherChargesRows`).
- Produces:
  ```ts
  export interface PersonNightsDay { day: string; adultNights: number; childNights: number }
  export function personNights(q: Queryable, propertyId: string, from: string, to: string): Promise<PersonNightsDay[]>;
  export function touristTaxCharged(q: Queryable, propertyId: string, from: string, to: string): Promise<Array<{ day: string; chargedMinor: number }>>;
  ```
- `personNights`: `stay s CROSS JOIN LATERAL generate_series(greatest(s.arrival, $from), least(s.departure, $to) − 1, '1 day')`, uslov `s.property_id = $1 AND s.arrival < $to AND s.departure > $from AND s.status IN ('in_house','checked_out')`, `sum(s.adults)`, `sum(s.children)` po danu. Poziva se sa `to = throughDay` (noć otvorenog dana se još ne računa).
- `touristTaxCharged`: linije `tourist_tax` (po vrsti originala) po `business_date`, zbir sa ispravkama. To je zaduženje, ne naplata: naplata je uplata, a ne linija.
- Brojke su rezervisani gosti (`stay.adults`, `stay.children`). Prijavljeni gosti, starost i oslobođenja ne postoje u modelu; zakonska prijava ostaje u 1c (`hotel.eturista`).

**Očekivano za fikturu, opseg `[2026-11-02, 2026-11-04)`:** po danu 2 odrasle noći i 1 dečja noć (samo `S1`; `S2` je `expected`), zbir 4 i 2. Zaduženo: umetnute dve linije `tourist_tax` 11-03 (30_000 i 20_000) i ispravka od −20_000 na 11-03: `chargedMinor` 11-03 je 30_000.

- [ ] **Korak 1: Testovi** (`reports-tax.e2e-spec.ts`):
  - `noći po osobi: 2 odrasle i 1 dete po danu za S1, S2 se ne broji jer je expected` (pada ako se `expected` uključi: 4 odrasle na 11-04)
  - `noć odlaska se ne broji` (S1 odlazi 11-05; opseg do 11-06 ne daje noć 11-05 za S1)
  - `boravak koji prelazi početak i kraj opsega se seče na opseg`
  - `otkazan i no-show boravak se ne broji`
  - `zadužena taksa: ispravka se oduzima na svoj dan, 11-03 je 30_000`
  - `bez ijedne tourist_tax linije chargedMinor je 0 za svaki dan, a ne greška` (stvarno stanje do izgradnje 1c)
  - `tuđi objekat se ne računa`
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: `IN ('in_house','checked_out')` zamenjeno za `NOT IN ('cancelled')`.

**Commit:** `Add person-night and tourist tax report queries`

---

### Task 5: Servis i kontroler (JSON), uloge, licenca, izolacija

**Fajlovi:**
- Create: `src/reports/reports.module.ts`, `reports.controller.ts`, `reports.service.ts`, `test/reports.e2e-spec.ts`
- Modify: `src/app.module.ts` (uvoz `ReportsModule`)

**Interfaces:**
- Consumes: Zadaci 1–4, `PropertyContext`, `CLOCK`, `LegalProfileService.getIn(tx, propertyId)` (`vatPayer`), `NightAuditService` (samo čitanje `business_day`).
- Produces:
  ```ts
  export interface OccupancyReport { from: string; to: string; days: OccupancyDay[]; totals: Omit<OccupancyDay, 'day'>; units: OccupancyUnitRow[] }
  export interface RevenuePeriod { period: string; complete: boolean; accommodation: Money3; other: Money3; total: Money3 }
  export interface RevenueUnit { unitId: string | null; unitTypeId: string | null; name: string; accommodation: Money3; other: Money3; total: Money3 }
  export interface RevenueReport {
    from: string; to: string; granularity: 'day' | 'month'; throughDay: string; currency: string;
    vatPayer: boolean; vatIncomplete: boolean; unratedGrossMinor: number;
    periods: RevenuePeriod[]; units: RevenueUnit[];
    kinds: Record<RevenueKind, Money3>;
    totals: { total: Money3; noShowNetMinor: number; soldNights: number; availableNights: number; adrMinor: number | null; revparMinor: number | null };
    notRevenue: { touristTaxMinor: number; depositMinor: number };
  }
  export interface TouristTaxReport {
    from: string; to: string; granularity: 'day' | 'month'; throughDay: string;
    periods: Array<{ period: string; adultNights: number; childNights: number; chargedMinor: number }>;
    totals: { adultNights: number; childNights: number; chargedMinor: number };
  }
  export interface DailyRow { day: string; mode: 'manual' | 'auto'; closedAt: string; arrivals: number; departures: number; inHouse: number; noShows: number; roomRevenueMinor: number; chargesByKindMinor: Record<string, number>; paymentsByMethodMinor: Record<string, number> }
  // ReportsService
  occupancy(from: unknown, to: unknown): Promise<OccupancyReport>;
  revenue(from: unknown, to: unknown, granularity: unknown): Promise<RevenueReport>;
  touristTax(from: unknown, to: unknown, granularity: unknown): Promise<TouristTaxReport>;
  daily(from: unknown, to: unknown): Promise<DailyRow[]>;
  ```
- Rute: tabela u O6. Query: `from`, `to`, `granularity` (`day` podrazumevano, `month`), `format` (`json` podrazumevano, `csv` u Zadatku 6). Nepoznata vrednost je 422 `validation_failed`.
- Servis otvara jednu transakciju `{ isolationLevel: 'repeatable read', accessMode: 'read only' }`, prvo `SET LOCAL statement_timeout = '15s'`, čita svojstva objekta (`currency`), `vatPayer`, otvoreni dan i „danas“ (O4), pa zove funkcije iz Zadataka 2–4. `daily` čita `business_day.report` zatvorenih dana u `[from, to)` i vraća po jedan red za dan sa brojevima iz izveštaja (iznosi samo za `owner` i `manager`, kao na `GET /business-days`).

- [ ] **Korak 1: Testovi** (`test/reports.e2e-spec.ts`, fikstura iz Zadatka 2):
  - Sadržaj:
    - `occupancy: odgovor se slaže sa tabelom iz Zadatka 2 (dani, zbir, jedinice)`
    - `revenue: zbirevi, ADR 833_333, RevPAR 416_667, throughDay 2026-11-04, period 11-04 ima complete false`
    - `revenue po mesecu: jedan period 2026-11-01 čiji je zbir jednak zbiru dnevnih` (bruto, PDV i osnovica)
    - `revenue: jedinice se slažu sa Zadatkom 3 i zbir po jedinicama jednak je zbiru po periodima`
    - `tourist-tax: noćenja i zaduženo iz Zadatka 4, throughDay 2026-11-04`
    - `daily: dva zatvorena dana sa roomRevenueMinor 1_000_000 svaki`
    - `datum bez reda u business_day: sistem bez otvorenog dana koristi današnji datum objekta` (novi `reset`, bez ijednog pisanja; `throughDay` je današnji datum)
    - `čitanje izveštaja ne piše ništa`: broji redove u `audit_log`, `business_day` i `inventory_day` pre i posle poziva sva četiri izveštaja na novoj instalaciji (bez otvorenog dana); brojevi su isti
  - Uloge:
    - `receptionist čita occupancy i daily, ali revenue i tourist-tax su 403 forbidden_role`
    - `housekeeping je 403 forbidden_role na sve četiri rute`
    - `manager i owner čitaju sve četiri`
    - `neprijavljen je 401 na sve četiri`
  - Licenca (sva četiri izveštaja):
    - `licenca bez hotel.folio: occupancy 200, revenue i tourist-tax 403 module_not_licensed, daily 403 module_not_licensed`
    - `bez aktivirane licence: 403 not_activated`
    - `istekla licenca (shiftLicence): occupancy, revenue i tourist-tax 403 safe_mode_blocked, daily 200`
    - `svaka ruta ReportsController-a ima @LicensedAction i @Roles` (kroz `discoverRoutes`: `annotated`, `module`, `action` postavljeni, a za `/reports/*` nijedna `unlicensed`)
  - Izolacija:
    - `drugi objekat u istoj bazi ne menja nijedan izveštaj`: posle `reset` i fikture umeće se (SQL) drugi `property` sa tipom, jedinicom, planom, gostom, rezervacijom, boravkom 11-02 → 11-04, `stay_night`, folijom, linijom smeštaja 9_999_999 (`business_date` 11-02), redom `inventory_day` sa `sold = 1` i blokom; sva četiri odgovora su bajt-u-bajt ista kao pre umetanja (`JSON.stringify`); pada ako bilo koji upit izgubi filter `property_id` na tabeli ili spoju. Napomena: `PropertyContext.id()` uzima prvi red bez `ORDER BY`, pa test pre umetanja poziva izveštaj (id se kešira) i posle umetanja ne zove `reset()`
  - Opseg:
    - `opseg 367 dana je 422 range_too_long za sve četiri`
    - `granularity=week je 422`
    - `from bez to je 422`
- [ ] **Korak 2:** modul, servis, kontroler; `ReportsService` je jedini koji zna za transakciju i `statement_timeout`.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija (zasebno): `@Roles` na `revenue` proširen na `receptionist`; izbacivanje filtera `property_id` iz jednog upita; `report.revenue` premešten na `hotel.core`.

**Commit:** `Add reports module: occupancy, revenue, tourist tax and daily routes`

---

### Task 6: CSV izvoz

**Fajlovi:**
- Modify: `src/reports/reports.controller.ts`, `src/reports/reports.service.ts`
- Create: `src/reports/report-csv.ts` (red iz izveštaja u `CsvCell[][]`), `test/reports-csv.e2e-spec.ts`

**Interfaces:**
- Consumes: Zadaci 1 i 5.
- Produces:
  ```ts
  export function occupancyCsv(r: OccupancyReport): string;
  export function revenueCsv(r: RevenueReport): string;
  export function touristTaxCsv(r: TouristTaxReport): string;
  export function dailyCsv(rows: DailyRow[]): string;
  ```
- Isti metodi kontrolera kao u Zadatku 5; `format=csv` vraća `res.type('text/csv; charset=utf-8')` sa zaglavljima iz O7. Ime fajla: `izvestaj-<popunjenost|prihod|taksa|dani>-<from>_<to>.csv`, datumi su već proverena `YYYY-MM-DD`.
- Kolone:
  - Popunjenost, deo 1 (dani): `Dan;Jedinica u prodaji;Van prodaje;Preko kanala;Prodato;Raspoloživo;Popunjenost %;Samo naše %`.
  - Popunjenost, deo 2 (jedinice, odvojeno praznim redom): `Jedinica;Tip;Prodato;Van prodaje;Preko kanala;Raspoloživo;Popunjenost %`.
  - Prihod, deo 1 (periodi): `Period;Kompletan;Smeštaj bruto;Smeštaj PDV;Smeštaj osnovica;Ostalo bruto;Ostalo PDV;Ostalo osnovica;Ukupno bruto;Ukupno PDV;Ukupno osnovica`.
  - Prihod, deo 2 (jedinice): `Jedinica;Smeštaj bruto;Smeštaj osnovica;Ostalo bruto;Ostalo osnovica;Ukupno bruto;Ukupno osnovica`.
  - Taksa: `Period;Noći odraslih;Noći dece;Zaduženo`.
  - Dani: `Dan;Način;Dolasci;Odlasci;U objektu;Nisu došli;Smeštaj`, pa po jedna kolona za svaku vrstu zaduženja i način plaćanja koji postoji u opsegu (zaglavlje je unija ključeva, redovi bez ključa imaju 0,00).

- [ ] **Korak 1: Testovi** (`reports-csv.e2e-spec.ts`):
  - Format:
    - `popunjenost CSV počinje BOM-om, zaglavlje je tačno kao u planu, redovi se završavaju CRLF, Content-Type je text/csv; charset=utf-8`
    - `prihod CSV: 1_666_666 smeštaja bez PDV-a je 16666,66 i 2_110_000 ukupno bruto je 21100,00` (decimalni zarez, bez zaokruživanja kroz float)
    - `CSV nosi Cache-Control no-store, X-Content-Type-Options nosniff i Content-Disposition attachment sa imenom fajla koje sadrži samo cifre i crtice datuma`
  - Zaštita:
    - `jedinica sa imenom =HYPERLINK("http://x","y") izlazi kao '=HYPERLINK(""http://x"",""y"")' u ćeliji pod navodnicima` (pada bez prefiksa)
    - `imena +cmd|' /C calc'!A0, -2+3, @SUM(1) i tab pa =1 dobijaju prefiks u popunjenosti i prihodu`
    - `ime sa tačkom-zarezom, navodnikom i novim redom ostaje jedna ćelija u jednom redu`
    - `negativan iznos (ispravka) izlazi kao -1100,00 bez prefiksa`
    - `ime tipa je zaštićeno isto kao ime jedinice`
  - Pristup (iste provere kao u Zadatku 5, sada sa `format=csv`):
    - `receptionist: revenue CSV je 403 forbidden_role, occupancy CSV 200`
    - `bez hotel.folio: revenue CSV je 403 module_not_licensed`
    - `istekla licenca: revenue CSV 403 safe_mode_blocked, daily CSV 200`
    - `neprijavljen: 401`
    - `format=xlsx je 422 validation_failed`
    - `CSV dobija iste brojke kao JSON za isti opseg` (parsira se CSV i poredi sa JSON-om iz Zadatka 5)
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: `csv.ts` ne dodaje prefiks; CSV grana zaobilazi `@Roles` (poseban metod bez dekoratora).

**Commit:** `Add CSV export to reports with formula-injection guard`

---

### Task 7: Web: stranica „Izveštaji“

**Fajlovi:**
- Create: `apps/hotel-web/src/app/izvestaji/page.tsx` + `layout.tsx` (sa `AppShell`), `src/components/report-filters.tsx`, `occupancy-report.tsx`, `revenue-report.tsx`, `tourist-tax-report.tsx`, `src/lib/reports.ts` (tipovi odgovora i `downloadCsv`), odgovarajući `*.test.tsx`
- Modify: `src/components/nav-links.tsx` (stavka „Izveštaji“), `src/lib/messages.ts`

**Interfaces:**
- Produces:
  - `export function reportsVisible(role: UserRole | null, modules: { has(key: string): boolean }): { occupancy: boolean; revenue: boolean; tax: boolean }`: `occupancy` za `owner|manager|receptionist` sa `hotel.core`; `revenue` i `tax` za `owner|manager` sa `hotel.folio`.
  - `export async function downloadCsv(path: string, filename: string): Promise<void>`: `fetch` kroz isti `/api` put, pa `Blob` i privremeni `<a download>`; greška se vraća kao `ApiError` (poruka kroz `messageFor`), nikad prazan fajl.
- Stranica: izbor opsega (podrazumevano tekući mesec do otvorenog dana, najviše 366 dana), tri kartice (Popunjenost, Prihod, Noćenja i taksa), dugme „Preuzmi CSV“ uz svaku, jasna oznaka „Prihod je prikazan do dana … (dan koji nije zatvoren nije u zbiru ADR i RevPAR)“, oznaka „bez PDV-a“ i „sa PDV-om“ kao dve kolone, napomena „Boravišna taksa: do 1c ne knjiži se automatski; prikazano je ono što je ručno uneto“.
- Meni: „Izveštaji“ vidi onaj ko vidi bar jedan izveštaj; do poznate uloge stavka se ne prikazuje (zbog prihoda), a API i dalje odbija šta mora.

- [ ] **Korak 1: Testovi (Vitest):**
  - `receptionist vidi samo karticu Popunjenost, bez kartica Prihod i Noćenja`
  - `housekeeping nema stavku Izveštaji u meniju`
  - `bez hotel.folio nema kartica Prihod i Noćenja`
  - `iznosi su u RSD sa PDV-om i bez PDV-a: 2110000 minor se prikazuje kao 21.100,00 i 1766666 kao 17.666,66`
  - `procenat 6364 bp se prikazuje kao 63,64 %, null kao crtica`
  - `dan koji nije zatvoren nosi napomenu i period complete false se označava`
  - `403 safe_mode_blocked prikazuje poruku iz messages.ts, ne prazan ekran`
  - `Preuzmi CSV zove downloadCsv sa istim from, to i granularity kao prikaz`
  - `downloadCsv pri 403 ne pravi fajl i prikazuje poruku`
  - `opseg duži od 366 dana: dugme je isključeno i piše zašto`
  - `Back to top` postoji na stranici (kroz `AppShell`)
  - `stranica se računa na 375 px: tabele su u kontejneru sa horizontalnim klizanjem` (klasa/atribut, ne piksel-test)
- [ ] **Korak 2:** implementacija; tabele sa `<caption>` i `scope` na zaglavljima; brojevi desno poravnati sa tabularnim ciframa; bez boja kao jedinog nosioca značenja.
- [ ] **Korak 3:** commit, push, CI zelen.

**Commit:** `Add reports page with occupancy, revenue and tourist tax tables and CSV download`

---

### Task 8: Dokumentacija i završna provera

**Fajlovi:**
- Modify: `CLAUDE.md` (kratak pasus „Izveštaji“ ispod „Faza 2 — operativa“: rute, uloge, da nema novog modula, da je taksa nula do 1c), `docs/contracts/admin-panel.md` (jedan red: izveštaji koriste `hotel.core` i `hotel.folio`; moguć poseban `hotel.reports` je odluka vlasnika)
- Create: `docs/reports/<datum>-izvestaji-izvestaj.md` (kratak izveštaj o radu, po obrascu ranijih u `docs/reports/`)

- [ ] **Korak 1:** pasus i red u ugovoru, bez imena osoba, adresa NAS-a, putanja ni tajni (repo je javan).
- [ ] **Korak 2:** pun CI na grani; `pnpm typecheck` i `licensed-routes` zeleni.
- [ ] **Korak 3:** na stagingu, uz vlasnika, jedan pregled: popunjenost za tekući mesec poredi se sa kalendarom, prihod sa zatvorenim danima na `/poslovni-dan`. Ništa se ne zatvara radi provere.
- [ ] **Korak 4:** commit, push, CI zelen.

**Commit:** `Document reports and record the work`

---

## Review Focus

1. Zbir po opsegu je zbir brojilaca i imenilaca, nikad prosek dnevnih procenata (Zadatak 2).
2. Linija ispravke ulazi uz vrstu, stopu i izvor originala, na svoj poslovni datum (Zadatak 3).
3. Nijedan upit nema spoj bez `property_id` na obe strane (Zadatak 5, test sa drugim objektom).
4. `@Roles` i `@LicensedAction` su na svakom metodu, a CSV nema posebnu rutu (Zadaci 5 i 6).
5. Ime jedinice sa `=`, `+`, `-`, `@` ili tabom ne postaje formula (Zadatak 6).
6. Otvoreni dan ne ulazi u ADR i RevPAR, a taksa nije prihod (Zadatak 3).

## Pokrivenost spec-a i svesno izostavljeno

Pokriveno: popunjenost, prihod po jedinici i periodu (sa i bez PDV-a), broj noćenja, boravišna taksa kao ono što je knjiženo i broj noćenja po osobi, izvoz u CSV, CSV zatvorenih dana.
Izostavljeno: nov dnevni izveštaj (postoji `AuditReport`); PDF; zakazani i mejlovani izveštaji; izveštaji po kanalu, izvoru rezervacije i firmi; uplate i potraživanja (postoje u dnevnom izveštaju po načinu plaćanja); izveštaj za vlasnike apartmana (`hotel.owners`, van V1); zakonska prijava i obračun takse (1c, `hotel.eturista`); poređenje sa istim periodom prošle godine; keširanje.

## Šta nije provereno

- Zadaci 1–4 su izvršeni u CI-ju (PR #32, zeleno na `022e3df`); Zadaci 5–8 nisu pokrenuti: nema `pnpm`, Docker-a ni CI-ja u ovoj sesiji. SQL iz opisa upita je napisan čitanjem migracija `0005`, `0007`, `0009`, `0010`, `0017`, `0031`, nije izvršen; nazivi kolona i spojevi mogu tražiti ispravku.
- Očekivane brojke u tabelama su izračunate rukom iz fikture. Treba ih potvrditi prvim pokretanjem, i ako se razlikuju, prvo proveriti fikturu, ne brojku.
- Nije proverena stvarna mogućnost pravljenja bloka sa razlogom `channel` kroz postojeće servise u testu (`UnitBlocksService`, `IcalFeedsService`); pomoćnik `blockChannelNights` je pretpostavka.
- Nije proveren oblik `reset({ modules })` i `shiftLicence` za sve slučajeve licence u Zadatku 5; uzeti su iz `test/front-desk.ts` i ranijih planova.
- Nije proveren `@platform/licensing` resolver za akcije koje nisu u manifestu: pretpostavka je da modul odlučuje, a akcija samo o sigurnom režimu (kao `hk.view`, `ical.view`).
- Nije proverena `vatOf` zaokružena vrednost za negativne grupe (ispravke koje daju negativan zbir); test u Zadatku 3 to pokriva tek kad se izvrši.
- Nije izmerena brzina na stvarnom obimu (godine podataka, desetine jedinica). Test planera pokazuje da indeks postoji, ne da je brz.
- Nije proveren izgled stranice ni čitljivost CSV-a u Excelu sa srpskim regionalnim podešavanjem (`;`, decimalni zarez, BOM).
- Nije proveren pravni sadržaj: da li boravišna taksa ulazi u osnovicu PDV-a, kako se prikazuje na računu i šta je osnova obračuna po opštini (otvoreno pitanje 7 u spec-u, knjigovođa).

## Otvorena pitanja za vlasnika

1. Da li popunjenost računa noći prodate preko kanala (`occupancyBp`) kao zauzete? Plan prikazuje oba broja (O2).
2. Da li je `owner_use` van prodaje (plan: jeste) ili zauzeta noć?
3. Da li prihod vide samo `owner` i `manager` (plan: da), a recepcija samo popunjenost?
4. Da li izveštaji treba da rade u sigurnom režimu posle isteka licence (plan: ne, osim CSV zatvorenih dana)?
5. Poseban modul `hotel.reports` u paketima ili ostaju `hotel.core` i `hotel.folio`?
