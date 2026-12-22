# Izveštaji, jezgro (zadaci 1–4): izveštaj o radu

Grana `phase-reports-core` (od `master`), plan `docs/superpowers/plans/2026-12-23-izvestaji.md`. Rađeni su samo zadaci 1–4: pomoćne funkcije i SQL upiti sa testovima. Kontroler, CSV ruta, web stranica i dokumentacija (zadaci 5–8) nisu dirani.

## Šta je urađeno

| Zadatak | Fajlovi | Šta radi |
|---|---|---|
| 1 | `src/reports/report-range.ts`, `report-math.ts`, `csv.ts` (+ `*.spec.ts`) | opseg najviše 366 dana, `ratioBp`, `perUnitMinor`, `safeMinor`, CSV sa BOM-om, `;`, CRLF i zaštitom od formula |
| 2 | `src/reports/occupancy.queries.ts`, `test/reports-fixture.ts`, `test/reports-occupancy.e2e-spec.ts` | `occupancyDays`, `occupancyByUnit`, `sumOccupancy`; `owner_use` i `expected` su zasebne stavke, noć kanala je zauzeta |
| 3 | `src/reports/revenue.queries.ts`, `test/reports-revenue.e2e-spec.ts` | `revenueRows` (ispravka uz vrstu, stopu i izvor originala), `splitRow` preko `vatOf`, `otherChargesRows` |
| 4 | `src/reports/tax.queries.ts`, `test/reports-tax.e2e-spec.ts` | `personNights`, `touristTaxCharged` (nula za dan bez linije) |

Zajednička fikstura (`test/reports-fixture.ts`) pravi stanje iz plana kroz API i `UnitBlocksService` (blok sa razlogom `channel`), a `withForeignProperty` umeće drugi objekat sa jedinicom, boravkom, folijom, linijama, redovima knjige i blokom, pa ih uklanja i vraća indeks `property_singleton` (kao u `gallery.e2e-spec.ts`).

## Odluke posle pregleda (PR #32)

**Blokovi.** `outOfService` je samo `maintenance` i `other`; `owner_use` je polje `ownerUse` (po danu) i `ownerUseNights` (po jedinici); `channel` ostaje zasebno. `available = total − outOfService − ownerUse`, kanal ga ne smanjuje. Fikstura dobija blokove `owner_use` (A-2, 11-02) i `other` (B1, 11-04) pored `maintenance` (A-2, 11-03) i `channel` (B1, 11-02..11-03), pa test pada ako se razlozi opet spoje u jedan uslov (`<> 'channel'`) ili ako se `other` izostavi.

**Najava nije prodaja.** Boravak u statusu `expected` ne ulazi u `sold` ni u popunjenost; prikazuje se kao `expected` (po danu) i `expectedNights` (po jedinici). Dnevni upit uzima iz `inventory_day.sold` sve žive boravke i oduzima najavljene noći iz `stay`; upit po jedinici broji `in_house` i `checked_out` kao prodato, a `expected` posebno. Red „Bez jedinice“ sada nosi najavljene noći (prodatih nema dok boravak nema jedinicu i nije stigao). `personNights` je to već radio (samo `in_house` i `checked_out`), pa je ujednačen bez izmene koda.

**Raspoložive noći.** Dnevni `available` polazi od `inventory_day.total` (stanje tog dana). `availableNights` po jedinici se NE čita iz `inventory_day`: to je `(to − from) − outOfService − ownerUse` za jedinice koje su aktivne SADA (0 za neaktivnu). Zato je zbir po jedinicama jednak zbiru po danima samo dok se broj aktivnih jedinica u opsegu ne menja (test za novembar: 87 = 90 − 3; naslov testa to sada kaže). Kad se jedinica doda ili deaktivira usred opsega, brojke se razlaze: test „jedinica deaktivirana usred opsega“ fiksira da je za 11-02..11-06 po danu 9, a po jedinici 4 + 0 + 3 = 7. Pravi razlog je što u šemi nema istorije aktivacije jedinice (kad je jedinica postala aktivna ili neaktivna), pa se prošli dan ne može izgraditi po jedinici; razlika je zato dokumentovana, ne uklonjena (test sada proverava i da se zbir po jedinicama razlikuje od zbira po danima): servis (zadatak 5) ne sme da prikaže oba zbira kao usaglašena, nego jedan izvor po prikazu (zbir po danima za ukupnu popunjenost, red po jedinici samo uz napomenu da je to sadašnje stanje jedinice).

**PDV.** `splitRow` računa PDV jednom po grupi (dan, jedinica, vrsta, stopa, no-show) funkcijom `vatOf`. Izdati dokument zaokružuje jednom po stopi na zbiru svih svojih linija, pa zbir PDV-a izveštaja i zbir izdatih dokumenata mogu da se razlikuju do 1 minor po grupi (test „izveštaj sabira PDV po grupi“ to beleži: dve grupe po 3 minor pri 2000 bp daju 1 + 1, dokument sa obe linije daje 1). Dokument se ne može rekonstruisati iz `folio_line` bez veze linija–dokument, pa je razlika dokumentovana, a ne uklonjena.

Pitanje za računovođu: da li je u izveštaju prihvatljivo da PDV po stopi odstupa od knjige izdatih računa za nekoliko para, ili izveštaj mora da se vuče iz PDV-a upisanog u izdatom dokumentu (tada izvor prihoda postaje dokument, a ne linija).

**Storno.** `@platform/money` (`Math.round`, verzija 0.2.1) zaokružuje polovinu naviše: 3 minor pri 2000 bp daje PDV 1 i osnovicu 2, ali −3 daje PDV −0 (i osnovicu −3). Ispravka na kasniji dan je zasebna grupa, pa je original ostavljao 1 minor PDV-a. `splitRow` sada deli negativnu grupu kao ogledalo apsolutne vrednosti (−3 daje PDV −1, osnovicu −2), pa original i storno daju zbir 0. Nije proveravano kako izdati dokument beleži storno, pa poklapanje iz prethodne tačke za storno nije potvrđeno. Test: „storno neparnog iznosa“.

**Preimenovanje.** `touristTaxCollected` je `touristTaxCharged`, `collectedMinor` je `chargedMinor`: linija `tourist_tax` je zaduženje, naplata je uplata. Plan u `docs/superpowers/plans/2026-12-23-izvestaji.md` je usklađen: novo ime, nove brojke popunjenosti i RevPAR-a, blokovi `owner_use` i `other`, polje `expected`.

## Pooštreni testovi

- `occupancyByUnit` sa periodima koji seku boravak i blokove sa oba kraja (jedna noć u sredini, početak pre svega, početak tamo gde blokovi završavaju).
- Gornja i donja granica prihoda: linija na `from` ulazi, na `to` ne ulazi, dan pre `from` ne ulazi.
- Ispravljena no-show naknada: ispravka (izvor `reversal`, bez stope) nosi `noShow` i stopu originala; pada ako se uzme `l.source_type` ili `l.vat_rate_bp` umesto vrednosti sa originala.
- Odjavljen boravak (`checked_out`) se broji kao prodat po danima i po jedinici; pada ako se status izbaci iz upita.
- `EXPLAIN` traži čvor indeksa `folio_line_business_date_idx`, a odmah posle njega `Index Cond` sa `property_id` i oba kraja opsega.
- Stranac sa najavljenim boravkom ne utiče na naše `expected`.
- Stranac ima i najavljen boravak BEZ jedinice (tuđi tip, 11-02..11-04): jedini red koji kroz CTE `nights` stiže u granu „Bez jedinice“. Test traži da naš red „Bez jedinice“ ostane jedan, sa našim tipom i 2 najavljene noći; ako se `s.property_id` obriše iz `nights`, pada.
- `expectedNights` jedinice sa dodeljenom jedinicom: S1 vraćen u `expected` daje na A-1 `soldNights 0` i `expectedNights 3`.
- Zbir po jedinicama i po danima za sva tri „sečena“ perioda, za svih šest veličina (prodato, najavljeno, kanal, van prodaje, vlasnik, raspoloživo).
- Prihod bez no-show naknade: ADR sa naknadom je tačno `1_111_111` (3_333_332 / 3), ne samo „različit od 833_333“.
- BOM u `csv.ts` i `csv.spec.ts` je sada `\uFEFF` (u izvoru je bio nevidljiv znak); nijedan fajl ovog PR-a ne počinje BOM-om.

## Ostaje za servis (zadatak 5)

- ADR i RevPAR moraju da isključe no-show naknadu (`noShow: true`) iz brojioca i da ne računaju još neknjižen, otvoren poslovni dan; upiti vraćaju oznaku i opseg, odluka o opsegu je u servisu.
- `touristTaxCharged` je zaduženje: izveštaj ne sme da ga prikaže kao naplaćeno.

## Poznata ograničenja

- PDV u izveštaju se razlikuje do 1 minor po grupi od zbira izdatih dokumenata (prihvaćeno dok hotelski fiskalni dokumenti ne postoje). Uslov: kad dokumenti postanu izvor podataka, izveštaj PDV-a se računa po dokumentu, ne po grupi. Storno neparnog iznosa (npr. −3 minor pri 20%) čeka odgovor računovođe (pitanje 11). Zaokruživanje „od nule" za negativne iznose je potvrđeno u `@platform/money` 0.3.0 (−3 minor pri 20% daje PDV −1 i poništava PDV originala); razlika do 1 minor po grupi time se ne menja, jer potiče od grupisanja, ne od zaokruživanja.

- Prihod po jedinici ide po trenutnoj jedinici boravka (`stay.unit_id`): posle selidbe cela istorija boravka prelazi na novu jedinicu. Istorija selidbi se ne čuva (u šemi nema tabele), pa se ne može ispraviti u upitu.
- Fikstura je proširena blokovima (`owner_use`, `other`): ko je pozove iz zadataka 5–8, dobija 9 raspoloživih noći za opseg `[11-02, 11-06)` (četiri dana), a ne 11; za `[11-02, 11-05)` je 6.

## Odstupanja od plana

- Brojke iz plana za popunjenost su prepravljene za nove blokove i za pravilo o najavi; brojke za PDV, ADR i noćenja su i dalje ručno proverene i slažu se, osim RevPAR-a (416 667 umesto 333 333, jer su dve noći van prodaje).
- Jedinice iz `fd.pricedType('A', 2)` zovu se `A-1` i `A-2` (ne `A1`, `A2`); `B1` je jedinica bez tipa.
- `touristTaxCharged` i `personNights` vraćaju po jedan red za svaki dan opsega (nule gde nema podataka), da test „nula za svaki dan“ ne zavisi od servisa.
- `revenueRowsSql` je izvezen posebno da bi test mogao da radi `EXPLAIN` nad tačno istim upitom.
- Stopa i izvor ispravke dolaze sa originala (`CASE WHEN o.id IS NULL …`, `COALESCE(o.source_type, l.source_type)`), ne sa linije ispravke.
- Test „deaktivirana jedinica sa istorijom“ gasi jedinicu SQL-om (API to odbija dok blok traje).
- Test „rani odlazak ne ulazi u sold“ iz zadatka 2 nije napisan; odjava ide kroz tok plaćanja koji ovde nije potreban (odjavljen boravak je pokriven SQL-om).

## Šta nije pokrenuto

Na računaru nema `pnpm`, Dockera ni baze: ni testovi, ni `typecheck`, ni SQL nisu izvršeni lokalno. CI je izvršio kod do `022e3df` i prošao zeleno (PR #32, uključujući drugu rundu pregleda: fikstura sa stranim boravkom bez jedinice, tri testa popunjenosti, tačna vrednost ADR-a sa no-show naknadom, ovaj izveštaj i plan). Mutacije (`reason NOT IN ('channel', 'owner_use')` u `= 'maintenance'`, `l.source_type` umesto `o.source_type`, izbacivanje `checked_out`, `<=` umesto `<` na kraju opsega) su razmatrane čitanjem, ne izvršene.

## Izolacija e2e specova (withForeignProperty)

`withForeignProperty` skida globalni indeks `property_singleton` i umeće drugi objekat, pa bi paralelan spec nad istom bazom video dva objekta. Provereno u konfiguraciji: `apps/hotel-api/jest.config.ts` ima `maxWorkers: 1`, a `pnpm test` ide kroz `turbo run test --concurrency=1`; CI poziva samo `pnpm test`. Jedan Jest proces izvršava specove jedan za drugim nad jednom bazom (`hotel_test_1`, uz `HOTEL_TEST_DB_PREFIX` po CI pokretanju), a testovi unutar fajla idu redom. Nema paralelnog izvršavanja, pa nalaz nije blokirajući. Čak i sa više radnika baza je po radniku (`hotel_test_${JEST_WORKER_ID}`), a jedan radnik izvršava specove redom, pa bi se preklapanje desilo samo kad bi dva radnika delila bazu, što `createTestDb` ne dozvoljava. Ostaje rizik samo ako proces umre usred poziva (`finally` se ne izvrši): indeks `property_singleton` tada nedostaje u toj bazi do njenog ponovnog stvaranja; u CI-ju je baza nova za svako pokretanje.

## `personNights` i polje `expected`

Plan ni izveštaj ne traže `expected` u `personNights`: noćenja po osobi su samo `in_house` i `checked_out`, a test „S2 se ne broji jer je expected“ to već proverava. Polje nije dodato.

## Rizici pri prvom pokretanju

- Brojke u tabeli iz plana (popunjenost i `sold` po danu) su ručno računate za novu fikturu; ako blok `owner_use` na 11-02 ili `other` na 11-04 API odbije (provera zauzetosti), prvi crveni test je fikstura.
- `EXPLAIN` sa `enable_seqscan = off` očekuje `folio_line_business_date_idx` i `Index Cond` odmah ispod čvora; planer može da krene od `folio_line_folio_idx`, a format teksta plana zavisi od verzije Postgresa.
- Fikstura očekuje da zatvaranje dana i storno linije zatvorenog dana prolaze kao u ranijim specovima.
- SQL umetnute ispravke u testovima (`kind 'correction'`, izvor `reversal`) moraju da prođu `CHECK` i okidač samo-dodavanja; prate obrazac iz `reports-tax.e2e-spec.ts`.
