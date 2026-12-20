# Faza 4i: iCal sinhronizacija kalendara, izveštaj

Grana `phase-4i-ical` (osnova `68a96c6`), plan `docs/superpowers/plans/2026-12-19-phase-4i-ical-sync.md`, ugovor
`docs/contracts/ical.md`. Spajanje u `master`, deploy i sve na NAS-u rade se samo uz vlasnika. Ovaj izveštaj ne tvrdi ništa
što nije prošlo kroz CI; šta nije provereno piše ispod. Testovi dodati u poslednjem koraku (zatvaranje faze) još nisu
prošli CI.

## Šta je gotovo

Kad gost rezerviše jedinicu na Booking.com-u, Airbnb-u ili Vrbo/Expedia-i, ta jedinica je kod nas zauzeta za te noći, bez
channel managera i bez troška po objektu. Radi samo uvoz; izvoz je izgrađen u šemi, ali isključen.

| Zadatak | Sadržaj |
|---|---|
| 1 | Sopstveni parser `.ics` (RFC 5545 podskup, bez zavisnosti), 17 sintetičkih fikstura |
| 2 | Pravilo oslobađanja (čista funkcija): 2 čista povlačenja i 60 min, 3 prazna povlačenja, `CANCELLED` odmah, `304` nasleđuje čistoću tela |
| 3 | Bezbedno povlačenje: SSRF lista adresa, provera cele liste, konekcija na proverenu adresu, ručna preusmerenja, tajmer 15 s, 2 MiB |
| 4 | Migracija `0031`, tabele `ical_feed`, `ical_event`, `ical_block_link`, `ical_conflict`, rute feed-ova, `webcal://` u `https://` |
| 5 | Posao povlačenja (zakup feed-a, backoff, ručno osvežavanje) i usklađivanje kalendara kroz `UnitBlocksService` |
| 6 | Pretvaranje blokade u rezervaciju (`POST /ical/events/:feedId/:key/convert`), konflikt „Otkazano na kanalu?", veza se vraća kad se događaj vrati |
| 9 | Kalendar recepcije: traka bloka sa kanala, oznaka konflikta na boravku, baner sa konfliktima i zastarelim feed-ovima, `GET /ical/conflicts`, `POST /ical/conflicts/:id/resolve` |
| 10 | Stranica `/podesavanja/ical`: lista feed-ova, osvežavanje, pauza, promena adrese, brisanje, uputstva po kanalu (sva označena kao neproverena) |
| 11 | Ugovor `docs/contracts/ical.md`, odeljak u `docs/contracts/admin-panel.md`, pasus u `CLAUDE.md`, provera ruta i ovaj izveštaj |

Zadaci 7 i 8 (poruka `ical.export`, hub ruta) nisu rađeni: izvoz čeka javnu adresu huba. Dok je isključen
(`ICAL_EXPORT_ENABLED = false`), pravljenje i rotacija tokena vraćaju `409 ical_export_unavailable`.

## Odluke vlasnika (20.12.2026)

1. Kanal bez iCal opcije: veza se isključuje. Nema ručnog `.ics` i nema čekanja na channel manager.
2. Prekid duži od 30 min: zadržava se poslednje stanje, ništa se ne zatvara. Feed je `stale` (`ICAL_STALE_MS`, 30 min),
   recepcija vidi „zastarelo od …" na feed-u, na kalendaru i u baneru. Plan je imao 6 h.
3. Istek licence ili isključen `hotel.channels`: blokovi ostaju, povlačenje staje.
4. Modul je `hotel.channels`.
5. Feed je po jedinici, i za tip sa više jedinica (menja R5: nema `ical_unit_type_shared`). Test dokazuje da blok jedne
   jedinice ne zatvara drugu jedinicu tipa.
6. Izvoz čeka domen ili VPS; prva iteracija je samo uvoz.

## Odluke R1–R11 i cena ako su pogrešne

| # | Odluka | Cena ako je pogrešna |
|---|---|---|
| R1 | Uvoz povlači `hotel-api`, izvoz služi hub | kad hotel nema interneta, uvoz stoji |
| R2 | Spoljna zauzetost je `unit_block` sa razlogom `channel`, kroz `UnitBlocksService` | ručni blok preko njega dobija 409 `block_overlap` |
| R3 | Oslobađanje tek posle praga, nikad na jedno povlačenje | otkaz na kanalu otvara noć sa kašnjenjem 45–75 min; dupla rezervacija ne nastaje |
| R4 | Izvoz bez eha po paru (jedinica, kanal) | nije izgrađeno |
| R5 | Izmenjeno: feed po jedinici | nema |
| R6 | Modul `hotel.channels`, manifest ostaje `0.1.0` | iCal kao zaseban modul traži novi ključ i zadatak u Admin Panelu |
| R7 | Izmenjeno odlukom vlasnika 20.12.2026: istekla licenca zaustavlja i posao i ručno osvežavanje, blokovi ostaju | `ical.refresh` nije u `SAFE_MODE_ALLOWED`; vraćanje je jedna stavka plus testovi |
| R8 | Bez automatskog zatvaranja; upozorenje | dupla rezervacija u prozoru prekida, vidi se na kalendaru |
| R9 | Sopstveni parser, `RRULE` se ne razvija (`rrule_ignored`) | ponavljajući događaji pokriveni samo prvom pojavom |
| R10 | Pretvaranje u rezervaciju sa `source = 'ota'` i `externalId = 'ical:<feed>:<ključ>'` | bez toga nema check-in-a za tog gosta |
| R11 | iCal ili channel manager po paru (jedinica, kanal) | pravilo je u fazi 4 (Task 2, mapiranje); ovde nije proveravano |

## Provera ruta i ugovora (zatvaranje faze)

- Svaka `/ical/*` ruta je klasifikovana. Novi test u `test/licensed-routes.e2e-spec.ts` navodi svih devet ruta sa modulom
  `hotel.channels` i tačnom akcijom (`ical.view`, `ical.manage`, `ical.refresh`, `ical.convert`); ruta bez anotacije pala bi
  i na postojećem testu „every route has @LicensedAction or @Unlicensed".
- `SAFE_MODE_ALLOWED` ima tačno `ical.view` (`safe-mode.ts`); `licence.guard.spec.ts` (`ical.refresh`, `ical.manage`,
  `ical.convert` su na listi zabranjenih) i `manifest.spec.ts` (test „exactly ical.view in safe mode") su usklađeni sa tim.
- `product/manifest.json` i `pnpm-lock.yaml`: u granici faze 4i (`git diff 68a96c6 HEAD`) prazni. Poređenje sa `master`
  nije prazno, ali ne zbog faze 4i: grana je nastala iz grane faze 3, koja još nije u `master`-u. Razliku čine
  `pnpm-lock.yaml` (commitovi faze 3 `24f0896`, `38907ce`, `7e4cf20`: vendorovani `@platform/*` paketi, hosted CI) i
  jedan red opisa modula `hotel.channels` u manifestu (`011910e`, pre faze 4i). Faza 4i nije dodala zavisnost i manifest
  ostaje `0.1.0`.
- Staging: plan instalacije mora da nosi `hotel.channels` (`docs/contracts/admin-panel.md`). Nema novog zahteva za Admin Panel.

## Otvorena pitanja

1. **`ical.refresh` u sigurnom režimu: rešeno.** Vlasnik je 20.12.2026 odlučio da istekla licenca zaustavlja i ručno
   osvežavanje. Stavka je izbačena iz `SAFE_MODE_ALLOWED`, a `refreshNow` sam proverava licencu (`403 licence_expired_refresh`).
2. **Mejl `reservation_cancelled` za pretvorene rezervacije.** Potvrdu za pretvorenu rezervaciju ne šaljemo (gost je dobio
   potvrdu od kanala), ali otkaz iz recepcije i dalje šalje gostu `reservation_cancelled`. Da li i njega preskočiti?
3. **Stvaran `.ics` po kanalu.** Vlasnik nije dao nijedan. Fikstre su sintetičke, uputstva po kanalu su označena „Neprovereno
   za vaš nalog". Treba po kanalu i objektu: da li opcija postoji, gde je u meniju, izvozi li kanal jedan `.ics` po
   jedinici, i očišćen primer. Ako parser ne može da pročita stvaran feed, jedini kandidat je `ical.js`, uz izmenu
   `pnpm-lock.yaml` samo uz odobrenje.
4. **Izvoz čeka domen.** `hotel-hub-web` na NAS-u je samo na LAN-u, pa kanal ne vidi link. Taskovi 7 i 8 idu kad hub dobije
   javnu adresu; redosled deploy-a tada je hub pa instalacija.
5. **Staging snimci čekaju plan i pretplatu.** Snimci ekrana faze 4i traže da plan staging instalacije nosi
   `hotel.channels`; dok to vlasnik ne doda u Admin Panel, stranica `/podesavanja/ical` i baner se ne vide.
6. **Pi-hole.** Domen kanala može biti blokiran (`0.0.0.0`); feed tada ima grešku `address_not_public`, a vlasnik dodaje
   domen na whitelist.

## Završni pregled: popravke (jedan talas)

1. **Zaostatak feed-ova.** Tik je povlačio najviše 2 feed-a u minutu, pa je 30+ feed-ova zaostajalo. Sad tik zakupljuje po 3
   dospela feed-a (`SKIP LOCKED`, povlače se istovremeno) dok ne istekne budžet od 30 s ili ne stigne do 30 povlačenja; feed
   se u jednom tiku povlači jednom. SSRF provere i rok od 15 s po povlačenju su nepromenjeni. Test: 25 dospelih feed-ova su
   svi povučeni u jednom tiku.
2. **Ruling: blok sa kanala ne sme da ostane zarobljen bez modula.** Vlasnik nije mogao da odluči, pa je odlučeno ovako:
   `block_managed_by_ical` (ručno brisanje) i `unit_has_ical_blocks` (deaktivacija i promena tipa) važe samo dok je
   `hotel.channels` licenciran (`LicenceService.isModuleEnabled`: VALID ili GRACE sa modulom). Bez modula posao ne radi, pa bi
   blok koji je ostao bio zauvek zaključan; zato ga recepcija sme obrisati ručno, a deaktivacija jedinice daje običan
   `unit_has_blocks`. Cena ako je pogrešno: dok je modul isključen, brisanje bloka otvara noć koju kanal i dalje drži, pa je
   dupla rezervacija moguća; to je ista odluka vlasnika 3 (blokovi ostaju, ali se ne drže silom). Test dodat.
3. **Blokovi na kraju horizonta.** Događaj koji ide preko `danas + 730` seče se na horizontu koji se pomera za dan, pa je
   usklađivanje svaki dan skidalo i pravilo isti blok (promena u kalendaru i auditu). Sad se blok odsečen na ranijem kraju
   (do 30 dana kraći, `ICAL_HORIZON_SLACK_DAYS`) smatra istim. Test: prelaz dana ne menja id bloka i ne piše nijedan audit red.
4. **`MAX_BLOCK_NIGHTS` (366) naspram 730 noći.** Ograničenje je samo u `create()` (unos korisnika); `createInTx` ga nema, pa
   blok kanala sme do horizonta. Docstring je ispravljen, ponašanje nije menjano.
5. **Feed neaktivne jedinice.** Upit za dospele preskače neaktivne jedinice. Otvoreni konflikti takve jedinice ostaju dok se
   jedinica ne uključi ili feed ne obriše (poznato, nije rešavano).
6. **Pretvaranje događaja čija je rezervacija otkazana.** Umesto 201 sa mrtvom rezervacijom, vraća se
   `409 ical_reservation_cancelled` (poruka dodata u web). Isti događaj se ne pretvara dvaput (isti `externalId`); recepcija
   pravi novu rezervaciju ručno. Kalendar takav događaj već ne nudi, jer je vezan za rezervaciju (`reservation_id IS NULL`
   uslov). Test dodat.

Poznato, bez popravke u ovom talasu:
- Ručno osvežavanje u sigurnom režimu: zatvoreno odlukom vlasnika (više ne postoji), pa ne može da vrati ručno obrisan blok.
- Pauziran feed drži svoje blokove bez upozorenja: stanje `paused` ima prednost nad „zastarelo", pa baner pauzirane feed-ove
  preskače, a blokovi sa poslednjeg povlačenja ostaju na kalendaru.
- Pauziranje usred povlačenja: popravljeno u koraku pre spajanja PR #6 (vidi dole), `apply` pod zaključanim redom feed-a vidi `enabled = false`.
- Housekeeping u kalendaru dobija `channels` i `icalConflict` na trakama. To nisu lični podaci, ali ugovor to ranije nije
  pominjao; `events` (feedId i ključ) ne dobija.
- Testovi iz ovog talasa i `tsc` nisu pokrenuti na računaru; CI još nije video ove izmene.
## Ispravke pre spajanja PR #6 (nezavisni pregled)

1. **Istekla licenca zaustavlja i ručno osvežavanje** (odluka vlasnika). `ical.refresh` je izbačen iz `SAFE_MODE_ALLOWED`.
   `refreshNow` proverava istu licencu kao posao (`pullsAllowed`) i vraća `403 licence_expired_refresh` pre bilo čega drugog.
   Web: poruka u `messages.ts`, dugme „Osveži sada" je isključeno van punog režima. Testovi (`ical-sync.e2e-spec.ts`):
   istekla licenca i `hard_lock`, oba proveravaju da se ne zove URL (`calls` ostaje 1) i da blokovi ostaju.
   Šta pada bez provere: bez izbacivanja iz `SAFE_MODE_ALLOWED` pada assert `[403, 'safe_mode_blocked']` (ruta bi vratila 200) i
   `licence.guard.spec.ts`; bez provere u `refreshNow` pada assert `rejects.toMatchObject({ code: 'licence_expired_refresh' })`
   (poziv servisa direktno, mimo guarda). Ovo nije potvrđeno mutacijom, samo čitanjem testa.
2. **Pauziran ili obrisan feed tokom povlačenja.** `apply` čita `enabled` pod zaključanim redom feed-a i odbacuje telo; red
   zadržava `next_pull_at` iz pauze, a zakup se skida. Test: pauza usred povlačenja, bez blokova, bez događaja, isti `next_pull_at`.
3. **IPv6 opsezi** u `safe-fetch.ts`: dodati `fec0::/10`, `100::/64`, `2001:2::/48`, `2001:10::/28`, `2001:20::/28`, `3ffe::/16`,
   `5f00::/8`, `3fff::/20`. Tabela u `safe-fetch.spec.ts` ima blokirane adrese i susedne javne kao pozitivne kontrole.
4. **Preporuke.** Dokumentovano: osvežavanje vraća `200` sa statusom `failing` (`docs/contracts/ical.md`). `rrule_ignored` kao
   konflikt za recepciju NIJE urađen: `ical_conflict.kind` ima CHECK bez takve vrste, a migracija `0031` se ne sme menjati
   (otisak), pa traži novu migraciju. Upozorenje ostaje u `warnings` feed-a.
5. Testovi i `tsc` nisu pokrenuti na računaru; CI još nije video ove izmene.

## Pregledani minori (ostavljeni)

- Nema testa za konflikt koji je počeo pre danas: dodat je u ovom koraku (`ical-sync.e2e-spec.ts`, konflikt `manual_block`
  ostaje isti red kroz promenu dana, `detected_at` sačuvan). Nije pokrenut.
- Parametar `dirty` u `ical-sync.e2e-spec.ts` je zaklanjao `events`: parametar je preimenovan u `list`.
- Lista 18 kodova grešaka u web testu (`FAILURE_LABELS`) prepisana je ručno; novi kod u `safe-fetch.ts` ili poslu se u njoj
  neće pojaviti sam.
- `ICAL_STALE_MS` postoji dvaput: u API-ju je izvor, a web prag preuzima iz statusa. Vrednost 30 min treba držati na jednom
  mestu ako se menja.
- Bez prikaza na 375 px u pregledaču: traka bloka od jedne noći je oko 36 px i prikazuje skraćeno ime kanala (puno ime je u
  `title` i u imenu dugmeta).

## Šta nije provereno

- **Mutacioni dokazi su odloženi.** Planom su obavezni za SSRF, heš tokena, pravilo oslobađanja, licencu, ulogu, tenanta i
  curenje tajne (ukloniti proveru, push, CI mora pasti na imenovanom testu, pa `git revert`). U ovom koraku nisu rađeni
  jer traže previše pushova. Imenovani testovi iz izveštaja zadataka 2, 3, 5 i 6 su napisani, ali nijedna mutacija ih nije
  potvrdila. Pragovi oslobađanja, SSRF provere i provera licence zato nemaju dokaz da test pada bez njih.
- Stvarna konekcija preko `https.request` sa pravim socketom: testovi koriste lažni transport.
- Izvoz (R4, poruka `ical.export`, hub ruta, ugovorni test): nije rađen.
- Rad na stvarnim feed-ovima kanala i izvoz pod stvarnim kanalom.
