# Snimci ekrana recepcije (staging, 9.12.2026)

Snimljeno na `http://192.168.1.199:4202` skriptom `scripts/staging-screenshots.mjs`, podaci iz `scripts/staging-demo-seed.mjs`
(izmišljeni gosti i jedinice „A-101…B-202“). Veličine: 1440x900 (`-desktop`) i 390x844 (`-mobile`). Na snimcima je sakriven
žuti baner o licenci (instalacija je u grejs periodu do 10.12.2026); ništa drugo nije menjano.

| Snimak | Modul iz `product/manifest.json` | Šta pokazuje |
|---|---|---|
| `01-kalendar-*` | `hotel.core` | Kalendar jedinica, zauzetost po danima, slobodno po tipu |
| `03-rezervacija-*` | `hotel.core` | Rezervacija u statusu „U objektu“: boravak, jedinica, gosti, odjava |
| `04-folio-placanje-*` | `hotel.folio` | Folio: zaduženje, plaćanje, saldo, nefiskalni račun i predračun |
| `05-cenovnik-desktop` | `hotel.core` (osnovni cenovnik) | Mreža cena po danu i cenovnici (samo smeštaj, sa doručkom) |
| `07-poslovni-dan-desktop` | `hotel.folio` (noćni audit) | Otvoreni poslovni dan, prijave/odjave, noći za knjiženje |

## Moduli koji nisu prikazani

- `hotel.housekeeping`, `hotel.maintenance`, `hotel.b2b`, `hotel.pos_link`: nisu u licenci staginga (zato 403
  `module_not_licensed`), a pokrenuta slika `hotel-claude:staging` je starija od faze 2. Za snimke je potreban novi deploy
  i izmena plana u Admin Panelu (zaseban zadatak).
- `hotel.eturista`: u licenci je, ali nema akreditiva za e-Turistu; slanje prijava nije prikazano.
- `hotel.fiscal_rs`, `hotel.card_payments`: nisu u licenci. Folio prikazuje samo nefiskalne račune („Fiskalizacija još nije
  uključena“); plaćanje karticom na snimku je ručni unos načina plaćanja, ne stvarna naplata karticom.
- `hotel.rates_advanced` (sezone, pansioni, paketi): nije u licenci; prikazan je samo osnovni cenovnik.
- Booking engine i sajt (`hotel.booking_engine`, `hotel.website`): u licenci, ali ih ova recepcija ne prikazuje (zaseban hub, faza 3).
- Izveštaji, zatvaranje dana i račun posle odjave: nisu snimljeni; zatvaranje dana je trajno i na stagingu ga pokreće samo vlasnik.

U kalendaru se vide i ostaci probnih skripti (jedinice S-1, S-2 i red „Slobodno: Smoke…“); nisu deo demo podataka.
