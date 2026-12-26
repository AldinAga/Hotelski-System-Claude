# e-Turista: uvođenje prijave gostiju

Izvori: `docs/contracts/eturista.md`, `docs/superpowers/plans/2026-12-23-recepcija-gap.md` (Task 8–10),
`docs/specs/2026-10-10-hotel-system-design.md` (§5.4, §7, §9, §13.1). Ovaj dokument ne menja kod ni ugovor.
Gde nešto o portalu ne znamo, piše „nepotvrđeno".

## 1. Cilj i stanje

Cilj je da recepcija za svakog gosta ima status prijave i odjave na e-Turistu, listu za ručni unos sa svim poljima
koja portal traži i upozorenje pri zatvaranju dana kad ostane neposlato.

Gotovo je Task 8: migracija `0039` (polja gosta: pol, datum rođenja, državljanstvo, vrsta i broj dokumenta, adresa;
na `stay_guest` dva statusa `pending`, `sent`, `failed`, `not_required`, reference i napomena), unos kroz
`PATCH /guests/:id`, broj dokumenta zapečaćen i nikad vraćen API-ju, privatnost polja u auditu i za ključ
automatizacije.

Nije urađeno: Task 9 (servis i rute liste i izvoza, označavanje po gostu, hook pri prijavi i odjavi, brojač na
poslovnom danu) i Task 10 (ekrani u recepciji). Do Taska 9 svaki novi `stay_guest` je `pending`, a ništa ga ne
pomera. Slanje ka portalu ne postoji. Spec §13.1 predviđa prvo `ExportProvider` (ručni unos), a `WebServiceProvider`
tek kad stigne dokumentacija.

## 2. Šta treba od vlasnika pre koda

Pitanja 1–4 blokiraju konačan spisak polja i pravila u Tasku 9. Ostala ne blokiraju prvu verziju, ali treba da se
zna kad će se rešavati.

1. Pristup portalu i dokumentacija. Da li ministarstvo daje proizvođaču softvera web servis (API) i test nalog, ili
   postoji samo ručni unos i uvoz fajla? Spec tvrdi da servis postoji, ali nema javne dokumentacije; to je
   nepotvrđeno. Ako postoji uvoz fajla, treba format (kolone, kodiranje, primer). Potrebno je zato što izvoz u
   Tasku 9 mora da odgovara onome što portal prima. Blokira: oblik `ExportBundle`, a bez API-ja nema
   `WebServiceProvider`.
2. Pravni osnov i rokovi. U kom roku se gost prijavljuje i odjavljuje (24 sata je pretpostavka, nepotvrđeno), računa
   li se od dolaska ili od ulaska u objekat, i šta važi za odjavu. Potrebno je da lista pokaže hitnost i da
   upozorenje na poslovnom danu ima pravi prag. Blokira: pravilo „zakasnelo" na listi i tekst upozorenja.
3. Obavezna polja. Koja su obavezna za domaće goste, a koja za strane, i koje vrednosti portal prihvata (pol,
   vrste dokumenta, državljanstvo, oblik adrese). Potrebno je da `missingFields` bude tačan za oba slučaja. Blokira:
   izračunavanje `missingFields` i moguća nova migracija ako se vrednosti razlikuju od onih u `0039`.
4. Ko podleže prijavi. Koji gosti ne podležu (npr. domaći gost u domaćoj radinosti, nepotvrđeno) i ko je obveznik
   po jedinici, vlasnik ili operater. Kolona obveznika na `unit` ne postoji. Potrebno je da se `not_required` ne
   postavlja ručno za svakog gosta. Blokira: automatsko postavljanje `not_required` pri prijavi; do odgovora svi
   su `pending`.
5. Ko u hotelu radi prijavu. Recepcija, menadžer ili vlasnik, i ko sme da menja status posle `failed`. Potrebno je
   za uloge na rutama i za to ko dobija upozorenje. Blokira: podelu radnji `eturista.check_in` i
   `eturista.check_out` po ulozi.
6. Šifra objekta u portalu. Vrednost koju portal traži za svaki smeštajni objekat (kod `unit.eturista_object_id`
   već postoji), da li je jedna za ceo hotel ili po jedinici, i da li hotel ima više registrovanih objekata.
   Potrebno je da izvoz grupiše redove po objektu kako portal očekuje. Blokira: grupisanje u izvozu i unos šifre u
   podešavanjima jedinica.
7. Čuvanje podataka. Koliko dugo se čuva broj dokumenta i podaci gosta posle odjave i da li to propisuje zakon ili
   odluka hotela (§9: „rok čuvanja podesiv"). Potrebno je za brisanje po roku. Ne blokira Task 9 ni 10; brisanje po
   roku ostaje van ovog plana.
8. Ko sme da vidi broj dokumenta. Danas ga API ne vraća nikome, a izvoz je jedino mesto gde izlazi. Treba odluka
   koje uloge smeju da pozovu izvoz (predlog: vlasnik, menadžer i recepcija) i smeju li da ga štampaju. Blokira:
   uloge na `GET /eturista/export` i izgled „Štampaj listu".

## 3. Koraci implementacije

Redosled i dokument-izvor su u planu recepcija-gap; ništa se ne dodaje mimo njegovih ruta. Task 8 je gotov, Task 9
mora pre Taska 10.

Task 9, `apps/hotel-api` (pre koda: odgovori na pitanja 1, 3, 4 i 8):
1. Interfejs `ETuristaProvider` i `ExportProvider` (`eturista-provider.ts`), servis sa `queue` i `export`. Izračunavanje
   `missingFields` sledi pitanje 3 i računa se na serveru.
2. Rute `GET /eturista/queue`, `GET /eturista/export`, `POST /eturista/check-in/:stayGuestId` i
   `POST /eturista/check-out/:stayGuestId`, sa pravilima iz plana: nema povratka iz `sent` (409
   `eturista_status_final`), odjava tek posle prijave (409 `eturista_not_reported`), `not_required` traži razlog.
3. Hook u `stay-lifecycle.service.ts`: pri prijavi `pending` za goste boravka, pri odjavi `pending` odjave za goste
   čija je prijava `sent`. Hook nikad ne blokira prijavu ni odjavu (R7). Odjava koristi `licenceIncludes` da radi i u
   sigurnom režimu.
4. `BusinessDayPending.eturistaUnsent` na poslovnom danu, samo uz modul; zatvaranje dana se zbog njega ne odbija.
5. Akcije `eturista.view`, `eturista.check_in`, `eturista.check_out` u manifestu i `safe_mode_allowed` (u sigurnom
   režimu rade `eturista.view` i `eturista.check_out`).

Task 10, `apps/hotel-web` (zavisi od Taska 9): stranica `/eturista` sa izborom dana i vrste, tabela po objektu,
dugmad „Označi kao uneto", „Neuspelo", „Nije obavezno" (uz razlog), „Štampaj listu"; značka statusa i polja dokumenta
u formi gosta; upozorenje na ekranu poslovnog dana; stavka menija samo uz modul i ne za housekeeping.

Uslovi za oba taska:
- Licenca: modul `hotel.eturista` mora biti u planu instalacije; bez njega rute vraćaju 403 `module_not_licensed`.
  Izuzetak je samo hook odjave, koji radi i kad licenca istekne.
- Izolacija: svaki upit nosi `property_id` iz `PropertyContext`; tuđ `stayGuestId` je 404, a lista i izvoz ne smeju
  da sadrže tuđe redove.
- Privatnost: vrednosti polja gosta (pol, datum rođenja, državljanstvo, dokument, adresa) nikad ne idu u log, u
  `audit_log`, u poruku greške ni u poruke gostu. Audit `eturista.mark` i `eturista.export` nose samo ko, dan, vrstu i
  broj redova. Ključ za automatizaciju ostaje bez ovih polja.
- Testovi i mutacije su opisani u planu recepcija-gap; ne menja se `pnpm-lock.yaml`.

## 4. Šta se ne radi dok vlasnik ne odgovori

- Ne gradi se automatsko slanje ka portalu (`WebServiceProvider`, outbox za e-Turistu, ponavljanje). Bez dokumentacije
  i test naloga (pitanje 1) bi bilo pogađanje formata, a pogrešna prijava je pravni problem. Jedino što se gradi je
  ručni unos uz izvoz.
- Ne gradi se kopija podataka gosta van VPS-a (izvoz u spoljne servise, trajni fajlovi na računarima, čuvanje u
  pregledaču). Lista za štampu se prikazuje iz izvoza i ne čuva se.
- Ne dodaju se nova obavezna polja ni vrednosti u migraciji pre odgovora na pitanje 3.
- Ne uvodi se brisanje po roku čuvanja pre odgovora na pitanje 7.
- Ne postavlja se `not_required` automatski za grupu gostiju pre odgovora na pitanje 4.
