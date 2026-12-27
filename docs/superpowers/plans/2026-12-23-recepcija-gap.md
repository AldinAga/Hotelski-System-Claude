# Recepcija: popunjavanje praznina (izmena boravka, premeštanje, dolasci i odlasci, e-Turista): plan implementacije

> **Za agente:** OBAVEZNA VEŠTINA: koristi superpowers:subagent-driven-development (preporučeno) ili superpowers:executing-plans. Koraci imaju polja `- [ ]`. Uz pisanje testova učitaj `tdd-extras`, uz licencu, ulogu i izolaciju po objektu `backend-review-extras`.

**Cilj:** Recepcija da završi dan bez zaobilaznih puteva: produži ili skrati boravak, pomeri gosta u drugu sobu usred boravka tako da kalendar, čišćenje i istorija ostanu tačni, vidi dolaske, odlaske i goste u kući na jednom ekranu, i evidentira prijavu i odjavu gostiju za e-Turistu (lista za ručni unos).

**Arhitektura:** Sve ostaje u `hotel-api` i `hotel-web`, bez novih servisa i bez huba. Dve nove komande nad boravkom (`change-dates`, `move-unit`) rade po obrascu `StayLifecycleService`: ista redosled zaključavanja, `version` rezervacije, audit u istoj transakciji. Premeštanje beleži istoriju u novoj tabeli, a `stay.unit_id` ostaje trenutna jedinica, pa sve što već čita `stay.unit_id` (ograničenje preklapanja, POS `in-house`, iCal izvoz, odjava) radi bez izmene. Kalendar crta segmente. Dolasci i odlasci su jedan čitački endpoint. e-Turista je samo `ExportProvider` iz spec-a §13.1.

**Tehnologije:** TypeScript, NestJS, PostgreSQL 16, Drizzle sa sirovim SQL-om u `stay`/`stay_night`, Jest (pravi PostgreSQL), Next.js 15 + Vitest. Bez novih paketa.

**Spec:** `docs/specs/2026-10-10-hotel-system-design.md` (§4.1 `hotel.core` i `hotel.eturista`, §5.4 `stay`, `stay_night`, `stay_guest`, `guest`, §5.6 poslovni dan, §5.7 overbooking, §7 e-Turista, §9 siguran režim, §13.1 `ExportProvider`). Planovi: 1a, 1b, faze 2, 4, 5 (dodirne tačke u odeljku „Dodirne tačke sa drugim planovima").

## Stanje na `master` (38da551): šta recepcija već ima

Plan pokriva samo redove „delimično" i „ne". Sve ostalo je gotovo i ne planira se ponovo.

| Funkcija | Stanje | Dokaz |
|---|---|---|
| Prijava gosta (check-in, dan dolaska, jedinica obavezna, folio i primarni gost) | postoji | `apps/hotel-api/src/stays/stay-lifecycle.service.ts` `checkIn`; `POST /stays/:id/check-in`; `test/stays.e2e-spec.ts` (21 test); `hotel-web/src/components/stay-actions.tsx` „Prijavi gosta" |
| Odjava (pregled, knjiženje noći, saldo nula, rani odlazak, čišćenje, portal) | postoji | `stay-lifecycle.service.ts` `checkOutPreview`, `checkOut`; `stays.e2e-spec.ts:108-285`; `stay-actions.tsx` „Odjavi gosta" |
| Dodela jedinice pre prijave (dugme, izbor, prevlačenje nedodeljenog boravka) | postoji | `reservations.service.ts` `assignUnit`; `reservations.e2e-spec.ts:581`; `calendar-grid.tsx` `UnassignedList` i `onDrop`; `reservation-detail.tsx` „Dodeli" |
| Promena jedinice usred boravka | delimično | `assignUnit` prima i `in_house` (`reservations.service.ts:682`) i web nudi „Premesti" (`reservation-detail.tsx:185`), ali: nijedan e2e test to ne pokriva; menja `stay.unit_id` za ceo boravak (prošle noći „prelaze" u novu sobu); stara soba ostaje bez zadatka čišćenja i ne postaje prljava (`onCheckOut` gleda samo novu); blokada se proverava na celom boravku, ne na preostalim noćima; drugi tip nije dozvoljen (422 `unit_type_mismatch`) |
| Produženje boravka | ne postoji | nema rute; `reservations.controller.ts` ima samo `company`, `cancel`, `assign-unit` |
| Skraćenje boravka | delimično | samo kao rani odlazak unutar odjave (`stay-lifecycle.service.ts:217`); nema skraćenja bez odjave |
| Promena datuma dolaska/odlaska pre prijave (gost stiže ranije ili kasnije) | ne postoji | prijava van dana dolaska je 409 `check_in_wrong_day` (`stay-lifecycle.service.ts:119`); izlaz je otkazivanje i nova rezervacija |
| No-show | postoji (automatski) | `business-day/night-audit.service.ts` `markNoShows` pri zatvaranju dana; `night-audit.e2e-spec.ts` „an expected stay whose arrival day closes becomes no_show…"; ručni no-show i vraćanje iz no-show-a spec ne traži |
| Kalendar: prikazi | postoji | `calendar/calendar.service.ts` (do 62 dana), `app/kalendar/page.tsx` (14 i 31 dan, pomak za nedelju, „Danas"), slobodno po tipu, blokade, iCal; `calendar.e2e-spec.ts` |
| Kalendar: prevlačenje | delimično | samo nedodeljen boravak na jedinicu istog tipa (`calendar-grid.tsx:128-135`); trake dodeljenih boravaka su linkovi bez `version` i `unitTypeId` (`CalendarBar` u `calendar.service.ts:19`) |
| Lista rezervacija, pretraga, dolasci/odlasci/u kući | delimično | `GET /reservations?from&to&status&q` postoji (`reservations.service.ts:783`), ali nijedna stranica ga ne zove (nema `app/rezervacije/page.tsx`, nema stavke u `nav-links.tsx`); `poslovni-dan` prikazuje samo brojeve (`business-day.service.ts:48`), bez imena |
| Gosti na boravku (dodavanje, brisanje, primarni) | postoji | `guests/guests.controller.ts`; `guests.e2e-spec.ts` |
| Prijava stranih i domaćih gostiju (e-Turista) | ne postoji | spec ga traži (§4.1, §7, §9, §13.1); u kodu samo `unit.eturista_object_id` (`0005_units_inventory.sql:25`); `guest` nema pol, datum rođenja, državljanstvo, dokument, adresu (`0007`, `0008`: „arrive in phase 1c"); nema `stay_guest.eturista_status`, provajdera ni ruta; `0029_online_checkin.sql` čeka polja dokumenta „with phase 1c"; nijedan plan nema 1c (planovi 2 i 5 je samo pominju kao „čeka 1c") |
| Walk-in (gost bez rezervacije) | postoji (dva koraka) | `POST /reservations` sa dolaskom danas, pa check-in; jedan korak ne planiramo |

## Preduslovi i okruženje

- Rad ide u poseban worktree, grana `phase-recepcija` od `master`-a. Worktree-ovi drugih faza se ne diraju.
- Na računaru nema Docker-a ni `pnpm install`. Testovi i `typecheck` idu kroz GitHub Actions na `phase-**` (hosted runner, `postgres:16`). Zadatak je gotov kad je CI zelen za tačan SHA. Testovi u ovom planu su napisani na papiru; nijedan nije pokrenut ni mutaciono proveren.
- `pnpm-lock.yaml` se ne menja. Plan ne dodaje zavisnost.
- Migracije: `master` ima `0001`–`0033`. Brojevi su simbolični: `<H1>` je prvi slobodan broj pri grananju (očekivano `0034`, Task 2), `<H2>` sledeći (Task 8). Ako se druga faza spoji pre ove, brojevi se pomeraju pre prvog commita u `master`; posle toga se fajl ne menja (`content_hash`).
- Ne dirati: POS repo, Admin Panel repo, Platform Kit, `product/manifest.json` (`hotel.eturista` postoji; od 27.12.2026 je dodatak, `core: false`; manifest ostaje `0.1.0`), `pnpm-lock.yaml`.
- Deploy i `deploy.sh` samo uz korisnika. Zatvaranje poslovnog dana na stagingu radi samo korisnik.

## Globalna ograničenja

- **Svaka nova ruta nosi `@LicensedAction(modul, akcija)`** i `@Roles('owner', 'manager', 'receptionist')`. Ruta bez toga je 403 `route_not_classified` (`LicenceGuard`), pa zaboravljena anotacija ne otvara ništa.
- **Redosled zaključavanja je onaj iz zaglavlja `stay-lifecycle.service.ts`**, bez izuzetka: 0. otvoreni poslovni dan `FOR SHARE` (`BusinessDayService.lockOpen`), 1. rezervacija `FOR UPDATE`, 1a. boravak `FOR UPDATE`, 2. jedinica `FOR UPDATE`, 3-4. advisory i `inventory_day` kroz `InventoryService.take`, 6. folio. Komande ovog plana ne uzimaju folio, osim čitanja. Zatvaranje dana uzima dan `FOR UPDATE`, pa se komanda i zatvaranje serijalizuju na tom redu.
- **Svaka komanda i pregled čita samo svoj objekat:** `property_id` iz `PropertyContext.id()`, nikad iz tela, upita ni zaglavlja; svaki `SELECT`/`UPDATE` nad `stay`, `stay_night`, `stay_unit_move`, `unit`, `guest`, `stay_guest` nosi `property_id = ${propertyId}`. Strani ključevi novih tabela su složeni `(property_id, …)`.
- **Optimistički `version`** rezervacije na svakoj komandi (`versionOf`, `versionConflict` iz `reservations.service.ts`); uspeh ga povećava za 1. Pregledi (GET) ništa ne pišu: nema `lockOpen`, nema upisa u `inventory_day`, nema audita, `accessMode: 'read only'`.
- **Siguran režim (§9):** `change-dates` i `move-unit` nisu u `SAFE_MODE_ALLOWED` (nova prodaja i izmena), pa u sigurnom režimu odgovaraju 403 `safe_mode_blocked`. Dolasci i odlasci čitaju kroz postojeće `reservation.view`. e-Turista: `eturista.view` i `eturista.check_out` se dodaju u `SAFE_MODE_ALLOWED` (spec §9: odjava na e-Turistu i izvoz rade), `eturista.check_in` ne.
- **Akcije:** Task 1 i 2 koriste postojeću akciju `reservation.update` (kao `assign-unit`), Task 4 postojeću `reservation.view`; zato nema novih pinova u `manifest.spec.ts` za njih. Nov je samo prefiks `eturista.` (Task 9), na modulu `hotel.eturista`.
- **Provera licence u servisu van rute** (hook pri odjavi): za e-Turistu `LicenceService.licenceIncludes('hotel.eturista')` (VALID, GRACE i EXPIRED), jer odjava radi u sigurnom režimu; `isModuleEnabled` bi tada vratio `false` i hook bi tiho preskočio prijavu odjave. Za `hotel.housekeeping` ostaje `isModuleEnabled`, kao u `onCheckOut`. Nepoznato stanje licence je zatvoreno (`false`).
- **Lični podaci:** broj dokumenta se čuva zapečaćen (`SecretBox`, `HOTEL_SECRET_KEY`), nikad u logu, auditu, odgovoru liste ni poruci greške. Pun broj izlazi samo kroz `GET /eturista/export`, koji se audituje bez broja.
- **Tekst korisniku** na srpskom sa dijakriticima, kodovi grešaka engleski `snake_case`. Nova stranica ide kroz `AppShell` (dugme „Nazad na vrh", `aria-label` „Nazad na vrh"). Čitljivo na 375 px.
- **Pre sledećeg zadatka:** commit, push, CI zelen. Provere koje čuvaju izolaciju, licencu, ulogu i novac dokazuju se mutacionim commitom: ukloni se provera, push, CI mora pasti baš na testu koji je imenuje, pa `git revert`.

### Izolacija po objektu u testovima (`apps/hotel-api/test/front-desk.ts`, dodaje Task 1)

Instalacija ima jedan objekat: `property_singleton` (jedinstveni indeks) i `PropertyContext.id()` (`limit 1`, bez redosleda, keširan). Drugi objekat se zato pravi samo kroz pomoćnik:

```ts
// test/front-desk.ts
export interface ForeignProperty { propertyId: string; stayId: string; reservationId: string; unitId: string; typeId: string; version: number }
/** Warms PropertyContext (GET /business-day), drops property_singleton, inserts a second property with one unit type,
 *  one unit, one guest, one reservation and one in-house stay (raw SQL), runs `fn`, and in `finally` deletes every row
 *  it made and recreates the index (same pattern as gallery.e2e-spec.ts:245). */
withForeignProperty<T>(fn: (foreign: ForeignProperty) => Promise<T>): Promise<T>;
```

Pravila za svaki e2e ovog plana: (1) poziv sa `stayId` tuđeg objekta daje 404 `stay_not_found` (ili `unit_not_found`), (2) posle poziva red tuđeg objekta (`stay`, `stay_night`, `inventory_day`, `stay_unit_move`, `stay_guest`) je bajt-za-bajt isti (SELECT pre i posle), (3) tuđi red se ne pojavljuje u odgovoru liste. Mutacija: ukloni `property_id` iz jednog predikata, test (2) ili (3) mora pasti. Vitest testovi komponenti ne dokazuju izolaciju; dokazuju je samo ovi API testovi.

## Licenca: koja ruta koristi koji modul

Moduli se proveravaju u `hotel-api` iz potpisane licence (globalni `LicenceGuard`, `LicenceService.evaluation()`), bez poziva huba. Hub (Admin Panel `/v1/licenses/check` po `client_id`) proverava samo rute koje sam služi (`/v1/public`, `/v1/payments`, `/v1/portal`, `/v1/sites`), vidi `docs/reports/2026-12-21-licenca-moduli.md` §1. Nijedna ruta recepcije ne ide kroz hub. Zato „bez fail-open" ovde znači: nije aktivirano = 403 `not_activated`, modul van licence = 403 `module_not_licensed` sa `details.module`, istek = `safe_mode_blocked` ili `expired_hard_lock`, neanotirana ruta = 403 `route_not_classified`.

| Ruta | Modul | Akcija | Uloge | Sigurni režim |
|---|---|---|---|---|
| `POST /stays/:id/check-in` (postoji) | `hotel.core` | `stay.check_in` | owner, manager, receptionist | blokirano |
| `GET .../check-out-preview`, `POST .../check-out` (postoje) | `hotel.core` | `stay.check_out` | isto | dozvoljeno |
| `POST /stays/:id/assign-unit` (postoji; Task 2 ga sužava) | `hotel.core` | `reservation.update` | isto | blokirano |
| `GET /stays/:id/change-dates-preview` (Task 1) | `hotel.core` | `reservation.update` | isto | blokirano |
| `POST /stays/:id/change-dates` (Task 1) | `hotel.core` | `reservation.update` | isto | blokirano |
| `POST /stays/:id/move-unit` (Task 2) | `hotel.core` | `reservation.update` | isto | blokirano |
| `GET /calendar` (Task 3 menja oblik) | `hotel.core` | `calendar.view` | svi, housekeeping bez imena | dozvoljeno |
| `GET /front-desk/board` (Task 4) | `hotel.core` | `reservation.view` | owner, manager, receptionist | dozvoljeno |
| `PATCH /guests/:id` (postoji; Task 8 dodaje polja) | `hotel.core` | `guest.manage` | isto | blokirano |
| `GET /eturista/queue`, `GET /eturista/export` (Task 9) | `hotel.eturista` | `eturista.view` | isto | dozvoljeno |
| `POST /eturista/check-in/:stayGuestId` (Task 9) | `hotel.eturista` | `eturista.check_in` | isto | blokirano |
| `POST /eturista/check-out/:stayGuestId` (Task 9) | `hotel.eturista` | `eturista.check_out` | isto | dozvoljeno |
| `/ical/*` (9 ruta, postoje) | `hotel.channels` | `ical.*` | po akciji | samo `ical.view` |
| Hook čišćenja pri odjavi i premeštanju (servis) | `hotel.housekeeping` | `isModuleEnabled` | n/a | n/a |
| Dugme „Pretvori u rezervaciju" i `events` u kalendaru (servis) | `hotel.channels` | `isModuleEnabled(ICAL_MODULE)` | n/a | bez događaja |

`hotel.channels` je samo `/ical/*` i događaji kanala u `GET /calendar`; nijedan task ovog plana ne dodaje rutu pod njim. Task 3 menja `calendar.service.ts`, pa ima regresioni test da pomeren boravak ne menja ponašanje bez `hotel.channels` (`ical-calendar.e2e-spec.ts:192` ostaje zelen). Spisak ruta se zaključava u Tasku 11 (`licensed-routes.e2e-spec.ts`), po uzoru na test faze 4i.

## Odluke (Rulings) i cena ako su pogrešne

| # | Odluka | Cena ako je pogrešna |
|---|---|---|
| R1 | `change-dates`: boravak koji se očekuje menja dolazak i odlazak; boravak u kući samo odlazak. Boravak u statusu `requested`, `cancelled`, `checked_out`, `no_show` se ne menja. | Gost koji stigne sa drugim datumom posle prijave nema izlaz osim odjave i nove rezervacije; to je današnje stanje. |
| R2 | Dodate noći se cene po planu boravka i današnjem `rate_day` (`RatesService.quote`), kao pri rezervaciji. Postojeće noći zadržavaju dogovorenu cenu (`stay_night` se ne dira). Nema ručnog upisa cene. | Gost kome je dogovorena posebna cena plaća cenovnik za dodate noći; recepcija to ispravlja stavkom na foliju (`folio.charge`/`folio.correct`). Ručna cena je novi zadatak. |
| R3 | `move-unit` samo na jedinicu istog tipa, samo za boravak u kući. Premeštanje u drugi tip (nadogradnja) se ne radi. Boravak koji se očekuje i dalje ide kroz `assign-unit`; `assign-unit` na boravak u kući postaje 409 `stay_in_house_use_move`. | Nadogradnja u bolju sobu ide zaobilazno (odjava i nova rezervacija) dok vlasnik ne odluči politiku cene (pitanje 1). |
| R4 | Istorija premeštanja je tabela `stay_unit_move` (od-jedinica, ka-jedinici, dan važenja = otvoreni poslovni dan). `stay.unit_id` je uvek trenutna jedinica, a ograničenje `stay_unit_no_overlap` ostaje na celom `[arrival, departure)`. | Premeštanje je odbijeno (409 `unit_taken`) i kad je ciljna jedinica slobodna od danas, a njen prethodni boravak u kući odlazi tek danas i nije odjavljen: prvo se odjavi taj gost. Alternativa (ograničenje po segmentima) menja `book`, `assignUnit`, `UnitBlocksService` i iCal, što ovde ne radimo. |
| R5 | Pri premeštanju sa `hotel.housekeeping`: stara jedinica postaje `dirty` i dobija otvoren zadatak vrste `manual` sa `stay_id` (ne `checkout`, jer jedinstveni indeks `housekeeping_task_one_open_checkout` dopušta jedan otvoren `checkout` po boravku i pri odjavi bi tiho preskočio zadatak nove jedinice). Nova jedinica se ne dira. | Čistačica dobija dva zadatka za jedan boravak; to je tačno, dve sobe se čiste. |
| R6 | Nema ručnog no-show-a ni vraćanja iz no-show-a: spec ga ne traži (§5.6: no-show obrađuje noćni audit po politici). Kasni dolazak posle zatvaranja dana je nova rezervacija. | Gost koji stigne u 2 ujutru posle zatvaranja dana mora u novu rezervaciju (pitanje 2). |
| R7 | Nedostajući podaci za e-Turistu nikad ne blokiraju prijavu ni odjavu gosta. Prikazuju se kao upozorenje na boravku i na ekranu poslovnog dana. | Gost može biti prijavljen u sobu pre nego što su uneti podaci; zakonski rok za prijavu je posao recepcije, a ne softvera. |
| R8 | Dva statusa po gostu, `eturista_status` (prijava) i `eturista_out_status` (odjava), iste vrednosti. Spec §5.4 ima jedan status uz „reference prijave i odjave", što ne može da izrazi „prijavljen, odjava čeka". | Odstupanje od spec-a u imenu kolone; ispravka je preimenovanje u jednoj migraciji. |
| R9 | e-Turista: samo `ExportProvider` (§13.1). `WebServiceProvider` i boravišna taksa se ne rade. Polja gosta su tačno ona iz §5.4 (pol, datum rođenja, državljanstvo, vrsta i broj dokumenta, adresa); sva su opciona na nivou baze, a „šta nedostaje" računa servis. | Konačan spisak obaveznih polja zavisi od dokumentacije ministarstva (§13.1, akcija vlasnika); dopuna je nova migracija sa novom kolonom. |

### Pitanja za vlasnika (ne blokiraju Taskove 1–7)

1. Nadogradnja u skuplju ili jeftiniju sobu usred boravka: koja cena važi za preostale noći (cena nove sobe, dogovorena cena, razlika)? Do odgovora R3 važi.
2. Gost koji stigne posle zatvaranja dana i već je no-show: vraća li se ta rezervacija ili se pravi nova? Do odgovora R6 važi.
3. e-Turista: koji gosti ne podležu prijavi (domaći gost u domaćoj radinosti, obveznik „owner" ili „operator" po jedinici iz §5.2)? Kolona obveznika na `unit` ne postoji u kodu. Do odgovora svaki gost dobija status `pending`, a recepcija ga može staviti na `not_required` uz razlog.
4. Sme li receptionist da produži boravak, ili samo manager? Podrazumevano sme, kao `assign-unit`.
5. Rok čuvanja broja dokumenta (§9: „rok čuvanja podesiv"): brisanje po roku nije u ovom planu.

## Review Focus

1. **Novac i noći (Task 1):** skraćenje ispod već knjiženih noći nikad ne briše `stay_night` red koji ima stavku `accommodation` na foliju (409 `nights_already_posted`); produženje ne knjiži ništa samo (noć knjiži odjava ili noćni audit); zatvaranje dana koje trči sa izmenom ne ostavlja boravak bez `stay_night` reda za noć koju audit knjiži (`FolioService.postNight` baca kad reda nema).
2. **Inventar i preklapanje (Task 1, 2):** `inventory_day.sold` posle produženja, skraćenja i pomeranja datuma zbirno isti kao `count(stay_night)` po tipu i danu; ograničenje preklapanja i blokada proveravaju samo dodate noći (produženje) odnosno preostale noći (premeštanje); trka dve izmene iste jedinice daje tačno jednu.
3. **Istorija premeštanja (Task 2, 3):** posle premeštanja stara jedinica ne izgleda zauzeta od dana premeštanja, nova ne izgleda zauzeta pre njega, a `stay.unit_id` je nova; POS `in-house` pretraga i odjava vide novu jedinicu; čišćenje se otvara za obe.
4. **Licenca i uloge (svi):** modul i uloga na svakoj novoj ruti; housekeeping uloga nema nijednu rutu ovog plana; siguran režim blokira izmene i pušta čitanje i e-Turista odjavu; hook odjave za e-Turistu radi i kad je licenca `EXPIRED` (`licenceIncludes`).
5. **Lični podaci (Task 8, 9):** broj dokumenta nigde osim u izvozu, audit izvoza ne sadrži broj, kolona nije čist tekst.
6. **Izolacija (svi API taskovi):** tuđi `stayId` je 404 i tuđi redovi se ne menjaju (pomoćnik `withForeignProperty`).

---

### Task 1: Promena datuma boravka (hotel-api)

**Fajlovi:**
- Create: `apps/hotel-api/src/stays/stay-dates.service.ts`, `apps/hotel-api/src/stays/stay-dates.controller.ts`
- Modify: `apps/hotel-api/src/stays/stays.module.ts` (registracija), `apps/hotel-api/src/reservations/reservations.service.ts` (javna `quoteNights`, izdvojena iz `priceStays`; ponašanje `book` i `quote` se ne menja), `apps/hotel-api/test/front-desk.ts` (`withForeignProperty`, `stayNights(stayId)` koji vraća `[{day, priceMinor}]`)
- Test: `apps/hotel-api/test/stay-dates.e2e-spec.ts`

**Interfaces:**
- Consumes: `BusinessDayService.lockOpen`, `InventoryService.take`, `RatesService.quote`, `scopeOfStay`, `versionOf`, `versionConflict`, `validateStayDates` iz `stay-dates.ts` (isto ime fajla postoji u `src/reservations/`; novi servis ide u `src/stays/` pod imenom `stay-dates.service.ts`, bez sudara).
- Produces:
  ```ts
  export interface ChangeDatesPreview {
    businessDate: string;
    current: { arrival: string; departure: string };
    proposed: { arrival: string; departure: string };
    nightsToAdd: Array<{ night: string; priceMinor: number }>;   // cenjene danas, po planu boravka
    nightsToRemove: string[];                                     // stay_night redovi koji nestaju
    postedNights: string[];                                       // nightsToRemove sa stavkom accommodation na foliju; neprazno = odbijeno
    deltaMinor: number;                                           // zbir nightsToAdd minus cene uklonjenih noći
  }
  class StayDatesService {
    preview(stayId: string, query: { arrival?: unknown; departure?: unknown }): Promise<ChangeDatesPreview>;
    change(stayId: string, body: unknown, actor: Actor): Promise<{ stayId: string; arrival: string; departure: string; version: number; deltaMinor: number }>;
  }
  ```
  `GET /stays/:id/change-dates-preview?arrival=&departure=` i `POST /stays/:id/change-dates` telo `{ arrival, departure, version }`; oba `@LicensedAction('hotel.core', 'reservation.update')`. Izostavljen `arrival` u upitu znači „ne menja se".
- Pravila (`change`, jedna transakcija, redosled iz globalnih ograničenja): rezervacija mora biti `confirmed` (inače 409 `reservation_not_editable`); boravak `expected` ili `in_house` (inače 409 `stay_not_editable`); `in_house` ne menja dolazak (422 `arrival_change_in_house`); `expected` sa novim dolaskom pre otvorenog dana je 422 `arrival_before_business_date`; novi odlazak boravka u kući ne sme biti pre otvorenog dana (422 `departure_before_business_date`, `departure = businessDate` je dozvoljen); ostala pravila datuma (`departure_not_after_arrival`, `too_long`, `bad_date`) kao pri rezervaciji. Dodate noći: `InventoryService.take(…, 'sold', 1)` (409 `no_availability`), blokade (`unit_blocked`) i preklapanje (`stay_unit_no_overlap` → 409 `unit_taken`) samo za dodate noći, cena iz `RatesService.quote` (422 `closed` ili bez cene, kao `book`), novi `stay_night` redovi. Uklonjene noći: `take(…, 'sold', -1)`, brisanje `stay_night` redova, a ako neka ima stavku `accommodation` na foliju, 409 `nights_already_posted` sa spiskom. Zatim `UPDATE stay`, `reservation.version + 1`, audit `stay.change_dates` sa starim i novim datumima, dodatim i uklonjenim noćima i `deltaMinor`. Pregled ništa ne piše.
- Čitaoci `stay_night` (provereno u kodu, ne menjaju se): `FolioService.postNight`/`unpostedNights` (živo), `ips.controller.ts`, `card-links.service.ts`, `outbox.service.ts`, `booking-requests.service.ts` (zbir noći, živo). Otvoren kartični link izdat pre izmene ima staru cenu; to hvata postojeće stanje `amount_mismatch` iz `0030`, i test niže to proverava.

- [ ] **Korak 0:** pročitati `card-links.service.ts` oko reda 171 i `0030_card_link_amount_mismatch.sql`; ako link ne računa iznos pri plaćanju, upisati u izveštaj Taska 11 umesto da se tvrdi da radi.
- [ ] **Korak 1: Testovi** (`stay-dates.e2e-spec.ts`, svaki sa tačnim očekivanjem iz baze, ne iz odgovora):
  - `produženje boravka u kući za 2 noći: dve nove stay_night noći sa cenom iz cenovnika, sold +1 za te noći, deltaMinor = 2 × cena, version +1, audit stay.change_dates ima stari i novi odlazak`
  - `postojeće noći zadržavaju dogovorenu cenu: cenovnik promenjen posle rezervacije, stare noći nepromenjene, nove po novoj ceni`
  - `produženje na noć bez cene ili zatvorenu: 422, sold, stay_night i version isti kao pre`
  - `produženje kad je tip rasprodat te noći: 409 no_availability, ništa se ne menja`
  - `produženje kad je ista jedinica zauzeta sledećim boravkom: 409 unit_taken; blokirana: 409 unit_blocked sa blockId`
  - `skraćenje: noći od novog odlaska nestaju, sold -1 za njih; skraćenje ispod već knjižene noći: 409 nights_already_posted sa tom noći i ništa se ne menja`
  - `u kući: odlazak = poslovni dan je dozvoljen; poslovni dan - 1 je 422 departure_before_business_date`
  - `očekivani boravak: pomak oba datuma +1 dan: sold prelazi sa starih na nove noći, nove cene, stari stay_night redovi nestaju`
  - `očekivani boravak sa dolaskom pomerenim na poslovni dan može da se prijavi istog dana (pre izmene 409 check_in_wrong_day)`
  - `u kući: promena dolaska 422 arrival_change_in_house; dolazak pre otvorenog dana za očekivani 422 arrival_before_business_date`
  - `zbir sold po tipu i danu posle niza izmena = count(stay_night) po tipu i danu` (invarijanta, ne očekivana vrednost iz servisa)
  - `pregled: isti nightsToAdd, nightsToRemove i deltaMinor kao posle izmene; posle pregleda sold, stay_night, audit i version netaknuti`
  - `boravak checked_out, cancelled, no_show: 409 stay_not_editable; rezervacija requested: 409 reservation_not_editable; stara verzija: 409 version_conflict`
  - `paralelno produženje dva boravka u istu jedinicu (raceUnderHeldDay): tačno jedan uspeva, drugi 409 unit_taken ili no_availability`
  - `produženje i odjava istog boravka istovremeno: tačno jedan ishod, drugi 409 version_conflict ili stay_not_editable`
  - `kartični link izdat pre produženja: plaćanje starog iznosa daje amount_mismatch (postojeće ponašanje), ne tihu naplatu` (samo ako Korak 0 potvrdi)
  - `housekeeping: 403 na pregled i izmenu; siguran režim (shiftLicence): 403 safe_mode_blocked na oba; modul hotel.core van licence: 403 module_not_licensed`
  - `izolacija: stayId iz withForeignProperty daje 404 stay_not_found na oba poziva; stay, stay_night i inventory_day tuđeg objekta isti pre i posle`
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen. **Mutacije:** (a) ukloni proveru postavljenih noći, pada `skraćenje ispod već knjižene noći`; (b) vrati `take(-1)` posle UPDATE-a, pada invarijanta `zbir sold`; (c) ukloni `property_id` iz `DELETE FROM stay_night`, pada `izolacija`.

Commit: `Change the dates of a stay with a price preview and without losing posted nights`

---

### Task 2: Premeštanje gosta u drugu sobu usred boravka (hotel-api)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/<H1>_stay_unit_move.sql`, `apps/hotel-api/src/stays/stay-unit-move.service.ts`, `apps/hotel-api/src/stays/stay-unit-move.controller.ts`
- Modify: `apps/hotel-api/src/stays/stays.module.ts`, `apps/hotel-api/src/reservations/reservations.service.ts` (`assignUnit`: boravak u kući je 409 `stay_in_house_use_move`; izdvojena `assertNotBlocked` ostaje), `apps/hotel-api/src/housekeeping/housekeeping.service.ts` (`onUnitVacated`), `apps/hotel-api/src/db/schema.ts` (samo ako se koriste Drizzle graditelji; ostalo je sirov SQL)
- Test: `apps/hotel-api/test/stay-move-unit.e2e-spec.ts`, dopuna `apps/hotel-api/test/upgrade.e2e-spec.ts`

**Interfaces:**
- Migracija (samo dodavanje, bez backfill-a):
  ```sql
  CREATE TABLE stay_unit_move (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    property_id uuid NOT NULL REFERENCES property (id),
    stay_id uuid NOT NULL,
    from_unit_id uuid NOT NULL,
    to_unit_id uuid NOT NULL,
    effective_day date NOT NULL,          -- otvoreni poslovni dan u trenutku premeštanja
    reason text,
    moved_by uuid,
    moved_at timestamptz NOT NULL,        -- iz CLOCK, ne iz baze
    UNIQUE (property_id, id),
    FOREIGN KEY (property_id, stay_id) REFERENCES stay (property_id, id),
    FOREIGN KEY (property_id, from_unit_id) REFERENCES unit (property_id, id),
    FOREIGN KEY (property_id, to_unit_id) REFERENCES unit (property_id, id),
    CHECK (from_unit_id <> to_unit_id)
  );
  CREATE INDEX stay_unit_move_stay_idx ON stay_unit_move (property_id, stay_id, effective_day, moved_at);
  ```
- Produces:
  ```ts
  class StayUnitMoveService {
    move(stayId: string, body: unknown /* { unitId, version, reason? } */, actor: Actor):
      Promise<{ stayId: string; fromUnitId: string; toUnitId: string; effectiveDay: string; version: number; targetCleanliness: string }>;
  }
  // HousekeepingService
  onUnitVacated(tx: Tx, input: { propertyId: string; stayId: string; unitId: string }): Promise<void>; // dirty + zadatak 'manual'; no-op bez hotel.housekeeping
  ```
  `POST /stays/:id/move-unit` `@LicensedAction('hotel.core', 'reservation.update')`.
- Pravila (jedna transakcija, redosled iz globalnih ograničenja): `lockOpen('share')`; rezervacija pa boravak `FOR UPDATE`; boravak mora biti `in_house` (inače 409 `stay_not_in_house`); rezervacija `confirmed`; ista jedinica 422 `unit_unchanged`; ciljna jedinica `FOR UPDATE`, mora postojati u ovom objektu (404 `unit_not_found`), biti aktivna (409 `unit_inactive`), istog tipa (422 `unit_type_mismatch`); blokada se proverava samo na `[businessDate, departure)` (409 `unit_blocked`); `UPDATE stay SET unit_id` (isključenje preklapanja → 409 `unit_taken`); red u `stay_unit_move` sa `effective_day = businessDate`; `onUnitVacated` za staru jedinicu; `reservation.version + 1`; audit `stay.move_unit` (od, ka, dan, razlog). `inventory_day` se ne menja (isti tip). Odgovor nosi `targetCleanliness` da ekran upozori kad je ciljna jedinica prljava; premeštanje se zbog toga ne odbija.
- `assign-unit` za boravak koji se očekuje ostaje isti.

- [ ] **Korak 1: Testovi:**
  - `premeštanje: stay.unit_id je nova jedinica, jedan red u stay_unit_move sa from, to i effective_day = poslovni dan, version +1, audit stay.move_unit`
  - `inventory_day posle premeštanja nepromenjen (isti tip)`
  - `drugi tip: 422 unit_type_mismatch, stay.unit_id i stay_unit_move nepromenjeni`
  - `ista jedinica: 422 unit_unchanged; neaktivna: 409 unit_inactive; nepostojeća: 404 unit_not_found`
  - `ciljna jedinica zauzeta drugim boravkom u kući: 409 unit_taken`
  - `ciljna jedinica blokirana samo u prošlim noćima boravka: premeštanje prolazi; blokirana u preostalim noćima: 409 unit_blocked`
  - `boravak koji se očekuje: 409 stay_not_in_house; assign-unit na boravku u kući: 409 stay_in_house_use_move; assign-unit na očekivanom i dalje 200`
  - `sa hotel.housekeeping: stara jedinica dirty i tačno jedan otvoren zadatak manual sa stay_id; odjava posle premeštanja pravi checkout zadatak za novu jedinicu, pa oba zadatka postoje`
  - `bez hotel.housekeeping: cleanliness netaknut, nema zadatka, premeštanje 200`
  - `dva premeštanja istog dana A→B→C: dva reda, stay.unit_id = C`
  - `ciljna jedinica prljava: premešta se, targetCleanliness = 'dirty'`
  - `POS in-house pretraga posle premeštanja vraća novu jedinicu` (ako `pos-link` vraća jedinicu; inače se test zamenjuje čitanjem `GET /reservations/:id`)
  - `stara verzija: 409 version_conflict; telo bez unitId: 422 validation_failed`
  - `housekeeping: 403; siguran režim: 403 safe_mode_blocked; modul hotel.core van licence: 403 module_not_licensed`
  - `izolacija: stayId i unitId iz withForeignProperty daju 404; tuđa jedinica nikad nije cilj ni kad je UUID tačan; tuđi stay_unit_move prazan`
  - `upgrade.e2e-spec: <H1>: tabela postoji, prazna posle migracije sa podacima 1a, a CHECK from_unit_id <> to_unit_id odbija isti par`
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen. **Mutacije:** (a) ukloni proveru tipa, pada `drugi tip`; (b) ukloni poziv `onUnitVacated`, pada test zadatka; (c) vrati proveru blokade na ceo boravak, pada test sa prošlim blokadama; (d) ukloni `property_id` iz upita ciljne jedinice, pada `izolacija`.

Commit: `Move an in-house guest to another unit of the same type and keep the history`

---

### Task 3: Kalendar crta premeštene boravke po segmentima i nosi `version` i `unitTypeId` (hotel-api)

**Fajlovi:**
- Modify: `apps/hotel-api/src/calendar/calendar.service.ts`, `apps/hotel-web/src/lib/types.ts` (tip `CalendarBar`)
- Test: dopuna `apps/hotel-api/test/calendar.e2e-spec.ts`

**Interfaces:**
- Stay traka dobija opciona polja (stari oblik ostaje za boravak bez premeštanja):
  ```ts
  { kind: 'stay'; stayId; reservationId; number; guest; arrival; departure;   // pravi datumi boravka, kao do sada
    status: string; icalConflict?: true;
    unitTypeId: string | null;          // novo
    version: number | null;             // novo; null bez guestDetails (housekeeping)
    segment?: { from: string; to: string };   // novo; samo kod premeštenog boravka: noći na ovoj jedinici
    movedOut?: true }                   // novo; segment stare jedinice (prošle noći)
  ```
- Peti upit u istom read-only snimku: `stay_unit_move` redovi boravaka koji preklapaju opseg, `ORDER BY effective_day, moved_at`. Segmenti: prva jedinica `[arrival, e1)`, svaka sledeća `[e_i, e_{i+1})`, trenutna `[e_n, departure)`. Segment nulte dužine se izostavlja. Odlazak skraćen ranim odlaskom je već u `stay.departure`.
- Komentar „Four queries" u `calendar.service.ts` se ispravlja.

- [ ] **Korak 1: Testovi:**
  - `premešten boravak: stara jedinica ima traku [dolazak, dan premeštanja) sa movedOut, nova [dan premeštanja, odlazak), obe sa istim stayId; arrival i departure su pravi datumi boravka`
  - `premeštanje na dan dolaska: stara jedinica nema traku (segment nulte dužine)`
  - `dva premeštanja: tri segmenta, srednja jedinica ima samo svoje noći`
  - `boravak bez premeštanja nema polje segment ni movedOut (stari oblik)`
  - `traka dodeljenog boravka nosi unitTypeId i version rezervacije; housekeeping dobija version null i reservationId null`
  - `housekeeping vidi segmente kao Zauzeto, bez imena i broja`
  - `GET i dalje ne piše: nema inventory_day ni audit redova`
  - `bez hotel.channels pomeren boravak ne menja događaje kanala: blokovi kanala bez events (ical-calendar.e2e-spec.ts:192 ostaje zelen)`
  - `izolacija: stay_unit_move tuđeg objekta se ne pojavljuje na tuđim jedinicama`
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen. **Mutacija:** ukloni `property_id` iz upita premeštanja, pada `izolacija`.

Commit: `Draw moved stays as segments and give assigned calendar bars a version and a unit type`

---

### Task 4: Dolasci, odlasci i gosti u kući (hotel-api)

**Fajlovi:**
- Create: `apps/hotel-api/src/front-desk/front-desk.module.ts`, `front-desk.controller.ts`, `front-desk.service.ts`
- Modify: `apps/hotel-api/src/app.module.ts`
- Test: `apps/hotel-api/test/front-desk-board.e2e-spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface BoardStay {
    stayId: string; reservationId: string; number: string; guest: string;
    unitId: string | null; unitName: string | null; unitTypeId: string | null;
    arrival: string; departure: string; adults: number; children: number;
    status: 'expected' | 'in_house'; reservationStatus: string; version: number;
  }
  export interface FrontDeskBoard {
    day: string;                      // traženi dan, inače otvoreni poslovni dan, inače današnji datum objekta
    arrivals: BoardStay[];            // expected, arrival = day
    overdueArrivals: BoardStay[];     // expected, arrival < day (dan nije zatvoren)
    departures: BoardStay[];          // in_house, departure <= day
    inHouse: BoardStay[];             // in_house, departure > day
    truncated: boolean;               // neka lista je presečena na BOARD_LIMIT = 500
  }
  ```
  `GET /front-desk/board?day=YYYY-MM-DD`, `@LicensedAction('hotel.core', 'reservation.view')`, `@Roles('owner','manager','receptionist')`. Jedna read-only transakcija, sortirano po `unitName`, pa `number`. Otkazani i `no_show` boravci i rezervacije `cancelled` nisu nigde. Vodeći razmaci i neispravan `day` su 422 `validation_failed` (`field: 'day'`).

- [ ] **Korak 1: Testovi:**
  - `dolasci: samo očekivani sa dolaskom na traženi dan; kasni dolazak je u overdueArrivals, ne u arrivals`
  - `odlasci: u kući sa odlaskom <= dan; inHouse: odlazak posle dana; isti boravak nije u obe liste`
  - `otkazan, no_show i checked_out boravak nisu ni u jednoj listi`
  - `bez day: otvoreni poslovni dan; bez otvorenog dana: današnji datum objekta`
  - `red nosi version rezervacije, ime jedinice i ime gosta; boravak bez jedinice ima unitName null`
  - `day koji nije datum: 422 validation_failed sa field day`
  - `501 boravaka u jednoj listi: lista ima 500 redova i truncated true`
  - `GET ne piše: nema audit ni inventory_day redova`
  - `housekeeping: 403; receptionist: 200; siguran režim: 200`
  - `izolacija: boravci iz withForeignProperty se ne pojavljuju ni u jednoj listi`
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen. **Mutacija:** ukloni `property_id` iz upita, pada `izolacija`.

Commit: `Add the front desk board with arrivals, departures and guests in the house`

---

### Task 5: Web: stranica Rezervacije (dolasci, odlasci, u kući, pretraga)

**Fajlovi:**
- Create: `apps/hotel-web/src/app/rezervacije/page.tsx`, `apps/hotel-web/src/app/rezervacije/page.test.tsx`, `apps/hotel-web/src/components/front-desk-board.tsx` (+ test)
- Modify: `apps/hotel-web/src/components/nav-links.tsx` (stavka „Rezervacije", ne za housekeeping), `apps/hotel-web/src/lib/types.ts` (`FrontDeskBoard`, `BoardStay`), `apps/hotel-web/src/lib/messages.ts`

**Interfaces:**
- Consumes: Task 4, postojeći `GET /reservations?q=`, `useRole`, `useLicenceMode`, `AppShell` (već u `app/rezervacije/layout.tsx`).
- Ekran: izbor dana (podrazumevano dan iz odgovora), tri liste „Dolasci", „Odlasci", „U kući" sa brojem u naslovu, „Kasni dolasci" samo kad nisu prazni, svaki red je link na `/rezervacije/<reservationId>` i nosi oznaku statusa i jedinicu; polje za pretragu šalje `q` na `GET /reservations` (do 500 rezultata, poruka kad je lista presečena).
- Phase 4 Task 10 pretpostavlja da stranica liste rezervacija postoji (blok „Sa kanala, traže pažnju"); ovaj task je pravi.

- [ ] **Korak 1: Testovi (Vitest):**
  - `prikazuje tri liste za dan iz odgovora, sa brojem u naslovu („Dolasci (2)")`
  - `kasni dolazak ima svoju listu i objašnjenje da poslovni dan nije zatvoren`
  - `red vodi na /rezervacije/<id>; boravak bez jedinice piše „Jedinica nije dodeljena"`
  - `pretraga šalje q na GET /reservations i prikazuje rezultate; prazan rezultat piše „Nema rezervacija"; 500 rezultata piše da je lista presečena`
  - `housekeeping nema stavku menija; ruta bez uloge prikazuje poruku`
  - `siguran režim: liste se čitaju, ništa nije onemogućeno jer nema komandi`
  - `layout: stranica ima meni i dugme „Nazad na vrh" (AppShell), po uzoru na dokumenti/layout.test.tsx`
- [ ] **Korak 2:** implementacija; čitljivo na 375 px (ručna provera, snimak u izveštaju).
- [ ] **Korak 3:** commit, push, CI zelen.

Commit: `Add the reservations page with arrivals, departures, guests in the house and search`

---

### Task 6: Web: promena datuma i premeštanje na stranici rezervacije

**Fajlovi:**
- Create: `apps/hotel-web/src/components/stay-dates-panel.tsx` (+ `stay-dates-panel.test.tsx`)
- Modify: `apps/hotel-web/src/components/reservation-detail.tsx` (panel ispod izbora jedinice; „Premesti" za boravak u kući zove `POST /stays/:id/move-unit`, za očekivani i dalje `assign-unit`), `apps/hotel-web/src/components/reservation-detail.test.tsx`, `apps/hotel-web/src/lib/types.ts`, `apps/hotel-web/src/lib/messages.ts` (`nights_already_posted`, `arrival_change_in_house`, `departure_before_business_date`, `stay_in_house_use_move`, `unit_unchanged`, `reservation_not_editable`)

**Interfaces:**
- Consumes: Task 1 i 2, postojeći `StayActions` obrazac (`once`/`inFlight`, `refused`, fokus na naslov pregleda).
- Panel „Promeni datume": za očekivani boravak polja dolazak i odlazak, za boravak u kući samo odlazak. „Pregled" zove `GET …/change-dates-preview`, prikazuje dodate noći sa cenama, uklonjene noći i razliku; „Potvrdi" šalje `{ arrival, departure, version: reservation.version }`. Razlika u ceni se piše na dinare (`formatRsd`).
- „Premesti" za boravak u kući: ako odgovor ima `targetCleanliness = 'dirty'`, notice kaže da je jedinica prljava.

- [ ] **Korak 1: Testovi (Vitest):**
  - `očekivani boravak nudi oba datuma; boravak u kući samo odlazak`
  - `pregled prikazuje dodate noći i razliku pre potvrde; Potvrdi šalje version rezervacije koju je ekran pročitao`
  - `nights_already_posted prikazuje noći iz details; ništa se ne šalje dvaput`
  - `version_conflict prikazuje poruku i čita stranicu ponovo`
  - `dupli klik na Potvrdi šalje jedan zahtev` (kao u `stay-actions.test.tsx`)
  - `siguran režim i licenca none: dugmad onemogućena`
  - `Premesti za boravak u kući šalje POST /stays/:id/move-unit; za očekivani assign-unit`
  - `prljava ciljna jedinica: notice to kaže`
  - `fokus: otvaranje pregleda prebacuje fokus na naslov, Odustani ga vraća na dugme`
- [ ] **Korak 2:** implementacija; čitljivo na 375 px.
- [ ] **Korak 3:** commit, push, CI zelen.

Commit: `Let the front desk change stay dates and move a guest from the reservation page`

---

### Task 7: Web: prevlačenje dodeljenog boravka u kalendaru

**Fajlovi:**
- Modify: `apps/hotel-web/src/components/calendar-grid.tsx` (`stayBar` prima `drag` i za dodeljene boravke; `onAssign` postaje `onMove(bar, unitId)` ili se dodaje uz njega), `apps/hotel-web/src/app/kalendar/page.tsx` (poziva `move-unit` za `in_house`, `assign-unit` za `expected`), `apps/hotel-web/src/components/calendar-grid.test.tsx`, `apps/hotel-web/src/app/kalendar/page.test.tsx`

**Interfaces:**
- Consumes: Task 2 i 3 (`unitTypeId`, `version`, `status`, `movedOut`).
- Traka je prevlačiva samo kad: nije `readOnly`, ima `version` i `unitTypeId`, status je `expected` ili `in_house`, i nije `movedOut`. Cilj prihvata samo red jedinice istog tipa. Tastatura i dodir: put je „Premesti" na stranici rezervacije (Task 6); to piše u pomoćnom tekstu kalendara.
- Datumi se prevlačenjem ne menjaju (promena dužine se ne radi ovde; svesno izostavljeno).

- [ ] **Korak 1: Testovi (Vitest):**
  - `traka boravka u kući se prevlači na red jedinice istog tipa i šalje move-unit sa version trake`
  - `traka očekivanog boravka šalje assign-unit`
  - `ne prihvata red drugog tipa ni red jedinice bez tipa`
  - `readOnly, traka bez version (housekeeping), movedOut segment, checked_out: draggable nije postavljen`
  - `version_conflict posle prevlačenja prikazuje poruku i čita kalendar ponovo`
  - `409 unit_taken prikazuje poruku iz rečnika`
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen.

Commit: `Drag assigned stays between units of the same type in the calendar`

---

### Task 8: e-Turista: polja gosta i status po gostu (hotel-api)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/<H2>_eturista_guest_fields.sql`
- Modify: `apps/hotel-api/src/guests/guests.service.ts` (`parseGuestInput`, `viewOf`), `apps/hotel-api/src/guests/guests.controller.ts` (bez novih ruta), `apps/hotel-api/src/db/schema.ts` (ako se koriste graditelji), `apps/hotel-web/src/lib/types.ts`
- Test: `apps/hotel-api/test/guests.e2e-spec.ts` (dopuna), `apps/hotel-api/test/upgrade.e2e-spec.ts` (dopuna)

**Interfaces:**
- Migracija (samo dodavanje; svi postojeći gosti dobijaju `NULL`, svi postojeći `stay_guest` `not_required`):
  ```sql
  ALTER TABLE guest
    ADD COLUMN sex text CHECK (sex IN ('M', 'F', 'X')),
    ADD COLUMN birth_date date,
    ADD COLUMN citizenship text CHECK (citizenship ~ '^[A-Z]{2}$'),           -- ISO 3166-1 alpha-2
    ADD COLUMN document_type text CHECK (document_type IN ('jmbg', 'id_card', 'passport', 'other')),
    ADD COLUMN document_number_enc text,                                       -- SecretBox, nikad čist tekst
    ADD COLUMN document_last4 text,                                            -- poslednja 4 znaka, za prikaz
    ADD COLUMN address text;
  ALTER TABLE stay_guest
    ADD COLUMN eturista_status text NOT NULL DEFAULT 'not_required'
      CHECK (eturista_status IN ('pending', 'sent', 'failed', 'not_required')),
    ADD COLUMN eturista_out_status text NOT NULL DEFAULT 'not_required'
      CHECK (eturista_out_status IN ('pending', 'sent', 'failed', 'not_required')),
    ADD COLUMN eturista_checkin_ref text,
    ADD COLUMN eturista_checkout_ref text,
    ADD COLUMN eturista_note text;
  ```
  Konačan spisak vrednosti i obaveznih polja proverava se sa dokumentacijom ministarstva (spec §13.1); izmena je nova migracija.
- `GuestInput`/`GuestView` dobijaju `sex`, `birthDate`, `citizenship`, `documentType`, `documentNumber` (samo ulaz), `address`. `GuestView` nikad ne vraća pun broj: vraća `documentNumberSet: boolean` i `documentNumberLast4: string | null`. Validacija: datum rođenja nije u budućnosti, `citizenship` je dva velika slova, `sex` i `documentType` iz liste, `documentNumber` 1–50 znakova bez kontrolnih; sve 422 `validation_failed` sa imenom polja. Prazan `documentNumber` u PATCH-u (`null`) briše broj.
- `OnlineCheckinService.apply` (faza 3) prepisuje u goste samo polja koja tražen payload već ima; hub forma se ne proširuje (svesno izostavljeno).

- [ ] **Korak 1: Testovi:**
  - `PATCH /guests/:id sa dokumentom: odgovor ima documentNumberSet true i documentNumberLast4, nikad pun broj; GET liste isto`
  - `kolona document_number_enc ne sadrži broj u čistom tekstu (SELECT … LIKE '%<broj>%' je prazan)`
  - `audit guest.update ne sadrži broj dokumenta ni zapečaćen ni u čistom tekstu`
  - `validacija: datum rođenja u budućnosti, citizenship 'srb', sex 'Z', documentType 'visa': svaki 422 sa imenom polja`
  - `documentNumber null briše broj i last4`
  - `housekeeping 403; siguran režim 403 safe_mode_blocked`
  - `izolacija: gost iz withForeignProperty daje 404 guest_not_found na PATCH; tuđi red nepromenjen`
  - `upgrade.e2e-spec <H2>: postojeći gosti imaju NULL u novim poljima, postojeći stay_guest redovi eturista_status 'not_required'`
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen. **Mutacije:** (a) upiši čist broj u kolonu, pada test kolone; (b) vrati pun broj u `viewOf`, pada prvi test.

Commit: `Add the guest identity fields and per-guest e-Turista status`

---

### Task 9: e-Turista: lista za ručni unos, status po gostu i hook pri prijavi i odjavi (hotel-api)

**Fajlovi:**
- Create: `apps/hotel-api/src/eturista/eturista.module.ts`, `eturista.service.ts`, `eturista.controller.ts`, `eturista-provider.ts` (interfejs + `ExportProvider`)
- Modify: `apps/hotel-api/src/stays/stay-lifecycle.service.ts` (`checkIn` posle `ensurePrimary`, `checkOut` posle `onCheckOut`), `apps/hotel-api/src/guests/guests.service.ts` (gost dodat na boravak u kući dobija `pending`), `apps/hotel-api/src/business-day/business-day.service.ts` (`BusinessDayPending.eturistaUnsent?: number`, samo uz modul), `apps/hotel-api/src/licensing/safe-mode.ts` (`eturista.view`, `eturista.check_out`), `apps/hotel-api/src/app.module.ts`, `apps/hotel-api/test/manifest.spec.ts` (`PHASE_1C`)
- Test: `apps/hotel-api/test/eturista.e2e-spec.ts`, dopuna `business-day.e2e-spec.ts` (postojeći `toEqual` na `pending` se prilagođava)

**Interfaces:**
- Produces:
  ```ts
  export interface EturistaRow {
    stayGuestId: string; stayId: string; reservationNumber: string; guestName: string;
    unitName: string | null; eturistaObjectId: string | null;
    kind: 'check_in' | 'check_out'; status: 'pending' | 'sent' | 'failed' | 'not_required';
    arrival: string; departure: string; missingFields: string[];   // imena polja: sex, birthDate, citizenship, documentType, documentNumber, address
    reference: string | null; note: string | null;
  }
  export interface ETuristaProvider { readonly name: string; export(day: string, kind: 'check_in' | 'check_out'): Promise<ExportBundle>; }
  export interface ExportBundle { day: string; kind: string; objects: Array<{ eturistaObjectId: string | null; rows: Array<EturistaRow & { fields: Record<string, string | null> }> }>; }
  class EturistaService {
    onCheckIn(tx: Tx, propertyId: string, stayId: string): Promise<void>;
    onCheckOut(tx: Tx, propertyId: string, stayId: string): Promise<void>;
    queue(query: { day?: unknown; kind?: unknown }): Promise<EturistaRow[]>;
    export(query: { day?: unknown; kind?: unknown }, actor: Actor): Promise<ExportBundle>;
    mark(kind: 'check_in' | 'check_out', stayGuestId: string, body: unknown, actor: Actor): Promise<EturistaRow>;
  }
  ```
- Rute: `GET /eturista/queue?day&kind` i `GET /eturista/export?day&kind` (`hotel.eturista:eturista.view`), `POST /eturista/check-in/:stayGuestId` (`eturista.check_in`) i `POST /eturista/check-out/:stayGuestId` (`eturista.check_out`), telo `{ status: 'sent' | 'failed' | 'not_required' | 'pending', reference?, note? }`.
- Pravila: pri prijavi svaki `stay_guest` boravka dobija `eturista_status = 'pending'` kad `licence.isModuleEnabled('hotel.eturista')`; bez modula ostaje `not_required`. Pri odjavi hook (sa `licenceIncludes`, radi i u sigurnom režimu) postavlja `eturista_out_status = 'pending'` za goste čija je prijava `sent`; ostali ostaju `not_required`. Prelaz iz `sent` nije dozvoljen (409 `eturista_status_final`); odjava se može označiti tek kad je prijava `sent` ili `not_required` (409 `eturista_not_reported`); `not_required` traži `note` (R7, pitanje 3). `mark` zaključava red `stay_guest` `FOR UPDATE`, ne rezervaciju, i audituje (`eturista.mark`, bez broja dokumenta). `export` dešifruje broj, grupiše po `unit.eturista_object_id` (jedinice bez njega u grupu `null`) i audituje `eturista.export` (ko, dan, vrsta, broj redova; bez podataka gosta). Nikad ne blokira prijavu ni odjavu (R7).
- `BusinessDayPending.eturistaUnsent` je broj redova `pending` ili `failed` (prijava ili odjava) čiji je boravak prijavljen do tog dana; polje postoji samo uz modul. Zatvaranje dana se zbog njega ne odbija.

- [ ] **Korak 1: Testovi:**
  - `prijava sa hotel.eturista: svaki stay_guest dobija pending; bez modula ostaje not_required i prijava prolazi`
  - `gost dodat na boravak u kući posle prijave dobija pending`
  - `odjava: gost sa sent dobija eturista_out_status pending; gost sa pending ostaje not_required za odjavu`
  - `odjava u sigurnom režimu (licenca EXPIRED) i dalje postavlja eturista_out_status pending (licenceIncludes)`
  - `queue vraća pending i failed sa missingFields po imenu polja za gosta bez dokumenta; gost sa svim poljima ima missingFields []`
  - `export vraća pune podatke grupisane po eturistaObjectId, sa dešifrovanim brojem; jedinica bez objekta je u grupi null`
  - `audit eturista.export postoji i ne sadrži broj dokumenta ni ime gosta`
  - `mark: pending → sent sa referencom; sent → pending je 409 eturista_status_final; odjava pre prijave 409 eturista_not_reported; not_required bez note je 422`
  - `eturista.check_in u sigurnom režimu: 403 safe_mode_blocked; eturista.view i eturista.check_out rade`
  - `bez hotel.eturista u licenci: sve četiri rute 403 module_not_licensed sa details.module = hotel.eturista; hook pri prijavi ništa ne piše`
  - `housekeeping: 403 na sve četiri rute`
  - `poslovni dan: pending.eturistaUnsent raste sa neposlatim gostima i ne postoji bez modula; close ne odbija zbog toga`
  - `manifest.spec PHASE_1C: prefiks eturista. je samo na hotel.eturista; tačan spisak akcija ['eturista.check_in','eturista.check_out','eturista.view']; u SAFE_MODE_ALLOWED tačno eturista.view i eturista.check_out`
  - `izolacija: stayGuestId iz withForeignProperty daje 404 stay_guest_not_found; queue i export ne sadrže tuđe redove; tuđi stay_guest nepromenjen`
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen. **Mutacije:** (a) zameni `licenceIncludes` sa `isModuleEnabled` u hooku odjave, pada test sigurnog režima; (b) ukloni `property_id` iz upita `queue`, pada `izolacija`; (c) ubaci broj u audit izvoza, pada test audita.

Commit: `Add the e-Turista export queue with per-guest status for check-in and check-out`

---

### Task 10: e-Turista: ekrani (hotel-web)

**Fajlovi:**
- Create: `apps/hotel-web/src/app/eturista/page.tsx`, `layout.tsx`, `page.test.tsx`, `apps/hotel-web/src/components/eturista-queue.tsx` (+ test)
- Modify: `apps/hotel-web/src/components/stay-guests.tsx` (polja dokumenta u formi gosta, značka statusa), `apps/hotel-web/src/components/nav-links.tsx` (stavka „e-Turista" uslovno `hotel.eturista`, ne za housekeeping), `apps/hotel-web/src/app/poslovni-dan/page.tsx` (upozorenje „Neposlate prijave na e-Turistu: N"), `apps/hotel-web/src/lib/messages.ts`, `types.ts`, `eturista-types.ts`

**Interfaces:**
- Consumes: Task 8 i 9, `useModules`, `useRole`, `AppShell`.
- Stranica: izbor dana i vrste (prijave, odjave), tabela po objektu sa gostom, jedinicom, statusom i listom `missingFields` na srpskom; dugme „Označi kao uneto" (traži opcionu referencu), „Neuspelo" (traži razlog), „Nije obavezno" (traži razlog); „Štampaj listu" otvara print prikaz iz `GET /eturista/export` (bez trajnog čuvanja u pregledaču). U sigurnom režimu prijave su samo za čitanje, odjave rade.
- Značka na gostu: „e-Turista: čeka / poslato / greška / nije obavezno".

- [ ] **Korak 1: Testovi (Vitest):**
  - `stavka menija nestaje bez hotel.eturista i za housekeeping`
  - `lista grupiše po objektu i piše nedostajuća polja srpskim imenima`
  - `Označi kao uneto šalje POST /eturista/check-in/:id sa statusom sent i referencom; odjava ide na check-out`
  - `Nije obavezno traži razlog pre slanja`
  - `eturista_status_final i eturista_not_reported prikazuju poruke iz rečnika`
  - `siguran režim: dugmad za prijavu onemogućena, za odjavu aktivna`
  - `poslovni dan prikazuje upozorenje samo kad eturistaUnsent postoji i nije 0`
  - `forma gosta šalje documentNumber samo kad je upisan; prikazuje „••••1234" i nikad pun broj`
  - `layout: meni i dugme „Nazad na vrh"`
- [ ] **Korak 2:** implementacija; čitljivo na 375 px.
- [ ] **Korak 3:** commit, push, CI zelen.

Commit: `Add the e-Turista screen and the guest document fields to the front desk`

---

### Task 11: Zaokruživanje

**Fajlovi:**
- Modify: `apps/hotel-api/test/licensed-routes.e2e-spec.ts` (test „reception: tačan spisak ruta ovog plana sa modulom i akcijom", po uzoru na test faze 4i), `docs/contracts/admin-panel.md` (pod „Recepcija": plan staging instalacije mora nositi `hotel.eturista`; nema novog zahteva za Admin Panel), `CLAUDE.md` (kratak pasus: gde se vidi lista za e-Turistu, premeštanje i promena datuma, redosled migracija)
- Create: `docs/contracts/reception.md` (R1–R9, odgovori na pitanja vlasnika kad stignu, šta zavisi od dokumentacije ministarstva), `docs/reports/<datum>-recepcija-izvestaj.md`

- [ ] **Korak 1:** `licensed-routes.e2e-spec.ts` dobija test sa tačnom listom:
  ```
  GET /front-desk/board hotel.core:reservation.view
  GET /stays/:id/change-dates-preview hotel.core:reservation.update
  POST /stays/:id/change-dates hotel.core:reservation.update
  POST /stays/:id/move-unit hotel.core:reservation.update
  GET /eturista/queue hotel.eturista:eturista.view
  GET /eturista/export hotel.eturista:eturista.view
  POST /eturista/check-in/:stayGuestId hotel.eturista:eturista.check_in
  POST /eturista/check-out/:stayGuestId hotel.eturista:eturista.check_out
  ```
  uz pozitivnu kontrolu (kontroler bez anotacije se prijavljuje) i proveru da svaka od njih sa `housekeeping` kolačićem vraća 403, a bez aktivirane licence 403 `not_activated`. Postojeći test „every route is annotated" ostaje zelen.
- [ ] **Korak 2:** `git diff master -- product/manifest.json pnpm-lock.yaml` je prazan; `SAFE_MODE_ALLOWED` ima tačno dve nove stavke (`eturista.view`, `eturista.check_out`).
- [ ] **Korak 3:** izveštaj: šta je gotovo, snimci ekrana (Rezervacije, panel datuma, kalendar sa premeštenim boravkom, e-Turista) na 375 px i na računaru, rezultati pitanja vlasnika, šta nije provereno.
- [ ] **Korak 4:** završna recenzija grane (tri recenzenta: izmena boravka i novac, licenca i izolacija, web), jedan talas ispravki, push, CI zelen. Spajanje u `master` i deploy samo uz korisnika.

Commit: `Pin the reception routes to their modules and write the reception contract and report`

---

## Paralelizacija

| Talas | Taskovi | Uslov |
|---|---|---|
| A | 1, 2, 4, 8 | nezavisni; 1 i 2 oba diraju `reservations.service.ts` i `stays.module.ts`: spajati 1 pa 2 |
| B | 3, 5, 9 | 3 posle 2; 5 posle 4; 9 posle 8 (dodiruje `stay-lifecycle.service.ts` posle 2) |
| C | 6, 7, 10 | 6 posle 1 i 2; 7 posle 2, 3 i 6 (poruke); 10 posle 5 i 9 (meni) |
| D | 11 | posle svih |

Delovi A i B za e-Turistu (8, 9, 10) su nezavisni od ostatka i mogu se odvojiti u zasebnu fazu (stari opseg 1c) bez promene ostalih taskova.

## Dodirne tačke sa drugim planovima

| Šta | Plan | Dogovor |
|---|---|---|
| Stranica liste rezervacija | Faza 4, Task 10 pretpostavlja da postoji („stranica liste rezervacija"), a ne postoji | Task 5 je pravi; faza 4 dodaje blok „Sa kanala" u nju |
| `reservations.service.ts`: izdvajanje cene i umetanja noći | Faza 4, Task 7 izdvaja `insertStays` iz `bookIn` za `replaceStays` (izmena sa kanala, samo `expected` bez stavki na foliju, nije HTTP) | Task 1 izdvaja `quoteNights` iz `priceStays`; oba se spajaju redom, bez dupliranja cene. `replaceStays` ne pokriva izmenu u kući ni ručnu izmenu recepcije |
| `assignUnit` i `checkIn`/`checkOut` | Faza 5 dodaje poruke i kod brave na `assignUnit`, `checkIn`, `checkOut` | `move-unit` je nova tačka istog događaja („boravak premešten": poruka sa kodom nove jedinice, Faza 5 pravilo 4); Task 2 ne šalje poruke, a Faza 5 mora da pozove isti hook i iz `move-unit` |
| e-Turista | Planovi 2 i 5 ga ostavljaju za „1c" | Taskovi 8–10 su jedini plan za 1c; faza 5 (`registration_party`) se oslanja na polja iz Taska 8 |
| Housekeeping | Faza 2 `onCheckOut` | `onUnitVacated` je susedna metoda; jedinstveni indeks `checkout` se ne menja |

## Šta nije provereno

- Nijedan test iz ovog plana nije napisan u kodu, pokrenut ni mutaciono proveren; sve je plan na papiru. Na računaru nema `pnpm install` ni Docker-a.
- Nije potvrđeno da `RatesService.quote` pruža noći za proizvoljan opseg van `book` toka bez bočnih efekata (Task 1 ga zove u transakciji kao `book`); implementer čita potpis pre pisanja `quoteNights`.
- Kartični link i `amount_mismatch` posle izmene cene (`card-links.service.ts`, `0030`) nisu čitani do kraja; Task 1, Korak 0.
- iCal: nije proveravano da li uvoz/konflikt gleda prošle noći boravka na novoj jedinici posle premeštanja (usklađivanje počinje od današnjeg dana, ali kod nije čitan).
- POS `in-house` pretraga: nije potvrđeno da vraća ime jedinice; test u Tasku 2 se prilagođava.
- `OnlineCheckinService.apply` i oblik payload-a portala nisu čitani; Task 8 prepisuje samo polja koja payload već ima.
- Konačan spisak obaveznih polja e-Turiste i dozvoljene vrednosti (`sex`, državljanstvo) zavise od dokumentacije ministarstva (§13.1, akcija vlasnika); nije provereno sa pravim portalom.
- Staging nije dotaknut; ekrani nisu pregledani u pregledaču. Čitljivost na 375 px se proverava pri implementaciji.
- Ručni no-show i vraćanje iz no-show-a nisu planirani jer ih spec ne traži (R6, pitanje 2).
- `reservation.update` je akcija sa uloga `owner`, `manager`, `receptionist`; pitanje 4 (receptionist sme da produži) nije potvrđeno sa vlasnikom.

## Pokrivenost spec-a i svesno izostavljeno

Pokriveno: §4.1 `hotel.core` (check-in/out, kalendar, gosti), §5.4 (`stay`, `stay_night`, `stay_guest.eturista_status`, polja `guest`), §5.6 (upozorenje „neposlate prijave na e-Turistu" bez blokade), §5.7 (isto ograničenje preklapanja i ista funkcija zaliha), §7 (red e-Turista: lista za ručni unos, status po gostu, ponovno slanje kao ponovno označavanje), §9 (siguran režim: odjava na e-Turistu i izvoz rade), §13.1 (`ExportProvider`).

Izostavljeno: premeštanje u drugi tip sobe i cena nadogradnje (R3, pitanje 1); ručna cena produžetka (R2); promena dužine prevlačenjem krajeva trake u kalendaru; prijava i odjava jednim klikom sa liste Rezervacije; saldo na listi dolazaka; ručni no-show i vraćanje (R6); `WebServiceProvider`, boravišna taksa i brisanje broja dokumenta po roku (§9); fotografija dokumenta; proširenje forme guest portala poljima dokumenta; poruke gostu pri premeštanju (faza 5); walk-in u jednom koraku.
