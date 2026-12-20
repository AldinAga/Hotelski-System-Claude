# Javni API huba (pretraga i zahtev za rezervaciju)

Koriste ga booking stranica i widget (`hotel-hub-web`), WordPress plugin i spoljni sistemi hotela.
Kod: `apps/hotel-hub/src/public-api`. Adresa je API huba (`hotel-hub-api-claude`, port 4210); pregledač
ga zove kroz rewrite `hotel-hub-web` (`/api/hub/*`).

## Javni ključ

Svaka ruta ima oblik `/v1/public/<javni ključ>/…`. Ključ pravi instalacija (`/podesavanja/online`) i šalje
ga hubu porukom `settings.public` zajedno sa dozvoljenim origin-ima, jezicima, rokom odgovora, najvećim
brojem gostiju, domenom i tipovima jedinica. Ključ nije tajna; tenant se određuje samo po njemu.
Ključ ili domen koji već drži drugi tenant hub odbija (`nack` `public_key_taken` / `domain_taken`), pa ostaju
kod prvog tenanta.

| Slučaj | Odgovor |
|---|---|
| nepoznat ključ | `404 not_found` (isto telo na svim rutama) |
| tenant bez modula `hotel.booking_engine`, suspendovan, istekao ili bez pretplate | `403 module_not_licensed` |

## CORS

Zahtev pregledača (`Origin`) prolazi samo sa origin-a iz `allowedOrigins` tenanta, sa `https://<domen>` kad
je domen proveren i sa origin-a `HUB_PUBLIC_URL` (booking stranica i sajtovi na platformi). Tada odgovor nosi
`Access-Control-Allow-Origin` i `Vary: Origin`, i za greške. Svaki drugi origin je `403 origin_refused`, a
preflight (`OPTIONS`) bez `Access-Control-Allow-Origin`. Zahtev bez `Origin` (server, `curl`) prolazi; rate
limit i Turnstile važe i za njega.

## Rate limit

Po paru (IP klijenta, javni ključ), u minuti: 30 zahteva za `config` i `availability` zajedno, 5 za
`requests`. Prekoračenje je `429 rate_limited`. IP je adresa veze; `X-Forwarded-For` se poštuje samo od
adrese iz `HUB_TRUSTED_PROXY` (adresa `hotel-hub-web`). Limit je u memoriji jednog procesa huba.
Na VPS-u zahtevi stižu i kroz Caddy (`infrastructure/hub-vps/Caddyfile`), pa `HUB_TRUSTED_PROXY` mora da navede
**obe** adrese, Caddy i `hotel-hub-web` (lista sa zarezima, Express `trust proxy`); bez Caddy-ja svi gosti koji
dolaze direktno na API dele adresu proksija i jedan limit. Limit se broji u kontroleru, posle provere ključa i
CORS-a: nepoznat ključ i odbijen origin se ne broje.

## `GET /v1/public/:publicKey/config`

```bash
curl http://192.168.1.199:4210/v1/public/pk_demo_hotel_0001/config
```

```json
{
  "languages": ["sr", "en"],
  "requestReplyHours": 2,
  "maxGuests": 4,
  "unitTypes": [{ "id": "0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02", "name": { "sr": "Dvokrevetna soba", "en": "Double room" }, "capacity": 3 }],
  "turnstileSiteKey": null
}
```

`turnstileSiteKey` je `null` dok Turnstile nije uključen.

## `GET /v1/public/:publicKey/availability`

Parametri: `arrival`, `departure` (`YYYY-MM-DD`), `adults` (najmanje 1), `children` (podrazumevano 0).

```bash
curl "http://192.168.1.199:4210/v1/public/pk_demo_hotel_0001/availability?arrival=2027-07-01&departure=2027-07-04&adults=2&children=1"
```

```json
{
  "results": [
    { "unitTypeId": "0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02", "available": 2, "totalMinor": 2400000, "minStay": 1, "reason": null }
  ],
  "currency": "RSD",
  "freshAt": "2027-06-20T08:15:02.000Z"
}
```

- Rezultat ima samo tipove u koje staje cela grupa (kapacitet iz `settings.public`) i za koje hub ima ARI.
- `available` je broj slobodnih jedinica, ali najviše 3 (`3` znači „3 ili više"), da se popunjenost hotela ne
  može pratiti kroz API. Booking stranica broj ne prikazuje.
- `totalMinor` je okvirna cena: popuste za duži boravak hotel primenjuje tek pri potvrdi, pa booking stranica
  piše „Okvirna cena … Konačnu cenu potvrđujemo u odgovoru na zahtev."
- `totalMinor` je zbir noćnih cena u parama; `null` kad neka noć nema cenu. `reason` je `null` kad se boravak
  može tražiti, inače `closed`, `sold_out`, `cta`, `ctd` ili `min_stay`.
- `freshAt` je poslednja promena ARI-ja na hubu (`null` dok ARI nije stigao).
- `422 validation_failed` sa `details.field`: dolazak u prošlosti (`arrival`, po danu u Beogradu), odlazak
  pre ili na dan dolaska ili boravak duži od 30 noći (`departure`), `adults`/`children` koji nisu ceo broj,
  grupa veća od `maxGuests` (`adults`).

## `POST /v1/public/:publicKey/requests`

```bash
curl -X POST http://192.168.1.199:4210/v1/public/pk_demo_hotel_0001/requests \
  -H "Content-Type: application/json" \
  -d '{
    "key": "booking-ana-2027-07-01",
    "source": "api",
    "guest": { "firstName": "Ana", "lastName": "Jovanović", "email": "ana@example.com", "phone": "+381601234567" },
    "unitTypeId": "0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02",
    "arrival": "2027-07-01",
    "departure": "2027-07-04",
    "adults": 2,
    "children": 1,
    "note": "Dolazimo kasno uveče.",
    "language": "sr",
    "turnstileToken": "<token iz Turnstile widgeta, kad je uključen>"
  }'
```

`202 Accepted`:

```json
{ "requestId": "8d1e4b7a-0c2f-4a9e-b3d6-5f7a8c9e0d1b", "status": "received" }
```

- `key` (8–100 znakova `A-Z a-z 0-9 _ -`) je ključ idempotentnosti: klijent ga bira jednom po zahtevu i
  ponavlja pri ponovnom slanju. Isti `key` i isti zahtev daje `200` sa istim `requestId` i trenutnim
  statusom; isti `key` sa drugim zahtevom je `409 idempotency_key_reused`. `turnstileToken` se ne poredi.
- `source`: `website`, `widget` ili `api`. `language`: dvoslovni kod; mejl gostu je na srpskom za `sr`, na
  engleskom za sve ostale jezike.
- Hub zahtev čuva, šalje ga instalaciji porukom `request.new` (sa cenom iz ARI-ja koju je gost video) i gostu
  šalje mejl „Zahtev je primljen" (SMTP huba, `HUB_SMTP_*` i `HUB_MAIL_FROM`; bez njih mejl ostaje sačuvan kao
  neposlat sa razlogom `smtp_not_configured`). Recepcija odlučuje; status se menja porukom `request.outcome`:
  `confirmed`, `offered_alternative`, `declined`, `expired`.
- `422 validation_failed` sa `details.field` (`key`, `source`, `guest.firstName`, `guest.lastName`,
  `guest.email`, `guest.phone`, `unitTypeId`, `arrival`, `departure`, `adults`, `children`, `note`,
  `language`): pravila datuma kao kod pretrage, tip koji tenant ne nudi, grupa veća od kapaciteta tipa ili
  od `maxGuests`.
- Turnstile (`HUB_TURNSTILE_SITE_KEY` i `HUB_TURNSTILE_SECRET_KEY`; bez oba je isključen): widget se
  prikazuje sa akcijom `booking_request`; loš ili nedostajući token je `403 captcha_failed`, nedostupan
  Cloudflare `503 captcha_unavailable`. Odbijen zahtev se ne čuva. Turnstile se proverava pre ključa
  idempotentnosti, pa ponovno slanje istog zahteva traži novi token (iskorišćen token je 403).
- Rok čuvanja: 30 dana posle prijema (`PUBLIC_REQUEST_DATA_DAYS`, `apps/hotel-hub/src/public-api/public-request-purge.ts`,
  posao na sat) hub briše mejl gostu, prazni sadržaj zahteva i poruke `request.new` (ime, e-adresa, telefon,
  napomena) i briše heš zahteva (heš bez soli nad tim podacima je i sam lični podatak). Neodgovorena poruka se
  završava kao neuspela (`request_data_expired`). Ostaju `requestId`, ključ i status. Isti `key` posle roka daje
  `409 idempotency_key_reused`; ponovni pokušaj posle 30 dana je nov zahtev sa novim ključem.

## Greške

Telo greške je `{ "code", "message", "details" }`; `message` je na srpskom, stranica prevodi po `code`.

## Booking stranica i widget (`hotel-hub-web`)

Booking stranica je `/b/<javni ključ>` na adresi huba (`HUB_PUBLIC_URL`), parametri `lang` (`sr`, `en`; ostali
jezici dobijaju engleski), `arrival`, `departure`, `adults`, `children` (sa datumima pretraga kreće odmah) i
`embed=1` (stranica u iframe-u widgeta). Ne indeksira se. Pretraga i zahtev idu iz pregledača kroz
`/api/hub/*`, pa rate limit broji svakog gosta posebno; lični podaci gosta su samo u telu `POST`-a.

Ugradnja na sajt hotela (bilo koji HTML):

```html
<div data-hotel-booking data-key="pk_demo_hotel_2026_abcdef" data-lang="sr"></div>
<script src="https://booking.example.com/widget.js" async></script>
```

- `widget.js` (bez zavisnosti, ispod 5 kB) pretvara svaki takav `div` u iframe `/b/<ključ>?embed=1&lang=…` sa
  origin-a sa kog je učitan. Visinu podešava po poruci `{ type: 'hotel-booking:height', height }` koju prima
  samo sa origin-a huba i samo iz svog iframe-a; više widgeta na istoj strani rade nezavisno.
- Iframe zove API sa origin-a huba, pa CORS ne štiti widget. Zato `/b/<ključ>?embed=1` šalje
  `Content-Security-Policy: frame-ancestors 'self' <allowedOrigins tenanta> https://<provereni domen>`; bez
  `embed=1`, za nepoznat ključ i kad hub ne odgovara `frame-ancestors 'none'` i `X-Frame-Options: DENY`.
  Adresu sajta na kom je widget treba dodati u dozvoljene adrese (`/podesavanja/online`), inače pregledač ne
  prikazuje iframe. Promena se vidi za najviše minut (keš `hotel-hub-web`).
- Turnstile (kad je uključen) radi u iframe-u sa akcijom `booking_request`; posle svakog slanja stranica traži
  novi token, a ključ idempotentnosti ostaje isti dok je forma otvorena.

WordPress: plugin `integrations/wordpress/hotel-booking` (Podešavanja → Hotel Booking: adresa huba), pa
shortcode `[hotel_booking key="pk_demo_hotel_2026_abcdef" lang="sr"]` ili blok „Hotel booking". Plugin
ispisuje isti `div` i učitava `widget.js` sa te adrese.
