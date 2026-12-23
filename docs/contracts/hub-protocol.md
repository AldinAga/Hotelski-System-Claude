# Ugovor instalacija ↔ hotel-hub

Kod ugovora je paket `@hotel/hub-protocol` (`packages/hub-protocol`): tipovi, parseri i fiksture.
Ovaj dokument opisuje isporuku. Kad se dokument i paket razlikuju, važi paket, a dokument se ispravlja.

## Uparivanje

1. Vlasnik huba pravi tenanta (`tenant-cli create`, Zadatak 2) i dobija jednokratni kod.
2. Recepcija (`/podesavanja/hub`) šalje `POST /v1/pair` sa `PairRequest`:
   `{ code, licence, keyChain }`. `licence` je potpisana licenca instalacije, `keyChain` potpisani
   skupovi ključeva od korena do tekućeg ključa. Hub proverava potpis i da `client_id` iz licence
   odgovara tenantu.
3. Odgovor je `PairResponse`: `{ credential, tenantSlug, publicBaseUrl }`. `credential` se čuva
   šifrovan u bazi instalacije i vidi se samo jednom. `publicBaseUrl` je origin `hotel-hub-web`, za
   linkove u mejlovima gostima.
4. Kod važi jednom i do `pairing_expires_at` (24 h). Hub čuva samo njegov sha256. Svaki neuspeh (kod nepoznat,
   istekao ili potrošen, licenca drugog klijenta ili proizvoda, loš potpis, ključ bez lanca) je isti
   `401 pairing_failed`.
5. Novo uparivanje istog tenanta (`tenant-cli rotate-code`, pa `POST /v1/pair`) opoziva prethodni kredencijal;
   `tenant-cli revoke-installation` ga opoziva bez novog.

## Kanal

- Instalacija otvara WebSocket `/v1/sync` sa zaglavljem `Authorization: Bearer <credential>` pri
  upgrade-u. Kredencijal nikad ne ide u URL. Bez kredencijala, sa nepoznatim ili opozvanim upgrade je
  `401`, pre ijedne poruke. Kredencijal opozvan dok je veza otvorena zatvara vezu kodom `4401` (najkasnije 30 s).
- Kredencijal samo imenuje tenanta; licenca mora biti dokazana (status `active` kod `TenantLicenceService`,
  sa istim zadržavanjem poslednjeg potpisanog odgovora kao ostale licencirane rute). Inače je upgrade `403`,
  a veza koja izgubi licencu dok je otvorena zatvara se kodom `4403` (`module_not_licensed`) na sledećoj
  poruci ili ciklusu, bez obrade i bez odgovora; instalacija je šalje ponovo posle ponovnog povezivanja.
  To nije 30 s kao kod opozvanog kredencijala: hub licencu čita iz keša `TenantLicenceService`
  (`LICENCE_CACHE_MS` = 5 min), pa gubitak licence vidi tek kad keš istekne i ponovi proveru, a veza se
  zatvara na prvom ciklusu (30 s) posle toga. Dok Admin Panel odgovara, to je najkasnije oko 5,5 min
  (5 min keš + 30 s ciklus), uz vreme odgovora Admin Panela. Kad Admin Panel ne odgovara (ne radi,
  istek, 401/403, 429), hub drži poslednji potpisani odgovor po njegovim uslovima, pa gubitak licence vidi
  kasnije: aktivan odgovor važi 5 min od prijema (`LICENCE_CACHE_MS`, i kad je njegov `holdsUntil` raniji),
  a posle toga samo do `holdsUntil` (`graceUntil`, inače `currentPeriodEnd`), nikad duže od toga;
  aktivan odgovor bez tih datuma važi samo tih 5 min od prijema (posle 429 do sledećeg pokušaja, najviše
  60 min od prijema); bez poznatog odgovora licenca je `none`. Potpisano `none`, `suspended` ili `expired`
  zatvara čim hub primi taj odgovor, bez zadrške. Poruka koja stigne u tom prozoru obrađuje se normalno.
  Isto važi za `PUT /v1/sync/blobs/<sha256>` i `POST /v1/sync/blobs/missing`: `403 module_not_licensed`.
- Hub šalje poruke koje čekaju ACK pri svakom povezivanju i svakih 30 s, redom nastanka.
- Hub nikad ne zove instalaciju. Veza uvek ide iznutra ka hubu, pa instalacija iza NAT-a radi bez
  otvorenih portova.
- Slike (galerija, sajt) idu van kanala: `PUT /v1/sync/blobs/<sha256>`, telo je sama slika
  (`image/webp`, `image/jpeg` ili `image/png`, do 5 MB), isti Bearer kredencijal. Hub odbija telo
  čiji sha256 nije ime u putanji (`422 hash_mismatch`) i telo koje po prvim bajtovima nije WebP,
  JPEG ni PNG (`422 validation_failed`); uspeh je `204`.
- Pre slanja instalacija pita koje slike hub nema: `POST /v1/sync/blobs/missing` sa
  `{ "hashes": [<sha256>, …] }` (najviše 1000), odgovor `{ "missing": [...] }`. Računa se samo ono što je
  poslao isti tenant: ista slika drugog tenanta ne važi (vidljivost je `tenant_blob`).

## Sajt (Zadatak 11)

- Objava: instalacija pravi paket, proverava ga parserom `parseSitePackage` (grešku vraća recepciji kao
  `422` sa poljem, npr. `package.property.address`), šalje slike koje hub nema, pa tek onda u istoj
  transakciji upisuje verziju i stavlja `site.publish` u sanduče. Neuspelo slanje slika ne pravi ni
  verziju ni poruku.
- Hub prima `site.publish` samo ako je svaki sha256 iz `photos.*.sizes` poslao taj tenant; inače
  NACK `blob_missing` sa poljem `payload.package.photos.<id>.sizes.<veličina>`. `site.rollback` na
  verziju koje hub nema je NACK `version_not_found` (`payload.version`) i sajt ostaje na tekućoj.
- `hotel-hub-web` sajt nalazi preko internih ruta huba (`Authorization: Bearer <HUB_INTERNAL_TOKEN>`,
  prazan token odbija sve): `GET /v1/sites/resolve?host=|slug=|publicKey=` →
  `{ tenantId, slug, available, live, siteUrl, bookingUrl, frameAncestors, propertyName }` (`frameAncestors`:
  `allowedOrigins` tenanta i njegov verifikovan domen kao `https://<domen>`, za CSP booking stranice u iframe-u;
  `propertyName` iz `settings.public`, ili `null`) i `GET /v1/sites/media/<sha256>?host=|slug=`
  (samo slike tog tenanta). `available` je `false` bez modula `hotel.website` ili kad tenant nije
  aktivan; tada sajt odgovara `503` „Sajt je privremeno nedostupan." sa `noindex`.
- Keš sajta u `hotel-hub-web` traje 60 s po ključu (`site:slug:<slug>`, `site:host:<domen>`,
  `site:key:<javni ključ>` za booking stranicu); hub
  posle objave i vraćanja zove `POST <HUB_WEB_INTERNAL_URL>/internal/revalidate` sa `{ "tags": [...] }`.
  Ključ je ono što posetilac traži (slug ili domen), jer tenant nije poznat pre poziva huba; zato telo
  nije `{ tenantId }`.
- Sopstveni domen: instalacija ga šalje u `settings.public`. Hub na 10 minuta proverava da DNS domena
  (CNAME ili A/AAAA) pokazuje na `HUB_PUBLIC_HOST`; tek tada sajt odgovara na tom domenu, a
  `GET /internal/tls/ask?domain=` (Caddy on-demand TLS) vraća `200`. Bez toga sajt je na
  `<HUB_PUBLIC_URL>/_t/<slug>`. Domen jednak `HUB_PUBLIC_HOST` ili ime ispod njega (npr. `www.<host>`) pripada
  platformi: `settings.public` sa njim je NACK `domain_reserved` (`payload.domain`), a provera ga nikad ne verifikuje.

### Adrese sajta i rezervisani segmenti

Srpski je u korenu (`/`, `/kontakt`), drugi jezik pod svojim kodom (`/en`, `/en/kontakt`); na adresi
huba sve to stoji iza `/_t/<slug>`. Slug stranice zato ne sme biti nijedan od ovih segmenata, a ni bilo
koja dva slova (dvoslovni prvi segment je uvek jezik):

| Segment | Čemu služi |
|---|---|
| `sr`, `en` | jezici sajta (i svaka druga dva slova) |
| `b` | stranica za rezervaciju (`/b/<javni ključ>`) |
| `media` | slike sajta (`/media/<sha256>`) |
| `api` | prosleđivanje ka API-ju huba |
| `internal` | interne rute (`/internal/revalidate`); proksi ih ne služi spolja |
| `placanje` | plaćanje karticom |
| `portal` | portal gosta |
| `_t` | sajt na adresi huba (`/_t/<slug>`) |

Proveru radi `slugOf` u `apps/hotel-api/src/website/site-content.service.ts`.

## Poruka

Svaka poruka je JSON objekat `{ id, type, at, payload }`:

| Polje | Značenje |
|---|---|
| `id` | UUID koji pošiljalac bira jednom i ne menja pri ponovnom slanju; ključ idempotentnosti |
| `type` | tip poruke (tabela ispod) |
| `at` | trenutak nastanka, ISO 8601 sa zonom |
| `payload` | sadržaj po tipu |

Parser odbacuje nepoznata polja i vraća samo poznata. Greška u poruci je `ProtocolError` sa imenom
prvog pogrešnog polja (npr. `payload.days.0.date`).

| Smer | `type` | Sadržaj |
|---|---|---|
| instalacija → hub | `ari.delta` | raspoloživost, cena i ograničenja po danu (`revision` raste) |
| instalacija → hub | `settings.public` | javni ključ, dozvoljeni origin-i, jezici, domen, tipovi jedinica, ime objekta (`propertyName`, opciono: booking stranica i mejl gostu) |
| instalacija → hub | `request.outcome` | ishod zahteva za rezervaciju (`confirmed` nosi broj rezervacije) |
| instalacija → hub | `site.publish` | verzija sajta i ceo paket (`SitePackage`) |
| instalacija → hub | `site.rollback` | povratak na raniju objavljenu verziju |
| instalacija → hub | `card_link.create` | link za plaćanje karticom (hub dobija samo sha256 tokena) |
| instalacija → hub | `card_link.cancel` | povlačenje linka koji čeka uplatu (`linkId`, `reason`: `stay_dates_changed`, `reservation_cancelled` ili `no_show`) |
| instalacija → hub | `portal.invite` | portal gosta za rezervaciju (hub dobija samo sha256 tokena) |
| instalacija → hub | `portal.revoke` | gašenje portala |
| hub → instalacija | `request.new` | novi zahtev gosta sa sajta ili widgeta |
| hub → instalacija | `payment.result` | ishod plaćanja karticom |
| hub → instalacija | `portal.checkin` | podaci gostiju i vreme dolaska iz online prijave |

Novac je uvek u najmanjoj jedinici (`amountMinor`, para), ceo broj. Datumi dana su `YYYY-MM-DD`.

## ACK, NACK i ponovno slanje

- Primalac na svaku poruku odgovara `{ "type": "ack", "id" }` kad je poruku trajno upisao, ili
  `{ "type": "nack", "id", "code", "field" }` kad je odbija zbog sadržaja ili vlasništva (npr.
  `ProtocolError`: `code` `invalid_message`, `field` iz greške). Vrednost koju baza huba odbija (SQLSTATE
  klase 22 ili 23, npr. broj van opsega) je NACK `invalid_value` sa poljem `payload`, jer bi ponovno slanje
  bilo odbijeno isto. Parser zato odbija tekst sa NUL znakom (`\u0000`) i ceo broj veći od 2^31-1 (osim
  novca i `revision`, koji su `bigint`). Prolazna greška primaoca (baza ne odgovara) ne dobija odgovor, pa
  pošiljalac poruku šalje ponovo.
- Pošiljalac čuva poruku u svom izlaznom sandučetu dok ne dobije ACK ili NACK za njen `id`. Bez
  odgovora (prekid veze, istek) šalje istu poruku, isti `id`, posle ponovnog povezivanja.
- Primalac pamti obrađene `id`-eve. Ponovljena poruka dobija ACK bez ponovne obrade.
- NACK je konačan: poruka se ne šalje ponovo, a pošiljalac je beleži kao grešku koju vidi recepcija.

## Redosled

- Pošiljalac šalje poruke redom nastanka i ne šalje sledeću poruku istog toka dok prethodna nema
  ACK ili NACK. Tok je: ARI (`ari.delta`), podešavanja, sajt, i po jedan tok za svaki zahtev,
  link za plaćanje (`card_link.create` i `card_link.cancel`) i portal.
- `ari.delta` nosi `revision`. Hub odbacuje reviziju manju ili jednaku poslednjoj primenjenoj (ACK
  bez promene), pa zakasneli duplikat ne vraća staro stanje.
- `site.publish` i `site.rollback` nose `version`; važi poslednja primljena.

## Granice

- Hub nikad ne čita bazu instalacije, a instalacija bazu huba. Sve ide kroz ovaj kanal.
- Tokeni gostiju (plaćanje, portal) nastaju u instalaciji. Hub čuva samo njihov sha256 i
  upoređuje heš tokena iz linka.
- Jedan tenant nikad ne vidi podatke drugog: kredencijal određuje tenanta, nikad polje iz poruke.
- `portal.checkin` (lični podaci gostiju) hub briše posle ack-a ili nack-a. Prijavu na koju instalacija
  nikad ne odgovori hub briše 30 dana posle odlaska (`PORTAL_DATA_MAX_DAYS_AFTER_DEPARTURE`,
  `apps/hotel-hub/src/portal/portal-purge.ts`): isporuka se završava kao neuspela (`portal_data_expired`)
  i više se ne šalje.
- `request.new` (ime, e-adresa, telefon i napomena gosta): hub posle 30 dana od prijema prazni poruku i svoju
  kopiju zahteva (i njen heš), i briše mejl gostu (`PUBLIC_REQUEST_DATA_DAYS`, `apps/hotel-hub/src/public-api/public-request-purge.ts`).
  Poruka na koju instalacija do tada nije odgovorila završava kao neuspela (`request_data_expired`); zahtev je tada
  ionako istekao (`request_expire_hours`, podrazumevano 24 h).

## Plaćanje karticom (Zadatak 14)

- Instalacija pravi token (32 nasumična bajta, base64url) i link `<publicBaseUrl>/placanje/<token>`
  (`?lang=en` za engleski), šalje ga gostu mejlom, a hubu `card_link.create` sa sha256 tokena. Iznos je
  ono što gost duguje po instalaciji (ili manji iznos koji recepcija upiše); stranica ga nikad ne prima od gosta.
  Jedan aktivan link po rezervaciji.
- Hub: `GET /v1/payments/links/:token`, `POST /v1/payments/links/:token/start` (tenant je red tokena; bez
  `hotel.card_payments` isti 404 kao nepoznat token). Provajder dobija `payment_link.id` kao referencu.
- Povratni poziv `POST /v1/payments/callback/:provider`: potpis nad sirovim telom, pa iznos jednak linku,
  pa link `pending` i neistekao → `paid`; posle isteka → `expired`; ponovljen poziv za plaćen link → 200 bez
  nove poruke; sve ostalo 400 bez promene. Svaka promena šalje `payment.result`; istekle linkove posao huba
  prebacuje u `expired` na 5 minuta.
- Instalacija `paid` knjiži kao plaćanje `card_link` na folio boravka (ključ = ID linka, jednom), i za otkazanu
  rezervaciju (oznaka za recepciju, bez automatskog povraćaja); zatvoren folio: bez knjiženja, oznaka `folio_closed`.
  `paid` sa iznosom različitim od iznosa linka se nikad ne knjiži: link postaje `paid` sa oznakom `amount_mismatch`
  (migracija `0030`), a recepcija uplatu proverava i evidentira ručno. Već plaćen link takav kasniji izveštaj ne menja.
- Povlačenje linka (`card_link.cancel`): kad recepcija promeni datume boravka (`reason` `stay_dates_changed`,
  iznos više ne odgovara boravku) ili otkaže rezervaciju (`reservation_cancelled`), instalacija u istoj transakciji
  prebacuje svaki link te rezervacije koji čeka uplatu u `expired`. Zatvaranje dana radi isto za boravak koji postaje
  no-show (`no_show`), ali samo za linkove tog boravka: link drugog boravka iste rezervacije i dalje važi za gosta koji
  tek dolazi. Uz svaki takav link ide audit `card_link.expired` sa razlogom i `card_link.cancel` u
  sanduče, u tok tog linka, pa stiže tek posle ACK-a za njegov `card_link.create`. Hub link tog tenanta
  (`tenant_id` iz kredencijala, `link_id` iz poruke) prebacuje iz `pending` u `cancelled` (migracija huba `0013`).
  Povlačenje zatvara samo nove pokušaje: stranica prikazuje „Hotel je povukao ovaj link.", a `start` je
  `409 link_cancelled`. Naplata se nikad ne gubi: gost koji je već bio kod provajdera kad je povlačenje stiglo
  plaća normalno. Hub prima `paid` povratni poziv za `cancelled` link pre isteka, link prelazi u `paid` i šalje se
  `payment.result` `paid` (ponovljen poziv sa istom referencom je 200 bez nove poruke). Instalacija tu uplatu knjiži
  sa oznakom `link_voided`. Važi isto pravilo isteka kao za svaki link: `paid` posle `expires_at` se ne plaća (400,
  greška u logu huba, povraćaj ručno), a `failed` za povučen link je 400 bez promene. Licenca se proverava pre
  statusa, kao i ranije (istekla: `403 module_not_licensed`, bez licence `404`). Plaćen, neuspeo ili istekao link
  ostaje kakav je, ponovljena poruka i nepoznat link ne menjaju ništa; sve to je ACK. Hub ne šalje `payment.result`
  za samo povlačenje.
- Kompatibilnost: verzija protokola (`PROTOCOL_VERSION`) se ne šalje i nema pregovora o mogućnostima. Hub koji ne
  zna `card_link.cancel` odgovara NACK `invalid_message` (polje `type`). NACK je konačan: poruka ostaje u sandučetu
  kao neuspela (recepcija je vidi), tok linka se ne blokira, ostali tokovi idu dalje. Link na takvom hubu ostaje
  otvoren do isteka, kao pre ove poruke, pa se hub ažurira pre instalacije. Isto važi za novu vrednost `reason`:
  hub koji je ne zna odgovara NACK `invalid_message` (`payload.reason`).
- Probni provajder (`HUB_PAYMENT_PROVIDER=mock`): telo `{ ref, status, amountMinor, providerRef }`, potpis
  HMAC-SHA256 heks u `X-Mock-Signature` tajnom `HUB_PAYMENT_MOCK_SECRET`; stranica `/placanje/mock`.
- Verifikovan `paid` koji hub ne plati (posle isteka, za istekao, neuspeo ili već plaćen link) ide u log huba kao
  greška sa ID-em linka i referencom provajdera; posle isteka referenca ostaje i na redu linka. Povraćaj je ručni.

### Pre pravog platnog servisa

1. Adapter za servis (nova klasa i ime u `paymentProviderFrom`); form-urlencoded ili server–server potvrda menja samo adapter.
2. Potpisani timestamp sa vremenskim prozorom; danas potpis važi dok stanje linka to dozvoljava.
3. ID plaćanja (`payment_link.id`) jedinstven kod servisa, da dva klika na „Plati" ne otvore dve naplate.
4. Povraćaj (protokol ga nema). Povlačenje linka postoji za promenu datuma, otkazanu rezervaciju i no-show (`card_link.cancel`).
5. CSP za 3DS (`frame-src`, `form-action` tačno za domen servisa).
6. Token gosta je u `returnUrl` i servis ga vidi; po potrebi kraći povratni ID.
7. Dok nema poruke ni ekrana za povraćaj, novac za odbijen `paid` vraća se ručno, po logu huba.
