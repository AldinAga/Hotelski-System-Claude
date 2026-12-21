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
   - Kad Admin Panel ne odgovara 48 h, a licenci ostaje još 10 dana, slika se služi i sajt je dostupan. Posle
     `graceUntil` licence slika je 404, a sajt nedostupan (vidi dole).

## Deo D: hub ne zatvara važeće tenante zbog ispada Admin Panela (odluka orkestratora)

**Ranije:** kad Admin Panel ne odgovara, poslednji odgovor je važio najviše 24 h (`LICENCE_STALE_MS`). Posle toga je
svaki tenant bio `none`, i oni sa važećom licencom. Stanje se čuvalo samo u memoriji, pa je restart huba tokom
ispada odmah zatvarao sve tenante.

**Sada** (`apps/hotel-hub/src/licensing/tenant-licence.service.ts`):

- Globalni rok od 24 h je uklonjen. Poslednji `active` odgovor tenanta važi do roka same licence: `graceUntil` iz
  odgovora, a ako ga nema `currentPeriodEnd`. Nikad duže. Admin Panel ta polja već šalje
  (`central-admin.client.ts` ih sada čita kao `holdsUntil`).
- `active` odgovor bez tih datuma važi samo 5 min keša. Isto važi za `none`: zatvoreno kad se ne zna.
- `expired` i `suspended` ostaju zatvoreni, kao i tenant bez ijednog poznatog odgovora.
- Poslednji odgovor se čuva i u novoj tabeli `tenant_licence` (migracija `0008_tenant_licence.sql`). Hub ga čita samo
  kad Admin Panel ne odgovara, pa i restartovan hub tokom ispada zna stanje.
- 401/403 se drži po istom pravilu (rok licence), uz isti `error` log i prikaz na `/health`.
- `GET /health` tokom ispada ostaje 200 i vraća
  `adminPanel: { reachable: false, since, hours, message: "Centralni admin nije dostupan N h." }`. Svaki neuspeli
  pokušaj ostaje `warn` u logu. Prvi pravi odgovor briše upozorenje.

**Poštena napomena o „verifikovanom" stanju:** odgovor `/v1/licenses/check` nije potpisan. Hub mu veruje zato što
stiže od Admin Panela uz `hosted_service` token. Potpisana licenca koju instalacija pošalje pri uparivanju samo
dokazuje ko je tenant; njen `valid_until` je iz vremena uparivanja i hub ga ne čuva. Ako treba pravi potpis po
tenantu, to je nova ruta u Admin Panelu (potpisan odgovor). To je zaseban zadatak i nije urađen.

Admin Panel (`hosted-api.service.ts`, `master`) za svaki `active` šalje oba datuma kao string, pa ne postoji aktivna
pretplata koja bi se zatvorila posle 5 min ispada.

**Ograničenje upozorenja na `/health`:** svaki neuspeli poziv (ne samo pad) pali upozorenje: nepodešen URL ili
token, 429, nečitljiv odgovor za jednog tenanta. Uspešan odgovor za bilo kog tenanta ga gasi. Kod delimičnih kvarova
upozorenje zato može da se pali i gasi, a kod pogrešnog podešavanja piše „nije dostupan".

**Testovi** (`apps/hotel-hub/test/tenant-licence.e2e-spec.ts`, `sites.e2e-spec.ts`):
- Bez `graceUntil` odgovor važi do `currentPeriodEnd`. Nečitljiv datum važi samo 5 min.
- Admin Panel ne odgovara 48 h, a licenci ostaje 10 dana: tenant je `active`, booking prolazi kroz
  `@TenantModule`, slika se služi, a `resolve` vraća `available: true`.
- `/health` je 200 sa `hours: 47` (ispad je počeo na prvom neuspelom pokušaju).
- Novi `TenantLicenceService`, kao posle restarta, čita stanje iz baze i daje isti odgovor.
- Posle `graceUntil` stanje je `none`, i posle restarta, uz 403 za booking, 404 za sliku i
  `available: false` za sajt.
- `active` bez datuma posle 5 min daje `none`, a tenant bez ijednog odgovora je `none`.
- `expired` ostaje `suspended` tokom ispada.
- Test za 401/403 sada daje licenci `graceUntil` od 30 dana, a `/health` tokom ispada prikazuje upozorenje.

## Ostalo

- Od Admin Panela se traži samo ono što već radi: `active` odgovor nosi `graceUntil` ili `currentPeriodEnd`.
  Zapisano je u `docs/contracts/admin-panel.md`.
- Ostaje otvoreno iz prvog izveštaja, provereno i na ovoj bazi: `licence-banner.tsx` za svako `EXPIRED` prikazuje
  tekst sigurnog režima, i pod `hard_lock` (lic3).
