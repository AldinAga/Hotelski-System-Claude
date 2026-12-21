# Nalazi nezavisnog pregleda PR-ova #8–#11 (licenca)

Datum: 2026-12-21. Grana `phase-review-findings` (iz `origin/master` ba54495).

Pregled je dao sedam nalaza. Svaki je popravljen u ovoj grani i ima test. Testovi su napisani, ali nisu pokrenuti:
na računaru nema `pnpm install`, pa prolaz i pad potvrđuje tek CI (GitHub Actions). Kolona „pada bez popravke"
kaže zašto test po svojoj konstrukciji pada na kodu pre popravke; mutacije nisu stvarno izvedene.

## 1. Stariji odgovor Admin Panela je mogao da pregazi noviji

Promena: `apps/hotel-hub/src/licensing/tenant-licence.service.ts`. Upis u `tenant_licence` je uslovan
(`ON CONFLICT … DO UPDATE … WHERE tenant_licence.answered_at <= EXCLUDED.answered_at`). Isto pravilo važi i za
keš u memoriji, za svaki ishod provere (odgovor, odbijanje, ispad): provera koja je počela ranije, a završila se
kasnije, ne menja ono što je kasnija provera već našla.

Test: `test/tenant-licence.e2e-spec.ts`, „an older answer that arrives after a newer one does not replace it".
Prva provera (počela u t1) se zadržava, druga (t2) dobija noviji odgovor, pa se prva pušta sa starijim. Pada bez
popravke na dva nezavisna mesta: bez uslova u SQL-u hub restartovan tokom ispada čita stariji red (i red u bazi ima
stare module); bez provere u memoriji isti proces u okviru 5 min vraća stariji odgovor.

## 2. Svaki ne-200 je držao tenanta otvorenim do `graceUntil`

Promena: `central-admin.client.ts` razlikuje vrstu greške. Novi `AdminPanelRejected` dobijaju 404, 422 i svaki
drugi 4xx osim 401/403/429, kao i 200 koji hub ne može da pročita. `tenant-licence.service.ts` tada zatvara tenanta
(`none`), upisuje to i u `tenant_licence` i ne prijavljuje ispad na `/health`. Ispad (poslednji `active` važi do
`graceUntil`) su još samo mreža, istek, 5xx, 429 i 200 `status: "error"`. Po odluci orkestratora (2026-12-21) 429
je prekid, a ne odbijanje (`AdminPanelThrottled`): stanje ostaje, a taj tenant (ne ceo token) se ponovo pita tek
posle 5 min plus nasumičnih 0–60 s (`random` je ubrizgan, pa je test deterministički). 401/403 ostaju kao do sada: odbijen token
huba, tenant zadržava poslednji odgovor po svom roku. Tabela „HTTP ishod → ponašanje huba" je u
`docs/contracts/admin-panel.md`, odeljak „Faza 3: hotel-hub pita za module tenanta".

Testovi (`test/tenant-licence.e2e-spec.ts`):

| Test | Pada bez popravke jer |
|---|---|
| „404 (deleted client) / 422 / an unreadable 200 closes a tenant whose licence runs 30 more days" | stari kod drži `active` do `graceUntil` (30 dana): prvi `toEqual(none)` pada |
| isti test, drugi poziv u okviru 5 min, javna ruta 403 i restart tokom kasnijeg ispada | proverava da keš i `tenant_licence` ne vraćaju stari `active` |
| „502 / 503 / 429 / a timeout is an outage: the active answer holds until graceUntil, then none" | čuva ponašanje koje mora da ostane: drži do `graceUntil - 1`, zatvara tačno u `graceUntil`; 429 bi kao odbijanje dao `none` |
| „429 backs off only that tenant, 5 minutes plus its own jitter" | bez razmaka tenant b (jitter 30 s) pita već posle 5 min (jedan zahtev više); razmak za ceo token bi zadržao i tenanta c |

Otvorena stavka (pretpostavka huba): da Centralni Admin za obrisanog ili opozvanog klijenta na
`/v1/licenses/check` vraća 404 (a ne 5xx) nije potvrđeno; to je pitanje za Centralni Admin.

## 3. Proba licenciranih ruta nije hvatala zamenu modula

Promena: `test/licensed-routes.e2e-spec.ts`. Umesto jednog tenanta sa sva četiri dodatka, po jedan tenant za svaki
dodatak (`hotel.core` i taj jedan modul). Modul rute se čita iz njenog `GATES` unosa, pa nema druge liste. Pravila
`GATES` nisu menjana.

Pada bez popravke: kad ruta traži drugi modul od onog u `GATES` (npr. `hotel.website` umesto
`hotel.booking_engine`), tenant sa samo jednim dodatkom dobija odbijanje i red „served" pada. Sa starim tenantom
koji je imao sve dodatke zamena je prolazila. Dodata je i provera da svaki dodatak ima svoju rutu i obrnuto.

## 4. Lista pinovanih ključeva u hubu bez trim-a, dve liste

Promena: lista `PRODUCTION_ROOT_PUBLIC_KEYS` je sada jedna, u `packages/hub-protocol/src/production-root.ts`
(paket od kog već zavise oba servisa, bez nove zavisnosti). Obe produkcione provere je čitaju kroz
`pinnedRootKeys()`: razmaci oko unosa se odsecaju, prazni unosi se ne broje. Lista samo od praznih unosa je prazna
lista, sa porukom koja imenuje listu. Dokumentacija (`docs/produkcija-*.md`) pokazuje na novi fajl.

Testovi: `apps/hotel-hub/src/production-guard.spec.ts` i `apps/hotel-api/src/production-guard.spec.ts`.

| Test | Pada bez popravke jer |
|---|---|
| hub: „trims the pinned list and drops blank entries" | hub je poredio netrimovan unos, pa ključ sa razmakom nije prolazio; `['', '  ']` je davalo „nisu produkcioni koren" umesto „nije upisan" |
| hotel-api: „drops blank pinned entries" | `['', '  ']` je imalo dužinu 2, pa je poruka pokazivala na koren, a ne na praznu listu |
| oba: „pins the one list in @hotel/hub-protocol" | lokalna lista u bilo kom servisu nije isti objekat |

## 5. Baner bez sata

Promena: `apps/hotel-web/src/components/licence-banner.tsx`. GRACE („radi bez ograničenja do …") i upozorenje
od 14 i 7 dana sada imaju i sat po vremenu objekta (`formatDateTime`), ne samo datum. Van samog nalaza: u
`lib/messages.ts` `safe_mode_blocked` više ne kaže „izmene nisu". Po `SAFE_MODE_ALLOWED` (`safe-mode.ts`, pročitan
ceo) odjava (`stay.check_out`), naplata (`folio.pay`), računi (`folio.document`) i zatvaranje dana
(`business_day.close`) i dalje rade, pa poruka kaže da nije dozvoljena ova radnja.

Testovi (`licence-banner.test.tsx`, `lib/api.test.ts`):

| Test | Pada bez popravke jer |
|---|---|
| GRACE i upozorenja od 14/7 dana očekuju `… 11:00` | stari tekst je imao samo datum |
| „GRACE shows the hour in the property zone" i upozorenje sa `23:30 UTC` | očekuju `4.11.2026 00:30` i `1.1.2027 00:30`: i stari kod i prikaz u UTC-u padaju |
| `safe_mode_blocked` | stari tekst „izmene nisu" |
| `not_renewed`, `invalid_licence`, `refused` iz `fetchLicence` (sa `nextAttemptAt`) i `refused` iz grane `ParentRefusal` heartbeat-a (bez `nextAttemptAt`) | samo pokrivenost: ova stanja su i ranije radila; testovi čuvaju tekst razloga i to da `refused` ne obećava sledeću proveru |

## 6. Produkcioni hub je radio kao staging

Promena: `infrastructure/docker/docker-compose.production.yml` dobija blok `hub-api` sa `HUB_ENV: production` i
`HUB_CENTRAL_ADMIN_URL: https://admin.ald1n.com`, i blok `hub-web` sa `HUB_ENV: production` (danas ga ne čita). U
`docs/produkcija-licenca.md` je nova „Go-live lista" (koren u jednoj listi, koren u oba env ključa, oba compose
fajla, `HOTEL_SECRET_KEY` i tokeni huba, kopija obe baze, provera posle starta); `docs/produkcija-hub.md` pokazuje na
nju.

Test: `apps/hotel-hub/src/production-compose.spec.ts` čita fajl kao tekst (bez YAML zavisnosti). Pada bez popravke:
fajl nije imao `hub-api`. Kontrola: isti čitač nalazi `HOTEL_ENV: production` u bloku `api`.

## 7. Lični podaci u izveštajima

Promena: `docs/reports/2026-12-21-licenca-istek.md` više nema IP adresu NAS-a, SSH ključ i nalog ni lokalnu
putanju do Admin Panel repoa. Isto je očišćeno u `2026-12-21-hub-produkcija.md`, `2026-12-21-licenca-produkcija.md`
i `2026-12-21-vendor-licensing-040.md`. Test nije kod: provera je pretraga izveštaja i diff-a grane po IP adresi,
`ssh`, nalogu i putanjama, plus gitleaks.

## Gitleaks

`gitleaks detect --no-banner --redact --log-opts "origin/master..HEAD"`, 2026-12-21: „no leaks found"
za sve commitove grane, i posle poslednjeg. Diff grane je pretražen i po IP adresi NAS-a, `ssh -i`, nalogu i
lokalnim putanjama: nijedan dodat red ih nema.

## Šta je ostalo

- Zatvoren tenant (`none`) se upisuje u `tenant_licence` i prepisuje poslednji dobar red; ostaje zatvoren i kroz
  kasniji ispad (odluka orkestratora 2026-12-21). Rizik: 404 od proksija (npr. HTML stranica) zatvara i tenanta sa
  plaćenom licencom do sledećeg pravog odgovora.
- 429 se na `/health` vidi kao ispad („Centralni admin nije dostupan"), iako Admin Panel odgovara.
- `apps/hotel-hub/src/licensing/central-admin.client.ts` dira i paralelna grana `phase-hub-signed-check`: nove
  klase `AdminPanelRejected` i `AdminPanelThrottled`, linije statusa (5xx / 429 / ostali ne-200), tri mesta koja bacaju grešku za telo odgovora,
  nov `case 'error'` i komentari. `test/fake-central-admin.ts` nije menjan. Očekivati konflikt pri spajanju.
- 200 `status: "error"` je i dalje ispad (greška kataloga u Centralnom Adminu, ne tenanta); zadatak to nije imenovao.
- IP adresa NAS-a ostaje u `docs/produkcija-*.md`, ugovorima i test fajlovima (staging vrednosti u testovima); ova
  grana nije dodala nijednu.
