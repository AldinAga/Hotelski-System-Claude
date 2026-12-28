# Ugovor: predračun i test režim (obuka)

Pravilo vlasnika od 28.12.2026, usklađeno sa ugovorom fiskala (chat 5, `@platform/fiscal-rs`), sa odgovorima vlasnika
na PR #131 (P1 do P8). Hotel nema gateway: naplata je `POST /stays/:id/folio/payments`, dokumenti su
`POST /stays/:id/folio/documents`. Migracije su `0043_training_mode.sql` i `0044_training_document_series.sql`.

## Predračun (`P-`)

Predračun postoji od faze 1b (`kind: "proforma"`). Ovaj ugovor dodaje polja u snimak i jednu zabranu.

- Izdaje ga recepcija, menadžer ili vlasnik, **samo za otvoren folio** (P6). Za zatvoren folio odgovor je 409
  `proforma_folio_closed` i ništa se ne upisuje. Na zatvorenom foliju dugme „Predračun" se ne prikazuje.
- Ne naplaćuje, ne zatvara folio, ne knjiži stavku ni plaćanje, ne zove fiskalni servis i ne pravi fiskalni dokument.
  Upisuje samo red u `folio_document`, sledeći broj svog niza i red u auditu.
- Uključuje i noći koje još nisu proknjižene (`expected: true`).

Snimak (`content`) predračuna izdatog posle `0043`:

```json
{ "kind": "proforma", "receiptKind": "proforma", "title": "NIJE FISKALNI RAČUN", "notice": "Ovo nije fiskalni račun.",
  "trainingMode": false, "lines": [], "totalMinor": 0 }
```

Preslikavanje na ugovor fiskala: `receiptKind: 'proforma'` i `title` su isti; „stavke" su `lines`, „ukupno" je
`totalMinor`.

## Natpis na dokumentu (P5)

Ekran i štampa svakog dokumenta ispisuju velikim slovima „OVO NIJE FISKALNI RAČUN". Predračun umesto toga ispisuje
svoj `title`, „NIJE FISKALNI RAČUN". Polje `notice` u snimku ostaje „Ovo nije fiskalni račun.": snimak se nikad ne
menja, a na tu vrednost se oslanjaju stari dokumenti i smoke skripta.

## Brojevi

| Vrsta | Van test režima | U test režimu (P2) |
|---|---|---|
| nefiskalni račun | `N-<godina>-<redni>` | `T-N-<godina>-<redni>` |
| predračun | `P-<godina>-<redni>` | `T-P-<godina>-<redni>` |
| faktura firmi | `F-<godina>-<redni>` | `T-F-<godina>-<redni>` |

Svaki niz ima svoj red u `document_counter` (kolona `training`, `0044`), bez rupa. Dokument obuke nikad ne troši broj
pravog niza.

## `receiptKind`

| Gde | Vrednost | Značenje |
|---|---|---|
| Dokument `P-`, `T-P-` | `proforma` | predračun |
| Dokument `N-`, `F-` i njihovi `T-` nizovi | `non_fiscal` | nefiskalni račun i faktura firmi |
| Plaćanje | `fiscal` | pravi fiskalni račun; danas nemoguć, jer uređaja nema (409 `fiscal_device_missing`) |
| Plaćanje | `training` | fiskalni račun tražen u test režimu: probni račun, „PROBNI RAČUN - NIJE PRAVI FISKALNI" |
| Plaćanje | `non_fiscal` | nefiskalni isečak, kad `nonFiscalAllowed` dozvoljava |
| Plaćanje | `null` | ništa nije izabrano: plaćanja pre `0043`, povraćaji, storna i plaćanja bez polja |

Dokumenti izdati pre `0043` nemaju `receiptKind`, `title` ni `trainingMode`.

## Test režim

### `GET /settings/training-mode`

Uloge vlasnik, menadžer i recepcija; modul `hotel.folio`, akcija `settings.view` (radi i u sigurnom režimu).

```json
{ "trainingMode": false, "trainingAvailable": true, "complianceMode": "disabled", "canChooseNonFiscal": false }
```

- `trainingAvailable` je `false` čim objekat ima ijednu pravu uplatu: svako plaćanje koje nije probno
  (`receipt_kind` različit od `training` ili `NULL`, dakle i plaćanja bez oznake), ili plaćanje sa
  `fiscal_document_id`. Poništena i stornirana prava uplata i dalje postoji i računa se. Storno probne uplate se
  računa kao probno (gleda se vrsta uplate koju poništava). Hotel nema fiskalni uređaj, pa se `fiscal_document_id`
  danas nikad ne upisuje i stvarni pokazatelj je prva prava uplata.
- `trainingMode` je uključen samo dok je sačuvan kao uključen i dok je `trainingAvailable`. Prva prava uplata ga
  time trajno gasi, bez upisa. Isključivanje je uvek dozvoljeno, uključivanje posle prve prave uplate nikad.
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
| `enabled: true` posle prve prave uplate | 409 `training_closed` |
| `enabled: true` dok postoji otvoren link za plaćanje karticom | 409 `card_link_in_training` |
| ostalo | 200 sa istim oblikom kao `GET` |

Svaka uspešna izmena upisuje `training_mode.update` u audit (`before` i `after` sa `trainingMode`).

### Šta test režim radi

- Dokument izdat dok je uključen ima `trainingMode: true` u snimku i broj iz `T-` niza. Ekran i štampa ispisuju
  „TEST REŽIM - OBUKA, NE VAŽI".
- Folio prikazuje istu oznaku, a plaćanje sa `receiptKind: "training"` nosi „PROBNI RAČUN - NIJE PRAVI FISKALNI".
- Faktura firmi izdata u test režimu nikad ne ide na SEF, ni posle gašenja test režima (P4): 409
  `sef_training_document`, bez pokušaja i bez reda u `sef_submission`.
- Uplate obuke (`receipt_kind = 'training'`) i njihova storna se prikazuju odvojeno i ne ulaze u zbir stvarnog
  prometa (P3). Izveštaj zatvaranja dana ima polje `trainingPaymentsByMethod`, blok „Probni promet (obuka, ne ulazi
  u zbir)": po načinu plaćanja broj redova i zbir, npr. `{ "cash": { "count": 3, "amountMinor": 10000 } }`. Polje
  postoji samo za dan koji je imao probni promet. Isto polje vraćaju `GET /business-days/:day` i dnevni izveštaj
  (`GET /reports/daily`), a CSV dnevnog izveštaja dobija kolone „Probni promet <način> broj" i „Probni promet
  <način> (obuka, ne ulazi u zbir)" kad bar jedan dan ima probni promet. `paymentsByMethodMinor` i kolone „Uplata"
  sadrže samo stvarni promet. Probni iznosi su iznos kao i ostali: vide ih vlasnik i menadžer, ne recepcija.
  Ekran „Poslovni dan" prikazuje blok u izveštaju dana.
- Svako plaćanje na recepciji (`POST /stays/:id/folio/payments`) dok je test režim uključen je probno, i bez
  izabranog `receiptKind` (i kroz automatizacioni ključ).
- Povraćaj (`POST /stays/:id/folio/refunds`) nosi vrstu novca koji vraća: probni je kad folio bez probnih uplata
  (i njihovih storna i povraćaja) nema preplatu, inače je pravi. Povraćaj iz preplate koja meša pravi i probni
  novac računa se kao pravi u celini (redak slučaj; tada ga podeliti na dva povraćaja). Probni povraćaj je u
  odvojenom bloku, ne ulazi u zbir i ne gasi test režim.
- Storno (`POST /payments/:id/void`) nasleđuje `receipt_kind` plaćanja koje poništava.
- Link za plaćanje karticom je pravi novac i ne ide uz test režim: pravljenje linka dok je test režim uključen je
  409 `card_link_in_training`, a uključivanje test režima dok postoji otvoren (`pending`, neistekao) link je takođe
  409 `card_link_in_training`. Link plaćen u bilo kom trenutku se knjiži kao prava uplata (`receipt_kind = NULL`,
  `payFromHub`) i trajno gasi test režim.
- Podaci obuke ostaju u bazi, označeni (P7): plaćanja po `receipt_kind`, dokumenti po `trainingMode` i `T-` broju.
  Zaduženja (stavke folija) iz obuke nemaju oznaku i ulaze u izveštaje kao i ranije.
- Ne gasi nijedno pravilo: storno, zatvaranje dana, licenca i fiskalni režim rade isto kao van test režima.

## Izbor računa pri naplati

`POST /stays/:id/folio/payments` prima opciono `receiptKind`: `fiscal` ili `non_fiscal` (ostalo je 422
`validation_failed`, polje `receiptKind`).

- Bez polja plaćanje van test režima radi kao do sada i čuva `receipt_kind = NULL`; u test režimu je `training`.
  Heš ključa zahteva se ne menja.
- U test režimu svaki izabran račun postaje `training`, i `fiscal` (probni fiskalni) i `non_fiscal`: obe su uplate
  obuke i ne gase test režim. Izbor između njih se u test režimu ne pamti.
- `fiscal`: van test režima traži fiskalni uređaj
  (`fiscalAllowed`); hotel ga još nema, pa je odgovor 409 `fiscal_device_missing` i ništa se ne upisuje (P8).
  Neobveznik sa uređajem se ne odbija. Nijedan fiskalni servis se ne zove.
- `non_fiscal` (P1): `nonFiscalAllowed = complianceMode === 'optional' || trainingMode`. Neobveznik (`optional`)
  bira nefiskalni račun i van test režima; obveznik samo u test režimu. Inače 409 `non_fiscal_not_allowed`.
  `optional` na `master` grani još ne postoji (dolazi sa `docs/contracts/tax-fiscal-settings.md`).
- Oba pravila su po jedna funkcija u `apps/hotel-api/src/folio/training-mode.service.ts`.
- Polje se pamti u `payment.receipt_kind` i vraća u `PaymentView.receiptKind`. Odgovor plaćanja nema posebno polje
  `trainingMode`: test režim se vidi iz `receiptKind: "training"`.
- Ekran: prozor „Naplata" ima polje „Vrsta računa" kad postoji izbor: „Probni fiskalni" u test režimu, „Nefiskalni
  račun" kad je `canChooseNonFiscal`. Bez izbora se ništa ne šalje.

## Šta chat 5 (ugovor fiskala) treba da potvrdi

1. Da li predračun u hotelu ostaje nefiskalni dokument hotela (`P-`), ili kad provajder stigne ide kroz PFR kao tip
   `Proforma`.
2. Da li probni račun (`training`) kad provajder stigne ide kroz PFR kao tip `Training`, i šta se dotle štampa gostu.
3. Test režim se gasi prvom pravom uplatom (pravilo vlasnika); kad uređaj stigne, da li prvi pravi fiskalni račun
   ostaje dodatni pokazatelj (`fiscal_document_id`, danas uvek prazan).
4. Kako hotel saznaje da ima fiskalni uređaj (`FISCAL_DEVICE_AVAILABLE` je danas konstanta `false`).
5. Pravilo P1 (`optional` bira nefiskalno i van test režima) je blaže od ranije potvrđenog strožeg pravila.
6. Da li u test režimu treba pamtiti razliku probni fiskalni / nefiskalni (danas su obe `training`).
