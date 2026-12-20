# Licenca i moduli, nastavak (lic1b)

Grana `phase-lic1b` iz `origin/master` (c7102b6, posle spajanja PR #7). Testovi su napisani, ali nisu pokrenuti ni
mutaciono provereni: na računaru nema `pnpm install` ni Dockera, pa ih izvršava CI posle push-a.

## Deo C: plaćanje na račun firme u sigurnom režimu

**Problem.** `LicenceService.isModuleEnabled` vraća `false` za svako `EXPIRED`. `FolioService.pay` je njime
proveravao `hotel.b2b` za `company_account`. Zato je u sigurnom režimu plaćanje na račun firme bilo 403
`module_not_licensed`, iako je `folio.pay` u `SAFE_MODE_ALLOWED`, a modul je u licenci.

**Ispravka.** Uveli smo `LicenceService.licenceIncludes(key)`: licenca u radu (`VALID`, `GRACE` ili `EXPIRED`) navodi
modul. Pitanje šta istekla licenca dozvoljava ostaje na `LicenceGuard`-u (`SAFE_MODE_ALLOWED`, `hard_lock`).
`licenceIncludes` dodaje samo proveru modula, unutar rute koju je guard već pustio. Koristi ga samo
`folio.service.ts` za `company_account`.

`isModuleEnabled` se ne menja, a ni ostali njegovi pozivi: zadatak domaćinstva pri odjavi, iCal događaji u kalendaru,
iCal blokade, vezivanje firme za rezervaciju. Zato se ne otvara nijedan novi put:

- pod `hard_lock` guard odbija `folio.pay` pre servisa;
- bez `hotel.b2b` u licenci odgovor je i dalje 403 `module_not_licensed` (postojeći test u `companies.e2e-spec.ts`,
  „without hotel.b2b");
- kod `INVALID` i neaktivirane instalacije odgovor je `false`.

**Testovi.**
- `companies.e2e-spec.ts`: u sigurnom režimu plaćanje na račun firme daje 201, a odjava prolazi. Nova rezervacija
  je 403 `safe_mode_blocked` i ništa se ne upisuje. Pod `hard_lock` isto plaćanje je 403 `expired_hard_lock` i
  nema uplate.
- Recepcija nudi „Na račun firme" kad rezervacija ima firmu, bez obzira na stanje licence
  (`folio-view.tsx:213, 842`). Ispravka je zato dostupna sa ekrana.

**Ostali pozivi `isModuleEnabled` u sigurnom režimu (odluka za orkestratora, ne menjamo ih):**
- `cleaners.service.ts:261` (`requireModule`): stiže se samo preko `cleaner.manage` i `cleaner.task`. Te akcije
  nisu u `SAFE_MODE_ALLOWED`, pa ih guard odbija pre servisa. Razlike nema.
- `calendar.service.ts:196`: `calendar.view` je dozvoljen u sigurnom režimu, ali iCal događaji (`hotel.channels`)
  tada nestaju iz kalendara.
- `housekeeping.service.ts:88`: odjava u sigurnom režimu ne pravi zadatak čišćenja.
- `unit-blocks.service.ts:188`, `units.service.ts:388`: iCal blokade se u sigurnom režimu ponašaju kao ručne. Rute
  koje ih menjaju ionako su blokirane.
- `licence.service.spec.ts`: posle isteka `isModuleEnabled` vraća `false`, `licenceIncludes` vraća `true` za
  modul iz licence i `false` za modul van nje. Kod `INVALID` vraća `false`.

## Deo B: jači testovi iz pregleda #7

1. **`@Unlicensed` (hotel-api, `test/licensed-routes.e2e-spec.ts`).** Ranije su bila zaključana samo imena
   kontrolera i donja granica. Sada je zaključan tačan spisak od deset ruta, metod i putanja, plus sonda. Nova
   otvorena ruta pada i kad je dodata u `AuthController`, `SetupController`, `LicenceController` ili
   `HealthController`. Sonda je pozitivna kontrola: `@Unlicensed` na metodi pobeđuje `@LicensedAction` na klasi, a
   njena licencirana sestra nije na spisku.
2. **Kapije huba (`apps/hotel-hub/test/licensed-routes.e2e-spec.ts`).** Tabela `GATES` i dalje traži da svaka
   Express ruta bude razvrstana. Dodali smo `PROBES`: za svaku od devet ruta čija kapija navodi modul šaljemo pravi
   zahtev za dva tenanta. Oba dobijaju `settings.public`, poziv za portal, link za plaćanje i sliku preko pravih
   poruka. Tenant L ima četiri dodatka huba, a U samo `hotel.core`. Za L je tačan odgovor iza provere zaključan po
   ruti (200, 422 `validation_failed` ili 503 `payments_unavailable`), a U mora da dobije odbijanje. To je 403 `module_not_licensed` za javni API, 404 za plaćanje, portal i slike, i
   `available: false` za `resolve`. Ako se ukloni `@TenantModule` ili provera u servisu, odgovor za U izgleda kao za
   L i test pada. Poseban test traži da svaka ruta sa „module hotel." u `GATES` ima sondu, i obrnuto.
3. **Slike i istek (`apps/hotel-hub/test/sites.e2e-spec.ts`).**
   - Za odgovor `expired` iz Admin Panela slika daje 404.
   - Kad Admin Panel ne odgovara, slika se i dalje služi na osnovu poslednjeg odgovora, ali najviše 24 h. Posle
     toga je 404.

## Šta hub radi kad licenca istekne ili Admin Panel ne odgovara

Potvrđeno iz `apps/hotel-hub/src/licensing/tenant-licence.service.ts`:

- `expired` i `suspended` se računaju kao `suspended`, bez modula (red 96-99). Sve kapije zahtevaju
  `status === 'active'`. Zato su javni API (403), plaćanje, portal i slike (404) zatvoreni, a sajt je
  „privremeno nedostupan".
- Ako Admin Panel ne odgovara (pad, istek roka, ne-200, `error`), ostaje poslednji pravi odgovor dok od njega ne
  prođe `LICENCE_STALE_MS` = 24 h (red 84-86, 114-116). Posle toga je tenant `none` i sve je zatvoreno. Neuspeli
  pokušaj se kešira 5 min (`LICENCE_CACHE_MS`), pa pad Admin Panela košta jedan zahtev po tenantu na 5 min.
- 401 ili 403 (Admin Panel odbija token huba) se drži isto 24 h. Loguje se kao greška i prikazuje na `/health`.
- Tenant bez ijednog odgovora od starta procesa odmah je `none` ako Admin Panel ne odgovara.

Posledica za vlasnika: kad Admin Panel ne radi duže od 24 h, svi sajtovi, booking, portal i plaćanja na hubu se
zatvaraju, i kod tenanata sa važećom licencom. To je izbor „zatvoreno kad se ne zna". Ako to nije poželjno, rok
treba produžiti ili uvesti potpisani odgovor, što je posebna odluka.

## Ostalo

- Od Admin Panela se ništa ne traži.
- Ostaje otvoreno iz prvog izveštaja, provereno i na ovoj bazi: `licence-banner.tsx` za svako `EXPIRED` prikazuje
  tekst sigurnog režima, i pod `hard_lock` (lic3).
