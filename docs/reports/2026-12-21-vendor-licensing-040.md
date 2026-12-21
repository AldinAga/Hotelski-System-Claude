# `@platform/licensing` 0.4.0 u hotelskom vendoru (21.12.2026)

Grana `phase-vendor-licensing-040`, sa `origin/master` (`75cbd9b`). Izmenu `pnpm-lock.yaml` vlasnik je odobrio
u chatu, samo za ovu zamenu tarballa.

## Tarball

Izvor: `D:\ClaudeData\pk-master-pack\platform-licensing-0.4.0.tgz` (samo pročitan). Provera posle kopiranja u
`vendor/platform/` (PowerShell, `SHA512.ComputeHash`, base64):

| | Očekivano | Dobijeno |
| --- | --- | --- |
| Veličina | 32107 B | 32107 B |
| sha512 | `PYuTgxOVFbyerPx6XLNLNXQHpIrp0MfL0JhMAgMa//YQ1mpmK9j/erBaOMARB1Vq9SIPxVdxad40iYgUu8Z+tQ==` | isto |

Isti postupak nad starim `platform-licensing-0.3.0.tgz` daje tačno integrity koji je bio u lock-u
(`sha512-fKWh523…`), pa pnpm za `file:` tarball beleži sha512 samog fajla i novi unos je izračunat na isti način.
Git blob novog fajla ima 32107 B (binarni, bez EOL konverzije).

`platform-licensing-0.3.0.tgz` je uklonjen (`git rm`): posle izmena ga ne referiše nijedan fajl. Pominjanja
„0.3.0" ostaju samo u istoriji (planovi faza i raniji izveštaji).

## Šta 0.4.0 menja

- `package.json` paketa: novi subpath `./contract` u `exports` (import `dist/contract.js`, require `dist/contract.cjs`).
  `engines` je i dalje `node >=20`. Nema `dependencies` ni `peerDependencies` (kao ni 0.3.0), pa lock ne dobija nove unose.
- `dist/index.d.ts` i `index.d.cts` su bajt za bajt isti kao u 0.3.0: javni API koji hotel koristi se ne menja.
- `dist/index.cjs` i `index.js` su drugačiji (novi build, ESM deli kod sa `contract.js` kroz `chunk-*.js`).
  Ponašanje proverava CI kroz postojeće specove i novi ugovorni test.
- `dist/contract.cjs` traži samo `assert/strict` i `crypto` iz Node-a.

## `pnpm-lock.yaml`

Tačno osam redova, ništa drugo:

- `importers` → `apps/hotel-api` i `apps/hotel-hub`: `specifier` i `version` na `…/platform-licensing-0.4.0.tgz`.
- `packages`: ključ `'@platform/licensing@file:vendor/platform/platform-licensing-0.4.0.tgz'`, `resolution`
  sa novim integrity i `tarball: file:vendor/platform/platform-licensing-0.4.0.tgz`, `version: 0.4.0`;
  `engines: {node: '>=20'}` ostaje.
- `snapshots`: `'@platform/licensing@file:vendor/platform/platform-licensing-0.4.0.tgz': {}` (bez zavisnosti).

`apps/hotel-api/package.json` i `apps/hotel-hub/package.json` pokazuju na
`file:../../vendor/platform/platform-licensing-0.4.0.tgz`. `pnpm install` nije pokrenut; `--frozen-lockfile` u CI-ju je prva provera.

## Ugovorni test

- `apps/hotel-api/src/licensing/licensing-contract.spec.ts`
- `apps/hotel-hub/src/licensing-contract.spec.ts`

Oba pozivaju `runLicenseContract({ describe, it })` iz `@platform/licensing/contract`. Isti obrazac
(`require` + Jest `describe`/`it`) postoji kao `apps/admin-api/test/licensing-contract.e2e-spec.ts` u radnim stablima
agenata Admin Panela (`.claude/worktrees/agent-*`); na glavnom stablu Admin Panela taj fajl još ne postoji. Platform Kit
ga poziva u `packages/licensing/test/contract.test.ts` sa Vitest `describe`/`it`. Potpis iz `dist/contract.d.ts`: `runLicenseContract(t?: { describe, it }): void`; test pravi svoje
ključeve, proverava sa `node:assert` i ne treba server, pa lažni Central Admin nije potreban.

Uvoz ide kroz `require()`: hotel-api i hub imaju `"moduleResolution": "node"` (iz `tsconfig.base.json`) i
`"module": "commonjs"`, a takav TypeScript ne čita `exports` mapu, pa `import … from '@platform/licensing/contract'`
ne bi prošao `tsc --noEmit`. Lock ima `jest-resolve@29.7.0`, a Jest od verzije 28 čita `exports` (uslov `require`),
pa bi trebalo da učita `dist/contract.cjs`. To je prva stvar koju CI potvrđuje. Tip je napisan na mestu poziva. `tsconfig` i `jest.config.ts` nisu menjani.

Hub: test ima smisla i tamo, jer hub sam proverava licence zakupaca (`acceptKeySet`, `findKey`, `evaluateLicense`
u `tenants.service.ts` i `production-guard.ts`). Hub ne koristi `createAccessResolver`; ugovor ga ipak pokriva,
jer proverava biblioteku, ne način na koji je proizvod koristi.

### Šta ugovor ne proverava kod hotela

Po README-u paketa ugovor ne proverava proizvodovo pinovanje root skupa ključeva ni njegovu konfiguraciju. To
ostaje na postojećim specovima: `licensing.config.spec.ts`, `licence.service.spec.ts`, `licence.store.spec.ts`
(hotel-api) i `production-guard.spec.ts`, `tenants.service.spec.ts` (hub).

### Rezultat

Jest nije pokrenut na računaru (nema `pnpm install` ni Dockera). `dist/contract.cjs` iz vendorovanog tarballa je
pokrenut direktno pod Node v24.19.0, sa malim `describe`/`it` izvan repoa: **25/25 slučajeva prolazi** (15 „licence
contract", 10 „key rotation contract"), koliko README navodi. Ugovornih nalaza protiv biblioteke zato nema. Ostaje
da CI potvrdi Jest i ts-jest deo: rezoluciju subpath-a `./contract`, `tsc --noEmit` i Node 20 iz runnera. Ako tamo
padne, oba testa ostaju uključena, a nalaz se upisuje ovde.
