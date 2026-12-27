# Ugovor: predračun i test režim (obuka)

Pravilo vlasnika od 28.12.2026, usklađeno sa ugovorom fiskala (chat 5, `@platform/fiscal-rs`). Hotel nema gateway:
naplata je `POST /stays/:id/folio/payments`, dokumenti su `POST /stays/:id/folio/documents`. Migracija je
`0043_training_mode.sql`.

## Predračun (`P-`)

Predračun je postojao i pre ovog ugovora (faza 1b, `kind: "proforma"`). Ovaj ugovor ga ne menja, samo dopisuje polja
u snimak.

- Izdaje ga recepcija, menadžer ili vlasnik, za otvoren i za zatvoren folio. Dugme „Predračun" je na foliju.
- Ne naplaćuje, ne zatvara folio, ne knjiži stavku ni plaćanje, ne zove fiskalni servis i ne pravi fiskalni dokument.
  Upisuje samo red u `folio_document`, sledeći broj svog niza `P-<godina>-<redni>` i red u auditu.
- Niz `P-` je zaseban. Fiskalnog niza u hotelu još nema.
- Uključuje i noći koje još nisu proknjižene (`expected: true`).

Snimak (`content`) predračuna izdatog posle `0043`:

```json
{ "kind": "proforma", "receiptKind": "proforma", "title": "NIJE FISKALNI RAČUN", "notice": "Ovo nije fiskalni račun.",
  "trainingMode": false, "lines": [], "totalMinor": 0 }
```

Preslikavanje na ugovor fiskala: `receiptKind: 'proforma'` i `title` su isti; „stavke" su `lines`, „ukupno" je
`totalMinor`.

## `receiptKind`

| Gde | Vrednost | Značenje |
|---|---|---|
| Dokument `P-` | `proforma` | predračun |
| Dokument `N-` i `F-` | `non_fiscal` | nefiskalni račun i faktura firmi; hotel još ne izdaje fiskalni račun |
| Plaćanje | `fiscal` | recepcija je tražila fiskalni račun van test režima (provajder još ne postoji, `fiscal_document_id` ostaje `NULL`) |
| Plaćanje | `training` | recepcija je tražila fiskalni račun u test režimu: probni račun, „PROBNI RAČUN - NIJE PRAVI FISKALNI" |
| Plaćanje | `non_fiscal` | nefiskalni isečak, samo kad `nonFiscalAllowed` dozvoljava |
| Plaćanje | `null` | ništa nije izabrano: plaćanja pre `0043`, povraćaji, storna i plaćanja bez polja |

Dokumenti izdati pre `0043` nemaju `receiptKind`, `title` ni `trainingMode`. Snimak se nikad ne preračunava.

## Test režim

### `GET /settings/training-mode`

Uloge vlasnik, menadžer i recepcija; modul `hotel.folio`, akcija `settings.view` (radi i u sigurnom režimu).

```json
{ "trainingMode": false, "trainingAvailable": true, "complianceMode": "disabled", "canChooseNonFiscal": false }
```

- `trainingAvailable` je `false` čim objekat ima pravi fiskalni dokument. Dok hotel nema provajdera, to znači:
  postoji plaćanje sa `fiscal_document_id IS NOT NULL`.
- `trainingMode` je uključen samo dok je sačuvan kao uključen i dok je `trainingAvailable`. Prvi pravi fiskalni
  dokument ga time trajno gasi, bez upisa.
- `complianceMode` je `fiscalComplianceMode` pravnog profila (`null` bez profila).
- `canChooseNonFiscal` je `nonFiscalAllowed(trainingMode, complianceMode)`.

### `PUT /settings/training-mode`

Telo `{ "enabled": true }`. Samo vlasnik (`@Roles('owner')`; dozvola `fiscal.training.manage` iz ugovora fiskala).
Akcija `settings.manage`: u sigurnom režimu 403 `safe_mode_blocked`. Automatizacioni ključ dobija 403
`api_key_rejected`.

| Slučaj | Odgovor |
|---|---|
| menadžer ili recepcija | 403 `forbidden_role` |
| `enabled` nije boolean | 422 `validation_failed`, `details.field = "enabled"` |
| `enabled: true` posle pravog fiskalnog dokumenta | 409 `training_closed` |
| ostalo | 200 sa istim oblikom kao `GET` |

Svaka uspešna izmena upisuje `training_mode.update` u audit (`before` i `after` sa `trainingMode`).

### Šta test režim radi

- Svaki dokument izdat dok je uključen ima `trainingMode: true` u snimku. Ekran i štampa dokumenta ispisuju
  „TEST REŽIM - OBUKA, NE VAŽI" iznad natpisa „Ovo nije fiskalni račun.".
- Folio prikazuje istu oznaku, a plaćanje sa `receiptKind: "training"` nosi „PROBNI RAČUN - NIJE PRAVI FISKALNI".
- Ne gasi nijedno pravilo: brojevi `N-`/`P-`/`F-`, storno, zatvaranje dana, licenca i fiskalni režim rade isto kao
  van test režima.

## Izbor računa pri naplati

`POST /stays/:id/folio/payments` prima opciono `receiptKind`: `fiscal` ili `non_fiscal` (ostalo je 422
`validation_failed`, polje `receiptKind`).

- Bez polja plaćanje radi kao do sada i čuva `receipt_kind = NULL`. Heš ključa zahteva se ne menja.
- `fiscal` u test režimu postaje `training`, van njega ostaje `fiscal`. Nijedan fiskalni servis se ne zove.
- `non_fiscal` prolazi samo kad je `nonFiscalAllowed(trainingMode, complianceMode)`, inače 409
  `non_fiscal_not_allowed` i ništa se ne upisuje.
- Pravilo je u jednoj funkciji (`apps/hotel-api/src/folio/training-mode.service.ts`):
  `nonFiscalAllowed = trainingMode && complianceMode === 'optional'`. Ovo je strože pravilo koje je chat 5
  potvrdio. Na `master` grani `optional` još ne postoji (dolazi sa `docs/contracts/tax-fiscal-settings.md`), pa je
  `non_fiscal` do tada uvek 409.
- Polje se pamti u `payment.receipt_kind` i vraća u `PaymentView.receiptKind`. Odgovor plaćanja nema posebno polje
  `trainingMode`: test režim se vidi iz `receiptKind: "training"`. Plaćanje u test režimu bez polja (automatizacija,
  link za karticu, POS) nema nikakvu oznaku.
- Ekran: u test režimu prozor „Naplata" ima polje „Vrsta računa (test režim)". „Nefiskalni račun" je ponuđen samo
  kad je `canChooseNonFiscal`.

## Šta chat 5 (ugovor fiskala) treba da potvrdi

1. Da li predračun u hotelu ostaje nefiskalni dokument hotela (`P-`), ili kad provajder stigne ide kroz PFR kao tip
   `Proforma`.
2. Da li probni račun (`training`) kad provajder stigne ide kroz PFR kao tip `Training`, i šta se dotle štampa gostu.
3. Šta je „pravi fiskalni dokument" za `trainingAvailable`: `payment.fiscal_document_id` je privremeni pokazatelj,
   jer tabela fiskalnih dokumenata u hotelu još ne postoji.
4. Da li `fiscal` van test režima za objekat u režimu `disabled` ili `invoice_only` treba odbiti (danas se čuva kao
   izbor, bez poziva servisu).
5. Da li „nefiskalno po izboru za `optional` i van test režima" (pravilo vlasnika za hotel) zamenjuje strože pravilo.
   Promena je jedna linija u `nonFiscalAllowed`.
