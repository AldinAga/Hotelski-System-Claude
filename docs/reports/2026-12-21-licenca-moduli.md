# Licenca: provera modula na serveru (hotel-api, hotel-hub, hotel-web)

Grana `phase-lic1-modules` (iz `origin/master` 68a96c6). Testovi su napisani, ali nisu pokrenuti: na računaru nema
`pnpm install` ni Dockera, pa ih izvršava CI posle push-a. Nijedan nije mutaciono proveren.

## Kratko

Moduli se zaista proveravaju na serveru. hotel-api ih čita iz potpisane licence (globalni `LicenceGuard`, zatvoren
po podrazumevanju), a hub iz Centralnog admina (`/v1/licenses/check`, po `client_id` tenanta iz baze). Klijentu se
nigde ne veruje. Našli smo jednu rupu: hub je služio slike sajta tenantu bez `hotel.website`. Ispravljena je.

## 1. Pregled ruta

### hotel-api

- Svaka ruta prolazi kroz `LicenceGuard` (`apps/hotel-api/src/app.module.ts:41-42`, posle `AuthGuard`). Ruta bez
  `@LicensedAction` i bez `@Unlicensed` dobija 403 `route_not_classified` (`src/licensing/licence.guard.ts:37-45`).
- `test/licensed-routes.e2e-spec.ts:115` (test „every route has @LicensedAction or @Unlicensed") hvata neanotiranu rutu i poredi broj sa Express ruterom.
- `test/manifest.spec.ts` proverava da je svaki modul iz `@LicensedAction` u `product/manifest.json`, uz pozitivnu
  kontrolu `hotel.not_in_manifest`.
- `@Unlicensed` imaju samo `HealthController`, `LicenceController`, `AuthController` i `SetupController`.
  Taj spisak do sada nije bio zaključan testom. Sada jeste (dole).
- Provere van rute koriste `LicenceService.isModuleEnabled` (`src/licensing/licence.service.ts:201-203`, samo `VALID`
  ili `GRACE`). To su `folio.service.ts:493`, `reservations.service.ts:333,710` (`hotel.b2b`),
  `housekeeping.service.ts:88` i `cleaners.service.ts:261`.

Moduli sa rutama: `hotel.core` (35 anotacija, sa `HUB_MODULE`), `hotel.folio` (16), `hotel.website` (18), `hotel.booking_engine` (9),
`hotel.b2b` (8), `hotel.housekeeping` (6), `hotel.guest_portal` (5), `hotel.pos_link` (4), `hotel.maintenance` (3) i
`hotel.card_payments` (2). Bez ruta na ovoj bazi su `hotel.channels`, `hotel.eturista`, `hotel.fiscal_rs`,
`hotel.rates_advanced`, `hotel.messaging`, `hotel.door_locks`, `hotel.rentals` i `hotel.owners`, jer još nisu
napravljeni. Modul `hotel.online_booking` iz zadatka ne postoji; kod i manifest koriste `hotel.booking_engine`.

### hotel-hub

Hub nema globalni guard. Modul se proverava tamo gde tenant postaje poznat:

| Ruta | Kapija | Dokaz |
|---|---|---|
| `/v1/public/:publicKey/*` | `@TenantModule('hotel.booking_engine')` | `src/licensing/tenant-module.guard.ts:43-46` |
| `/v1/payments/links/:token[/start]` | `hotel.card_payments` | `src/payments/payments.service.ts:206-207` |
| `/v1/portal/:token[/checkin]` | `hotel.guest_portal` | `src/portal/portal.service.ts:179-180` |
| `/v1/sites/resolve` | `HUB_INTERNAL_TOKEN` + `hotel.website` | `src/sites/sites.service.ts:193-194` |
| `/v1/sites/media/:sha256` | `HUB_INTERNAL_TOKEN` + `hotel.website` | **nije postojala**, sada `sites.service.ts` `media()` |
| `/v1/sync/blobs/*`, WebSocket `/v1/sync` | kredencijal instalacije | čuva, ne služi |
| `/v1/payments/callback`, `mock/:ref` | potpis provajdera / samo mock | novac je već naplaćen |
| `/v1/pair`, `/health`, `/internal/tls/ask` | jednokratni kod, otvoreno, verifikovan domen | ne daju modul |

Hub ne veruje klijentu za module. `TenantLicenceService.refresh` čita `client_id` tenanta iz baze i pita Admin Panel
(`src/licensing/tenant-licence.service.ts:89-100`). Moduli iz licence za uparivanje se ignorišu
(`src/tenants/tenants.service.ts:42-47`), a `expired` se računa kao `suspended`. Nijedan sync handler ne čita module
iz poruke.

Sync poruke i upload slika namerno ne proveravaju licencu. `NackError` je konačan, pa bi poruka poslata u trenutku
isteka licence bila zauvek izgubljena. Služenje sadržaja je zato jedino mesto provere.

## 2. Nalaz i ispravka

**Slike sajta bez `hotel.website`.** Middleware u `hotel-hub-web` ne proverava dostupnost za `/media`
(`apps/hotel-hub-web/src/middleware.ts:75-76`), a `SitesService.media` je proveravao samo vlasništvo nad slikom.
Tenant kome je istekao ili ukinut `hotel.website` dobijao je 503 za stranice, ali su njegove slike i dalje stizale
preko `/_t/<slug>/media/<sha>` i preko domena. Sada `media()` pita `TenantLicenceService` i vraća isti 404 kao za
nepoznatu sliku. Hub-web se ne menja.

## 3. Recepcija (hotel-web)

- Meni prati `GET /licence` (`src/lib/use-modules.ts`, `src/components/nav-links.tsx`). Stavke modula koji nije u
  licenci se ne prikazuju, ni dok odgovor ne stigne, ni kad ne uspe.
- Kad server ipak odbije modul, komponente dodataka u `src/components` hvataju grešku i prikazuju tekst iz
  `src/lib/messages.ts:50` („Ovaj modul nije uključen u licencu."). Pomoćne funkcije (`requests-`, `portal-`,
  `site-`, `gallery-`, `publish-`, `hub-messages.ts`) prvo proveravaju `instanceof ApiError` i ostatak predaju
  `messageFor`.
- Testom su to do sada bili pokriveni samo domaćinstvo, održavanje i POS. Sada test pokriva još sedam ekrana.
  `card-link-button`, `online-checkin-panel`, `ips-qr` i `reservation-company` smo proverili čitanjem koda, bez
  testa. Stranice u `src/app/**/page.tsx` nismo pregledali jednu po jednu.

## 4. Testovi: šta je već bilo i šta je dodato

| Stanje | Već pokriveno | Dodato |
|---|---|---|
| aktivna licenca | `licence.guard.spec.ts:89-103` (tabela), `licensed-routes.e2e-spec.ts` VALID | e2e: modul iz potpisane licence prolazi |
| grace | tabela u guard spec-u | e2e: posle `valid_until`, izmena i dalje 201, `/licence` GRACE |
| istekla, safe mode | tabela, e2e `safe_mode_blocked`, `safe-mode-1b.e2e-spec.ts` (sve rute 1b), `licence.service.spec.ts` | (ništa) |
| hard-lock | samo tabela u guard spec-u | e2e: pregled i izmena 403 `expired_hard_lock`, `/health` i `/licence` rade |
| modul van licence | tabela, kao i e2e po modulu (housekeeping, maintenance, b2b, pos, website, portal, card link, booking) | e2e preko potpisane licence sa srpskom porukom i `details.module` |
| nepoznat modul ili akcija | `manifest.spec.ts` (moduli i tačan spisak akcija faze 3), `route_not_classified` | hub: `src/licensing/hub-modules.spec.ts` (četiri modula huba su u manifestu, `core: false`) |
| `@Unlicensed` | ništa | e2e: tačno četiri kontrolera, uz pozitivnu kontrolu (`@Unlicensed` metode pobeđuje `@LicensedAction` klase) |
| rute huba | po modulu u `payments`, `portal`, `public-api`, `sites`, `tenant-licence` e2e | `test/licensed-routes.e2e-spec.ts`: svaka Express ruta mora biti u tabeli kapija, uz pozitivnu kontrolu |
| slike sajta | ništa | `sites.e2e-spec.ts`: bez modula i kod suspendovanog tenanta 404, licenciran tenant 200 |
| web: tekstovi | `safe_mode_blocked` | `api.test.ts`: svih šest kodova iz `licence.guard.ts` ima tekst u `MESSAGES` (čita izvor guard-a) |
| web: ekrani | domaćinstvo, održavanje, POS | `module-off.test.tsx`: firme, galerija, sajt (uređivač i objava), hub, online rezervacije, zahtevi |

## 5. Brige van ovog zadatka

- **Baner za hard-lock (lic3).** `LicenceBanner` za svako `EXPIRED` prikazuje tekst sigurnog režima („pregled je
  dozvoljen"). Pod `hard_lock` to nije tačno, jer je i pregled 403. Snimak `/licence` ne nosi `expiry_mode`, pa
  ispravka ide kroz `licence.service.ts`. To je oblast lic3.
- **Upload bez modula.** Instalacija sa izmenjenim kodom može da šalje slike i `site.publish` na hub i bez
  `hotel.website`. Ništa se ne služi, ali zauzima prostor. Ako bude važno, rešenje je limit po tenantu na hubu, a ne
  nack.
- **Keš huba.** Ukidanje modula u Admin Panelu na hubu važi tek posle isteka keša (do 5 min). Kad Admin Panel ne
  odgovara, važi do 24 h (`LICENCE_STALE_MS`). Tako je projektovano, ali vlasnik treba da zna.
- **`isModuleEnabled` u sigurnom režimu (lic3).** Vraća `false` za svako `EXPIRED`. Zato je u sigurnom režimu plaćanje
  na račun firme (`folio.service.ts:493`) odbijeno kao 403 `module_not_licensed`, iako je `folio.pay` dozvoljen i
  modul je u licenci. Pravilo je verovatno ispravno, ali kod greške navodi pogrešan razlog.
- Od Admin Panela se ništa novo ne traži. U `docs/contracts/admin-panel.md` je samo dopunjen red za `hotel.website`.
