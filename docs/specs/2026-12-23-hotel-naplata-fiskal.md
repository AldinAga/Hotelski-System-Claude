# Hotel: naplata i fiskalizacija (račun za boravak, avans, storno, taksa, PFR i SEF)

Datum: 2026-12-23. Status: nacrt za potvrdu vlasnika. Ovaj dokument ne menja kod. Kod se piše tek posle odgovora na pitanja iz §16.

Dopunjuje `2026-10-10-hotel-system-design.md` (§4.2, §5.5, §7, §13.2, §12.7) i ne menja odluke iz njega. Gde se ta dva dokumenta ne slažu, to je navedeno kao pitanje.

Oznaka „nije provereno" znači: nije u repou, nije u dokumentaciji koju sam pročitao i treba je potvrditi sa računovođom ili iz tehničkog uputstva Poreske uprave. Nijedan zakonski iznos, stopa ni rok ovde nije upisan kao činjenica.

## Četiri pitanja za vlasnika

Ostalih 19 pitanja je u §16, svako sa podrazumevanim ponašanjem. Ova četiri određuju da li se uopšte može početi. Dok vlasnik ne odgovori, važi ono u zagradi.

1. PDV stope i oznake: koje stope i koje oznake sa uređaja važe za smeštaj, usluge i taksu (pitanje 5). (Stopa bez oznake znači da se fiskalni račun ne izdaje i da se na ekranu vidi razlog; plaćanje se i dalje evidentira.)
2. Uređaj: da li prvo ide L-PFR na računaru recepcije ili V-PFR, ko ga ima i gde je provera Poreske uprave (pitanje 13). (Do tada radi samo mock, čiji račun ne sme do gosta.)
3. Paket: odobrenje za novu verziju `@platform/fiscal-rs`, objavu na Verdaccio i ručnu izmenu `pnpm-lock.yaml` (pitanje 18). (Ništa se ne instalira i ne objavljuje.)
4. Avans i taksa: kako se avans iskazuje na konačnom računu i da li taksa ide kao stavka računa (pitanja 2 i 3). (Uplata se evidentira i avansni račun ide u red; konačni račun sa avansima i taksa se ne pišu dok nema odgovora.)

Odluka vlasnika o blokadi odjave je doneta: meka (pitanje 1, §7.2). Odgovor na pitanje 16 je u §5.4.

## 1. Sažetak

Danas hotel izdaje samo nefiskalne dokumente: račun `N-`, predračun `P-` i fakturu firmi `F-`. Uplate se beleže bez fiskalnog dokumenta, a SEF ima samo `NoopSefProvider`. Ovaj dokument opisuje kako da hotel izda avansni račun, konačni račun i storno kroz PFR, isto kao POS, i kako da faktura firmi stigne na SEF bez poziva provajdera unutar DB transakcije.

Tri odluke određuju oblik rešenja:

1. Fiskalni dokument je zasebna promenljiva tabela koja pokazuje na nepromenljive redove folija. `payment` i `folio_document` odbijaju UPDATE (okidač `folio_append_only`), pa se `payment.fiscal_document_id` ne može popuniti naknadno.
2. Poziv uređaju uvek ide izvan DB transakcije: dokument se upiše sa `RequestId` i telom zahteva, radnik ga preuzme sa zakupom (obrazac `OutboxDispatcher`), pozove uređaj, pa u drugoj kratkoj transakciji upiše rezultat.
3. Pravila koja zavise od propisa (stope, taksa, avans na konačnom računu) nisu u kodu. Čitaju se iz podešavanja, a ono što ne znamo je u §16.

## 2. Šta postoji danas (činjenice iz repoa)

| Oblast | Stanje |
|---|---|
| Folio | `folio`, `folio_line` (vrste `accommodation`, `tourist_tax`, `fee`, `pos`, `service`, `deposit`, `correction`), `payment` (načini `cash`, `card`, `card_link`, `ips_qr`, `transfer`, `advance`, `company_account`). Samo dodavanje; ispravka je nova stavka, poništenje nova uplata. Saldo se računa, ne čuva. Migracija `0010`, `0018`. |
| Zatvaranje | `check-out` u jednoj transakciji knjiži neknjižene noći, traži saldo 0, zatvara folio (`folio.status = closed`). Zatvoren folio ne prima stavke ni uplate (`409 folio_closed`). |
| `payment.fiscal_document_id` | Kolona `text`, uvek `NULL`, komentar „phase 1c". Ne može se popuniti: red je nepromenljiv. |
| Dokumenti | `folio_document` (`receipt` `N-`, `proforma` `P-`, `company_invoice` `F-`), sadržaj je snimak (`DocumentContent`), brojač po vrsti i godini bez rupa, `notice` je tip `NOT_FISCAL`. Nepromenljiv (okidač u `0012`). |
| PDV | Stopa je na stavci (`vat_rate_bp`), podešavanje `vatRatesBp` (do 5) i `accommodationVatBp`; prazna lista znači `422` za svako POS zaduženje. `vatOf()` računa PDV po stopi, zaokruživanje „od nule" (`mulDivRound`: 0,5 daje 1, −0,5 daje −1), jednom po stopi. Stope nisu u kodu. |
| Boravišna taksa | Vrsta `tourist_tax` postoji u šemi i ima naziv u interfejsu. Nijedan kod je ne knjiži; noćni audit knjiži samo smeštaj. Nema tabele stopa. |
| Pravni profil | `legal_profile.fiscal_compliance_mode` ∈ `required`, `invoice_only`, `disabled`; podrazumevano `disabled` za fizičko lice, `required` inače. `fiscalNotice = not_available_yet` dok je `required` a fiskalizacije nema. |
| SEF | `SefProvider.submit()`, `NoopSefProvider` (uvek `SEF nije konfigurisan`, `retryable: false`), `sef_submission` (jedan red po dokumentu: `failed` ili `sent`, broj pokušaja). `SefService` zaključa red, pozove provajdera unutar transakcije i upiše rezultat. Isti folio može imati više faktura `F-`. Oba su zabeležena u `CLAUDE.md`. |
| Radnik | `OutboxDispatcher` (pošta): preuzme poruku u kratkoj transakciji sa zakupom, pošalje van transakcije, upiše rezultat u drugoj; isporuka je najmanje jednom. Radi unutar `hotel-api`, pokreće ga `main.ts`. `CLAUDE.md` zabranjuje poseban kontejner i cron. |
| Licenca | `hotel.fiscal_rs` je u `product/manifest.json` (`depends_on: hotel.folio`, `core: false`, `remote_toggle: true`, `required_by_profile: legal_entity, entrepreneur`). U kodu nisam našao proveru `required_by_profile`; to je trenutno samo zapis u manifestu. SEF je pod `hotel.b2b`. |
| Tajne | Poverljivi podaci u bazi idu kroz `SecretBox` (`HOTEL_SECRET_KEY`), na primer akreditiv huba (`0022`). |
| Jedan objekat | Instalacija ima tačno jedan `property` (`PropertyContext`). Svaka poslovna tabela ipak nosi `property_id` i složene strane ključeve. |
| Uređaj | `hotel-device-agent` ne postoji. L-PFR iz spec §3 je namera, ne kod. |
| Paket | `@platform/fiscal-rs` nije u hotelskom `package.json`. Izveštaj faze 1b beleži da ga Verdaccio nije imao (404, 2026-11-23). |

## 3. Šta POS radi sa `@platform/fiscal-rs`, a šta hotel mora drugačije

### 3.1 Verzija paketa (zapažanja, ne zaključak)

- Izvor u `platform-kit` (`packages/fiscal-rs`) ima verziju `0.1.2`, sa oznakama `fiscal-rs-v0.1.0`, `v0.1.1` i `v0.1.2`.
- POS `apps/site-gateway/package.json` traži `0.1.2`. POS koren mapira paket na lokalni tgz `0.1.1` (`file:vendor/platform/...`).
- Izveštaj faze 1b beleži da paketa nema na Verdacciu.
- Da li je `0.1.2` danas objavljen na Verdacciu: nije potvrđeno. Treba proveriti `npm view @platform/fiscal-rs versions --registry <Verdaccio>` sa NAS strane, uz odobrenje vlasnika. Dodavanje zavisnosti traži ručnu izmenu `pnpm-lock.yaml`, takođe uz odobrenje (`CLAUDE.md`).

### 3.2 Šta paket daje (iz `SPEC.md` paketa i izvora)

Kod i vektori pobeđuju tekst. Paket je zasnovan na POS kodu i nije sertifikovan.

| Deo | Ponašanje |
|---|---|
| Zahtev | `POST {baseUrl}/api/invoices`, zaglavlja `Authorization: Bearer`, `RequestId`. Tipovi računa `Normal`, `Copy`, `Advance`, `Training`, `Proforma`; transakcije `Sale`, `Refund`; plaćanja `Cash`, `Card`, `WireTransfer`, `Check`, `Voucher`, `Other`. |
| Iznosi | Ceo broj para; `minorToPfrAmount` jedino mesto gde nastaje decimala. |
| Sačuvan zahtev | `serializeIssuePayload` / `parseIssuePayload` / `buildInvoiceRequest`. Imena polja su zamrznuta. Pisati u istoj naredbi koja pravi dokument. |
| Provera | `checkInvoiceInput`: Refund i Copy traže referentni broj; zbir uplata mora biti jednak ukupnom; zbir stavki mora biti jednak ukupnom. |
| Greške | `FiscalProviderError` (`retryable`, `errorCode`, `httpStatus`); testira se sa `isFiscalProviderError`, ne sa `instanceof`. Svaki status ispod 500 je trajan (osim 204), mrežna greška i 5xx su ponovljivi. 2xx bez broja računa je trajna greška. Poruke 4xx i 5xx kopiraju tekst uređaja: ne prikazivati radniku ni gostu. |
| Ponavljanje | `retryDecision(brojPokušaja, retryable, politika)`; podrazumevano 5 pokušaja, 3 s do 120 s. Svaki ponovni pokušaj koristi isti `RequestId`; uređaj vraća prvobitni rezultat. |
| `RequestId` | 32 mala heksadecimalna znaka (`newRequestId`, `isRequestId`). |
| Režim usklađenosti | `required`, `optional`, `disabled`; podrazumevano `required` (fail-closed). |
| Nije u paketu (namerno) | Mapiranje poreske grupe u oznaku, povezivanje avansa sa konačnim računom i iznosi poravnanja, `buyerId` (provajder prosleđuje ako ga pozivalac doda), žurnal uređaja, skladište, radnik, profili, ekrani. |

### 3.3 Kako POS koristi paket (`apps/site-gateway/src/components/fiscal`)

- `fiscal_documents` red se upiše pre poziva uređaju, u `pending`, sa telom zahteva u istoj naredbi. `id` dokumenta je `RequestId`.
- Prvi pokušaj je sinhron (da kasa odmah vidi broj). Neuspeh ostavlja `failed_retryable` ili `failed_terminal`; naplata se ne poništava.
- Radnik (`tick`) bira `pending` i `failed_retryable` kojima je `next_attempt_at` prošao, jedan po jedan. Svaki pokušaj ide u `fiscal_attempts`.
- Rezultat se upisuje samo ako je red još `pending` ili `failed_retryable` (`UPDATE ... WHERE status IN (...)`); ako uređaj izda račun za dokument koji je već zatvoren, red se ne prepisuje i ide u zapis „ručno usklađivanje".
- Jedinstveni delimični indeks (porudžbina, vrsta transakcije) je jedina zaštita od duplog računa i duplog storna; nema „proveri pa upiši".
- Storno je samo pun, gradi se iz sačuvanog originala (stavke, uplate, referentni broj i vreme), dozvoljen samo za uspešan `Normal` ili `Advance`.
- Avans ima zaseban prostor ključeva (`advance:` prefiks) da ne bi bio vraćen kao konačni račun iste porudžbine. `Normal` posle avansa je poseban dokument; veza između njih nije modelovana.
- Profil: `provider` (`mock` ili `http`), `base_url`, `api_key_ref` (ime promenljive okruženja, ne ključ), režim usklađenosti.
- Offline: nema reda van uređaja. Rad bez mreže znači `failed_retryable` do isteka pokušaja, pa `failed_terminal` i događaj za oblak.
- Prvi neuspeh nikad ne poništava naplatu. Režim `required` čita kasa (`apps/pos-web`, `effectiveComplianceMode`), a gateway ga samo prijavljuje; kako tačno kasa zaustavlja zatvaranje porudžbine pri trajnom neuspehu nisam pročitao do kraja.
- POS nije sertifikovan i nikad nije radio protiv pravog PFR-a. Isto važi za paket.

### 3.4 Šta hotel mora drugačije

| Razlika | Zašto |
|---|---|
| Uplata i dokument su u različitim vremenima | Uplata dolazi pre boravka (kartični link, depozit), dokument se izdaje kasnije i zavisi od više stavki. Zato tabela veze i promenljivi fiskalni red (§4). |
| Avans se zatvara konačnim računom | POS „Advance" i „Normal" nisu povezani. Hotel ih mora povezati, a paket to ne zna (§6, §14). |
| Storno posle odjave | Hotelski folio je zatvoren i odbija sve izmene (`folio_closed`); potrebno je kontrolisano ponovno otvaranje (§8.2). |
| Taksa kao posebna stavka | Taksa nije promet sa PDV-om; ide kao stavka sa sopstvenom oznakom ili van računa (§9). |
| Račun firmi | Faktura i SEF, a fiskalni račun samo gde propis traži (§10). |
| Dve vrednosti režima | Hotel ima `required`, `invoice_only`, `disabled`. Paket ima `required`, `optional`, `disabled`. Preslikavanje: `required` je `required`, `disabled` je `disabled`, `invoice_only` ne poziva paket (hotel izdaje samo fakturu i SEF). Hotel ne koristi `optional`, niti paketov podrazumevani režim: režim uvek dolazi iz `legal_profile`. |
| Poziv izvan transakcije | Hotel je sav u PostgreSQL transakcijama sa zaključavanjem; POS je SQLite sa jednim procesom. Moramo da imamo zakup i dvofaznu obradu (§5). |
| Tajna | POS čuva ime promenljive okruženja. Hotel već ima `SecretBox` za akreditive, pa ključ uređaja ide zapečaćen u bazu (§11). |
| Višestruki procesi | `hotel-api` sme da radi u više procesa; radnik mora biti bezbedan za to (zakup, `SKIP LOCKED`). |

## 4. Model dokumenata i stanja

Sve tabele nose `property_id`, jedinstven `(property_id, id)` i složene strane ključeve, kao `0005` do `0033`. Brojevi migracija se uzimaju kad kod počne (sledeći slobodan); ovde nisu fiksirani.

### 4.1 Vrste dokumenata

| Vrsta (`fiscal_document.kind`) | PFR | Kad nastaje | Pokriva |
|---|---|---|---|
| `advance` | `Advance` / `Sale` | Uplata pre konačnog računa, kad je profil `required` (§6) | Jednu uplatu |
| `final` | `Normal` / `Sale` | Naplata i odjava (§7) | Ceo folio |
| `refund` | isto kao original / `Refund` | Storno (§8) | Jedan original, ceo |
| `copy` | `Copy` | Ponovni otisak, kao u POS-u | Jedan original; van prve verzije (§15) |

Nefiskalni `N-`, `P-` i `F-` ostaju kakvi jesu (§13). Brojevi fiskalnih računa dolaze sa uređaja (`invoiceNumber`), hotel ih ne numeriše.

### 4.2 Tabele (predlog)

`fiscal_profile` (jedan red po objektu): `provider` (`mock` | `pfr`), `base_url`, `api_key_sealed` (SecretBox), `device_kind` (`l_pfr` | `v_pfr`, informativno), `enabled_from` (poslovni datum), `retry_max_attempts`, `retry_base_ms`, `retry_max_ms`. Režim usklađenosti se ne duplira: čita se iz `legal_profile.fiscal_compliance_mode`.

`fiscal_tax_label`: `(property_id, vat_rate_bp)` → `label` (oznaka sa uređaja) i oznaka „bez PDV-a" za taksu i za objekat van PDV sistema. Popunjava vlasnik ili računovođa; nema podrazumevanih vrednosti u kodu. Stopa bez oznake znači da se dokument ne izdaje (`422 fiscal_label_missing`).

`fiscal_document`: promenljiv red (nije vezan okidačem `folio_append_only`).

| Kolona | Opis |
|---|---|
| `id` | uuid; `request_id` je isti uuid bez crtica (32 heksadecimalna znaka) |
| `folio_id`, `stay_id` | veza sa folijem i boravkom |
| `kind`, `invoice_type`, `transaction_type` | iz §4.1 |
| `referent_document_id` | za `refund` i `copy`; i za `final` kad zatvara avans, ako se pokaže da treba (pitanje 2) |
| `payload` | `serializeIssuePayload` JSON, upisan u istoj naredbi kao red |
| `total_minor` | ukupno u parama |
| `status` | `pending`, `succeeded`, `failed_retryable`, `failed_terminal` (isti skup kao `FISCAL_DOCUMENT_STATUSES` u paketu) |
| `attempt_count`, `next_attempt_at`, `lease_until`, `last_error`, `last_error_retryable` | stanje ponavljanja |
| rezultat | `invoice_number`, `verification_url`, `qr_code`, `signature`, `tax_items`, `invoice_image`, `sdc_date_time`; popunjava se jednom |
| `idempotency_key`, `request_hash`, `issued_by`, `created_at`, `completed_at` | ključ zahteva kao kod `folio_document` (`common/idempotency`) |

Okidač dozvoljava samo prelaze iz §4.3 i zabranjuje izmenu rezultata kad je red `succeeded`.

`fiscal_document_payment (document_id, payment_id, amount_minor)`: koje uplate dokument pokriva. Jedinstven `(property_id, payment_id, document_id)`. Uplata može imati najviše jedan živ avans.

`fiscal_attempt`: svaki pokušaj (`attempt_no`, `http_status`, `error_code`, `error_text`, vreme). Telo zahteva se ne čuva; uvek se može sastaviti iz `payload`.

`sef_submission` (postojeća): dopunjuje se (§10).

Folio nema novo stanje: zatvara se kao i danas, u istoj transakciji u kojoj nastaje `final` dokument (§7.2).

### 4.3 Stanja i prelazi

```
pending ──uspeh──────────────────────────► succeeded
pending ──ponovljiva greška──► failed_retryable ──uspeh──► succeeded
failed_retryable ──ponovljiva greška, još pokušaja──► failed_retryable
failed_retryable ──istekli pokušaji──► failed_terminal
pending/failed_retryable ──trajna greška──► failed_terminal
failed_terminal ──ručno nastavljanje (samo ako last_error_retryable)──► failed_retryable   [isti RequestId]
```

`succeeded` i `failed_terminal` bez ponovljive greške su krajnja stanja. Trajno odbijen dokument (`4xx`) se ne ponavlja; rešava se novim dokumentom (novi `RequestId`) kad se ukloni uzrok. Dokument koji je istekao posle mrežnih grešaka ostaje „neizvestan": uređaj je možda izdao račun a odgovor se izgubio. Njega nastavlja samo čovek, sa istim `RequestId`, jer uređaj tada vraća prvobitni rezultat (kako dugo uređaj pamti `RequestId`: nije provereno, pitanje 13).

### 4.4 Indeksi koji čuvaju od duplog računa

Samo baza odlučuje; nema „proveri pa upiši".

- Jedan živ `final` po foliju: jedinstven `(property_id, folio_id)` gde je `kind = 'final'` i `status <> 'failed_terminal'` i nije stornan.
- Jedan živ `advance` po uplati: jedinstven po `payment_id` u `fiscal_document_payment` za `kind = 'advance'` bez trajno odbijenih.
- Jedan živ `refund` po originalu: jedinstven `(property_id, referent_document_id)` gde je `kind = 'refund'` i `status <> 'failed_terminal'`.
- Ključ zahteva `(property_id, idempotency_key)`, isto kao kod ostalih dokumenata.

## 5. Tok kroz PFR

### 5.1 Izdavanje, korak po korak

1. Transakcija A (kratka): zaključavanje po redosledu iz `folio.service.ts` (otvoren poslovni dan `FOR SHARE`, rezervacija, folio `FOR UPDATE`). Provera ključa zahteva. Upis uplate ili zaključavanje folija. Upis `fiscal_document` u `pending`, sa `payload` i `fiscal_document_payment`. Revizija. Potvrda.
2. Sinhroni prvi pokušaj posle potvrde, izvan transakcije, iz istog zahteva (kao POS, da recepcija odmah vidi broj). Čeka najviše vreme provajdera (paket: 15 s). Ako ne stigne, zahtev odgovara `202` sa stanjem dokumenta i recepcija vidi „u toku".
3. Radnik `FiscalDispatcher` u `hotel-api` (isti obrazac kao `OutboxDispatcher`):
   - Preuzimanje: u kratkoj transakciji bira dokumente `pending` ili `failed_retryable` kojima je `next_attempt_at` prošao i čiji je `lease_until` istekao (`FOR UPDATE SKIP LOCKED`), postavlja `lease_until`. Zakup traje duže od vremena provajdera.
   - Poziv uređaju: van transakcije; `payload` ide kroz `buildInvoiceRequest`, a `RequestId` je iz reda.
   - Upis rezultata: druga kratka transakcija, `UPDATE ... WHERE id = $1 AND status IN ('pending','failed_retryable')`. Ako red nije više u tim stanjima, rezultat se ne upisuje i bilježi se „ručno usklađivanje" (isto kao POS).
   - Na `succeeded` u istoj transakciji idu nuzefekti zavisni od vrste (§6, §7: zatvaranje folija, oznake).
4. Svaki pokušaj ide u `fiscal_attempt`. Ključ uređaja nikad ne ide u zapis, reviziju ni `last_error`.

### 5.2 Idempotencija

- `RequestId` nastaje jednom, sa redom, i ne menja se. Uređaj na isti `RequestId` vraća prvobitni rezultat.
- Pad procesa posle uspešnog poziva a pre upisa rezultata: zakup istekne, drugi pokušaj šalje isti `RequestId`, uređaj vraća prvobitni račun, upisuje se.
- Dva radnika ili dve sinhrone provere u isto vreme: jedan dobije zakup, drugi preskače. Upis rezultata je zaštićen stanjem reda.
- Ponovljen zahtev recepcije sa istim ključem vraća isti dokument (`200`), bez novog reda.

### 5.3 Rok i ponavljanje

Predlog politike (podešava se u `fiscal_profile`): do 12 pokušaja, osnova 3 s, gornja granica 120 s. Pauze 3, 6, 12, 24, 48, 96, pa 120 s do kraja: ukupno oko 13 minuta (podrazumevana politika paketa je oko 45 s i za pad uređaja je prekratka). Posle isteka: `failed_terminal` sa `last_error_retryable = true`, upozorenje recepciji i vlasniku, ručno nastavljanje.

Zakonski rok za izdavanje računa posle kvara uređaja: nije provereno (pitanje 9). Radni rok u sistemu je samo operativni: upozorenje posle prvog neuspeha, crveno posle isteka pokušaja.

### 5.4 Račun ne sme da se izgubi

Pravno osetljivo: fiskalni račun se izdaje u trenutku naplate (nije provereno sa računovođom, pitanje 23). Sistem zato ne dozvoljava da dokument nestane ni da ostane neprimećen.

- Trajan red: `fiscal_document` se nikad ne briše (okidač zabranjuje DELETE) i nikad ne pada iz reda dok je u `pending`, `failed_retryable` ili `failed_terminal`. Zapis nastaje u istoj transakciji kao naplata (uplata, odjava), pa ne postoji naplata bez zapisa.
- Ponavljanje: isti `RequestId` i ključ zahteva, politika iz §5.3. Posle isteka pokušaja dokument ostaje u redu kao `failed_terminal` i čeka čoveka; ne nestaje.
- Vidljivost: stanje „Račun čeka" (svaki dokument koji nije `succeeded`) vidi se na recepciji (traka sa brojem i najstarijim čekanjem), na foliju i u listi boravaka. Crvena posle isteka pokušaja.
- Zatvaranje poslovnog dana (odgovor na pitanje 16): ručno i automatsko zatvaranje se odbijaju (`409 close_failed`, spisak dokumenata) dok postoji dokument koji nije `succeeded`, uz tri izuzetka. Dokument vezan za `disabled` i `invoice_only` profil ne postoji, pa ne blokira. Dokument sa `failed_terminal` zbog trajne greške (4xx) menadžer može da zameni novim dokumentom. Ako uređaj ne radi dugo, jedini put je ručno rešavanje: akcija `fiscal.resolve` (vlasnik, razlog obavezan, revizija) koja dokument označava rešenim van sistema, npr. kad je račun izdat na uređaju a odgovor izgubljen. Bez toga bi kvar uređaja zauvek držao dan otvorenim; da li je to dozvoljeno, pitanje 23.
- Restart `hotel-api`: u memoriji nema reda. Posle starta radnik čita redove `pending` i `failed_retryable` iz baze; zakupi iz prethodnog procesa isteknu sami (§5.1). Dokument koji je bio usred poziva se ponavlja sa istim `RequestId`, pa uređaj vraća prvobitni račun (§5.2).
- Dvostruki poziv: ponovljen zahtev sa istim ključem vraća isti dokument. Dva istovremena poziva odjave: drugi gubi na verziji rezervacije i na statusu boravka (`409`), a jedinstveni indeks iz §4.4 ne dozvoljava drugi živ `final`. Dva radnika: zakup i `SKIP LOCKED`.
- Upozorenje na isteku pokušaja ide recepciji i vlasniku (poruka kao ostala upozorenja); lista dokumenata u redu je u izveštaju poslovnog dana.

### 5.5 Šta se dešava kad provajder ne odgovori

| Situacija | Šta paket vraća | Šta radi hotel |
|---|---|---|
| Uređaj nedostupan, vreme isteklo, veza prekinuta | `retryable`, `NETWORK_ERROR` | Ostaje `failed_retryable`, ponovni pokušaj sa istim `RequestId` |
| 5xx | `retryable` | isto |
| 204 bez tela | `retryable`, `EMPTY_RESPONSE` | isto |
| 4xx (loš zahtev, nepoznata oznaka, PIN) | trajna | `failed_terminal`; tekst uređaja u `fiscal_attempt`, radnik vidi prevedenu poruku po `errorCode` |
| 2xx bez broja računa | trajna, `INVALID_RESPONSE_BODY` | `failed_terminal` ali se vodi kao neizvesno: uređaj je mogao izdati račun. Ručno usklađivanje sa istim `RequestId` pre novog dokumenta |
| `PROFILE_INCOMPLETE` | trajna, ništa nije poslato | `failed_terminal`, ispravlja se profil, pa novi dokument |
| Pad `hotel-api` usred poziva | n/a | zakup istekne, §5.2 |
| Uređaj izda račun za dokument koji je već `failed_terminal` | n/a | rezultat se ne prepisuje, upozorenje „ručno usklađivanje" |
| Licenca istekla dok dokumenti čekaju | n/a | već napravljeni dokumenti se i dalje šalju (zakonska obaveza), novi se ne prave (§12) |

## 6. Avans

### 6.1 Pravilo (predlog, nije provereno)

Kad je profil `required` i modul uključen, svaka uplata primljena pre naplate konačnog računa je avans i dobija `advance` dokument. To obuhvata kartični link (`card_link`, faza 3, N37 u planu faze 3), uplatu pri rezervaciji i uplatu tokom boravka. Uplata sa načinom `company_account` nije uplata i ne ide na uređaj. Depozit koji se vraća (garancija) verovatno nije promet, pa nije avans: pitanje 1.

### 6.2 Tok

- U istoj transakciji kad se upisuje `payment` upisuje se i `fiscal_document` (`advance`, `pending`) i red u `fiscal_document_payment`. Mesta: `FolioService.pay`, `payFromHub` (kartični link), uplata ručnim putem.
- Jedna stavka na zahtevu: „Avans za smeštaj, rezervacija {broj}", iznos uplate, oznaka iz `fiscal_tax_label` za stopu smeštaja. Da li avans nosi stopu smeštaja ili posebnu oznaku: nije provereno (pitanje 2).
- Vrsta plaćanja na uređaju: `cash` je `Cash`, `card` i `card_link` su `Card`, `transfer` je `WireTransfer`; `ips_qr` je `WireTransfer` ili `Other` (nije provereno, pitanje 10). Nepoznata preslikavanja se ne pogađaju: `422 fiscal_payment_type_missing`.
- Uplata od firme na račun firme (`company_account`) i faktura `F-`: §10.

### 6.3 Neuspeh

Uplata ostaje evidentirana (novac je primljen; `card_link` se ne može poništiti). Dokument ostaje u redu. Recepcija vidi „Avansni račun nije izdat" na foliju, a noćni audit ga navodi u upozorenjima (spec §5.6). Neizdat avans zaustavlja zatvaranje poslovnog dana (§5.4).

### 6.4 Poništenje uplate i povraćaj

`voidPayment` i `refund` nad uplatom koja ima uspešan `advance` u istoj transakciji prave `refund` dokument (§8). Uplata koja nije pokrivena živim avansom ne dira uređaj.

## 7. Konačni račun (naplata i odjava)

### 7.1 Sadržaj

- Stavke: sve stavke folija koje nisu poništene (stavka i njena ispravka se ne prikazuju). Istovetne stavke (opis, jedinična cena, stopa) sabiraju se u jednu sa količinom (npr. 3 noći). Taksa je zasebna stavka (§8). POS stavke dolaze sa stopom iz POS ugovora (pitanje 14).
- Ukupno je zbir stavki. Oznaka se uzima iz `fiscal_tax_label`; PDV na dokumentu hotela (`vatOf`) se poredi sa `taxItems` uređaja, razlika ide u upozorenje i nikad ne zaustavlja dokument (račun je zakonski izdat).
- Uplate na zahtevu: već primljeni avansi i uplata pri odjavi. Kako se avans iskazuje na uređaju, i kako `checkInvoiceInput` (zbir uplata = ukupno) to prihvata: nije provereno (pitanje 2). Predlog koji ne zahteva izmenu uređaja: avansi ulaze kao zasebne stavke plaćanja sa tipom `Other` i referentnim brojem; to je pretpostavka, ne odluka.
- Ako je zbir avansa veći od ukupnog, razlika se vraća; kako (delimični storno avansa ili povraćaj uz račun) je pitanje 2.

### 7.2 Odjava sa mekom blokadom (odluka vlasnika, pitanje 1)

Gost se odjavljuje odmah, a fiskalni račun ide u trajan red i izdaje se čim PFR proradi. Poziv uređaju i dalje ne sme da stoji u transakciji odjave, pa `StayLifecycleService.checkOut` ostaje jedna transakcija:

1. U njoj se knjiže neknjižene noći, proverava saldo 0 (kao danas), upisuje uplata pri odjavi, zatvara folio i upisuje `final` dokument u `pending` sa `fiscal_document_payment`. Bez dokumenta nema zatvorenog folija: ili oba nastaju ili nijedan (kad je profil `required`).
2. Posle potvrde ide sinhroni prvi pokušaj (§5.1). Ako uspe, recepcija vidi broj računa; ako ne, vidi „Račun čeka" (§5.4) i gost svejedno odlazi.
3. Radnik dovršava dokument. Nuzefekti odjave (housekeeping, portal, inventar) ostaju u istoj transakciji kao i danas i ne zavise od uređaja.

Ovo je u skladu sa spec §7 („plaćanje evidentirano, dokument u redu, upozorenje"). Rečenica u spec §4.2 i §13.2 „bez uspešnog računa plaćanje se ne zatvara" se čita kao: bez uspešnog računa se ne zatvara poslovni dan (§5.4), a ne odjava gosta. Spec §4.2/§13.2 se tako usklađuje sa §7; potrebna je potvrda računovođe da je izdavanje računa posle odlaska gosta dozvoljeno (pitanje 23).

Profili `disabled` i `invoice_only` ne menjaju sadašnji tok.

## 8. Storno

### 8.1 Pravila

- Samo pun storno u prvoj verziji, kao POS. Delimičnu ispravku radi „storno + novi račun".
- Original mora biti `succeeded`, vrste `final` ili `advance`. Storno storna i `copy` nije dozvoljen.
- Zahtev se gradi iz sačuvanog `payload` originala; `referentDocumentNumber` je `invoice_number` originala, `referentDocumentDT` je njegov `sdc_date_time` (paket: obavezan za `Refund`).
- Jedan živ storno po originalu (indeks §4.4). Konkurentan drugi pokušaj dobija postojeći dokument.
- Uloga: samo menadžer ili vlasnik (`fiscal.refund`), razlog obavezan, revizija.
- Storno `advance`-a je dozvoljen dok ga ne zatvara živ `final`. Ako ga zatvara, prvo se stornira `final`.
- Povraćaj novca ide istom transakcijom kao negativna uplata (`refund` / `voidPayment`) i uzima način plaćanja originala. Povraćaj na drugo sredstvo: pitanje 15.

### 8.2 Storno posle odjave

Zatvoren folio odbija izmene. Plan faze 1b je već ostavio „ponovno otvaranje zatvorenog folija" za 1c. Predlog: storno `final` dokumenta u istoj transakciji vraća folio u `open` (boravak ostaje `checked_out`), menadžer ispravlja stavke postojećim ispravkama (`correction`), pa se ponovo naplaćuje (§7, `final` sa novim `RequestId`). Storno pripada poslovnom danu kad se radi; izveštaji po `business_date` ostaju tačni. Posle zatvaranja poslovnog dana original se ne dira, `refund` ga referencira.

### 8.3 Faktura firmi (`F-`)

Storno fakture je poseban dokument (predlog: vrsta `company_credit`, prefiks `K-`, SEF „knjižno odobrenje"). Tačan SEF tok storna i odobrenja: nije provereno (pitanje 19).

## 9. Boravišna taksa

- Danas nijedan kod ne knjiži `tourist_tax`. Noćni audit knjiži samo smeštaj, a nema ni tabele stopa. Taksa je zato zavisnost: ovaj dokument ne može da završi račun sa taksom dok se taksa ne knjiži.
- Predlog modela: `tourist_tax_rate (property_id, municipality, guest_category, amount_minor, valid_from, valid_to)`, ispunjava vlasnik iz odluke svoje opštine. Nema podrazumevanih vrednosti, nema iznosa u kodu ni u testovima (u testovima samo izmišljene vrednosti sa vidljivom oznakom). Kategorije i izuzeća (deca, uzrast): pitanje 4.
- Obračun u noćnom auditu: po gostu i noći iz `stay_guest` i `stay_night`, ili paušalno po profilu (spec §4: „po gostu ili paušalno"). Redovi `tourist_tax` bez PDV-a (`vat_rate_bp` je `NULL`), izvor `night_audit`.
- Na računu, dva podešavanja (spec §12.7 ih već navodi): `tourist_tax_on_receipt = line` (posebna stavka, sopstvena oznaka bez PDV-a) ili `excluded` (naplata van fiskalnog računa; tada uplata mora biti razdvojena na deo računa i deo takse, što folio danas ne zna). Podrazumevano ne biram: čeka pitanje 3. `line` je jednostavniji: jedan zbir, jedan račun.
- Ko je obveznik naplate i prijave (hotel ili vlasnik stana): spec §12.5 i plan faze 5 (`tax_party` po jedinici). Ovde se ne rešava.
- Taksa se prijavljuje preko e-Turiste; ta veza nije predmet ovog dokumenta.

## 10. Firme: faktura i SEF

### 10.1 Šta ide kuda (predlog, nije provereno)

| Plaća | Način | Dokument |
|---|---|---|
| Fizičko lice | gotovina, kartica, kartični link | Fiskalni račun (PFR) |
| Fizičko lice | prenos, IPS QR | Fiskalni račun, vrsta plaćanja po pitanju 10 |
| Firma | `company_account` (virman) | Faktura `F-` i SEF, bez fiskalnog računa |
| Firma | gotovina ili kartica | Fiskalni račun sa PIB-om kupca ili samo faktura: pitanje 7 |
| Firma | avans pre boravka | Avansna faktura preko SEF-a ili fiskalni avans: pitanje 8 |

Spec §13.2 kaže: „promet samo firmama → faktura i SEF, bez fiskalnog računa" i to je u skladu sa gornjom tabelom.

### 10.2 Poziv SEF-a izvan transakcije

`SefService.submit` danas poziva provajdera unutar transakcije sa zaključanim redom (`CLAUDE.md`). Za pravog provajdera menja se isto kao PFR:

- `sef_submission` dobija `lease_until`, `next_attempt_at`, `request_id`, `last_error_retryable`; stanja `pending`, `sent`, `failed_retryable`, `failed_terminal` (postojeće `failed` se preslikava u `failed_retryable` ili `failed_terminal` po `retryable`).
- Isti `FiscalDispatcher` ili njegov blizanac sa istim zakupom i dvofaznim upisom.
- Provajder ima vremensko ograničenje (preduslov iz `CLAUDE.md`).
- `SefResult` već nosi `retryable`.
- Idempotencija prema SEF-u: u repou nema ključa koji sprečava dupli unos ako je odgovor izgubljen. Tehnička dokumentacija SEF-a mora da potvrdi da li prima sopstveni identifikator zahteva i kako izgleda ponovljeno slanje. Dok to nije potvrđeno, istek vremena posle poslatog zahteva se ne ponavlja slepo: dokument ide u „neizvesno" i čovek proverava u SEF-u (pitanje 19).
- Pretvaranje `DocumentContent` u UBL za SEF traži podatke koji nisu u snimku (kategorija PDV-a po stopi, tip dokumenta, način plaćanja). Preslikavanje je u sloju provajdera, a kategorije dolaze iz podešavanja kao i oznake uređaja.

### 10.3 Više faktura po foliju

Danas isti folio može dobiti više faktura `F-` (`CLAUDE.md`). Sa pravim SEF-om to su dupli dokumenti. Pravilo: jedna živa faktura po (folio, firma); nova se izdaje samo posle storna prethodne (§8.3). Postojeći redovi ostaju kakvi jesu; indeks važi za nove. Podela jednog folija na više firmi ili na firmu i gosta: pitanje 20.

## 11. Izolacija po tenantu i tajne

- Jedna instalacija ima jedan objekat, ali sve tabele iz §4 nose `property_id`, jedinstven `(property_id, id)` i složene strane ključeve, i svaki upit ga filtrira. Servisni metodi uzimaju `propertyId` kao prvi i obavezan parametar, nikad opcioni (kao hub, `docs/superpowers/plans/2026-12-09-phase-3-hub-online.md`).
- `property_id` nikad ne dolazi iz tela zahteva. Dokument i uplata moraju pripadati istom objektu (složeni ključ).
- Test mora da pokaže da dokument jednog objekta nije vidljiv ni upotrebljiv za drugi, čak i kad su dva reda u istoj bazi (test sa dva `property` reda u test bazi).
- Ključ uređaja i ključ SEF-a: zapečaćeni u bazi (`SecretBox`, `HOTEL_SECRET_KEY`) i nikad u reviziji, `last_error`, logu, odgovoru API-ja ni izvozu. POS čuva ime promenljive okruženja; hotel već ima obrazac sa `SecretBox`, pa koristi njega.
- Poruke 4xx i 5xx uređaja sadrže tekst uređaja (paket kopira `messages`). Čuvaju se samo u `fiscal_attempt`, vidljive samo ulogama vlasnik i menadžer, a recepcija vidi prevedenu poruku po `errorCode`.
- Slika računa i QR su podatak o gostu; isti rok čuvanja i brisanja kao drugi dokumenti (pitanje 22).
- Dostupnost uređaja: `hotel-api` radi na NAS-u i mora da dohvati L-PFR na računaru recepcije. `hotel-device-agent` ne postoji. Moguće: L-PFR direktno po LAN adresi, V-PFR (oblak), ili agent kasnije. Hosted instalacija ne može do L-PFR-a. Pitanje 13.

## 12. Licenca

- Modul je `hotel.fiscal_rs` (već u manifestu), pa ne treba menjati verziju manifesta niti Admin Panel. SEF ostaje pod `hotel.b2b`.
- Akcije (predlog, prefiks `fiscal.`): `fiscal.view`, `fiscal.issue`, `fiscal.refund`, `fiscal.retry`, `fiscal.manage` (profil, oznake). Test `manifest.spec.ts` čuva da akcije koriste samo module iz manifesta, pa se prefiks dodaje i u `docs/contracts/admin-panel.md`.
- Siguran režim (`SAFE_MODE_ALLOWED`): `fiscal.view`, `fiscal.issue` i `fiscal.retry` su dozvoljeni, jer spec §4.5 dozvoljava naplatu i fiskalizaciju otvorenih folija. `fiscal.refund` i `fiscal.manage` nisu.
- Isključen modul: nikad ne briše podatke i ne prekida otvorene boravke (spec §4.5). Već napravljeni dokumenti se dovršavaju, novi se ne prave, a pregled radi. Šta kad profil traži fiskalizaciju a modul nije uključen: odjava bi bila blokirana, što je u sukobu sa „ne prekida otvorene boravke". Danas `required_by_profile` u kodu ne sprovodi niko; to je potrebno rešiti pre puštanja (pitanje 12).
- Radnik se pokreće samo uz licencu za `fiscal.issue` za nove dokumente; dovršavanje postojećih ne zavisi od licence (zakonska obaveza).

## 13. Plan migracije sa nefiskalnih `N-` računa

- `N-`, `P-` i `F-` su nepromenljivi snimci i ostaju u bazi. Ništa se ne briše, ne preoznačava i ne prepisuje. Njihov `notice: NOT_FISCAL` ostaje tačan.
- Posle uključivanja profila `required`: `N-` računi i dalje mogu da se izdaju kao informativni izvod, ali sa jasnim natpisom da nisu fiskalni račun, a ekran folija nudi fiskalni račun. Tip `notice` se proširuje (`typeof NOT_FISCAL` je danas jedan literal).
- `fiscalNotice` („Fiskalizacija još nije uključena...") nestaje kad je `fiscal_profile` aktivan, jer se tada primenjuje blokada ili upozorenje iz §7.
- Datum uključivanja (`fiscal_profile.enabled_from`, poslovni dan) važi od početka tog dana. Uplate pre tog datuma ostaju bez fiskalnog dokumenta i ne fiskalizuju se unazad.
- Otvoreni folii pri uključivanju: boravak koji je već primio uplate bez fiskalnog dokumenta ne može da dobije konačni račun koji te uplate pokriva kao avans. Preporuka: uključivati na dan bez takvih boravaka. Kontrola pri uključivanju navodi sve folije sa uplatama bez dokumenta i ne dozvoljava uključivanje dok ih vlasnik ne potvrdi. Šta se zakonski radi sa njima: pitanje 17.
- `payment.fiscal_document_id` se ne koristi; veza je `fiscal_document_payment`. Kolona ostaje `NULL` (ukloniti je je nepotrebno).
- Migracije su samo dodavanje: nove tabele, nove kolone sa podrazumevanom vrednošću, nove vrednosti u `CHECK` ograničenjima. Otisak migracije (`content_hash`) čuva postojeće. Nova migracija se pravi za svaku promenu, nikad izmena postojeće.
- Smoke: `smoke-1b` ne sme da se pokreće sa uključenom fiskalizacijom na pravom uređaju. Mock provajder ostaje podrazumevan dok profil ne dobije `provider = pfr`.

## 14. Šta traži izmenu u Platform Kitu (zaseban zadatak)

Izmena paketa je zaseban, unazad kompatibilan zadatak sa novom verzijom, samo uz odobrenje vlasnika (pravilo iz `CLAUDE.md`). Hotel ovde ne pravi zaobilazna rešenja u svom kodu.

1. Veza avansa sa konačnim računom. POS design dokument navodi polje `advancePayment` u obliku zahteva, a paket ga nema. Paket ne zna da zatvori avans.
2. `buyerId` pri gradnji zahteva (za račun firmi). Provajder ga prosleđuje ako ga pozivalac doda, ali ga niko ne pravi. Format vrednosti: nije provereno.
3. Provera `checkInvoiceInput` zahteva zbir uplata = ukupno; način na koji konačni račun nosi avans mora da joj odgovara (§7.1).
4. Objava na Verdaccio verzije koju hotel koristi (§3.1).
5. Preslikavanje poreske grupe u oznaku ostaje kod pozivaoca (namerno); hotel ga drži u `fiscal_tax_label`.

POS ne mora da pređe na novu verziju. Svaka izmena `vectors/pfr-v1.json` je promena ugovora (SHA-256 je zakucan u oba repoa).

## 15. Šta ovaj dokument ne radi

- Ne sertifikuje se kod ni uređaj. ESIR mora da prođe proveru Poreske uprave, uz test sa pravim V-PFR ili L-PFR (spec §13.2).
- Ne piše SEF provajdera (UBL, ključ, test okruženje); samo menja način poziva i postavlja pitanja.
- Ne rešava e-Turistu, prijavu takse ni izveštaje.
- Ne uvodi `Copy` dokument u prvoj verziji. Ponovna štampa uzima sačuvani `invoice_image`; `Copy` na uređaju se dodaje kao u POS-u kad vlasnik to zatraži.
- Ne dira POS, Admin Panel ni Platform Kit.

## 16. Otvorena pitanja za vlasnika

Svako pitanje ima podrazumevano ponašanje ako vlasnik ne odgovori; ono je navedeno u zagradi. „Računovođa" znači da odgovor mora da potvrdi knjigovođa ili Poreska uprava.

1. Blokada odjave (vlasnik): odlučeno, meka. Gost se odjavi, račun ide u trajan red i izdaje se čim PFR proradi, uz upozorenje recepciji (§7.2, §5.4). Pravno potvrđuje računovođa (pitanje 23).
2. Avans na konačnom računu (računovođa, tehničko uputstvo): kako se avans iskazuje i zatvara; može li jedan konačni račun da zatvori više avansa kad zahtev nosi jedan referentni broj; da li prvo ide storno avansa; kako se vraća razlika kad je avans veći od računa; koju oznaku nosi avansna stavka. (nema podrazumevanog: bez odgovora se ne piše kod za konačni račun sa avansima)
3. Taksa na računu (računovođa, §12.7): posebna stavka sa sopstvenom oznakom ili van računa. (podrazumevano: `line`, ako računovođa potvrdi da je dozvoljeno)
4. Iznosi takse (vlasnik): odluka opštine, kategorije gostiju, izuzeća (uzrast dece), paušal. (nema podrazumevanog; bez toga taksa se ne knjiži)
5. PDV (računovođa): stopa za smeštaj, stopa za usluge i doručak/pansion kad je cena jedna; da li je objekat u PDV sistemu; oznake sa uređaja za svaku stopu i za „bez PDV-a". (nema podrazumevanog; stopa bez oznake znači da se račun ne izdaje)
6. Fizičko lice u domaćoj radinosti (računovođa, §12.7): nije obveznik fiskalizacije? Šta se izdaje gostu? (podrazumevano: `disabled` i nefiskalni račun kao danas)
7. Firma plaća gotovinom ili karticom (računovođa): fiskalni račun sa PIB-om kupca (format `buyerId`) ili samo faktura? (podrazumevano: fiskalni račun bez kupca)
8. Firma plaća virmanom (računovođa): potvrditi da fiskalni račun ne ide; avans firmi ide kao avansna faktura preko SEF-a ili fiskalni avans. (podrazumevano: samo `F-` i SEF)
9. Rok posle kvara uređaja (računovođa): koliko sme da prođe između naplate i računa, i šta propis dozvoljava dok uređaj ne radi. (podrazumevano: radni rok iz §5.3, bez pravne tvrdnje)
10. IPS QR i prenos fizičkog lica (računovođa): tip plaćanja (`WireTransfer` ili `Other`) i trenutak izdavanja. (podrazumevano: `WireTransfer`, izdavanje pri evidentiranju uplate)
11. Depozit i zadržani deo (računovođa): da li je vraćen depozit promet; kako se fiskalno tretira zadržana naknada pri otkazu ili no-show. (podrazumevano: depozit se ne fiskalizuje dok nije zadržan)
12. Licenca: profil `required` bez uključenog modula `hotel.fiscal_rs` ne blokira odjavu (meka blokada), ali upozorava. Danas to niko ne sprovodi. (podrazumevano: upozorenje; da li treba da blokira i novu naplatu, odlučuje vlasnik)
13. Uređaj (vlasnik): L-PFR na računaru recepcije (po LAN-u) ili V-PFR (oblak) prvi; ko ima uređaj i ključ; gde je ESIR u postupku provere Poreske uprave; da li je test okruženje dostupno; koliko dugo uređaj pamti `RequestId`. (podrazumevano: mock provajder do pravog uređaja)
14. POS račun na sobu (vlasnik): ko fiskalizuje račun restorana koji se knjiži na sobu, POS pri naplati ili hotel na konačnom računu? `docs/contracts/pos-link.md` o tome ćuti. (podrazumevano: POS ne izdaje fiskalni račun za račun na sobu, hotel ga uključuje; izmena na strani POS-a je njegov zadatak)
15. Povraćaj novca (računovođa): sme li povraćaj na drugi način plaćanja od originalnog (kartica u gotovinu). (podrazumevano: isti način kao original)
16. Zatvaranje dana: odgovoreno u §5.4. Dokument koji nije `succeeded` zaustavlja zatvaranje poslovnog dana (ručno i automatsko), a izlaz je novi dokument ili `fiscal.resolve` (vlasnik, razlog, revizija).
17. Uključivanje (vlasnik, računovođa): datum početka i postupak za boravke koji su već primili uplate bez fiskalnog dokumenta. (podrazumevano: uključivanje samo na dan bez takvih boravaka)
18. Platform Kit (vlasnik): odobrenje za novu verziju `fiscal-rs` (§14), objavu na Verdaccio i ručnu izmenu `pnpm-lock.yaml`. Da li POS prelazi ili ostaje. (podrazumevano: ništa se ne radi dok ne odobrite)
19. SEF (vlasnik): API ključ i test okruženje; preslikavanje u UBL; storno i knjižno odobrenje; da li SEF prima sopstveni identifikator zahteva i kako odgovara na ponovljeno slanje. (podrazumevano: provajder ostaje `Noop`)
20. Jedna faktura po (folio, firma) (vlasnik): dovoljno? Treba li podela jednog folija na dve firme ili na firmu i gosta. (podrazumevano: jedna živa faktura, bez podele)
21. Ime gosta na fiskalnom računu (računovođa): PFR zahtev ga ne nosi. Ide li ime i adresa u nefiskalni prilog (`N-`)? (podrazumevano: da, uz natpis)
22. Čuvanje (računovođa): zakonski rok čuvanja slike računa, QR-a i pokušaja. (podrazumevano: bez brisanja)
23. Fiskalni račun u trenutku naplate (računovođa, pravno osetljivo, nije provereno sa računovođom). Tekst koji se može preneti: „Hotelski softver naplatu evidentira odmah, a fiskalni račun šalje uređaju (PFR) odmah posle toga. Ako uređaj ne radi, račun ostaje u trajnom redu i izdaje se automatski čim uređaj proradi, a gost je u međuvremenu možda već otišao. Da li je to dozvoljeno? Koliko dugo sme da prođe između naplate i računa, i šta treba uraditi (i evidentirati) ako se račun ne može izdati u tom roku? Sme li se poslovni dan zatvoriti dok postoji neizdat račun, i kako se rešava račun koji je uređaj izdao a softver nije dobio odgovor? Šta gost dobija na ruke dok račun čeka?" (podrazumevano: meka blokada iz §7.2, bez pravne tvrdnje; poslovni dan se ne zatvara dok postoji neizdat račun)

## 17. Procena rada (radni dani jednog programera, grubo)

Procena ne uključuje sertifikaciju, vreme čekanja na ministarstvo, Poresku upravu i SEF, ni rad u `platform-kit` i POS repou. Broji se tek kad pitanja 2, 3 i 5 dobiju odgovor; do tada je raspon širok. Posle odluke o mekoj blokadi: odjava ostaje jedna transakcija, pa razdvajanje odjave i stanje `settling` otpadaju (red „Konačni račun" 5 → 3, uključujući blokadu zatvaranja dana). Ta ušteda od 2 dana se troši na traku „Račun čeka" i akciju `fiscal.resolve` (+1 u ekranima) i na testove restarta i dvostrukog poziva (+1). Zbir se ne menja.

| Posao | Dani |
|---|---|
| Šema, migracije, okidač, indeksi, testovi šeme | 3 |
| `FiscalService` i `FiscalDispatcher` (zakup, dvofazni upis, sinhroni pokušaj, mock i `pfr` provajder, preslikavanje oznaka) | 5 |
| Avans: ugrađivanje u `pay`, `payFromHub`, `voidPayment`, `refund` | 3 |
| Konačni račun u jednoj transakciji odjave i blokada zatvaranja poslovnog dana (ručno i automatsko) | 3 |
| Storno i ponovno otvaranje folija | 4 |
| Boravišna taksa (tabela stopa, obračun u noćnom auditu, podešavanja, ekran) | 4 |
| SEF: radnik van transakcije, nova stanja, preslikavanje u UBL (bez kontakta sa pravim SEF-om) | 5 do 8 |
| Ekrani (folio, traka „Račun čeka", red dokumenata, `fiscal.resolve`, ručno nastavljanje, štampa slike računa, profil i oznake) | 7 |
| Testovi (vektori `pfr-v1.json` kroz hotel, e2e sa mock provajderom, izolacija po objektu, restart i padovi procesa, dvostruki poziv, konkurentan storno) | 6 |
| Licenca, siguran režim, ugovor u `docs/contracts/`, izmene uputstva u `CLAUDE.md` | 1 |
| Zbir | oko 41 do 44 (isto kao pre odluke; vidi napomenu iznad) |

Pravi uređaj i sertifikacija su spoljna zavisnost bez procene. Do pravog uređaja radi samo mock, i njegov račun (`MOCK-...`) ne sme da stigne do gosta (paket).
