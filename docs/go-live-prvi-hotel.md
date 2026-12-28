# Šta ostaje do prvog hotela u produkciji

Stanje na `master` (22.12.2026), prema kodu i dokumentima u ovom repou. Testovi se na računaru ne pokreću; prolaz
potvrđuje CI, pa ovaj spisak ne tvrdi ništa o tome da je nešto "radilo" u živom sistemu. Šta nisam mogao da
potvrdim u izvoru, piše kao "nije provereno".

## 1. Spojeno u `master`

Licenca instalacije (hotel-api). Istekla licenca ne ruši recepciju naglo: baner upozorava 14, 7 i 1 dan ranije, a posle
isteka važi `safe_mode` ili `hard_lock` po listi `SAFE_MODE_ALLOWED`. Hotel sam traži obnovu zakupa posle polovine
trajanja, uz razmak 5/10/20/40 min pa 1 h posle neuspeha (`licence.service.ts`, `renewalDue`). Pre toga obnove nije bilo.

`HOTEL_ENV` je obavezan (`production`, `staging` ili `development`), bez njega servis ne startuje. Sa `production`
guard traži tačno `https://admin.ald1n.com`, koren ključeva iz pinovane liste i `HOTEL_SECRET_KEY`. Isto radi hub
(`HUB_ENV`). Adresa Centralnog Admina je jedna konstanta, `PRODUCTION_CENTRAL_ADMIN_URL` u
`packages/hub-protocol/src/production-root.ts`; oba guard-a je uvoze.

Hub i potpisana provera. Hub čita samo potpisan odgovor `POST /v1/licenses/check` (nonce, instalacija, rok od 10 min,
ključ iz poverenog skupa). Verifikaciju radi `@platform/licensing` 0.5.2, vendorovan u `vendor/platform`. Verzija 0.6.1 je
otvoren PR i nije spojena. Hub drži poslednje provereno stanje tenanta do `grace_until`; globalni prekidač od 24 h je
uklonjen (`docs/contracts/admin-panel.md`, "Faza 3"). Samo potpisan `none`, `suspended` ili `expired` zatvara tenanta,
sve drugo je ispad. Proba huba proverava jednog tenanta pri startu i na 5 min, pa se odbijen token ili loš koren vide bez saobraćaja.

iCal uvoz (faza 4i): parser, bezbedno povlačenje, blokade i konflikti na kalendaru, stranica `/podesavanja/ical`.
Izvoz je isključen (`ICAL_EXPORT_ENABLED = false`).

## 2. Otvoreno u kodu

- iCal izvoz, zadaci 7 i 8 (poruka `ical.export`, hub ruta): čekaju javni domen huba. `hotel-hub-web` je danas samo na LAN-u.
- Mutacioni dokazi faze 4i su u toku. Dok nisu gotovi, za SSRF proveru, pravila oslobađanja, heš tokena i proveru licence
  nema dokaza da test pada bez njih (`docs/reports/2026-12-20-faza-4i-izvestaj.md`).
- hotel-api još ima sopstveni klijent `central-admin.client.ts` i `key-chain.ts`, a hub već koristi kit za verifikaciju
  potpisa. Zamena ih kitom je otvorena. Nije provereno šta tačno kit pokriva od toga.

## 3. Čeka vlasnika

- **Produkcioni koren ključeva.** Lista `PRODUCTION_ROOT_PUBLIC_KEYS` u `production-root.ts` nosi od 2026-12-26 jedini
  produkcioni koren (potvrdio vlasnik); posle rotacije u Admin UI novi ključ ulazi u listu uz commit i novu sliku. Javni ključevi su iz `GET https://admin.ald1n.com/v1/keys`. Isti potpisan
  izlaz, kao base64 u jednom redu, ide u `HOTEL_ROOT_KEYSET` i `HUB_ROOT_KEYSET`. Zatim commit i nova slika.
- `HUB_CENTRAL_ADMIN_TOKEN` (`hosted_service` token proizvoda `hotel` iz produkcionog Centralnog Admina), `HUB_INTERNAL_TOKEN` i
  `HOTEL_SECRET_KEY`. Aktivacioni kod instalacije, uz plan koji nosi limite `rooms` i `users`.
- Javni domen huba (za iCal izvoz, booking i guest portal). Bez njega gost ne vidi ništa spolja.
- Stvaran `.ics` po kanalu (Booking.com, Airbnb, Vrbo). Fikstre su sintetičke, a uputstva po kanalu piše "neprovereno".
- Staging: plan instalacije mora da nosi `hotel.channels` i druge dodatke, a pretplata mora biti aktivna. Bez toga snimci ekrana
  i `/podesavanja/ical` se ne vide.
- Deploy na staging. `deploy.sh` ne dovršava web korak dok Docker na NAS-u odbija port 4201: recepcija radi na 4202, a povratak
  traži restart Container Managera u dogovoreno vreme (`CLAUDE.md`).
- SMTP ključevi za potvrde rezervacija, i odluka o Turnstile ključevima (isključen dok nema oba). Nije provereno da li su za
  prvi hotel obavezni.

## 4. Čeka druge sesije

- Adresa Centralnog Admina iz jednog polja pri instalaciji. Predlog je u `docs/produkcija-licenca.md` ("Predlog (nije
  implementirano)"); traži odobrenje vlasnika i odluku gde lista živi, jer slabi guard.
- Telegram alarm za hub `/health`. U ovom repou ga nema, pa ne znam ni u kom je stanju.

## 5. Rizici

- **Hub `/health` 503.** Vraća 503 `licence_never_verified` kad tenanti postoje, a nijedan nema potpisom proveren red. Posle
  migracije `0009` to je stanje svakog hub-a koji već ima tenante, do prve uspele provere. Prva 3 min posle starta je 200.
  Proba pri startu to zatvara čim prva provera uspe (vreme nije mereno), ali ako Centralni admin još nema potpisanu proveru (Admin Panel PR #45
  ili noviji), 503 ostaje. Opisano u `docs/produkcija-hub.md`, "Prvo puštanje: `/health` 503 `licence_never_verified` je očekivan".
  Nov hub bez tenanta vraća 200.
- **`deploy.sh` korak 10 i `hub-health.sh` nikad nisu pokrenuti na NAS-u** (izveštaj `2026-12-21-nalazi-pregleda.md`, "nije pokretano
  na NAS-u"). Skripta se izvršava na NAS-u preko SSH-a i zove `curl` prema `127.0.0.1:4210`. Nije provereno da `curl` postoji tamo.
  Test radi samo sa lažnim `docker` i `curl`. Prvi pravi deploy može da padne baš na ovom koraku, posle uspešnog starta.
  Produkcija ovu skriptu ne koristi: tamo je provera ručna (`curl` na hostu, 4 min posle starta).
- **Guard adrese.** Svaka druga vrednost od `https://admin.ald1n.com` u produkcionom env fajlu zaustavlja start. Env fajl
  prepisan iz `.env.example` nosi staging adresu i zato pada. `CENTRAL_ADMIN_URL` mora biti prazan ili tačna produkciona adresa.
  Promena adrese je izmena koda i nova slika.
- **`installation_id` u hubu i `installation.id` u Admin Panelu.** Izveštaj o potpisanoj proveri to tvrdi iz čitanja koda Admin
  Panela (`license-issuer.ts`). Nije proveren na živoj instalaciji. Ako se razlikuju, potpisan `none` zatvara tenanta.
- Kopija obe baze pre prvog starta nove slike nije automatska za produkciju (`backup-db.sh` radi samo u `deploy.sh`). Prvo
  zatvaranje poslovnog dana i migracije se ne mogu poništiti drugačije.

## Predlog sledeća tri zadatka

Procene su procene, u danima rada agenata, bez provere sa vlasnikom. Ne uključuju čekanje na spoljne strane.

**Recepcija.** Prolaz kroz svakodnevni tok na stagingu (rezervacija, prijava, folio, odjava, zatvaranje dana) sa pravim osobljem
i ispravke onoga što se pokaže. Već postoje `reservations`, `stays` (`stay-lifecycle.service.ts`), `calendar`, `business-day`
i `night-audit` u hotel-api i ekrani `kalendar`, `rezervacije`, `folio`, `poslovni-dan` i `zahtevi` u hotel-web. Šta recepciji
nedostaje nije provereno, jer nema liste primedbi osoblja. Procena: 4 do 6 dana.

**Naplata i fiskal.** Danas folio izdaje samo nefiskalne dokumente (`N-` račun, `P-` pro forma, faktura firmi), a SEF je
`NoopSefProvider` koji uvek vraća "SEF nije konfigurisan". `legal-profile.service.ts` zna režim fiskalizacije i javlja
`fiscalNotice: 'not_available_yet'`. U hotel-api nema fiskalnog provajdera i nema zavisnosti `@platform/fiscal-rs`, koji
specifikacija (§13.2) predviđa. Nije provereno da li taj paket postoji u registru. Pre puštanja traži proveru ESIR-a kod Poreske
uprave i potvrdu knjigovođe (§12.7). Procena: 8 do 12 dana, od čega veći deo zavisi od paketa i sertifikacije.

**Izveštaji.** Postoje (ispravka ranijeg navoda da ih nema). hotel-api ima `apps/hotel-api/src/reports`
(`reports.controller.ts`, `reports.service.ts`, `report-csv.ts`) sa četiri rute: `GET /reports/occupancy` (popunjenost,
`hotel.core`, vlasnik, menadžer i recepcija), `GET /reports/revenue` (prihod, `hotel.folio`, samo vlasnik i menadžer),
`GET /reports/tourist-tax` (boravišna taksa, `hotel.folio`; recepcija dobija odgovor bez iznosa) i `GET /reports/daily`
(zatvoreni dani, `hotel.folio`; recepcija bez iznosa). Svaka ruta vraća i CSV sa `?format=csv`. Akcije `report.*` su samo
za čitanje i rade i posle isteka licence (safe mode); suspenzija i opoziv ih zaključavaju. Ekran `/izvestaji`
(`apps/hotel-web/src/app/izvestaji/page.tsx`) prikazuje popunjenost, prihod (samo vlasniku i menadžeru) i boravišnu taksu;
`GET /reports/daily` web za sada ne poziva. Brojke na pravim podacima objekta nisu proverene.
