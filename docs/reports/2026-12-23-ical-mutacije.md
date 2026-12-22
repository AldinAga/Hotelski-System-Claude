# Faza 4i: priprema mutacionih dokaza (iCal uvoz)

Nadoknada za odeljak „Šta nije provereno" iz `2026-12-20-faza-4i-izvestaj.md`. Ovde je samo priprema: nijedna mutacija nije
pokrenuta (na ovom računaru nema testova ni baze), a testovi nisu menjani. Kolona „procena" je dobijena čitanjem koda i
testova: „zavisi" znači da imenovani test stvarno čita ono što mutacija menja; „ne zavisi" je nalaz (nijedan test ne pada).
Prava presuda je CI.

## Kako se pokreće

```
node scripts/apply-mutation-4i.mjs --check        # svaka zamena nalazi svoj string tačno jednom (provereno: 70 od 70)
node scripts/apply-mutation-4i.mjs M5             # primeni jednu mutaciju (greška i bez upisa ako string nije nađen tačno jednom)
node scripts/apply-mutation-4i.mjs --files M5     # koje fajlove menja; povratak: git checkout -- <ti fajlovi>
node scripts/apply-mutation-4i.mjs --list
```

Jedna mutacija je jedna naredba, jedan commit i jedan CI run po id-ju; povratak je `git checkout` tih fajlova. Mutacije
M1–M14, M18–M19, M22–M34 pokrivaju čisti unit testovi bez baze (`safe-fetch.spec.ts`, `ical-release.spec.ts`), pa mogu u
jednoj petlji unutar jednog joba (primeni, pokreni samo taj spec, zabeleži, vrati). Ostale traže bazu (e2e).

Skraćenice testova: **SF** `apps/hotel-api/src/ical/safe-fetch.spec.ts`, **REL** `src/ical/ical-release.spec.ts`,
**FE** `test/ical-feeds.e2e-spec.ts`, **SY** `test/ical-sync.e2e-spec.ts`, **CV** `test/ical-convert.e2e-spec.ts`,
**CAL** `test/ical-calendar.e2e-spec.ts`, **LR** `test/licensed-routes.e2e-spec.ts`, **LG** `src/licensing/licence.guard.spec.ts`.
Redovi su u `apps/hotel-api/src/ical/` osim gde piše drugačije.

## (a) SSRF, `safe-fetch.ts`

| id | fajl:red | izmena | test koji mora pasti | procena |
|---|---|---|---|---|
| M1 | safe-fetch.ts:37 | uklonjen opseg `10.0.0.0/8` | SF `isPublicAddress` „nije javna: 10.0.0.1", „::ffff:10.0.0.1"; „razrešavanje imena" `[javna, privatna]` (PRIV je 10.0.0.5) | zavisi |
| M2 | safe-fetch.ts:39 | uklonjen `127.0.0.0/8` | SF „nije javna: 127.0.0.1", „::ffff:127.0.0.1", „64:ff9b::7f00:1"; `checkIcalUrlShape` „https://127.0.0.1" | zavisi |
| M3 | safe-fetch.ts:40 | uklonjen `169.254.0.0/16` (metadata) | SF „nije javna: 169.254.169.254", „2002:a9fe:a9fe::" | zavisi |
| M4 | safe-fetch.ts:44 | uklonjen `192.168.0.0/16` (LAN) | SF „nije javna: 192.168.1.199"; `checkIcalUrlShape` LAN; FE „webcal:// … a LAN address are 422" | zavisi |
| M5 | safe-fetch.ts:131 | grana 6to4 `2002::/16` isključena | SF „nije javna: 2002:a00:1::1", „2002:7f00:1::", „2002:c0a8:1c7::1" | zavisi |
| M6 | safe-fetch.ts:127 | grana NAT64 `64:ff9b::/96` isključena | SF „nije javna: 64:ff9b::a00:1", „64:ff9b::7f00:1" | zavisi |
| M7 | safe-fetch.ts:59 | uklonjen lokalni NAT64 `64:ff9b:1::/48` | SF „nije javna: 64:ff9b:1::1", „64:ff9b:1::808:808" | zavisi |
| M8 | safe-fetch.ts:126 | grana IPv4-mapped isključena | SF „nije javna: ::ffff:10.0.0.1", „::ffff:7f00:1", „::ffff:192.168.1.199"; „IPv4-mapped privatna" | zavisi |
| M9 | safe-fetch.ts:158 | provera IP literala u `checkIcalUrlShape` isključena | SF `checkIcalUrlShape` „192.168.1.199 / 127.0.0.1 / [::1] / 2130706433 / 0x7f.1" (očekuju `address_not_public`); FE „lan" slučaj | zavisi |
| M10 | safe-fetch.ts:342 | provera razrešenih adresa samo za prvu | SF „razrešavanje imena" `[javna, privatna]` (zahtev ne sme da ode) | zavisi |
| M11 | safe-fetch.ts:342 | provera razrešenih adresa uklonjena | SF „razrešavanje imena" svih 5 slučajeva (0.0.0.0, ::, mešane, mapped); „302 na ime koje se razrešava u privatnu adresu"; SY „a refused address" (Pi-hole 0.0.0.0) | zavisi |
| M12 | safe-fetch.ts:326 | oblik URL-a se proverava samo za prvi zahtev | SF „302 na http://: scheme_not_https", „302 na drugi port i na kredencijale", „302 na https://10.0.0.1" | zavisi |
| M13 | safe-fetch.ts:347 | `>` umesto `>=` (4 preusmerenja) | SF „četiri preusmerenja: too_many_redirects" (traži tačno 4 poziva) | zavisi |
| M14 | safe-fetch.ts:254 | zahtev bez `lookup` kuke (DNS rebinding) | SF „lookup kuka predata request-u vraća samo proverenu adresu"; SY svi (lažni transport zove `options.lookup`) | zavisi |
| M15 | ical.constants.ts:25 | `ICAL_TIMEOUT_MS` 15 s → 30 s | SF „server koji ne odgovara 15 s", „telo koje ne stiže 15 s", „ukupni rok od 15 s" (oba) | zavisi |
| M16 | safe-fetch.ts:372 | uklonjen `Promise.race` sa tajmerom (nema ukupnog roka) | SF „ukupni rok od 15 s: lanac od 3 preusmerenja po 5 s", „telo koje kaplje" | zavisi (pada po jest timeout-u, ne po assert-u) |
| M17 | safe-fetch.ts:343 | uklonjena provera `timedOut` posle razrešavanja imena | nijedan: „timeout je za ceo poziv" ima resolver koji se nikad ne završava | **ne zavisi** |
| M18 | safe-fetch.ts:290 | telo `>=` umesto `>` granice 2 MiB | SF „telo od tačno 2 MiB prolazi" | zavisi |
| M19 | safe-fetch.ts:279 | provera `Content-Length` uklonjena | SF „Content-Length veći od granice: too_large pre čitanja tela" (telo je 1 bajt) | zavisi |
| M20 | safe-fetch.ts:238 | uklonjena provera adrese u `lookup` kuki | nijedan: kuka dobija adresu koja je već prošla `isPublicAddress` u `run`; testovi je zovu samo sa javnom | **ne zavisi** (redundantan sloj po konstrukciji) |
| M21 | safe-fetch.ts:253 | `rejectUnauthorized: false` u opcijama zahteva | nijedan: testovi proveravaju `hostname`, `port`, `protocol`, `method`, `path`, `headers`, `lookup`; ne i TLS opcije | **ne zavisi** |

## (c) Pravila oslobađanja, `ical-release.ts` i `ical.constants.ts`

| id | fajl:red | izmena | test koji mora pasti | procena |
|---|---|---|---|---|
| M22 | ical-release.ts:105 | `>` umesto `>=` (treba 3 izostanka) | REL „događaj nestane iz nepraznog feed-a: prvi put ne, drugi put posle 60 min da"; „izostanak A pa 59 min" | zavisi |
| M23 | ical.constants.ts:14 | `ICAL_RELEASE_AFTER_MISSES` 2 → 1 | nijedan, a mutacija je ekvivalentna: prvi izostanak postavlja `firstMissingAt = sada`, pa vremenski prag od 60 min nikad ne prođe pri prvom izostanku. Prag izostanaka je u praksi suvišan | **ne zavisi** |
| M24 | ical-release.ts:105 | vremenski prag izostanka `>` umesto `>=` | REL „izostanak A pa 59 min" (treće povlačenje tačno na 60), „događaj nestane … drugi put posle 60 min" | zavisi |
| M25 | ical-release.ts:105 | vremenski prag izostanka uklonjen | REL „dva ručna osvežavanja u 3 min posle nestanka"; SY „… twice over 60+ min" (miss 2 posle 30 min) | zavisi |
| M26 | ical.constants.ts:16 | `ICAL_EMPTY_CONFIRM_PULLS` 3 → 2 | REL „dva prazna povlačenja u 90 min: ništa"; „tri prazna: drugo na 60 min ne oslobađa" | zavisi |
| M27 | ical-release.ts:90 | `>` umesto `>=` na broju praznih (treba 4) | REL „tri prazna: drugo na 60 min ne oslobađa, treće tačno na 60 min oslobađa" | zavisi |
| M28 | ical-release.ts:90 | vremenski prag praznog feed-a `>` umesto `>=` | REL „tri prazna: … treće tačno na 60 min oslobađa", „vremenska granica" | zavisi |
| M29 | ical-release.ts:90 | vremenski prag praznog feed-a uklonjen | REL „tri prazna povlačenja do 59 min: nema oslobađanja", „vremenska granica" (tri u 30 min) | zavisi |
| M30 | ical.constants.ts:18 | `ICAL_RELEASE_MIN_MINUTES` 60 → 30 | REL „izostanak A pa 59 min", „tri prazna povlačenja do 59 min" | zavisi |
| M31 | ical-release.ts:84 | neispravno telo (`clean=false`) se broji kao izostanak | REL „clean false sa praznim telom", „clean false: novi događaj dodat, nestali ne broji"; SY „a body with a skipped event and then 304" | zavisi |
| M32 | ical-release.ts:44 | 304 ne nasleđuje nečistoću tela | REL „200 clean:false izostavlja A, pa dva 304 … A se ne oslobađa"; SY „a body with a skipped event and then 304" | zavisi |
| M33 | ical-release.ts:54 | `>=` na `e.to > today` (završen događaj ostaje) | REL „prošao događaj: nije u released, ispada iz next", „prošao događaj kad je feed prazan" | zavisi |
| M34 | ical-release.ts:42 | neuspelo povlačenje oslobađa sve | REL „failed između dva izostanka ne resetuje i ne povećava brojač", „failed usred praznih…"; SY „five errors: … the block stays" | zavisi |

## (d) Licenca i modul

| id | fajl:red | izmena | test koji mora pasti | procena |
|---|---|---|---|---|
| M35 | ical-sync.scheduler.ts:204 | posao ne proverava licencu | SY „expired licence (safe mode …): the job stops", „hard lock after expiry", „a licence without hotel.channels: runOnce does not pull" | zavisi |
| M36 | ical-sync.scheduler.ts:141 | `refreshNow` ne proverava licencu | SY oba „expired…" i „hard lock…" kroz `job.refreshNow(feedId)` → `licence_expired_refresh` (ruta je već odbijena guardom, zato test zove servis direktno) | zavisi |
| M37 | ical-sync.scheduler.ts:198 | `pullsAllowed` ignoriše `allowed` | isti SY testovi kao M35 i M36 | zavisi |
| M38 | licensing/safe-mode.ts:47 | `ical.refresh` vraćen u `SAFE_MODE_ALLOWED` | LG (lista zabranjenih akcija sadrži `ical.refresh`); SY „expired licence": `[403, 'safe_mode_blocked']` | zavisi |
| M39 | ical-feeds.service.ts:18 | `ICAL_MODULE` je `hotel.core` | LR „every /ical/* route … on hotel.channels"; FE „without hotel.channels in the licence every route is 403 module_not_licensed" | zavisi |
| M40 | ical-feeds.controller.ts:52 | refresh nosi `ical.view` | LR (tačna akcija); SY „expired licence" (`safe_mode_blocked`) | zavisi |
| M41 | ical-feeds.controller.ts:28 | create nosi `ical.view` | LR; FE „safe mode: GET is 200, every change is 403" | zavisi |
| M42 | ical-conflicts.controller.ts:27 | resolve nosi `ical.view` | LR; CAL „siguran režim: … zatvaranje stavke je 403 safe_mode_blocked" | zavisi |
| M43 | ical-convert.controller.ts:17 | convert nosi `ical.view` | LR; CV „safe mode (spec 9, no new reservations)" | zavisi |

## (e) Uloge

| id | fajl:red | izmena | test koji mora pasti | procena |
|---|---|---|---|---|
| M44 | ical-feeds.controller.ts:19 | GET feed-ova i za `housekeeping` | FE „receptionist reads (200) … housekeeping cannot read" | zavisi |
| M45 | ical-feeds.controller.ts:27 | POST i za `receptionist` | FE isti test (4 odbijanja `forbidden_role`) | zavisi |
| M46 | ical-feeds.controller.ts:34 | PATCH i za `receptionist` | FE isti test | zavisi |
| M47 | ical-feeds.controller.ts:42 | DELETE i za `receptionist` | FE isti test | zavisi |
| M48 | ical-feeds.controller.ts:59 | rotate i za `receptionist` | FE isti test (rotate bi vratio 409 `ical_export_unavailable`, ne 403) | zavisi |
| M49 | ical-feeds.controller.ts:51 | refresh i za `housekeeping` | SY „refresh twice within 60 s … housekeeping 403" | zavisi |
| M50 | ical-convert.controller.ts:16 | convert i za `housekeeping` | CV „housekeeping is 403 forbidden_role" | zavisi |
| M51 | ical-conflicts.controller.ts:17 | GET konflikata i za `housekeeping` | CAL „receptionist vidi listu, housekeeping 403" | zavisi |
| M52 | ical-conflicts.controller.ts:26 | resolve i za `housekeeping` | CAL „Otkazano na kanalu?: … " (korak sa housekeeping 403) | zavisi |

## (f) Obim po jedinici, kanalu i objektu

Instalacija ima tačno jedan objekat (`property_singleton`, `property-context.spec.ts`), pa nema testa sa dva objekta i
predikat `property_id` ne može da se dokaže mutacijom (M57).

| id | fajl:red | izmena | test koji mora pasti | procena |
|---|---|---|---|---|
| M53 | ical-feeds.service.ts:418 | brisanje feed-a uzima blokove i drugih jedinica | FE „deleting an import: its events go, the nights only it held are given back" (blok `otherUnit` mora ostati) | zavisi |
| M54 | ical-feeds.service.ts:418 | brisanje uzima i blokove drugog kanala | isti FE test (`bookingOnly` mora ostati) | zavisi |
| M55 | ical-feeds.service.ts:420 | brisanje uzima i završene blokove | isti FE test (`ended` mora ostati kao istorija) | zavisi |
| M56 | ical-sync.scheduler.ts:227 | posao povlači i feed neaktivne jedinice | SY „a backlog of 25 due feeds … a feed of an inactive unit is skipped" | zavisi |
| M57 | ical-feeds.service.ts:153 | lista feed-ova bez `property_id` | nijedan, a mutacija je ekvivalentna (u bazi može biti samo jedan objekat) | **ne zavisi** (ekvivalentna) |

## (g) Curenje tajne

| id | fajl:red | izmena | test koji mora pasti | procena |
|---|---|---|---|---|
| M58 | ical-feeds.service.ts:210 | audit `feed_create` nosi pun URL | FE „the secret part is in no text column of audit_log, hub_outbox or outbox_message" | zavisi |
| M59 | ical-feeds.service.ts:397 | poruka greške ponavlja URL | isti FE test (odbijen `http://` URL) i „webcal:// … 422" (`not.toContain(SECRET_PATH)`) | zavisi |
| M60 | ical-feeds.service.ts:171 | `url_host` čuva ceo URL | FE „GET returns urlHost and no secret part" (`urlHost` mora biti host) | zavisi |
| M61 | ical-feeds.service.ts:172 | create čuva URL otvoreno | FE „GET returns urlHost …" (`url_enc` ne sme sadržati tajnu; `secretBox.open` mora vratiti URL) | zavisi |
| M62 | ical-feeds.service.ts:238 | PATCH čuva novi URL otvoreno | nijedan: posle PATCH-a nijedan test ne čita `url_enc`, a skeniranje tajne ne obuhvata tabelu `ical_feed`; ni jedno povlačenje ne sledi posle promene adrese | **ne zavisi** |
| M63 | ical-sync.scheduler.ts:279 | posao upisuje URL u log | SY „a pull, a failed pull and a refused address log only the feed id, a code and a count" | zavisi |
| M64 | safe-fetch.ts:197 | kod greške zahteva je poruka izuzetka | SF „tajni URL nikad ne izlazi" („greška zahteva čija poruka nosi URL", TLS varijanta); „TLS greška: tls_failed; ostale mrežne: network" | zavisi |
| M65 | ical-sync.scheduler.ts:482 | `codeOf` vraća poruku izuzetka | nijedan: nijedan test ne izaziva `pull_failed`, `apply_failed` ni `reconcile_failed` | **ne zavisi** |

## (b) Heš tokena izvoza

Izvoz je isključen (`ICAL_EXPORT_ENABLED = false`, `ical-feeds.service.ts:28`): `create` i `rotate` bacaju
`409 ical_export_unavailable` pre bilo kog heširanja, a tri testa koja čitaju heš su `it.skip` (`FE`: „exportUrl once; the
database holds only its sha256", „rotation: a new hash …", „without a paired hub …"). Zato su sve četiri mutacije ispod
**ne zavise** na današnjem kodu. Da bi se dokazala logika, prvo se primeni `P1` (nije mutacija): uključi izvoz i skine `.skip`
sa dva testa koja čitaju heš. Posle P1 neki drugi testovi padaju sami od sebe (FE „create and rotate for export are 409",
`ical-feeds.service.spec.ts` „an export feed is never ok", i verovatno `feedStatus` testovi izvoza); to je bazna linija
koju treba snimiti pre mutacija. Da li dva testa uopšte prolaze sa uključenim izvozom nije proveravano (izvozna ruta huba,
zadaci 7 i 8, ne postoji), pa je i to deo bazne linije.

| id | fajl:red | izmena | test koji mora pasti (posle P1) | procena |
|---|---|---|---|---|
| MB1 | ical-feeds.service.ts:210 | audit `feed_create` nosi token | FE „exportUrl once …" (`everywhere()` ne sme sadržati token) | zavisi, samo posle P1 |
| MB2 | ical-feeds.service.ts:177 | heš od `token + 'x'` | FE „exportUrl once …" (`row.token_hash` mora biti `sha256(token)`) | zavisi, samo posle P1 |
| MB3 | ical-feeds.service.ts:333 | rotacija ne upisuje novi heš | FE „rotation: a new hash …" | zavisi, samo posle P1 |
| MB4 | ical-feeds.service.ts:177 | u `token_hash` ide sam token | FE „exportUrl once …" padne na CHECK `^[0-9a-f]{64}$` iz `0031_ical.sql:27`, ne na kodu servisa | zavisi, samo posle P1 (hvata ga baza, ne test logike) |

## Nalazi: gde test ne zavisi od zaštite

Predlozi testova su samo opisani; nisu dodati.

1. **Heš tokena (MB1–MB4) nema aktivan test.** Dok je izvoz isključen, zaštita nije dostupna ni korisniku ni testu. Predlog: pre
   uključivanja izvoza izvući heširanje u malu čistu funkciju sa unit testom (`sha256(token)` je heksadecimalni niz od 64
   znaka, različit token daje različit heš), ili skinuti `.skip` istovremeno sa uključivanjem zastavice.
2. **M17 (rok posle razrešavanja imena).** Resolver koji se završi tek posle 15 s ne sme da pokrene zahtev. Predlog (SF):
   lažni sat, resolver vraća javnu adresu posle 16 s, očekivanje `t.calls` je prazan.
3. **M21 (TLS provera).** Nijedan test ne tvrdi da opcije zahteva nemaju `rejectUnauthorized: false` ni `agent` koji bi to
   preneo. Predlog (SF): u „SNI i sertifikat po imenu hosta" dodati `expect(o.rejectUnauthorized).not.toBe(false)`.
4. **M62 (PATCH čuva URL otvoreno).** Predlog (FE): posle `PATCH url` pročitati `url_enc`, otvoriti ga `secretBox`-om i
   tražiti da je jednak novom URL-u i da ne sadrži tajni deo; po mogućstvu jedno povlačenje posle promene adrese (SY).
5. **M65 (`codeOf`).** Predlog (SY): `jest.spyOn(reconciler, 'reconcileUnit').mockRejectedValue(new Error('boom <tajna>'))`,
   `runOnce()`, očekivati `last_error_code = 'apply_failed'` i da nijedan logovani red ne sadrži tajnu.
6. **M23 (prag izostanaka je suvišan).** Prvi izostanak uvek postavlja `firstMissingAt` na „sada", pa vremenski prag od
   60 min već zabranjuje oslobađanje pri prvom izostanku; broj izostanaka nikad ne odlučuje sam. Ili se prag izbaci kao mrtav
   uslov, ili se doda unit test sa veštački sastavljenim `StoredEvent` (`missingCount: 0`, `firstMissingAt` pre 2 h,
   `inLastBody: false`) koji očekuje da se ne oslobađa. Stanje nije dostižno u radu.
7. **M20 (provera adrese u `lookup` kuki)** i **M57 (`property_id` u listi)** su ekvivalentne mutacije: prva je drugi sloj iza
   provere u `run`, druga je izlišna jer baza dozvoljava jedan objekat. Ne traže test.

## Briga oko pokrivanja

- Dva testa u M16 padaju po vremenskom ograničenju jest-a, ne po assert-u (traje do 5 s po testu, ne greši tiho).
- `calendar.service.ts` (događaji po jedinici u kalendaru) nije u ovom skupu; postoji CAL „each channel block carries only the
  events of its own unit", ali bez mutacije.
- Parser (`ical-parse.ts`) i usklađivanje (`ical-reconciler.ts`) nisu mutirani; nisu bili među navedenim zaštitama.

## Rezultati pojedinačnih CI runova (23.12.2026)

Svaka od sedam mutacija je puštena zasebno (workflow_dispatch na privremenoj grani) i pala je na testu koji je izveštaj imenovao. Grupni run (25 mutacija odjednom) pada i na SSRF i na osvežavanju, ali ne dokazuje mutaciju po mutaciju, pa se ne računa.

| Mutacija | Run | Pali testovi (izvod) |
|---|---|---|
| M1 opseg 10.0.0.0/8 | 51016897220 | isPublicAddress: 10.0.0.1, 10.255.255.255, ::ffff:10.0.0.1, 64:ff9b::a00:1 |
| M8 IPv4-mapped grana | 51016911478 | isPublicAddress: ::ffff:127.0.0.1, ::ffff:7f00:1; checkIcalUrlShape |
| M16 ukupni rok 15 s | 51016925333 | ukupni rok od 15 s: kaplje bajt, lanac od 3 preusmerenja; telo i vreme |
| M24 prag izostanka | 51016939202 | applyPull, ical-sync e2e (oslobađanje), konverzija događaja |
| M35 licenca u poslu | 51016958669 | runOnce bez hotel.channels, istekla licenca, hard lock |
| M45 uloga recepcije | 51016983257 | roles, licence and safe mode (receptionist) |
| M58 tajna u auditu | 51017003290 | secret part in no text column; log samo feed id, kod i broj |

Ostalih 62 mutacije nisu puštene. Nalazi bez testa koji zavisi od zaštite (MB1-4, M17, M21, M62, M65) ostaju kao otvoreni.

## Testovi za nalaze

Testovi za M17, M21, M62 i M65 su dodati (jedan commit po mutaciji). Nisu pokretani: na računaru nema pnpm-a ni Dockera, a CI još
nije prošao preko njih. Da svaka mutacija ruši test provereno je samo čitanjem koda, ne izvršavanjem. Do prvog CI runa po
mutaciji (`node scripts/apply-mutation-4i.mjs <id>` na privremenoj grani, pa `git checkout -- <fajl>`) to važi kao procena.

| Mutacija | Test | Zašto pada pod mutacijom |
|---|---|---|
| M21 `rejectUnauthorized: false` | `safe-fetch.spec.ts`, „zahtev nosi podrazumevanu proveru sertifikata" | `t.calls[0].rejectUnauthorized` postaje `false`, a test traži `not.toBe(false)`; bez mutacije je `undefined` |
| M17 provera `timedOut` posle razrešavanja | `safe-fetch.spec.ts`, „DNS koji se završi posle isteka roka: zahtev se ne šalje" | Tajmer na 15 s vraća `timeout`, pa se resolver završi; bez provere `run` nastavlja u `getOnce` i `t.calls` ima 1 poziv umesto 0. Raniji test „sporo DNS razrešavanje" ima resolver koji se nikad ne završava, pa ovu mutaciju nije hvatao |
| M62 PATCH čuva URL otvoreno | `ical-feeds.e2e-spec.ts`, „PATCH url: the new URL is stored sealed …" | `url_enc` bi sadržao tajni deo novog URL-a (`not.toContain(NEW_SECRET)`); uz to `secretBox.open` otvorenog teksta ne daje isti URL |
| M65 `codeOf` vraća poruku | `ical-sync.e2e-spec.ts`, „pull_failed, apply_failed and reconcile_failed log the error name …" | Test izaziva sva tri izuzetka (`fetcher.get`, privatni `apply`, `reconciler.reconcileUnit`) sa porukom koja nosi pun URL; logovi bi imali `pull_failed (connect failed for https://…)`, pa padaju i pozitivne kontrole (`(Error)`) i provera da tajne nema u logu |

Svaka od tri grane M65 ima pozitivnu kontrolu (tačno jedan red sa `(Error)`), pa test ne prolazi ni ako se neka grana ne izazove.
Grana `DomainError` u `codeOf` (vraća `err.code`) nije pokrivena ovim testom.

### MB1–MB4: seam `newExportToken()` (odobren)

Posle ovog odeljka dodata je izvezena čista funkcija `newExportToken(): { token, hash }` u `ical-feeds.service.ts`; `create` i
`rotate` je zovu, ponašanje je isto, `ICAL_EXPORT_ENABLED` ostaje `false` i oba i dalje staju na njemu. Jedinični test je
`src/ical/export-token.spec.ts` (nije pokrenut). Heš se u testu računa nezavisno (`createHash` u samom testu).

| Mutacija | Pada | Kako (čitanjem) |
|---|---|---|
| MB2 heš od `token + 'x'` | `export-token.spec.ts` „the hash is the sha256 (hex) of the token" | `hash` ≠ `sha256Hex(token)` |
| MB4 `hash = token` | isti test, plus „not the token" i „hash matches ^[0-9a-f]{64}$" | token je 43 znaka base64url, a ne 64 hex znaka, i jednak je sebi |
| MB1 audit nosi token | samo e2e „exportUrl once …" (posle P1) | funkcija ne zna za audit |
| MB3 rotacija ne upisuje heš | samo e2e „rotation: a new hash …" (posle P1) | funkcija ne zna za upis |

Skripta je prilagođena: MB2 i MB4 sada traže red `const hash = createHash('sha256').update(token, 'utf8').digest('hex');` u
`newExportToken` (stari red u `create` više ne postoji) i ne traže P1 jer jedinični test radi uz isključen izvoz. MB1 i MB3
traže iste stringove kao pre. Ispod je prvobitno obrazloženje, pre seama.

#### Prvobitno obrazloženje (pre seama)

Nije moguće testirati u jedinici bez uključivanja izvoza, a da se ne menja kod aplikacije. Heširanje nije zasebna funkcija: i
`create` (red 176–177) i `rotate` (red 323–324) prave `randomBytes(32)` i `createHash('sha256')` u telu metode, a metode staju na
`ICAL_EXPORT_ENABLED` (`const`, red 28) pre toga. Konstanta se čita unutar istog modula, pa je jest ne može prepisati bez izmene
koda. Zato `it.skip` testovi ostaju kakvi jesu.

Šta tačno mora biti aktivirano kad se izvoz uključi:

1. `ICAL_EXPORT_ENABLED = true` i skidanje `.skip` sa dva testa u `ical-feeds.e2e-spec.ts` („exportUrl once …" i „rotation: a new hash …"). To radi
   priprema `P1` iz `scripts/apply-mutation-4i.mjs`. Test „create and rotate for export are 409 ical_export_unavailable" tada mora da
   se obriše ili preokrene, jer tvrdi suprotno. P1 skida `.skip` samo sa dva testa; preostala dva („without a paired hub",
   „an import has no token") se skidaju ručno u istom koraku.
2. Po jedan CI run za svaku od MB1–MB4 posle P1. Očekivani pad (čitanjem): MB1 `everywhere()` sadrži token, MB2 `token_hash`
   nije `sha256(token)`, MB3 `token_hash` posle rotacije je star (`sha256(newToken)` nema poklapanja), MB4 baza odbija CHECK
   `^[0-9a-f]{64}$`, pa test pada na statusu 500 umesto na vrednosti (hvata ga šema, ne logika).
3. Ako se pre toga ipak želi test u jedinici: izvući `newExportToken(): { token, hash }` i pozivati ga iz `create` i `rotate`
   (mala izmena aplikacije, traži odobrenje, i `apply-mutation-4i.mjs` treba prilagoditi jer MB2 i MB4 traže tačan tekst reda).
   Takav test pokriva MB2 i MB4, ali ne i MB1 (audit) ni MB3 (upis pri rotaciji); njih hvataju samo e2e testovi iz stava 1.

## Atribucija za puštanje (priprema, ništa nije pokrenuto)

Od 69 mutacija 7 je pušteno i pada (tabela iznad), a 62 čekaju. Očekivani pad je dobijen čitanjem koda i testova (ne
izvršavanjem): za svaku mutaciju je pronađen red u testu koji bi video drugačiju vrednost. `--check` na ovom stablu:
70 od 70 zamena je jednoznačno (69 mutacija i P1).

Prioritet: **1** auth, uloge, licenca i obim po objektu/jedinici/kanalu; **2** tajna, SSRF i TLS; **3** pravila oslobađanja,
rokovi i granice, token izvoza (izvoz je isključen). Novac (PDV, taksa, folio) nije u ovom skupu: iCal ne računa ni ne
upisuje iznose, pa nema mutacije iz te oblasti. Izolacija po objektu (`property_id`) ima jednu mutaciju (M57) i ona je
ekvivalentna, jer instalacija ima tačno jedan objekat.

Statusi (62): **spremna za CI run** 57, **ekvivalentna** 3 (M20, M23, M57), **nema testa** 2 (MB1, MB3). Od 57 spremnih šest
nema potvrdu iz CI-ja jer im je test nov (M17, M21, M62, M65, MB2, MB4): njihov prvi run proverava i sam test.

### Prioritet 1: licenca

| Mut | Očekivani pad | Status |
|---|---|---|
| M36 | SY „expired licence …" i „hard lock after expiry": `job.refreshNow` mora da odbije sa `licence_expired_refresh` | spremna |
| M37 | SY ista dva: posao ne sme da povuče (`pulled` 0), a dobija 1 | spremna |
| M38 | LG „SAFE_MODE_ALLOWED is exactly …" (tačan skup, `ical.refresh` zabranjen); SY „expired licence" (`safe_mode_blocked`) | spremna |
| M39 | LR „phase 4i: every /ical/* route …"; FE „without hotel.channels in the licence every route is 403"; SY „a licence without hotel.channels: runOnce does not pull" | spremna |
| M40 | LR (refresh nosi `ical.refresh`); SY „expired licence" (stiže `licence_expired_refresh` umesto `safe_mode_blocked`) | spremna |
| M41 | LR (POST /ical/feeds nosi `ical.manage`); FE „safe mode: GET is 200, every change is 403" | spremna |
| M42 | LR (POST /ical/conflicts/:id/resolve nosi `ical.convert`); CAL „siguran režim: lista se čita, zatvaranje stavke je 403 safe_mode_blocked" | spremna |
| M43 | LR (convert nosi `ical.convert`); CV „safe mode (spec 9, no new reservations)" | spremna |

### Prioritet 1: uloge

| Mut | Očekivani pad | Status |
|---|---|---|
| M44 | FE „receptionist reads (200) but cannot create, change, delete or rotate (403); housekeeping cannot read" (GET housekeeping) | spremna |
| M46 | FE isti test (PATCH recepcije je 403) | spremna |
| M47 | FE isti test (DELETE recepcije) | spremna |
| M48 | FE isti test (rotate bi vratio 409 `ical_export_unavailable`, ne 403) | spremna |
| M49 | SY „refresh twice within 60 s: the second is 429; receptionist 200, housekeeping 403" | spremna |
| M50 | CV „housekeeping is 403 forbidden_role; the manager and the owner may convert" | spremna |
| M51 | CAL „receptionist vidi listu, housekeeping 403; …" | spremna |
| M52 | CAL „Otkazano na kanalu?: …" (korak `resolve` kao housekeeping, očekuje 403 `forbidden_role`) | spremna |

### Prioritet 1: obim po jedinici, kanalu i objektu

| Mut | Očekivani pad | Status |
|---|---|---|
| M53 | FE „deleting an import: …" (blok `otherUnit` mora ostati, a nestaje) | spremna |
| M54 | isti FE test (blok `bookingOnly` drugog kanala) | spremna |
| M55 | isti FE test (završeni blok `ended` mora ostati kao istorija) | spremna |
| M56 | SY „a backlog of 25 due feeds is pulled in one tick …" (`pulled` 26 umesto 25; granica po ticku je 30, pa ne zavisi od redosleda) | spremna |
| M57 | nijedan (baza dozvoljava jedan objekat) | ekvivalentna |

### Prioritet 2: SSRF i TLS

| Mut | Očekivani pad | Status |
|---|---|---|
| M2 | SF `isPublicAddress` „nije javna: 127.0.0.1", „::ffff:127.0.0.1", „64:ff9b::7f00:1"; `checkIcalUrlShape` „https://127.0.0.1" | spremna |
| M3 | SF „nije javna: 169.254.169.254", „2002:a9fe:a9fe::" | spremna |
| M4 | SF „nije javna: 192.168.1.199"; FE „webcal:// … a LAN address are 422" | spremna |
| M5 | SF „nije javna: 2002:a00:1::1", „2002:7f00:1::", „2002:c0a8:1c7::1" | spremna |
| M6 | SF „nije javna: 64:ff9b::a00:1", „64:ff9b::7f00:1" | spremna |
| M7 | SF „nije javna: 64:ff9b:1::1", „64:ff9b:1::808:808" | spremna |
| M9 | SF `checkIcalUrlShape` „ocena oblika" (IP literali: 192.168.1.199, 127.0.0.1, [::1], 2130706433, 0x7f.1); FE „… a LAN address are 422". Test „IP literal koji nije javan: odbijeno bez DNS-a" ga ne hvata: red 342 vraća isti kod | spremna |
| M10 | SF „razrešavanje imena" `[javna, privatna]` (zahtev je poslat, a ne sme) | spremna |
| M11 | SF „razrešavanje imena" (svih 5), „302 na ime koje se razrešava u privatnu adresu"; SY „a pull, a failed pull and a refused address …" | spremna |
| M12 | SF „302 na http://: scheme_not_https" i „302 na drugi port i na kredencijale". „302 na https://10.0.0.1" ga ne hvata: red 342 vraća isti kod | spremna |
| M13 | SF „četiri preusmerenja: too_many_redirects" (5 poziva umesto 4) | spremna |
| M14 | SF „lookup kuka predata request-u vraća samo proverenu adresu …" (`typeof hook` nije funkcija) | spremna |
| M20 | nijedan (kuka dobija adresu koju je `run` već proverio) | ekvivalentna |
| M21 | SF „zahtev nosi podrazumevanu proveru sertifikata (rejectUnauthorized nije false)" (nov test) | spremna |

### Prioritet 2: tajna

| Mut | Očekivani pad | Status |
|---|---|---|
| M59 | FE „the secret part is in no text column of audit_log, hub_outbox or outbox_message …" (422 telo ne sme da nosi tajni deo); FE „webcal:// … are 422" | spremna |
| M60 | FE „GET returns urlHost and no secret part; url_enc opened with the SecretBox is exactly the typed URL" | spremna |
| M61 | isti FE test (`url_enc` ne sme da sadrži tajni deo) | spremna |
| M62 | FE „PATCH url: the new URL is stored sealed, and its secret part is in no other column of the feed" (nov test) | spremna |
| M63 | SY „a pull, a failed pull and a refused address log only the feed id, a code and a count" | spremna |
| M64 | SF „TLS greška: tls_failed; ostale mrežne: network" (ECONNRESET sa porukom `x` vraća `x`); SF „tajni URL nikad ne izlazi" (greška zahteva čija poruka nosi URL) | spremna |
| M65 | SY „pull_failed, apply_failed and reconcile_failed log the error name, never the message of the exception" (nov test) | spremna |

### Prioritet 3: pravila oslobađanja, rokovi, granice, token izvoza

| Mut | Očekivani pad | Status |
|---|---|---|
| M22 | REL „događaj nestane iz nepraznog feed-a: prvi put ne, drugi put posle 60 min da" | spremna |
| M23 | nijedan (prvi izostanak postavlja `firstMissingAt = sada`, pa vremenski prag nikad ne prođe; stanje nije dostižno) | ekvivalentna |
| M25 | REL „dva ručna osvežavanja u 3 min posle nestanka: ne oslobađa (vreme)" | spremna |
| M26 | REL „dva prazna povlačenja u 90 min: ništa (premalo povlačenja …)" | spremna |
| M27 | REL „tri prazna: drugo na 60 min ne oslobađa, treće tačno na 60 min oslobađa" | spremna |
| M28 | REL isti test; REL „vremenska granica: … četvrto posle 60 min oslobađa sve" | spremna |
| M29 | REL „tri prazna povlačenja do 59 min: nema oslobađanja" | spremna |
| M30 | REL „izostanak A pa 59 min: nema oslobađanja" | spremna |
| M31 | REL „clean false: novi događaj dodat, nestali ne broji i ne oslobađa" | spremna |
| M32 | REL „200 clean:false izostavlja A, pa dva 304 u razmaku 60 min: A se ne oslobađa …" | spremna |
| M33 | REL „prošao događaj: nije u released, ispada iz next" | spremna |
| M34 | REL „failed između dva izostanka ne resetuje i ne povećava brojač" | spremna |
| M15 | SF „server koji ne odgovara 15 s: timeout (lažni sat)" (pada po jest timeout-u, kao M16) | spremna |
| M17 | SF „DNS koji se završi posle isteka roka: zahtev se ne šalje" (nov test) | spremna |
| M18 | SF „telo od tačno 2 MiB prolazi" | spremna |
| M19 | SF „Content-Length veći od granice: too_large pre čitanja tela" | spremna |
| MB1 | samo FE „exportUrl once …", koji je `it.skip` dok P1 ne uključi izvoz; bazna linija posle P1 nije snimljena | nema testa |
| MB2 | XT „the hash is the sha256 (hex) of the token, computed here independently" (nov test) | spremna |
| MB3 | samo FE „rotation: a new hash …", `it.skip` dok P1 ne uključi izvoz | nema testa |
| MB4 | XT isti test i „the stored value is not the token …" (nov test) | spremna |

XT je `apps/hotel-api/src/ical/export-token.spec.ts`. MB1 i MB3 se puštaju tek posle bazne linije `P1` (jedan run samo sa
`P1`: spisak padova tog run-a oduzima se od spiska padova MB1 i MB3); pre toga ishod nije dokaz.

### Prva serija (10, jedna po sloju zaštite)

M36, M37, M38, M39, M44, M49, M50, M51, M53, M56. Redosled pokriva svaki test fajl koji nosi prioritet 1 (SY, LG, LR, FE,
CV, CAL), pa pad zbog okruženja ili baze (a ne zbog mutacije) pokaže u prvoj seriji, ne u poslednjoj. Zatim ostatak
prioriteta 1 (M40–M43, M46–M48, M52, M54, M55), pa prioritet 2, pa 3.

### Napomene za puštanje

- `scripts/run-mutations-4i.ps1` pravi granu `mut/4i-<id>`, primenjuje mutaciju, commit-uje, pusha i pokreće
  `gh workflow run ci.yml --ref mut/4i-<id>` (workflow ima `workflow_dispatch`; push na `mut/*` ne pokreće CI, pa nema dvostrukog
  run-a). Nema pollinga: id run-ova se čita jednim `gh run list` na kraju.
- Pad u koraku `pnpm build` ili `typecheck` (pre `pnpm test`) nije dokaz da test hvata mutaciju; za dokaz mora pasti
  imenovani test iz tabele u koraku `pnpm test`. Nijedna mutacija se ne očekuje da obori prevođenje (nema `noUnusedLocals`).
- Grane `mut/4i-*` ostaju na javnom repou sa namerno pokvarenim kodom; brišu se posle čitanja rezultata
  (`git push origin --delete mut/4i-<id>`).
- Run na grani se čita samo po padovima koji su imenovani; jedan test koji pada zbog drugog razloga ne računa se.
