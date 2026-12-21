# Ugovor hotel ↔ Centralni Admin Panel

Admin Panel (`D:\Claude\Admin Panel`, staging API `http://192.168.1.199:4100`, UI `:3100`) je za hotel samo
spoljni servis. Hotel koristi isključivo javne `/v1/*` rute i `@platform/licensing`; nikad ne čita bazu Admin
Panela. Sve što hotel traži, a Admin Panel nema, upisuje se ovde kao **zahtev** i radi se kao zaseban zadatak u
Admin Panel repou, unazad kompatibilan za POS, samo uz odobrenje korisnika (CLAUDE.md).

Stanje ugovora: proverene rute u Admin Panel repou (samo čitanje) 2026-10-28; strana hotela je
`apps/hotel-api/src/licensing/central-admin.client.ts` i `scripts/publish-manifest.mjs`.

## Podešavanje

| Promenljiva | Značenje |
|---|---|
| `CENTRAL_ADMIN_URL` | Osnovni URL API-ja (staging `http://192.168.1.199:4100`). Bez njega aktivacija daje 503 `licensing_not_configured`, a aktivirana instalacija ne šalje heartbeat (API to jednom loguje pri pokretanju). |
| `CENTRAL_ADMIN_ALLOW_HTTP` | `true` dozvoljava plain http (samo LAN staging). |
| `HOTEL_ROOT_KEYSET` | Izlaz `GET /v1/keys` (JSON ili base64), zakucan pri instalaciji: sidro poverenja. Ne čita se iz baze. |
| `HOTEL_SECRET_KEY` | 32 bajta, base64url; šifruje privatni ključ instalacije u bazi. Bez njega (ili neispravan) nema potpisanih zahteva; API to jednom loguje pri pokretanju. |
| `HOTEL_PUBLISHER_TOKEN` | Servisni token `product_publisher`, samo u okruženju pri objavi manifesta; nikad u repou. |

Svi pozivi hotela idu sa `redirect: 'error'` (3xx ne prenosi aktivacioni kod ni potpise na drugu adresu),
`accept: application/json`, telo `application/json`, i vremenskim ograničenjem.

## Rute koje hotel koristi

### `POST /v1/installations/activate` (javna, kod je akreditiv)

- Zahtev: `{ "code": "<aktivacioni kod>", "publicKey": "<base64url 32 bajta Ed25519 javnog ključa>" }`.
  Hotel pravi par ključeva lokalno; privatni ključ se čuva šifrovan (`HOTEL_SECRET_KEY`).
- Odgovor 200: `{ installationId, license: <potpisan envelope>, keySet: <potpisan key set> }`.
- Kod je jednokratan: ponovna aktivacija istim kodom je odbijena. Admin Panel ograničava pokušaje po IP-u.
- Odbijanje 4xx sa `{ code }` hotel vraća kao `422 activation_refused` sa `parentCode` i `parentStatus`; mrežna greška ili
  5xx je `503 central_admin_unavailable` (kod je verovatno još važeći).
- Hotel proverava `product === 'hotel'` u licenci, i lanac ključeva od `HOTEL_ROOT_KEYSET` (vidi `/v1/keys`).

### `GET /v1/license` (potpisan zahtev)

- `If-None-Match: "<revizija koju hotel drži>"` → `304` ako se nije promenila; inače `200` sa envelope-om i
  `ETag: "<revizija>"`. Admin Panel može da obnovi licencu pri ovom pozivu (zakup koji ističe).
- **Obnova zakupa postoji samo ovde.** Admin Panel izdaje novi zakup samo u `GET /v1/license`, i to tek kad licenci
  ostane manje od pola njenog trajanja (`installation-api.service.ts`, `refreshDue`), pretplata je `trial`, `active`
  ili `past_due`, a `valid_until` je pre kraja plaćenog perioda. Heartbeat ne obnavlja ništa i vraća samo najveću
  postojeću reviziju. Zato hotel (`licence.service.ts`, `renewalDue`, isti strogi uslov) posle pola trajanja licence
  zove ovu rutu uz heartbeat, dok ne stigne nova revizija. Posle neuspeha (mreža, 5xx, 4xx, `304` dok je obnova na
  redu, licenca koja ne prolazi proveru) čeka 5, 10, 20, 40 min, pa po 1 h (`RENEWAL_BACKOFF_MS`); revizija objavljena
  posle poslednjeg neuspeha preuzima se odmah. Daleko je ispod limita `INSTALLATION_LIMIT` = 120. Poslednji pokušaj
  hotel prikazuje u `GET /licence` (`renewal`). Do 2026-12-20 hotel to nije radio, pa je svaka licenca bez izmene plana
  isticala 30 + 7 dana posle poslednjeg izdavanja (podrazumevani `lease_days` 30, `grace_days` 7); izveštaj
  `docs/reports/2026-12-21-licenca-istek.md`.
- Hotel envelope proverava sa `@platform/licensing` pre nego što ga sačuva.

### `POST /v1/heartbeat` (potpisan zahtev)

- Telo tačno `{ "version": "<verzija hotel-api>" }` (Admin Panel odbija druga polja; najviše 64 znaka).
- Odgovor 200: `{ serverTime, latestRevision }`. Kad je `latestRevision` veća od držane, ili kad je prošla
  polovina trajanja držane licence, hotel odmah zove `GET /v1/license`.
- Proizvod sa `lease_days` kraćim od 29 dana daje upozorenje „ističe za 14 dana" i u redovnom radu (obnova
  počinje tek na pola zakupa). Za hotel ostaje podrazumevanih 30 dana.
- Interval: 5 min (`HEARTBEAT_INTERVAL_MS`), prvi odmah pri pokretanju.
- Napomena: `apps/hotel-api/package.json` je još `0.0.0`, pa heartbeat šalje tu verziju (odloženo; ugovor o
  ciljnoj verziji traži pravu verziju).

### `GET /v1/keys` i `GET /v1/keys?since=<issued_at>` (javna)

- Bez `since`: trenutni potpisan key set (to je izvor za `HOTEL_ROOT_KEYSET` pri instalaciji).
- Sa `since`: `{ keySets: [...] }`, svi key set-ovi objavljeni posle tog trenutka, od najstarijeg.
  Hotel ih prihvata jedan po jedan (svaki potpisan prethodnim) pri aktivaciji, pri pokretanju, svaka 24 h i
  kad licenca nosi nepoznat ključ. `Cache-Control: public, max-age=300`.

### `POST /v1/products/hotel/manifests` (servisni token)

- `Authorization: Bearer <product_publisher token>`; telo je `product/manifest.json`.
- 2xx objavljeno; `409 manifest_version_exists` znači da je ta verzija već objavljena (nije greška za
  skriptu); ostala odbijanja nose listu problema, skripta ih ispisuje i izlazi sa 1.
- Svaka izmena manifesta traži veću `version`.

## Potpisani zahtevi (kako je implementirano)

`signRequest` iz `@platform/licensing` (Platform Kit `packages/licensing/SPEC.md`, „Potpisani zahtevi"):

| Zaglavlje | Vrednost |
|---|---|
| `X-Installation-Id` | UUID instalacije iz aktivacije |
| `X-Timestamp` | ISO 8601 UTC sa `Z` |
| `X-Nonce` | `[A-Za-z0-9_-]{16,64}`, nikad ponovljen |
| `X-Signature` | base64url bez dopune, Ed25519 potpis (64 bajta) |

Potpisuje se pet redova spojenih sa `\n`: metoda (velika slova), cilj zahteva tačno kako je poslat (putanja +
query, uključujući prefiks iz `CENTRAL_ADMIN_URL`), `X-Timestamp`, `X-Nonce`, SHA-256 sirovog tela (hex). Admin
Panel odbija vreme van ±5 min i ponovljen nonce.

## Podešavanje vlasnika u Admin Panel UI (korak 4 plana)

Radi vlasnik u `http://192.168.1.199:3100`; Admin Panel kod se ne menja.

1. Proizvod `hotel`, podrazumevani režim isteka **`safe_mode`**.
2. Servisni token tipa **`product_publisher`** za proizvod `hotel` (prikazuje se jednom; čuva ga vlasnik).
3. Objava manifesta sa računara (koren repoa):
   `CENTRAL_ADMIN_URL=http://192.168.1.199:4100 HOTEL_PUBLISHER_TOKEN=<token> node scripts/publish-manifest.mjs`.
   Pre toga vlasnik potvrđuje `remote_toggle` vrednosti modula u `product/manifest.json`.
4. Plan sa modulom **`hotel.core`** i limitima **`rooms`** (npr. 20) **i `users`** (npr. 10). Limit koji licenca
   ne nosi hotel tumači kao zabranu (`assertLimit`), pa bez `users` svako `POST /users` (i dodavanje osoblja)
   dobija `403 limit_exceeded`.
5. Pretplata na taj plan, instalacija u pretplati i aktivacioni kod za tu instalaciju (jednokratan).

Zatim korak 5 (`scripts/smoke-1a.mjs`, nastavljiv) i korak 6 (ručna provera) iz CLAUDE.md.

## Zahtevi prema Admin Panelu (otvoreno)

Otvoren je jedan zahtev, iz faze 2 (ispod): modul `pos.hotel_link` na POS strani. Proizvod `hotel`, moduli `hotel.*`,
planovi, limiti i aktivacioni kodovi rade kroz postojeći UI i manifest.

Faza 1b ne traži ništa od Admin Panela. Nove akcije (gosti, prijava i odjava, folio, poslovni dan, pravni
profil, poruke) stoje na modulima `hotel.core` i `hotel.folio`, koji su oba već u manifestu kao core moduli
(`product/manifest.json` ostaje `0.1.0`, nova verzija se ne objavljuje). Spec 4.1 vodi `hotel.folio` kao jezgro,
pa plan iz koraka 4 ostaje kakav jeste. Da licenca staging instalacije zaista nosi `hotel.folio` vidi se na
`GET /licence` (to proverava korak 3 skripte `smoke-1b` iz Taska 14); ako ga ne nosi, to je zahtev za Admin Panel i upisuje
se ovde. Test `manifest.spec.ts` drži da akcije faze 1b (`ACTIONS_1B`) ne mogu da završe na modulu van `hotel.core` i
`hotel.folio`.

Faza 2, veza sa POS-om (Task 6): hotelske rute `/pos/*` stoje na modulu `hotel.pos_link`, koji je već u
`product/manifest.json`; plan hotela mora da ga nosi da bi se kasa povezala. Otvoreni zahtev: POS strana traži modul
**`pos.hotel_link`** u POS manifestu i u Admin Panelu (zaseban zadatak u POS i Admin Panel repou, unazad kompatibilan,
samo uz odobrenje korisnika). Ugovor: `docs/contracts/pos-link.md`.

### Faza 2: moduli u planu staging instalacije

Faza 2 dodaje rute na četiri dodatna modula. Svi su već u `product/manifest.json` kao dodaci (`core: false`), pa
**manifest ostaje `0.1.0` i ne objavljuje se ponovo** (`manifest.spec.ts` drži verziju `0.1.0` i da su modul
`hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b` i `hotel.pos_link` dodaci):

| Modul | Akcije | Šta bez njega |
|---|---|---|
| `hotel.housekeeping` | `hk.*`, `cleaner.*` | rute `/housekeeping/*`, `/cleaners/*`, `/ciscenje/*` su 403 `module_not_licensed`; hook pri odjavi ne pravi zadatak i ne prebacuje jedinicu u `dirty` |
| `hotel.maintenance` | `maint.*` | rute kvarova su 403 `module_not_licensed` |
| `hotel.b2b` | `company.*`, `invoice.*`, `sef.*` | firme, faktura firmi, SEF, `POST /reservations/:id/company` i plaćanje `company_account` su 403 `module_not_licensed` |
| `hotel.pos_link` | `pos.*` | `/pos/*` i upravljanje kasama su 403 `module_not_licensed` |

Test `manifest.spec.ts` drži da akcije sa tim prefiksima (`hk.`/`cleaner.`, `maint.`, `company.`/`invoice.`/`sef.`,
`pos.`) stoje samo na svom modulu.

Plan staging instalacije iz koraka 4 mora da nosi sva četiri modula (plus `hotel.folio` iz jezgra), inače se faza 2
na stagingu ne vidi. Provera: `GET /licence` mora da navede `hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b` i
`hotel.pos_link`; ako neki nedostaje, vlasnik ga dodaje planu u Admin Panel UI (bez izmene koda), pa licenca stiže
sledećim heartbeat-om (do 5 min). Ako Admin Panel ne dozvoljava dodavanje, to je novi zahtev i upisuje se ovde.

Otvoren zahtev (POS i Admin Panel repo, zasebni zadaci, unazad kompatibilni, samo uz odobrenje korisnika): modul
`pos.hotel_link` u POS manifestu i u Admin Panelu. Hotel ga ne proverava i ne zavisi od njega.

### Faza 3: hotel-hub pita za module tenanta

Hub (`apps/hotel-hub`, `src/licensing/`) koristi postojeću rutu Admin Panela, bez izmene koda tamo:

- `POST {HUB_CENTRAL_ADMIN_URL}/v1/licenses/check`, `Authorization: Bearer <token>`, telo tačno `{ "clientId": "<uuid>" }`.
  `clientId` je `client_id` iz licence koju je instalacija poslala pri uparivanju.
- Odgovor `active` daje module; `expired` i `suspended` hub tretira kao suspendovan tenant; `none` kao bez pretplate.
  Šta hub radi sa ostalim ishodima kaže tabela ispod. Odgovor se čuva 5 min po tenantu, u memoriji i u tabeli
  `tenant_licence` (migracija `0008`), pa ga zna i hub restartovan tokom ispada. Upis je uslovan: stariji odgovor
  (pitanje počelo ranije, a stiglo kasnije) ne prepisuje noviji (`answered_at`).

| Ishod provere | Šta je za hub | Tenant |
|---|---|---|
| 200 `active`, `expired`, `suspended`, `none` | odgovor | po odgovoru |
| mreža ne odgovara, istek (5 s), preusmerenje | ispad | poslednji `active` važi do `graceUntil` (inače `currentPeriodEnd`), tenant bez odgovora je `none` |
| 5xx (500, 502, 503 …) | ispad | isto kao gore |
| 200 `status: "error"` (npr. promena kataloga) | ispad (greška Admin Panela, ne tenanta) | isto kao gore |
| 401 `token_invalid`, 403 `forbidden_role` | odbijen token huba, nije ispad (`/health` ga prikazuje) | isto kao kod ispada: kvar je u tokenu huba, ne u licenci tenanta |
| 404 (npr. obrisan klijent) | odbijeno, nije ispad | `none` odmah; upisuje se i u `tenant_licence`, pa ga ni kasniji ispad ni restart ne vraćaju na stari `active` |
| 429 `rate_limited` | prekid, kao ispad (odluka orkestratora 2026-12-21) | poslednji `active` važi do `graceUntil`; taj tenant se ponovo pita tek posle 5 min plus nasumičnih 0–60 s (po tenantu, ne za ceo token) |
| 422 i svaki drugi 4xx | odbijeno, nije ispad | isto kao 404 |
| 200 koji hub ne može da pročita (nije JSON, nepoznat `status`, loši `modules` ili `limits`) | odbijeno, nije ispad | isto kao 404 |
| `HUB_CENTRAL_ADMIN_URL` ili `HUB_CENTRAL_ADMIN_TOKEN` nije postavljen | ispad | isto kao kod ispada |

- **Otvoreno, pretpostavka hub-a:** da Admin Panel za obrisanog ili opozvanog klijenta na ovoj ruti vraća 404 (ili drugi
  4xx), a ne 200 `none` ili 5xx, nije potvrđeno iz Admin Panela. Hub oba slučaja zatvara (`none` je odgovor, 404 je
  odbijanje), ali 5xx bi tenanta držao do `graceUntil`. Potvrdu daje Centralni Admin.
- 429 (`rate_limited`, `HostedThrottlerGuard`) ne zatvara tenanta: to je prekid, ne odgovor o licenci. Razmak od
  5 min plus nasumičnih 0–60 s po tenantu sprečava da svi ograničeni tenanti pitaju u istom trenutku.
- Zatvoren tenant (404, 422, nečitljiv 200) upisuje se u `tenant_licence` preko poslednjeg dobrog reda i ostaje
  zatvoren i kroz kasniji ispad (odluka orkestratora 2026-12-21).
- **Dok Admin Panel ne odgovara (od 2026-12-21, odluka orkestratora):** poslednji `active` odgovor važi po svom roku,
  do `graceUntil` (ako ga nema, do `currentPeriodEnd`), nikad duže. Globalnog prekidača od 24 h više nema: ispad sam
  ne zatvara sajt, booking, portal ni plaćanja tenanta čija licenca još traje. `active` odgovor bez ta dva datuma važi
  samo 5 min keša. Suspendovan ili istekao tenant ostaje zatvoren. Tenant bez ijednog poznatog odgovora je `none`
  (zatvoren). `GET /health` ostaje 200 i dok traje ispad vraća
  `adminPanel: { reachable: false, since, hours, message: "Centralni admin nije dostupan N h." }`. Svaki neuspeli
  pokušaj se loguje kao upozorenje. Odgovor nije potpisan: hub mu veruje jer stiže od Admin Panela uz `hosted_service`
  token. Potpisana licenca iz uparivanja samo dokazuje ko je tenant.
- **401/403 nije ispad.** Admin Panel odbija token sa 401 `token_invalid` (nepoznat ili opozvan) ili 403
  `forbidden_role` (token nije `hosted_service`). `forbidden_product` se na ovoj ruti ne javlja: ruta nema
  `:productKey` (`@ProductFromToken`), pa token drugog proizvoda dobija 200 sa odgovorom za taj proizvod (hotelski
  tenant ispadne `none`, ili stignu tuđi moduli npr. `pos.*`). Hub to prepoznaje po modulima van `hotel.*` u `active`
  odgovoru: loguje jednom po promeni na nivou `error`; takvi moduli ništa ne otključavaju. Hub tada drži poslednji odgovor
  kao kod ispada (po roku te licence), ali to jednom loguje na nivou `error` sa
  kodom (ponovo samo kad se kod promeni), a `GET /health` dok traje vraća
  `200 { status: "ok", adminPanel: { credential: "refused", httpStatus, code } }`. Prvi odgovor 200 to briše. `/health`
  ne zove Admin Panel; prikazuje poslednje viđeno stanje. Popravka: ispravan `HUB_CENTRAL_ADMIN_TOKEN` u `hotel.env`.
- **Opoziv hub tokena nije trenutni prekidač.** Tenant koji je ranije dobio odgovor zadržava ta prava do `graceUntil`
  tog odgovora (posle toga `none`); tenant bez ranijeg odgovora odmah dobija `none`. Za trenutno gašenje jednog tenanta služi
  suspenzija pretplate u Admin Panelu (stiže u roku od 5 min keša), ne opoziv tokena.

Oblik odgovora (proveren 2026-12-19 prema lokalnom Admin Panel `master` `fa2bb0e`,
`apps/admin-api/src/hosted-api/hosted-api.service.ts`; postavljeni Admin Panel može biti stariji):

| `status` | Polja | Hub |
|---|---|---|
| `active` | `subscriptionStatus` (`trial`, `active` ili `past_due`), `modules`, `limits`, `currentPeriodEnd`, `graceUntil` | moduli i limiti važe; grace posle `currentPeriodEnd` i dalje stiže kao `active` |
| `expired` | `modules: []`, `limits: {}`, `currentPeriodEnd`, `graceUntil` | suspendovan |
| `suspended`, `none` | `modules: []`, `limits: {}` | suspendovan / bez pretplate |
| `error` | `code` (npr. promena kataloga) | ispad (tabela gore) |

- `limits`: broj je gornja granica, `null` je neograničeno, **ključ koji nedostaje je zabrana** (nikad neograničeno; isto
  kao `assertLimit` u `hotel-api`, `licence.service.ts`). Hub limite proverava po obliku (broj ≥ 0 ili `null`, inače
  nečitljiv odgovor: tenant je `none`, tabela gore) i nosi ih u `TenantModules.limits`; nijedna hub ruta ih još ne troši.
- `graceUntil` (inače `currentPeriodEnd`) određuje koliko `active` odgovor važi dok Admin Panel ne odgovara; bez njih
  odgovor važi samo 5 min. `subscriptionStatus` hub ne koristi (prikaz grace/past_due nije urađen: `/health` je javan
  i nije po tenantu). **Hub traži od Admin Panela:** `active` odgovor treba uvek da nosi `graceUntil` ili
  `currentPeriodEnd` (po tabeli gore već nosi). Ako ih ne nosi, ispad Admin Panela posle 5 min zatvara i tenante
  sa važećom licencom. Provereno 2026-12-21 u `hosted-api.service.ts` (Admin Panel `master`): oba polja su uvek
  string za `active` (`graceUntil` = `currentPeriodEnd` + `graceDays` proizvoda).
- **Otvoren zahtev (nije urađeno, traži odobrenje):** orkestrator je tražio da hub tokom ispada drži poslednje
  *potpisom provereno* stanje licence. Hub ga danas nema: `/v1/licenses/check` nije potpisan, a licenca iz uparivanja
  je stara. Za pravi potpis je potreban potpisan odgovor po tenantu (npr. `licenses/check` vraća i potpisanu licencu
  instalacije, proverljivu sa `HUB_ROOT_KEYSET`), ili da instalacija hubu preko sync kanala šalje svoju tekuću
  potpisanu licencu. To je zaseban zadatak u Admin Panel repou ili u protokolu huba.
- Telo koje nije tačno `{ clientId: <UUID> }` (drugo polje, ne-UUID) je 422. Ruta ima `HostedThrottlerGuard`: prekoračenje
  je 429 `rate_limited`. Hub 422 tretira kao odbijanje (tenant `none`), a 429 kao prekid sa razmakom po tenantu
(tabela gore).
- `hotel-api` ovu rutu ne zove (koristi `/v1/installations/activate`, `/v1/license`, `/v1/heartbeat`, `/v1/keys`).

**Pin korenog skupa (`HOTEL_ROOT_KEYSET`, `HUB_ROOT_KEYSET`):** isti parser (`@hotel/hub-protocol` `parseRootKeySet`,
kriptografija iz `@platform/licensing`). Posle rotacije Admin Panel potpisuje novi skup starim ključem kome u tom istom
skupu daje `active_until = issued_at`; takav skup (ono što `GET /v1/keys` tada vraća) se sada prihvata. Potpis se i dalje
proverava (`acceptKeySet`), potpisnik mora biti ključ iz tog skupa aktivan u `issued_at` po svom stvarnom prozoru.
Odbijen pin: `hotel-api` ne startuje licenciranje (`HOTEL_ROOT_KEYSET is not a valid key set (root_keyset_invalid: …)`),
hub loguje isto sa `HUB_ROOT_KEYSET` i ne uparuje. Samoprovera potpisa hvata samo oštećen ili izmenjen paste
(skup se proverava sopstvenim ključem); poverenje u pin dolazi od operatera koji ga je preneo iz Admin Panela, a goli
oblik `{issued_at, keys}` nema potpis uopšte.

**Traži od vlasnika (UI Admin Panela, bez izmene koda):** servisni token uloge **`hosted_service`** za proizvod
`hotel`. Vlasnik ga dopisuje u `/volume1/ci/hotel/hotel.env` kao `HUB_CENTRAL_ADMIN_TOKEN` (vrednost se ne ispisuje i
ne ide u repo), uz `HUB_CENTRAL_ADMIN_URL=http://192.168.1.199:4100`. Bez njih je svaki tenant `none`.

### Faza 3: moduli i limiti u planu staging instalacije

Sve je već u `product/manifest.json` (dodaci, `core: false`), pa **manifest ostaje `0.1.0`** i ne objavljuje se ponovo
(`manifest.spec.ts` drži verziju i tačan spisak 13 akcija faze 3). Plan staging instalacije mora da nosi:

| Modul ili limit | Akcije | Šta bez njega |
|---|---|---|
| `hotel.booking_engine` | `request.*`, `widget.manage` | zahtevi i online podešavanja 403 `module_not_licensed`; na hubu pretraga i slanje zahteva 403 |
| `hotel.website` | `gallery.*`, `site.*` | galerija i sajt 403; hub prikazuje „Sajt je privremeno nedostupan.", a slike sajta su 404 (od 2026-12-21) |
| `hotel.guest_portal` | `portal.*` | portal 403 u recepciji, 404 na hubu |
| `hotel.card_payments` | `card_link.create` | link za karticu 403 u recepciji, stranica plaćanja 404 na hubu |
| limit `website_languages` | | bez ključa sajt ima samo srpski |
| limit `gallery_storage_gb` | | bez ključa svaki upload je 403 `limit_exceeded` (odsutan limit je zabrana) |

`hub.manage` je na `hotel.core`, a `ips.view` na `hotel.folio` (jezgro). Provera: `GET /licence` mora da navede četiri
modula i oba limita; ako nešto fali, vlasnik ga dodaje planu u Admin Panel UI (bez izmene koda). Hub čita module istog
klijenta preko `licenses/check`, pa ista izmena plana važi i za hub (keš do 5 min).

### Faza 4i: modul `hotel.channels` (iCal)

Modul `hotel.channels` već postoji u `product/manifest.json` kao dodatak (`core: false`, zavisi od `hotel.core`), pa
**manifest ostaje `0.1.0`** i ne objavljuje se ponovo. Akcije `ical.view`, `ical.manage`, `ical.refresh` (i `ical.convert`
sa Taskom 6) stoje samo na tom modulu; `manifest.spec.ts` to drži. Plan staging instalacije mora da nosi `hotel.channels`,
inače su rute `/ical/*` 403 `module_not_licensed`, a posao povlačenja ne radi. Provera: `GET /licence` mora da navede
`hotel.channels`; ako fali, vlasnik ga dodaje planu u Admin Panel UI (bez izmene koda), pa licenca stiže sledećim
heartbeat-om (do 5 min). Hub (izvoz, kad stigne) čita isti modul preko `licenses/check`.

Istek licence ili isključen modul zaustavlja povlačenje, a blokovi sa kanala ostaju (odluka vlasnika 3). Nema novog zahteva
za Admin Panel. Detalji: `docs/contracts/ical.md`.
