# iCal: RRULE kao konflikt kod recepcije (grana `phase-4i-rrule`)

## Šta je urađeno

Događaj sa `RRULE` koji ne razvijamo do sada je davao samo upozorenje na feed-u. Sada recepcija dobija i otvoren konflikt vrste `rrule_ignored`.

- **Migracija `0032_ical_rrule_conflict.sql`** proširuje CHECK `ical_conflict_kind_check` novom vrstom. `0031` nije menjana (otisak migracije).
- **Parser** (`ical-parse.ts`): događaj sa `RRULE` nosi `recurring: true`. Ostali događaji nemaju to polje.
- **Posao povlačenja** (`ical-sync.scheduler.ts`, `apply`, u istoj transakciji pod zaključanim redom feed-a):
  - za svaki događaj sa `RRULE` koji je u novom stanju feed-a (nije otkazan, nije istekao) upisuje konflikt za njegove noći; `ON CONFLICT DO NOTHING` na postojećem jedinstvenom indeksu daje idempotenciju, bez duplikata;
  - zatvara otvorene konflikte te vrste kojima događaj više nije u telu sa `RRULE` na istim noćima (RRULE nestao, događaj otkazan ili uklonjen, noći pomerene);
  - telo 304 je isto telo kao ranije: konflikti ostaju, a zatvaraju se samo oni čije su noći prošle;
  - brisanje feed-a briše konflikte kaskadno (FK `ON DELETE CASCADE` iz `0031`).
- **Blokovi:** ponašanje je isto kao do sada. Blokira se samo prva pojava; za ostale pojave nema blokova. Reconciler ne dira konflikte ove vrste (njegov upit gleda samo četiri svoje vrste).
- **API:** `GET /ical/conflicts` vraća `kind: 'rrule_ignored'` bez izmene koda rute. `POST /ical/conflicts/:id/resolve` vraća `409 ical_conflict_automatic`: zatvara ga sinhronizacija, ne recepcija.
- **Web:** `ical-types.ts` i `ical-messages.ts` imaju vrstu i srpski tekst banera: „Događaj se ponavlja po pravilu koje ne podržavamo (…). Blokirana je samo prva pojava; proverite kanal ručno." Nema dugmeta ni linka.
- **Ugovor:** `docs/contracts/ical.md` (spisak vrsta i R9).

## Testovi (napisani, nisu pokrenuti)

- `ical-parse.spec.ts`: `recurring` na događaju sa `RRULE`, nema ga bez njega.
- `ical-sync.e2e-spec.ts` (fikstura sa `RRULE` kroz peti član torke u `cal`): otvaranje i blok prve pojave, `GET /ical/conflicts`, `409` na resolve, idempotencija kroz ponovljeno telo i 304; zatvaranje kad `RRULE` nestane (blok ostaje); otkazan događaj i brisanje feed-a; pomerene noći (stari zatvoren, novi otvoren).
- `ical-conflicts-banner.test.tsx`: tekst, bez dugmeta i linka.
- `api.test.ts`: svaka vrsta iz `IcalConflictKind` u API-ju ima tekst banera (čita izvorni fajl, pa nova vrsta bez teksta obara test).

## Šta nije provereno

- Ništa nije pokrenuto na računaru (nema `pnpm install`): ni `tsc`, ni Jest, ni Vitest, ni migracija. CI još nije video ove izmene. Posebno je neproveren SQL u `apply` (`NOT IN` nad redom `(night_from, night_to)` i `unnest` dva niza).
- Ime ograničenja `ical_conflict_kind_check` je podrazumevano ime Postgresa za ugrađeni CHECK iz `0031`; ako CI migracija padne na `DROP CONSTRAINT`, ime je razlog.
- Mutacioni dokaz nije rađen.
- Konflikt se zatvara tek sledećim povlačenjem (do 15 min), ne promenom dana sam.
- Dva događaja sa istim noćima i `RRULE` daju jedan konflikt (jedinstven po feed-u, vrsti i noćima).
