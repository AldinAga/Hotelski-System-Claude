# AGENTS.md

Hotelski sistem: PMS za jedan objekat po instalaciji (recepcija, rezervacije, folio, poslovni dan, domaćinstvo, iCal, izveštaji) i hostovani hub za sajtove hotela, online rezervacije, plaćanje i portal gosta. pnpm + Turborepo monorepo, TypeScript, NestJS, Next.js, PostgreSQL (Drizzle). Repo je **javan**: nikad ne commituj tajne, lične podatke, adrese servera ni podatke o pristupu.

## Mapa

| Putanja | Šta je |
|---|---|
| `apps/hotel-api` | NestJS API instalacije (jedan objekat) |
| `apps/hotel-web` | Next.js recepcija; `/api/*` prosleđuje na hotel-api |
| `apps/hotel-hub` | NestJS API huba: tenanti, sinhronizacija, javni booking, plaćanje, portal |
| `apps/hotel-hub-web` | Next.js javne stranice huba (sajtovi, booking, plaćanje, portal) |
| `packages/hub-protocol` | poruke instalacija ↔ hub (kompajlira se u `dist`, CommonJS) |
| `packages/site-themes` | teme sajtova i dugme „Back to top“ (TS izvor, Next ga transpilira) |
| `integrations/wordpress` | WordPress plugin za booking i njegov test |
| `infrastructure/` | Docker compose, deploy i backup skripte, hosted instalacija |
| `scripts/` | smoke, objava manifesta i izdanja, `*.test.mjs` testovi skripti |
| `product/manifest.json` | manifest proizvoda (moduli licence) |
| `vendor/platform/` | `@platform/*` paketi kao tarball |

## Komande

Potrebno: Node >= 20 (CI koristi 20), pnpm 9.6.0, PostgreSQL 16 za testove. Privatni registar i token nisu potrebni.

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test                                    # turbo, jedan po jedan paket
find scripts -name '*.test.mjs' -print0 | xargs -0 -r node --test   # testovi skripti
```

CI (`.github/workflows/ci.yml`) radi install, build, proveru da su migracije u `dist`, `pnpm test`, testove skripti, typecheck i gitleaks nad novim commit-ima (na push na `master` i `phase-**`, PR ka `master`, ručno).

**Testovi** traže `DATABASE_URL` ka PostgreSQL korisniku koji sme `CREATE/DROP DATABASE`; specifikacije same prave svoje baze (`hotel_test_N`, `hotel_hub_test_N`, ...). `HOTEL_TEST_DB_PREFIX` odvaja paralelna pokretanja. Nova env promenljiva potrebna testovima mora u `passThroughEnv` u `turbo.json`.

E2E testovi su Jest + supertest (`apps/hotel-api/test/*.e2e-spec.ts`, `apps/hotel-hub/test/*.e2e-spec.ts`) i idu u istom `pnpm test`; browser E2E ne postoji. Web aplikacije i paketi koriste Vitest (`hotel-hub-web` pokreće i test WordPress plugina).

Jedan paket ili fajl (prvo `pnpm build`, jer direktan poziv ne gradi zavisnosti):

```bash
pnpm --filter hotel-api test
pnpm --filter hotel-api exec jest test/auth.e2e-spec.ts
pnpm --filter hotel-web exec vitest run src/lib/format.test.ts
```

**Razvojni rad**

```bash
pnpm --filter hotel-web dev        # port 4201
pnpm --filter hotel-hub-web dev    # port 4211
pnpm --filter hotel-api start      # posle build-a; isto za hotel-hub
```

API-ji nemaju watch skriptu i ne učitavaju `.env` sami, pa promenljive izvezi u okruženje. Imena i objašnjenja: `.env.example` (hosted: `infrastructure/hosted/hotel-hosted.env.example`). Bez `HOTEL_ENV` (hotel-api) i `HUB_ENV` (hub) servis ne startuje. Hub čita `HUB_DATABASE_URL`, ne `DATABASE_URL`. `HOTEL_API_URL` i `HUB_API_URL` se upisuju u Next rewrite pri `build`. Baze i Redis za razvoj: `infrastructure/docker/docker-compose.yml`.

`CLAUDE.md` opisuje vlasnikovo okruženje, gde se install, build i testovi **ne** pokreću na razvojnom računaru. Ako radiš tamo, prati `CLAUDE.md`; deploy, staging i `smoke-*.mjs` pokreći samo uz izričito odobrenje vlasnika.

## Konvencije

**Autentifikacija i licenca (hotel-api).** Dva globalna guarda, ovim redom: `AuthGuard` pa `LicenceGuard` (`app.module.ts`).
- Svaka ruta traži sesiju osim uz `@Public`; uloge idu kroz `@Roles`.
- Svaka ruta mora imati `@LicensedAction(modul, akcija)` ili `@Unlicensed()`, inače je odbijena.
- Ključevi za automatizaciju (`mk_`) ne smeju da menjaju podatke bez `@AllowApiKey`; `@RejectApiKey` ih potpuno odbija. Spisak je zakucan testom; ugovor: `docs/contracts/mcp-keys.md`.
- Šta radi posle isteka licence određuje `licensing/safe-mode.ts`; proširenje te liste je odluka vlasnika.

**Opseg podataka.** Instalacija ima jedan objekat: id uzimaj iz `PropertyContext` (`common/property-context.ts`), ne iz zahteva. Hub ima više tenanata: svaki upit filtriraj po `tenantId` iz kredencijala ili javnog ključa.

**Migracije.** SQL fajlovi u `apps/*/src/db/migrations/`, redom po imenu; dodaj novi broj. Primenjen fajl se nikad ne menja (hotel-api čuva otisak i odbija start). Bez `BEGIN/COMMIT` i `CREATE INDEX CONCURRENTLY` u hotel-api migracijama. Uz migraciju ažuriraj `db/schema.ts`.

**Novac i datumi.**
- Iznosi su celi brojevi u najmanjoj jedinici (`*_minor`, `*Minor`), stope u baznim poenima (`*_bp`). Računaj kroz `@platform/money`, ne kroz float.
- Rute koje diraju novac primaju `key` za idempotentnost (`common/idempotency.ts`).
- Poslovni datum (`business_date`) nije kalendarsko „danas“: menja se zatvaranjem dana. Kalendarski datum računaj u vremenskoj zoni objekta (podrazumevano `Europe/Belgrade`), vreme uzimaj iz injektovanog `CLOCK`.

**Vendored paketi.** `@platform/licensing` i `@platform/money` su `file:` zavisnosti iz `vendor/platform/`. Ne menjaj ih ovde; osvežavanje je nova verzija tarball-a (vidi `.npmrc` i `CLAUDE.md`). `pnpm-lock.yaml` menjaj samo uz odobrenje vlasnika.

**UI i greške.** Interfejs i poruke su na srpskom, latinica (`sr-Latn`); javne stranice huba biraju jezik kroz `?lang=`. Greške API-ja su `DomainError(kod, poruka, status)` sa stabilnim kodom. Svaki ekran recepcije mora imati „Back to top“ (proverava `back-to-top-coverage.test.ts`). ESLint ne postoji; tipske greške ruše `next build`.

**Commit.** Kratka engleska rečenica u imperativu („Add ...“) ili `type(scope): ...` (`feat(api):`, `fix(web):`, `test(api):`, `docs(contracts):`).

## Zamke

- `@hotel/hub-protocol` se koristi iz `dist`: posle izmene ga ponovo izgradi, inače aplikacije vide stari kod.
- Jest radi sa `maxWorkers: 1` jer specifikacije dele bazu; ne povećavaj.
- Krajevi redova su LF (`.gitattributes`).
- API prima samo JSON tela (izuzetak je upload slike galerije) i odbija izmene sa tuđeg `Origin`.
- Javni repo: CI ne sme koristiti `pull_request_target`. Lažne „tajne“ u testovima pravi u toku rada; inače gitleaks pada (`.gitleaksignore`).
- Verzije u `apps/hotel-api/package.json` i `apps/hotel-web/package.json` moraju biti iste.
- Admin Panel (licenciranje) i POS su zasebni projekti: koristi se samo ugovor iz `docs/contracts/`, ne menjaju se odavde.

## Dalje

- `CLAUDE.md`: granice, infrastruktura, deploy i detalji po fazama.
- `docs/specs/`: dizajn sistema. `docs/contracts/`: licence, hub protokol i javni API, POS veza, iCal, e-Turista, Turnstile, MCP ključevi.
- `docs/superpowers/plans/`, `docs/reports/`: planovi i izveštaji (istorija, ne nužno trenutno stanje).
- `docs/guides/recepcija-uputstvo.md`, `docs/produkcija-licenca.md`, `docs/produkcija-hub.md`, `infrastructure/hosted/README.md`.
