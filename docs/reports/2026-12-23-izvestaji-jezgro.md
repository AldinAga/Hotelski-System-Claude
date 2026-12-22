# Izveštaji, jezgro (zadaci 1–4): izveštaj o radu

Grana `phase-reports-core` (od `master`), plan `docs/superpowers/plans/2026-12-23-izvestaji.md`. Rađeni su samo zadaci 1–4: pomoćne funkcije i SQL upiti sa testovima. Kontroler, CSV ruta, web stranica i dokumentacija (zadaci 5–8) nisu dirani.

## Šta je urađeno

| Zadatak | Fajlovi | Šta radi |
|---|---|---|
| 1 | `src/reports/report-range.ts`, `report-math.ts`, `csv.ts` (+ `*.spec.ts`) | opseg najviše 366 dana, `ratioBp`, `perUnitMinor`, `safeMinor`, CSV sa BOM-om, `;`, CRLF i zaštitom od formula |
| 2 | `src/reports/occupancy.queries.ts`, `test/reports-fixture.ts`, `test/reports-occupancy.e2e-spec.ts` | `occupancyDays`, `occupancyByUnit`, `sumOccupancy`; `owner_use` je van raspoloživih, noć kanala je zauzeta |
| 3 | `src/reports/revenue.queries.ts`, `test/reports-revenue.e2e-spec.ts` | `revenueRows` (ispravka uz vrstu, stopu i izvor originala), `splitRow` preko `vatOf`, `otherChargesRows` |
| 4 | `src/reports/tax.queries.ts`, `test/reports-tax.e2e-spec.ts` | `personNights`, `touristTaxCollected` (nula za dan bez linije) |

Zajednička fikstura (`test/reports-fixture.ts`) pravi stanje iz plana kroz API i `UnitBlocksService` (blok sa razlogom `channel`), a `withForeignProperty` umeće drugi objekat sa jedinicom, boravkom, folijom, linijama, redovima knjige i blokom, pa ih uklanja i vraća indeks `property_singleton` (kao u `gallery.e2e-spec.ts`).

## Odstupanja od plana

- Brojke iz plana su ručno proverene (popunjenost, PDV, ADR, RevPAR, noćenja); sve se slažu, plan nije menjan.
- Jedinice iz `fd.pricedType('A', 2)` zovu se `A-1` i `A-2` (ne `A1`, `A2`); `B1` je jedinica bez tipa.
- `touristTaxCollected` i `personNights` vraćaju po jedan red za svaki dan opsega (nule gde nema podataka), da test „nula za svaki dan“ ne zavisi od servisa.
- `revenueRowsSql` je izvezen posebno da bi test mogao da radi `EXPLAIN` nad tačno istim upitom.
- Stopa ispravke dolazi sa originala (`CASE WHEN o.id IS NULL …`), ne sa linije ispravke.
- Test „deaktivirana jedinica sa istorijom“ gasi jedinicu SQL-om (API to odbija dok blok traje).
- Test „rani odlazak ne ulazi u sold“ iz zadatka 2 nije napisan (otkaz i no-show jesu); odjava ide kroz tok plaćanja koji ovde nije potreban.
- Pored plana dodati su testovi: odjavljen boravak se broji, ispravka takse sa kasnijim datumom, linija bez stope u bazi.

## Šta nije pokrenuto

Ništa. Na računaru nema `pnpm`, Dockera ni baze: ni testovi, ni `typecheck`, ni SQL nisu izvršeni; prva provera je CI. Mutacioni commitovi iz „Korak 3“ nisu rađeni.

## Rizici pri prvom pokretanju

- `vatOf` za 3 minor pri 2000 bp očekuje 1 (polovina naviše); ako `@platform/money` zaokružuje drugačije, pada samo taj uzorak.
- `EXPLAIN` sa `enable_seqscan = off` očekuje `folio_line_business_date_idx`; planer može da krene od `folio_line_folio_idx`.
- Fikstura očekuje da zatvaranje dana i storno linije zatvorenog dana prolaze kao u ranijim specovima.
