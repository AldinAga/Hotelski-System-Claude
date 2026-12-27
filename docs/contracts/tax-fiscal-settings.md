# Ugovor: boravišna taksa i fiskalni račun po objektu

Vlasnik je 27.12.2026. odlučio dve stvari. Po odluci E4, sva podešavanja boravišne takse su po objektu i
menjaju se kad god vlasnik želi, a već izdati računi i dokumenti ostaju kakvi su izdati i nikad se ne
preračunavaju. Po odluci E5, fiskalni račun je u domaćoj radinosti opcion; prekidač je po objektu i menja ga
vlasnik.

Migracija `0040_tourist_tax_fiscal_optional.sql`. Nova ruta ne postoji: oba podešavanja idu kroz postojeće rute.

## Boravišna taksa: `GET` i `PUT /settings/business`

Ruta je ista kao za zatvaranje dana i PDV (`hotel.folio`, uloge vlasnik i menadžer, `PUT` nije dozvoljen
automatizacionom ključu, u sigurnom režimu `PUT` je 403 `safe_mode_blocked`). Odgovor dobija tri polja:

| Polje | Vrednosti | Podrazumevano |
|---|---|---|
| `touristTaxMode` | `none` (bez takse), `per_guest_night` (po gostu i noći), `flat_per_stay` (paušalno po boravku) | `none` |
| `touristTaxAmountMinor` | ceo broj od 1 do 100000000 (para), ili `null` | `null` |
| `touristTaxOnReceipt` | `line` (posebna stavka na računu), `excluded` (van računa) | `line` |

- `PUT` je delimičan kao i ranije: polje koje nije poslato ostaje kakvo je.
- Svaka loša vrednost daje 422 `validation_failed` sa `details.field`.
- Način različit od `none` traži iznos. Provera ide nad spojenim stanjem, posle primene `PUT`-a: 422 sa poljem
  `touristTaxAmountMinor`. Primer je slanje samo načina bez sačuvanog iznosa, ili `touristTaxAmountMinor: null`
  dok je način postavljen.
- Baza drži isto pravilo (`property_settings_tourist_tax_amount_set`).
- Svaka izmena upisuje red `settings.update` u audit sa celim podešavanjima pre i posle. Lični podaci nisu u
  njima.
- Iznos dolazi iz odluke opštine i upisuje ga vlasnik. U kodu i u testovima nema pravih iznosa.

Danas podešavanje ne menja knjiženje. Taksa se još ne knjiži: noćni audit knjiži samo smeštaj, a red `tourist_tax`
na foliju nastaje samo ručno. Prikaz `excluded` još ne pomera i ne skriva nijednu stavku.

Svaki dokument folija (`N-`, `P-`, `F-`) izdat dok način nije `none` nosi u `content` kopiju podešavanja:

```json
"touristTax": { "mode": "per_guest_night", "amountMinor": 12345, "onReceipt": "line" }
```

Dok je način `none`, polja nema. Kopija se upisuje pri izdavanju i ne menja se: `folio_document` je samo za
dodavanje (okidač iz `0012`). Kasnija izmena podešavanja važi samo za dokumente izdate posle nje.

## Fiskalni račun: `PUT /legal-profile`

`fiscalComplianceMode` dobija četvrtu vrednost:

| Vrednost | Značenje | `fiscalNotice` |
|---|---|---|
| `required` | fiskalni račun za svako plaćanje | `not_available_yet` dok fiskalizacija nije uključena |
| `optional` | fiskalni račun po izboru (domaća radinost) | `null` |
| `invoice_only` | samo fakture, bez fiskalnog računa | `null` |
| `disabled` | nije obveznik fiskalizacije | `null` |

- Dok hotel nema fiskalni provajder (`@platform/fiscal-rs` još nije u hotelu), `optional` se ponaša kao
  `disabled`. Nema obaveštenja i nema poziva ka fiskalnom servisu.
- Podrazumevano za fizičko lice ostaje `disabled`. Postojeći redovi se ne menjaju.
- Spec naplate (`docs/specs/2026-12-23-hotel-naplata-fiskal.md` §3) kaže da hotel ne koristi `optional`. Ova
  odluka vlasnika to menja. Kad provajder stigne, `optional` se preslikava u paketov `optional`.
- Audit `legal_profile.update` je isti kao ranije: JMBG ide samo maskiran.

## Ekrani

- `/podesavanja/poslovanje`, deo „Boravišna taksa“: način obračuna, iznos u dinarima i prikaz na računu.
- `/podesavanja/pravni-profil`, polje „Način fiskalizacije“: nova opcija „Fiskalni račun po izboru
  (domaća radinost)“.
