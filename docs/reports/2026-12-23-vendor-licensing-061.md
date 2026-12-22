# Vendorovani `@platform/licensing` 0.6.1 (zamena za 0.5.2)

Nista nije pokrenuto: na racunaru nema Docker-a ni `pnpm install`-a, pa je prva provera CI.

## Sta je promenjeno

- `vendor/platform/platform-licensing-0.6.1.tgz` (59984 B), integrity
  `sha512-nw/whWzc4w4DGF+wYWJCT0/YV0eNSTdcDn5WFDWx/2YDrN12hsJl+WKHshkU6PwFWOezaWKS3ACyOPklafQYlw==`
  (base64 SHA-512 celog fajla, izracunan posle kopiranja). `platform-licensing-0.5.2.tgz` je uklonjen (`git rm`).
- `apps/hotel-api` i `apps/hotel-hub` `package.json`: `file:` putanja na 0.6.1.
- `pnpm-lock.yaml` (vlasnik je odobrio samo za ovaj paket), 10 izmenjenih redova: `specifier` i `version` u
  `importers` za oba paketa (4), kljuc i `resolution` (integrity, `tarball`) u `packages` (2), `version` u istom
  bloku (1), kljuc u `snapshots` (1). Paket 0.6.1 ima samo `devDependencies`, pa tranzitivne zavisnosti
  nisu dodate ni uklonjene.

## Nije menjano

- Skripta `check-vendored-licensing` ne postoji u ovoj grani (nema je u `scripts/`, `package.json` ni CI-ju);
  nijedan sha512 se ne proverava van `pnpm-lock.yaml`.
- `runLicenseContract` je vec pokriven: `apps/hotel-api/src/licensing/licensing-contract.spec.ts` i
  `apps/hotel-hub/src/licensing-contract.spec.ts` ga zovu, pa u CI nista nije dodato.
- Sopstveni licence-client/key-chain ostaje (zamena ide drugim PR-om). Nema promene ponasanja u kodu.
- Istorijski pomeni 0.5.2 u `docs/reports/2026-12-21-vendor-licensing-052.md` i u komentaru
  `apps/hotel-hub/test/signed-check.e2e-spec.ts` ostaju.

## Nije pokrenuto

`pnpm install --frozen-lockfile`, typecheck i testovi. Rizik: ako 0.6.1 menja ponasanje `verifySignedLicenseCheck`
ili `runLicenseContract`, to ce se videti tek na CI-ju.
