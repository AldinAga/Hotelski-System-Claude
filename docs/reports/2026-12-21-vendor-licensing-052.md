# Vendorovani `@platform/licensing` 0.5.2 (zamena za 0.4.0)

Testovi nisu pokretani (na računaru nema Docker-a ni `pnpm install`-a); prva provera je CI.

## Šta je zamenjeno

- `vendor/platform/platform-licensing-0.5.2.tgz` (53760 B), integrity
  `sha512-wDOveuMG/IRWD+dgjKxLolDMrtJi9wOqG2wdus/RR/4qz8ZxjlGE0mZGSRfRHVVmRDiXa90zo+aVYtaMy3zAyw==`
  (base64 SHA-512 celog fajla, izračunan posle kopiranja). `platform-licensing-0.4.0.tgz` je uklonjen (`git rm`).
- `apps/hotel-api` i `apps/hotel-hub` `package.json`: `file:` putanja na 0.5.2.
- `pnpm-lock.yaml` (odobreno samo za ovaj paket), 8 izmenjenih redova: `specifier` i `version` u `importers` za oba
  paketa (4), ključ i `resolution` sa novim integrity i `tarball` putanjom u `packages` (2), `version` u istom bloku (1),
  ključ u `snapshots` (1). Paket 0.5.2 nema runtime zavisnosti (samo `devDependencies`), pa nijedna tranzitivna
  zavisnost nije dodata ni uklonjena.
- `runLicenseContract` iz `@platform/licensing/contract` postoji u `exports` paketa 0.5.2; oba
  `licensing-contract.spec.ts` ostaju netaknuta (hub-ov samo ima ispravljen komentar).

## Hub: kitova verifikacija potpisa

`apps/hotel-hub/src/licensing/central-admin.client.ts`: `verified()` sada zove `verifySignedLicenseCheck`
(nonce obavezan, 10 min života, 5 min skew, ključ iz poverenog skupa). Ukinuto je sopstveno: provera polja, datuma,
roka, `findKey`, `verifyPayloadSignature`, ručne provere oblika (`isUtc`, `isLimits`, `isStrings`, status pretplate,
`error_code`). Kit ih radi strože i ranije (`bad_format`).

Ostalo u hubu, jer kit to ne pokriva:

- Šetnja `GET /v1/keys?since=` (`walkKeys`, budžet 15 s, najviše 10 strana, `acceptKeySet`): kit samo vraća
  `unknown_key`; hub tada jednom prošeta lanac i pozove verifikator ponovo.
- Čitanje `HUB_ROOT_KEYSET` (`parseRootKeySet`) i klasa `HubNotConfigured`.
- Mapiranje ishoda: `result` se čita iz potpisanog payload-a; `active` daje module, limite i `holdsUntil`
  (`grace_until`, inače `current_period_end`); `expired`/`suspended`/`none` zatvaraju; `error` i sve ostalo je
  `AdminPanelUnavailable`. `ok: true` se ne tretira kao licenca.
- Nevažeći sat huba (NaN): kit baca `TypeError`, pa hub to hvata unapred i odbija odgovor kao ranije.
- Poruke grešaka ostaju iste (`signed answer refused: nonce | signature | client_id | ...`, ista napomena o satu).
  Posle spajanja u `phase-probe-fix` vraćena su i vremena odgovora u porukama o satu (`issued_at in the future
  (<issued_at>, hub clock …)`, `expired (expires_at <expires_at>, hub clock …)`), samo kad su UTC vremena; ostatak
  payload-a ne ulazi u poruku. Do te ispravke kitova verzija ih nije imala.
- Bacanje iz kitovog verifikatora (npr. sat huba van opsega `Date`) hub pretvara u `signed answer refused: verifier
  threw <klasa>` (ispad koji drži stanje), bez teksta izuzetka.
  Izuzetak: tip, datumi, rok od 10 min i oblik payload-a sada su svi `format` (kit ih ne razlikuje).

Razlike u ponašanju (sve ostaju ispadi, nijedna ne otvara tenanta):

1. Kit proverava ključ i potpis pre `wrong_*` i vremena; zastareo ili budući odgovor sa nepoznatim ključem sada
   pokrene jednu šetnju po `/v1/keys` (ranije je bio odbijen bez mreže).
2. `HubNotConfigured` se baca pre verifikacije (ranije tek pri traženju ključa), pa i za odgovor bez `signed`.
3. Kit traži da `active` i `expired` imaju oba datuma (`current_period_end`, `grace_until`), a `none`/`suspended`
   prazne module i limite. Pravi Admin Panel tako potpisuje; stari hubov test fake nije.

## Testovi

- `test/fake-central-admin.ts`: aktivan/istekao odgovor bez datuma dobija datum po ugovoru (drugi datum iz prvog,
  inače `2000-01-01`), da `holdsUntil` ostane ono što je spec hteo (samo 5 min keša).
- `signed-check.e2e-spec.ts`: regex-i za tip/datume/rok/oblik/limite/status prebačeni na `format`; test "promenjen
  posle potpisa" menja `modules` (promena `result` bi sada pala na `format` pre potpisa). Novi testovi:
  - potpisan `suspended`/`none` ne otvara ništa uprkos lažnim nepotpisanim poljima;
  - potpisan odgovor bez nonce-a ili sa installation_id koji hub nije poslao je odbijen;
  - `issued_at` do 4 min unapred prolazi, 6 min ne.
  Postojeći (zadržani) testovi pokrivaju pogrešan nonce, istekao odgovor, `issued_at` predaleko u budućnosti i
  potpis tuđim ključem.
- Mutacije na kojima novi testovi padaju (obrazloženje, nije izvršeno): (a) `ok` tretiran kao licenca ili polja
  čitana iz nepotpisanog tela: prvi test vraća `active`; (b) `expected.nonce` poslat kao prazan/izostavljen ili
  izostavljena provera da payload.nonce nije `null`: drugi test; (c) `skewMs: 0` ili `MAX_CLOCK_SKEW_MS` pomnožen:
  treći test (4 min unapred pada, odnosno 6 min prolazi); (d) uklonjeno `walkKeys` pa ponovni poziv: postojeći
  "walks at most 10 pages" pada.

## Spajanje sa `phase-followup`

Konflikt je bio samo u `verified()` u `central-admin.client.ts`: `phase-followup` je izdvojio i izvezao
`staleness()` (provera svežine koja pada na NaN). Zadržana je kitova verifikacija; `staleness()` je posle spajanja u
`phase-probe-fix` **uklonjen**: bila je ista provera sa istim skew-om posle kitove, pa mutacija u njoj (npr.
`MAX_CLOCK_SKEW_MS` pomnožen) nije mogla da obori nijedan test. NaN i beskonačan sat hub odbija pre kita, a konačan
sat van opsega `Date` kit odbija bacanjem, koje hub pretvara u odbijen odgovor. Sve ostalo iz `phase-followup`
(budžet šetnje 15 s, `HubNotConfigured`, upozorenje za installationId koji nije UUID, 422 podela, 429/Retry-After
u `walkKeys`) bilo je van konflikta i nepromenjeno.

Ispravka (posle spajanja u `phase-probe-fix`): grana „aktivan odgovor bez datuma" u `TenantLicenceService` **nije**
nedostižna. Potpisan aktivan odgovor bez datuma više ne stiže od Centralnog admina, ali `tenant_licence.holds_until`
dozvoljava `NULL`: proveren red koji je upisala slika pre kita (ili starija slika) hub čita posle restarta, i 429 ga
drži po pravilu za odgovor bez datuma. Tri testa 429-zadržavanja u `tenant-licence.e2e-spec.ts` zato više ne koriste
`jest.spyOn(...check).mockResolvedValueOnce(...)`, već polaze od takvog reda upisanog u bazu.

## Brige

- Ništa nije pokrenuto: typecheck i e2e na CI-ju su prva provera. Najveći rizik je ostatak e2e testova koji su
  zavisili od hubove lenjosti oko datuma (npr. `tenant-licence.e2e-spec.ts` sa `holdsUntil`); fake ih sada dopunjuje,
  a testovi sa namerno pokvarenim datumom/limitom ("not-a-date", `rooms: 'unlimited'`) i dalje daju `none`,
  samo kroz kit umesto kroz hub.
- Kit nema izvorni kod u paketu, samo `dist`; ponašanje je čitano iz `dist` (ne iz specifikacije PK-a).
