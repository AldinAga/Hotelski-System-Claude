# Nalazi nezavisnog pregleda PR-ova #8–#11 (licenca)

Datum: 2026-12-21. Grana `phase-review-findings`, rebase na `origin/master` 0979048 (spojen PR #14, potpisana
provera licence). U svemu što je potpis, `verified`, migracija `0009`, poruke i lažni Centralni Admin važi #14;
ova grana dodaje samo ono što #14 nema.

Pregled je dao sedam nalaza. Svaki je popravljen u ovoj grani i ima test. Testovi su napisani, ali nisu pokrenuti:
na računaru nema `pnpm install`, pa prolaz i pad potvrđuje tek CI (GitHub Actions). Kolona „pada bez popravke"
kaže zašto test po svojoj konstrukciji pada na kodu pre popravke; mutacije nisu stvarno izvedene.

## 1. Stariji odgovor Admin Panela je mogao da pregazi noviji

Promena: `apps/hotel-hub/src/licensing/tenant-licence.service.ts`. Upis u `tenant_licence` je uslovan
(`ON CONFLICT … DO UPDATE … WHERE NOT tenant_licence.verified OR tenant_licence.answered_at <= EXCLUDED.answered_at`):
nepotvrđen red od pre `0009` se uvek prepisuje, potvrđen samo novijim odgovorom. Isto pravilo važi i za
keš u memoriji, za svaki ishod provere (odgovor, odbijanje, ispad): provera koja je počela ranije, a završila se
kasnije, ne menja ono što je kasnija provera već našla.

Test: `test/tenant-licence.e2e-spec.ts`, „an older answer that arrives after a newer one does not replace it".
Prva provera (počela u t1) se zadržava, druga (t2) dobija noviji odgovor, pa se prva pušta sa starijim. Pada bez
popravke na dva nezavisna mesta: bez uslova u SQL-u hub restartovan tokom ispada čita stariji red (i red u bazi ima
stare module); bez provere u memoriji isti proces u okviru 5 min vraća stariji odgovor. Drugi test, „the conditional
upsert still replaces an unverified row from before 0009", pada ako uslov zaboravi `NOT verified`: red sa
`answered_at` u 2099 bi ostao nepotvrđen.

## 2. Kada se tenant zatvara

Prvobitna popravka (`AdminPanelRejected`: 404, 422 i nečitljiv 200 zatvaraju tenanta) je **uklonjena** po
usklađenom pravilu orkestratora (2026-12-21): tenanta zatvara samo potpisan `none`, `suspended` ili `expired`. Sve
ostalo je ispad i drži poslednje provereno stanje do `grace_until`: 401/403 (uz glasan alarm na `/health` i u logu,
iz #14), 404 (Centralni Admin nema 404 za klijenta; nepoznat ispravan UUID je potpisan `none`), 422
(`SignedCheckUnsupported` iz #14), 429, 5xx, mreža, istek, nepotpisan ili nevažeći odgovor. Novo u odnosu na #14 je
samo 429: `AdminPanelThrottled` u `central-admin.client.ts`, razmak 5 min plus nasumičnih 0–60 s samo za tog
tenanta (`random` je ubrizgan u `TenantLicenceService`, pa je test deterministički) i posebna poruka na `/health`
(„Centralni admin ograničava broj provera (429) N h …"). Tabela „ishod → ponašanje huba" je u
`docs/contracts/admin-panel.md`, odeljak „Faza 3: hotel-hub pita za module tenanta".

Testovi (`test/tenant-licence.e2e-spec.ts`):

| Test | Pada na starom kodu jer |
|---|---|
| „404 / 502 holds the last verified answer until graceUntil, also after a restart, then none" | prvobitna popravka ove grane zatvarala je tenanta na 404; na #14 prolazi (čuva pravilo) |
| „429 holds the state and backs off only that tenant, 5 minutes plus its own jitter" | na #14: tenant b (jitter 30 s) pita već posle 5 min, a `/health` kaže „nije dostupan"; razmak za ceo token bi zadržao i tenanta c |

422 i 401/403 pokrivaju postojeći testovi iz #14.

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

## Drugi krug: pregled #18

Sedam nalaza pregleda ovog PR-a, svaki u novom commitu na vrhu grane (bez rebase-a i amend-a). Testovi su napisani,
ali nisu pokrenuti na računaru i nisu provereni mutacijom; za svaki je navedeno zašto pada na kodu pre popravke.

1. **Trka keša (visok).** Neuspela provera je gradila zadržano stanje iz zastarelog snimka, pa je 429 ili 5xx mogao da
   vrati `active` posle novijeg potpisanog `suspended`. Sada je po tenantu u toku najviše jedna provera (single flight),
   a neuspela provera drži najnoviji odgovor između keša ovog procesa i `tenant_licence`. Testovi: „one check per
   tenant in flight" (drugi pozivalac je dobijao svoj 429 i `active`) i „a failed check (429, 503) holds the newest
   answer known" (drugi proces huba je zadržavao svoj stari `active`; proverava i restart).
2. **Redosled po `issued_at` (srednji).** `CheckAnswer.issuedAt` je potpisan `payload.issued_at`; on je `answered_at`.
   Vreme prijema po satu huba je novo polje `received_at` (migracija `0010`) i meri 5 min keša. Kod jednakog
   `issued_at` zatvarajući odgovor zamenjuje `active`, nikad obrnuto. Red datiran više od `MAX_CLOCK_SKEW_MS` posle
   sata huba ne blokira upis; sat huba koji se vratio unazad pokreće novu proveru. Testovi: „latency inversion",
   „an equal issued_at" (oba redosleda) i „a verified row dated ahead of the hub"; stari kod je redosled vodio po
   satu huba i pustio kasniji upis kod jednakog vremena.
3. **`/health` (srednji).** 503 `credential_refused` dok Centralni admin odbija token, i 503 `licence_never_verified`
   dok tenanti postoje, a nijedan nema proveren red posle neuspele provere u tom procesu. Odluka: bez tenanta i pre
   prve provere ostaje 200 (nov hub i deploy bez saobraćaja nisu greška). Go-live korak 6 to opisuje. Testovi: 401/403
   test sada traži 503, novi test „licence_never_verified" (stari kod je vraćao 200).
4. **Stanje ispada (srednji).** Ispad se vodi po tenantu, poruka je za najteži ishod, obrisan tenant ne drži `/health`.
   429 poštuje `Retry-After` (najviše 1 h), i na `GET /v1/keys`. Fake Centralni admin dobio je opciono polje
   `headers` (aditivno). Testovi: „outage state is per tenant", „a 429 with Retry-After", i u `signed-check`
   „429 on GET /v1/keys", „retryAfterMs", „carries the signed payload.issued_at".
5. **Testovi.** Gornja granica jittera koristi `THROTTLE_JITTER_MS`; oba guard speca proveravaju podrazumevanu listu
   kroz `jest.doMock('@hotel/hub-protocol')`; `production-compose.spec` čita ključ i vrednost u `environment:` bloka
   tog servisa (sintetički primer sa `HUB_ENV: production` pod drugim ključem mora da ne prođe); `safe_mode_blocked`
   se proverava kroz `messageFor` sa kodom kakav šalje API, prema tekstu.
6. **Compose.** `hub-web` postoji u osnovnom fajlu; spec proverava da svaki servis dopune postoji u osnovi. Dopuna
   prazni `HUB_PAYMENT_PROVIDER` i `HUB_PAYMENT_MOCK_SECRET` za `hub-api`.
7. **Lični podaci.** Iz `2026-12-21-licenca-istek.md` uklonjeni su prefiks instalacije i ime kontejnera
   (`<kontejner>`).

Predlog za mutacije (nisu pokretane): (a) u `refresh()` catch vratiti `entry ?? stored()` umesto najnovijeg od keša i
baze: mora pasti „a failed check (429, 503)"; (b) u `store()` zameniti `answered_at < EXCLUDED.answered_at` sa `<=`
i obrisati uslov za jednako vreme: mora pasti „an equal issued_at (suspended, then active)"; (c) u `modules()` obrisati
`inflight` (svaki poziv svoj `refresh`): mora pasti „one check per tenant in flight".

## Gitleaks

`gitleaks detect --no-banner --redact --log-opts "origin/master..HEAD"`, 2026-12-21: „no leaks found"
za sve commitove grane, i posle poslednjeg. Diff grane je pretražen i po IP adresi NAS-a, `ssh -i`, nalogu i
lokalnim putanjama: nijedan dodat red ih nema.

## Šta je ostalo

- Potpisan `none` se upisuje preko poslednjeg dobrog reda i ostaje kroz kasniji ispad (iz #14, odluka orkestratora).
- 401/403 drži tenante do `grace_until`: pogrešan token koji niko ne popravi ostavlja hotele otvorene do kraja
  grace-a, uz alarm na `/health` i u logu.
- U `central-admin.client.ts` ova grana dodaje klasu `AdminPanelThrottled` sa `Retry-After`, 429 na proveri i na
  `GET /v1/keys`, i `issuedAt` u odgovoru.
- `/health` 503 ne zaustavlja deploy: provere su lenje i stanje je u memoriji, pa je hub posle starta 200, a
  kontejner postaje `unhealthy` tek posle prve neuspele provere tenanta.
- Redovi upisani pre `0010` imaju `answered_at` po satu huba. Ako sat Centralnog admina kasni, prvi odgovor posle
  deploy-a može da izgubi od tog reda u jednom prozoru od 5 min.
- IP adresa NAS-a ostaje u `docs/produkcija-*.md`, ugovorima i test fajlovima (staging vrednosti u testovima); ova
  grana nije dodala nijednu.
