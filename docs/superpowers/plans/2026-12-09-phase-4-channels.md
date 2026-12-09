# Faza 4 (kanali): plan implementacije

> **Za agente:** OBAVEZNA VEŠTINA: koristi superpowers:subagent-driven-development (preporučeno) ili superpowers:executing-plans. Koraci imaju polja `- [ ]`. Uz pisanje testova učitaj `tdd-extras`, uz guard i tenant provere `backend-review-extras`.

**Cilj:** Hotel prodaje preko OTA kanala kroz channel manager: ARI (raspoloživost, cene, restrikcije) ide ka kanalima, rezervacije, izmene i otkazi sa kanala ulaze kroz istu funkciju kao recepcija (§5.7), a overbooking je sprečen ili vidljiv recepciji.

**Arhitektura:** Adapter živi u `hotel-hub` (spec §3, §7): `ChannelManagerProvider` sa `Noop` i `Mock` implementacijom i ugovornim testovima protiv snimljenih odgovora; hub prevodi svoju kopiju ARI-ja (faza 3) kroz mapiranje u poruke ka channel manageru, šalje ih kroz red sa ponavljanjem i dead-letter-om, prima rezervacije i isporučuje ih hotelu preko WebSocketa do ACK-a. U `hotel-api` novi modul `channels`: konekcija i mapiranje (šalju se hubu), inbox rezervacija sa kanala koji nikad ne odbija i ne gubi rezervaciju, izmena boravaka kroz `ReservationsService`. `hotel-web` dobija `/podesavanja/kanali` i listu „Rezervacije sa kanala koje traže pažnju“. Hub nikad ne zove instalaciju; sve ide kroz vezu koju otvara hotel.

**Tehnologije:** TypeScript, NestJS, PostgreSQL 16 (hotel i hub baza), Jest (pravi PostgreSQL), Next.js 15 + Vitest. Bez novih paketa (ako je potreban HTTP klijent ka channel manageru, to je `fetch` iz Node-a; pravi provider je Task 12).

**Spec:** `docs/specs/2026-10-10-hotel-system-design.md` (§3, §4.2 `hotel.channels`, §4.5, §5.3, §5.4 `channel` + `external_id`, §5.7, §6.3, §7 red „Channel manager“, §9 siguran režim, §10 ugovorni testovi, §11 faza 4, §12 pitanje 1). Obrazac rada: `docs/superpowers/plans/2026-12-08-phase-2-operations.md`.

## Preduslovi i okruženje

- **Faza 4 zavisi od faze 3 (hub, booking engine).** Faza 3 još nema plan ni kod na `master`-u (nema `apps/hotel-hub`). Hub taskovi (1, 3, 4, 5, 8) pretpostavljaju interfejse iz sekcije „Pretpostavljeni interfejsi faze 3“. Prvi korak svakog hub taska je provera tih imena u kodu faze 3; razlika u imenu se ispravlja samo u imenima ovog plana, ne u ponašanju. Ako faza 3 nije spojena u `master`, hub taskovi se ne počinju; Taskovi 1 i 3 su čist TypeScript i mogu se pisati ranije u `apps/hotel-hub/src/channels/` ako direktorijum aplikacije postoji.
- Rad ide u worktree `D:\Claude\Hotelski system-p4`, grana `phase-4-channels` od `master`. Worktree-ovi `system-p2*` i `system-p6*` pripadaju drugim sesijama i ne diraju se.
- Na računaru nema Docker-a ni `pnpm install`: testovi i `typecheck` idu kroz GitHub Actions (grana `phase-**`). Zadatak je gotov kad je CI zelen za tačan SHA.
- Deploy, `deploy.sh`, `publish-manifest.mjs` i sve na NAS-u rade se samo uz korisnika; plan ih ne pokriva.
- Ne dirati: POS repo, Admin Panel repo, `pnpm-lock.yaml`, `product/manifest.json` (modul `hotel.channels` već postoji, `core: false`, verzija ostaje `0.1.0`).

### Migracije (pretpostavka)

`master` ima `0001`–`0019`. Grane `phase-6-licensing` i `phase-6-fix` imaju `0020_platform_telemetry.sql`. Faza 3 će uzeti sledeće brojeve (nepoznato koliko). Zato su migracije ovog plana označene simbolično:

- `apps/hotel-api/src/db/migrations/<H1>_channels.sql` (Task 2), `<H2>_channel_bookings.sql` (Task 6), gde je `<H1>` prvi slobodan broj na `master`-u u trenutku grananja `phase-4-channels`, a `<H2> = <H1> + 1`. Primer ako faza 3 zauzme `0021`–`0026`: `0027`, `0028`.
- Hub ima svoju bazu i svoj niz migracija (faza 3). Ovde: `apps/hotel-hub/src/db/migrations/<B1>_cm_connection.sql` (Task 4), `<B2>_cm_bookings.sql` (Task 5), prvi slobodni brojevi u hub nizu.
- Ako faza 6 ili 3 bude spojena posle grananja, a pre spajanja faze 4, migracije faze 4 se preimenuju na sledeće slobodne brojeve pre prvog commita u `master` (posle toga se fajl ne menja zbog otiska `content_hash`).

### Pretpostavljeni interfejsi faze 3 (jedino mesto gde se pretpostavlja)

| Oznaka | Pretpostavka | Koristi |
|---|---|---|
| F3-1 | `apps/hotel-hub`: NestJS, sopstvena baza (`hotel-hub-postgres-claude`), tabela `tenant(id, installation_id, …)`; svaka hub tabela nosi `tenant_id`. Tenant se određuje isključivo iz autentifikovane WebSocket veze instalacije, nikad iz tela poruke. | 4, 5, 8 |
| F3-2 | Protokol hub ↔ hotel: koverta `{ type: string; id: string; body: unknown }`; poruke hub → hotel se isporučuju dok hotel ne vrati ACK (`{ ackOf: id, body }`); hotel strana registruje obrađivač `HubLinkService.on(type, handler: (body: unknown) => Promise<unknown /* ACK body */>)` i šalje sa `HubLinkService.send(type, body): Promise<void>` (`apps/hotel-api/src/hub/hub-link.service.ts`). Tipovi poruka u `packages/hub-protocol` ili gde ih faza 3 drži. | 2, 6, 9 |
| F3-3 | ARI: hotel šalje delte sa monotonom revizijom (`{ revision; availability: { scopeKind; scopeId; day; total; sold; blocked }[]; rates: { ratePlanId; scopeKind; scopeId; day; priceMinor: number \| null; closed: boolean }[] }`), hvatanje je u istoj transakciji kao upis u `inventory_day` i `rate_day`. Hub čuva kopiju po tenantu, odbacuje zastarelu reviziju, `HubAriService.apply(tenantId, delta)` i `HubAriService.read(tenantId, scope, from, to)`. | 3, 4, 6 |
| F3-4 | Hub zna živost veze: `HubConnections.lastSeenAt(tenantId): Date \| null` i događaj `onConnected(tenantId)` posle kog hotel šalje pun ARI snimak. | 8 |
| F3-5 | Hub proverava licencu klijenta preko Admin Panela (`/v1/licenses/check`): `HubLicence.isModuleEnabled(tenantId, key): Promise<boolean>`, i stanje isteka (`safe_mode`). | 4, 5 |
| F3-6 | `ReservationsService.book` prihvata aktera bez korisnika (`Actor = { id: string \| null }`) za izvore bez prijave (sajt, OTA), kako 0007 već predviđa (`created_by` nullable). Ako faza 3 to nije uradila, radi se u Tasku 6, korak 2. | 6, 7 |

## Globalna ograničenja

- Novac: celobrojne minor jedinice (`@platform/money`), valuta RSD. Iznos sa kanala u drugoj valuti se čuva kao tekst valute + minor jedinice, nikad se ne preračunava.
- Svaka poslovna tabela hotela nosi `property_id`, jedinstven `(property_id, id)` i složene strane ključeve, kao `0005`–`0019`. Svaka hub tabela nosi `tenant_id` i svaki upit ga ima u `WHERE`.
- Migracija se ne menja posle prvog commita u `master`; bez `BEGIN`/`COMMIT` i `CREATE INDEX CONCURRENTLY`. `0007` i `0013` se ne menjaju.
- Svaki kontroler-metod nosi `@LicensedAction(modul, akcija)` ili `@Unlicensed()`. Akcije faze 4 (modul `hotel.channels`): `channel.view` (owner, manager, receptionist), `channel.manage` (owner, manager), `channel.resolve` (owner, manager, receptionist).
- `SAFE_MODE_ALLOWED` dobija samo `channel.view`.
- Sve rezervacije, izmene i otkazi sa kanala idu kroz `ReservationsService` (`book`, `cancel`, nova `replaceStays`), nikad direktnim upisom u `reservation`, `stay` ili `inventory_day`. Redosled zaključavanja iz `InventoryService` važi bez izuzetka.
- Rezervacija sa kanala se nikad ne odbija i ne gubi: kad je `ReservationsService` ne može primeniti, čuva se kao `needs_attention` sa razlogom i hotel ipak vraća ACK.
- Pozadinski poslovi hotela kreću samo iz `start-services.ts` posle licence; hub poslovi iz hub-ovog ekvivalenta. Nema novih kontejnera ni cron-a.
- Tekstovi korisniku na srpskom (latinica) sa dijakriticima; kodovi grešaka engleski `snake_case`. Kredencijali channel managera se ne ispisuju, ne loguju i ne čuvaju u hotelskoj bazi.
- Nova stranica dobija „Back to top“ kroz `AppShell`.
- Pre sledećeg zadatka: commit, push, CI zelen. Zaštitni testovi (licenca, uloga, tenant, idempotentnost) dokazuju se jednim mutacionim commitom po zadatku: uklone se provere koje zadatak testira, push, CI mora pasti baš na tim testovima (poruka greške imenuje proveru), pa `git revert`.

## Odluke (Rulings) i cena ako su pogrešne

- **R1, izbor provajdera (otvoreno pitanje §12.1):** nije odlučen. Plan gradi samo `ChannelManagerProvider`, `NoopChannelManagerProvider` i `MockChannelManagerProvider`. „Snimljeni odgovori“ u ovoj fazi su fajlovi u žičanom formatu mock-a, sintetički i tako označeni; pravi provider (Task 12) dodaje svoje stvarne snimke i prolazi isti ugovorni skup testova. Cena: ako izabrani channel manager ima model koji interfejs ne pokriva (npr. samo push rezervacija bez pull-a), Task 12 menja interfejs.
- **R2, prijem rezervacija:** pull (`fetchBookings(cursor)`) je osnova; webhook samo budi pull za tu konekciju i njegovo telo se ne koristi. Neovereni webhook ne može da ubaci rezervaciju. Cena: kašnjenje do jednog intervala (60 s) kad webhook ne postoji.
- **R3, mapiranje:** po konekciji channel managera (tip ili jedinica bez tipa → kod sobe; cenovnik → kod plana). Mapiranje po pojedinačnoj OTA radi se u channel manageru. Jedna aktivna konekcija po objektu (šema dozvoljava više). Cena: hotel koji želi različite sobe na Booking.com i Expedia to podešava u channel manageru.
- **R4, cena OTA rezervacije:** noći se cene iz mapiranog cenovnika hotela (isti broj koji je poslat kanalu), kao kod recepcije; iznos sa kanala se čuva u `channel_booking` i prikazuje, a razlika se označava upozorenjem. `parseBookInput` ostaje bez polja za cenu, pa HTTP ne može da podmetne cenu. Cena: provizija ili promocija na OTA daje razliku koju recepcija ručno ispravlja kroz folio.
- **R5, e-pošta gosta sa kanala:** ne prosleđuje se u `book` (ostaje u `channel_booking.payload`), pa outbox potvrdu označi `skipped` („Gost nema e-adresu.“). OTA šalje svoju potvrdu; dve potvrde sa različitim cenama zbunjuju gosta. Cena: gost nema e-adresu u kartonu dok je recepcija ne unese.
- **R6, restrikcije:** šalje se `closed` iz `rate_day` (stop-sell po planu) i stop-sell sobe kad raspoloživost padne na prag. `minStay`, `closedToArrival`, `closedToDeparture` postoje u tipu poruke kao `null` dok ih `hotel.rates_advanced` ne doda u `rate_day`. Cena: nema, polja se samo popune.
- **R7, prag zatvaranja:** `close_at_remaining` (podrazumevano 0) po konekciji: kad `total − sold − blocked ≤ prag`, kanalu ide raspoloživost 0. Cena: nema.
- **R8, horizont:** pun snimak pokriva `ARI_HORIZON_DAYS = 365` dana od današnjeg datuma objekta.
- **R9, ponavljanje ka channel manageru:** `CM_BACKOFF_SECONDS = [30, 60, 120, 300, 600, 1800]`; sedmi neuspeh ili `retryable: false` ide u dead-letter. ARI red je stanje, ne događaj: šalje se uvek trenutna vrednost iz hub kopije, nikad zastarela.
- **R10, isključen modul ili istek licence:** hub prvo pošalje stop-sell (raspoloživost 0) za sve mapirane sobe, pa prestaje sa ARI i pull-om (§4.5). Postojeće rezervacije ostaju. Rezervacija koja je već isporučena hotelu u sigurnom režimu postaje `needs_attention` (razlog `safe_mode`), jer siguran režim blokira nove rezervacije (§9).
- **R11, hotel offline:** posle `OFFLINE_CLOSE_MINUTES = 30` bez veze hub šalje stop-sell; pri ponovnom spajanju čeka pun ARI snimak, pa tek onda šalje stvarne vrednosti (§7).
- **R12, izmena sa kanala:** samo dok su svi boravci `expected` i nijedan nema stavku na foliju; inače `needs_attention` (`modify_not_applicable`). Stari boravci postaju `cancelled`, novi se prave u istoj transakciji.
- **R13, ACK channel manageru:** potvrda prijema ide posle ACK-a hotela, bez obzira na ishod; overbooking rešava recepcija sa OTA.

## Review Focus

1. Otkaz ili izmena stiže pre nove rezervacije, ili revizije stižu obrnutim redom: ništa se ne primenjuje unazad; otkaz bez rezervacije čeka kao `needs_attention` (`unknown_reservation`), zastarela revizija je `stale` (Task 6, Task 7).
2. Isti događaj sa kanala stiže dvaput istovremeno: tačno jedna rezervacija, jedan `channel_booking` red (Task 6).
3. Rezervacija sa kanala trči sa poslednjom sobom koju recepcija prodaje: jedna uspe, druga je `needs_attention` (`no_availability`), `inventory_day.sold` nikad preko `total` (Task 6).
4. Hotel offline 45 min, pa se vraća sa rezervacijom koja više nema mesta: stop-sell posle 30 min, stvarne vrednosti tek posle punog snimka, overbooking vidljiv recepciji (Task 8, Task 6).
5. Mapiranje se briše ili menja dok postoje rezervacije sa tim kodom: postojeće rezervacije ostaju, novi događaj sa nepoznatim kodom je `needs_attention` (`unmapped_room`), kod se ne može dodeliti dvema sobama (Task 2, Task 6).

---

### Task 1: `ChannelManagerProvider`, Noop i Mock sa ugovornim testovima (hub, čist TS)

**Fajlovi:**
- Create: `apps/hotel-hub/src/channels/provider/channel-manager.provider.ts`, `noop-channel-manager.provider.ts`, `mock-channel-manager.provider.ts`
- Create: `apps/hotel-hub/test/channels/provider-contract.ts` (skup testova koji prima fabriku providera i direktorijum snimaka), `apps/hotel-hub/test/channels/mock-provider.spec.ts`, `apps/hotel-hub/test/fixtures/channel-manager/mock/*.json` (sa poljem `"synthetic": true`)

**Interfaces:**
- Produces:
  ```ts
  export interface CmCredentials { [k: string]: string }            // nikad u logu
  export interface CmConnection { connectionId: string; propertyCode: string; credentials: CmCredentials }
  export interface ChannelAriUpdate {
    roomCode: string; rateCode: string | null;                       // null: samo raspoloživost sobe
    from: string; to: string;                                        // YYYY-MM-DD, [from, to)
    available?: number; priceMinor?: number | null; currency?: 'RSD';
    stopSell?: boolean; minStay?: number | null; closedToArrival?: boolean | null; closedToDeparture?: boolean | null;
  }
  export type CmResult = { ok: true } | { ok: false; reason: string; retryable: boolean };
  export interface CmBookingRoom { roomCode: string; rateCode: string; arrival: string; departure: string; adults: number; children: number; amountMinor: number | null; currency: string | null }
  export interface CmBookingEvent {
    cmBookingId: string; revision: number; kind: 'new' | 'modify' | 'cancel';
    otaCode: string; otaReservationId: string;
    holder: { firstName: string; lastName: string; email?: string; phone?: string; language?: string };
    rooms: CmBookingRoom[]; totalMinor: number | null; currency: string | null; note?: string;
  }
  export interface ChannelManagerProvider {
    readonly key: string;                                             // 'noop' | 'mock' | kasnije pravi
    pushAri(conn: CmConnection, updates: ChannelAriUpdate[]): Promise<CmResult>;
    fetchBookings(conn: CmConnection, cursor: string | null): Promise<{ ok: true; events: CmBookingEvent[]; cursor: string | null } | Exclude<CmResult, { ok: true }>>;
    ackBooking(conn: CmConnection, cmBookingId: string, revision: number): Promise<CmResult>;
  }
  export const CHANNEL_MANAGER_PROVIDERS: unique symbol;            // Nest token: Map<string, ChannelManagerProvider>
  ```
- `NoopChannelManagerProvider`: svaka metoda vraća `{ ok: false, reason: 'Channel manager nije podešen.', retryable: false }` (iskren neuspeh, §7).
- `MockChannelManagerProvider(transport: (req: { op: string; body: unknown }) => Promise<{ status: number; body: unknown }>)`: prevodi pozive u žičani format mock-a i odgovore nazad; 2xx → ok, 429/5xx/mrežna greška → `retryable: true`, ostali 4xx → `retryable: false` sa razlogom iz tela. Konstruktor bez transporta koristi memorijski CM (čuva primljeni ARI, vraća događaje iz reda) za testove ostalih taskova.

- [ ] **Korak 0:** proveri F3-1 (postoji `apps/hotel-hub`, test runner i putanje); prilagodi imena.
- [ ] **Korak 1: Ugovorni skup** `provider-contract.ts`, test po snimku: `push-ari-ok.json → ok`, `push-ari-429.json → retryable true`, `push-ari-400.json → retryable false, reason iz tela`, `fetch-bookings-page.json → tri događaja sa tačnim poljima (cmBookingId, revision, kind, rooms[0].roomCode) i novi cursor`, `fetch-bookings-empty.json → events [] i cursor nepromenjen`, `ack-ok.json`, `network-error → retryable true`, `odgovor sa kredencijalom u poruci greške: reason ga ne sadrži`. Uz to `expect(fixtures.length).toBeGreaterThanOrEqual(7)` (prazan direktorijum ne sme da prođe).
- [ ] **Korak 2:** `mock-provider.spec.ts` pokreće skup nad Mock-om; Noop test: sve tri metode `retryable: false` i tačan tekst razloga. Pokreni u CI-ju: pada (nema implementacije).
- [ ] **Korak 3:** implementacija tri fajla.
- [ ] **Korak 4:** commit, push, CI zelen; mutacija: 429 se klasifikuje kao `retryable: false` → test pada.

---

### Task 2: Konekcija i mapiranje u hotelu (API, licenca, slanje hubu)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/<H1>_channels.sql`, `src/channels/channels.module.ts`, `channel-config.service.ts`, `channel-config.controller.ts`, `channel-config.service.spec.ts`
- Modify: `src/app.module.ts`, `src/licensing/safe-mode.ts`, `test/manifest.spec.ts` (prefiks `channel.` samo na `hotel.channels`, kao `PHASE_2` niz), `test/routes.ts` (ako tu žive spiskovi akcija)
- Test: `apps/hotel-api/test/channels-config.e2e-spec.ts`

**Interfaces:**
- Consumes: F3-2 (`HubLinkService.send`).
- Tabele: `channel_connection(id, property_id, provider text, label, enabled bool, close_at_remaining int ≥ 0 default 0, config_revision bigint default 0, credentials_set bool, updated_at)`; `channel_room_map(id, property_id, connection_id, scope_kind 'unit_type'|'unit', scope_id, room_code text)` sa jedinstvenim `(property_id, connection_id, scope_kind, scope_id)` i `(property_id, connection_id, room_code)`; `channel_rate_map(id, property_id, connection_id, rate_plan_id, rate_code)` sa jedinstvenim `(property_id, connection_id, rate_plan_id)` i `(property_id, connection_id, rate_code)`; složeni FK ka `rate_plan`. `scope_id` nema FK (kao `rate_day`); servis proverava postojanje kroz `InventoryService.assertScopeExists`.
- `ChannelConfigService.get(): Promise<ChannelConfigView>`, `save(actor: AuthUser, body: unknown): Promise<ChannelConfigView>` (cela konfiguracija u jednom telu: `{ provider, label, enabled, closeAtRemaining, rooms: {scopeKind, scopeId, roomCode}[], rates: {ratePlanId, rateCode}[], credentials?: Record<string,string> }`, zamenjuje mapiranje u jednoj transakciji, `config_revision + 1`), `configMessage(): Promise<ChannelsConfigBody>`.
- Poruka hotel → hub `channels.config`: `{ revision, connectionId, provider, enabled, closeAtRemaining, rooms: {scopeKind, scopeId, roomCode}[], rates: {ratePlanId, rateCode}[], credentials?: Record<string,string> }`. `credentials` se šalje samo u poruci posle izmene i nikad se ne upisuje u hotelsku bazu, audit ni log; `credentials_set` postaje `true`. Šalje se posle commita; neuspelo slanje se ponavlja pri sledećem spajanju (hub uzima poslednju `revision`).
- Rute: `GET /channels/config` (`channel.view`), `PUT /channels/config` (`channel.manage`, owner/manager), audit `channels.config` bez kredencijala.

- [ ] **Korak 1: Testovi** (`reset({modules:[…,'hotel.channels']})`):
  - `PUT sa mapiranjem: GET vraća isto, config_revision raste za 1`
  - `isti room_code za dva tipa: 422 room_code_duplicate, ništa nije sačuvano`
  - `scopeId tipa iz drugog objekta ili nepostojeći: 404 scope_not_found`
  - `kredencijali: nisu ni u jednoj koloni ni u audit_log (SELECT po svim tekstualnim kolonama sadrži vrednost? ne), credentials_set true, poruka hubu ih nosi`
  - `poruka channels.config nosi tačnu revision i mapiranje` (lažni `HubLinkService` iz testa beleži poruke)
  - `receptionist PUT 403; GET 200`
  - `modul isključen: obe rute 403 module_not_licensed`
  - `sigurni režim: GET 200, PUT 403`
  - u `manifest.spec.ts`: akcije `channel.*` stoje samo na `hotel.channels` i ima ih ≥ 3.
- [ ] **Korak 2:** migracija `<H1>`, servis, kontroler, `channel.view` u `SAFE_MODE_ALLOWED`.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se `@Roles` na PUT, provera `scope_not_found` i jedinstvenost `room_code`.

---

### Task 3: Prevod ARI-ja za kanal (hub, čista funkcija)

**Fajlovi:**
- Create: `apps/hotel-hub/src/channels/ari-translate.ts`, `apps/hotel-hub/src/channels/ari-translate.spec.ts`

**Interfaces:**
- Consumes: Task 1 (`ChannelAriUpdate`), oblik ARI kopije iz F3-3, oblik konfiguracije iz Taska 2 (`ChannelsConfigBody` bez kredencijala).
- Produces:
  ```ts
  export interface AriCell { scopeKind: 'unit_type' | 'unit'; scopeId: string; day: string; total: number; sold: number; blocked: number }
  export interface RateCell { ratePlanId: string; scopeKind: 'unit_type' | 'unit'; scopeId: string; day: string; priceMinor: number | null; closed: boolean }
  export function toChannelAri(input: { availability: AriCell[]; rates: RateCell[]; config: ChannelsConfigBody; forceClosed: boolean }): ChannelAriUpdate[];
  export const ARI_HORIZON_DAYS = 365;
  ```
- Pravila: `available = max(0, total − sold − blocked)`; ako `available ≤ closeAtRemaining` ili `forceClosed` → `available: 0, stopSell: true`. Cena ide samo za par (soba mapirana, plan mapiran); `priceMinor: null` (nema cene) → `stopSell: true` za taj plan, jer kanal ne sme da prodaje noć bez cene. `closed` → `stopSell: true`. Nemapirane ćelije se izostavljaju. Uzastopni dani sa istim vrednostima spajaju se u jedan `[from, to)`. `minStay`, `closedToArrival`, `closedToDeparture` su `null` (R6).

- [ ] **Korak 1: Testovi:** `poslednja slobodna soba i prag 1: available 0, stopSell`; `prag 0, 1 slobodna: available 1`; `forceClosed: sve sobe 0 bez obzira na stanje`; `noć bez cene: stopSell za plan, ne za sobu`; `nemapiran tip ne proizvodi red`; `pet istih dana pa promena: dva opsega sa tačnim granicama`; `blocked se oduzima` (ćelija `total 3, sold 1, blocked 2` → 0); izlaz za prazan ulaz je `[]` uz zaseban test da neprazan ulaz daje ≥ 1 red.
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se oduzimanje `blocked` i poređenje sa pragom.

---

### Task 4: Konekcija u hubu, ARI red, ponavljanje i dead-letter

**Fajlovi:**
- Create: `apps/hotel-hub/src/db/migrations/<B1>_cm_connection.sql`, `src/channels/cm-config.handler.ts`, `cm-ari.queue.ts`, `cm-push.dispatcher.ts`, `cm-push.dispatcher.spec.ts`, `channels.module.ts`
- Modify: hub `app.module.ts`, mesto gde hub primenjuje ARI delte (F3-3, posle `HubAriService.apply`), hub start servisa
- Test: `apps/hotel-hub/test/cm-push.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 1, Task 3, F3-1, F3-2, F3-3, F3-5.
- Tabele (hub): `cm_connection(tenant_id, connection_id, provider, config jsonb, config_revision bigint, credentials_enc bytea null, enabled, force_closed_reason text null, booking_cursor text null, PRIMARY KEY (tenant_id, connection_id))`; `cm_ari_dirty(tenant_id, connection_id, scope_kind, scope_id, day, marked_seq bigint, PRIMARY KEY (tenant_id, connection_id, scope_kind, scope_id, day))`; `cm_push_state(tenant_id, connection_id, attempts int, next_attempt_at, lease_until, last_error)`; `cm_dead_letter(id, tenant_id, connection_id, kind 'ari'|'booking_ack', cells jsonb, reason, attempts, created_at, retried_at null)`; `cm_attempt(id, tenant_id, connection_id, at, ok, error)`.
- `CmConfigHandler.handle(tenantId: string, body: ChannelsConfigBody): Promise<void>`: obrađivač poruke `channels.config`; `tenantId` iz veze (F3-1), nikad iz tela; `revision` manja ili jednaka sačuvanoj se ignoriše; kredencijali se šifruju hub tajnom (F3-1) pre upisa; posle izmene markira ceo horizont kao dirty.
- `CmAriQueue.mark(tx, tenantId: string, cells: {scopeKind; scopeId; day}[]): Promise<void>` poziva se u istoj transakciji kao `HubAriService.apply`; `CmAriQueue.markAll(tenantId, connectionId)` za pun snimak.
- `CmPushDispatcher.runOnce(limit = 20): Promise<{ pushed: number; retried: number; dead: number }>`: uzima konekcije sa dirty redovima čiji je `next_attempt_at` prošao (lease kao `OutboxDispatcher`), čita trenutne vrednosti iz hub kopije, `toChannelAri`, `provider.pushAri`; uspeh briše dirty redove čiji `marked_seq` nije porastao posle čitanja; neuspeh po R9; dead-letter prebacuje ćelije u `cm_dead_letter` i briše ih iz dirty. `HubLicence.isModuleEnabled(tenantId, 'hotel.channels')` false ili istek: jedan pun push sa `forceClosed` (R10), zatim konekcija se preskače dok se licenca ne vrati. Svaki pokušaj u `cm_attempt`.
- `CmPushDispatcher.retryDeadLetters(tenantId: string, ids: string[] | 'all'): Promise<number>` vraća ćelije u dirty (koristi Task 9).

- [ ] **Korak 0:** proveri F3-1, F3-3, F3-5 u kodu faze 3.
- [ ] **Korak 1: Testovi** (Mock provider iz Taska 1 u memorijskom režimu):
  - `ARI delta posle apply markira ćelije i runOnce šalje jedan opseg sa trenutnim vrednostima`
  - `dve delte pre slanja: šalje se samo poslednja vrednost` (stanje, ne događaj)
  - `ćelija promenjena dok push traje ostaje dirty`
  - `retryable neuspeh: attempts raste, next_attempt_at po CM_BACKOFF_SECONDS; sedmi neuspeh: dead-letter sa razlogom`
  - `retryable false: dead-letter odmah`
  - `retryDeadLetters vraća ćelije i sledeći runOnce ih šalje`
  - `dva tenanta: delta tenanta A nikad ne ide konekciji tenanta B; channels.config sa tuđim connectionId u telu ne menja tuđu konekciju`
  - `stara revision konfiguracije se ignoriše`
  - `modul isključen: jedan push sa available 0 za sve mapirane sobe, pa ništa`
  - `kredencijali u bazi nisu u čistom obliku`
- [ ] **Korak 2:** migracija `<B1>`, obrađivač, red, dispečer; start posle hub licence.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se `tenant_id` iz upita dispečera, provera `marked_seq` i provera licence → testovi padaju.

---

### Task 5: Prijem rezervacija u hubu i isporuka hotelu

**Fajlovi:**
- Create: `apps/hotel-hub/src/db/migrations/<B2>_cm_bookings.sql`, `src/channels/cm-bookings.poller.ts`, `cm-webhook.controller.ts`, `cm-bookings.service.ts`, `cm-bookings.service.spec.ts`
- Modify: `src/channels/channels.module.ts`, hub start servisa
- Test: `apps/hotel-hub/test/cm-bookings.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 1, Task 4 (`cm_connection.booking_cursor`, backoff i dead-letter za `booking_ack`), F3-2 (isporuka do ACK-a).
- Tabela `cm_booking_inbox(tenant_id, connection_id, cm_booking_id, revision, event jsonb, delivered_at null, hotel_outcome jsonb null, acked_to_cm_at null, PRIMARY KEY (tenant_id, connection_id, cm_booking_id, revision))`.
- `CmBookingsPoller.pollOnce(): Promise<number>`: za svaku konekciju sa licencom, svakih `BOOKING_POLL_SECONDS = 60` (ili odmah kad je probuđena), `fetchBookings(cursor)`; događaji se upisuju `ON CONFLICT DO NOTHING` i cursor se pomera u istoj transakciji; svaki novi red se šalje hotelu kao `channels.booking` (`{ eventId: '<connectionId>:<cmBookingId>:<revision>', connectionId, ...CmBookingEvent }`) kroz F3-2.
- Po ACK-u hotela (`{ eventId, outcome: 'applied' | 'needs_attention' | 'duplicate' | 'stale', reason?, reservationNumber? }`): `hotel_outcome` se upisuje, `ackBooking` ide kroz isti backoff, neuspeh posle poslednjeg pokušaja ide u dead-letter `booking_ack` (R13).
- `POST /cm/webhook/:connectionId` (javna): uvek 202 sa praznim telom, nezavisno od toga da li konekcija postoji; samo budi poller za tu konekciju; telo se ne parsira (R2); ograničenje 1 buđenje po konekciji na 10 s.

- [ ] **Korak 1: Testovi:** `isti događaj dvaput iz fetchBookings: jedan red u inboxu, jedna isporuka`; `hotel ne vrati ACK: ponovna isporuka; posle ACK-a nema više isporuka`; `ackBooking ide tek posle ACK-a hotela`; `cursor se ne pomera kad upis padne`; `webhook za nepostojeću i postojeću konekciju: isti 202 i isto telo`; `webhook sa telom koje glumi rezervaciju ne pravi red u inboxu`; `dva tenanta sa istim cmBookingId: dva reda, svaki ide samo svom hotelu`; `modul isključen: nema poziva fetchBookings`.
- [ ] **Korak 2:** migracija `<B2>`, servis, poller, kontroler.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se `ON CONFLICT` (zamena običnim INSERT-om bez ključa), `tenant_id` iz rutiranja isporuke i čekanje ACK-a pre `ackBooking`.

---

### Task 6: Inbox rezervacija sa kanala u hotelu (nove i otkazi)

**Fajlovi:**
- Create: `apps/hotel-api/src/db/migrations/<H2>_channel_bookings.sql`, `src/channels/channel-bookings.service.ts`, `channel-bookings.controller.ts`, `channel-bookings.service.spec.ts`
- Modify: `src/channels/channels.module.ts`, `src/reservations/reservations.service.ts` (samo F3-6, ako nedostaje: `Actor.id: string | null`), `src/start-services.ts` (registracija obrađivača `channels.booking` posle licence, ako F3-2 traži registraciju pri startu)
- Test: `apps/hotel-api/test/channel-bookings.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 2 (mapiranje), F3-2, F3-6, `ReservationsService.book`/`cancel`/`get`, `LicenceService.snapshot()` (stanje za siguran režim).
- Tabela `channel_booking(id, property_id, connection_id, cm_booking_id, revision int, kind, ota_code, ota_reservation_id, payload jsonb, amount_minor bigint null, currency text null, status 'applied'|'needs_attention'|'resolved'|'stale', reason text null, reservation_id uuid null, received_at, resolved_by null, resolved_at null)`; jedinstven `(property_id, connection_id, cm_booking_id, revision)`; složeni FK ka `reservation`. Ključ rezervacije je postojeći `reservation_external_idx`: `channel = ota_code`, `external_id = ota_reservation_id`, `source = 'ota'`.
- `ChannelBookingsService.ingest(body: unknown): Promise<IngestOutcome>`, `IngestOutcome = { outcome: 'applied'; reservationNumber: string } | { outcome: 'needs_attention'; reason: string } | { outcome: 'duplicate' } | { outcome: 'stale' }`. Telo se validira kao nepoverljiv ulaz (tipovi, dužine, datumi, najviše `MAX_STAYS` soba); neispravno telo je `needs_attention` (`invalid_event`) sa sačuvanim sirovim telom, nikad izuzetak koji blokira ACK.
- Tok: (1) postojeći red za isti ključ → `duplicate`; (2) revizija manja od najveće primenjene za `cm_booking_id` → `stale`; (3) `new`: mapiranje soba i planova (`unmapped_room`, `unmapped_rate`), sigurni režim (`safe_mode`), pa `book({ source: 'ota', channel, externalId, holder bez email (R5), note, stays }, { id: null })`; svaki `DomainError` iz `book` postaje `needs_attention` sa njegovim kodom (`no_availability`, `unit_taken`, `arrival_in_past`, razlozi iz `RatesService.quote` za noć bez cene ili zatvorenu noć…); (4) `cancel`: nađe rezervaciju po `(channel, externalId)` (nema → `unknown_reservation`), `cancel(id, trenutna verzija, { id: null })`, jedan ponovni pokušaj na `version_conflict`, već otkazana → `applied`, `reservation_not_cancellable` → `needs_attention`; (5) `modify` → Task 7 (do tada `needs_attention`, razlog `modify_not_supported`). Red `channel_booking` se upisuje posle poziva `book`/`cancel` u zasebnoj transakciji; pad između njih je bezbedan jer hub ponavlja isporuku, a `book` je idempotentan po `(channel, externalId)`.
- Rute: `GET /channels/bookings?status=needs_attention` (`channel.view`), `POST /channels/bookings/:id/retry` (`channel.resolve`, ponovo pokušava isti događaj kroz `ingest`), `POST /channels/bookings/:id/resolve` (`channel.resolve`, telo `{ note, key }`, status `resolved`, audit).
- Obrađivač `channels.booking` se izvršava bez obzira na `hotel.channels` (podaci se ne gube, R10); rute iznad traže modul.

- [ ] **Korak 1: Testovi** (pravi PostgreSQL, `front-desk.ts`):
  - `nova rezervacija: reservation source ota, channel i external_id, sold +1, outcome applied`
  - `ARI: posle prijema hotel šalje deltu sa smanjenom raspoloživošću` (F3-3, lažni `HubLinkService`)
  - `isti događaj dvaput: duplicate, jedna rezervacija`
  - `10 istovremenih istih događaja (obrazac raceUnderHeldDay): tačno jedna rezervacija i jedan channel_booking red`
  - `poslednja soba: rezervacija sa kanala i recepcija istovremeno: jedna uspe, druga needs_attention no_availability ili 409; sold ≤ total`
  - `nemapirana soba: needs_attention unmapped_room, nema rezervacije, ACK vraćen`
  - `sigurni režim: needs_attention safe_mode`
  - `otkaz pre nove: unknown_reservation; posle stiže nova: applied (otkaz se ne primenjuje unazad)`
  - `otkaz: rezervacija cancelled, sold −1; ponovljen otkaz: duplicate`
  - `stara revizija posle novije: stale, ništa se ne menja`
  - `email gosta nije u guest, outbox poruka skipped`
  - `iznos sa kanala različit od cenovnika: amount_minor sačuvan, rezervacija po cenovniku`
  - `retry posle oslobođene sobe: applied`; `resolve: receptionist sme, housekeeping 403`; `modul isključen: rute 403, ingest i dalje radi`
- [ ] **Korak 2:** migracija `<H2>`, servis, kontroler, registracija obrađivača.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uklanja se provera duplikata, provera revizije i provera sigurnog režima.

---

### Task 7: Izmena rezervacije sa kanala (`replaceStays`)

**Fajlovi:**
- Modify: `apps/hotel-api/src/reservations/reservations.service.ts` (nova `replaceStays`; iz `bookIn` se izdvaja `insertStays` koji koriste oba), `src/channels/channel-bookings.service.ts` (grana `modify`)
- Test: `apps/hotel-api/test/channel-modify.e2e-spec.ts`, dopuna `test/reservations.e2e-spec.ts` (bez regresije `book`)

**Interfaces:**
- Consumes: Task 6.
- Produces: `ReservationsService.replaceStays(reservationId: string, stays: BookStayInput[], actor: Actor): Promise<{ version: number }>`; nije HTTP ruta. Uslovi: rezervacija `confirmed`, svi neotkazani boravci `expected`, nijedan nema red u `folio_line` ni `payment` (inače 409 `modify_not_applicable`); isti skup boravaka (tip, jedinica, datumi, gosti, plan) → bez izmene, verzija ista.
- Algoritam zaključavanja (red iz `InventoryService` važi): rezervacija `FOR UPDATE`; jedinice novih boravaka po id-u; zatim po opsezima u `scopeOrder`, unutar opsega prvo sva vraćanja (`take(..., 'sold', -1)`) starih boravaka po dolasku, pa sva uzimanja (`+1`) novih po dolasku; stari boravci `cancelled`; novi boravci, noći i primarni gost kroz `insertStays`; `version + 1`; audit `reservation.replace_stays` sa starim i novim boravcima. Vraćanje pre uzimanja u istom opsegu je obavezno, inače pun hotel odbija pomeranje gosta za jednu noć.
- `ingest` za `modify`: `replaceStays` sa mapiranim sobama; `DomainError` → `needs_attention` sa kodom.

- [ ] **Korak 1: Testovi:** `pomeranje za jednu noć u punom hotelu (gost drži jedinu sobu): uspeva, sold po danima tačan`; `produženje na noć bez mesta: needs_attention no_availability, stari boravci netaknuti`; `boravak in_house: modify_not_applicable`; `boravak sa stavkom na foliju: modify_not_applicable`; `isti sadržaj: version ne raste`; `izmena revizije 2 pre otkaza revizije 3, pa ponovljena revizija 2: stale`; `istovremeno replaceStays i cancel iste rezervacije: jedno uspe, drugo version_conflict ili ne primenjuje se; sold nikad negativan`; postojeći testovi `book` ostaju zeleni.
- [ ] **Korak 2:** izdvajanje `insertStays`, `replaceStays`, grana u `ingest`.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: uzimanja pre vraćanja (test punog hotela pada) i uklonjena provera folija.

---

### Task 8: Hotel offline: automatsko zatvaranje i ponovno otvaranje (hub)

**Fajlovi:**
- Create: `apps/hotel-hub/src/channels/offline-watch.ts`, `offline-watch.spec.ts`
- Modify: `src/channels/cm-push.dispatcher.ts` (čita `force_closed_reason`), hub start servisa, mesto `onConnected` (F3-4)
- Test: `apps/hotel-hub/test/cm-offline.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 4, F3-4.
- `OfflineWatch.tick(now: Date): Promise<void>`: za konekcije sa `lastSeenAt` starijim od `OFFLINE_CLOSE_MINUTES = 30` postavlja `force_closed_reason = 'hotel_offline'` i `markAll`. `onConnected(tenantId)` ne skida zatvaranje; skida ga tek prva ARI delta označena kao pun snimak (F3-3) posle spajanja, pa `markAll`.
- Isporuka rezervacija (Task 5) ne staje dok je hotel offline: čekaju u inboxu i stižu posle spajanja; overbooking tada vidi recepcija kroz Task 6.

- [ ] **Korak 1: Testovi:** `29 min bez veze: nema zatvaranja; 31 min: push available 0 za sve mapirane sobe`; `spajanje bez punog snimka: ostaje zatvoreno`; `pun snimak posle spajanja: push sa stvarnim vrednostima`; `rezervacija primljena dok je hotel offline: isporučena posle spajanja`; `drugi tenant online ostaje otvoren`.
- [ ] **Korak 2:** implementacija; tick svakih 60 s.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: `onConnected` odmah skida zatvaranje (test „spajanje bez punog snimka“ pada).

---

### Task 9: Status sinhronizacije, dead-letter i ponovno slanje (hotel ↔ hub)

**Fajlovi:**
- Create: `apps/hotel-api/src/channels/channel-status.service.ts`, `channel-status.controller.ts`; hub `src/channels/cm-status.publisher.ts`
- Modify: hotel `src/channels/channels.module.ts`; hub `channels.module.ts`
- Test: `apps/hotel-api/test/channel-status.e2e-spec.ts`, `apps/hotel-hub/test/cm-status.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 2, Task 4, Task 8, F3-2.
- Hub → hotel `channels.status` (posle svakog `runOnce` koji promeni stanje i pri spajanju): `{ connectionId, lastSuccessAt: string | null, pendingCells: number, deadLetters: { id; kind; reason; attempts; createdAt; cellCount }[], forceClosedReason: string | null, lastError: string | null }`. Hotel ga čuva u memoriji (`ChannelStatusService.latest()`), ne u bazi; posle restarta hub šalje status pri spajanju.
- Hotel → hub `channels.retry` `{ connectionId, deadLetterIds: string[] | 'all' }` i `channels.resync` `{ connectionId }` (pun snimak); hub ih primenjuje samo za tenant veze.
- Rute: `GET /channels/status` (`channel.view`; bez statusa od huba vraća `{ hub: 'unknown' }`), `POST /channels/retry` i `POST /channels/resync` (`channel.manage`, telo sa `key`).

- [ ] **Korak 1: Testovi:** `status od huba vidljiv na GET`; `retry šalje poruku sa tačnim id-jevima`; `receptionist retry 403`; hub: `retry sa id-jem dead-lettera drugog tenanta ne vraća ništa`; `resync markira ceo horizont`.
- [ ] **Korak 2:** implementacija.
- [ ] **Korak 3:** commit, push, CI zelen; mutacija: hub `retry` bez `tenant_id` filtera.

---

### Task 10: Web: podešavanja kanala i rezervacije koje traže pažnju

**Fajlovi:**
- Create: `apps/hotel-web/src/app/podesavanja/kanali/page.tsx`, `src/components/channel-settings.tsx`, `channel-mapping-table.tsx`, `channel-status-panel.tsx`, `channel-attention-list.tsx`, odgovarajući `*.test.tsx`
- Modify: `src/components/nav-links.tsx` (`ChannelsMenu`: `hotel.channels` i `SETTINGS_ROLES`, po obrascu `PosMenu`), stranica liste rezervacija (blok „Sa kanala, traže pažnju“ kad lista nije prazna), `reservation-detail.tsx` (za `source = 'ota'`: kanal, OTA broj, iznos sa kanala i upozorenje kad se razlikuje od zbira noći), `src/lib/messages.ts`, `src/lib/types.ts`

**Interfaces:**
- Consumes: rute Taskova 2, 6, 9; `useModules`, `useRole`, `Modal`, `useIdempotencyKey`.
- Poruke za razloge `needs_attention` (`no_availability`, `unit_taken`, `unmapped_room`, `unmapped_rate`, `safe_mode`, `unknown_reservation`, `modify_not_applicable`, `invalid_event`, ostalo: kod) su u `messages.ts`, na srpskom.

- [ ] **Korak 1: Testovi (Vitest):** stavka menija nestaje bez `hotel.channels` i za recepcionera; tabela mapiranja nudi tipove i jedinice bez tipa, dupli kod sobe prikazuje grešku iz `messages.ts`; polje kredencijala je `type="password"`, posle čuvanja se prazni i prikazuje „Podešeno“; status panel prikazuje „Kanali zatvoreni: hotel nije povezan“ za `hotel_offline` i broj dead-letter stavki sa dugmetom „Pošalji ponovo“; lista pažnje prikazuje razlog i dugmad „Pokušaj ponovo“ i „Označi rešeno“ (potvrda kroz `Modal`); detalj OTA rezervacije prikazuje upozorenje o razlici iznosa.
- [ ] **Korak 2:** implementacija; čitljivo na 375 px.
- [ ] **Korak 3:** commit, push, CI zelen.

---

### Task 11: Zaokruživanje faze

**Fajlovi:**
- Create: `docs/contracts/channel-manager.md` (poruke `channels.config`, `channels.booking` + ACK, `channels.status`, `channels.retry`, `channels.resync`; `ChannelManagerProvider`; R1–R13; šta Task 12 traži od izabranog provajdera), `docs/reports/<datum>-faza-4-izvestaj.md`
- Modify: `docs/contracts/admin-panel.md` (pod „Faza 4“: `hotel.channels` je već u manifestu, manifest ostaje `0.1.0`; plan staging instalacije mora nositi `hotel.channels`; hub proverava modul preko `/v1/licenses/check`; nema novog zahteva za Admin Panel), `CLAUDE.md` (kratak pasus „Faza 4 — kanali“: modul, Noop provider na stagingu, gde se vidi status), `.env.example` (samo ako je hub dobio promenljivu)
- Test: `test/manifest.spec.ts` već iz Taska 2; `test/licensed-routes.e2e-spec.ts` mora videti sve nove rute klasifikovane.

- [ ] **Korak 1:** proveri da su sve nove rute klasifikovane, da `SAFE_MODE_ALLOWED` ima tačno jednu novu stavku (`channel.view`) i da manifest nije menjan (`git diff master -- product/manifest.json` prazan).
- [ ] **Korak 2:** ugovor i zapis u `admin-panel.md`.
- [ ] **Korak 3:** izveštaj: šta je gotovo, šta nije proveravano (pravi channel manager, E2E §10 „zatvaranje na kanalima“ sa pravim kanalom, migracije na stagingu), odluke R1–R13 sa cenom.
- [ ] **Korak 4:** završna recenzija grane (tri recenzenta: hotel-api, hub, web i ugovori), jedan talas ispravki, push, CI zelen. Spajanje u `master` i deploy samo uz korisnika.

---

### Task 12 (kasnije, blokiran): Pravi channel manager provider

**Blokira ga:** odluka vlasnika o channel manageru (§12.1: otvoren API, sertifikacija, cena po objektu). Ne radi se u ovoj fazi bez te odluke.

**Fajlovi:**
- Create: `apps/hotel-hub/src/channels/provider/<izabrani>.provider.ts`, `apps/hotel-hub/test/fixtures/channel-manager/<izabrani>/*.json` (stvarni odgovori iz sandbox naloga, bez kredencijala i ličnih podataka gostiju), `apps/hotel-hub/test/channels/<izabrani>-provider.spec.ts`

**Interfaces:**
- Consumes: Task 1 (`ChannelManagerProvider`, `provider-contract.ts`).

- [ ] **Korak 1:** vlasnik bira provajdera i otvara sandbox nalog; snimci se prave iz sandboxa i čiste od tajni.
- [ ] **Korak 2:** `<izabrani>-provider.spec.ts` pokreće isti ugovorni skup kao Mock nad stvarnim snimcima; pada.
- [ ] **Korak 3:** implementacija; ako model provajdera ne staje u interfejs (R1), izmena interfejsa ide kao zaseban commit sa ažuriranjem Mock-a i Noop-a.
- [ ] **Korak 4:** commit, push, CI zelen; ažuriraj `docs/contracts/channel-manager.md`.

---

## Paralelizacija

| Talas | Taskovi | Uslov |
|---|---|---|
| A | 1, 2, 3 | 1 i 3 traže samo da `apps/hotel-hub` postoji; 2 je samo hotel |
| B | 4 (posle 1, 3), 6 (posle 2) | 4 traži spojenu fazu 3 |
| C | 5 (posle 4), 7 (posle 6), 8 (posle 4), 9 (posle 2, 4) | 5 i 8 diraju hub start servisa i `channels.module.ts`: spajati redom |
| D | 10 (posle 2, 6, 9) | |
| E | 11 | posle svih |
| — | 12 | blokiran odlukom vlasnika |

Taskovi u istom talasu u istoj aplikaciji diraju `app.module.ts` / `channels.module.ts`: svaki u svom worktree-u, spajanje redom uz rešavanje sukoba samo u tim fajlovima. Brojevi migracija se dodeljuju pri spajanju (`<H1>` pre `<H2>`, `<B1>` pre `<B2>`).

## Pokrivenost spec-a i svesno izostavljeno

Pokriveno: §3 (adapter u hubu, hub ne zove instalaciju), §4.2 i §4.5 `hotel.channels`, §5.4 `channel` + `external_id`, §5.7 (sve kroz `ReservationsService`), §6.3 (ARI sa revizijom, isti tok), §7 red „Channel manager“ (ARI, rezervacije, izmene, otkazi, mapiranje u aplikaciji, offline 30 min, overbooking označen recepciji), §7 zajednički obrazac (ponavljanje, svaki pokušaj zapamćen, Noop sa iskrenim neuspehom), §9 siguran režim, §10 ugovorni testovi adaptera, §11 faza 4, §12.1 kao R1 i Task 12.
Izostavljeno: pravi provider (Task 12); `minStay`/CTA/CTD dok ih nema `rates_advanced` (R6); mapiranje po pojedinačnoj OTA (R3); provizije OTA u obračunu vlasnika (faza 5); E2E §10 sa pravim kanalom.
