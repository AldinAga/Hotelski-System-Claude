# Faza 5 (stan na dan): plan implementacije

> **Za agente:** OBAVEZNA VEŠTINA: koristi superpowers:subagent-driven-development (preporučeno) ili superpowers:executing-plans. Koraci imaju polja `- [ ]`. Uz pisanje testova učitaj i `tdd-extras`, a uz zadatke 4, 10 i 11 i `backend-review-extras`.

**Cilj:** Režim stan na dan (jedinice na različitim adresama, naknade, depozit, čišćenje između gostiju), šablonske poruke kroz email, SMS i WhatsApp, kod brave vezan za boravak (izdavanje i opoziv), vlasnici jedinica sa ugovorom, obračunom i isplatama, i portal za vlasnika sa strogom izolacijom podataka po vlasniku.

**Arhitektura:** Novi Nest moduli u `apps/hotel-api` (`rentals`, `owners`, `owner-portal`, `access`, `messaging`) na postojećem obrascu (modul, kontroler, servis, SQL kroz `tx.execute(sql\`…\`)`), migracije `<R1>`–`<R8>`, nove stranice u `apps/hotel-web`. Spoljni sistemi (brave, SMS, WhatsApp) idu iza adaptera `LockProvider` i `MessagingProvider`; podrazumevana implementacija je Noop koja beleži iskren neuspeh, a lažne implementacije postoje samo u testovima. Pozivi provajdera idu van DB transakcije, kroz red sa ponavljanjem (obrazac `OutboxDispatcher`), pokrenut iz `start-services.ts` na `CLOCK`.

**Tehnologije:** TypeScript, NestJS, PostgreSQL 16, Jest (pravi PostgreSQL), Next.js 15 + Vitest. Bez novih paketa (`pnpm-lock.yaml` se ne menja): HTTP ka provajderima ide kroz `fetch`, PDF obračuna je stranica za štampu.

**Spec:** `docs/specs/2026-10-10-hotel-system-design.md` (§4.2 redovi `messaging`, `door_locks`, `rentals`, `owners`; §4.3 limit `owners`; §5.1 `owner`; §5.2 `unit`; §5.4 `access_code`; §5.5 `owner_statement`; §7 redovi Brave i Poruke; §8; §11 faza 5; §12 pitanja 4, 5, 6). Obrazac: `docs/superpowers/plans/2026-12-08-phase-2-operations.md`, ugovor `docs/contracts/admin-panel.md`.

## Preduslovi i okruženje

- Rad ide u worktree `D:\Claude\Hotelski system-p5` (grana `phase-5-rentals` od `master`), a paralelni zadaci u `system-p5-<oblast>` (grane `phase-5-<oblast>`, okidač CI-ja je `phase-**`). Worktree-ovi `system-p2*` i `system-p6*` pripadaju drugim sesijama i ne diraju se.
- Na računaru nema Docker-a ni `pnpm install`: testovi i `typecheck` se pokreću samo kroz GitHub Actions. Zadatak je gotov kad je CI zelen za tačan SHA (`https://api.github.com/repos/AldinAga/Hotelski-System-Claude/actions/runs?head_sha=<sha>`).
- Ne dirati: POS repo, Admin Panel repo, `pnpm-lock.yaml`, `product/manifest.json` (svi moduli faze 5 već postoje, vidi Ruling 1). Deploy, `publish-manifest.mjs` i NAS samo uz korisnika.
- **Pretpostavka o migracijama (P1):** `master` ima `0001`–`0019`; faza 6 drži `0020_platform_telemetry.sql` na `phase-6-fix` i `phase-6-licensing` (ostale `phase-6-*` grane još imaju staro ime `0014_platform_telemetry.sql`). Plan faze 3 (`2026-12-09-phase-3-hub-online.md`) rezerviše `0021`–`0029` u `hotel-api`, a plan faze 4 (`2026-12-09-phase-4-channels.md`) dva simbolična broja posle nje. Faza 5 zato koristi simbolične brojeve `<R1>`–`<R8>` (osam fajlova, unapred podeljenih po zadacima, da se paralelne grane faze 5 ne sudare): `<R1>` je prvi slobodan broj na `master`-u u trenutku grananja `phase-5-rentals`, a `<Rn> = <R1> + n - 1`. Ako su faze 3 i 4 spojene kako su planirane, to je `0032`–`0039`; ako faza 5 ide pre njih, `0021`–`0028`, pa se faze 3 i 4 pomeraju. Pre prvog spajanja u `master` proverava se `git ls-tree master apps/hotel-api/src/db/migrations`; ako je neko u međuvremenu zauzeo neki broj, faza 5 preimenuje **svoje** fajlove na sledeće slobodne brojeve pre spajanja (posle spajanja ime se ne menja, `schema_migrations.name` je ključ). Migrator primenjuje fajlove po imenu i ne proverava rupe (`src/db/migrate.ts`).

## Globalna ograničenja

- Novac: celobrojne minor jedinice, RSD. Procenti su bazni poeni (`_bp`, 1 % = 100). Zaokruživanje provizije: `Math.round` nad `base * bp / 10000` sa simetričnim znakom (`-x` daje `-round(x)`), jednom po stavci obračuna, nikad po zbiru pa nazad.
- Svaka poslovna tabela nosi `property_id`, jedinstven `(property_id, id)` i složene strane ključeve `(property_id, x_id)`, kao `0005`–`0019`. Migracija se ne menja posle prvog commita u `master`; bez `BEGIN`/`COMMIT` i `CREATE INDEX CONCURRENTLY`.
- Svaki kontroler-metod nosi `@LicensedAction(modul, akcija)` ili `@Unlicensed()`. Akcije faze 5 i moduli: `rental.view`, `rental.manage`, `rental.deposit` (`hotel.rentals`); `owner.view`, `owner.manage`, `owner.statement`, `owner.payout` (`hotel.owners`); `owner_portal.auth`, `owner_portal.view`, `owner_portal.block` (`hotel.owners`); `messaging.view`, `messaging.template`, `messaging.send` (`hotel.messaging`); `lock.view`, `lock.manage`, `lock.code.view`, `lock.code.reissue` (`hotel.door_locks`). Prefiks `messaging.` je namerno različit od `message.` (akcije 1b na `hotel.core`, `ACTIONS_1B` u `test/routes.ts`).
- `SAFE_MODE_ALLOWED` dobija tačno osam: `rental.view`, `rental.deposit` (gostu u kući se depozit vraća ili zadržava pri odlasku), `owner.view`, `owner_portal.auth`, `owner_portal.view`, `messaging.view`, `lock.view`, `lock.code.view` (gost u kući i dalje ulazi u stan). Sve ostalo je blokirano u sigurnom režimu.
- **Opoziv koda nikad ne zavisi od licence.** Isključen `hotel.door_locks`, istekla licenca ili sigurni režim zaustavljaju izdavanje novih kodova, a opoziv i istek postojećih rade dalje. Isto važi za otkazivanje zakazanih poruka.
- Isključen modul ne briše podatke i ne prekida otvorene boravke (§4.5): check-in i check-out rade isto sa i bez modula faze 5.
- Kod brave se čuva samo šifrovan (`SecretBox` iz `src/licensing/secret-box.ts`, ključ `HOTEL_SECRET_KEY`); nikad u `audit_log`, `outbox_message.payload`, `outbox_attempt.error`, logu ni u odgovoru greške. Bez `HOTEL_SECRET_KEY` izdavanje je 503 `secret_key_missing`, a opoziv radi (ne treba mu kod).
- Instalacija ima tačno jedan objekat (`property_singleton`), pa je izolacija „po tenantu“ izolacija instalacije i `property_id` predikat ostaje kao u fazama 1–2. Nova granica koju faza 5 dokazuje mutacionim testovima je **vlasnik jedinice** (`owner_id` iz sesije, Zadaci 10 i 11).
- Uloga `owner` u `app_user` je vlasnik instalacije. Vlasnik stana je **`unit_owner`** u kodu, „vlasnik jedinice“ u tekstu; nikad se ne meša sa ulogom `owner`.
- Tekstovi korisniku na srpskom latinicom sa dijakriticima; kodovi grešaka engleski `snake_case`. Ključ idempotentnosti je `key` u telu (`parseKey`). Aktor bez `app_user` (vlasnik jedinice, raspoređivač) piše `actorUserId: null` i `after.actor = 'unit_owner:<id>'` odnosno `'system:access'`, kao čistačica u fazi 2.
- Svaka nova stranica ima „Back to top“: unutar aplikacije kroz `AppShell`, portal vlasnika sam (`BackToTop variant="portal"`, `aria-label` na jeziku stranice).
- Pre sledećeg zadatka: commit, push, CI zelen. Zaštitni testovi (licenca, uloga, vlasnik, token, idempotentnost, opoziv) dokazuju se jednim mutacionim commitom po zadatku: zasebno se uklone provere koje zadatak testira, push, CI mora pasti **na tim testovima sa porukom koja imenuje uklonjenu proveru**, pa `git revert`.

## Odluke (Rulings) i pretpostavke sa cenom greške

1. **Moduli:** `hotel.rentals`, `hotel.owners`, `hotel.door_locks`, `hotel.messaging` već su u `product/manifest.json` (`core: false`); ključ za brave je `hotel.door_locks` (spec §4.2), ne `hotel.locks`. Manifest ostaje `0.1.0`. Novo je samo da licenca mora nositi limit `owners`. Cena greške: ako Admin Panel ne prima limit `owners` u planu, kreiranje vlasnika je 403 `limit_exceeded`; to je zahtev u `admin-panel.md`, ne kod.
2. **Provajder brava (§12.4, otvoreno):** faza 5 isporučuje `LockProvider`, `NoopLockProvider` (podrazumevano, svaki poziv je neuspeh „Brava nije podešena.“) i `MockLockProvider` (uspeva, ne dira nijednu bravu; uključuje se samo sa `LOCK_PROVIDER=mock`, API pri pokretanju loguje upozorenje, testovi ga koriste sa skriptovanim odgovorima). Mock služi za demo na stagingu; u produkciji se ne uključuje. Pretpostavka: prvi pravi provajder je pametna brava preko oblaka proizvođača (HTTP, ključ API-ja u `hotel.env`), sa operacijama „napravi PIN za period“ i „obriši PIN“. Enkoderi kartica i `hotel-device-agent` su van faze 5. Cena greške: ako prvi proizvođač ne zna PIN sa periodom važenja, raspoređivač mora sam da briše kod na vreme (već radi tako, `valid_until` je naš), pa trošak je samo adapter; ako proizvođač sam bira kod, `issue` već vraća `code?`.
3. **WhatsApp i SMS (§12.6, otvoreno):** `MessagingProvider` po kanalu (`sms`, `whatsapp`), podrazumevano Noop („SMS nije podešen.“ / „WhatsApp nije podešen.“), a `SMS_PROVIDER=mock` / `WHATSAPP_PROVIDER=mock` uključuje `MockMessagingProvider` (pamti poruku, ništa ne šalje, upozorenje pri pokretanju). Pretpostavka: WhatsApp ide preko Business Platform (Cloud API) ili BSP-a sa **unapred odobrenim šablonima**, pa naš šablon za kanal `whatsapp` nosi `externalTemplateName` i listu parametara umesto slobodnog teksta. Cena greške: BSP bez šablona traži samo drugi adapter; BSP sa drugačijim modelom parametara menja `render` za `whatsapp` (jedan fajl).
4. **Ko izdaje račun, ko prijavljuje, ko plaća taksu (§12.5, otvoreno):** tri podešavanja po jedinici, `invoice_party`, `registration_party`, `tax_party`, svako `operator` | `owner`, podrazumevano `operator`. Softver podržava oba. U fazi 5 `invoice_party` menja prodavca na dokumentu (Zadatak 4); `registration_party` i `tax_party` se čuvaju i izlažu kroz `OwnersService.partiesOf`, a koristi ih e-Turista kad stigne (nije na `master`-u). Cena greške: nijedna u kodu; pogrešna podrazumevana vrednost menja se podešavanjem.
5. **Serija brojeva kad račun izdaje vlasnik:** isti brojač objekta (`document_counter`), a dokument nosi snimak vlasnika kao prodavca i operatera kao posrednika. Cena greške: ako knjigovođa traži seriju po vlasniku, nova migracija dodaje `issuer_key` u ključ `document_counter` (podrazumevano `operator`), postojeći dokumenti ostaju. Jedan folio daje jedan dokument jednog prodavca; podela naknade za čišćenje na drugi račun je van faze 5.
6. **Principal portala:** vlasnik jedinice nije `app_user`. Posebne tabele `unit_owner_account` i `owner_session`, kolačić `hotel_owner_session`, rute `@Public()` + `OwnerSessionGuard`. Razlog: `AuthGuard` pušta svaku sesiju kroz rute bez `@Roles` (npr. `GET /housekeeping/board`), pa bi nova uloga procurela. Cena: `unit_block.created_by` je `NOT NULL REFERENCES app_user`, pa migracija `<R8>` ga pravi nullable i dodaje `created_by_owner_id` sa `CHECK (num_nonnulls(created_by, created_by_owner_id) = 1)`; `UnitBlocksService.createInTx` dobija `BlockActor`.
7. **Bez TOTP-a za vlasnika jedinice:** lozinka (politika `assertPasswordPolicy`), throttle kroz `login_attempt` sa ključem `owner:<email>`, Turnstile kad je uključen. Cena: preuzet nalog vidi prihode i zauzetost tog vlasnika (bez imena gostiju), ne i podatke drugih. TOTP se dodaje kasnije bez migracije podataka (kolona `totp_secret` nullable već u `<R8>`).
8. **Pripisivanje prihoda obračunu:** po `folio_line.business_date` u periodu i jedinici boravka, uz ugovor koji važi tog dana. Ispravke posle izdatog obračuna padaju u sledeći period. Izdat obračun je neizmenjiv (`folio_append_only()` okidač). Cena: vlasnik vidi ispravku mesec kasnije; ponovno otvaranje obračuna ne postoji.
9. **Provizija OTA (faza 4 nije na `master`-u):** port `OTA_COMMISSION` (Zadatak 9) sa Noop implementacijom koja ne zna proviziju. Obračun tada računa 0 i označava svaku rezervaciju sa `channel` kao `otaCommissionKnown: false`; izdavanje takvog obračuna traži `acknowledgeUnknownCommission: true` u telu (inače 409 `ota_commission_unknown`).
10. **Portal za goste (faza 3 nije na `master`-u):** plan faze 3 (Zadatak 15) pravi online check-in u `src/guest-portal/` (`guest-portal.module.ts`, `guest-portal.service.ts`) i ostavlja otkrivanje koda fazi 5. Faza 5 dodaje u isti direktorijum samo `guest-portal.port.ts` i `guest-portal-port.module.ts` (drugi nazivi, bez sudara): port `GUEST_PORTAL` (Zadatak 6) sa `checkInLink(stayId)` i `onlineCheckInDone(stayId)`; Noop vraća `null` / `false`. Poruka `pre_arrival` čiji šablon traži `{{checkInLink}}` se tada čuva kao `skipped` („Portal za goste nije dostupan.“). Uslov izdavanja koda `online_check_in` se odbija u podešavanjima (422 `requires_guest_portal`) dok je port Noop. Kad je faza 3 spojena, njen `GuestPortalService` implementira port (zamena providera u `guest-portal-port.module.ts`, jedan red), a `AccessService.codeForGuest(stayId)` je ugovor za otkrivanje koda u portalu. Cena greške: ako faza 3 imenuje drugačije stanje online check-in-a, menja se samo adapter porta.
11. **Depozit:** samo gotovina, van folija (nije prihod): `held` → `returned` ili `retained` (deo ili ceo); zadržan iznos postaje stavka folija `kind='fee'` sa razlogom. Rezervacija sredstava na kartici čeka `hotel.card_payments` (faza 3).
12. **Naknade nisu u ponudi ni u potvrdi:** knjiže se pri check-in-u (Zadatak 2); `quote` i potvrda rezervacije prikazuju samo smeštaj, a šablon poruke može da pomene naknade tekstom. Cena: gost vidi čišćenje tek na računu; dodavanje u `ReservationsService.quote` je zaseban posao posle faze 5, bez migracije.
13. **Pravac zavisnosti modula (bez ciklusa):** `MailModule` ne uvozi ništa iz faze 5; dispečer za šablone faze 5 zove `MESSAGE_RESOLVER` (token iz `MailModule`, implementacija u `MessagingModule`). `MessagingModule` → `MailModule`, `AccessModule`, `GuestPortalPortModule`. `AccessModule` → `FolioModule`, `GuestPortalPortModule`, `RentalsModule`, nikad `MessagingModule` (poruka sa kodom čeka kod sama, Zadatak 8). `FolioModule` → `OwnersModule` (`partiesOf`); `OwnersModule` čita folio samo SQL-om, bez `FolioModule`. Naknade i depozit su `RentalChargesModule` (→ `FolioModule`, `RentalsModule`), a `RentalsModule` ne uvozi folio.
14. **Kalendar:** postojeći `/kalendar` (`src/calendar`, `calendar-grid.tsx`) već prikazuje jedinice bez tipa i blokove sa razlogom `owner_use`; faza 5 ga ne menja, a `/domacin` linkuje na njega.
## Review Focus

1. Boravak se otkaže, postane no-show, rano odjavi ili promeni jedinicu posle izdatog koda: kod stare jedinice se opoziva, i kad je `hotel.door_locks` isključen ili je licenca u sigurnom režimu (Zadatak 8).
2. Vlasnik jedinice pita portal za jedinicu, obračun ili blok drugog vlasnika, ili za datume pre i posle svog ugovora: isti 404 kao za nepostojeći resurs, bez razlike u telu (Zadatak 11).
3. Boravak preko granice meseca ili preko promene vlasnika jedinice: noći pripadaju vlasniku čiji ugovor važi taj dan, ukupan zbir svih obračuna jednak je zbiru stavki (Zadatak 9).
4. Zakazana poruka sa kodom za boravak koji je u međuvremenu otkazan ili premešten: ne odlazi, ili odlazi sa kodom nove jedinice; kod nikad nije u `payload`-u (Zadaci 6 i 8).
5. Isti dan odlazak i dolazak u istoj jedinici: zadatak čišćenja nosi rok tog dana i dodeljuje se podrazumevanoj čistačici; dolazak sledećeg gosta ne čeka check-out da bi dobio kod, a kod prethodnog ističe na `valid_until` (Zadaci 3 i 7).

## Paralelizacija

- **Talas A (paralelno, različiti fajlovi i migracije):** Zadatak 1 (`<R1>`), Zadatak 5 (`<R5>`).
- **Talas B (posle 1 i 5):** Zadaci 2 (`<R2>`), 3 (`<R3>`), 4 (`<R4>`) i 6 (bez migracije) paralelno.
- **Talas C:** Zadatak 7 (`<R6>`, posle 1 i 6: `checkTimesOf`, `GUEST_PORTAL`), Zadatak 9 (`<R7>`, posle 2 i 4), Zadatak 10 (`<R8>`, posle 4), paralelno.
- **Talas D:** Zadatak 8 (posle 6 i 7) i Zadatak 11 (posle 9 i 10) paralelno; Zadatak 12 posle 1–9; Zadatak 13 posle 11; Zadatak 14 poslednji.
- Zajednički fajlovi koje više zadataka menja (`src/app.module.ts`, `src/licensing/safe-mode.ts`, `src/start-services.ts`, `test/manifest.spec.ts`, `hotel-web/src/lib/messages.ts`, `src/stays/stay-lifecycle.service.ts` i `src/reservations/reservations.service.ts` u talasima B i D): svaki zadatak dodaje samo svoje redove; sukob pri spajanju se rešava spajanjem oba dodatka.

## Pokrivenost spec-a i svesno izostavljeno

Pokriveno: §4.2 `rentals` (adrese i koordinate, kućni red, oprema, naknade, depozit, PWA domaćina), `messaging` (po događaju, email, SMS, WhatsApp, šabloni po jeziku), `door_locks` (pametne brave i kutije za ključ kao rezervni kod), `owners` (vlasnici, ugovori, mesečni obračun, portal); §4.3 `owners`; §5.4 `access_code`; §5.5 `owner_statement`; §7 redovi Brave i Poruke; §8 tok gosta do čišćenja, agencija, obveznik po jedinici.
Izostavljeno, upisuje se u izveštaj: pravi provajderi brava, SMS-a i WhatsApp-a (otvorena pitanja 4 i 6); enkoderi kartica, limit `lock_encoders` i `hotel-device-agent`; mapa jedinica (koordinate se čuvaju, mapa čeka ključ za tile servis); rezervacija sredstava na kartici; e-Turista prema `registration_party` (čeka 1c); poseban PDF fajl (štampa iz pregledača); portal vlasnika na engleskom; molba za recenziju na OTA (samo poruka gostu); offline keš PWA-a.

---

### Task 1: Rentals jedinica (profil, obveznici)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/<R1>_rentals.sql`, `src/rentals/rentals.module.ts`, `rentals.controller.ts`, `rentals.service.ts`, `rentals.service.spec.ts`
- Modify: `src/app.module.ts`, `src/licensing/safe-mode.ts`, `src/db/schema.ts` (samo ako se koriste Drizzle graditelji)
- Test: `apps/hotel-api/test/rentals.e2e-spec.ts`

**Interfaces:**
- Migracija `<R1>`: `ALTER TABLE unit ADD` `latitude numeric(9,6) NULL CHECK (-90..90)`, `longitude numeric(9,6) NULL CHECK (-180..180)`, `house_rules jsonb NULL` (`{sr, en}`), `amenities text[] NOT NULL DEFAULT '{}'`, `check_in_time time NULL`, `check_out_time time NULL`, `invoice_party`, `registration_party`, `tax_party` (svaka `text NOT NULL DEFAULT 'operator' CHECK IN ('operator','owner')`); `property_settings ADD default_check_in_time time NOT NULL DEFAULT '14:00'`, `default_check_out_time time NOT NULL DEFAULT '10:00'`.
- `RentalsService.profile(unitId): Promise<RentalProfile>`, `update(unitId, body, actor): Promise<RentalProfile>`. Kolone `*_party` se ovde samo čuvaju; njihovo tumačenje (`partiesOf`) je u Zadatku 4 (Ruling 13).
- `RentalsService.checkTimesOf(tx, propertyId, unitId): Promise<{ checkIn: string; checkOut: string }>` (jedinica, pa podešavanje objekta); koriste je Zadaci 3, 6 i 7.
- Rute: `GET /rentals/units/:id` (`rental.view`, svi prijavljeni), `PUT /rentals/units/:id` (`rental.manage`, owner/manager). Vrednost `owner` u `*_party` bez `hotel.owners` je 403 `module_not_licensed` (polje `field`), a sa modulom bez važećeg ugovora 422 `unit_has_no_owner` (proverava se u Zadatku 4; ovde se `owner` odbija 422 dok `OwnersModule` ne postoji).

- [ ] **Korak 1: Testovi** (`reset({ modules: [..., 'hotel.rentals'] })`): `PUT čuva adresu, koordinate, kućni red sr/en, opremu i vremena; GET vraća isto`; `latitude 91 je 422 sa poljem latitude`; `kućni red bez sr je 422`; `check_in_time bez vrednosti pada na podešavanje objekta (checkTimesOf)`; `receptionist PUT 403 forbidden_role`; `modul isključen: obe rute 403 module_not_licensed`; `sigurni režim: GET 200, PUT 403`; `invoice_party=owner bez hotel.owners 403`.
- [ ] **Korak 2:** migracija, servis, kontroler; svaka izmena kroz `AuditService.record` (`rental.profile`).
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se provera modula za `*_party` i provera uloge.

---

### Task 2: Naknade i depozit

**Fajlovi:**
- Create: `src/db/migrations/<R2>_rental_fees.sql`, `src/rental-charges/rental-charges.module.ts` (Ruling 13), `fees.service.ts`, `fees.service.spec.ts`, `fees.controller.ts`, `deposits.service.ts`, `deposits.controller.ts`
- Modify: `src/stays/stay-lifecycle.service.ts` (`checkIn`, posle `ensureFolio`), `src/stays/stays.module.ts`, `src/app.module.ts`
- Test: `test/rental-fees.e2e-spec.ts`

**Interfaces:**
- Migracija `<R2>`: `rental_fee(id, property_id, unit_id, kind 'cleaning'|'extra_person'|'other', name jsonb {sr,en}, amount_minor bigint > 0, per 'stay'|'night'|'person_night', included_persons int NOT NULL DEFAULT 0, vat_rate_bp int NULL, active bool)`; `folio_line.source_type` CHECK proširen vrednošću `rental_fee`; jedinstven indeks `(property_id, source_id) WHERE source_type = 'rental_fee'`, `source_id = '<stayId>:<feeId>'`; `rental_deposit(id, property_id, stay_id, amount_minor > 0, status 'held'|'returned'|'retained', retained_minor bigint NOT NULL DEFAULT 0 CHECK (0 <= retained_minor <= amount_minor), reason text, folio_line_id uuid NULL, created_by, created_at, closed_at)`, jedinstven `(property_id, stay_id)`.
- `FeesService.postOnCheckIn(tx: Tx, input: { propertyId: string; stayId: string; unitId: string; businessDate: string; nights: number; persons: number }): Promise<void>`: ne radi ništa bez `hotel.rentals`; `extra_person` = `max(0, persons - included_persons) * amount * noći`; iznos 0 se ne knjiži. Poziva ga `checkIn` u istoj transakciji, posle `ensureFolio` (red zaključavanja 6 u komentaru `stay-lifecycle.service.ts` ostaje poslednji).
- Rute: `GET/PUT /rentals/units/:id/fees` (`rental.view` / `rental.manage`, owner/manager); `POST /stays/:id/deposit` (`rental.deposit`, telo `{ amountMinor, key }`), `POST /stays/:id/deposit/return`, `POST /stays/:id/deposit/retain` (telo `{ amountMinor, reason, key }`; `reason` obavezan), `GET /stays/:id/deposit`. Zadržan iznos pravi stavku `kind='fee'`, `source_type='manual'`, opis „Zadržan depozit: <razlog>“; folio mora biti otvoren (409 `folio_closed`).

- [ ] **Korak 1: Testovi:** `check-in sa naknadom čišćenja per=stay: jedna stavka u foliju`; `extra_person sa 4 osobe i included_persons=2 za 3 noći: 2*iznos*3`; `ponovljen hook za isti boravak ne pravi drugu stavku (jedinstven indeks)`; `bez hotel.rentals check-in ne pravi stavke i uspeva`; `naknada 0 se ne knjiži`; `depozit held, pa retain 3000 od 10000: stavka 3000, status retained, retained_minor 3000`; `retain veći od depozita 422`; `return posle retain 409 deposit_closed`; `isti key ne pravi drugi depozit`; `retain na zatvorenom foliju 409 folio_closed`; `modul isključen: rute 403`.
- [ ] **Korak 2:** migracija, servisi, hook u `checkIn`.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se jedinstveni indeks i provera modula u hooku.

---

### Task 3: Čišćenje između gostiju

**Fajlovi:**
- Create: `src/db/migrations/<R3>_turnover.sql`, `src/housekeeping/turnover.service.ts`, `turnover.service.spec.ts`
- Modify: `src/housekeeping/housekeeping.service.ts` (`onCheckOut`), `housekeeping.controller.ts`, `housekeeping.module.ts`
- Test: `test/turnover.e2e-spec.ts`

**Interfaces:**
- Consumes: Zadatak 1 (`checkTimesOf`), postojeći `housekeeping_task`, `cleaner`.
- Migracija `<R3>`: `unit ADD default_cleaner_id uuid NULL` (složen FK na `cleaner`), `housekeeping_task ADD due_on date NULL, due_time time NULL`.
- `HousekeepingService.onCheckOut` (postojeći potpis) dopunjuje zadatak: `due_on/due_time` = sledeći dolazak u toj jedinici (status `expected`, potvrđena rezervacija) i njegov `check_in_time`, a `cleaner_id` = `unit.default_cleaner_id` kad je ta čistačica aktivna i `hotel.rentals` licenciran. Bez sledećeg dolaska `due_on` ostaje prazno.
- `TurnoverService.day(day: string): Promise<TurnoverRow[]>`, `TurnoverRow = { unitId; unitName; departure: { stayId; checkOutTime } | null; arrival: { stayId; checkInTime } | null; sameDay: boolean; taskStatus: 'open'|'done'|null; cleanerName: string | null }`, bez imena gostiju.
- Rute: `GET /housekeeping/turnover?day=YYYY-MM-DD` (`hk.view`, `hotel.housekeeping`), `PUT /units/:id/default-cleaner` (`cleaner.manage`, owner/manager, telo `{ cleanerId: string | null }`; deaktivirana čistačica 422).

- [ ] **Korak 1: Testovi:** `odlazak i dolazak isti dan: sameDay=true, zadatak due_on=taj dan, due_time=check_in_time jedinice`; `check-out sa podrazumevanom čistačicom: zadatak dodeljen njoj, vidi ga na svom linku`; `deaktivirana podrazumevana čistačica: zadatak nije dodeljen`; `bez hotel.rentals: zadatak bez roka i bez dodele (ponašanje faze 2)`; `turnover za dan bez kretanja vraća prazan niz, a za dan sa kretanjem u istom semenu vraća red (isti test, oba dana)`; `turnover ne sadrži ime gosta (proverava se odsustvo prezimena iz DEFAULT_HOLDER u telu)`; `housekeeping uloga vidi turnover`.
- [ ] **Korak 2:** migracija, servis, izmena hooka.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se provera `active` čistačice i filtriranje imena.

---

### Task 4: Vlasnici jedinica, ugovori i prodavac na računu

**Fajlovi:**
- Create: `src/db/migrations/<R4>_unit_owners.sql`, `src/owners/owners.module.ts`, `owners.controller.ts`, `owners.service.ts`, `owners.service.spec.ts`
- Modify: `src/rentals/rentals.service.ts` (provera `unit_has_no_owner` kroz `OwnersService.ownerOf`), `src/folio/documents.service.ts` (prodavac, oko reda 348), `src/folio/folio.module.ts` (uvozi `OwnersModule`), `src/licensing/licence.service.ts` (`LimitKey` dobija `'owners'`), `src/app.module.ts`, `src/licensing/safe-mode.ts`
- Test: `test/owners.e2e-spec.ts`

**Interfaces:**
- Migracija `<R4>`: `unit_owner(id, property_id, name, legal_kind 'legal_entity'|'entrepreneur'|'natural_person', tax_id text NULL, registry_id_enc text NULL, address, city, postal_code, email citext NULL, phone, bank_account, vat_payer bool DEFAULT false, active bool)`, jedinstven `(property_id, tax_id) WHERE tax_id IS NOT NULL`; `owner_contract(id, property_id, owner_id, unit_id, period daterange, commission_bp int CHECK 0..10000, monthly_fee_minor bigint DEFAULT 0, cleaning_fee_to 'operator'|'owner', ota_commission_borne_by 'owner'|'operator', note)` sa `EXCLUDE USING gist (unit_id WITH =, period WITH &&)` (jedinica ima najviše jednog vlasnika na dan).
- `OwnersService.ownerOf(tx: Tx, propertyId: string, unitId: string, day: string): Promise<string | null>` (jedini izvor „čija je jedinica tog dana“; koriste ga Zadaci 9 i 11). JMBG fizičkog lica čuva se šifrovan (`SecretBox`) i prikazuje maskiran, kao `seller.registryId`. PIB se proverava sa `isValidPib` (`src/legal/legal-ids.ts`), JMBG postojećim validatorom iz istog fajla.
- `LicenceService.assertLimit('owners', brojAktivnihVlasnika + 1)` pri kreiranju i ponovnoj aktivaciji.
- `OwnersService.partiesOf(tx: Tx, propertyId: string, unitId: string, day: string): Promise<{ invoice: Party; registration: Party; tax: Party }>`, `type Party = { kind: 'operator' } | { kind: 'owner'; ownerId: string }`; vraća `{ kind: 'owner', ownerId }` kad je kolona `owner` i `ownerOf` za taj dan postoji; inače `operator` (jedinica bez ugovora na dan dokumenta pada na operatera, uz `seller.fallback = true` u sadržaju).
- `DocumentContent` dobija `agent?: { legalName; taxId }` (operater kao posrednik) kad prodavac nije operater; `seller` je tada snimak `unit_owner` na dan izdavanja. Ruling 5: isti brojač.
- Rute: `GET /owners`, `GET /owners/:id` (`owner.view`, owner/manager), `POST /owners`, `PUT /owners/:id`, `POST /owners/:id/deactivate` (`owner.manage`, owner/manager), `POST /owners/:id/contracts`, `POST /owner-contracts/:id/end` (telo `{ endDate }`; ugovor se ne briše i ne menja unazad).

- [ ] **Korak 1: Testovi:** `drugi ugovor za istu jedinicu sa preklapanjem 409 contract_overlap`; `ugovor do 2026-12-31 i novi od 2027-01-01: ownerOf daje pravog vlasnika za oba dana`; `limit owners=1: drugi vlasnik 403 limit_exceeded`; `licenca bez limita owners: prvi vlasnik 403 (assertLimit)`; `PIB sa pogrešnom kontrolnom cifrom 422`; `JMBG nije u bazi u čistom obliku (SELECT po tabeli)`; `invoice_party=owner bez ugovora 422 unit_has_no_owner`; `račun za boravak u jedinici sa invoice_party=owner: seller je vlasnik, agent je operater, broj iz iste serije`; `isti račun posle izmene podataka vlasnika ostaje isti (snimak)`; `invoice_party=operator: dokument isti kao u fazi 2 (seller iz legal_profile, bez agent)`; `modul isključen 403`; `receptionist 403`.
- [ ] **Korak 2:** migracija, servis, izmene `partiesOf` i `DocumentsService`.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se EXCLUDE, provera limita i grana `owner` u prodavcu.

---

### Task 5: Kanali poruka (`MessagingProvider`)

**Fajlovi:**
- Create: `src/db/migrations/<R5>_messaging.sql`, `src/messaging/messaging.module.ts`, `messaging-provider.ts`, `noop-messaging.provider.ts`, `mock-messaging.provider.ts`, `phone.ts`, `phone.spec.ts`, `src/mail/message-resolver.ts`
- Modify: `src/mail/outbox.service.ts` (`EnqueueInput` dobija `channel`, `stayId?`), `src/mail/outbox.dispatcher.ts` (`deliver` bira prenos po kanalu), `src/mail/templates.ts` (`Template` postaje `string` validiran listom), `src/mail/mail.module.ts`
- Test: `test/messaging-channels.e2e-spec.ts` (koristi `MockMessagingProvider`, koji pamti poslato)

**Interfaces:**
- Migracija `<R5>`: `outbox_message` CHECK kanala postaje `('email','sms','whatsapp')`; CHECK šablona se uklanja (lista je u kodu, `TEMPLATES`; faza 3 isti CHECK proširuje u svojoj migraciji, pa se uklanja po koloni kroz `pg_constraint` u `DO` bloku, ne po zakucanom imenu); `ADD stay_id uuid NULL` (složen FK), `ADD language text NOT NULL DEFAULT 'sr'`; postojeći redovi ostaju `email`. Ista migracija pravi i tabelu `message_template` (kolone u Zadatku 6), da Zadatak 6 nema svoju migraciju.
- `interface MessagingProvider { readonly channel: 'sms' | 'whatsapp'; readonly configured: boolean; send(m: { to: string; text: string; whatsappTemplate?: { name: string; language: string; params: string[] }; messageId: string }): Promise<void> }`; greške kao `MailError` (`code`, `permanent`). Tokeni `SMS_PROVIDER`, `WHATSAPP_PROVIDER`; podrazumevano `NoopMessagingProvider` sa privremenom greškom „SMS nije podešen.“ / „WhatsApp nije podešen.“ (poruka ostaje vidljiva, „Pošalji ponovo“ radi).
- `normalizePhone(raw: string): string | null` u `phone.ts`: E.164, domaći `06x…` postaje `+3816x…`; nevažeći broj daje `null` i poruka je `skipped` sa razlogom „Gost nema ispravan broj telefona.“
- `MESSAGE_RESOLVER` (token u `src/mail/message-resolver.ts`): `interface MessageResolver { resolve(row: { id: string; template: string; channel: string; stayId: string | null; language: string; payload: unknown }): Promise<{ subject?: string; text: string; html?: string; whatsappTemplate?: { name: string; language: string; params: string[] } } | { skip: string } | { retry: string }> }`; podrazumevano `NullMessageResolver` (svaki nepoznat šablon je `{ skip: 'Šablon nije dostupan.' }`). Ugrađeni `reservation_*` šabloni ga ne koriste. `{ retry }` je privremen neuspeh sa istim backoff-om, `{ skip }` zatvara red kao `skipped` sa razlogom.
- Dispečer: isti `claim`, isti `BACKOFF_MINUTES`, isti zakup; `deliver` pita resolver za šablone faze 5, pa bira `MAIL_TRANSPORT` ili provajder po `channel`. Kanal `email` se ponaša tačno kao pre (postojeći `outbox.e2e-spec.ts` prolazi bez izmena).

- [ ] **Korak 1: Testovi** (`MockMessagingProvider` beleži poslato): `sms poruka ide kroz sms provajder, ne kroz mail`; `Noop sms: status failed posle poslednjeg pokušaja, razlog „SMS nije podešen.“, attempts raste`; `trajna greška provajdera: failed bez ponavljanja`; `resolver vraća skip: red skipped sa razlogom, provajder nije pozvan`; `resolver vraća retry: attempts raste, next_attempt_at po BACKOFF_MINUTES`; `pogrešan broj: skipped sa razlogom`; `normalizePhone: '064 123 4567' → '+381641234567', '+44 20 7946 0000' → '+442079460000', 'abc' → null`; `postojeći redovi email posle migracije imaju channel=email i language=sr` (kroz `test/upgrade.ts`); `outbox.e2e-spec.ts` nepromenjen prolazi.
- [ ] **Korak 2:** migracija, provajderi, izmena dispečera.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: `deliver` šalje sve kroz mail.

---

### Task 6: Šabloni po događaju i jeziku, zakazane poruke

**Fajlovi:**
- Create: `src/messaging/message-templates.service.ts`, `message-templates.controller.ts`, `message-render.ts`, `message-render.spec.ts`, `message-scheduler.service.ts`, `template-resolver.ts` (implementacija `MESSAGE_RESOLVER`), `src/guest-portal/guest-portal-port.module.ts`, `src/guest-portal/guest-portal.port.ts` (Ruling 10)
- Modify: `src/messaging/messaging.module.ts` (pruža `MESSAGE_RESOLVER` za `MailModule` kroz `MailModule.forResolver` ili globalni provider; bira se ono što ne pravi ciklus uvoza, Ruling 13), `src/reservations/reservations.service.ts` (`book`, `cancel`, `assignUnit`), `src/business-day/night-audit.service.ts` (`markNoShows`), `src/stays/stay-lifecycle.service.ts` (`checkOut`), `src/app.module.ts`, `src/licensing/safe-mode.ts`
- Test: `test/message-templates.e2e-spec.ts`

**Interfaces:**
- Consumes: Zadatak 5, Zadatak 1 (`checkTimesOf`, kućni red, adresa).
- Tabela `message_template` (pravi je migracija `<R5>` iz Zadatka 5): `(id, property_id, event, channel, language, subject text NULL, body text, whatsapp_template text NULL, send_offset_minutes int NOT NULL DEFAULT 0, active bool)`, jedinstven `(property_id, event, channel, language)`.
- Događaji (`MESSAGE_EVENTS`): `pre_arrival` (dan pre dolaska u 10:00 + offset), `arrival_access` (`valid_from - access_lead_minutes + 15 min`; resolver iz Zadatka 8 čeka kod kroz `{ retry }`), `departure` (dan odlaska u 08:00 + offset, molba za recenziju). Postojeći `reservation_confirmed`/`reservation_cancelled` ostaju ugrađeni; prilagođen šablon za njih, ako postoji, ima prednost.
- `renderTemplate(body: string, vars: TemplateVars, escapeHtml: boolean): string`; dozvoljene promenljive: `guest.firstName`, `reservation.number`, `stay.arrival`, `stay.departure`, `unit.name`, `unit.address`, `checkIn.time`, `checkOut.time`, `houseRules`, `checkInLink`, `accessCode`. Nepoznata promenljiva pri čuvanju je 422 `unknown_placeholder` (polje i ime). Telo SMS-a najviše 480 znakova.
- `GUEST_PORTAL` port: `interface GuestPortalPort { checkInLink(stayId: string): Promise<string | null>; onlineCheckInDone(stayId: string): Promise<boolean> }`, podrazumevano `NoopGuestPortal` (Ruling 10).
- `MessageSchedulerService.schedule(tx: Tx, propertyId: string, stayId: string): Promise<void>`: za svaki aktivan šablon događaja čiji kanal gost može da primi upisuje red u outbox sa `next_attempt_at` = vreme događaja, ključ `<event>:<channel>:<stayId>:<arrival>:<unitId>`. Upis je `ON CONFLICT (property_id, idempotency_key) DO UPDATE SET status='pending', attempts=0, last_error=NULL, next_attempt_at=… WHERE outbox_message.status='skipped'` (ne `enqueue`, koji je `DO NOTHING`), pa povratak boravka na raniju jedinicu (A→B→A) oživljava zatvoren red; `sent` i `sending` se ne diraju. `MessageSchedulerService.enqueueNow(tx: Tx, propertyId: string, stayId: string, event: MessageEvent, key: string): Promise<void>` šalje jedan događaj odmah (ručno slanje, Zadatak 8 ga ne koristi). `MessageSchedulerService.cancelFor(tx, propertyId, stayId, reason)`: svaki `pending`/`failed` red tog boravka postaje `skipped` sa razlogom. `book`, `assignUnit` zovu `cancelFor` pa `schedule`; `cancel`, `markNoShows`, `checkOut` (za `pre_arrival`) zovu `cancelFor`. `cancelFor` ne proverava licencu; `schedule` ne radi ništa bez `hotel.messaging` ili u sigurnom režimu.
- Promenljive se računaju **pri slanju** u `template-resolver.ts` (čita boravak i jedinicu tada), payload nosi samo `stayId` i događaj. `{{accessCode}}` u ovom zadatku daje `{ skip: 'Kod brave nije dostupan.' }`; Zadatak 8 ga povezuje.
- Rute: `GET /messaging/templates` (`messaging.view`), `PUT /messaging/templates` (`messaging.template`, owner/manager, telo `{ event, channel, language, subject?, body, whatsappTemplate?, sendOffsetMinutes, active }`), `POST /messaging/templates/preview` (`messaging.view`), `POST /stays/:id/messages/:event` (`messaging.send`, ručno slanje sada).

- [ ] **Korak 1: Testovi:** `render menja promenljive i escape-uje HTML za email, ne za sms`; `nepoznata promenljiva 422 sa imenom`; `gost sa language=en dobija en šablon, bez en pada na sr`; `rezervacija pravi pre_arrival za dan pre dolaska u 10:00 po vremenu objekta (Europe/Belgrade)`; `otkaz: pre_arrival postaje skipped i dispečer ga ne šalje`; `assignUnit: stari red skipped, novi sa novom jedinicom u ključu`; `jedinica A→B→A: red za A ponovo pending i šalje se jednom, red za B skipped`; `izmena šablona posle zakazivanja: šalje se novi tekst (render pri slanju)`; `no-show: zakazane poruke skipped`; `bez hotel.messaging rezervacija ne zakazuje ništa, otkaz i dalje zatvara ranije zakazane`; `pre_arrival sa {{checkInLink}} uz Noop portal: skipped „Portal za goste nije dostupan.“`; `ručno slanje dvaput istim key: jedan red`; `modul isključen 403; sigurni režim GET 200, PUT 403`.
- [ ] **Korak 2:** servisi, hookovi, kontroler.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: `cancelFor` uklonjen iz `cancel` i licenca dodata u `cancelFor`.

---

### Task 7: Kod brave (`LockProvider`, `access_code`, raspoređivač)

**Fajlovi:**
- Create: `src/db/migrations/<R6>_access_codes.sql`, `src/access/access.module.ts`, `lock-provider.ts`, `noop-lock.provider.ts`, `mock-lock.provider.ts`, `access.service.ts`, `access.dispatcher.ts`, `access.controller.ts`, `access.service.spec.ts`
- Modify: `src/start-services.ts` (pokreće `AccessDispatcher`), `src/app.module.ts`, `src/licensing/safe-mode.ts`, `src/business-day/settings.service.ts` (polja ispod)
- Test: `test/access-codes.e2e-spec.ts` (koristi `MockLockProvider` sa skriptovanim odgovorima)

**Interfaces:**
- Migracija `<R6>`: `unit ADD lock_ref text NULL, backup_code_enc text NULL`; `property_settings ADD access_lead_minutes int NOT NULL DEFAULT 360, access_grace_minutes int NOT NULL DEFAULT 60, access_requires text NOT NULL DEFAULT 'none' CHECK IN ('none','paid','online_check_in')`; `access_code(id, property_id, stay_id, unit_id, provider text, code_enc text NULL, external_ref text NULL, valid_from timestamptz, valid_until timestamptz, status 'pending_issue'|'active'|'issue_failed'|'pending_revoke'|'revoked'|'revoke_failed', attempts int, next_attempt_at timestamptz, lease_until timestamptz NULL, last_error text NULL, created_at)`, jedinstven indeks `(property_id, stay_id) WHERE status IN ('pending_issue','active','issue_failed')`; `access_attempt(id, property_id, access_code_id, op 'issue'|'revoke', at, ok, error)`.
- `interface LockProvider { readonly name: string; readonly configured: boolean; issue(r: { lockRef: string; code: string; validFrom: Date; validUntil: Date; idempotencyKey: string }): Promise<{ externalRef: string; code?: string }>; revoke(r: { lockRef: string; externalRef: string; idempotencyKey: string }): Promise<void> }`, `class LockError extends Error { code: string; permanent: boolean }`, token `LOCK_PROVIDER`, podrazumevano `NoopLockProvider` (privremena greška „Brava nije podešena.“).
- Kod: 6 cifara iz `crypto.randomInt`; `valid_from` = dolazak u `check_in_time`, `valid_until` = odlazak u `check_out_time` + `access_grace_minutes`, po vremenskoj zoni objekta.
- `AccessDispatcher.runOnce(): Promise<{ issued; revoked; failed }>` (obrazac `OutboxDispatcher`: zakup, `BACKOFF_MINUTES`, svaki pokušaj u `access_attempt`, provajder van transakcije):
  - pravi `pending_issue` za boravke `expected`/`in_house` sa jedinicom koja ima `lock_ref`, potvrđenom rezervacijom, `valid_from - access_lead_minutes <= now < valid_until` i bez ijednog ranijeg koda tog boravka za tu jedinicu i period (istekao i opozvan kod se ne izdaje ponovo; ponovo samo kroz `reissue`), samo kad je `hotel.door_locks` licenciran i nije sigurni režim, i kad je ispunjen `access_requires` (`paid`: uplate ≥ zbir `stay_night`; `online_check_in`: `GUEST_PORTAL.onlineCheckInDone`);
  - za `active` sa `valid_until <= now` stavlja `pending_revoke`; opoziv radi **bez provere licence**;
  - **sigurnosna mreža** (svaki `runOnce`, hookovi Zadatka 8 su brzi put): svaki `pending_issue`/`active`/`issue_failed` kod čiji boravak nije `expected`/`in_house`, čija rezervacija nije potvrđena ili čija se jedinica razlikuje od jedinice boravka ide u opoziv;
  - prelazi stanja: uspešan `issue` piše `active` samo `WHERE status = 'pending_issue'`; ako je red u međuvremenu postao `pending_revoke`, upisuje se samo `external_ref` i red ostaje `pending_revoke` (opoziv ide sledeći). `requestRevoke` nad `pending_issue` bez živog zakupa daje `revoked` bez poziva provajdera, a sa živim zakupom (izdavanje u toku) daje `pending_revoke`.
- `AccessService.requestRevoke(tx: Tx, propertyId: string, stayId: string, reason: string): Promise<void>` (koristi Zadatak 8); `AccessService.codeForGuest(stayId): Promise<{ code: string; validFrom: string; validUntil: string } | null>` (ugovor za fazu 3).
- Rute: `GET /stays/:id/access` (`lock.view`, svi; bez koda), `POST /stays/:id/access/reveal` (`lock.code.view`, owner/manager/receptionist; audit `lock.code_revealed` bez koda), `POST /stays/:id/access/reissue` (`lock.code.reissue`, owner/manager), `PUT /units/:id/lock` (`lock.manage`, telo `{ lockRef, backupCode? }`). Neuspelo izdavanje prikazuje rezervni kod jedinice samo kroz `reveal`.

- [ ] **Korak 1: Testovi** (`MockLockProvider` sa skriptovanim odgovorima, sat kroz `setNow`): `boravak sa dolaskom sutra: pre lead vremena nema reda, posle runOnce izdaje kod, status active`; `posle isteka i opoziva boravak in_house ne dobija novi kod u sledećim runOnce (provajder: tačno jedan issue)`; `sigurnosna mreža: boravak otkazan direktnim UPDATE-om u testu (bez hooka) — sledeći runOnce opoziva kod`; `sigurnosna mreža: jedinica boravka promenjena direktnim UPDATE-om — kod stare jedinice opozvan`; `otkaz dok issue čeka u provajderu (skriptovan odgovor koji test pušta posle otkaza): kod završava revoked, provajder dobija issue pa revoke`; `kod u bazi nije u čistom obliku (SELECT po tabeli i audit_log)`; `Noop: issue_failed posle poslednjeg pokušaja, razlog „Brava nije podešena.“, reveal vraća rezervni kod`; `istek: posle valid_until runOnce opoziva, status revoked`; `licenca u sigurnom režimu: novi kod se ne izdaje, istekli se opoziva`; `door_locks isključen posle izdavanja: opoziv i dalje radi`; `access_requires=paid bez uplate: nema koda, posle uplate ima`; `access_requires=online_check_in uz Noop portal: 422 requires_guest_portal`; `dva dispečera istovremeno: provajder dobija tačno jedan issue po kodu`; `odlazak i dolazak isti dan u istoj jedinici: kod sledećeg gosta se izdaje iako prethodni boravak nije odjavljen, a stari ističe na svom valid_until`; `bez HOTEL_SECRET_KEY: issue_failed secret_key_missing, opoziv radi`; `receptionist reveal 200, housekeeping 403`; `isti key reissue ne pravi dva koda`.
- [ ] **Korak 2:** migracija, provajder, servis, dispečer, kontroler; `start-services.ts` pokreće dispečer posle `OutboxDispatcher`.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: provera licence dodata u granu opoziva, uklonjen zakup, uklonjena sigurnosna mreža, uklonjen uslov `now < valid_until` (svaka u zasebnom commitu).

---

### Task 8: Kod u toku boravka (hookovi i poruka sa kodom)

**Fajlovi:**
- Modify: `src/stays/stay-lifecycle.service.ts` (`checkOut`, uključujući rani odlazak), `src/reservations/reservations.service.ts` (`cancel`, `assignUnit`), `src/business-day/night-audit.service.ts` (`markNoShows`), `src/messaging/template-resolver.ts` (`{{accessCode}}` kroz `AccessService.activeCodeOf`), `src/access/access.service.ts`
- Test: `test/access-lifecycle.e2e-spec.ts`

**Interfaces:**
- Consumes: `AccessService.requestRevoke` (Zadatak 7), `MessageSchedulerService` (Zadatak 6).
- `requestRevoke` se zove u istoj transakciji kao promena boravka, posle zaključavanja boravka (redosled iz komentara na vrhu `stay-lifecycle.service.ts`; `access_code` se zaključava posle folija, isto kao jedinica u koraku 7; komentar se dopunjuje korakom 8). Prelazi stanja su iz Zadatka 7.
- `AccessService.activeCodeOf(stayId: string): Promise<{ status: 'active'; code: string } | { status: 'pending' } | { status: 'gone' }>`; resolver za `{{accessCode}}` vraća `{ retry: 'Kod još nije izdat.' }` za `pending` (posle `BACKOFF_MINUTES` poruka je `failed` i vidljiva), `{ skip: 'Kod više ne važi.' }` za `gone`. `AccessModule` ne uvozi `MessagingModule` (Ruling 13).
- Rani odlazak: `valid_until` se ne pomera, kod se opoziva odmah. `assignUnit`: kod stare jedinice se opoziva, novi nastaje sledećim `runOnce`.
- Poruka `arrival_access` nosi samo `stayId`; kod se dešifruje pri slanju; tekst sa kodom se ne upisuje u `outbox_attempt.error` ni u log.

- [ ] **Korak 1: Testovi:** `otkaz posle izdatog koda: provajder dobija revoke`; `no-show pri zatvaranju dana: kod opozvan`; `rani odlazak: revoke odmah, ne na valid_until`; `promena jedinice: stari kod opozvan, novi izdat za novu jedinicu`; `otkaz dok je hotel.door_locks isključen: revoke ipak ide`; `poruka arrival_access sadrži kod u poslatom tekstu (MockMessagingProvider), a payload, outbox_attempt i audit_log ne sadrže kod (pretraga po vrednosti)`; `poruka zakazana pre otkaza: skipped, kod nije poslat`; `poruka stigne na red pre izdavanja koda: retry, pa posle izdavanja šalje kod`; `opoziv pending_issue ne zove provajdera`.
- [ ] **Korak 2:** hookovi i dopuna dispečera.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se `requestRevoke` iz `cancel` i iz `assignUnit` (svaki u zasebnom commitu, oba moraju pasti).

---

### Task 9: Obračun vlasniku i isplate

**Fajlovi:**
- Create: `src/db/migrations/<R7>_owner_statements.sql`, `src/owners/statement.ts` (čista funkcija), `statement.spec.ts`, `src/owners/statements.service.ts`, `statements.controller.ts`, `ota-commission.port.ts`
- Modify: `src/owners/owners.module.ts`
- Test: `test/owner-statements.e2e-spec.ts`

**Interfaces:**
- Consumes: Zadatak 4 (`ownerOf`, `owner_contract`), Zadatak 2 (`rental_fee` stavke).
- Migracija `<R7>`: `owner_expense(id, property_id, owner_id, unit_id, day, description, amount_minor > 0, created_by)`; `owner_statement(id, property_id, owner_id, number text, period daterange, content jsonb, payout_minor bigint, issued_by, issued_at, idempotency_key)`, `EXCLUDE USING gist (owner_id WITH =, period WITH &&)`, okidač `folio_append_only()`; brojač `OS-<godina>-<redni>` kroz `document_counter` sa novim `kind` `owner_statement` (CHECK proširen); `owner_payout(id, property_id, owner_id, statement_id NULL, amount_minor <> 0, method 'transfer'|'cash', day, reference, created_by, idempotency_key)`.
- `computeStatement(input: StatementInput): StatementContent` (čista, bez baze): ulaz su stavke folija po jedinici i danu (`kind`, `amountMinor`, `businessDate`, `reservationId`, `channel`), ugovori i troškovi; izlaz po jedinici: `accommodationMinor`, `feesToOwnerMinor`, `otaCommissionMinor`, `agencyCommissionMinor`, `monthlyFeeMinor`, `expensesMinor`, `payoutMinor`, i `unknownCommissionReservations: string[]`. Provizija agencije se računa na smeštaj (bez takse i bez naknada koje idu operateru). Mesečni iznos se deli srazmerno danima ugovora u periodu.
- `OTA_COMMISSION` port: `interface OtaCommissionPort { commissionFor(tx: Tx, reservationIds: string[]): Promise<Map<string, number>> }`, Noop vraća praznu mapu (Ruling 9). Provizija rezervacije preko više meseci se deli po noćima.
- `StatementsService.preview(ownerId: string, from: string, to: string)`, `issue(ownerId, from, to, body, actor)`; period mora biti zatvoren (`to` ≤ poslednji zatvoren poslovni dan, inače 409 `period_not_closed`). `balance(ownerId): { issuedMinor; paidMinor; dueMinor }`.
- Rute (`owner.statement` / `owner.payout`, owner/manager): `GET /owners/:id/statements/preview?from&to`, `POST /owners/:id/statements`, `GET /owners/:id/statements`, `GET /owner-statements/:id`, `POST /owners/:id/expenses`, `POST /owners/:id/payouts`, `GET /owners/:id/balance`.

- [ ] **Korak 1: Testovi:** unit (`statement.spec.ts`): `provizija 15 % na 10.001 dinar zaokružuje se po pravilu iz Globalnih ograničenja`; `storno stavka smanjuje osnovicu i proviziju simetrično`; `cleaning_fee_to=operator: naknada čišćenja ne ulazi u isplatu`; `mesečni iznos za ugovor od 16. u mesecu od 31 dan: 16/31`; `isplata može biti negativna i prikazuje se kao dug vlasnika`. E2E: `boravak 30.11–02.12: noći idu u novembar i decembar`; `promena vlasnika 01.12: noć 30.11 prvom, noć 01.12 drugom vlasniku; zbir oba obračuna jednak zbiru stavki`; `izdat obračun se ne menja posle ispravke stavke; ispravka ulazi u sledeći mesec`; `drugi obračun za preklopljen period 409`; `period koji nije zatvoren 409 period_not_closed`; `rezervacija sa channel uz Noop proviziju: 409 ota_commission_unknown bez potvrde, 201 sa acknowledgeUnknownCommission`; `isti key isti obračun`; `isplata smanjuje dueMinor`.
- [ ] **Korak 2:** migracija, čista funkcija, servis, kontroler.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: `ownerOf` zamenjen trenutnim vlasnikom jedinice, uklonjen EXCLUDE.

---

### Task 10: Portal za vlasnika: nalog i sesija

**Fajlovi:**
- Create: `src/db/migrations/<R8>_owner_portal.sql`, `src/owner-portal/owner-portal.module.ts`, `owner-auth.controller.ts`, `owner-sessions.service.ts`, `owner-session.guard.ts`, `owner-portal.decorators.ts`, `owner-sessions.service.spec.ts`
- Modify: `src/owners/owners.controller.ts` (poziv), `src/inventory/unit-blocks.service.ts` (`BlockActor`), `src/app.module.ts`, `src/licensing/safe-mode.ts`
- Test: `test/owner-portal-auth.e2e-spec.ts`

**Interfaces:**
- Migracija `<R8>`: `unit_owner_account(id, property_id, owner_id UNIQUE, email citext UNIQUE, password_hash text NULL, totp_secret text NULL, invite_token_hash bytea NULL, invite_expires_at timestamptz NULL, active bool)`; `owner_session(id, account_id, token_hash bytea UNIQUE, expires_at, absolute_expires_at)`; `unit_block` `ALTER created_by DROP NOT NULL`, `ADD created_by_owner_id uuid NULL` (složen FK na `unit_owner`), `CHECK (num_nonnulls(created_by, created_by_owner_id) = 1)`.
- `OwnerPortal()` dekorator (metapodatak `hotel:owner-portal`) i `CurrentUnitOwner` param dekorator koji vraća `{ accountId: string; ownerId: string }`; `OwnerSessionGuard` čita samo `hotel_owner_session`, nikad `hotel_session`; bez sesije 401 `owner_session_required`. Rute portala nose `@Public()` + `@OwnerPortal()` + `@UseGuards(OwnerSessionGuard)` + `@LicensedAction('hotel.owners', 'owner_portal.*')`. Deaktiviran vlasnik ili nalog gasi sve sesije.
- `BlockActor = { kind: 'user'; user: AuthUser } | { kind: 'unit_owner'; ownerId: string }`; `createInTx`/`removeInTx` primaju `BlockActor` (postojeći pozivi se prilagođavaju, ponašanje se ne menja).
- Pozivnica: `POST /owners/:id/portal-invite` (`owner.manage`, owner/manager) → `{ link }`, token 32 bajta base64url, čuva se SHA-256, važi 72 h, jednokratan; link je `<origin web>/vlasnik/pozivnica/<token>`. `POST /owner-portal/auth/accept` (`{ token, password }`), `POST /owner-portal/auth/login` (`{ email, password, turnstileToken? }`), `POST /owner-portal/auth/logout`, `GET /owner-portal/me`. Kolačić `hotel_owner_session`, `HttpOnly`, `SameSite=Lax`, `Secure` po istom pravilu kao `hotel_session`; trajanje kao `SESSION_IDLE_MS`/`SESSION_ABSOLUTE_MS`. Throttle: `login_attempt` sa `owner:<email>`, `LOGIN_MAX_FAILURES` u `LOGIN_WINDOW_MS`.

- [ ] **Korak 1: Testovi:** `pozivnica: prihvatanje postavlja lozinku, drugo prihvatanje istim tokenom 404`; `istekla pozivnica 404 isto telo kao nepoznata`; `pogrešna lozinka i nepoznat email: isto telo i status`; `šesti neuspeh 429 too_many_attempts, a neuspesi osoblja sa istim emailom ne broje se vlasniku`; `deaktiviran vlasnik: sesija odmah 401`; **iscrpni test nad `discoverRoutes(app)`:** `svaka ruta van /owner-portal sa samo kolačićem vlasnika: 401 session_required ili ponašanje @Public rute nepromenjeno` i `svaka ruta /owner-portal osim auth sa samo kolačićem osoblja: 401 owner_session_required`, uz `expect(portalRoutes.length).toBeGreaterThanOrEqual(6)` i `expect(staffRoutes.length).toBeGreaterThanOrEqual(STAFF_FLOOR)`, gde je `STAFF_FLOOR` broj ruta osoblja izmeren na `master`-u pre zadatka i upisan kao konstanta; `svaka ruta pod /owner-portal ima @OwnerPortal i @Public, i obrnuto`; `postojeći unit-blocks testovi prolaze sa BlockActor`.
- [ ] **Korak 2:** migracija, servis sesija, guard, dekoratori, kontroler.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: guard prihvata i `hotel_session`; uklonjen `@UseGuards` sa jedne portal rute (iscrpni test mora da je imenuje).

---

### Task 11: Portal za vlasnika: podaci i blokiranje datuma

**Fajlovi:**
- Create: `src/owner-portal/owner-portal.controller.ts`, `owner-portal.service.ts`, `owner-portal.service.spec.ts`
- Modify: `src/owner-portal/owner-portal.module.ts`
- Test: `test/owner-portal-scope.e2e-spec.ts`

**Interfaces:**
- Consumes: Zadaci 4, 9, 10 (`ownerOf`, `computeStatement`, `StatementsService` čitanje, `CurrentUnitOwner`, `BlockActor`).
- Svaki metod `OwnerPortalService` prima `ownerId: string` kao **prvi, obavezni** parametar, koji kontroler uzima isključivo iz `CurrentUnitOwner` (nikad iz putanje, upita ni tela). Svaki SQL sadrži `owner_contract.owner_id = ${ownerId}` i dan unutar `period`; tuđ ili nepostojeći resurs je isti `404 not_found` sa istim telom.
- `units(ownerId)`, `calendar(ownerId, unitId, from, to)` (po noći: `free` | `booked` | `blocked_owner` | `blocked_other`, bez imena gostiju i bez cene po gostu; najviše 92 dana), `revenue(ownerId, from, to)` (preview iz `computeStatement`, samo jedinice tog vlasnika), `statements(ownerId)`, `statement(ownerId, id)`, `block(ownerId, unitId, { from, to, note, key })`, `unblock(ownerId, blockId)`.
- Blok: razlog `owner_use`, ceo period unutar ugovora tog vlasnika, samo od danas; preklapanje sa boravkom ili drugim blokom vraća postojeći kod iz `UnitBlocksService`; vlasnik skida samo blokove sa svojim `created_by_owner_id`. Blok odmah smanjuje raspoloživost (`inventory_day.blocked`), pa ga faza 4 šalje kanalima kao i svaki blok.
- Rute (`owner_portal.view` / `owner_portal.block`): `GET /owner-portal/units`, `GET /owner-portal/units/:id/calendar`, `GET /owner-portal/revenue`, `GET /owner-portal/statements`, `GET /owner-portal/statements/:id`, `POST /owner-portal/units/:id/blocks`, `DELETE /owner-portal/blocks/:id`.

- [ ] **Korak 1: Testovi** (seme: vlasnici A i B, svaki sa dve jedinice, boravcima, izdatim obračunom i blokom; neprazni podaci za oba): `A vidi tačno svoje dve jedinice (lista po id, ne samo dužina)`; `A traži jedinicu, kalendar, obračun i blok vlasnika B: 404 identičan nepostojećem id`; `A traži svoju jedinicu za datume posle kraja ugovora: noći van ugovora se ne vraćaju`; `A posle prelaska jedinice na B ne vidi nove noći, a vidi svoje izdate obračune`; `revenue A jednak zbiru njegovih stavki, nezavisno izračunatom u testu iz folio_line`; `telo kalendara ne sadrži prezime gosta ni email`; `A blokira datume: blocked se povećava, B ne može da ga skine (404)`; `blok preko boravka 409 unit_occupied`; `blok van ugovora 404`; `ownerId iz upita ili tela se ignoriše (?ownerId=<B> vraća podatke A)`; `sigurni režim: GET 200, POST blok 403`.
- [ ] **Korak 2:** servis i kontroler.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: u zasebnom commitu se uklanja predikat `owner_id` iz **svakog** upita servisa (CI mora pasti na testovima tuđeg vlasnika za svaku rutu), zatim drugi commit koji kontroler uzima `ownerId` iz upita; oba se vraćaju.

---

### Task 12: Web: rentals, brave, poruke, vlasnici, obračuni, PWA domaćina

**Fajlovi:**
- Create: `apps/hotel-web/src/app/podesavanja/stan-na-dan/page.tsx`, `src/app/podesavanja/poruke/page.tsx`, `src/app/vlasnici/page.tsx` + `layout.tsx`, `src/app/vlasnici/[id]/page.tsx`, `src/app/vlasnici/obracun/[id]/page.tsx` (štampa A4), `src/app/domacin/page.tsx` + `layout.tsx`, `src/components/rental-profile-form.tsx`, `rental-fees.tsx`, `deposit-panel.tsx`, `access-panel.tsx`, `message-templates.tsx`, `owners-list.tsx`, `owner-detail.tsx`, `statement-view.tsx`, `host-today.tsx`, odgovarajući `*.test.tsx`; `public/manifest.webmanifest` ako ne postoji (bez service workera)
- Modify: `src/components/nav-links.tsx` (stavke uslovno kroz `useModules().has(...)`), `reservation-detail.tsx` (`access-panel`, `deposit-panel`), `src/lib/messages.ts`, `src/lib/types.ts`

**Interfaces:**
- Consumes: rute Zadataka 1–9. `useModules`, `useRole`, `Modal`, `useIdempotencyKey`, `AppShell` postoje.
- `access-panel` prikazuje status koda i razlog neuspeha; kod se vidi samo posle klika „Prikaži kod“ (POST reveal), ne čuva se u stanju posle zatvaranja.
- `/domacin` je pregled za telefon (375 px): današnji dolasci i odlasci, turnover, status kodova, neposlate poruke i link na postojeći `/kalendar` (Ruling 14); koristi postojeće rute, bez novih.

- [ ] **Korak 1: Testovi (Vitest):** `stavke menija nestaju bez modula`; `forma kućnog reda traži sr`; `access-panel ne prikazuje kod pre klika i briše ga pri zatvaranju`; `rezervni kod se prikazuje uz poruku o neuspehu brave`; `šablon sa nepoznatom promenljivom prikazuje grešku iz messages.ts`; `obračun sa ota_commission_unknown traži potvrdu pre izdavanja`; `negativna isplata prikazana kao dug vlasnika`; `/domacin prikazuje sameDay oznaku`; `BackToTop postoji na /domacin`.
- [ ] **Korak 2:** implementacija; štampa obračuna koristi stil dokumenta iz `document-view.tsx`.
- [ ] **Korak 3:** commit, push, CI zelen.

---

### Task 13: Web: portal za vlasnika

**Fajlovi:**
- Create: `src/app/vlasnik/layout.tsx` (bez `AppShell`, `portalViewport`, `BackToTop variant="portal"` sa `aria-label="Nazad na vrh"`), `src/app/vlasnik/prijava/page.tsx`, `src/app/vlasnik/pozivnica/[token]/page.tsx`, `src/app/vlasnik/page.tsx` (jedinice i prihod), `src/app/vlasnik/jedinica/[id]/page.tsx` (kalendar i blokiranje), `src/app/vlasnik/obracuni/[id]/page.tsx`, `src/lib/owner-api.ts`, testovi
- Modify: `src/lib/messages.ts`, `src/lib/types.ts`

**Interfaces:**
- `ownerApi<T>(path, init?)` šalje kolačić vlasnika i na 401 vodi na `/vlasnik/prijava`, nikad na `/prijava` osoblja; postojeći `api.ts` se ne menja.

- [ ] **Korak 1: Testovi:** `401 vodi na /vlasnik/prijava`; `kalendar prikazuje četiri stanja noći sa tekstualnom legendom (ne samo bojom)`; `blokiranje traži potvrdu i šalje key`; `istekla pozivnica prikazuje „Ovaj link više ne važi.“`; `nijedna stranica portala ne uvozi AppShell` (statička provera importa nad fajlovima `src/app/vlasnik/**`, uz `expect(files.length).toBeGreaterThanOrEqual(5)`); `BackToTop sa aria-label postoji`.
- [ ] **Korak 2:** implementacija, mobilni prikaz prvo, krupna dugmad, vidljiv fokus.
- [ ] **Korak 3:** commit, push, CI zelen.

---

### Task 14: Zaokruživanje faze

**Fajlovi:**
- Modify: `docs/contracts/admin-panel.md`, `CLAUDE.md` (odeljak „Faza 5“), `.env.example` (`SMS_PROVIDER`, `WHATSAPP_PROVIDER`, `LOCK_PROVIDER` i ključevi, bez vrednosti), `test/manifest.spec.ts`
- Create: `docs/contracts/phase-5-ports.md` (portovi `GUEST_PORTAL`, `OTA_COMMISSION`, `AccessService.codeForGuest`, `LockProvider`, `MessagingProvider` sa potpisima i Noop ponašanjem, za faze 3 i 4 i za pravi provajder), `docs/reports/<datum>-faza-5-izvestaj.md`

- [ ] **Korak 1:** `manifest.spec.ts`: prefiksi `rental.` → `hotel.rentals`, `owner.`/`owner_portal.` → `hotel.owners`, `messaging.` → `hotel.messaging`, `lock.` → `hotel.door_locks`, uz pod broja nađenih akcija po prefiksu; verzija ostaje `0.1.0`; `SAFE_MODE_ALLOWED` ima tačno osam novih stavki iz Globalnih ograničenja.
- [ ] **Korak 2:** `admin-panel.md`: plan staging instalacije mora nositi `hotel.rentals`, `hotel.owners`, `hotel.door_locks`, `hotel.messaging` i limit `owners` (licenca bez limita znači zabranu, `assertLimit`); provera na `GET /licence`; nema promene koda u Admin Panelu. Ako Admin Panel ne prima limit `owners` u planu, to je novi zahtev ovde.
- [ ] **Korak 3:** izveštaj: šta je gotovo, šta nije provereno (migracije `<R1>`–`<R8>` na stagingu, pravi provajderi, web na 375 px, štampa obračuna), izostavljeno (lista iznad), Rulings 1–14 sa cenom, pretpostavka P1 o brojevima migracija i stvarni brojevi posle spajanja.
- [ ] **Korak 4:** završna recenzija grane (tri recenzenta: server i izolacija vlasnika, web, ugovori i migracije), jedan talas ispravki, push, CI zelen. Spajanje u `master` i deploy samo uz korisnika.
