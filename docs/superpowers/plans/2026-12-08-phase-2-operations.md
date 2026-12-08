# Faza 2 (operativa): plan implementacije

> **Za agente:** OBAVEZNA VEŠTINA: koristi superpowers:subagent-driven-development (preporučeno) ili superpowers:executing-plans. Koraci imaju polja `- [ ]`.

**Cilj:** Housekeeping sa spoljnim čistačicama preko linka, održavanje (kvarovi i jedinice van funkcije), veza sa POS-om, firme (b2b) sa fakturom i SEF-om kroz Noop provider.

**Arhitektura:** Pet novih Nest modula u `apps/hotel-api` (`housekeeping`, `maintenance`, `pos-link`, `companies`, `sef`) na postojećem obrascu (modul, kontroler, servis, SQL kroz `tx.execute(sql\`…\`)`), nove migracije `0014`–`0019`, nove web stranice u `apps/hotel-web`. Sve nove akcije stoje na modulima koji već postoje u `product/manifest.json` (`hotel.housekeeping`, `hotel.maintenance`, `hotel.pos_link`, `hotel.b2b`), pa manifest ostaje na `0.1.0`.

**Tehnologije:** TypeScript, NestJS, PostgreSQL 16, Jest (pravi PostgreSQL), Next.js 15 + Vitest. Bez novih paketa.

**Spec:** `docs/specs/2026-10-10-hotel-system-design.md` (§4.2, §5.2, §5.4–5.5, §7 redovi SEF i POS, §11 faza 2). Izveštaj 1b: `docs/reports/2026-11-23-faza-1b-izvestaj.md`.

## Preduslovi i okruženje

- `master` ima lokalni commit `9eedaf6` koji nije poslat; pre prvog CI-ja traži se odobrenje korisnika za `git push`.
- Rad ide u worktree `D:\Claude\Hotelski system-p2`, grana `phase-2-operations` od `master`. Worktree `Hotelski system-p6` pripada drugoj sesiji i ne dira se.
- Na računaru nema Docker-a ni `pnpm install`: testovi i `typecheck` se pokreću isključivo kroz GitHub Actions (grana `phase-**` je okidač). Provera zadatka je CI zelen za tačan SHA (javni API `https://api.github.com/repos/AldinAga/Hotelski-System-Claude/actions/runs?head_sha=<sha>`), pa se tek tada ide dalje.
- Deploy na staging, `deploy.sh`, `publish-manifest.mjs` i sve na NAS-u rade se samo uz korisnika; plan ih ne pokriva.
- Ne dirati: POS repo, Admin Panel repo, `pnpm-lock.yaml`, `product/manifest.json`.

## Globalna ograničenja

- Novac: celobrojne minor jedinice (`@platform/money`), valuta RSD.
- Svaka poslovna tabela nosi `property_id`, jedinstven `(property_id, id)` i složene strane ključeve `(property_id, x_id)`, kao migracije `0005`–`0013`.
- Migracija se nikad ne menja posle prvog commita u `master` (otisak sadržaja); ispravka je nova migracija. Bez `BEGIN`/`COMMIT` i `CREATE INDEX CONCURRENTLY` u fajlu.
- Svaki kontroler-metod nosi `@LicensedAction(modul, akcija)` ili `@Unlicensed()`; ruta bez toga je 403 `route_not_classified`. Akcije ovog plana: `hk.view`, `hk.update`, `cleaner.manage`, `cleaner.task` (modul `hotel.housekeeping`); `maint.view`, `maint.manage` (`hotel.maintenance`); `pos.device.manage`, `pos.in_house`, `pos.charge` (`hotel.pos_link`); `company.view`, `company.manage`, `invoice.issue`, `sef.submit` (`hotel.b2b`).
- `safe_mode_allowed` (`src/licensing/safe-mode.ts`): dodaju se samo `hk.view`, `maint.view`, `company.view`. Sve ostale nove akcije su blokirane u sigurnom režimu (nova knjiženja nisu „naplata otvorenih folija“).
- Isključen modul nikad ne briše podatke i ne prekida otvorene boravke: check-out radi isto sa i bez `hotel.housekeeping`.
- Tekstovi korisniku i poruke grešaka na srpskom (latinica) sa punim dijakriticima; kodovi grešaka su engleski, `snake_case`. Ključ idempotentnosti je `key` u telu (`parseKey`), JSON; kolačić `hotel_session` ostaje jedini način prijave osim ugovorenih izuzetaka (čistačica: token u putanji; POS: kredencijal uređaja).
- Svaka nova stranica unutar aplikacije dobija „Back to top“ kroz `AppShell`; javna stranica čistačice ga renderuje sama (`BackToTop variant="portal"`), sa prevodom na jeziku stranice.
- Pre prelaska na sledeći zadatak: zadatak je commitovan, push-ovan, CI zelen. Zaštitni testovi (licenca, uloga, token, idempotentnost) dokazuju se jednim mutacionim commitom po zadatku: u zasebnom commitu se uklone sve provere koje taj zadatak testira, push, CI mora pasti na tim testovima, pa `git revert` tog commita.

## Review Focus

1. Čistačica otvara link posle deaktivacije, sa promenjenim tokenom ili tuđim zadatkom: uvek isti 404, bez razlike u odgovoru (Zadatak 2).
2. POS šalje isti račun dvaput istovremeno ili isti ključ sa drugim iznosom: jedna stavka, odnosno 409 (Zadatak 6).
3. POS knjiži na sobu čiji je boravak odjavljen ili folio zatvoren: 409, nikad tiha stavka (Zadatak 6).
4. Dve prijave kvara za istu jedinicu sa preklopljenim blokom: rešavanje jedne ne sme da skine blok druge (Zadatak 4).
5. Firma sa istim PIB-om dvaput, PIB sa pogrešnom kontrolnom ciframa, firma bez PIB-a (inostrana) (Zadatak 8).

## Pokrivenost spec-a i svesno izostavljeno

Pokriveno: §4.2 `housekeeping` (status jedinica, zadaci, čišćenje posle odlaska, spoljne čistačice preko linka), `maintenance` (kvarovi, jedinice van funkcije), `b2b` (firme, SEF), `pos_link`; §7 redovi POS i SEF; §5.4 `reservation.company_id`.
Izostavljeno u fazi 2, upisuje se u izveštaj: foto-potvrda čišćenja, prijava štete i zaliha (nema skladišta fajlova ni multipart prijema, telo je samo JSON do 100 kB); pravi SEF provider (nema dokumentacije, samo `NoopSefProvider`); fiskalizacija i e-Turista (1c); praćenje naplate faktura i potraživanja; POS strana (zaseban zadatak u POS repou po `docs/contracts/pos-link.md`); pozadinski ponovni pokušaji za SEF (samo ručno „Pošalji ponovo“).

---

### Zadatak 1: Housekeeping jezgro (zadaci, čistoća, hook pri odjavi)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/0014_housekeeping.sql`, `src/housekeeping/housekeeping.module.ts`, `housekeeping.controller.ts`, `housekeeping.service.ts`, `housekeeping.service.spec.ts`
- Modify: `src/licensing/licence.service.ts`, `src/stays/stay-lifecycle.service.ts` (posle `UPDATE stay`/`UPDATE folio` u `checkOut`, oko reda 231–240), `src/stays/stays.module.ts`, `src/app.module.ts`, `src/licensing/safe-mode.ts`, `src/db/schema.ts`
- Test: `apps/hotel-api/test/housekeeping.e2e-spec.ts`

**Interfaces:**
- Produces: `LicenceService.isModuleEnabled(key: string): boolean` (ako već postoji ekvivalent koji koristi `LicenceGuard`, koristi se on i ovaj red otpada); `HousekeepingService.onCheckOut(tx: Tx, input: { propertyId: string; stayId: string; unitId: string }): Promise<void>` (ne radi ništa kad modul nije licenciran); `HousekeepingService.setCleanliness(unitId, status, actor)`; `HousekeepingService.board(): Promise<BoardRow[]>`.
- Tabela `housekeeping_task(id, property_id, unit_id, stay_id null, kind 'checkout'|'manual', status 'open'|'done'|'cancelled', cleaner_id null, note, created_on date, done_at timestamptz null)`; postojeća uloga `housekeeping` ostaje nepromenjena.
- Rute (`@Roles` owner, manager, housekeeping za `hk.*` osim gde je naznačeno): `GET /housekeeping/board` (`hk.view`, svi prijavljeni), `PUT /units/:id/cleanliness` (`hk.update`, telo `{ status: 'clean'|'dirty'|'inspected' }`, `inspected` samo owner/manager), `POST /housekeeping/tasks` (`hk.update`, owner/manager), `POST /housekeeping/tasks/:id/done` (`hk.update`).
- Svaka izmena ide kroz `AuditService.record` (`housekeeping.cleanliness`, `housekeeping.task_done`).

- [ ] **Korak 1: Pišu se testovi** u `test/housekeeping.e2e-spec.ts` (koristi `front-desk.ts`; `reset({modules:[…,'hotel.housekeeping']})`):
  - `check-out sa modulom: jedinica postaje dirty i nastaje zadatak kind=checkout, open`
  - `check-out bez modula: jedinica ostaje clean, nema zadatka, check-out uspeva`
  - `ponovni check-out iste jedinice ne pravi drugi otvoren zadatak za isti boravak` (jedinstven indeks `(property_id, stay_id) WHERE kind='checkout' AND status='open'`)
  - `PUT cleanliness: housekeeping sme dirty→clean, ne sme inspected (403 forbidden_role); receptionist 403`
  - `modul isključen: sve hk rute 403 (kod iz LicenceGuard)`
  - `sigurni režim: GET board 200, PUT cleanliness 403`
- [ ] **Korak 2: Migracija `0014`** sa `housekeeping_task`, indeksima i ograničenjima iz Interfaces; `schema.ts` samo ako se koriste Drizzle graditelji.
- [ ] **Korak 3: Implementacija** servisa i kontrolera; `onCheckOut` poziva `StayLifecycleService.checkOut` u istoj transakciji (HousekeepingModule izvozi servis, StaysModule ga uvozi); `board` vraća jedinicu, status čistoće, otvoren zadatak, trenutni boravak (odlazak danas, boravak u toku) bez imena gostiju za ulogu housekeeping.
- [ ] **Korak 4:** commit, push, CI zelen; mutacioni commit za licencu, ulogu i hook.

---

### Zadatak 2: Spoljne čistačice (token link)

**Fajlovi:**
- Create: `src/db/migrations/0015_cleaners.sql`, `src/housekeeping/cleaners.controller.ts`, `cleaners.service.ts`, `public-cleaner.controller.ts`, `cleaners.service.spec.ts`
- Modify: `src/housekeeping/housekeeping.module.ts`, `src/http.ts` (samo ako Origin pravilo to traži; proveri)
- Test: `test/cleaners.e2e-spec.ts`

**Interfaces:**
- Consumes: Zadatak 1 (`housekeeping_task`).
- Produces: tabela `cleaner(id, property_id, name, token_hash text unique, active bool, created_at)`; `CleanersService.create(name, actor): Promise<{ id: string; token: string }>` (token = 32 nasumična bajta, base64url, vraća se **jednom**, čuva se SHA-256); `rotate(id)`, `deactivate(id)`; `assignTask(taskId, cleanerId)`; `PublicCleanerService.resolve(token): Promise<Cleaner | null>`.
- Rute: `POST/GET /cleaners`, `POST /cleaners/:id/rotate`, `POST /cleaners/:id/deactivate`, `POST /housekeeping/tasks/:id/assign` (`cleaner.manage`, owner/manager). Javne (`@Public()` + `@LicensedAction('hotel.housekeeping','cleaner.task')`): `GET /public/cleaning/:token` (njeni otvoreni zadaci: broj jedinice, vrsta, napomena), `POST /public/cleaning/:token/tasks/:id/done`.
- Svaki neuspeh (nepoznat, rotiran, deaktiviran token, tuđ zadatak, zadatak već urađen) vraća isti `404 not_found` sa istim telom. Poređenje heša ide kroz `timingSafeEqual` nad SHA-256 vrednostima. Nema ograničenja po IP adresi (`req.ip` se ne koristi, vidi `http.ts`); 256 bita entropije je zaštita, što se beleži kao komentar `shortcut:`.
- `done` čistačice postavlja zadatak na `done` i jedinicu na `clean` (ne na `inspected`), uz audit sa akterom `cleaner:<id>`.

- [ ] **Korak 1: Testovi:** `ispravan token: lista samo njenih otvorenih zadataka`; `rotirani i deaktivirani token daju 404 identičan nepoznatom (isto telo, isti status)`; `tuđi zadatak 404`; `done čisti jedinicu i piše audit`; `ponovno done 404`; `token se ne nalazi ni u jednoj koloni u čistom obliku (SELECT po tabeli)`; `modul isključen: public rute 403`; `javna ruta ne traži kolačić a POST bez Content-Type JSON je 415`.
- [ ] **Korak 2:** migracija `0015` (`cleaner`, `housekeeping_task.cleaner_id` FK).
- [ ] **Korak 3:** implementacija; link koji se prikazuje osoblju je `<origin web aplikacije>/ciscenje/<token>`.
- [ ] **Korak 4:** commit, push, CI zelen; mutacija: uklanja se razlika `active` i poređenje tokena.

---

### Zadatak 3: Web: tabla čišćenja i stranica čistačice

**Fajlovi:**
- Create: `apps/hotel-web/src/app/ciscenje/page.tsx` (+ `layout.tsx` sa `AppShell`), `src/app/ciscenje/[token]/page.tsx` + `layout.tsx` (bez `AppShell`, `portalViewport`, sa `BackToTop variant="portal"`), `src/components/housekeeping-board.tsx`, `cleaners-panel.tsx`, `src/lib/use-modules.ts`, odgovarajući `*.test.tsx`
- Modify: `src/components/app-shell.tsx` ili `nav-links.tsx` (stavka „Čišćenje“), `src/lib/messages.ts`, `src/lib/types.ts`, `src/lib/api.ts` (javna putanja ne preusmerava na `/prijava`)

**Interfaces:**
- Produces: `useModules(): { has(key: string): boolean; ready: boolean }` čita `modules` iz `/licence` (do sada ga nijedan ekran ne koristi); stavke menija za module koji nisu licencirani se ne prikazuju. Ovaj hook koriste Zadaci 5, 7 i 10.
- Javna stranica koristi poseban poziv `publicApi<T>(path)` koji nikad ne zove `navigation.go('/prijava')`; greška 404 prikazuje „Ovaj link više ne važi.“

- [ ] **Korak 1: Testovi (Vitest):** stavka menija nestaje kad `hotel.housekeeping` nije u `modules`; tabla prikazuje status, dugme „Označi čistim“ šalje `PUT /units/:id/cleanliness`; stranica čistačice sa 404 prikazuje poruku i ne preusmerava; `done` šalje ključ kroz `useIdempotencyKey`; `BackToTop` postoji na javnoj stranici.
- [ ] **Korak 2:** implementacija; stranica čistačice je pregledna na 375 px, krupna dugmad, bez prijave.
- [ ] **Korak 3:** commit, push, CI zelen.

---

### Zadatak 4: Održavanje (kvarovi i jedinice van funkcije)

**Fajlovi:**
- Create: `src/db/migrations/0016_maintenance.sql`, `src/maintenance/maintenance.module.ts`, `maintenance.controller.ts`, `maintenance.service.ts`, `maintenance.service.spec.ts`
- Modify: `src/app.module.ts`, `src/licensing/safe-mode.ts`, `src/inventory/unit-blocks.service.ts` (samo ako ne izlaže poziv iz transakcije; tada se dodaje varijanta `createInTx`/`removeInTx`)
- Test: `test/maintenance.e2e-spec.ts`

**Interfaces:**
- Tabela `maintenance_issue(id, property_id, unit_id, title, description, severity 'low'|'normal'|'high', status 'open'|'in_progress'|'resolved', block_id null, reported_by, created_at, resolved_at null)`.
- Rute: `GET /maintenance/issues` (`maint.view`, svi), `POST /maintenance/issues` (`maint.manage`, owner/manager/receptionist/housekeeping; telo `{ unitId, title, description?, severity, outOfOrderUntil?: 'YYYY-MM-DD', key }`), `POST /maintenance/issues/:id/status` (`maint.manage`, owner/manager, telo `{ status }`).
- Ako je `outOfOrderUntil` zadat: kreira `unit_block` razlog `maintenance` od poslovnog datuma do tog dana (ne duže od `MAX_BLOCK_NIGHTS`), preko postojećeg `UnitBlocksService` u istoj transakciji; `block_id` se upisuje u kvar. Rešavanje briše samo **blok tog kvara**; blokovi drugih kvarova i ručni blokovi ostaju.
- Greška bloka (preklapanje sa boravkom `expected`/`in_house`, prekoračenje raspoloživosti) vraća postojeći kod iz `UnitBlocksService`, a kvar se ne pravi.

- [ ] **Korak 1: Testovi:** `kvar sa outOfOrderUntil pravi blok i smanjuje inventory_day.blocked`; `rešavanje kvara skida samo svoj blok`; `dva kvara iste jedinice sa preklopljenim blokovima: rešavanje prvog ostavlja blok drugog i blocked brojač tačan`; `blok preko zauzete jedinice: 409 i nema reda u maintenance_issue`; `isti key ne pravi dupli kvar`; `housekeeping prijavljuje, ali ne menja status`; `modul isključen 403`; `sigurni režim: GET 200, POST 403`.
- [ ] **Korak 2:** migracija, servis, kontroler.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: rešavanje briše sve blokove jedinice.

---

### Zadatak 5: Web: održavanje

**Fajlovi:**
- Create: `src/app/odrzavanje/page.tsx` + `layout.tsx`, `src/components/maintenance-board.tsx`, `new-issue-dialog.tsx`, testovi
- Modify: nav (uslovno `useModules().has('hotel.maintenance')`), `messages.ts`, `types.ts`

- [ ] **Korak 1: Testovi:** lista po statusu; forma šalje `outOfOrderUntil` samo kad je štikliran „Van funkcije“; greška bloka prikazuje poruku iz `messages.ts`; dijalog koristi `Modal` iz `components/modal.tsx` (ne novu kopiju zamke fokusa).
- [ ] **Korak 2:** implementacija; kalendar već prikazuje blokove, bez izmena.
- [ ] **Korak 3:** commit, push, CI zelen.

---

### Zadatak 6: Veza sa POS-om (API i ugovor)

**Fajlovi:**
- Create: `docs/contracts/pos-link.md`, `src/db/migrations/0017_pos_link.sql`, `src/pos-link/pos-link.module.ts`, `pos-devices.controller.ts`, `pos-api.controller.ts`, `pos-device.guard.ts`, `pos-link.service.ts`, `pos-link.service.spec.ts`
- Modify: `src/app.module.ts`, `src/common/idempotency.ts` (`KeySource`/`findKey` ako se koristi), `src/folio/folio.service.ts` (izlaže unutrašnju `chargeFromPos`), `src/db/schema.ts`
- Test: `test/pos-link.e2e-spec.ts`

**Interfaces:**
- Migracija `0017`: tabela `pos_device(id, property_id, name, credential_hash, created_at, revoked_at null)`; `folio_line.source_type` CHECK proširen vrednošću `pos` (nova migracija, `0010` se ne menja); jedinstven indeks `(property_id, source_id) WHERE source_type = 'pos'` (ključ idempotentnosti = ID POS računa); `payment` ne menja.
- Upravljanje uređajima (`pos.device.manage`, samo owner/manager): `POST /pos/devices` → `{ id, credential }` (kredencijal se vraća jednom, čuva se SHA-256), `POST /pos/devices/:id/revoke`, `GET /pos/devices`.
- POS API (`@Public()` + `@LicensedAction('hotel.pos_link', …)`, `PosDeviceGuard`: zaglavlja `X-Device-Id` i `X-Device-Credential`, `timingSafeEqual` nad heševima, jedinstven 401 za svaki neuspeh):
  - `GET /pos/in-house?q=<broj sobe ili prezime>` (`pos.in_house`) → `{ stayId, unit, guestName, boardPlan, entitlement }[]` samo boravci `in_house`, najviše 20; `boardPlan` iz plana boravka, `entitlement` je `true` kad plan nije `RO`.
  - `POST /pos/charges` (`pos.charge`) telo `{ key: <ID POS računa>, stayId, description, amount: number (minor, > 0), vatRateBp }` → 201 `{ lineId }`; isto telo ponovo → 200 isti `lineId`; isti `key` sa drugim telom → 409 `idempotency_key_reused`; boravak nije `in_house` ili folio zatvoren → 409 `folio_closed`.
  - `POST /pos/charges/:key/void` (`pos.charge`) → obrtna stavka kroz postojeći `reverseLine`; ponovljeno je 200 bez nove stavke.
- Stavka: `kind='pos'`, `source_type='pos'`, `source_id=key`, audit `pos.charge` sa `deviceId` kao akterom.
- Ugovor `docs/contracts/pos-link.md`: endpointi, zaglavlja, kodovi grešaka, ključ idempotentnosti, šta POS strana mora da uradi (zaseban zadatak u POS repou, ključ modula `pos.hotel_link` u POS manifestu i u Admin Panelu); zapis ide i u `docs/contracts/admin-panel.md` pod otvorene zahteve.

- [ ] **Korak 1: Testovi:** `bez/sa pogrešnim kredencijalom 401 isto telo`; `opozvan uređaj 401`; `pretraga vraća samo in_house`; `charge pravi stavku i povećava saldo folija`; `isti key dvaput: jedna stavka, isti lineId`; `isti key, drugi iznos: 409, stavka neizmenjena`; `10 istovremenih istih zahteva (raceUnderHeldDay): tačno jedna stavka`; `odjavljen boravak: 409 folio_closed`; `zatvoren folio: 409`; `void dvaput: jedna obrtna stavka`; `modul isključen 403`; `sigurni režim 403`.
- [ ] **Korak 2:** migracija, servis, guard, kontroleri; ugovor.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se jedinstveni indeks, provera heša i provera statusa boravka.

---

### Zadatak 7: Web: POS uređaji

**Fajlovi:**
- Create: `src/app/podesavanja/pos/page.tsx`, `src/components/pos-devices.tsx`, test
- Modify: nav podešavanja (uslovno `hotel.pos_link`), `messages.ts`, `types.ts`

- [ ] **Korak 1: Testovi:** novi uređaj prikazuje kredencijal jednom i upozorenje da se ne može ponovo videti; opoziv traži potvrdu; kredencijal se ne čuva u `localStorage`/stanju posle zatvaranja prozora.
- [ ] **Korak 2:** implementacija sa `Modal` i `useIdempotencyKey`.
- [ ] **Korak 3:** commit, push, CI zelen.

---

### Zadatak 8: Firme (b2b jezgro)

**Fajlovi:**
- Create: `src/db/migrations/0018_companies.sql`, `src/companies/companies.module.ts`, `companies.controller.ts`, `companies.service.ts`, `companies.service.spec.ts`
- Modify: `src/reservations/*` (prijem i izmena `companyId`; proveri tačne fajlove), `src/folio/folio.service.ts` (način plaćanja `company_account`), `src/app.module.ts`, `src/licensing/safe-mode.ts`, `src/db/schema.ts`
- Test: `test/companies.e2e-spec.ts`

**Interfaces:**
- Tabela `company(id, property_id, name, pib text null, registry_no text null, address, city, country, email, payment_terms_days int default 15, sef_enabled bool, note, active bool)`; jedinstven `(property_id, pib) WHERE pib IS NOT NULL`; `reservation.company_id` nullable sa složenim FK; `payment.method` CHECK proširen vrednošću `company_account` (nova migracija; plaćanje `company_account` je dozvoljeno samo kad rezervacija ima `company_id`, inače 422 `no_company`).
- PIB se validira postojećim `isValidPib` iz `src/legal/legal-ids.ts`; domaća firma (`country='RS'`) traži PIB, strana ne.
- Rute: `GET /companies`, `GET /companies/:id` (`company.view`), `POST /companies`, `PUT /companies/:id`, `POST /companies/:id/deactivate` (`company.manage`, owner/manager); postojeće rute rezervacije primaju `companyId` (promena traži `hotel.b2b`; bez modula polje se odbija 403, postojeće rezervacije se ne diraju).
- Check-out sa saldom 0 zbog `company_account` plaćanja prolazi kao i danas (saldo je već 0).

- [ ] **Korak 1: Testovi:** `PIB sa pogrešnom kontrolnom ciframa 422`; `isti PIB dvaput 409 company_duplicate`; `strana firma bez PIB-a 201`; `domaća bez PIB-a 422`; `rezervacija sa companyId čuva vezu`; `company_account bez companyId 422`; `company_account sa companyId zatvara saldo i check-out prolazi`; `deaktivirana firma se ne može dodeliti novoj rezervaciji, stare ostaju`; `modul isključen: companyId odbijen, GET firmi 403`.
- [ ] **Korak 2:** migracija, servis, izmene rezervacije i folija.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se provera PIB-a i jedinstvenost.

---

### Zadatak 9: Faktura firmi i SEF (Noop)

**Fajlovi:**
- Create: `src/db/migrations/0019_company_invoice_sef.sql`, `src/companies/company-invoice.service.ts`, `src/sef/sef.module.ts`, `sef.provider.ts`, `noop-sef.provider.ts`, `sef.service.ts`, `sef.controller.ts`, `sef.service.spec.ts`
- Modify: `src/folio/documents*` (`DocumentKind` dobija `company_invoice`; proveri tačne fajlove u `src/folio/`), `src/db/schema.ts`
- Test: `test/company-invoice.e2e-spec.ts`

**Interfaces:**
- Consumes: Zadatak 8, `folio_document`, `document_counter` (broj `F-<godina>-<redni>` u svojoj seriji, nefiskalno, natpis „Ovo nije fiskalni račun.“ ostaje na štampi kao u 1b).
- `CompanyInvoiceService.issue(stayId, actor, key): Promise<DocumentView>`: samo za rezervaciju sa `company_id` i folio sa stavkama; snimak podataka firme (naziv, PIB, adresa, rok plaćanja) se upisuje u dokument i ne menja se kasnije; dokument je neizmenjiv.
- `interface SefProvider { submit(doc: SefDocument): Promise<SefResult> }`, `SefResult = { ok: true; externalId: string } | { ok: false; reason: string; retryable: boolean }`; `NoopSefProvider.submit` uvek vraća `{ ok: false, reason: 'SEF nije konfigurisan.', retryable: false }`.
- Tabela `sef_submission(id, property_id, document_id, status 'failed'|'sent', reason, attempts int, last_attempt_at)`; svaki pokušaj se pamti.
- Rute: `POST /stays/:id/folio/company-invoice` (`invoice.issue`, owner/manager/receptionist), `POST /documents/:id/sef` (`sef.submit`, owner/manager; samo za firmu sa `sef_enabled`, inače 409 `sef_not_enabled`), `GET /documents/:id/sef`.

- [ ] **Korak 1: Testovi:** `faktura za rezervaciju bez firme 422`; `faktura nosi snimak firme; izmena firme posle ne menja dokument`; `isti key vraća isti dokument`; `dva istovremena izdavanja sa različitim ključevima daju različite uzastopne brojeve bez rupa`; `SEF slanje sa Noop: status failed, razlog „SEF nije konfigurisan.“, attempts raste`; `sef_enabled=false: 409`; `modul isključen 403`.
- [ ] **Korak 2:** migracija, servisi, provider (Nest provider token `SEF_PROVIDER`, podrazumevano Noop).
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se snimak firme i zaključavanje brojača.

---

### Zadatak 10: Web: firme, faktura i SEF

**Fajlovi:**
- Create: `src/app/firme/page.tsx` + `layout.tsx`, `src/app/firme/[id]/page.tsx`, `src/components/companies-list.tsx`, `company-form.tsx`, `src/components/company-invoice-button.tsx`, testovi
- Modify: `reservation-detail.tsx` (izbor firme u rezervaciji), `folio-view.tsx` (način plaćanja „Na račun firme“, dugme „Izdaj fakturu“), `document-view.tsx` (blok kupca, status SEF-a, „Pošalji ponovo“), nav (uslovno `hotel.b2b`), `messages.ts`, `types.ts`

- [ ] **Korak 1: Testovi:** forma firme prikazuje grešku PIB-a iz `messages.ts`; „Na račun firme“ je skriveno bez firme na rezervaciji; faktura se otvara kao dokument sa blokom kupca; status SEF-a prikazuje razlog; „Pošalji ponovo“ šalje novi ključ.
- [ ] **Korak 2:** implementacija; štampa A4 i 80 mm koristi postojeći stil dokumenta.
- [ ] **Korak 3:** commit, push, CI zelen.

---

### Zadatak 11: Zaokruživanje faze

**Fajlovi:**
- Modify: `docs/contracts/admin-panel.md`, `CLAUDE.md` (samo ako nova pravila rada), `.env.example` (samo ako je dodata promenljiva)
- Create: `docs/reports/<datum>-faza-2-izvestaj.md`
- Test: `test/manifest.spec.ts` (nova akcija mora imati modul iz manifesta; ne menja se pinovanje verzije `0.1.0`)

- [ ] **Korak 1:** proveri da `manifest.spec.ts` prolazi sa svim novim akcijama, da su sve nove rute klasifikovane i da je `safe_mode_allowed` tačno tri nove stavke.
- [ ] **Korak 2:** u `admin-panel.md` upiši zahtev: modul `pos.hotel_link` u POS manifestu i Admin Panelu (zaseban zadatak u POS i Admin Panel repou, uz odobrenje korisnika); odluku da manifest hotela ostaje `0.1.0`.
- [ ] **Korak 3:** izveštaj: šta je gotovo, šta nije proveravano (migracije `0014`–`0019` na stagingu, POS strana, SEF provider, web na 375 px i štampa), šta je namerno izostavljeno (lista iznad), odluke (Rulings) sa cenom ako su pogrešne.
- [ ] **Korak 4:** završna recenzija celog grana (tri recenzenta po oblastima: server, web, infrastruktura i ugovori), jedan talas ispravki, push, CI zelen. Spajanje u `master` i deploy samo uz korisnika.
