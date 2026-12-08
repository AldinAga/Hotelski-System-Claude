# Faza 2 (operativa): završni izveštaj

Datum: 8.12.2026. Grana: `phase-2-operations`, poslata na GitHub, CI prati završni SHA (ispod).
U `master` nije spojeno. Deploy na staging nije rađen. Manifest nije objavljen.

## Šta je gotovo

Zadaci 1–10, spajanje podgrana i jedan talas ispravki posle završne recenzije.

| Zadatak | Sadržaj | Commit-ovi |
|---|---|---|
| 1 | Housekeeping jezgro: zadaci, čistoća, hook pri odjavi (`0014`) | `312ec52..7a2cb72` (CI zelen `0f39635`, `7a2cb72`; mutacija `dc72c1f` crvena) |
| 2 | Spoljne čistačice preko linka (`0015`) | `7a2cb72..58e50c1` (CI zelen `27c6ed0`, `58e50c1`; mutacija `b43bf1d` crvena) |
| 3 | Web: tabla čišćenja i ekran čistačice | `58e50c1..553d00c` (CI zelen `553d00c`) |
| 4 | Održavanje: kvarovi i jedinice van funkcije (`0016`) | `553d00c..6440242` (impl `3f32408`, mutacija `aa561ea` crvena, povratak `6440242`) |
| 5 | Web: ekran održavanja | `6440242..c4150ff` (CI zelen, run `48150695892`) |
| 6 | Veza sa POS-om, strana hotela (`0017`) | `553d00c..a2a1175` na `phase-2-pos` (impl `4075a62`) |
| 7 | Web: uređaji kasa | `a2a1175..3274944` na `phase-2-pos` |
| 8 | Firme i plaćanje na račun firme (`0018`) | `553d00c..281a8a8` na `phase-2-companies` (impl `3cdb3b8`) |
| 9 | Faktura firmi `F-` i SEF sa `NoopSefProvider` (`0019`) | `281a8a8..9b10d8d` na `phase-2-companies` (impl `c8d687c`, jedan krug ispravki) |
| 10 | Web: firme, faktura, SEF | `9b10d8d..48256b9` (CI zelen, run `48145494159`) |
| Spajanje | `phase-2-pos` i `phase-2-companies` u `phase-2-operations` | `9ce98f5`, `6fd31ca` (CI zelen) |

Obim: čišćenje i čistoća jedinica, linkovi za spoljne čistačice, kvarovi sa blokom jedinice, POS kasa koja zadužuje
sobu, firme sa PIB-om, plaćanje na račun firme, faktura firmi i ručno slanje na SEF (bez pravog provajdera).

### Talas ispravki posle završne recenzije (server i dokumenti)

- Faktura firmi više ne računa plaćanje `company_account` kao uplaćeno: „Za uplatu“ je iznos koji firma duguje,
  ostala plaćanja ostaju uplaćena. Račun (`N-`) i dalje računa sva plaćanja.
- Promena ili brisanje firme na rezervaciji je 409 `company_account_in_use` dok postoji neponišteno plaćanje na račun
  firme; provera je pod zaključanom rezervacijom, pa je bez trke sa plaćanjem. Ista firma ostaje dozvoljena.
- Plaćanje `company_account` traži modul `hotel.b2b` (403 `module_not_licensed`, isto kao `book()` i `setCompany()`).
  Stari test „otvoren boravak bez modula plaća na račun firme“ je promenjen u skladu sa tim.
- Komentari: nepromenljivo pravilo zaključavanja u `stay-lifecycle.service.ts` imenuje dve prave zaštite
  (`UnitsService.updateUnit` → `assertNoOpenStays`, `UnitBlocksService.createInTx` → `unit_occupied`); u
  `maintenance.service.ts` je objašnjeno zašto obrnut redosled (`create`: jedinica, pa kvar; `setStatus`: kvar, pa
  jedinica) ne može da dovede do zastoja.
- Testovi: faktura posle nulte neto vrednosti sada dobija `F-2026-000001` (nema rupe u numeraciji); novi test u
  `manifest.spec.ts` drži prefikse akcija faze 2 na njihovim dodatnim modulima i `core: false`; novi e2e za sve tri
  ispravke gore.
- Dokumenti: `docs/contracts/admin-panel.md` (moduli faze 2 u planu, provera na `GET /licence`, otvoren zahtev
  `pos.hotel_link`, manifest ostaje `0.1.0`), `docs/contracts/pos-link.md` (redosled zaključavanja za `void`, svaki
  uređaj sme da poništi svaki račun, preduslov `vatRatesBp`), `CLAUDE.md` (odeljak „Faza 2 — operativa“).
- Web deo talasa ispravki radi drugi agent u istom grafu, njegovi commit-ovi su zasebni.

Brojeve testova daje CI na završnom SHA-u (GitHub Actions, workflow „CI“).

## Šta nije proveravano

- Migracije `0014`–`0019` na stagingu: prošle su samo na CI bazi. `backup-db.sh` radi pre njih, ali nije probano
  vraćanje iz kopije.
- POS strana: ništa u POS repou nije rađeno ni probano; ugovor je samo u `docs/contracts/pos-link.md`.
- SEF provider: postoji samo `NoopSefProvider`, nikad nije pozvan pravi servis.
- Web na 375 px i štampa fakture: nije gledano u pregledaču.
- Token `--selected` u tamnoj temi: nije proveren da li postoji.
- Dugme „Back to top“ (pravilo vlasnika) na 375 px: nije proveravano u pregledaču.

## Šta je namerno izostavljeno

- Foto-potvrda čišćenja, prijava štete i zaliha (nema skladišta fajlova ni multipart prijema; telo je samo JSON do 100 kB).
- Pravi SEF provider (nema dokumentacije).
- Fiskalizacija i e-Turista (faza 1c).
- Praćenje naplate faktura i potraživanja.
- POS strana (zaseban zadatak u POS repou).
- Pozadinski ponovni pokušaji za SEF: samo ručno „Pošalji ponovo“.

## Odluke (Rulings) i odložene sitnice

Svaka sa cenom ako je pogrešna.

### Proces

- R1: zadaci sami guraju `phase-2-operations` i prate CI (testovi se ne mogu pokrenuti na ovom računaru). Cena: više
  pokretanja na zajedničkom NAS runneru.
- R2: `HousekeepingModule` uvozi samo `StaysModule`, da bi se izbegao Nest ciklus. Cena: prerada sa `forwardRef`.
- R3: idempotentnost POS zaduženja koristi postojeće kolone ključa i otiska (`findKey`); dodatni delimični jedinstveni
  indeks `(property_id, source_id) WHERE source_type = 'pos'` je samo zaštita u bazi. Cena: jedan indeks više.
- R4: konkurentni test zaduženja kasa koristi običan `Promise.all` sa većim bazenom veza (POS put ne uzima poslovni dan,
  `raceUnderHeldDay` bi stao). Cena: slabija prepreka, ali zahtevi su stvarno paralelni.
- R5: dokaz mutacijom po zadatku: jedan commit uklanja proveravane zaštite, CI mora da padne, pa `git revert`. Cena: dva
  CI pokretanja više po zadatku zaštite.
- Odluka talasa ispravki: PIB strane firme ostaje srpski (kontrolna cifra, DB CHECK na 9 cifara); migracija `0018` se
  ne menja. Cena ako je pogrešno: strana firma ne može da se unese; popravlja se novom migracijom.

### Zadaci 1–3

- Zastareo komentar o redosledu zaključavanja u `stay-lifecycle.service.ts` (ispravljeno u talasu). Cena: mala.
- Hook odjave je isključen u stanju `EXPIRED` licence (poznato ograničenje, ispod).
- Deaktivirana čistačica zadržava otvorene zadatke (menadžer ih prebacuje). Cena: zadatak može da stoji nepregledan.
- API vraća samo putanju linka, web dodaje svoj origin. Cena: pogrešan link ako se origin pogrešno odredi.
- Polje linka nije `readOnly`; kreiranje i rotacija čistačice bez ključa idempotentnosti; jednokratni prozor se zatvara
  na Escape; greška table se ne briše; dodatni `GET /licence` po školjci; detalji pravila „Back to top“ neproveravani.
  Cena: doterivanje.

### Zadatak 4–5

- Redosled zaključavanja `create` (jedinica, pa kvar) i `setStatus` (kvar, pa jedinica preko `removeInTx`) je obrnut, ali
  bez zastoja; jednolinijski komentar dodat u talasu. Cena: samo komentar.
- Test „modul isključen čuva podatke“ treba da zaseje kvar i blok, pa čita sa isključenim modulom; grana `block_ended`
  nije testirana; razmak i redosled uvoza u `app.module.ts`. Cena: samo test.
- `GET /units` greška tiho krije „Prijavi kvar“; test fokusa čita izvorni tekst (krhko); dugme za slanje se ne gasi kad
  `readOnly` postane tačno dok je prozor otvoren; datum bez `min`; tekst „do <datum>“ (block.to je prvi slobodan dan);
  proveriti `--selected` u tamnoj temi. Cena: doterivanje.

### Zadaci 6–7

- `voidFromPos` ponavlja telo `reverseLine` (zadatak je tražio ponovnu upotrebu). Cena: dva mesta za održavanje.
- Redosled zaključavanja za `void` i `void` na odjavljenom boravku sa otvorenim folijom nisu bili dokumentovani
  (dokumentovano u talasu).
- Neispravan ID uređaja preskače upit u bazu (razlika u vremenu odgovora). Cena: slab bočni kanal.
- `Cache-Control: no-store` proveren samo na nekim rutama. Cena: moguće keširanje odgovora kase.
- Prazan `vatRatesBp` po podrazumevanoj vrednosti pravi svako POS zaduženje 422 (preduslov uvođenja, dokumentovano).
- Escape zatvara prozor sa akreditivom (razmotriti blokadu do kopiranja); polje akreditiva se može menjati bez dejstva;
  obaveštenje se ne briše; dve slabe tvrdnje u testovima; commit e-mail `pos@localhost` (kozmetika, bez force push-a).
  Cena: doterivanje.
- Prihvaćeno: svaki aktivan POS uređaj objekta sme da poništi bilo koji POS račun; revizija beleži uređaj. Cena:
  zloupotreba jedne kase se vidi tek u reviziji.

### Zadaci 8–10

- `setCompany` nije blokirao brisanje firme uz plaćanje na račun firme (ispravljeno u talasu: 409 `company_account_in_use`).
- Nedostaju testovi za reviziju `set_company` i za `reservation_not_editable`; lista firmi nema filter aktivnih;
  deaktivirana firma drži svoj PIB; `PUT` je potpuna zamena (web šalje sva polja). Cena: prerada ili test.
- Test nulte neto fakture nije proveravao da sledeća faktura dobija `F-<godina>-000001` (ispravljeno u talasu).
- Poruka greške SEF-a treba da se skrati kad se pojavi pravi provajder; poziv provajdera je unutar DB transakcije i
  traži vremensko ograničenje pre uključivanja; `GET /documents/:id/sef` vraća 404 `sef_not_submitted` dok nije slato.
  Cena: zastoj transakcije pri sporom provajderu.
- Web: SEF blok se nudi i kad firma ima `sef_enabled=false` (API odgovara 409 `sef_not_enabled`); SEF `POST` ignoriše
  ključ; nema testa za ponovljeno „Izdaj fakturu“ sa istim ključem ni za štampu SEF bloka; nova rezervacija nema izbor
  firme; polje roka plaćanja prihvata `0x10` (API proverava). Cena: UX doterivanje.
- Oznaka `company_account` u `business.ts` ušla je u commit `9b10d8d` (bezopasno).

## Poznata ograničenja

- Hook odjave ne radi u stanju `EXPIRED`: odjava uspeva, ali zadatak čišćenja i prelazak u `dirty` izostaju.
- Deaktivirana čistačica zadržava otvorene zadatke; menadžer ih prebacuje.
- PIB strane firme je samo srpski: kontrolna cifra i DB CHECK na 9 cifara. `0018` je zamrznuta čim se primeni; kad se
  to menja, ide nova migracija.
- Više faktura `F-` po foliju se ne sprečava. Sa pravim SEF-om to znači duple dokumente.
- Svaki aktivan POS uređaj sme da poništi svaki POS račun objekta.
- Plaćanje `company_account` je blokirano bez licence `hotel.b2b`, čak i za boravak koji već ima firmu.
- Faktura firmi ne prikazuje plaćanje na račun firme kao uplaćeno; zatvaranje na račun firme se vidi samo na računu `N-`.

## Tačke za vas

1. Spajanje `phase-2-operations` u `master` (samo uz vas).
2. Deploy na staging: `bash infrastructure/nas/deploy.sh`; pre toga plan staging instalacije mora da nosi
   `hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b` i `hotel.pos_link` (`GET /licence`).
3. Objava manifesta nije potrebna (ostaje `0.1.0`).
4. Zahtev `pos.hotel_link` u POS manifestu i Admin Panelu: zasebni zadaci, samo uz vaše odobrenje.
5. Tri prazna `.md` fajla u korenu Admin Panel repoa nisu iz ove faze i ne diramo ih.
