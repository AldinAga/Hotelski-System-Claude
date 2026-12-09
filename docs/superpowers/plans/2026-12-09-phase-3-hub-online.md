# Faza 3 (hub i online): plan implementacije

> **Za agente:** OBAVEZNA VEŠTINA: koristi superpowers:subagent-driven-development (preporučeno) ili superpowers:executing-plans. Koraci imaju polja `- [ ]`.

**Cilj:** `hotel-hub` (API i web) sa sajtom hotela (teme, uređivač, galerija, objava), booking engine-om (pretraga, zahtev, red za potvrdu na recepciji), widgetom, javnim API-jem i WordPress pluginom, plaćanjem karticom kroz adapter, IPS QR-om i guest portalom.

**Arhitektura:** Dve nove aplikacije, `apps/hotel-hub` (NestJS, port 4210, sopstvena baza `hotel-hub-postgres-claude`) i `apps/hotel-hub-web` (Next.js, port 4211, multi-tenant serviranje sajtova), i dva workspace paketa: `packages/hub-protocol` (jedini izvor ugovora hub ↔ hotel, tipovi, validatori, fiksture) i `packages/site-themes` (teme Grand, Atelier, Retreat kao React komponente; renderuju ih i hub-web i pregled u `hotel-web`). Instalacija sama otvara WebSocket ka hubu (hub nikad ne zove instalaciju), šalje ARI delte, objave sajta i podešavanja, a prima zahteve, rezultate plaćanja i online check-in, uvek sa ACK-om. U `hotel-api` dolaze novi Nest moduli na postojećem obrascu (modul, kontroler, servis, SQL kroz `tx.execute(sql\`…\`)`), migracije `0021`–`0029`.

**Tehnologije:** TypeScript, NestJS 10, PostgreSQL 16, Jest (pravi PostgreSQL), Next.js 15 + Vitest, `ws` (WebSocket; Node 20 nema stabilan klijent), `sharp` (WebP), `nodemailer` u hubu (već postoji u `hotel-api`).

**Spec:** `docs/specs/2026-10-10-hotel-system-design.md` (§3, §4.2 `booking_engine`, `website`, `guest_portal`, `card_payments`, §4.3 limiti `website_languages` i `gallery_storage_gb`, §4.5, §5.4 `booking_request`, §5.7, §6.1–6.5, §7 redovi Kartice i IPS QR, §10, §11 faza 3, §12.3). Obrazac: `docs/superpowers/plans/2026-12-08-phase-2-operations.md`. Izveštaj faze 2: `docs/reports/2026-12-08-faza-2-izvestaj.md`.

## Preduslovi i okruženje

- Rad ide u novi worktree `D:\Claude\Hotelski system-p3`, grana `phase-3-hub-online` od `master`. Worktree-ovi `system-p2*` i `system-p6*` pripadaju drugim sesijama i ne diraju se.
- **Faza 6 nije u `master`-u.** Grana `phase-6-licensing` dodaje migraciju `0020_platform_telemetry.sql` i menja fajlove koje dira i ova faza: `product/manifest.json` (verzija `0.2.0`), `apps/hotel-api/test/manifest.spec.ts`, `src/licensing/licence.service.ts`, `src/start-services.ts`, `src/main.ts`, `src/db/schema.ts`, `src/common/domain-error.ts`, `test/fake-central-admin.ts`, `.github/workflows/ci.yml`, `CLAUDE.md`, `docs/contracts/admin-panel.md`, `apps/*/package.json`, `hotel-web` `nav-links.tsx`, `messages.ts`, `types.ts`. **Pretpostavka P1:** faza 6 se spaja u `master` pre početka faze 3, pa grana kreće od tog `master`-a i prva slobodna migracija je `0021`. Ako se faza 3 spoji prva, migracije ove faze se preimenuju pre prvog commita u `master` (`migrate.ts` sortira po imenu i primenjuje svaki nezabeležen fajl, i stariji od poslednjeg primenjenog, bez odbijanja; staging bi tada dobio `0020` posle `0021+`, što radi samo dok su migracije nezavisne).
- Na računaru nema Docker-a ni `pnpm install`: testovi i `typecheck` idu kroz GitHub Actions (grana `phase-**`). Zadatak je gotov kad je CI zelen za tačan SHA (`https://api.github.com/repos/AldinAga/Hotelski-System-Claude/actions/runs?head_sha=<sha>`).
- **`pnpm-lock.yaml` se menja samo uz odobrenje korisnika** i blokira sve: bez njega `pnpm install --frozen-lockfile` pada čim postoji nova aplikacija. Zadatak 1 traži to odobrenje pre prvog push-a. Postupak generisanja je isti kao za `nodemailer` (commit `a11f99c`); tačan način potvrđuje korisnik.
- Deploy, `deploy.sh`, `publish-manifest.mjs`, izdavanje `hosted_service` tokena u Admin Panelu i sve na NAS-u rade se samo uz korisnika; plan ih ne pokriva osim izmena koda.
- Ne dirati: POS repo, Admin Panel repo, Platform Kit repo, `product/manifest.json` (faza 3 koristi samo module koji već postoje).

## Odluke (Rulings) i pretpostavke

| # | Odluka | Cena ako je pogrešna |
|---|---|---|
| R1 | **Payment gateway (§12.3) nije izabran.** Hub dobija `PaymentProvider` sa jednom implementacijom `MockPaymentProvider` (HMAC-SHA256 potpis povratnog poziva, tajna iz `HUB_PAYMENT_MOCK_SECRET`). Izbor provajdera je zaseban zadatak posle odluke vlasnika. Status naplate: `pending`, `paid`, `failed`, `expired`. | Pravi gateway može tražiti form-urlencoded povratni poziv, 3DS preusmerenje ili potvrdu server–server: menja se adapter i ruta povratnog poziva, model i protokol ne. Ako gateway nudi samo rezervaciju sredstava (garancija bez naplate), dodaje se status `authorized` novom migracijom huba. |
| R2 | Transport je WebSocket preko paketa `ws` (Node 20 nema stabilan WebSocket klijent). | Prelazak na Node 22 briše zavisnost na strani hotela; protokol ostaje. |
| R3 | Originali i WebP veličine slika nastaju u instalaciji (`sharp`), čuvaju se na disku (`HOTEL_MEDIA_DIR`, volume `hotel-media-claude`). Hub čuva slike adresirane po SHA-256 na disku (`HUB_MEDIA_DIR`, volume `hotel-hub-media-claude`) iza interfejsa `BlobStore`; MinIO (§6.2) se ne podiže u fazi 3. | Jedan `S3BlobStore` i kopiranje fajlova; ključevi (heš) ostaju isti. |
| R4 | Instalacija se uparuje sa hubom jednokratnim kodom koji vlasnik softvera pravi CLI komandom huba po klijentu (`tenant-cli create --client-id … --slug …`). Instalacija šalje kod i svoju potpisanu licencu; hub proverava potpis licence korenskim ključevima (`HUB_ROOT_KEYSET`, isti format kao `HOTEL_ROOT_KEYSET`) i da `client_id` licence odgovara klijentu koda, pa izdaje kredencijal (32 nasumična bajta, hub čuva SHA-256, hotel čuva šifrovano kroz `SecretBox`). **Pretpostavka P2:** `@platform/licensing` 0.3.0 izvozi proveru potpisa envelope-a koju hub može da pozove; ako ne izvozi, provera potpisa otpada, a ostaje kod plus `/v1/licenses/check`. | Ako vlasnik želi uparivanje bez CLI-ja, dodaje se ekran u Admin Panelu (zaseban zadatak tamo). |
| R5 | Hub proverava module klijenta preko Admin Panela: `POST /v1/licenses/check` sa tokenom uloge `hosted_service` za proizvod `hotel` (`HUB_CENTRAL_ADMIN_TOKEN`), keš 5 min po klijentu. Kad Admin Panel ne odgovara, važi poslednji poznat odgovor najviše 24 h, posle toga `none`. Zahtev za token ide u `docs/contracts/admin-panel.md`. | Kraći ili duži rok je jedna konstanta (`LICENCE_STALE_MS`). |
| R6 | Hub ima sopstveni niz migracija od `0001` u `apps/hotel-hub/src/db/migrations`. Migrator huba je kopija `apps/hotel-api/src/db/migrate.ts` sa komentarom `shortcut:` (izdvajanje u paket čeka treću upotrebu). | Dva migratora mogu da se raziđu; ispravka u jednom traži istu u drugom. |
| R7 | Teme su paket `@hotel/site-themes`: čiste React komponente koje primaju `SitePackage` iz `@hotel/hub-protocol`. Pregled u uređivaču i javni sajt koriste isti kod. | — |
| R8 | Rate limit javnog API-ja je u memoriji procesa (jedan hub proces), po paru (IP klijenta, javni ključ); IP je `req.ip` uz `trust proxy` samo za adresu `hotel-hub-web` (`HUB_TRUSTED_PROXY`), jer booking stranica i sajt zovu API kroz rewrite i bez toga bi svi gosti delili jedan IP: 30 zahteva za pretragu i 5 zahteva za slanje po minuti. Komentar `shortcut:`; Redis kad hub dobije više instanci. | Više instanci huba deli limit tek sa Redisom. |
| R9 | Rokovi zahteva: posle `request_reply_hours` (podrazumevano 2) gost dobija poruku „još obrađujemo", a meni recepcije oznaku kašnjenja; posle `request_expire_hours` (**pretpostavka P3:** podrazumevano 24; spec ne navodi drugi rok) zahtev ističe i gost dobija poruku. | Jedna vrednost u podešavanjima. |
| R10 | IPS QR: niz polja po NBS standardu (`K:PR|V:01|C:1|R:…|N:…|I:RSD…|SF:…|S:…|RO:…`). **Pretpostavka P4:** tačna polja, `SF` (predlog `289`) i model poziva na broj (`00` + broj rezervacije bez crtica) proveravaju se u dokumentu NBS „Standard IPS QR koda" pre koraka 1 Zadatka 13; test vektori se prepisuju iz tog dokumenta, ne iz pamćenja. | Pogrešan niz banka odbija; ispravka je jedna funkcija i njeni vektori. |
| R11 | Guest portal u fazi 3: online check-in (podaci gostiju, vreme dolaska, prihvatanje kućnog reda) i digitalni vodič. Polja dokumenta stižu u fazi 1c, pa hotel čuva primljene podatke šifrovano u `online_checkin.payload_enc` dok ih recepcija ne prenese u goste. | Kad 1c stigne, prenos u `guest` postaje automatski; podaci se ne gube. |
| R12 | WordPress plugin je tanak (shortcode i Gutenberg blok učitavaju `widget.js`). **Pretpostavka P5:** NAS runner nema PHP, pa CI proverava plugin Node testom (zaglavlje, escape funkcije, nema PHP logike van dozvoljenih fajlova); ako runner ima `php`, dodaje se `php -l`. Ručnu proveru na WordPress-u radi vlasnik. | Greška u PHP-u se vidi tek na WordPress-u; plugin je oko 100 redova. |
| R13 | Domen: hub proverava DNS (A/AAAA ili CNAME ka `HUB_PUBLIC_HOST`) i odgovara na `GET /internal/tls/ask?domain=` za Caddy on-demand TLS. Caddy konfiguracija je primer u `infrastructure/hub-vps/Caddyfile`; na NAS stagingu nema Let's Encrypt-a (portovi 80/443 pripadaju Synology-ju), sajt radi na `http://192.168.1.199:4211/_t/<slug>`. | Ako VPS koristi drugi proksi, menja se samo primer konfiguracije. |

## Globalna ograničenja

- Novac: celobrojne minor jedinice (`@platform/money`), valuta RSD.
- Hotel: svaka poslovna tabela nosi `property_id`, jedinstven `(property_id, id)` i složene strane ključeve, kao `0005`–`0019`. Hub: svaka tabela nosi `tenant_id`, jedinstven `(tenant_id, id)` i složene strane ključeve; svaki upit huba filtrira po `tenant_id` dobijenom iz kredencijala, javnog ključa ili tokena, nikad iz tela, upita ili zaglavlja koje bira klijent. U potpisima servisa huba `tenantId: string` je prvi i obavezan parametar, nikad opcion. Izuzetak je samo tabela `blob` (sadržaj adresiran hešom), čija vidljivost ide kroz `tenant_blob`.
- Test izolacije tenanta radi na HTTP granici (tamo gde se tenant određuje), sa podacima tenanta B koji su stvarno upisani i koje isti zahtev sa ključem B vraća (pozitivna kontrola), pa tek onda tvrdi da ključ A ne vidi B. Mutacija važi samo ako tekst neuspeha imenuje proveru koja je uklonjena.
- Pozadinski poslovi huba (isporuka, provera domena, čišćenje portala) se pokreću u `onApplicationBootstrap` svog modula i staju u `onModuleDestroy`; `main.ts` huba se posle Zadatka 1 ne menja.
- Migracija se ne menja posle prvog commita u `master`; ispravka je nova migracija. Bez `BEGIN`/`COMMIT` i `CREATE INDEX CONCURRENTLY`. Brojevi su dodeljeni unapred (tabela ispod) i ne preuzimaju se između zadataka.
- Bez izmena `src/db/schema.ts` u obe aplikacije: novi kod koristi SQL kroz `tx.execute(sql\`…\`)` (smanjuje sukobe paralelnih zadataka).
- `hotel-api`: svaki kontroler-metod nosi `@LicensedAction(modul, akcija)` ili `@Unlicensed()`. Akcije ove faze: `hub.manage` (`hotel.core`, samo owner); `request.view`, `request.decide`, `widget.manage` (`hotel.booking_engine`); `gallery.view`, `gallery.manage`, `site.view`, `site.edit`, `site.publish` (`hotel.website`); `ips.view` (`hotel.folio`); `card_link.create` (`hotel.card_payments`); `portal.view`, `portal.manage` (`hotel.guest_portal`).
- `safe_mode_allowed`: dodaju se tačno `request.view`, `gallery.view`, `site.view`, `ips.view`, `portal.view` (Zadatak 1). Prijem poruka sa huba radi i u sigurnom režimu (zahtevi se čuvaju), ali `request.decide` je blokiran.
- Hub: isključen modul (odgovor Admin Panela) nikad ne briše podatke. Bez `hotel.website` ili sa statusom `none`/`suspended` sajt prikazuje neutralnu stranicu „Sajt je privremeno nedostupan." (EN „This site is temporarily unavailable."); bez `hotel.booking_engine` pretraga i slanje zahteva su 403 `module_not_licensed`; bez `hotel.guest_portal` i `hotel.card_payments` njihove stranice su 404.
- Svaki neuspeh tokena, javnog ključa ili kredencijala (nepoznat, opozvan, tuđ tenant, istekao) vraća isti status i isto telo; heševi se porede kroz `timingSafeEqual`.
- Ključ idempotentnosti: `key` u telu (`parseKey`) u `hotel-api`; u hubu `key` u telu javnog zahteva i `id` poruke u kanalu. Poruka primljena dvaput se obrađuje jednom.
- Tekst korisniku na srpskom (latinica) sa punim dijakriticima, na javnim stranicama i na engleskom; kodovi grešaka engleski `snake_case`. Tekst sajta je glasom tima („mi"), bez izmišljenih podataka o hotelu.
- Svaka javna stranica huba (tri teme, booking stranica, stranica za plaćanje, portal, „privremeno nedostupan") ima „Back to top": fiksirano dole desno uz safe-area margine, pojavljuje se posle prvog ekrana, `aria-label` na jeziku stranice („Nazad na vrh" / „Back to top"), vidljiv fokus, poštuje `prefers-reduced-motion`, čitljivo u svetloj i tamnoj temi. Svaka nova stranica u `hotel-web` ga dobija kroz `AppShell`.
- Autor koda: `package.json` novih paketa `"author": "Ald1n <https://ald1n.com>"`; zaglavlje WordPress plugina `Author: Ald1n` i `Author URI: https://ald1n.com`.
- `hotel-web`: svaki zadatak drži svoje poruke i tipove u svom fajlu (`src/lib/<oblast>-messages.ts`, `<oblast>-types.ts`) umesto izmene `messages.ts`/`types.ts`; meni je dodat u Zadatku 1.
- Pre sledećeg zadatka: commit, push, CI zelen. Zaštitni testovi (tenant, token, licenca, uloga, potpis, idempotentnost) dokazuju se jednim mutacionim commitom po zadatku: u zasebnom commitu se uklone provere koje zadatak navodi pod „Mutacija", push, CI mora pasti baš na tim testovima, pa `git revert`.

### Migracije

| Zadatak | `hotel-api` | `hotel-hub` |
|---|---|---|
| 1 | `0021_phase3_templates.sql` (CHECK `outbox_message.template`) | `0001_tenants.sql` |
| 2 | — | `0002_sync.sql` |
| 3 | `0022_hub_link.sql` | — |
| 4 | `0023_ari.sql` | `0003_ari.sql` |
| 5 | — | `0004_public_requests.sql` |
| 6 | `0024_booking_requests.sql` | — |
| 7 | `0025_gallery.sql` | — |
| 8 | `0026_site_content.sql` | — |
| 11 | `0027_site_publish.sql` | `0005_sites.sql` |
| 14 | `0028_card_links.sql` | `0006_payments.sql` |
| 15 | `0029_online_checkin.sql` | `0007_portal.sql` |

### Talasi i paralelizacija

| Talas | Zadaci | Zavisi od | Zašto ne dodiruju iste fajlove |
|---|---|---|---|
| 0 | 1 | — | Postavlja sve zajedničke fajlove (protokol, registracija modula, meni, šabloni mejla, compose, Dockerfile). |
| 1 | 2, 3, 7, 8, 9, 13 | 1 | 2 samo `apps/hotel-hub/src/sync`, `tenants`; 3 samo `apps/hotel-api/src/hub-link`; 7 `src/gallery` + `http.ts`; 8 `src/website/content*`; 9 samo `packages/site-themes`; 13 `src/folio/ips*` i jedna web komponenta. |
| 2 | 4, 6, 10 | 4: 2, 3 · 6: 3, 8 · 10: 7, 8, 9 | 4 `hub-link/ari*` i hub `ari`; 6 `src/booking-requests` i web `zahtevi`; 10 web `sajt`. |
| 3 | 5, 11, 14, 15 | 5: 2, 4 · 11: 2, 3, 7, 8, 9 · 14: 2, 3 · 15: 2, 3 | Svaki ima svoj hub modul, svoju rutu u `hotel-hub-web` i svoj modul u `hotel-api`. |
| 4 | 12 | 5, 9 | Booking stranica i widget u `hotel-hub-web` koriste temu i javni API; čeka talas 3 jer deli `hotel-hub-web` rute sa 11, 14 i 15 samo kroz `layout.tsx` iz Zadatka 1, pa može i u talas 3 ako se 5 završi ranije. |
| 5 | 16 | sve | Zaokruživanje. |

Zajednički fajlovi koje menja samo Zadatak 1: `apps/hotel-api/src/app.module.ts`, `src/licensing/safe-mode.ts`, `src/start-services.ts`, `src/mail/templates.ts`, `apps/hotel-hub/src/app.module.ts`, `apps/hotel-hub-web/src/app/layout.tsx`, `apps/hotel-web/src/components/nav-links.tsx`, `apps/hotel-web/src/components/reservation-detail.tsx` (ugrađuje `ips-qr.tsx`, `card-link-button.tsx`, `online-checkin-panel.tsx` kao prazne komponente koje Zadaci 13–15 pune), `packages/hub-protocol/src/*`. Meni podešavanja je u `nav-links.tsx` i `app-shell.tsx`; Zadatak 1 dodaje u oba linkove `/podesavanja/hub`, `/podesavanja/online`, `/podesavanja/vodic`, `/sajt`, `/sajt/galerija`, `/zahtevi`. Ljušture iz Zadatka 1 (`HubLinkService` sa praznim `start()` u `src/hub-link/hub-link.service.ts`, `BookingRequestDeadlines` sa praznim `start()` u `src/booking-requests/booking-request-deadlines.ts`, stranice `zahtevi`, `sajt`, `sajt/galerija`, `podesavanja/{hub,online,vodic}` koje prikazuju samo naslov u `AppShell`) zadaci koji ih pune menjaju, iako ih spisak fajlova navodi pod Create. Kolone `property_settings` dodaje svaki zadatak svojom migracijom (`ADD COLUMN`), bez izmene `settings.service.ts`. Zadatak koji ipak mora da ih menja (npr. otkrivena greška u protokolu) ne ide paralelno: zaustavlja se, ispravka ide kao zaseban commit na grani, ostali zadaci se rebase-uju.

## Review Focus

1. Tuđi tenant: javni ključ, token portala, token plaćanja ili kredencijal instalacije tenanta A sa ID-jem zahteva, slike ili verzije tenanta B; uvek isti 404/401 kao za nepoznat, bez podataka B (Zadaci 2, 5, 11, 14, 15).
2. Dva gosta traže poslednju slobodnu sobu, recepcija potvrdi oba, ili dvaput klikne „Potvrdi": jedna rezervacija; drugi zahtev ostaje `new` sa porukom 409 `no_availability` (Zadatak 6).
3. Hotel je satima bez interneta: hub čuva zahteve i isporučuje ih posle ponovnog spajanja, hotel ih upisuje tačno jednom; ARI sa starijom revizijom stiže posle novije i odbacuje se (Zadaci 2, 3, 4).
4. Povratni poziv plaćanja je falsifikovan, ponovljen, sa drugim iznosom ili posle isteka linka: nikad ne knjiži; ponovljen ispravan poziv daje jedno plaćanje (Zadatak 14).
5. Podaci online check-in-a ostaju na hubu posle ACK-a, ili se link portala koristi posle otkazane rezervacije: podaci obrisani, link 404 (Zadatak 15).

## Pokrivenost spec-a i svesno izostavljeno

Pokriveno: §6.1 (blokovi, stranice, teme, pregled za tri ekrana, galerija sa kategorijama, obaveznim opisom i WebP veličinama, SR/EN sa padom na EN, verzionisana objava sa slikama po hešu, povratak na prethodnu verziju); §6.2 (multi-tenant serviranje, brisanje keša pri objavi, domen sa proverom DNS-a, poddomen ili putanja platforme); §6.3 (ARI sa monotonom revizijom, režim zahteva sa ACK-om, red na recepciji sa proverom raspoloživosti, Potvrdi / Ponudi drugo / Odbij, izbor garancije, dva roka); §6.4 (widget, iframe, REST API, WordPress plugin, javni ključ, CORS po domenima, rate limit, Turnstile); §6.5 (IPS QR, stranica za karticu na hubu sa proverom potpisa, rezultat kao avans, portal sa brisanjem ličnih podataka posle preuzimanja); §4.5 za `website`, `booking_engine`, `guest_portal`, `card_payments`.

Izostavljeno u fazi 3, upisuje se u izveštaj: trenutna rezervacija (opcija iz §6.3; ostaje samo režim zahteva); zatvaranje na kanalima posle potvrde (faza 4, channel manager); otkrivanje koda ulaza u portalu (faza 5, `door_locks`); fotografija dokumenta u portalu (traži šifrovano skladište na obe strane i rok brisanja; uz fazu 1c/5); fiskalni avansni račun za karticu (fiskalizacija 1c nije u `master`-u; plaćanje `card_link` se evidentira, dokument dolazi sa 1c); pravi payment gateway (R1); MinIO i CDN (R3); posluživanje javnih endpointa direktno iz `hotel-api` sa `public_base_url` (§6.4, poslednja tačka); `hotel-worker` kao poseban kontejner (CLAUDE.md: pozadinski poslovi rade u `hotel-api`); `website_languages` iznad SR i EN u uređivaču (limit se poštuje, ali UI nudi samo SR i EN).

---

### Task 1: Osnova faze (paketi, aplikacije, protokol, infrastruktura) — serijski

**Fajlovi:**
- Create: `packages/hub-protocol/{package.json,tsconfig.json,vitest.config.ts}`, `src/index.ts`, `src/envelope.ts`, `src/ari.ts`, `src/requests.ts`, `src/site.ts`, `src/payments.ts`, `src/portal.ts`, `src/settings.ts`, `src/parse.test.ts`, `fixtures/*.json` (po jedna ispravna i jedna neispravna poruka svakog tipa)
- Create: `packages/site-themes/{package.json,tsconfig.json,vitest.config.ts}`, `src/index.ts` (prazan `renderSite` koji baca `not_implemented`, puni ga Zadatak 9)
- Create: `apps/hotel-hub/{package.json,nest-cli.json,tsconfig.json,tsconfig.build.json,jest.config.ts}`, `src/main.ts`, `src/app.module.ts`, `src/http.ts`, `src/health.controller.ts`, `src/db/{migrate.ts,pool.ts,tokens.ts,database.module.ts}`, `src/db/migrations/0001_tenants.sql`, prazni moduli `src/{tenants,sync,ari,public-api,sites,payments,portal}/*.module.ts`, `test/{db.ts,app.ts}` (baza po Jest radniku `hotel_hub_test_N` kroz istu `testDbName` logiku i prefiks `HOTEL_TEST_DB_PREFIX`, da se hub i `hotel-api` nikad ne migriraju u istu bazu; korak CI-ja koji briše baze po prefiksu važi i za njih), `test/health.e2e-spec.ts`
- Create: `apps/hotel-hub-web/{package.json,next.config.ts,tsconfig.json,vitest.config.ts}`, `src/app/layout.tsx`, `src/app/page.tsx`, `src/components/back-to-top.tsx` (+ test), `src/lib/hub-api.ts`; rewrite `/api/hub/*` → `HUB_API_URL` u `next.config.ts`, pa sajt, booking stranica, plaćanje i portal zovu hub API sa istog origin-a
- Create: `apps/hotel-api/src/db/migrations/0021_phase3_templates.sql`, prazni moduli `src/{hub-link,booking-requests,gallery,website,online-payments,guest-portal}/*.module.ts`, `docs/contracts/hub-protocol.md`; u `hotel-web` prazne komponente `src/components/{ips-qr.tsx,card-link-button.tsx,online-checkin-panel.tsx}` (vraćaju `null` dok modul nije licenciran ili dok ih zadatak ne napuni)
- Modify: `pnpm-workspace.yaml` (`packages/*`), `pnpm-lock.yaml` (uz odobrenje), `turbo.json` (env `HUB_API_URL`), `apps/hotel-api/package.json` (`ws`, `sharp`, `@hotel/hub-protocol`), `apps/hotel-web/package.json` (`@hotel/site-themes`, `@hotel/hub-protocol`), `apps/hotel-api/src/app.module.ts`, `src/licensing/safe-mode.ts`, `src/start-services.ts` (poziva `HubLinkService.start()` i `BookingRequestDeadlines.start()`, oba prazna do Zadataka 3 i 6), `src/mail/templates.ts`, `apps/hotel-web/src/components/nav-links.tsx` (stavke „Zahtevi", „Sajt", „Galerija", „Online" pod `useModules()`; stranice-ljušture vode na `AppShell` sa naslovom), `infrastructure/docker/Dockerfile` (gradi i proverava `hotel-hub` dist i migracije, `hotel-hub-web` sa `HUB_API_URL=http://hotel-hub-api-claude:4210`), `infrastructure/docker/docker-compose.yml` (servisi `hub-api` → `hotel-hub-api-claude` `4210:4210`, `hub-web` → `hotel-hub-web-claude` `4211:3000`, volume-i `hotel-media-claude` u `api` na `/data/media` i `hotel-hub-media-claude` u `hub-api`), `infrastructure/nas/deploy.sh` (podiže i `hub-api hub-web` istim `up -d --no-deps --wait`), `infrastructure/nas/hotel-env.sh` (dopisuje `HUB_DATABASE_URL`, `HUB_SECRET_KEY` kad nedostaju), `.env.example`, `.github/workflows/ci.yml` (provera `apps/hotel-hub/dist/db/migrations/0001_tenants.sql`)
- Test: `packages/hub-protocol/src/parse.test.ts`, `apps/hotel-hub/test/health.e2e-spec.ts`, `apps/hotel-api/test/manifest.spec.ts` (sve nove akcije imaju modul iz manifesta), `apps/hotel-api/test/backup-db.spec.ts` (redosled u `deploy.sh` i dalje važi)

**Interfaces:**
- Produces (`@hotel/hub-protocol`):
  - `interface Envelope<T extends string, P> { id: string /* uuid */; type: T; at: string /* ISO */; payload: P }`, `interface Ack { type: 'ack'; id: string }`.
  - Hotel → hub: `AriDelta` (`'ari.delta'`, `{ revision: number; days: AriDay[] }`, `AriDay = { scope: { unitTypeId: string } | { unitId: string }; date: string; available: number; priceMinor: number | null; minStay: number; closed: boolean; cta: boolean; ctd: boolean }`), `PublicSettingsMsg` (`'settings.public'`, `{ publicKey: string; allowedOrigins: string[]; languages: string[]; requestReplyHours: number; maxGuests: number; domain: string | null; unitTypes: Array<{ id: string; name: Record<string, string>; capacity: number }> }`), `RequestOutcome` (`'request.outcome'`, `{ requestId: string; status: 'confirmed' | 'offered_alternative' | 'declined' | 'expired'; reservationNumber?: string }`), `SitePublish` (`'site.publish'`, `{ version: number; package: SitePackage }`), `SiteRollback` (`'site.rollback'`, `{ version: number }`), `CardLinkCreate` (`'card_link.create'`, `{ linkId: string; tokenHash: string; reservationNumber: string; amountMinor: number; currency: 'RSD'; expiresAt: string; language: string }`), `PortalInvite` (`'portal.invite'`, `{ portalId: string; tokenHash: string; reservationNumber: string; arrival: string; departure: string; guestCount: number; guide: Record<string, string>; houseRules: Record<string, string>; expiresAt: string }`), `PortalRevoke` (`'portal.revoke'`, `{ portalId: string }`).
  - Hub → hotel: `RequestNew` (`'request.new'`, `{ requestId: string; source: 'website' | 'widget' | 'api'; guest: { firstName: string; lastName: string; email: string; phone?: string; language: string }; unitTypeId?: string; unitId?: string; arrival: string; departure: string; adults: number; children: number; note?: string; quotedTotalMinor: number | null; receivedAt: string }`), `PaymentResult` (`'payment.result'`, `{ linkId: string; status: 'paid' | 'failed' | 'expired'; amountMinor: number; providerRef: string | null; at: string }`), `PortalCheckin` (`'portal.checkin'`, `{ portalId: string; guests: CheckinGuest[]; arrivalTime?: string; rulesAccepted: true; submittedAt: string }`).
  - `SitePackage = { theme: 'grand' | 'atelier' | 'retreat'; brand: { logo?: string /* sha256 */; colors: { primary: string; accent: string }; fonts: { heading: string; body: string } }; languages: string[]; defaultLanguage: 'sr'; pages: Array<{ slug: string; title: Record<string, string>; blocks: SiteBlock[] }>; property: { name: string; address: string; city: string; phone?: string; email?: string; geo?: { lat: number; lng: number } }; rooms: Array<{ unitTypeId: string; name: Record<string, string>; description: Record<string, string>; capacity: number; photos: string[] }>; photos: Record<string, { caption: Record<string, string>; sizes: Record<'480' | '960' | '1600' | '2400', string>; category: string; width: number; height: number }>; bookingUrl: string }`; `SiteBlock` je unija po `kind`: `hero`, `story`, `rooms`, `gallery`, `restaurant`, `offers`, `testimonials`, `location`, `faq`, `text`, svaki sa `id`, `hidden: boolean` i svojim poljima po jeziku.
  - `parseHotelToHub(raw: unknown): HotelToHub` i `parseHubToHotel(raw: unknown): HubToHotel` bacaju `ProtocolError { field: string }`; `PROTOCOL_VERSION = 1`.
  - Hub tabela `tenant(id, client_id uuid unique, slug text unique, public_key text null unique /* jedini vlasnik je hotel: postavlja ga poruka settings.public (Zadatak 5); /v1/public/:publicKey se razrešava po ovoj koloni */, pairing_code_hash text null, pairing_expires_at, domain text null unique, domain_verified_at null, created_at)`.
  - Šabloni mejla (`0021` proširuje CHECK, `templates.ts` dobija SR i EN tekstove): `booking_request_pending`, `booking_request_alternative`, `booking_request_declined`, `booking_request_expired`, `card_link`, `portal_invite`.
- Akcije u `safe-mode.ts`: tačno pet iz Globalnih ograničenja.

- [ ] **Korak 1: Testovi:** `parse.test.ts`: `svaka ispravna fikstura prolazi i vraća isti objekat`; `svaka neispravna fikstura baca ProtocolError sa imenom polja iz fiksture` (npr. `days.0.date`, `payload.amountMinor`); `nepoznat type baca ProtocolError('type')`; `amountMinor i available moraju biti celi brojevi >= 0`. `health.e2e-spec.ts`: `GET /health 200 sa bazom, 503 bez nje`; `migracija 0001 prolazi na praznoj bazi i drugi put ne radi ništa`. `manifest.spec.ts`: nove akcije postoje i imaju modul iz manifesta.
- [ ] **Korak 2:** pokreni na CI-ju: testovi padaju (nema paketa).
- [ ] **Korak 3:** implementacija; hub `http.ts` je kopija pravila `hotel-api` (samo JSON, 100 kB), bez Origin provere za `/v1/public/*` (tu CORS radi Zadatak 5); `docs/contracts/hub-protocol.md` opisuje poruke, ACK, ponovno slanje i redosled.
- [ ] **Korak 4:** zatraži od korisnika odobrenje za `pnpm-lock.yaml` (spisak novih zavisnosti: `ws`, `@types/ws`, `sharp` u `hotel-api`; u hubu iste verzije kao `hotel-api`: `@nestjs/*`, `pg`, `drizzle-orm`, `@platform/licensing`, `nodemailer`, `ws`, `jest`, `ts-jest`, `supertest`; `next`/`react`/`vitest` u `hotel-hub-web` i paketima; workspace paketi `@hotel/hub-protocol`, `@hotel/site-themes`). Proveri da `sharp` preuzima binarne fajlove kroz Verdaccio; ako DNS padne, uporedi Pi-hole i `1.1.1.1` i javi domen vlasniku.
- [ ] **Korak 5:** commit, push, CI zelen.

---

### Task 2: Hub: tenanti, uparivanje, kanal i licenca

**Fajlovi:**
- Create: `apps/hotel-hub/src/db/migrations/0002_sync.sql`, `src/tenants/{tenants.service.ts,tenant-cli.ts,pairing.controller.ts,tenants.service.spec.ts}`, `src/sync/{sync.gateway.ts,sync.service.ts,handlers.ts,delivery.service.ts}`, `src/licensing/{central-admin.client.ts,tenant-licence.service.ts,tenant-module.guard.ts}`
- Modify: `src/tenants/tenants.module.ts`, `src/sync/sync.module.ts`, `src/main.ts` (WebSocket upgrade na `/v1/sync` preko `ws` `noServer`)
- Test: `test/pairing.e2e-spec.ts`, `test/sync.e2e-spec.ts`, `test/tenant-licence.e2e-spec.ts`, `test/fake-central-admin.ts`

**Interfaces:**
- Tabele: `installation(id, tenant_id, installation_id text, credential_hash text unique, created_at, revoked_at null)`; `inbound_message(tenant_id, message_id uuid, type, received_at, PRIMARY KEY (tenant_id, message_id))`; `delivery(id, tenant_id, type, payload jsonb, created_at, acked_at null)`.
- `node dist/tenants/tenant-cli.js create --client-id <uuid> --slug <slug>` ispisuje jednokratni kod (24 h, čuva se SHA-256); `rotate-code`, `revoke-installation`.
- `POST /v1/pair` `{ code, licence: <envelope> }` → 201 `{ credential, tenantSlug }`; svaki neuspeh (kod nepoznat, istekao, potrošen, potpis licence loš, `client_id` ne odgovara) je isti `401 pairing_failed`. Drugo uparivanje istog tenanta opoziva prethodni kredencijal.
- `SyncHandlers.register<T extends HotelToHub['type']>(type: T, fn: (tx, tenantId: string, msg: Extract<HotelToHub, { type: T }>) => Promise<void>): void`; svaki modul se registruje u `onModuleInit`. Prijem: u jednoj transakciji `INSERT inbound_message … ON CONFLICT DO NOTHING`, pa handler samo ako je red nov, pa `ack`.
- `DeliveryService.enqueue(tx, tenantId: string, msg: HubToHotel): Promise<void>`; isporuka pri povezivanju i svakih 30 s za neACK-ovane, po `created_at`; ACK postavlja `acked_at`. Hub nikad ne otvara vezu ka instalaciji.
- `TenantLicenceService.modules(tenantId): Promise<{ status: 'active' | 'suspended' | 'none'; modules: string[] }>` (R5); `@TenantModule('hotel.booking_engine')` guard za javne rute.

- [ ] **Korak 1: Testovi:** `uparivanje ispravnim kodom daje kredencijal; drugi pokušaj istim kodom 401 pairing_failed`; `licenca drugog klijenta, istekao kod i pokvaren potpis: isto telo 401`; `WebSocket bez ili sa opozvanim kredencijalom se odbija pre prve poruke`; `ista poruka dvaput: handler jednom, oba puta ack`; `neispravna poruka: error sa poljem, bez ack-a, veza ostaje`; `delivery tenanta A nikad ne stiže na vezu tenanta B (dve instalacije istovremeno)`; `neACK-ovana delivery se šalje ponovo posle novog povezivanja`; `Admin Panel ne odgovara: važi poslednji odgovor do 24 h, posle toga none`.
- [ ] **Korak 2:** migracija, servisi, gateway, CLI.
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: `tenant_id` filter u isporuci, deduplikacija `inbound_message`, provera potpisa i `client_id`.

---

### Task 3: Hotel: veza sa hubom

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/0022_hub_link.sql`, `src/hub-link/{hub-link.service.ts,hub-link.controller.ts,hub-outbox.service.ts,hub-inbound.registry.ts,hub-link.service.spec.ts}`, `apps/hotel-web/src/app/podesavanja/hub/page.tsx`, `src/components/hub-link-panel.tsx` (+ test), `src/lib/hub-messages.ts`
- Modify: `src/hub-link/hub-link.module.ts`
- Test: `test/hub-link.e2e-spec.ts`, `test/fake-hub.ts` (WebSocket server iz `ws` koji koristi fiksture protokola)

**Interfaces:**
- Tabele: `hub_link(property_id PK, hub_url text, credential_enc text, tenant_slug, paired_at, last_connected_at null, last_error text null)`; `hub_outbox(id uuid, property_id, type, payload jsonb, created_at, acked_at null)`; `hub_inbound(property_id, message_id uuid, type, received_at, PRIMARY KEY (property_id, message_id))`.
- `HubLinkService.pair(hubUrl: string, code: string, actor): Promise<{ tenantSlug: string }>` šalje licencu iz `LicenceStore`; `start()` otvara vezu kad postoji `hub_link`, ponovno povezivanje sa backoff-om 1 s → 60 s; `status(): { paired: boolean; connected: boolean; lastError: string | null; pending: number }`.
- `HubOutbox.enqueue(tx: Tx, propertyId: string, msg: HotelToHub): Promise<void>` (u transakciji promene); slanje po `created_at`, ponovo dok ne stigne ACK.
- `HubInboundRegistry.register(type, (tx, propertyId, msg) => Promise<void>)`; prijem: `INSERT hub_inbound … ON CONFLICT DO NOTHING`, handler, `ack` posle commita.
- Rute: `POST /hub/pair` i `GET /hub/status` (`hub.manage`, samo owner; status i za managera).

- [ ] **Korak 1: Testovi:** `uparivanje upisuje šifrovan kredencijal; kredencijal se ne nalazi u čistom obliku ni u jednoj koloni`; `enqueue u transakciji koja se poništi ne šalje ništa`; `poruka se šalje ponovo posle prekida veze dok ne stigne ack`; `ista dolazna poruka dvaput: handler jednom`; `handler koji baci grešku: nema ack-a, poruka se prima ponovo`; `receptionist ne sme POST /hub/pair (403)`; `bez uparivanja start() ne otvara vezu i /health ostaje 200`; web: `panel prikazuje „Povezano" / „Nije povezano" sa razlogom; kod se ne čuva posle slanja`.
- [ ] **Korak 2:** migracija, servis, registar, ruta, web panel.
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: deduplikacija `hub_inbound`, ack pre commita, uloga na `POST /hub/pair`.

---

### Task 4: ARI (hotel → hub)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/0023_ari.sql`, `src/hub-link/ari-publisher.ts`, `ari-publisher.spec.ts`; `apps/hotel-hub/src/db/migrations/0003_ari.sql`, `src/ari/{ari.store.ts,ari.store.spec.ts}`
- Modify: `apps/hotel-api/src/hub-link/{hub-link.module.ts,hub-link.service.ts,hub-link.controller.ts}` (tick i ruta plana iz Zadatka 3), `apps/hotel-hub/src/ari/ari.module.ts`
- Test: `apps/hotel-api/test/ari.e2e-spec.ts`, `apps/hotel-hub/test/ari.e2e-spec.ts`

**Interfaces:**
- Hotel: `property_settings.public_rate_plan_id uuid null` (plan koji se prodaje online, složen FK na `rate_plan`), postavlja ga `PUT /hub/online-plan` `{ ratePlanId: string | null }` (`widget.manage`, owner/manager) u ovom zadatku; tabela `hub_ari_sent(property_id, scope_key text, day date, hash text, revision bigint, PRIMARY KEY (property_id, scope_key, day))`; sekvenca `hub_ari_revision`.
- `AriPublisher.tick(): Promise<number>` (broj poslatih dana): računa snimak za danas…+365 po tipu i po jedinici bez tipa iz `inventory_day` i `rate_day` (bez pisanja u njih), poredi heš sa `hub_ari_sent`, promenjene dane šalje jednom porukom `ari.delta` sa novom revizijom; poziva ga `HubLinkService` svakih 60 s i odmah posle povezivanja. Bez `public_rate_plan_id` cena je `null`.
- Hub: `ari_day(tenant_id, scope_key, day, available, price_minor null, min_stay, closed, cta, ctd, revision, PRIMARY KEY (tenant_id, scope_key, day))`; dan sa `revision` manjom ili jednakom zapisanoj se odbacuje. `AriStore.search(tenantId, q: { arrival: string; departure: string; adults: number; children: number }): Promise<Array<{ unitTypeId: string; available: number; totalMinor: number | null; reason: null | 'min_stay' | 'closed' | 'cta' | 'ctd' | 'sold_out' }>>` i `freshness(tenantId): Date | null`.

- [ ] **Korak 1: Testovi:** hotel: `prvi tick šalje 366 dana; drugi bez promene ne šalje ništa`; `rezervacija smanjuje available samo za svoje noći i šalje samo njih`; `tick ne piše u inventory_day (broj redova isti)`; `revizija strogo raste`. Hub: `starija revizija posle novije ne menja dan`; `search vraća sold_out kad je bilo koja noć 0, min_stay kad je boravak kraći`; `search tenanta A ne vidi dane tenanta B`.
- [ ] **Korak 2:** migracije, publisher, store.
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: poređenje revizija, `tenant_id` u `search`, poređenje heša (svaki tick šalje sve).

---

### Task 5: Javni API huba: pretraga i zahtev

**Fajlovi:**
- Create: `apps/hotel-hub/src/db/migrations/0004_public_requests.sql`, `src/public-api/{public-api.controller.ts,public-requests.service.ts,cors.guard.ts,rate-limit.ts,turnstile.ts,hub-mail.ts,public-requests.service.spec.ts}`, `docs/contracts/hub-public-api.md`
- Modify: `src/public-api/public-api.module.ts`
- Test: `test/public-api.e2e-spec.ts`

**Interfaces:**
- Consumes: `AriStore.search` (Zadatak 4), `DeliveryService.enqueue`, `TenantModule` guard (Zadatak 2), `settings.public` iz kanala (ovaj zadatak registruje handler, čuva ga u `tenant_settings(tenant_id PK, payload jsonb, updated_at)` i upisuje `tenant.public_key`; ključ koji već drži drugi tenant odbija se greškom bez ack-a).
- Tabela `public_request(id, tenant_id, idempotency_key, request_hash, payload jsonb, status 'received'|'confirmed'|'offered_alternative'|'declined'|'expired', created_at, UNIQUE (tenant_id, idempotency_key))`; handler `request.outcome` menja `status`.
- `GET /v1/public/:publicKey/availability?arrival&departure&adults&children` → `{ results, currency: 'RSD', freshAt }`.
- `POST /v1/public/:publicKey/requests` `{ key, source, guest, unitTypeId, arrival, departure, adults, children, note?, language, turnstileToken }` → 202 `{ requestId, status: 'received' }`; isti `key` i telo → 200 isti `requestId`; isti `key`, drugo telo → 409 `idempotency_key_reused`. U istoj transakciji `DeliveryService.enqueue('request.new')`; gost dobija „Zahtev je primljen" (SMTP huba, `HUB_SMTP_*`; bez njih poruka se čuva kao neposlata sa razlogom).
- CORS: `Origin` mora biti u `allowedOrigins` tenanta ili domen/putanja sajta tenanta; inače 403 `origin_refused` i preflight bez `Access-Control-Allow-Origin`. Rate limit R8 → 429 `rate_limited`. Turnstile (`HUB_TURNSTILE_SECRET_KEY`; bez njega isključen, kao u hotelu) → 403 `captcha_failed`. Kopija verifikatora iz `apps/hotel-api/src/auth/turnstile.ts` sa komentarom `shortcut:`.

- [ ] **Korak 1: Testovi:** `nepoznat javni ključ i ključ suspendovanog tenanta: isti 404`; `dva tenanta sa upisanim ARI danima: ključ B vraća B-ove rezultate (kontrola), ključ A nikad ne vraća B-ove tipove`; `settings.public sa ključem drugog tenanta: greška, ključ ostaje kod prvog`; `IP iz X-Forwarded-For se poštuje samo od HUB_TRUSTED_PROXY`; `bez hotel.booking_engine: 403 module_not_licensed za obe rute`; `Origin van liste 403, preflight bez ACAO`; `šesti zahtev u minuti 429`; `loš Turnstile 403 i nema reda`; `isti key dvaput: jedan public_request i jedna delivery`; `odlazak pre dolaska, 0 odraslih, više od 30 noći, email bez @: 422 sa poljem`; `mejl „primljen" na jeziku zahteva, fallback EN`.
- [ ] **Korak 2:** migracija, servisi, guardovi; ugovor javnog API-ja sa primerima `curl`.
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: CORS provera, rate limit, Turnstile, jedinstvenost ključa, `tenant_id` u pretrazi, `trust proxy` ograničen na `HUB_TRUSTED_PROXY`.

---

### Task 6: Zahtevi na recepciji (API, rokovi, web)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/0024_booking_requests.sql`, `src/booking-requests/{booking-requests.service.ts,booking-requests.controller.ts,booking-request-deadlines.ts,widget-settings.service.ts,booking-requests.service.spec.ts}`; `apps/hotel-web/src/app/zahtevi/page.tsx` + `layout.tsx`, `src/app/podesavanja/online/page.tsx`, `src/components/{booking-requests-list.tsx,booking-request-actions.tsx,widget-settings-form.tsx}` + testovi, `src/lib/requests-messages.ts`, `requests-types.ts`
- Modify: `src/booking-requests/booking-requests.module.ts`
- Test: `test/booking-requests.e2e-spec.ts`

**Interfaces:**
- Tabela `booking_request(id, property_id, hub_request_id uuid, source, guest jsonb, unit_type_id null, unit_id null, arrival, departure, adults, children, note, language, quoted_total_minor null, status 'new'|'confirmed'|'offered_alternative'|'declined'|'expired', reservation_id null, guarantee null, received_at, decided_at null, decided_by null, reminded_at null, UNIQUE (property_id, hub_request_id))`; `property_settings` dobija `request_reply_hours int default 2`, `request_expire_hours int default 24`, `guarantee_options text[] default '{pay_at_hotel}'`, `widget_public_key`, `widget_allowed_origins text[]`.
- Handler `request.new` upisuje red (prima i u sigurnom režimu).
- `GET /booking-requests?status=` (`request.view`) vraća i `waitingMinutes` i `stillAvailable: boolean` (provera kroz `InventoryService` bez zaključavanja).
- `POST /booking-requests/:id/confirm` `{ key, guarantee, ratePlanId, unitId? }` (`request.decide`, owner/manager/receptionist) poziva `ReservationsService.book` sa `source` zahteva, `channel: 'hub'`, `externalId: hub_request_id`, pa `request.outcome`; `offer-alternative` `{ key, message, arrival?, departure?, unitTypeId? }` i `decline` `{ key, reason }` šalju mejl gostu (šabloni iz Zadatka 1) i `request.outcome`. Odluka nad zahtevom koji nije `new` je 409 `request_decided`.
- `BookingRequestDeadlines.tick(now)`: posle `request_reply_hours` jednom `booking_request_pending` gostu i `reminded_at`; posle `request_expire_hours` status `expired`, `booking_request_expired` i `request.outcome`. Pokreće se svakih 60 s iz `start()`.
- `PUT /settings/online` (`widget.manage`, owner/manager): opcije garancije, rokovi, dozvoljeni domeni (origini `https://…`); `POST /settings/online/rotate-key` pravi novi `widget_public_key` (24 nasumična bajta, base64url; hotel je jedini koji ga pravi). `WidgetSettingsService.tick()` (iz `start()` rokova, svakih 60 s) sastavlja `settings.public` iz `property_settings`, tipova jedinica i `site_settings.domain` (Zadatak 8), poredi heš sa poslednjim poslatim i šalje samo promenu; zato izmena tipa ili domena ne traži poziv iz drugih modula.

- [ ] **Korak 1: Testovi:** `isti request.new dvaput: jedan red`; `potvrda pravi rezervaciju source=website, channel=hub i zatvara inventory`; `dvostruka potvrda istog zahteva (dva ključa istovremeno): jedna rezervacija, drugi 409`; `dva zahteva za poslednju sobu: drugi confirm 409 no_availability, zahtev ostaje new`; `rok 2 h šalje jedan podsetnik i ne šalje drugi`; `rok isteka: expired i outcome u hub_outbox`; `sigurni režim: GET 200, confirm 403`; `bez hotel.booking_engine: rute 403, a prijem i dalje upisuje`; `housekeeping ne vidi zahteve`; web: `lista ističe kašnjenje i „Soba više nije slobodna"`, `potvrda traži izbor garancije iz podešavanja`, `meni pokazuje broj novih`.
- [ ] **Korak 2:** migracija, servis, rokovi, kontroler, web.
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: jedinstvenost `hub_request_id`, provera `status = 'new'` pod `FOR UPDATE`, uloga na `confirm`.

---

### Task 7: Galerija (API i web)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/0025_gallery.sql`, `src/gallery/{gallery.service.ts,gallery.controller.ts,image-pipeline.ts,media-store.ts,gallery.service.spec.ts,image-pipeline.spec.ts}`, `test/fixtures/photo-with-gps.jpg`; `apps/hotel-web/src/app/sajt/galerija/page.tsx`, `src/components/{gallery-manager.tsx,photo-upload.tsx}` + testovi, `src/lib/gallery-messages.ts`
- Modify: `src/gallery/gallery.module.ts`, `src/http.ts` (jedini izuzetak od JSON-a: `POST /gallery/photos` sa `image/jpeg|png|webp`, telo do 20 MB, i dalje pod Origin pravilom)
- Test: `test/gallery.e2e-spec.ts`, `test/csrf.e2e-spec.ts` (izuzetak važi samo za tu rutu)

**Interfaces:**
- Tabele: `gallery_category(id, property_id, name jsonb, position)`; `gallery_photo(id, property_id, category_id, unit_type_id null, unit_id null, caption jsonb, is_cover bool, position, original_sha256, bytes bigint, width, height, created_at)`; `gallery_variant(property_id, photo_id, size int, sha256, bytes)`; jedna naslovna po objektu (delimičan jedinstven indeks).
- `ImagePipeline.process(input: Buffer): Promise<{ original: { sha256: string; width: number; height: number }; variants: Array<{ size: 480 | 960 | 1600 | 2400; sha256: string; bytes: number; data: Buffer }> }>`: `sharp` rotira po EXIF-u i ne prepisuje metapodatke, veličine veće od originala se ne prave.
- `MediaStore.put(sha256, data)`, `get(sha256)`, `has(sha256)` nad `HOTEL_MEDIA_DIR/<prva 2 znaka>/<sha256>`.
- Rute: `GET /gallery` (`gallery.view`), `POST /gallery/photos` (binarno, `gallery.manage`, owner/manager), `PUT /gallery/photos/:id` `{ caption: { sr, en? }, categoryId, unitTypeId?, unitId?, isCover? }`, `DELETE /gallery/photos/:id`, `POST/PUT /gallery/categories`, `PUT /gallery/order`; `GET /media/:sha256` za pregled (sesija). Opis na SR je obavezan pre objave (fotografija bez opisa je „nacrt"). Zbir `bytes` iznad `gallery_storage_gb` je 403 `limit_exceeded` (`LicenceService.assertLimit`).

- [ ] **Korak 1: Testovi:** `JPEG sa GPS-om: nijedna varijanta nema EXIF`; `PNG 800 px: nema varijanti 1600 i 2400`; `isti fajl dvaput: isti sha256, jedan fajl na disku`; `tekst sa Content-Type image/jpeg: 422 not_an_image`; `20 MB + 1 bajt: 413`; `prekoračen gallery_storage_gb: 403 i ništa na disku`; `druga naslovna skida prvu`; `/gallery/photos sa tuđim Origin-om 403`; `ostale rute i dalje 415 za ne-JSON`; web: `upload prikazuje napredak i grešku na srpskom`, `foto bez opisa je označen „Nedostaje opis"`, `prevlačenje menja redosled`.
- [ ] **Korak 2:** migracija, pipeline, store, rute, izuzetak u `http.ts`, web.
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: limit, Origin provera na binarnoj ruti, uklanjanje metapodataka.

---

### Task 8: Sadržaj sajta i paket (API)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/0026_site_content.sql`, `src/website/{site-content.service.ts,site-content.controller.ts,site-package.ts,site-package.spec.ts}`
- Modify: `src/website/website.module.ts`
- Test: `test/site-content.e2e-spec.ts`

**Interfaces:**
- Consumes: galerija (Zadatak 7), `units`, `legal_profile`, `property`.
- Tabele: `site_settings(property_id PK, theme, colors jsonb, fonts jsonb, logo_photo_id null, languages text[] default '{sr,en}', domain text null, version int)`; `site_page(id, property_id, slug, title jsonb, position, is_home bool)`; `site_block(id, property_id, page_id, kind, hidden, position, content jsonb)`.
- `buildSitePackage(input: SiteSource): SitePackage` (čista funkcija): sobe, kontakt, adresa i naziv iz podešavanja, ne iz blokova; nepreveden tekst pada na EN, pa na SR; skriveni blokovi i fotografije bez SR opisa ne ulaze; `languages` se seče na limit `website_languages`.
- Rute: `GET /site` (`site.view`), `PUT /site/settings`, `POST/PUT/DELETE /site/pages`, `PUT /site/pages/:id/blocks` (ceo niz blokova sa `version`, 409 `version_conflict`) (`site.edit`, owner/manager), `GET /site/preview-package?lang=` (`site.view`).
- Novi objekat dobija početnu stranu sa blokovima `hero`, `story`, `rooms`, `gallery`, `location` i praznim tekstom (ne izmišlja opis hotela).

- [ ] **Korak 1: Testovi:** `buildSitePackage`: `soba bez EN opisa nosi SR`, `skriven blok i foto bez opisa izostaju`, `limit website_languages=1 ostavlja samo sr`, `izmena imena tipa u podešavanjima menja paket bez izmene blokova`; e2e: `dve istovremene izmene blokova: druga 409`, `blok nepoznate vrste 422`, `slug sa razmakom ili duplikat 422/409`, `receptionist 403`, `bez hotel.website 403`.
- [ ] **Korak 2:** migracija, funkcija paketa, servis, kontroler.
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: provera `version`, sečenje jezika.

---

### Task 9: Teme (`packages/site-themes`)

**Fajlovi:**
- Create: `packages/site-themes/src/{render-site.tsx,themes/grand.tsx,themes/atelier.tsx,themes/retreat.tsx,blocks/*.tsx,seo.ts,consent.tsx,back-to-top.tsx,booking-bar.tsx,styles/*.css}`, `src/render-site.test.tsx`, `src/seo.test.ts`
- Modify: `src/index.ts`

**Interfaces:**
- Consumes: `SitePackage`, `SiteBlock` (Zadatak 1).
- `renderSite(pkg: SitePackage, opts: { lang: string; path: string; mediaBase: string; preview?: boolean }): { head: SiteHead; body: React.ReactElement }`; `SiteHead = { title: string; description: string; canonical: string; alternates: Array<{ lang: string; href: string }>; jsonLd: object }`.
- `seo.ts`: JSON-LD `Hotel` (ili `LodgingBusiness`) samo sa poljima koja postoje u paketu; `hreflang` za svaki jezik; slike kroz `<picture>` sa WebP `srcset` i obaveznim `alt` iz opisa.
- Zajedničko: stalno dugme za rezervaciju na telefonu (`booking-bar`, vodi na `pkg.bookingUrl`), „Back to top" po Globalnim ograničenjima, baner kolačića koji ne učitava ništa osim nužnog dok gost ne pristane (u fazi 3 nema analitike, pa baner postoji samo za video sa YouTube/Vimeo u `hero`), animacije samo `opacity`/`transform` i ugašene pod `prefers-reduced-motion`.

- [ ] **Korak 1: Testovi (Vitest, `renderToString`):** `svaka tema renderuje svaki tip bloka bez greške`; `skriven blok se ne renderuje`; `lang=en sa SR-only tekstom pada na SR (paket je već spojen) i html lang=en`; `JSON-LD nema polja koja paket nema (bez telefona nema telephone)`; `svaka slika ima alt i srcset sa 480/960/1600 kad postoje`; `Back to top ima aria-label „Nazad na vrh" i „Back to top"`; `video iframe se ne renderuje pre pristanka`; `nijedan apsolutni URL van mediaBase i bookingUrl`.
- [ ] **Korak 2:** implementacija tri teme; reference pre rada: galerije iz globalnog uputstva (recent.design, land-book, siteinspire), prilagođene, ne kopirane. Makete u `.superpowers/brainstorm/teme-premium-v4.html` ako postoje lokalno.
- [ ] **Korak 3:** commit, push, CI zelen.

---

### Task 10: Uređivač sajta (web)

**Fajlovi:**
- Create: `apps/hotel-web/src/app/sajt/page.tsx` + `layout.tsx`, `src/app/sajt/pregled/page.tsx` (bez `AppShell`, renderuje `renderSite` sa `preview`), `src/components/{site-editor.tsx,block-list.tsx,block-form.tsx,theme-picker.tsx,device-preview.tsx}` + testovi, `src/lib/site-messages.ts`, `site-types.ts`
- Modify: `apps/hotel-web/next.config.ts` (`transpilePackages: ['@hotel/site-themes', '@hotel/hub-protocol']`)

**Interfaces:**
- Consumes: rute Zadatka 8, `renderSite` (Zadatak 9), galerija (Zadatak 7) za izbor slika.
- Pregled je `iframe` na `/sajt/pregled?lang=&w=` širine 1280, 820 i 390 px; menja se posle snimanja, bez objave.

- [ ] **Korak 1: Testovi:** `dodaj, sakrij, premesti blok šalje ceo niz sa version`; `409 prikazuje „Neko je u međuvremenu izmenio stranicu" i ponudu osvežavanja`; `prevlačenje radi i tastaturom (strelice uz fokus)`; `prekidač jezika prikazuje upozorenje za neprevedena polja`; `izbor teme menja pregled`; `pregled ima tri širine`.
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen.

---

### Task 11: Objava, verzije, serviranje i domen

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/0027_site_publish.sql`, `src/website/{site-publish.service.ts,site-publish.controller.ts,blob-uploader.ts,site-publish.service.spec.ts}`; `apps/hotel-hub/src/db/migrations/0005_sites.sql`, `src/sites/{sites.service.ts,blobs.controller.ts,sites.controller.ts,blob-store.ts,domains.service.ts,tls-ask.controller.ts}`; `apps/hotel-hub-web/src/app/[[...path]]/page.tsx`, `src/app/_t/[slug]/[[...path]]/page.tsx`, `src/app/media/[sha]/route.ts`, `src/lib/resolve-tenant.ts` + testovi; `infrastructure/hub-vps/Caddyfile`; `apps/hotel-web/src/components/publish-panel.tsx` + test
- Modify: `apps/hotel-api/src/website/website.module.ts`, `apps/hotel-hub/src/sites/sites.module.ts`
- Test: `apps/hotel-api/test/site-publish.e2e-spec.ts`, `apps/hotel-hub/test/sites.e2e-spec.ts`

**Interfaces:**
- Hotel: `site_version(property_id, version int, package jsonb, published_at, published_by, PRIMARY KEY (property_id, version))`. `POST /site/publish` `{ key }` (`site.publish`, owner/manager): gradi paket, šalje hubu samo nedostajuće slike (`POST /v1/sync/blobs/missing {hashes}` → `{ missing }`, pa `PUT /v1/sync/blobs/:sha256` sa kredencijalom), tek onda `site.publish`; `POST /site/rollback` `{ version }` šalje `site.rollback`; `GET /site/versions`.
- Hub: `site_version(tenant_id, version, package jsonb, received_at, PRIMARY KEY (tenant_id, version))`, `tenant.live_version`; `blob(sha256 PK, bytes, created_at)` (globalni sadržaj, adresiran hešom) i `tenant_blob(tenant_id, sha256)` (vidljivost po tenantu). `PUT` proverava da je SHA-256 tela jednak putanji i `image/webp|jpeg|png`, do 5 MB. Objava sa hešom koji tenant nije poslao je odbijena porukom greške bez ack-a.
- `GET /v1/sites/resolve?host=` ili `?slug=` → `{ tenantId, live: SitePackage | null, available: boolean }` (interno, samo `hotel-hub-web`, token `HUB_INTERNAL_TOKEN`). `hotel-hub-web` keš po tenantu briše `revalidateTag('site:<tenantId>')` koji hub poziva posle objave i rollback-a.
- `GET /media/<sha>` u `hotel-hub-web` servira samo hešove iz `tenant_blob` tog tenanta.
- Domen: hotel ga upisuje u `site_settings.domain` (Zadatak 8) i šalje u `settings.public` (`domain`); hub proverava DNS svakih 10 min, `GET /internal/tls/ask?domain=` je 200 samo za verifikovan domen (R13).

- [ ] **Korak 1: Testovi:** hotel: `objava šalje samo slike koje hub nema`; `neuspeh upload-a: nema site.publish poruke, verzija ostaje nacrt`; `isti key ne pravi drugu verziju`; hub: `blob sa pogrešnim hešom 422`; `objava sa tuđim ili neposlatim hešom odbijena`; `rollback na verziju koje nema: greška, live ostaje`; `media tenanta A preko hosta tenanta B 404`; `bez hotel.website: „Sajt je privremeno nedostupan." sa Back to top, status 503 i noindex`; `tls/ask: neverifikovan domen 404`; hub-web: `/_t/<slug>/en/sobe` renderuje EN, nepoznat slug 404`.
- [ ] **Korak 2:** migracije, servisi, rute, hub-web, panel objave u `hotel-web` (istorija verzija, „Vrati ovu verziju" uz potvrdu).
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: provera heša, `tenant_blob` filter, `tenant_id` u resolve.

---

### Task 12: Booking stranica, widget i WordPress plugin

**Fajlovi:**
- Create: `apps/hotel-hub-web/src/app/b/[publicKey]/page.tsx`, `src/components/{booking-search.tsx,booking-results.tsx,booking-request-form.tsx}` + testovi, `src/app/widget.js/route.ts`, `src/lib/widget-source.ts` + test; `integrations/wordpress/hotel-booking/{hotel-booking.php,block.json,block.js,readme.txt}`, `integrations/wordpress/plugin.test.mjs`
- Modify: `apps/hotel-hub-web/package.json` (skripta testa uključuje `plugin.test.mjs` samo ako je tako jednostavnije od root skripte; proveri)

**Interfaces:**
- Consumes: javni API (Zadatak 5), `booking-bar` i stil teme (Zadatak 9).
- `/b/<publicKey>?lang=&arrival=&departure=&adults=&children=&embed=1`: pretraga, rezultati sa cenom ili razlogom, forma sa Turnstile-om, potvrda „Primili smo vaš zahtev. Odgovaramo u roku od N sati." (N iz `requestReplyHours`). Ključ idempotentnosti nastaje jednom po otvaranju forme.
- `widget.js`: `<div data-hotel-booking data-key="…" data-lang="sr">` postaje `iframe` na `/b/<key>?embed=1`, visina preko `postMessage` (prima samo poruke sa origin-a huba). Bez zavisnosti, manje od 5 kB.
- Iframe zove API sa istog origin-a kroz rewrite, pa CORS ne štiti widget: `/b/<key>?embed=1` šalje `Content-Security-Policy: frame-ancestors 'self' <allowedOrigins tenanta> <domen sajta>`; bez `embed=1` `frame-ancestors 'none'`.
- WordPress: shortcode `[hotel_booking key="…" lang="sr"]` i blok `hotel-booking/widget` ispisuju samo `div` i `wp_enqueue_script` za `widget.js` sa `HUB_PUBLIC_URL` iz podešavanja plugina; svaki izlaz kroz `esc_attr`/`esc_url`. Zaglavlje: `Plugin Name: Hotel Booking`, `Author: Ald1n`, `Author URI: https://ald1n.com`, `License: GPL-2.0-or-later`.

- [ ] **Korak 1: Testovi:** `embed=1 ima frame-ancestors sa tačno allowedOrigins tenanta i ne sadrži origine drugog tenanta (oba tenanta upisana)`; `bez embed=1 frame-ancestors 'none'`; `rezultat sa reason=min_stay prikazuje „Najmanje N noći"`; `forma bez Turnstile tokena ne šalje`; `dvostruki klik šalje isti key`; `429 prikazuje poruku i ne briše formu`; `stranica ima Back to top i lang atribut`; widget: `ignoriše postMessage sa tuđeg origin-a`, `dva widgeta na strani rade nezavisno`; plugin: `zaglavlje ima Author Ald1n i Author URI https://ald1n.com`, `svaki echo atributa ide kroz esc_attr ili esc_url`, `nema eval/base64_decode/file_get_contents`; ako runner ima `php`, `php -l` za svaki `.php` (P5).
- [ ] **Korak 2:** implementacija; primer ugradnje u `docs/contracts/hub-public-api.md`.
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: provera origin-a u `postMessage`, `frame-ancestors`, `esc_attr`.

---

### Task 13: IPS QR

**Fajlovi:**
- Create: `apps/hotel-api/src/folio/{ips-qr.ts,ips-qr.spec.ts,ips.controller.ts}`, test `apps/hotel-web/src/components/ips-qr.test.tsx`
- Modify: `src/folio/folio.module.ts` (samo registracija kontrolera), `apps/hotel-web/src/components/ips-qr.tsx` (ljuštura iz Zadatka 1; dugme „IPS QR")
- Test: `test/ips.e2e-spec.ts`

**Interfaces:**
- `buildIpsPayload(input: { account: string; payeeName: string; amountMinor: number; purpose: string; reference: string; paymentCode?: string }): string`; `isValidRsAccount(account: string): boolean` (18 cifara, kontrola po modulu 97; unos sa crticama se normalizuje i dopunjuje nulama po pravilu banke). Polja po R10 (P4).
- `GET /reservations/:id/ips-qr?amountMinor=` (`ips.view`, owner/manager/receptionist) → `{ payload, amountMinor, account, reference }`; račun i naziv iz `legal_profile` (`bank_account`, `legal_name`); bez računa 409 `bank_account_missing`; iznos podrazumevano saldo (ukupno noćenja minus plaćeno), mora biti > 0.
- Web crta QR postojećim paketom `qrcode`; potvrda uplate ostaje ručna kroz postojeće plaćanje `ips_qr`.

- [ ] **Korak 1: Testovi:** vektori iz NBS dokumenta (svaki ulaz i tačan izlazni niz), plus `iznos 123450 minor daje I:RSD1234,50`, `naziv duži od 70 znakova se seče`, `pogrešna kontrola računa: false`, `poziv na broj je broj rezervacije bez crtica`; e2e: `bez računa 409`, `housekeeping 403`, `sigurni režim 200`; web: `QR ima alt tekst sa iznosom i pozivom na broj`.
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: kontrola modula 97.

---

### Task 14: Plaćanje karticom (PaymentProvider)

**Fajlovi:**
- Create: `apps/hotel-hub/src/db/migrations/0006_payments.sql`, `src/payments/{payment.provider.ts,mock-payment.provider.ts,payments.service.ts,payments.controller.ts,payments.service.spec.ts}`; `apps/hotel-hub-web/src/app/placanje/[token]/page.tsx` (+ test), `src/app/placanje/mock/page.tsx` (samo kad je `HUB_PAYMENT_PROVIDER=mock`); `apps/hotel-api/src/db/migrations/0028_card_links.sql`, `src/online-payments/{card-links.service.ts,card-links.controller.ts,card-links.service.spec.ts}`, test `apps/hotel-web/src/components/card-link-button.test.tsx`
- Modify: `apps/hotel-web/src/components/card-link-button.tsx` (ljuštura iz Zadatka 1), `apps/hotel-hub/src/payments/payments.module.ts`, `apps/hotel-api/src/online-payments/online-payments.module.ts`, `src/folio/folio.service.ts` (nova metoda `payFromHub`, po uzoru na `chargeFromPos`)
- Test: `apps/hotel-hub/test/payments.e2e-spec.ts`, `apps/hotel-api/test/card-links.e2e-spec.ts`

**Interfaces:**
- Hub: `PAYMENT_PROVIDER` token; `interface PaymentProvider { start(p: { linkId: string; amountMinor: number; currency: 'RSD'; returnUrl: string; language: string }): Promise<{ redirectUrl: string }>; verifyCallback(req: { headers: Record<string, string>; rawBody: Buffer }): { ok: true; linkId: string; status: 'paid' | 'failed'; amountMinor: number; providerRef: string } | { ok: false } }`; `MockPaymentProvider` potpisuje telo HMAC-SHA256 (`X-Mock-Signature`), poredi kroz `timingSafeEqual`. Ruta povratnog poziva `POST /v1/payments/callback/:provider` dobija sirovo telo kroz middleware u svom modulu (ne kroz `http.ts`).
- Hub tabela `payment_link(id, tenant_id, link_id, token_hash unique, amount_minor, status 'pending'|'paid'|'failed'|'expired', provider_ref null, expires_at, UNIQUE (tenant_id, link_id))`. Handler `card_link.create` pravi red i ne odgovara porukom: token za URL pravi hotel, hubu šalje samo `tokenHash`, a link gostu šalje hotel mejlom. Povratni poziv: potpis ispravan, iznos jednak, link `pending` i nije istekao → `paid` i `payment.result`; ponovljen poziv za `paid` link → 200 bez nove poruke; sve ostalo → 400 bez promene.
- Hotel: `card_link(id, property_id, reservation_id, stay_id, amount_minor, status, token_hash, expires_at, payment_id null)`; `POST /reservations/:id/card-link` `{ key, amountMinor, expiresInHours }` (`card_link.create`, owner/manager/receptionist) pravi red, `card_link.create` ka hubu i mejl `card_link` gostu. Handler `payment.result` `paid` poziva `FolioService.payFromHub(stayId, { key: linkId, amountMinor })` → plaćanje `card_link` (idempotentno po `linkId`), uz audit; `failed`/`expired` samo menja status i recepcija vidi razlog („Neuspeh ne potvrđuje garanciju; pošaljite novi link.").

- [ ] **Korak 1: Testovi:** hub: `pogrešan potpis 400 i link pending`; `iznos različit od linka 400`; `isti ispravan poziv dvaput: jedan payment.result`; `poziv posle expires_at: expired, bez paid`; `token linka tenanta A na stranici tenanta B 404`; `bez hotel.card_payments stranica 404`; hotel: `payment.result dvaput: jedno plaćanje`; `paid za otkazanu rezervaciju: plaćanje se evidentira i recepcija vidi „Uplata za otkazanu rezervaciju" (bez automatskog povraćaja)`; `card-link bez modula 403`; `iznos 0 ili negativan 422`; web: `dugme prikazuje status linka i „Pošalji novi link" posle neuspeha`.
- [ ] **Korak 2:** migracije, provider, servisi, stranice (stranica plaćanja ima Back to top i tekst da kartični podaci ne prolaze kroz hotel).
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: provera potpisa, poređenje iznosa, provera isteka, idempotentnost `payFromHub`.

---

### Task 15: Guest portal

**Fajlovi:**
- Create: `apps/hotel-hub/src/db/migrations/0007_portal.sql`, `src/portal/{portal.service.ts,portal.controller.ts,portal-purge.ts,portal.service.spec.ts}`; `apps/hotel-hub-web/src/app/portal/[token]/page.tsx`, `src/components/{checkin-form.tsx,guide-view.tsx}` + testovi; `apps/hotel-api/src/db/migrations/0029_online_checkin.sql`, `src/guest-portal/{guest-portal.service.ts,guest-portal.controller.ts,guest-portal.service.spec.ts}`, test `apps/hotel-web/src/components/online-checkin-panel.test.tsx`, `src/app/podesavanja/vodic/page.tsx`
- Modify: `apps/hotel-web/src/components/online-checkin-panel.tsx` (ljuštura iz Zadatka 1), `apps/hotel-hub/src/portal/portal.module.ts`, `apps/hotel-api/src/guest-portal/guest-portal.module.ts`
- Test: `apps/hotel-hub/test/portal.e2e-spec.ts`, `apps/hotel-api/test/guest-portal.e2e-spec.ts`

**Interfaces:**
- Hotel: `property_settings` dobija `guide jsonb`, `house_rules jsonb`; `portal_link(id, property_id, reservation_id, token_hash, expires_at, revoked_at null)`; `online_checkin(id, property_id, reservation_id, payload_enc text, received_at, applied_at null)` (šifrovano `SecretBox`, R11). `POST /reservations/:id/portal-link` `{ key }` (`portal.manage`) pravi token (32 bajta), šalje `portal.invite` i mejl `portal_invite`; otkaz rezervacije i odjava šalju `portal.revoke`. Handler `portal.checkin` upisuje `online_checkin`. `GET /reservations/:id/online-checkin` (`portal.view`) dešifruje za recepciju; `POST …/apply` označava preneto.
- Hub: `portal(id, tenant_id, portal_id, token_hash unique, reservation_number, arrival, departure, guest_count, guide jsonb, house_rules jsonb, expires_at, submitted_at null)`, `portal_submission(id, tenant_id, portal_id, payload jsonb, delivery_id)`. `GET /v1/portal/:token` i `POST /v1/portal/:token/checkin` `{ key, guests, arrivalTime?, rulesAccepted: true }`; posle ACK-a `portal.checkin` red iz `portal_submission` i `delivery.payload` se brišu (`portal-purge`, isti posao i za istekle portale posle `departure`). Nepoznat, opozvan, istekao token: isti 404.

- [ ] **Korak 1: Testovi:** hub: `posle ack-a nema ličnih podataka ni u portal_submission ni u delivery.payload (SELECT po imenu gosta)`; `pre ack-a podaci postoje i šalju se ponovo`; `token posle portal.revoke 404 isto kao nepoznat`; `broj gostiju veći od guest_count 422`; `rulesAccepted false 422`; `drugi checkin istog portala 409 checkin_submitted`; `bez hotel.guest_portal 404`; hotel: `payload_enc ne sadrži ime u čistom obliku`; `isti portal.checkin dvaput: jedan red`; `otkaz šalje portal.revoke`; `housekeeping 403`; web portala: `vodič i kućni red na jeziku gosta, fallback EN`, `Back to top`, `forma je pregledna na 375 px`.
- [ ] **Korak 2:** migracije, servisi, posao čišćenja (svakih 10 min u hub procesu), stranice.
- [ ] **Korak 3:** commit, push, CI zelen. Mutacija: brisanje posle ack-a, provera opoziva, `tenant_id` u pretrazi tokena.

---

### Task 16: Zaokruživanje faze

**Fajlovi:**
- Modify: `docs/contracts/admin-panel.md` (zahtevi: `hosted_service` token za proizvod `hotel` za hub; licenca staging instalacije mora imati `hotel.booking_engine`, `hotel.website`, `hotel.guest_portal`, `hotel.card_payments` i limite `website_languages`, `gallery_storage_gb`), `CLAUDE.md` (servisi `hotel-hub-api-claude` i `hotel-hub-web-claude`, volume-i, uparivanje kroz `tenant-cli`, Turnstile i SMTP huba, mock plaćanje samo na stagingu), `.env.example`
- Create: `docs/reports/<datum>-faza-3-izvestaj.md`, `scripts/smoke-3.mjs`
- Test: `apps/hotel-api/test/manifest.spec.ts`, `apps/hotel-api/test/licensed-routes.e2e-spec.ts` (sve nove rute klasifikovane)

- [ ] **Korak 1:** proveri da su sve nove rute klasifikovane, da je `safe_mode_allowed` tačno pet novih stavki, da manifest nije menjan.
- [ ] **Korak 2:** `smoke-3.mjs` (pokreće samo vlasnik): uparivanje, objava, zahtev sa javnog API-ja, potvrda, IPS QR, mock link za karticu, portal i check-in; ostavlja prave podatke i to piše u izlazu, kao `smoke-1b`.
- [ ] **Korak 3:** izveštaj: šta je gotovo, šta nije proveravano (staging sa hubom, pravi SMTP huba, Caddy i Let's Encrypt, WordPress ručno, teme na pravim uređajima, `sharp` na NAS slici), izostavljeno (lista iznad), Rulings R1–R13 sa cenom i pretpostavke P1–P5 sa statusom.
- [ ] **Korak 4:** završna recenzija cele grane (četiri recenzenta: `hotel-api`, hub i protokol, web i teme, infrastruktura i ugovori), jedan talas ispravki, push, CI zelen. Spajanje u `master`, deploy i uparivanje staginga samo uz korisnika.
