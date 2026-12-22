# Izveštaji: API, CSV i stranica (zadaci 5–8)

Grana `phase-reports-api` (od `phase-reports-core`, sa ispravkama jezgra posle pregleda), plan
`docs/superpowers/plans/2026-12-23-izvestaji.md`. Jezgro (zadaci 1–4) je netaknuto.

## Šta je urađeno

| Zadatak | Fajlovi | Šta radi |
|---|---|---|
| 5 | `src/reports/reports.service.ts`, `reports.controller.ts`, `reports.module.ts`, `src/licensing/safe-mode.ts`, `test/reports.e2e-spec.ts` | `GET /reports/occupancy`, `/revenue`, `/tourist-tax`, `/daily`; čitanje u jednoj `repeatable read`, `read only` transakciji sa rokom od 15 s; uloge i licenca po metodi |
| 6 | `src/reports/report-csv.ts`, `test/reports-csv.e2e-spec.ts` | `format=csv` na istim metodama (bez posebne rute), `Content-Disposition: attachment`, `no-store`, `nosniff` |
| 7 | `apps/hotel-web/src/app/izvestaji/*`, `components/*-report.tsx`, `lib/reports.ts`, `ReportsMenu` | stranica „Izveštaji“ sa tri kartice, opsegom, grupisanjem i preuzimanjem CSV-a |
| 8 | `CLAUDE.md`, `docs/contracts/admin-panel.md`, ovaj izveštaj | dokumentacija |

## Uloge i licenca

- Popunjenost, noćenja i dnevni izveštaj: `owner`, `manager`, `receptionist`. Prihod: `owner`, `manager`. `housekeeping`: ništa.
- Iznose (`*Minor`) vide samo `owner` i `manager`. Servis prima `includeAmounts` i za recepciju ne šalje upit nad
  `folio_line` (test broji naredbe kroz omotač transakcije, sa pozitivnom kontrolom). Za recepciju ključ ne postoji u JSON-u
  (nije 0 ni null), a kolone nema u CSV-u.
- Akcije: `report.occupancy` (`hotel.core`), `report.revenue`, `report.tax` (`hotel.folio`); dnevni izveštaj koristi postojeću
  `business_day.view`. Sve su u `SAFE_MODE_ALLOWED` (odluka vlasnika: pregled i CSV rade posle isteka licence), modul se i dalje
  proverava, pa bez `hotel.folio` ostaje 403 `module_not_licensed`. Modul `hotel.reports` ne postoji.
- Stranica prikazuje traku „Licenca je istekla: izveštaji su samo za pregled.“ kad je licenca u sigurnom režimu.

## Posle ispravki jezgra (PR #32)

Povučeno i prilagođeno: `ownerUse` i `ownerUseNights` (kolone „Vlasnik koristi“ u stranici i CSV-u), `expected` i `expectedNights`
(„Najavljeno“, van prodaje i procenata), `touristTaxCharged` i `chargedMinor` (kolona „Zaduženo“, ne „Naplaćeno“), nova fikstura
(9 raspoloživih noći za 11-02..11-05). RevPAR u testu je 416 667 (1 666 666 / 4, polovina naviše). ADR i RevPAR isključuju
no-show naknadu i otvoren dan; dva testa to proveravaju linijama ubačenim SQL-om (naknada 400 000 sa izvorom `no_show`,
smeštaj 500 000 na otvorenom danu): ako se ijedan uslov izbaci iz servisa, ADR se pomera i test pada.

## Odstupanja od plana

- Parsiranje `format` je u zadatku 6, ne u 5 (kontroler dobija `@Res({ passthrough: true })` tek sa CSV-om).
- `dailyCsv(rows, amounts)` prima izričit znak za iznose; `touristTaxCsv` prepoznaje iznose po `totals.chargedMinor`.
- Prihod u CSV-u ima red „Ukupno“, a ADR i RevPAR nisu u CSV-u.
- Mutacioni commitovi iz „Korak 3“ plana nisu pravljeni; mutacije su razmatrane čitanjem koda.
- Dnevni izveštaj za recepciju nema `roomRevenueMinor`, `chargesByKindMinor` ni `paymentsByMethodMinor` (odluka vlasnika).

## Šta nije pokrenuto

Ništa. Na računaru nema `pnpm`, Dockera ni baze: nisu pokrenuti `jest`, `vitest`, `typecheck`, build ni SQL. Prva provera je CI.

## Rizici pri prvom pokretanju

- Ručno izračunate brojke u `reports.e2e-spec.ts` i `reports-csv.e2e-spec.ts` (popunjenost po danima, RevPAR 416 667, PDV 333 333
  za no-show naknadu) nikad nisu izvršene.
- Omotač `Proxy` nad transakcijom u testu „servis ne šalje upit nad `folio_line`“ može da traži drugačije tipove u `typecheck`-u.
- SQL linije u testu ADR-a moraju da prođu `CHECK` (`night` obavezan za smeštaj) i okidače; datum noći `2026-10-30` je izabran da
  ne dira jedinstveni indeks `(folio_id, night)`.
- Prvi crveni test posle spajanja je verovatno fikstura ili brojke u tabelama, ne servis.
- U Vitest-u `Blob` iz `fetch` odgovora i `Blob` iz jsdom-a su različite klase; test preuzimanja proverava `size`, ne `instanceof`.
