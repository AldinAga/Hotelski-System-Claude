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
- `apps/hotel-hub/src/db/migrations/0009_tenant_licence_verified.sql`, `apps/hotel-hub/src/health.controller.ts`.
- `apps/hotel-hub/test/signed-check.e2e-spec.ts` (nov, bez baze).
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

## CI: `unknown key_id` u 7 suiteova (popravljeno)

Uzrok: Node-ov `fetch` pravi objekte iz `res.json()` u svom realm-u, a Jest pokreće testove u vm sandbox-u.
`canonicalize` iz `@platform/licensing` takve objekte odbija kao „ne obične", pa je `acceptKeySet` vraćao
`bad_signature`, hod ključeva nije napredovao i svaka provera je pala sa `unknown key_id`. Klijent sada čita telo kao
`JSON.parse(await res.text())`, isto kao `readJson` u `hotel-api`. Potvrđeno Node skriptom van repoa: isti skup iz
drugog realm-a daje `bad_signature`, a parsiran u istom realm-u `ok`. Produkcija (bez vm-a) nije bila pogođena.

## Ispravke posle nezavisnog pregleda

1. **Nepotpisani redovi iz `0008`.** Migracija `0009_tenant_licence_verified.sql` dodaje
   `verified boolean NOT NULL DEFAULT false`. Hub upisuje `true` samo posle potpisom proverenog odgovora (i `answered_at`
   kao do sada), a kroz ispad čita samo `verified` redove. Red od pre `0009` sa `active` do 2099 se više ne drži.
2. **Skup ključeva samo kroz potpisan lanac.** Lažni Admin Panel sada može da objavi skup koji tvrdi da ga je potpisao
   k2, a uvodi k9 (`forgedKeySet`), lanac pravih rotacija (`rotations`), stranice po jedan skup, 5xx i ne-JSON za
   `/v1/keys`, kašnjenje (istek) i sirov ne-JSON odgovor na proveru.
3. **Potpisan `none` zbog instalacije** je pravo odbijanje: zatvara tenant i briše zadržano stanje (odluka
   koordinatora, zapisano u ugovoru). Lažni Admin Panel daje `none` samo kad hub pošalje drugu instalaciju od one
   zapisane sa `setInstallation`, kao `hosted-api.service.ts`.
4. **Strože čitanje payload-a:** datumi samo strogi UTC ISO sa `Z`, limiti celi brojevi ≥ 0 ili `null`,
   `subscription_status` iz `trial`/`active`/`past_due` ili `null`, `error_code` string ili `null`. Kad
   `@platform/licensing` 0.5.0 (Platform Kit PR #12) uđe u vendor, ove ručne provere zameniti njegovim helperom za
   verifikaciju (oznaka `shortcut:` u `central-admin.client.ts`).
5. **Poruke:** sat huba se navodi u grešci (`proverite sat servera`). `/health` ima tri poruke: „Centralni admin nije
   dostupan N h.", „Potpis odgovora Centralnog admina nije prihvaćen N h (…)" i „Centralni admin ne podržava potpisanu
   proveru N h; ažurirajte Admin Panel." (422). Status ostaje 200. NAS adresa je u ugovoru zamenjena sa `<NAS>`.

Pretpostavku o 404 za obrisanog klijenta nismo našli ni u jednom dokumentu ove grane. Ugovor sada izričito kaže da
404 za klijenta ne postoji (klijent se arhivira) i da je 404 u hubu samo pogrešna ruta.

Novi testovi (svaki pada na kodu pre ispravke):

| Ispravka | Test |
|---|---|
| 1 | `tenant-licence`: „a row from before 0009 (unsigned, verified = false) is never held …" |
| 2 | `signed-check`: lažni skup sa k9; granica od 10 stranica (c9 prolazi, c10 ne); `/v1/keys` 500 i ne-JSON |
| 2 | `signed-check`: 500, 503 `signing_key_unavailable`, istek, 200 ne-JSON, 422 kao `SignedCheckUnsupported` |
| 2 | `tenant-licence`: „a bad signed answer after a good one keeps the good one (memory and database) …" |
| 3 | `tenant-licence`: „sends the tenant's live installation …" (uz opozvanu raniju instalaciju) i „a signed none because the Admin Panel no longer has this installation active …" |
| 4 | `signed-check`: „strict shapes inside the signed payload" (5 testova) |
| 5 | `signed-check`: poruka sa satom; `tenant-licence`: poruke na `/health` za potpis i za 422 |

Izmenjen postojeći test: odgovor sa `graceUntil: 'not-a-date'` više nije `active` na 5 min, nego „ne odgovara".

## Na šta paziti

- **Redosled puštanja:** hub sa ovim PR-om sme tek posle Admin Panela sa PR #45. Stariji Admin Panel daje 422, a hub
  to tretira kao ispad sa porukom o ažuriranju na `/health`. Bez aktivnog ključa za potpis Admin Panel daje 503, takođe
  ispad. Tenanti u oba slučaja drže poslednje provereno stanje do `grace_until`.
- **Usklađivanje sa PR #15 (`phase-review-findings`):** ovde je 422 na proveru ispad (zahtev huba je odbijen, to nije
  licencno odbijanje), a u PR #15 4xx zatvara tenant. Isti fajlovi (`central-admin.client.ts`,
  `tenant-licence.service.ts`), pa pri spajanju treba odlučiti jedno pravilo za 4xx.
- **`HUB_ROOT_KEYSET` je sada obavezan i za module**, ne samo za uparivanje. Bez njega svaki tenant drži samo poslednje
  stanje do `grace_until`, a `/health` prikazuje grešku potpisa.
- **`installationId`:** `installation_id` iz licence koju hub čuva pri uparivanju je isto što i `installation.id` u
  Admin Panelu (`licenses/license-issuer.ts`). Ponovna aktivacija bez novog uparivanja zatvara tenant do uparivanja.
- Ključevi se osvežavaju samo kad stigne nepoznat `key_id` (po ugovoru). Hub tek pokrenut od korena prihvata ključ
  povučen u međuvremenu sve dok prvi put ne vidi novi.
- Token drugog proizvoda daje grešku potpisa (`product`) na `/health`, a ne poruku o pogrešnom tokenu.
