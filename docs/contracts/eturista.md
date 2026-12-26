# e-Turista: podaci gosta i status prijave po gostu

Ugovor važi za `apps/hotel-api`. Spec: `docs/specs/2026-10-10-hotel-system-design.md` §5.4, §7, §9, §13.1. Plan:
`docs/superpowers/plans/2026-12-23-recepcija-gap.md`, Task 8 (ovaj dokument), Task 9 (lista za ručni unos, izvoz i
hook pri prijavi i odjavi) i Task 10 (ekrani). Task 9 i 10 još nisu urađeni.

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
kroz sistem. Svaki red napravljen posle migracije počinje kao `pending`, dok ga recepcija ne označi (Task 9). Dva
statusa umesto jednog iz spec-a §5.4 su odluka R8 plana.

Task 8 ne menja status nijednom rutom: nema novih ruta. Označavanje, lista, izvoz i hook pri prijavi i odjavi su
Task 9.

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

## Pitanja za vlasnika (ne blokiraju Task 8)

1. Dokumentacija web servisa e-Turiste i test nalog od ministarstva: bez njih nema `WebServiceProvider` (§13.1), već
   samo lista za ručni unos (Task 9).
2. Potvrda konačnog spiska obaveznih polja i dozvoljenih vrednosti (pol, vrste dokumenta, državljanstvo) po toj
   dokumentaciji. Dopuna je nova migracija.
3. Koji gosti ne podležu prijavi (npr. domaći gost u domaćoj radinosti) i ko je obveznik po jedinici (vlasnik ili
   operater, §5.2)? Kolona obveznika na `unit` ne postoji. Do odgovora svaki novi gost na boravku je `pending`, a
   recepcija ga stavlja na `not_required` uz razlog.
4. Rok čuvanja broja dokumenta (§9: „rok čuvanja podesiv“). Brisanje po roku nije urađeno.
