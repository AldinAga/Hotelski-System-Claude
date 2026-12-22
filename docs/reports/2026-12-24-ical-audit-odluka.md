# iCal: audit odluka vlasnika uz dokaz testom (24.12.2026)

Grana `phase-4i-audit` iz `45f8ed9`. Izvor odluka: `docs/superpowers/plans/2026-12-19-phase-4i-ical-sync.md`, odeljak „Odluke vlasnika (20.12.2026)". Pregledano: `apps/hotel-api/src/ical/*`, `test/ical-*.e2e-spec.ts`, `licensing/licence.guard.ts`, `licensing/safe-mode.ts`, `licensing/licence.service.ts`.

Testovi NISU pokrenuti (nema Docker-a na računaru; pravilo projekta). Nove provere su čiste jedinične (bez baze) i pisane su da padnu kad se odluka ukine, ali taj pad nije viđen izvršenjem. Prvi CI run je prava provera.

## Tabela

| # | Odluka | Gde se sprovodi | Test (fajl: ime) | Status |
|---|---|---|---|---|
| 1 | Kanal bez iCal veze je isključen, ne pravi blokove | Blok nastaje samo iz događaja uvoznog feed-a jedinice (`ical-reconciler.ts` `read()`: `f.direction = 'import'`, `planUnit`); nema rute za ručni `.ics` (tri kontrolera, 9 ruta) | `ical-reconciler.spec.ts`: „owner decision 1: a unit with no iCal event ... no block and no conflict"; `ical-licence.spec.ts`: „every route of the three controllers is classified" (broj ruta je 9, nova ruta bez reda pada); UI razlog: `hotel-web/.../ical-channel-guide.test.tsx`: „says what happens when the channel has no iCal option" | dodato (jedinični test); UI test već postojao |
| 2 | Prekid povlačenja duži od 30 min: poslednje stanje blokova ostaje, upozorenje recepciji, datumi se ne zatvaraju ni ne otvaraju | `ical-release.ts` `applyPull` (`failed` vraća `prev`, bez oslobađanja); `ical-sync.scheduler.ts` `failureUpdate` (događaji i blokovi ostaju, `last_ok_at` se ne pomera); `ical-feeds.service.ts` `feedStatus` (`stale` posle `ICAL_STALE_MS` = 30 min) | `ical-sync.e2e-spec.ts`: „five errors: backoff ... the block stays, lastSuccessAt stays" i „without pulls for more than 30 min the feed is stale, and its blocks stay"; `ical-feeds.e2e-spec.ts`: „status: ok right after a pull, stale after ICAL_STALE_MS"; `ical-feeds.service.spec.ts`: „never before the first attempt, ok within the stale limit, stale after it"; `ical-release.spec.ts`: „failed između dva izostanka ...", „odluka vlasnika 2: prekid duži od 30 min ... ne oslobađa ništa"; upozorenje: `ical-conflicts-banner.test.tsx`: „baner prikazuje konflikt i zastareli feed" | pokriveno; jedinični test za dug prekid dodat |
| 3 | Istek licence zadržava postojeće blokove i staje povlačenje (novih nema); suspended/revoked ne čita | `ical-sync.scheduler.ts` `pullsAllowed()` na početku `run()` (rani izlaz: nema ni povlačenja ni uskladjivanja) i u `refreshNow()` (403 `licence_expired_refresh`); `ical.refresh` nije u `SAFE_MODE_ALLOWED`; suspended i cancelled potpisana licenca je EXPIRED (potvrđeno u ugovornim testovima vendorovanog `@platform/licensing` 0.7.1) | `ical-sync.e2e-spec.ts`: „expired licence (safe mode ...): the job stops, the manual refresh is refused, the blocks stay and no URL is called", „hard lock after expiry ..."; `licence.guard.spec.ts`: skup `SAFE_MODE_ALLOWED` i `ical.refresh`/`ical.manage`/`ical.convert` nisu u njemu; `ical-licence.spec.ts`: „IcalSyncScheduler licence check" (sedam odbijenih stanja uključujući `suspended`, i za posao i za ručno osvežavanje, bez ijednog poziva baze) | pokriveno; jedinična matrica dodata |
| 4 | `hotel.channels` kroz licencu, bez fail-open (nepoznato ili nedostupno = odbijeno) | `LicenceGuard.check` (nema evaluacije: `not_activated`; INVALID i modul koji nedostaje: odbijeno); globalni guard odbija neklasifikovanu rutu (`route_not_classified`); `pullsAllowed()` je `false` kad je evaluacija `null` | `ical-feeds.e2e-spec.ts`: „without hotel.channels in the licence every route is 403 module_not_licensed" (5 ruta); `ical-calendar.e2e-spec.ts`: „... bez hotel.channels 403 module_not_licensed"; `ical-sync.e2e-spec.ts`: „a licence without hotel.channels: runOnce does not pull"; `ical-licence.spec.ts`: „%s: unknown or unavailable is refused ..." za svih 9 ruta (nije aktivirano, INVALID, bez modula u VALID/GRACE/EXPIRED, hard lock), i „every route ... is classified for hotel.channels" | dodato (ruta `refresh`, `resolve` i `convert` ranije nisu imale test bez modula) |
| 5 | iCal je po jedinici; blok samo te jedinice | `ical_feed.unit_id`; `read()` bira događaje `f.unit_id = unitId`; `scopeFor(unitId, unitTypeId)` | `ical-sync.e2e-spec.ts`: „owner decision 5: a block on one unit of a type does not close its other unit" | pokriveno |
| 6 | Izvoz iza `ICAL_EXPORT_ENABLED=false`, netaknut | `ical-feeds.service.ts`: konstanta `ICAL_EXPORT_ENABLED = false`; `create` (izvoz) i `rotate` bacaju 409 `ical_export_unavailable`; `feedStatus` vraća `export_unavailable`; posao uvek vraća `exported: 0` | `ical-feeds.e2e-spec.ts`: „create and rotate for export are 409 ical_export_unavailable, with the hub paired too; nothing is written" (hash tokena ostaje isti); `ical-feeds.service.spec.ts`: „an export feed is never ok while export is unavailable" (`expect(ICAL_EXPORT_ENABLED).toBe(false)`); tri `it.skip` testa čekaju uključenje izvoza | pokriveno |

## Ispravke koda

Nijedna. Kod u svih šest tačaka sprovodi odluku; nađene su samo praznine u dokazu (tačke 1, 3 i 4).

## Commit-i (po nalazu)

- `daed61f` tačke 3 i 4: `apps/hotel-api/src/ical/ical-licence.spec.ts`
- `3e3a391` tačka 1: `apps/hotel-api/src/ical/ical-reconciler.spec.ts`
- `11829c2` tačka 2: `apps/hotel-api/src/ical/ical-release.spec.ts`

## Šta nije moglo i brige

1. Novi testovi nisu izvršeni. `ical-licence.spec.ts` gradi `IcalSyncScheduler` sa lažnim zavisnostima i pretpostavlja da `runOnce` pre `pullsAllowed()` ne dira bazu ni `PropertyContext`; to važi u trenutnom kodu.
2. Povučena instalacija (revoked): `hotel-api` nema stanje „povučena". Odbijen heartbeat (403 `installation_revoked`) ne menja evaluaciju licence, pa povlačenje traje do kraja zakupa licence (tada EXPIRED i staje). Suspended i cancelled potpis staje odmah po učitavanju nove licence (keš evaluacije 60 s). Ako vlasnik misli na trenutno gašenje i pri povlačenju instalacije, to je izmena u `licence.service.ts`, ne u iCal kodu.
3. Istek licence ne briše blokove, ali `UnitBlocksService` i `UnitsService` proveravaju `isModuleEnabled('hotel.channels')`, koji je za EXPIRED `false`; recepcija tada može ručno da obriše kanalski blok (test „without hotel.channels in the licence the channel block is not stuck"). „Blokovi ostaju" znači da ih sistem ne uklanja, ne da su zaključani.
4. `ICAL_EXPORT_ENABLED` je konstanta u kodu, ne promenljiva okruženja; uključuje se izmenom koda (Taskovi 7 i 8).
5. Oznaka „zastarelo" na samom kalendaru (`calendar-grid`) nije proveravana; potvrđeni su lista feed-ova i baner (`ical-conflicts-banner`).
6. Pravi kanali (Booking.com, Airbnb, Expedia, Vrbo) nisu proveravani; tačka 1 u delu „šta znamo o kanalu" ostaje otvorena pitanje iz plana.
