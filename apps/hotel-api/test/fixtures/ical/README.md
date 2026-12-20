# iCal fikstura

Izvor svake fikstura: `synthetic` ili `owner-export, očišćeno, <datum>`.

Sve fiksture dole su **synthetic**: napisane po javno dokumentovanom obliku feed-ova
(Booking.com, Airbnb, Vrbo/Expedia: `VEVENT` sa `DTSTART;VALUE=DATE`, `DTEND;VALUE=DATE`,
`UID`, `SUMMARY`). Nisu proverene na stvarnim feed-ovima. Vlasnik do 2026-12-20 nije dao
nijedan stvaran `.ics`; kad stigne, dodaje se kao `owner-export` fikstura, uz broj događaja
koji je vlasnik prebrojao u kanalu.

| Fajl | Izvor | Obrazac |
|---|---|---|
| `booking-allday.ics` | synthetic | Booking.com: sve-dnevni događaji, 2 događaja |
| `airbnb-allday.ics` | synthetic | Airbnb: sve-dnevni događaji, 2 događaja |
| `vrbo-allday.ics` | synthetic | Vrbo/Expedia: sve-dnevni događaj, 1 događaj |
| `datetime-utc.ics` | synthetic | `DATE-TIME` sa `Z` |
| `tzid-belgrade.ics` | synthetic | `TZID=Europe/Belgrade`, sa `VTIMEZONE` |
| `tzid-unknown.ics` | synthetic | nepoznat (Windows) `TZID` |
| `folded.ics` | synthetic | presavijeni redovi (razmak i tab) |
| `cancelled.ics` | synthetic | `STATUS:CANCELLED` |
| `transparent.ics` | synthetic | `TRANSP:TRANSPARENT` |
| `rrule.ics` | synthetic | `RRULE` |
| `recurrence-id.ics` | synthetic | `RECURRENCE-ID` |
| `no-uid.ics` | synthetic | bez `UID` |
| `no-dtend.ics` | synthetic | bez `DTEND` i `DURATION` |
| `duration.ics` | synthetic | `DURATION:P3D` |
| `dtend-equals-dtstart.ics` | synthetic | `DTEND` jednak `DTSTART` |
| `empty.ics` | synthetic | prazan kalendar |
| `html-login.html` | synthetic | HTML stranica umesto kalendara |
| `truncated.ics` | synthetic | odsečen kalendar (bez `END:VCALENDAR`) |

Feed sa 5 001 događajem se generiše u testu.

Tekstovi `TAJNO-IME-GOSTA` i `TAJNI-OPIS-*` u `SUMMARY`/`DESCRIPTION` služe testu koji dokazuje
da rezultat parsera ne nosi ta polja.
