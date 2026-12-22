# Nalazi nezavisnog pregleda PR-ova #8–#11 (licenca)

Datum: 2026-12-21. Grana `phase-review-findings`, rebase na `origin/master` 0979048 (spojen PR #14, potpisana
provera licence). U svemu što je potpis, `verified`, migracija `0009`, poruke i lažni Centralni Admin važi #14;
ova grana dodaje samo ono što #14 nema.

Pregled je dao sedam nalaza. Svaki je popravljen u ovoj grani i ima test. Testovi su napisani, ali nisu pokrenuti:
na računaru nema `pnpm install`, pa prolaz i pad potvrđuje tek CI (GitHub Actions). Kolona „pada bez popravke"
kaže zašto test po svojoj konstrukciji pada na kodu pre popravke; mutacije nisu stvarno izvedene.

## 1. Stariji odgovor Admin Panela je mogao da pregazi noviji

Stanje posle spajanja (#18, master `92dd4a3`). Prvobitni opis ovog nalaza (uslov sa `<=` i test sa dve provere u
jednom procesu) više ne važi. Promena: `apps/hotel-hub/src/licensing/tenant-licence.service.ts`. Redosled određuje
potpisan `issued_at` (`answered_at`). Upis u `tenant_licence` je uslovan: red se prepisuje kad nije `verified`, kad
je novi `issued_at` strogo kasniji, kad je vreme jednako a stari red `active` a novi nije, i kad je red datiran više
od `MAX_CLOCK_SKEW_MS` posle sata huba. Isto pravilo (`supersedes`) važi u memoriji. Po tenantu je u toku najviše
jedna provera, a neuspela provera drži najnoviji odgovor između keša i baze.

Testovi (`test/tenant-licence.e2e-spec.ts`, opis „which answer is in force"): „one check per tenant in flight",
„a failed check (429, 503) holds the newest answer known", „latency inversion", „an equal issued_at" (oba
redosleda), „a verified row dated ahead of the hub", i van tog opisa „the conditional upsert still replaces an
unverified row from before 0009". Mutacije na lokalnim granama `mut/hub-catch-stale`, `mut/hub-tie` i
`mut/hub-inflight` treba da obore drugi, četvrti (redosled „suspended, then active") i prvi test.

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
   dok tenanti postoje, a nijedan nema proveren red. Uslov „posle neuspele provere u tom procesu" je zamenjen u
   follow-up-u (dole): 3 min posle starta je 200, posle toga 503 i bez saobraćaja, a hub sam proverava jednog tenanta.
   Testovi: 401/403 test traži 503, „licence_never_verified" i testovi startnog roka.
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

## Follow-up posle spajanja #18 (grana `phase-followup`)

Po jedan commit po temi. Nalazi sa izmenom ponašanja imaju test koji pada na kodu pre izmene: držanje kroz 429 i sat
unazad (A1, A4), startni rok i provera pri startu (A2), budžet šetnje ključeva (A5), `HubNotConfigured` i upozorenje
za `installationId` (A6), `CheckRejected` i NaN sat (B), isključivanje izveštaja o padu, kapa poslatih redova, 404
bez koda i telo `null` u `publish-release` (C). Testovi iz A3 (supersedes u memoriji, sat unazad u `modules()`, red
pre `0010`, gornja granica jittera, redosled težine) i testovi za 404 provere i `GET /v1/keys` 500 sa `keySets`
**prolaze i na starom kodu**: čuvaju postojeće ponašanje i padaju tek na mutaciji (npr. bez uslova za red ispred
sata u `supersedes`, bez `now < checkedAt` u `modules()`, `received_at` null čitan kao 0, jitter bez donje ili gornje
granice, `if (status === 404) return none`, čitanje tela na 500).

Pravilo za 429 (posle pregleda #19): kroz razmak posle 429 drži se samo `active` odgovor **bez datuma**
(`graceUntil` i `currentPeriodEnd` prazni), i to samo ako je važio ili je prestao da važi manje od 5 min pre te
provere, i najviše 1 h od prijema tog odgovora (`MAX_THROTTLE_HOLD_MS`), ma koliko 429 došlo zaredom. Odgovor sa
datumom važi po svom roku i 429 ga ne produžava preko `graceUntil`, niti oživljava kad je rok već prošao. Tihi sajt
bez zahteva duže od 5 min ostaje `none` kroz razmak, kao kod ispada. `seq_out_of_range` posle vraćanja baze centra se
ne popravlja sam; ručni postupak je u `docs/produkcija-licenca.md`.

### Ispravke posle pregleda #19

1. 429 drži samo odgovor bez datuma (`held()` gleda `heldUntil` samo kad je `holdsUntil` prazan). Testovi koji padaju
   na starom kodu: „a 429 does not hold an answer with graceUntil past its graceUntil" (stari kod je držao do
   `retryAt`, 85 min) i „a 429 does not revive an answer whose graceUntil ran out just before it". Uz njih „a 429
   after a signed suspended keeps it suspended" i granica od 10 min za odgovor bez datuma (čuvaju ponašanje).
2. Plafon lanca 429: `heldUntil` najviše prijem + 1 h. Pada na starom kodu: „a chain of short 429s" i izmenjen „a 429
   with a long Retry-After … at most an hour from its receipt".
3. Proba pri startu: pokriveni su `onApplicationBootstrap` i interval (lažni tajmeri). Proba sada preskače prozor keša
   (interval je jednak kešu, pa bi otkucaj padao tik unutar prozora), preskače tenante u razmaku posle 429 i bira
   tenanta sa najstarijom proverom umesto uvek prvog po id-u. Padaju na starom kodu: „the probe takes the tenant
   checked longest ago" i „a tenant in its 429 backoff does not hold the probe away". Test povezivanja prolazi i na
   starom kodu (pada bez `setInterval`).
4. Startni rok meri `performance.now()` (zamenljiv `uptime()`), ne sat zida. Test „the startup grace runs on a
   monotonic clock" ne prevodi se na starom kodu.
5. Provere svežine su u `staleness()`; test proverava NaN u svakom operandu, i grananje `expired` posebno (kroz klijent
   ga NaN sat nikad ne dostiže).
6. Redosled težine sada pokriva svih šest vrsta, a red pre `0010` granicu prozora (`LICENCE_CACHE_MS - 60 s`).
   Oba prolaze i na starom kodu.
7. Dokumenti: ovaj odeljak je izmešten iz numerisane liste, opis pravila za 429 je ispravljen ovde i u ugovoru,
   `produkcija-hub.md` upućuje „gore" na prvo puštanje.
8. `publish-release`: 2xx sa telom `null`, `[]`, `7` ili tekstom nije objava. Ponašanje je već bilo ispravno; test ga
   čuva.
9. `deploy.sh` posle starta čeka 240 s i jednom čita `/health` huba (opis u `produkcija-hub.md`, „Provera posle
   starta"). Skripta nije pokretana.

## Posle spajanja #19 (grana `phase-probe-fix`)

1. Proba pri startu i na 5 min radi i kad proverenih redova ima (jedan tenant po otkucaju, najdavnije proveren), pa
   se odbijen token ili nepodešen hub vidi bez saobraćaja. Pada na starom kodu: „the probe still checks a tenant when
   verified rows exist".
2. `deploy.sh` odbija nenumerički ili prekratak `POST_GRACE_WAIT` (ispod 180 s, osim `0`) pre nego što dira NAS.
   Provera je u `infrastructure/nas/hub-health.sh`: prolazi samo 200 sa tačno `{"status":"ok"}`, a pada i kad se
   `hub-api` restartovao tokom čekanja. Test `apps/hotel-api/test/hub-health.spec.ts` (lažni docker i curl) pada na
   starom kodu jer skripte nije bilo. Nije pokretano na NAS-u.
3. Kozmetika: naslov testa, svih šest poruka na `/health` u ugovoru, startni rok onako kako ga kod radi, rečenica u
   izveštaju rebase-a.
4. Dve zaštite za „429 drži samo odgovor bez datuma" pokrivaju jedna drugu, pa ih e2e ne razlikuje. Uslov je
   izdvojen u `throttleHold()`, a `held()` je izvezen; `tenant-licence.hold.spec.ts` ih proverava posebno.
   Mutacije (nisu pokretane):
   - (M1) u `throttleHold()` obrisati `|| last.holdsUntil !== null`: pada „throttleHold never holds an answer with
     dates" (vraća prijem + 1 h umesto `undefined`);
   - (M2) u `held()` obrisati `entry.holdsUntil === null &&`: pada „held() ignores heldUntil on an answer with dates"
     (`active` u trenutku `holdsUntil`).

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
- `/health` posle follow-up-a: prva 3 min posle starta licencne greške su 200 sa razlogom u telu, posle toga 503.
  Hub sam proverava jednog tenanta pri startu i na 5 min (posle #19 i kad proverenih redova ima), pa se 503 povlači bez
  saobraćaja.
- Povratak na stariju sliku posle migracija `0009` i `0010`: `docs/produkcija-hub.md`, odeljak „Licenca tenanata:
  prvo puštanje, povratak slike i povučen ključ".
- Redovi upisani pre `0010` imaju `answered_at` po satu huba. Ako sat Centralnog admina kasni, prvi odgovor posle
  deploy-a može da izgubi od tog reda u jednom prozoru od 5 min.
- IP adresa NAS-a ostaje u `docs/produkcija-*.md`, ugovorima i test fajlovima (staging vrednosti u testovima); ova
  grana nije dodala nijednu.
