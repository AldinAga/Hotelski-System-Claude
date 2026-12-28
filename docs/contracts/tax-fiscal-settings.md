# Ugovor: boravišna taksa i fiskalni račun po objektu

Vlasnik je 27.12.2026. odlučio sledeće:

- Sva podešavanja boravišne takse su po objektu i menjaju se kad god vlasnik želi (E4). Već izdati računi i
  dokumenti ostaju kakvi su izdati i nikad se ne preračunavaju.
- Taksu recepcija upisuje ručno na račun gosta. Program je ne knjiži sam.
- Taksu plaćaju odrasli.
- „Van računa“ na nefiskalnom računu znači da taksa stoji odvojeno, ispod ukupnog iznosa.
- Fiskalni račun je u domaćoj radinosti opcion (E5). Prekidač je po objektu i menja ga vlasnik.
- Da li račun ide fiskalno, bira recepcija, posebno za svaki račun.

Migracija je `0040_tourist_tax_fiscal_optional.sql`. Nova ruta ne postoji: sve ide kroz postojeće rute.

## Boravišna taksa

### Podešavanja: `GET` i `PUT /settings/business`

Ruta je ista kao za zatvaranje dana i PDV:

- modul `hotel.folio`, uloge vlasnik i menadžer;
- `PUT` nije dozvoljen automatizacionom ključu;
- u sigurnom režimu `PUT` je 403 `safe_mode_blocked`.

Odgovor ima tri nova polja:

| Polje | Vrednosti | Podrazumevano |
|---|---|---|
| `touristTaxMode` | `none` (bez takse), `per_guest_night` (po gostu i noći), `flat_per_stay` (paušalno po boravku) | `none` |
| `touristTaxAmountMinor` | ceo broj od 1 do 100000000 (para), ili `null` | `null` |
| `touristTaxOnReceipt` | `line` (posebna stavka na računu), `excluded` (van računa, odvojeno ispod ukupnog) | `line` |

Pravila za `PUT`:

- Delimičan je kao i ranije: polje koje nije poslato ostaje kakvo je.
- Svaka loša vrednost daje 422 `validation_failed` sa `details.field`.
- Način različit od `none` traži iznos. Proverava se stanje posle primene `PUT`-a, pa i slanje samo načina bez
  sačuvanog iznosa daje 422 sa poljem `touristTaxAmountMinor`. Isto važi za `touristTaxAmountMinor: null` dok je
  način postavljen.
- Baza drži isto pravilo (`property_settings_tourist_tax_amount_set`).
- Svaka izmena upisuje red `settings.update` u audit sa celim podešavanjima pre i posle. U njima nema ličnih
  podataka.
- Iznos dolazi iz odluke opštine i upisuje ga vlasnik. U kodu i u testovima nema pravih iznosa.

Način i iznos su podatak za recepciju (koliko da upiše), a ne pravilo po kom program knjiži.

### Ručno zaduženje: `POST /stays/:id/folio/charges`

`kind` sada prima i `tourist_tax`, pored `service` i `fee`. Zaduženje takse nema PDV. Ako uz `tourist_tax`
stigne `vatRateBp`, odgovor je 422 sa poljem `vatRateBp`. Ostalo je isto kao za svako ručno zaduženje:

- ključ idempotentnosti;
- boravak mora biti očekivan ili prijavljen;
- ispravka ide preko `POST /folio-lines/:id/reverse`.

Na ekranu folija, u prozoru „Dodaj zaduženje“, postoji vrsta „Boravišna taksa“. Za nju nema polja za PDV stopu,
a opis se sam popuni sa „Boravišna taksa“.

### Na dokumentu

Stavka takse (vrsta `tourist_tax`) i njena ispravka nikad ne ulaze u PDV rekapitulaciju. Obveznik PDV-a zato
zadržava rekapitulaciju i kad na foliju postoji taksa.

Kod `touristTaxOnReceipt = excluded`, nefiskalni račun (`N-`, `kind = receipt`) iznosi taksu iz `lines` i iz
`totalMinor` u posebno polje:

```json
"touristTaxBelow": { "lines": [ { "description": "Boravišna taksa", "amountMinor": 12345, "night": null, "vatRateBp": null, "expected": false } ], "totalMinor": 12345 }
```

- `dueMinor` je `totalMinor + touristTaxBelow.totalMinor − paidMinor`: gost duguje i taksu.
- Ekran dokumenta prikazuje red „Boravišna taksa (van računa)“ odmah ispod „Ukupno“.
- Polje postoji samo kad na foliju ima stavki takse.
- Predračun (`P-`) i faktura firmi (`F-`) se ne dele: kod njih taksa ostaje među stavkama.

Kod `line` taksa je obična stavka računa.

Svaki dokument folija izdat dok način nije `none` nosi u `content` kopiju podešavanja:

```json
"touristTax": { "mode": "per_guest_night", "amountMinor": 12345, "onReceipt": "line" }
```

Dok je način `none`, ovog polja nema. I `touristTax` i `touristTaxBelow` se upisuju pri izdavanju i posle se ne
menjaju: `folio_document` je samo za dodavanje (okidač iz `0012`). Kasnija izmena podešavanja važi samo za
dokumente izdate posle nje.

### Sledeći korak (nije urađeno)

Za sada taksu plaćaju samo odrasli i to niko ne proverava: recepcija upisuje iznos. Podešavanje po objektu za
dobne granice i izuzetke (deca do određenog uzrasta, popust, oslobođeni) vredi tek kad program bude sam
računao taksu, pa se pravi zajedno sa tim. Predlog modela je u spec naplate, §9 (`tourist_tax_rate` po
kategoriji gosta).

## Fiskalni račun: `PUT /legal-profile`

`fiscalComplianceMode` dobija četvrtu vrednost:

| Vrednost | Značenje | `fiscalNotice` |
|---|---|---|
| `required` | fiskalni račun za svako plaćanje | `not_available_yet` dok fiskalizacija nije uključena |
| `optional` | fiskalni račun po izboru (samo fizičko lice, domaća radinost) | `null` |
| `invoice_only` | samo fakture, bez fiskalnog računa | `null` |
| `disabled` | nije obveznik fiskalizacije | `null` |

- `optional` važi samo za fizičko lice. Za pravno lice i preduzetnika `PUT` sa `optional` daje 422 sa poljem
  `fiscalComplianceMode`, i pri pravljenju profila i kasnije.
- Vrsta lica se na ovoj ruti ne menja (422 `kind`). Menja je samo ponovljen korak vlasnika u prvom podešavanju,
  a on uvek postavlja režim prema novoj vrsti. Zato `optional` fizičkog lica ne ostaje na firmi.
- Novo fizičko lice počinje sa `optional`, i kroz prvo podešavanje i kroz prvi `PUT /legal-profile`.
  Postojeći profili zadržavaju svoj režim, bez migracije. Profili iz `0011` imaju `disabled`.
- Ko bira: kad hotel dobije fiskalni uređaj, recepcija za svaki račun bira da li ide fiskalno. Do tada
  (`@platform/fiscal-rs` još nije u hotelu) `optional` se ponaša kao `disabled`: nema obaveštenja i nema poziva
  ka fiskalnom servisu.
- Spec naplate (`docs/specs/2026-12-23-hotel-naplata-fiskal.md` §3) kaže da hotel ne koristi `optional`. Odluka
  vlasnika to menja. Kad provajder stigne, `optional` se preslikava u paketov `optional`, uz izbor recepcije
  po računu.
- Audit `legal_profile.update` je isti kao ranije: JMBG ide samo maskiran.

## Ekrani

- `/podesavanja/poslovanje`, deo „Boravišna taksa“: rečenica da taksu plaćaju odrasli i da je recepcija upisuje
  ručno, zatim način obračuna, iznos u dinarima i prikaz na računu.
- `/podesavanja/pravni-profil`, polje „Način fiskalizacije“: opcija „Fiskalni račun po izboru (domaća radinost)“
  vidi se samo za fizičko lice.
- Folio, „Dodaj zaduženje“: vrsta „Boravišna taksa“, bez PDV-a.
- Dokument `N-`: red „Boravišna taksa (van računa)“ ispod „Ukupno“, kad je prikaz `excluded`.
