# Recepcija: izveštaj (stanje 2026-12-27)

Plan: `docs/superpowers/plans/2026-12-23-recepcija-gap.md`. Ugovor: `docs/contracts/reception.md`. Opseg ovog izveštaja je
sužen: e-Turista rute i ekrani (Task 9 i 10) nisu napravljeni jer čekaju odgovore vlasnika.

## Šta je gotovo na `master`-u

| Task | Šta | Pull request |
|---|---|---|
| 1 | Promena datuma boravka sa pregledom cene (`change-dates`, `change-dates-preview`) | #76 |
| 1 (dopuna) | Otvoren kartični link se poništava pri izmeni datuma, dugme i poruke na webu, test | #80 |
| 2 | Premeštanje gosta u drugu sobu istog tipa (`move-unit`), čišćenje obe jedinice | #79 |
| 2 (migracija) | `0035_stay_unit_move.sql` i test nadogradnje | #78 |
| 3 | Kalendar crta premeštene boravke segmentima, trake nose `version` i `unitTypeId` | #111 |
| 4 | Tabla dana: dolasci, odlasci, kasni dolasci, gosti u kući (`GET /front-desk/board`) | #77 |
| 5 | Stranica Rezervacije (`/rezervacije`) sa listama i pretragom | #109 |
| 6 | Promena datuma i premeštanje na stranici rezervacije | #110 |
| 7 | Prevlačenje dodeljenog boravka u kalendaru, uz potvrdu za gosta u kući | #112 |
| 8 | Polja gosta i statusi za e-Turistu (migracija `0039`) | spojen preko #106 (commit označen #91) |
| 11 (ovaj obim) | Spisak ruta recepcije zaključan testom, ugovor, pasus u `CLAUDE.md`, ovaj izveštaj | ova grana |

Task 11 u ovom obimu: test `reception: exactly the routes of this plan…` u `licensed-routes.e2e-spec.ts` proverava tačan
modul i akciju za četiri rute recepcije, 403 `not_activated` bez aktivirane licence i 403 `forbidden_role` za
`housekeeping`, uz pozitivnu kontrolu (receptionist ne dobija 403). Rute e-Turiste nisu u testu jer ne postoje.
`SAFE_MODE_ALLOWED` nema novih stavki.

## Šta nije urađeno

- Task 9: servis, rute, hook pri prijavi i odjavi i brojač „neposlate prijave" na poslovnom danu.
- Task 10: ekrani e-Turiste i značka statusa na gostu.
- Snimci ekrana (Rezervacije, panel datuma, kalendar sa premeštenim boravkom): nema ih; ništa nije otvarano u pregledaču.
- Mutacione provere iz plana nisu rađene u ovoj grani (mutacioni commit, CI pada, `git revert`). Ne tvrdimo da testovi
  padaju kad se provera ukloni; za novi test u `licensed-routes.e2e-spec.ts` to je samo opisano u komentaru.
- Završna recenzija grane sa tri recenzenta (Task 11, Korak 4) nije obavljena.

## Šta nije provereno

Ništa nije pokretano lokalno: nema `pnpm`, Node-a, testova ni Docker-a na ovom računaru. Tipove i test iz ove grane
proverio je samo čitalac. Dokaz je CI na GitHub-u za tačan SHA, i dok ne bude zelen, test u `licensed-routes.e2e-spec.ts`
treba smatrati nepokrenutim. Dodatno nepotvrđeno: da iCal uvoz ne gleda prošle noći premeštenog boravka na novoj
jedinici, da POS pretraga „u kući" posle premeštanja vraća novu jedinicu, i da izvoz za e-Turistu odgovara onome što portal prima.

## Pitanja vlasnika

Iz plana recepcije (važi podrazumevano navedeno do odgovora):

1. Nadogradnja u skuplju ili jeftiniju sobu usred boravka: koja cena važi za preostale noći? Do odgovora samo isti tip sobe (R3).
2. Gost koji stigne posle zatvaranja dana i već je no-show: vraća li se rezervacija ili se pravi nova? Do odgovora nova (R6).
3. Sme li `receptionist` da produži boravak? Trenutno sme, kao pri dodeli jedinice.

Za e-Turistu (`docs/plans/eturista-uvodjenje.md`), blokiraju Task 9 i 10:

4. Da li ministarstvo daje web servis i test nalog, ili postoji samo ručni unos i uvoz fajla.
5. Koja polja su obavezna za domaće, a koja za strane goste i koje vrednosti portal prihvata.
6. Koji gosti ne podležu prijavi i ko je obveznik po jedinici.
7. Koje uloge smeju da pozovu izvoz sa punim brojem dokumenta i da ga štampaju.

## Predlog pasusa za CLAUDE.md (menja samo vlasnik)

Predlog odeljka „Recepcija“ za projektni CLAUDE.md, ako ga vlasnik želi:

- Gde se vidi: `/rezervacije` (dolasci, odlasci, kasni dolasci, gosti u kući, pretraga; API `GET /front-desk/board`). Promena datuma i premeštanje su na stranici rezervacije; u kalendaru se dodeljen boravak prevlači na jedinicu istog tipa.
- Migracije: `0035` (`stay_unit_move`), `0036` (kartični link `link_voided`), `0037`–`0038` (MCP ključevi), `0039` (polja gosta za e-Turistu).
- Nema još: e-Turista rute i ekrani (`/eturista/*`); čekaju odgovore vlasnika (`docs/plans/eturista-uvodjenje.md`). Ugovor: `docs/contracts/reception.md`.
