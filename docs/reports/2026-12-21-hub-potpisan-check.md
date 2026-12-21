# Hub: potpisan `POST /v1/licenses/check` (2026-12-21)

Grana `phase-hub-signed-check` (od `origin/master` `75cbd9b`). Ugovor: Admin Panel `docs/contracts/signed-license-check.md`
na `origin/master` `aa78f20` (PR #45). Lokalni `master` Admin Panela je stariji (`69026ee`) i nema taj fajl, pa smo
ugovor i `signed-check.ts`, `hosted-api.service.ts` i `keys.controller.ts` čitali sa `origin/master` (repo nije menjan).

## Šta je bilo i šta je sada

Pre: hub je verovao nepotpisanom JSON-u sa `/v1/licenses/check` jer je stigao uz `hosted_service` token. Proksi, NAS
tunel ili ponovljen odgovor mogli su da daju `active` sa bilo kojim modulima.

Sada hub uzima samo `signed.payload`, i to tek kad prođe sve provere:

1. Svaki zahtev nosi nov `nonce` (32 znaka) i `installationId` žive instalacije tenanta (ako postoji i ako je UUID).
2. `format === 1`, `type === 'license_check'`, `product === 'hotel'`, `client_id`, `installation_id` (`null` kad nije
   poslat) i `nonce` tačno kao u zahtevu.
3. `0 < expires_at - issued_at <= 10 min`, `issued_at` najviše 5 min u budućnosti, `now < expires_at + 5 min`. Prvo
   pravilo je strože od ugovora Admin Panela: bez njega povučen ključ može da potpiše odgovor sa starim `issued_at`
   (iz svog prozora) i dugim `expires_at`.
4. `key_id` mora biti u skupu ključeva kom hub veruje, aktivan u `issued_at` (`findKey`). Skup počinje od
   `HUB_ROOT_KEYSET` i raste preko `GET /v1/keys?since=` i `acceptKeySet`. Nepoznat ključ pokreće jedan hod.
5. `verifyPayloadSignature` iz `@platform/licensing` 0.3.0 (vendor tgz koji hub već koristi). Kriptografiju nismo pisali.

Bilo koja greška daje `AdminPanelUnavailable`, nikad `active`. Odgovor bez `signed` se odbija, stara polja na vrhu se
ne čitaju. `result` `error` ili nepoznata vrednost je takođe „ne odgovara". `503 no_signing_key` je ispad: važi poslednje
provereno stanje do njegovog `grace_until`, bez produžavanja (postojeća logika `held()`, nije menjana).

## Fajlovi

- `apps/hotel-hub/src/licensing/central-admin.client.ts`: nonce, `installationId`, provera potpisa, keš skupa ključeva.
- `apps/hotel-hub/src/licensing/tenant-licence.service.ts`: čita živu instalaciju tenanta i šalje je; komentari.
- `apps/hotel-hub/test/fake-central-admin.ts`: lažni Admin Panel potpisuje kao `signLicenseCheck` (Ed25519 nad
  kanonskim JSON-om, ključ `k2` posle rotacije), služi `GET /v1/keys` (sa i bez `since`), vraća 422 kao pravi
  (`unknown_field`, `validation_error`). Novo: `setTamper` (izmena payload-a pre potpisa, izbor ključa, izmena tela posle
  potpisa). Ključevi se generišu pri startu, u repou nema privatnih ključeva.
- `apps/hotel-hub/test/signed-check.e2e-spec.ts` (nov, 13 testova, bez baze).
- `apps/hotel-hub/test/tenant-licence.e2e-spec.ts`: telo zahteva sa nonce-om, test žive instalacije, test 503 do `graceUntil`.
- `apps/hotel-hub/test/payments.e2e-spec.ts`, `public-api.e2e-spec.ts`: dobili `HUB_ROOT_KEYSET` (bez njega je sad sve `none`).
- `docs/contracts/admin-panel.md`, odeljak „Faza 3: hotel-hub pita za module tenanta".

## Testovi

Lokalno nisu pokretani (nema `pnpm install` na računaru). Pokreće ih CI. Pokriveno:

| Slučaj | Gde |
|---|---|
| važeći potpis prolazi, moduli iz payload-a, a ne sa vrha | `signed-check` |
| izostavljen `signed` | `signed-check` |
| pogrešan potpis (ključ `k2` koji niko nije potvrdio) | `signed-check` |
| payload izmenjen posle potpisa (`suspended` u `active`) | `signed-check` |
| pogrešan nonce, client, instalacija, proizvod, tip, format | `signed-check` |
| istekao `expires_at` (i prihvaćen unutar 5 min), `issued_at` u budućnosti | `signed-check` |
| nepoznat `key_id` (jedan hod `/v1/keys`), povučen korenski ključ, i sa unazad datiranim `issued_at` | `signed-check` |
| 503 `no_signing_key` drži stanje do `graceUntil`, nikad duže | `tenant-licence` |
| živa instalacija se šalje, odgovor bez nje se odbija | `tenant-licence` |

Test koji pada kad se verifikacija izostavi: **„a wrong signature is refused: signed under key_id k2 with a key nobody
vouched for"** u `signed-check.e2e-spec.ts`. Sve ostalo u tom odgovoru je ispravno, pa bez `verifyPayloadSignature`
klijent vraća `active`. Isto važi za „a payload changed after signing is refused". Bez provere roka pada drugi deo
testa „the retired root key no longer signs once the rotation is trusted".

## Na šta paziti

- **Redosled puštanja:** Admin Panel bez PR #45 odbija `nonce` sa 422. Tada su svi tenanti „ne odgovara" i drže
  poslednje stanje do `graceUntil`. Admin Panel bez aktivnog ključa za potpis daje 503, sa istim posledicama.
  Hub se pušta tek posle Admin Panela.
- **`HUB_ROOT_KEYSET` je sada obavezan i za module**, ne samo za uparivanje. Bez njega svaki tenant drži samo poslednje
  stanje do `grace_until`, a `/health` prikazuje ispad.
- **`installationId`:** proverili smo da je `installation_id` iz licence (koju hub čuva pri uparivanju) isto što i
  `installation.id` u Admin Panelu (`licenses/license-issuer.ts`). Ako Admin Panel tu instalaciju ne vidi kao `active`
  (npr. ponovna aktivacija bez novog uparivanja), stiže potpisan `none`, on se čuva i tenant se zatvara. Lažni Admin
  Panel to ne modeluje.
- Stari nepotpisan odgovor u `tenant_licence` važi do svog `graceUntil`, dok ga prvi potpisan odgovor ne zameni.
  Da li tabelu brisati pri deploy-u odlučuje orkestrator.
- Ključevi se osvežavaju samo kad stigne nepoznat `key_id` (po ugovoru). Hub tek pokrenut od korena prihvata ključ
  povučen u međuvremenu sve dok prvi put ne vidi novi.
- Token drugog proizvoda sada daje „ne odgovara" (`product`), pa `/health` prikazuje ispad, a ne pogrešan token.
- `D:\ClaudeData\tmp-lic030` (raspakovan `platform-licensing-0.3.0.tgz` radi čitanja API-ja) je ostao na disku. Hook je
  blokirao brisanje. Možete ga obrisati ručno.
