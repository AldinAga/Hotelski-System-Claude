# e-Turista: podaci gosta i status prijave po gostu

Ugovor važi za `apps/hotel-api`. Spec: `docs/specs/2026-10-10-hotel-system-design.md` §5.4, §7, §9, §13.1. Plan:
`docs/superpowers/plans/2026-12-23-recepcija-gap.md`, Task 8 (polja i statusi), Task 9 (lista za ručni unos, izvoz,
označavanje i hook pri prijavi i odjavi, odeljak „Lista, izvoz i označavanje") i Task 10 (ekrani, još nije urađen).

## Polja gosta (migracija `0039_eturista_guest_fields.sql`)

Sva polja su opciona u bazi. Koja su obavezna za prijavu računaće servis liste (Task 9), jer konačan spisak zavisi od
dokumentacije ministarstva.

| API (`PATCH /guests/:id`) | Kolona | Pravilo |
|---|---|---|
| `sex` | `sex` | `M`, `F` ili `X` |
| `birthDate` | `birth_date` | `YYYY-MM-DD`, postojeći datum od 1900-01-01 do današnjeg dana po satu aplikacije |
| `citizenship` | `citizenship` | dva velika slova (oblik ISO 3166-1 alpha-2); ne proverava se spisak država |
| `documentType` | `document_type` | `jmbg`, `id_card`, `passport` ili `other` |
| `documentNumber` (samo ulaz) | `document_number_enc`, `document_last4` | 1–50 znakova (kodnih tačaka, kao `length()` u Postgresu), bez kontrolnih znakova |
| `address` | `address` | do 300 znakova, bez kontrolnih znakova |

`null` (ili prazan tekst) briše polje. Loša vrednost je 422 `validation_failed` sa imenom polja u `details.field`;
poruka i detalji nikad ne nose vrednost.

Polja se čitaju samo na `PATCH /guests/:id`. `POST /guests`, novi gost na boravku (`POST /stays/:id/guests`) i nosilac
rezervacije (`POST /reservations`) ih ne čitaju: šalju se posle, izmenom gosta.

Odgovor sa gostom (sesija) nosi `sex`, `birthDate`, `citizenship`, `documentType`, `address`, `documentNumberSet`
(da li je broj upisan) i `documentNumberLast4`. Pun broj dokumenta API ne vraća nijednom rutom ovog zadatka; izvoz za
e-Turistu (Task 9) je jedino mesto gde će izaći.

## Broj dokumenta

- U bazi je samo zapečaćen (`SecretBox`, AES-256-GCM pod `HOTEL_SECRET_KEY`), u koloni `document_number_enc`.
  Server bez ključa odbija upis broja sa 503 `licensing_not_configured` i ništa ne menja.
- `document_last4` su poslednja 4 znaka, i to samo za broj od bar 8 znakova; kraći broj nema prikaz (4 znaka bi
  otkrila veći deo broja). Znak je kodna tačka (Unicode), ne UTF-16 jedinica, isto kao `length()` u CHECK-u, pa ni
  emoji na kraju broja ne preseca par. CHECK u bazi ne dozvoljava `document_last4` bez zapečaćenog broja.
- Nov broj se uvek računa kao izmena (stari se ne otvara radi poređenja).

## Status po gostu (`stay_guest`)

| Kolona | Vrednosti | Podrazumevano |
|---|---|---|
| `eturista_status` (prijava) | `pending`, `sent`, `failed`, `not_required` | `pending` za nove redove |
| `eturista_out_status` (odjava) | iste | `not_required` |
| `eturista_checkin_ref`, `eturista_checkout_ref` | referenca iz portala | prazno |
| `eturista_note` | razlog (obavezan za `not_required` kad ga recepcija postavi, Task 9) | prazno |

Postojeći redovi iz vremena pre `0039` dobijaju `not_required` za oba statusa: ti boravci nikad nisu prijavljivani
kroz sistem. Svaki red napravljen posle migracije počinje kao `pending` (podrazumevana vrednost kolone). Šta ga dalje
pomera opisuje odeljak ispod. Dva statusa umesto jednog iz spec-a §5.4 su odluka R8 plana.

## Lista, izvoz i označavanje (Task 9)

Odluke vlasnika od 27.12.2026: E1, samo izvoz liste za ručni unos (`ExportProvider`); nema `WebServiceProvider`-a ni
slanja ka portalu. E2, polja gosta su opciona: lista ih prijavljuje kao `missingFields`, ali ne blokiraju prijavu ni
odjavu. E6, neuspela prijava se ponavlja ručno (`failed`, pa ponovno označavanje), izvoz je rezerva; hook nikad ne
blokira prijavu ni odjavu (R7).

`stayGuestId` je `<stayId>.<guestId>`: `stay_guest` nema svoj id (primarni ključ `stay_id, guest_id`). Bilo šta drugo,
ili gost tuđeg objekta, je 404 `stay_guest_not_found`.

### Hook pri prijavi i odjavi

- Prijava boravka (`POST /stays/:id/check-in`) i gost dodat na boravak u kući (`POST /stays/:id/guests`): sa modulom
  `hotel.eturista` (`isModuleEnabled`) neodređen red (`pending`, ili `not_required` bez napomene, zapisan pre `0039` ili
  dok modula nije bilo) postaje `pending`, a kad jedinicu boravka prijavljuje vlasnik (`unit.registration_party =
  'owner'`) postaje `not_required` sa razlogom „Prijavu radi vlasnik". Red koji je recepcija već odredila (`sent`,
  `failed`, `not_required` sa napomenom) ostaje. Bez modula `pending` postaje `not_required`, pa se lista i brojač ne
  pune gostima koje hotel kroz sistem ne prijavljuje. Kod dodatog gosta menja se samo njegov red.
- Odjava (`POST /stays/:id/check-out`): gost čija je prijava `sent` dobija odjavu `pending` ako je njeno stanje
  `not_required`. Obaveza nastaje i u sigurnom režimu, pri suspenziji pretplate i posle opoziva instalacije. Hook prvo zaključa
  redove gostiju boravka (`FOR UPDATE`), a označavanje čita boravak tek posle zaključavanja svog reda: prijava označena
  `sent` u istom trenutku kad se gost odjavljuje uvek otvara odjavu (ili je hook vidi kao `sent`, ili označavanje čeka
  kraj odjave i vidi boravak kao odjavljen).
- Gost čija je prijava `sent` ne može se ukloniti sa boravka (`DELETE /stays/:id/guests/:guestId`): 409
  `guest_reported_eturista`, jer bi brisanje reda izgubilo prijavu (odluka vlasnika Q4).
- Premeštanje gosta u kući (`POST /stays/:id/move-unit`) između jedinica različitih obveznika: prijave koje nisu `sent`
  prate novu jedinicu. U vlasnikovu jedinicu postaju `not_required` sa razlogom „Prijavu radi vlasnik"; u hotelsku
  jedinicu prijava koja je bila `not_required` samo zbog vlasnika postaje `pending` (bez napomene), a ona sa razlogom
  recepcije ostaje. Premeštanje između jedinica istog obveznika ništa ne menja.
- Svaki hook je jedan `UPDATE` u transakciji prijave, odjave ili premeštanja, bez dešifrovanja i provere podataka
  gosta; te radnje zbog njega nikad ne padaju.

### Status na gostima boravka

Gosti boravka u odgovorima (`GET /reservations/:id` → `stays[].guests[]` i odgovori `POST /stays/:id/guests`,
`DELETE /stays/:id/guests/:guestId`, `POST /stays/:id/guests/:guestId/primary`) nose `eturistaStatus` i
`eturistaOutStatus` (`pending`, `sent`, `failed`, `not_required`) samo kad licenca nosi `hotel.eturista`
(`licenceIncludes`, pa i u sigurnom režimu); bez modula polja izostaju. Nikad referencu, napomenu ni vrednost polja gosta.

### Obveznik prijave po jedinici (migracija `0041`)

`unit.registration_party`: `operator` (podrazumevano, i sve postojeće jedinice; hotel prijavljuje kroz sistem) ili
`owner` (vlasnik jedinice prijavljuje sam). Polje `registrationParty` na `GET /units`, `POST /units` i `PATCH /units/:id`
(owner, manager); druga vrednost, i `null`, je 422 `validation_failed` (`details.field = registrationParty`). Ključ za
automatizaciju ga ne sme poslati (403 `api_key_field_closed`). Promena važi za sledeće prijave; već postavljeni statusi
gostiju se ne menjaju (osim pri premeštanju, gore). Ekran je Task 10.

### Rute

| Ruta | Akcija (`hotel.eturista`) | Sigurni režim |
|---|---|---|
| `GET /eturista/queue?day&kind` | `eturista.view` | radi |
| `GET /eturista/export?day&kind` | `eturista.export` | radi |
| `POST /eturista/check-in/:stayGuestId` | `eturista.check_in` | 403 `safe_mode_blocked` |
| `POST /eturista/check-out/:stayGuestId` | `eturista.check_out` | radi |

Pod suspendovanom ili otkazanom pretplatom i opozvanom instalacijom (`SUSPENDED_STILL_ALLOWED`, odluke vlasnika od
28.12.2026; u `hard_lock` su i one zatvorene, kao odjava gosta):
- `eturista.check_out` radi za boravke odjavljene na otvoren poslovni dan (Q3). Za ostale vraća 404
  `stay_guest_not_found`.
- `eturista.view` (lista) za `check_in` vraća praznu listu. Za `check_out` vraća samo boravke u statusu
  `checked_out` koji su odjavljeni na otvoren poslovni dan. Polja `note` i `reference` su `null`.
- Izvoz (`eturista.export`) i prijava (`eturista.check_in`) su 403 `licence_suspended` (`licence_revoked`).

Izvoz odgovara sa `Cache-Control: no-store` i `Pragma: no-cache`.

Uloge owner, manager i receptionist (i za izvoz, odluka Q5); housekeeping 403 `forbidden_role`. Bez modula u licenci 403
`module_not_licensed` (`details.module = hotel.eturista`). Ključ za automatizaciju (MCP) je odbijen na sve četiri
(`@RejectApiKey`, 403 `api_key_rejected`), jer izvoz nosi podatke gosta i broj dokumenta.

`day` je `YYYY-MM-DD` (podrazumevano otvoren poslovni dan, inače današnji datum objekta), `kind` je `check_in`
(podrazumevano) ili `check_out`; loša vrednost je 422 `validation_failed`. Lista vraća redove čiji je događaj (poslovni
dan prijave ili odjave boravka) baš taj dan, u bilo kom statusu, i starije redove koji su još `pending` ili `failed`.
Svaki red: `stayGuestId`, `stayId`, `reservationNumber`, `guestName`, `unitName`, `eturistaObjectId`, `kind`, `status`,
`arrival`, `departure`, `missingFields` (imena praznih polja: `sex`, `birthDate`, `citizenship`, `documentType`,
`documentNumber`, `address`), `reference`, `note`. Lista nikad ne nosi vrednost polja gosta.

Izvoz vraća iste redove sa `fields` (vrednosti polja, broj dokumenta otvoren ključem servera), grupisane po
`unit.eturista_object_id` (`objects: [{ eturistaObjectId, rows }]`, jedinice bez šifre u grupi `null`, na kraju).
Server bez `HOTEL_SECRET_KEY` odgovara 503 `licensing_not_configured` kad treba otvoriti broj. Izvoz se audituje kao
`eturista.export` sa danom, vrstom i brojem redova, bez ijednog podatka gosta. Lista se ne audituje.

### Označavanje

Telo: `{ status: 'pending' | 'sent' | 'failed' | 'not_required', reference?, note? }` (`reference` do 100, `note` do 500
znakova; `null` briše, izostavljeno ostaje). Referenca ide u `eturista_checkin_ref` ili `eturista_checkout_ref`, napomena
u zajedničku `eturista_note`.

- `sent` je konačan: svaki dalji upis te vrste je 409 `eturista_status_final`.
- Prijava se označava `sent` posle prijave gosta u objekat (boravak `in_house` ili `checked_out`), inače 409
  `eturista_guest_not_checked_in`.
- Odjava se označava tek kad je prijava `sent` ili `not_required`, inače 409 `eturista_not_reported`.
- Odjava se ne označava `sent` dok boravak nije `checked_out` (gost je još u kući ili tek treba da stigne, `in_house`
  i `expected`): 409 `eturista_guest_in_house`.
- Pod suspenzijom, otkazom pretplate ili opozivom instalacije odgovor na označavanje (`check-out`) ne nosi `note` ni
  `reference` (oba `null`), kao ni lista; upis se i dalje čuva.
- `not_required` traži napomenu u istom zahtevu (stara napomena se ne računa), inače 422 `validation_failed`
  (`details.field = note`), pre bilo kakvog čitanja ili upisa.
- `failed` se može označiti ponovo bilo kojim statusom (ponavljanje, E6).
- Prijava označena `sent` posle odjave gosta otvara i odjavu (`pending`), kao što bi to uradio hook odjave.
- Zaključava se samo red `stay_guest` (`FOR UPDATE`), ne rezervacija; `reservation.version` se ne menja. Audit
  `eturista.mark` (entitet `stay`) nosi gosta, vrstu i status pre i posle, bez reference i napomene.

### Poslovni dan

`GET /business-day` → `pending.eturistaUnsent`: broj prijava i odjava u statusu `pending` ili `failed` za boravke
prijavljene (odnosno odjavljene) do tog dana, prijava i odjava se broje posebno. Polje postoji samo kad licenca nosi
`hotel.eturista` (`licenceIncludes`, vidi se i u sigurnom režimu). Zatvaranje dana se zbog njega ne odbija.

### Kodovi grešaka

| Kod | Status | Poruka u recepciji |
|---|---|---|
| `stay_guest_not_found` | 404 | Gost nije na tom boravku. Osvežite listu. |
| `eturista_guest_in_house` | 409 | Gost još nije odjavljen. Odjavu na e-Turisti unesite posle odjave gosta. |
| `guest_reported_eturista` | 409 | Gost je već prijavljen na e-Turistu, pa se ne može ukloniti sa boravka. |
| `eturista_status_final` | 409 | Ova prijava je već uneta na e-Turistu i više se ne menja. |
| `eturista_not_reported` | 409 | Odjava se beleži tek kad je prijava gosta uneta na e-Turistu (ili nije obavezna). |
| `validation_failed` | 422 | postojeća poruka sa imenom polja (`day`, `kind`, `status`, `reference`, `note`) |
| `licensing_not_configured` | 503 | postojeća poruka (izvoz bez ključa servera) |

## Privatnost

- Vrednosti polja gosta za e-Turistu nikad ne idu u log, u `audit_log` (ni `before`, ni `after`, ni `meta`) ni u
  poruku greške. Audit `guest.update` nosi ime i prezime gosta i spisak **imena** promenjenih polja (`fields`), bez
  vrednosti. Test to proverava i za zapečaćen broj.
- Ključ za automatizaciju (MCP): ne sme da pošalje nijedno od ovih polja ni sa `null` (403 `api_key_field_closed`) i
  nikad ih ne dobija u odgovoru (`GET /guests`, `GET /reservations/:id`, odgovor na `PATCH /guests/:id`). Detalji:
  `docs/contracts/mcp-keys.md`.
- Licenca: `PATCH /guests/:id` ostaje `hotel.core` `guest.manage` (uloge owner, manager, receptionist), blokiran u
  sigurnom režimu. Housekeeping ne vidi goste.
- Izolacija: gost se traži i menja samo sa `property_id` iz `PropertyContext`; tuđ gost je 404 `guest_not_found`.

## Pitanja za vlasnika

1. Dokumentacija web servisa e-Turiste i test nalog od ministarstva: bez njih nema `WebServiceProvider` (§13.1), već
   samo lista za ručni unos (odluka E1).
2. Potvrda konačnog spiska obaveznih polja i dozvoljenih vrednosti (pol, vrste dokumenta, državljanstvo) po toj
   dokumentaciji, posebno za domaće i strane goste. Do tada `missingFields` broji svih šest polja za svakog gosta i
   ništa ne blokira (E2, potvrđeno Q2). Dopuna je nova migracija.
3. Rok čuvanja broja dokumenta (§9: „rok čuvanja podesiv“). Brisanje po roku nije urađeno.
