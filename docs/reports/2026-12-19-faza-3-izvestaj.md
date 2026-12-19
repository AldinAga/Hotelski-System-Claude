# Faza 3: hub i online rezervacije, izveštaj

Grana `phase-3-hub` (16 zadataka, worktree-ovi `phase-3-t1` … `phase-3-t16`), plan
`docs/superpowers/plans/2026-12-09-phase-3-hub-online.md`. Spajanje u `master`, deploy i uparivanje staginga rade se
samo uz vlasnika. Ovaj izveštaj ne tvrdi ništa što nije prošlo kroz CI; šta nije provereno piše ispod.

## Šta je gotovo

| Zadatak | Sadržaj |
|---|---|
| 1 | Kostur: `apps/hotel-hub` (Nest, 4210), `apps/hotel-hub-web` (Next, 4211), paketi `@hotel/hub-protocol` i `@hotel/site-themes`, meni, šabloni mejla, compose, Dockerfile, akcije i safe mode |
| 2 | Kanal instalacija → hub (WebSocket, ACK/NACK, ponovno slanje), `tenant-cli`, uparivanje sa proverom potpisa licence, moduli tenanta preko Admin Panela |
| 3 | `hub_link` u hotel-api: uparivanje, izlazno sanduče po toku, povezivanje sa backoff-om |
| 4 | ARI sa monotonom revizijom, hotel i hub |
| 5 | Javni API: pretraga, zahtev, CORS po domenima, rate limit, Turnstile, mejl „Zahtev je primljen" |
| 6 | Red zahteva u recepciji: Potvrdi / Ponudi drugo / Odbij, provera raspoloživosti, dva roka |
| 7 | Galerija (`sharp`, WebP 480–2400, kategorije, obavezan opis, limit `gallery_storage_gb`) |
| 8 | Sadržaj sajta (blokovi, stranice, SR/EN, `website_languages`) |
| 9 | Teme Grand, Atelier, Retreat |
| 10 | Uređivač i pregled za tri ekrana |
| 11 | Objava po verzijama, slike po hešu, povratak na verziju, multi-tenant serviranje, domen sa DNS proverom |
| 12 | Booking stranica, widget, WordPress plugin |
| 13 | IPS QR |
| 14 | Link za plaćanje karticom (probni servis), rezultat kao uplata `card_link` |
| 15 | Guest portal: online prijava, vodič, brisanje podataka na hubu |
| 16 | Završna provera ruta i safe mode-a, rok čuvanja podataka zahteva na hubu, dokumentacija, `smoke-3` |

### Zadatak 16

- `manifest.spec.ts`: privremeni niz `PHASE_3_PENDING_SAFE` je obrisan, provera neiskorišćenih stavki safe mode-a je
  opet tačna jednakost. Nova provera: akcije faze 3 koje rute služe su tačno spisak plana (13 akcija), a od njih su u
  safe mode-u tačno `gallery.view`, `ips.view`, `portal.view`, `request.view` i `site.view`. Preflight N03 pominje
  „15 akcija"; plan navodi 13 i kod ima 13, pa važi 13. `product/manifest.json` nije menjan u fazi 3 (ostaje `0.1.0`).
- `licensed-routes.e2e-spec.ts` već traži anotaciju na svakoj ruti aplikacije, pa i na rutama faze 3; nije menjan.
- Hub briše lične podatke gosta iz zahteva za rezervaciju 30 dana posle prijema (`PUBLIC_REQUEST_DATA_DAYS`), pri
  startu huba i jednom na sat: mejl gostu se briše, a sadržaj zahteva, njegov heš i sadržaj poruke `request.new` se
  prazne. Neodgovorena poruka završava kao neuspela, potvrđena (acked) se samo prazni. Isti ključ posle roka daje 409.
  Zahtevi i ponovno slanje u testu idu kroz HTTP, a samo čišćenje se poziva direktno (pozadinski posao). Test
  proverava: dva stara zahteva očišćena u sve tri tabele i heš obrisan, mlađi netaknut, ključ starog daje 409.
- „Back to top" postoji na svakoj javnoj stranici huba: komponenta `packages/site-themes/src/back-to-top.tsx` (i
  `back-to-top-css.ts`) u tri teme, booking stranica `b/[publicKey]`, plaćanje `placanje/[token]` i `placanje/mock`,
  portal `portal/[token]`, `not-found` i stranica „privremeno nedostupan" (`lib/unavailable-page.ts`); u `hotel-web`
  kroz `AppShell`. Testovi: `back-to-top.test.tsx` (oba paketa) i testovi stranica `b/[publicKey]`, `placanje/[token]`,
  `portal/[token]` i `not-found`, `middleware.test.ts` (stranica „privremeno nedostupan") i `booking-css.test.ts`.
- Test za 30 pretraga u minuti (31. je 429).
- `app-shell.test.tsx`: čekanja idu kroz `act` (RTL `waitFor` i `settle`), bez upozorenja `act(...)` za taj fajl.
- `CLAUDE.md` (odeljak „Faza 3", izuzetak od pravila 415 za upload slika), `.env.example` (`HOTEL_MEDIA_DIR`,
  `HUB_MEDIA_DIR`, Caddy u `HUB_TRUSTED_PROXY`), `docs/contracts/admin-panel.md` (moduli i limiti staging plana),
  `hub-public-api.md` i `hub-protocol.md` (rok čuvanja, Caddy, redosled Turnstile provere).
- `scripts/smoke-3.mjs`: uparivanje, objava, zahtev sa javnog API-ja, potvrda, IPS QR, link za karticu, link portala,
  pa provera da je gost platio i poslao online prijavu. Pokreće ga samo vlasnik; ostavlja prave podatke i to piše.
  Skripta nikad nije izvršena (nema staging huba); proverena je samo sintaksa (`node --check`).

## Šta nije provereno

- Staging sa hubom: `hotel-hub-api-claude` i `hotel-hub-web-claude` nikad nisu podignuti na NAS-u, `smoke-3` nije pokrenut.
- Pravi SMTP huba (`HUB_SMTP_*`): testovi koriste lažni transport.
- Caddy, on-demand TLS i Let's Encrypt: postoji samo primer `infrastructure/hub-vps/Caddyfile`.
- WordPress plugin na pravom WordPress-u: CI ga proverava Node testom (P5).
- Teme, booking stranica, portal i plaćanje na pravim uređajima i na 375 px: samo testovi CSS-a i komponenti.
- „Back to top" na pravim uređajima, sa `prefers-reduced-motion` i u tamnoj temi: postoje samo testovi komponente i CSS-a.
- `sharp` u slici za NAS (linux/amd64 sa glibc): build prolazi u CI-ju, slika na NAS-u nije pokretana.
- Pravi Turnstile na hubu (samo lažni siteverify u testu; pogrešna `action` i 503 nemaju test).
- Kopija baze huba pre migracija: `backup-db.sh` kopira samo bazu instalacije.
- Usklađivanje licence sa Admin Panelom je otvoreno na zasebnoj grani `phase-3-lic`: telo `licenses/check` i
  `clientId` po tenantu, 401/403 Admin Panela kao odbijen kredencijal (ne kao ispad) i pin korenog skupa posle
  rotacije ključa (hotel-api i hub). Dok se ta grana ne spoji, R5 nije završen.
- Dva nova testa Zadatka 16 (tačan spisak 13 akcija i 31. pretraga) su napisana i zelena, ali nisu mutaciono
  provereni; rok čuvanja i safe mode jesu (mutacioni run-ovi u izveštaju zadatka).

## Izostavljeno u fazi 3

Trenutna rezervacija (ostaje samo režim zahteva); zatvaranje na kanalima posle potvrde (faza 4); kod ulaza u portalu
(faza 5); fotografija dokumenta u portalu (traži šifrovano skladište i rok brisanja na obe strane); fiskalni avansni
račun za karticu (uplata `card_link` se evidentira, dokument dolazi sa 1c; po suštini je avans, N37); pravi platni
servis (R1); MinIO i CDN (R3); javni endpointi direktno iz `hotel-api`; `hotel-worker` kao poseban kontejner;
`website_languages` iznad SR i EN u uređivaču; Playwright E2E iz spec §10; hub kao jedna Next aplikacija (§6.2; plan
ima Nest + Next); video na naslovnoj slici (spec §6.1): protokol nema polje, tema ga ne prikazuje, pa nema ni CSP
`frame-src` za youtube-nocookie/vimeo.

## Odluke (R1–R13)

| # | Odluka | Cena ako je pogrešna |
|---|---|---|
| R1 | Samo probni platni servis (`MockPaymentProvider`, HMAC-SHA256) | Pravi servis menja adapter i rutu povratnog poziva; spisak u `hub-protocol.md`, „Pre pravog platnog servisa" |
| R2 | WebSocket preko `ws` | Node 22 briše zavisnost na strani hotela |
| R3 | Slike na disku (`HOTEL_MEDIA_DIR`, `HUB_MEDIA_DIR`), hub iza `BlobStore` | Jedan `S3BlobStore`, heševi ostaju |
| R4 | Uparivanje kodom iz `tenant-cli` uz proveru potpisa licence | Ekran u Admin Panelu je zaseban zadatak |
| R5 | Moduli tenanta iz `licenses/check`, keš 5 min, 24 h poslednji odgovor | Jedna konstanta |
| R6 | Hub ima svoj migrator (kopija) | Dva migratora se mogu razići |
| R7 | Teme kao React paket, isti kod za pregled i sajt | — |
| R8 | Rate limit u memoriji, po (IP, javni ključ) | Više instanci huba traži Redis; na VPS-u `HUB_TRUSTED_PROXY` mora navesti i Caddy |
| R9 | Rokovi zahteva 2 h i 24 h | Jedna vrednost u podešavanjima |
| R10 | IPS QR po NBS standardu | Pogrešan niz banka odbija; jedna funkcija i njeni vektori |
| R11 | Online prijava šifrovana u `online_checkin.payload_enc` do prenosa u goste | Prenos postaje automatski sa 1c; u hotelu se čuva bez roka |
| R12 | Tanak WordPress plugin, provera Node testom | Greška u PHP-u se vidi tek na WordPress-u |
| R13 | DNS provera i `tls/ask` za Caddy | Preuzimanje domena (prvi tenant drži domen) traži odluku vlasnika i zaseban zadatak pre produkcije |

Nova odluka u Zadatku 16: posle 30 dana hub prazni sadržaj i heš zahteva, a red zadržava (`requestId`, ključ, datum,
status). Isti ključ posle toga daje 409 `idempotency_key_reused`. Cena: ponovni pokušaj posle 30 dana traži nov ključ, a
red sa ključem i statusom ostaje zauvek.

## Pretpostavke (P1–P5)

| # | Pretpostavka | Status |
|---|---|---|
| P1 | Faza 6 u `master`-u pre faze 3 | Ne važi. Faza 3 počela od `e62f80c` sa migracijama `0021+`; `0020` ostaje fazi 6. Ko se spaja drugi rešava sukobe (N01). |
| P2 | `@platform/licensing` izvozi proveru potpisa | Važi: hub koristi `acceptKeySet` i `evaluateLicense`. |
| P3 | Zahtev ističe posle 24 h | Važi kao podrazumevana vrednost (`request_expire_hours`). |
| P4 | Polja IPS QR niza | Delimično: SF je `221` (NBS: 189/289 samo za fizička lica); pre prve prave uplate potvrđuje računovođa ili NBS validator. |
| P5 | Runner nema PHP | Plugin proverava Node test; ručnu proveru na WordPress-u radi vlasnik. |

## Otvoreni minori iz recenzija

Zatvoreni pre Zadatka 16 (prva dva provereno u kodu, ostala po izveštajima zadataka i njihovim mutacionim
run-ovima): pretraga vraća najviše 3 slobodne jedinice; mejl „Zahtev je primljen" nosi ime hotela; GET portala nema limit po IP-u; podaci online prijave na hubu se brišu najkasnije 30 dana
posle odlaska; no-show opoziva link portala.

Zatvoreni u Zadatku 16: rok čuvanja zahteva i mejla na hubu; test limita pretrage; `act` upozorenja u
`app-shell.test.tsx`; `HOTEL_MEDIA_DIR` i `HUB_MEDIA_DIR` u `.env.example`; rečenica o 415 u `CLAUDE.md`;
`HUB_TRUSTED_PROXY` i Caddy; redosled Turnstile provere i brojanje rate limita u ugovoru.

Ostaju otvoreni (svesno, sa razlogom):

- Zadatak 5: pogrešna Turnstile `action` i odgovor 503 nemaju test.
- Zadatak 11: preuzimanje domena (odluka vlasnika, gore R13); `live_version` se menja pre ack-a huba; hub nema kvotu
  slika po tenantu; fajl može ostati siroče ako upis u bazu padne; keš dostupnosti sajta 60 s; poruka „Gosti ga vide
  za najviše minut" nije tačna dok instalacija nije spojena sa hubom; dvoslovni slugovi stranica se odbijaju (na
  stagingu proveriti da takva stranica ne postoji).
- Zadatak 12: `loadTurnstile` ostaje „loading" posle isteka; slušaoci se ne uklanjaju; kontrast boje brenda na srednjoj
  svetlini oko 4,1–4,5 i meren prema `#f7f5f2` i u embed-u; lista `STYLED` u testu `booking-css` nema `margin`,
  `width`, `transition` i `box-shadow`; tekst 409 je testiran samo na srpskom; okvirna cena ne zna popuste za 7 i 30
  noći; keš `allowedOrigins` 60 s; 375 px, prave teme, pravi iframe i WordPress nisu gledani.
- Zadatak 14: povraćaj i povlačenje linka ne postoje (ručno, po logu huba); M5–M8 iz recenzije Taska 14 su zapisani
  samo u pregledu tog zadatka i nisu rađeni.
- Zadatak 15: izmena datuma boravka ne obnavlja rok linka portala; sirov token je u `outbox_message.payload` (mejl
  ga nosi); `online_checkin.payload_enc` u hotelu nema rok; dva `RateLimiter`-a u hubu (javni API i portal).
- Zadatak 6: usvojena potvrda ne piše `decided_by`; „Ponudi drugo" nema izbor jedinice.
