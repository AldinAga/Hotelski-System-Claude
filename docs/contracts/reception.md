# Ugovor: recepcija (promena datuma, premeštanje, tabla dana)

Izvor odluka: `docs/superpowers/plans/2026-12-23-recepcija-gap.md`, odeljak „Odluke (Rulings)". Ovde piše samo ono što je
na `master`-u; šta kod ne potvrđuje, piše „nepotvrđeno". Sve rute su na modulu `hotel.core`, za uloge `owner`, `manager`
i `receptionist` (`housekeeping` dobija 403 `forbidden_role`). Spisak ruta sa modulom i akcijom zaključava test
`reception: exactly the routes of this plan…` u `apps/hotel-api/test/licensed-routes.e2e-spec.ts`.

| Ruta | Akcija | Siguran režim |
|---|---|---|
| `GET /front-desk/board?day=YYYY-MM-DD` | `reservation.view` | čita |
| `GET /stays/:id/change-dates-preview?arrival=&departure=` | `reservation.update` | 403 `safe_mode_blocked` |
| `POST /stays/:id/change-dates` | `reservation.update` | 403 `safe_mode_blocked` |
| `POST /stays/:id/move-unit` | `reservation.update` | 403 `safe_mode_blocked` |
| `POST /reservations/:id/note` | `reservation.update` | 403 `safe_mode_blocked` |

Pod suspendovanom ili otkazanom pretplatom i pod opozivom instalacije tabla dana vraća samo goste u kući (`departures`,
`inHouse`), a `arrivals` i `overdueArrivals` su prazni (odluka vlasnika 2026-12-27, „Recepcija sme da vidi goste radi
odjave"; `docs/contracts/admin-panel.md`). Polje `arrivalsHidden` tada kaže zašto (`licence_suspended` ili
`licence_revoked`), inače je `null`; ekran po njemu bira tekst prazne liste dolazaka. Ključ za automatizaciju tada dobija 403 kao i pre. Promena datuma i
premeštanje ostaju zaključani.

## Odluke kako su implementirane

**R1: ko menja šta.** `change-dates` menja dolazak i odlazak boravka koji se očekuje, a boravku u kući samo odlazak
(422 `arrival_change_in_house` za dolazak). Rezervacija mora biti `confirmed` (inače 409 `reservation_not_editable`), a
boravak `expected` ili `in_house` (inače 409 `stay_not_editable`). Isti datumi su 422 `dates_unchanged`. Dolazak
očekivanog boravka pre otvorenog poslovnog dana je 422 `arrival_before_business_date`, odlazak boravka u kući pre
njega 422 `departure_before_business_date` (odlazak na sam poslovni dan je dozvoljen). Telo nosi `version` rezervacije;
uspeh ga povećava za 1. Pregled (GET) ništa ne piše.

**R2: cena dodatih noći.** Dodate noći se cene po planu boravka i današnjem cenovniku (`RatesService.quote`), postojeće
noći zadržavaju dogovorenu cenu. Nema ručnog upisa cene. Skraćenje ispod noći koja već ima stavku smeštaja na foliju je
409 `nights_already_posted`. Pregled vraća `nightsToAdd`, `nightsToRemove`, `postedNights` i `deltaMinor`. Otvoren
kartični link rezervacije se pri izmeni poništava i povlači sa huba (migracija `0036`, problem `link_voided` za uplatu
koja ipak stigne); gost dobija novi link.

**R3: samo isti tip, samo boravak u kući.** `move-unit` prima `{ unitId, version, reason? }`. Boravak koji nije u kući je
409 `stay_not_in_house`, ista jedinica 422 `unit_unchanged`, nepoznata 404 `unit_not_found`, neaktivna 409
`unit_inactive`, drugi tip 422 `unit_type_mismatch`. `assign-unit` na boravku u kući je 409 `stay_in_house_use_move`;
za boravak koji se očekuje ostaje isti. Blokada se proverava samo na preostalim noćima (409 `unit_blocked`), a zauzeta
ciljna jedinica je 409 `unit_taken`. Odgovor nosi `targetCleanliness`; prljava ciljna jedinica ne odbija premeštanje.

**R4: istorija premeštanja.** Tabela `stay_unit_move` (migracija `0035`): od-jedinica, ka-jedinici, `effective_day` (otvoreni
poslovni dan), razlog, ko i kada. `stay.unit_id` je uvek trenutna jedinica; ograničenje preklapanja ostaje na celom
boravku, pa jedinica koju prethodni gost napušta tek danas ostaje 409 `unit_taken` dok se taj gost ne odjavi. Audit:
`stay.change_dates` i `stay.move_unit`. `inventory_day` se premeštanjem ne menja (isti tip).

**R5: čišćenje pri premeštanju.** Sa `hotel.housekeeping` stara jedinica postaje prljava i dobija otvoren zadatak vrste
`manual` vezan za boravak (`HousekeepingService.onUnitVacated`); odjava kasnije pravi `checkout` zadatak za novu jedinicu.
Bez modula čišćenje se ne dira.

**R6: nema ručnog no-show-a.** No-show obrađuje samo zatvaranje poslovnog dana; ruta za ručni no-show ili vraćanje ne
postoji. Gost koji stigne posle zatvaranja dana dobija novu rezervaciju.

**R7, R8, R9: e-Turista.** Na `master`-u postoji samo deo R8 i R9: migracija `0039` (polja gosta i dva statusa po gostu
na `stay_guest`) i unos polja kroz `PATCH /guests/:id`. Servis, rute, hook pri prijavi i odjavi i ekrani (Task 9 i 10)
ne postoje, pa pravilo R7 (nedostajući podaci ne blokiraju prijavu ni odjavu) trenutno važi samo zato što ništa ne
proverava podatke. Nepotvrđeno: da `ExportProvider` odgovara onome što portal prima.

**Napomena rezervacije.** `POST /reservations/:id/note` prima `{ note, version }`; `note` je tekst do 2000 znakova
(posle `trim`), a prazan tekst ili `null` briše napomenu, isto kao napomena pri rezervisanju. Bez polja `note`, sa
tekstom dužim od 2000 znakova ili sa nečim što nije tekst odgovor je 422 `validation_failed` (`field: note`), bez
`version` 422 (`field: version`). Zastarela verzija je 409 `version_conflict` sa trenutnom verzijom, a rezervacija koja
nije `requested` ni `confirmed` je 409 `reservation_not_editable` (isto pravilo kao firma na rezervaciji). Uspeh povećava
`version` za 1 i vraća ceo pregled rezervacije (`GET /reservations/:id`). Audit `reservation.set_note` beleži samo dužine
napomene pre i posle i verzije, nikad tekst. Ključ za automatizaciju dobija 403 `api_key_write_closed`
(`docs/contracts/mcp-keys.md`). Rezervacija drugog objekta je 404 `reservation_not_found`. Test:
`apps/hotel-api/test/reservation-note.e2e-spec.ts`.

`GET /reservations/:id` (i odgovor na izmenu napomene) nosi `propertyName`: samo `property.name` objekta kome rezervacija
pripada, bez ostatka pravnog profila. Skraćeni pregled gosta u kući pod suspenzijom (`InHouseReservationView`) ga nema.

Web: „Štampaj potvrdu" na stranici rezervacije pravi A4 potvrdu iz istog `GET /reservations/:id`, bez nove rute (broj,
naziv objekta, nosilac, datumi, tip, osobe i zbir `totalMinor` boravaka koji nisu `cancelled` ni `no_show`; takvi
boravci se ne štampaju). Napomena je interna beleška recepcije i nije na potvrdi, kao ni e-adresa, telefon, kartica i
adresa ili PIB objekta. Dugme je ponuđeno samo za
rezervaciju u statusu `confirmed`, i nije na skraćenom pregledu gosta u kući (pregled bez polja `note`).

## Tabla dana i kalendar

`GET /front-desk/board` vraća `day` (traženi, inače otvoreni poslovni dan, inače današnji datum objekta), `arrivals`,
`overdueArrivals` (očekivani sa dolaskom pre dana), `departures` (u kući, odlazak do dana uključujući), `inHouse`,
`truncated` i `arrivalsHidden`. Svaka lista ima najviše 500 redova. Otkazani, `no_show` i odjavljeni boravci nisu ni u jednoj. Neispravan
`day` je 422 `validation_failed`. Red nosi `version` rezervacije i ime jedinice.

`GET /calendar` crta premešten boravak segmentima: stara jedinica ima traku `[dolazak, dan premeštanja)` sa
`movedOut: true`, nova `[dan premeštanja, odlazak)`; `arrival` i `departure` ostaju pravi datumi boravka. Segment nulte
dužine se izostavlja. Trake dodeljenih boravaka nose `unitTypeId` i `version` (za `housekeeping` `version` je `null`).
Nepotvrđeno: da iCal uvoz i konflikti ne gledaju prošle noći boravka na novoj jedinici.

## Web

Stranica `/rezervacije` (stavka menija „Rezervacije", ne za `housekeeping`): tri liste i „Kasni dolasci", pretraga preko
`GET /reservations?q=`. Na stranici rezervacije panel „Promeni datume" (pregled pa potvrda) i „Premesti" (boravak u kući
ide na `move-unit`, očekivani na `assign-unit`). U kalendaru se traka dodeljenog boravka prevlači na jedinicu istog tipa
uz potvrdu za gosta u kući.

## Čeka vlasnika / ministarstvo

Redosled i pitanja su u `docs/plans/eturista-uvodjenje.md`. Ukratko:

- Pitanje 1: da li ministarstvo daje web servis i test nalog, ili postoji samo ručni unos i uvoz fajla (oblik izvoza zavisi od toga).
- Pitanje 3: koja su polja obavezna za domaće, a koja za strane goste i koje vrednosti portal prihvata.
- Pitanje 4: koji gosti ne podležu prijavi i ko je obveznik po jedinici.
- Pitanje 8: koje uloge smeju da pozovu izvoz sa punim brojem dokumenta i da ga štampaju.

Iz plana recepcije ostaju otvorena i pitanja 1 (cena nadogradnje u drugi tip sobe, do odgovora R3 važi), 2 (gost koji
stigne posle zatvaranja dana, do odgovora R6 važi) i 4 (sme li `receptionist` da produži boravak; trenutno sme).
