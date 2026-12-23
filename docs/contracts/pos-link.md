# Ugovor hotel ↔ Ugostiteljski POS (veza sa kasom)

Ovo je strana hotela. Strana POS-a je zaseban zadatak u POS repou (`D:\Claude\Ugostiteljski POS`), koji se iz
hotelskih sesija samo čita. Hotel i POS imaju zasebne baze; jedina veza je ovaj lokalni API (CLAUDE.md).

Modul licence: `hotel.pos_link`. Akcije: `pos.device.manage` (upravljanje uređajima), `pos.in_house` i `pos.charge`
(pozivi kase). Sve tri su blokirane u sigurnom režimu (nisu u `SAFE_MODE_ALLOWED`): posle isteka licence kasa ne
može da pretražuje goste ni da zadužuje sobe. Isključen modul ne briše podatke: uređaji i stavke ostaju u bazi, a
rute odgovaraju `403 module_not_licensed`.

## Uređaj kase i akreditiv

Svaka kasa je jedan uređaj. Vlasnik ili menadžer ga pravi u hotelu (`POST /pos/devices`, sesija, uloge
`owner`/`manager`) i odgovor nosi `{ id, credential }`. Akreditiv je 32 nasumična bajta u base64url (43 znaka), vidi se
samo u tom odgovoru, a baza čuva samo njegov SHA-256. Izgubljen akreditiv se ne može povratiti: uređaj se opozove i
napravi novi.

| Ruta (sesija) | Značenje |
|---|---|
| `POST /pos/devices` `{ name }` | 201 `{ id, credential }`, `Cache-Control: no-store` |
| `GET /pos/devices` | `[{ id, name, createdAt, revokedAt }]`, bez akreditiva |
| `POST /pos/devices/:id/revoke` | 200 `{ id, revoked: true }`; ponovljeno je 200 i čuva prvo vreme; nepoznat uređaj 404 `device_not_found` |

Kasa uz svaki poziv šalje dva zaglavlja:

| Zaglavlje | Vrednost |
|---|---|
| `X-Device-Id` | `id` uređaja (UUID) |
| `X-Device-Credential` | akreditiv |

Svaki neuspeh (nema zaglavlja, nepoznat uređaj, pogrešan ili pokvaren akreditiv, opozvan uređaj) je isti odgovor:
`401 { "code": "device_unauthorized", ... }`, istog tela i statusa, pa se iz njega ne vidi šta nije u redu. Hotel
poredi SHA-256 akreditiva sa `timingSafeEqual`. Prvo se proverava licenca (`403 module_not_licensed` ili
`safe_mode_blocked`), pa tek onda uređaj.

Samo JSON: telo koje nije `application/json` je `415`. Kasa nije pregledač i ne šalje `Origin` ni `Sec-Fetch-Site`;
zahtev sa tuđim `Origin` zaglavljem hotel odbija sa `403 origin_refused` (isto pravilo kao za recepciju).
Sesijski kolačić ne zamenjuje akreditiv uređaja.

## Pretraga gostiju u kući

`GET /pos/in-house?q=<broj sobe ili prezime>` (`pos.in_house`)

- Vraća samo boravke u statusu `in_house`, najviše 20, poređano po nazivu jedinice.
- `q` se poredi po početku naziva jedinice (npr. `DBL-1`) i po početku prezimena glavnog gosta, bez razlike u
  veličini slova; `%` i `_` su obični znakovi. Bez `q` vraća prvih 20. Duže od 100 znakova je 422.
- Odgovor: `[{ stayId, unit, guestName, boardPlan, entitlement }]`. `boardPlan` je aranžman cenovnika boravka
  (`RO`, `BB`, `HB`, `FB`), a `entitlement` je `true` kad aranžman nije `RO` (gost ima nešto uključeno u cenu;
  kako kasa to koristi odlučuje POS).
- `Cache-Control: no-store`.

## Zaduženje sobe

`POST /pos/charges` (`pos.charge`)

```json
{ "key": "<ID POS računa>", "stayId": "<UUID>", "description": "Večera", "amount": 250000, "vatRateBp": 2000 }
```

- `key`: ID računa u POS-u, 8 do 100 znakova iz `A-Z a-z 0-9 _ -`. To je ključ idempotentnosti (ispod).
- `amount`: ceo broj u najmanjoj jedinici (RSD, 1 = 0,01 din), od 1 do 10.000.000.000. Valuta je uvek RSD.
- `vatRateBp`: PDV u baznim poenima; mora biti jedna od stopa u podešavanjima objekta (`vatRatesBp`), inače 422.
- `description`: 1 do 200 znakova (posle skraćivanja razmaka).
- Uspeh: `201 { "lineId": "<UUID>" }`. Ista stavka se pojavljuje na foliju kao `kind: "pos"`, `sourceType: "pos"`,
  `sourceId` = `key`, i povećava saldo. Revizija beleži `pos.charge` sa `deviceId`.
- Ponovljen isti zahtev (isto telo) vraća `200` sa istim `lineId` i ne pravi novu stavku, čak i kad je boravak u
  međuvremenu odjavljen.

`POST /pos/charges/:key/void` (`pos.charge`, bez tela)

- Pravi obrtnu stavku (`kind: "correction"`, iznos sa suprotnim znakom, ista PDV stopa, opis `Storno: ...`):
  `201 { "lineId": "<obrtna stavka>" }`. Ponovljeno je `200` sa istom obrtnom stavkom, bez nove.
- Račun koji nikad nije poslat (ili `key` koji pripada drugoj vrsti stavke) je `404 charge_not_found`.
- Revizija beleži `pos.void` sa `deviceId`.
- Poništen račun ostaje zauzet: ponovno slanje istog `key` daje `200` sa prvom stavkom, ne novo zaduženje. Kasa za
  novi račun uvek koristi novi ID.

## Ključ idempotentnosti

ID POS računa je i ključ zahteva i `source_id` stavke. Jedinstven je po objektu (indeks
`folio_line_pos_source` na `(property_id, source_id) WHERE source_type = 'pos'` i opšti `folio_line_key`), pa ga
ni dve kase ni dva istovremena zahteva ne mogu iskoristiti dvaput.

| Slučaj | Odgovor |
|---|---|
| Novi `key` | 201, jedna stavka |
| Isti `key`, isto telo (isti boravak, opis, iznos, PDV) | 200, isti `lineId` |
| Isti `key`, bilo šta drugo (iznos, opis, PDV, drugi boravak) | 409 `idempotency_key_reused`, stavka se ne menja |
| Isti `key` kao ručno zaduženje ili uplata na foliju | 409 `idempotency_key_reused` |
| Deset istovremenih istih zahteva | tačno jedna stavka: jedan 201, ostali 200 |

Pri ponovnom slanju posle prekida veze kasa šalje isto telo; promena iznosa za isti račun nije ponavljanje.

## Greške

Telo greške je `{ "code": "<engleski_snake_case>", "message": "<srpski>", "details": null | {...} }`.

| Status | `code` | Kada |
|---|---|---|
| 401 | `device_unauthorized` | bilo koji problem sa zaglavljima uređaja |
| 403 | `module_not_licensed`, `safe_mode_blocked`, `not_activated` | licenca |
| 403 | `origin_refused` | zahtev nosi tuđi `Origin` |
| 404 | `stay_not_found` | boravak ne postoji |
| 404 | `charge_not_found` | `void` za račun koji nije poslat |
| 409 | `folio_closed` | boravak nije `in_house` (još nije stigao, ili je odjavljen) ili je folio zatvoren; stavka se ne pravi |
| 409 | `idempotency_key_reused` | isti `key`, drugačiji zahtev |
| 415 | `unsupported_media_type` | telo nije JSON |
| 422 | `validation_failed` | `details.field` je `key`, `stayId`, `description`, `amount`, `vatRateBp` ili `q` |

`folio_closed` je konačan odgovor za taj račun: kasa ne ponavlja zahtev, nego račun naplaćuje drugačije (gost plaća
na kasi) i to beleži na svojoj strani. Isto važi za `void` posle zatvaranja folija: obrtna stavka se tada ne može
napraviti, a korekciju radi recepcija.

## Redosled zaključavanja

Zaduženje i `void` idu kroz `FolioService` (`chargeFromPos`, `voidFromPos`). Zaduženje ide u istom redosledu kao
ručno zaduženje: poslovni dan (deljeno), rezervacija (deljeno), folio (`FOR UPDATE`), pa ključ zahteva. Pod
zaključanim folijom redom: ponovljen zahtev (vraća prvi rezultat pre bilo kog pravila), `folio_closed`, status
boravka, PDV stopa, upis. Zato ponovljen račun posle odjave ostaje 200, a novi račun je 409.

`void` uzima samo poslovni dan (deljeno), pa folio (`FOR UPDATE`): nema zaključavanja rezervacije ni provere statusa
boravka. Posle odjave je folio zatvoren, pa je `void` tada 409 `folio_closed`. Dok je folio otvoren, `void` prolazi i
na već odjavljenom boravku.

## Odluke

- Svaki aktivan POS uređaj objekta može da poništi bilo koji POS račun objekta, ne samo račun koji je sam poslao.
  Prihvaćena odluka: revizija `pos.void` beleži uređaj koji je poništio (`deviceId`), a račun nosi uređaj koji ga je
  poslao u reviziji `pos.charge`.
- Preduslov uvođenja: vlasnik mora da podesi `vatRatesBp` u podešavanjima objekta (`/podesavanja`). Dok je lista
  prazna, svako zaduženje je 422 `validation_failed` (polje `vatRateBp`).

## Šta POS strana mora da uradi (zaseban zadatak u POS repou)

1. Modul `pos.hotel_link` u POS manifestu i u Admin Panelu (vidi `docs/contracts/admin-panel.md`, otvoreni zahtevi),
   isključen dok vlasnik ne poveže hotel.
2. Podešavanje u POS-u: adresa hotel API-ja, `X-Device-Id` i akreditiv iz hotela. Akreditiv se čuva kao tajna, nikad u
   logu ni u repou. U produkciji je adresa javni https origin hotel-api-ja iza reverse proxy-ja; port 4200 produkcije
   je vezan na `127.0.0.1` (`HOTEL_BIND_ADDR`), pa sa LAN-a nije dostupan. Samo na stagingu je adresa LAN, npr.
   `http://192.168.1.199:4200`. Reverse proxy mora da propušta `/pos/*` ka hotel-api-ju (javni origin za API još nije
   određen, vidi `docs/deploy/hotel-produkcija-priprema.md`).
3. Izbor sobe: `GET /pos/in-house` dok korisnik kuca broj sobe ili prezime; prikaz `guestName` i `unit`.
4. Plaćanje „na sobu": `POST /pos/charges` sa ID-jem POS računa kao `key`. Odgovori 201 i 200 su uspeh (zapisati
   `lineId` uz račun); 409 `folio_closed` znači da gost više nije u kući; 409 `idempotency_key_reused` je greška
   kase (isti račun sa drugim iznosom).
5. Storno računa plaćenog na sobu: `POST /pos/charges/:key/void`; 200 i 201 su uspeh.
6. Mrežni prekid: kasa čuva račun u redu i ponavlja isto telo sa istim `key` dok ne dobije 200, 201 ili 4xx.
   Račun sa 5xx ili bez odgovora ponavlja; sa 4xx ne ponavlja.
7. Ne šalje `Origin` ni `Sec-Fetch-Site`, samo JSON.
8. PDV stope računa moraju biti među stopama u hotelskim podešavanjima; razlika je 422 `vatRateBp`, pa je podešavanje
   stopa deo uvođenja.
