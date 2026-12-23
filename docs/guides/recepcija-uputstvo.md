# Uputstvo za recepciju

Za one koji rade na recepciji hotela ili apartmana. Opisuje ono što recepcija stvarno radi u programu: prijava, kalendar,
rezervacije, dolazak i odlazak gosta, naplata, zatvaranje dana i šta znače poruke o licenci.

Tekst je sastavljen prema izvornom kodu i dokumentima u repou (12.2026). Program nije pokretan zbog ovog uputstva, pa
nijedan korak nije proban uživo. Gde nešto nisam mogao da potvrdim, piše „nepotvrđeno".

Snimci ekrana su iz probne instalacije sa izmišljenim gostima, snimljeni 9.12.2026. Vaš meni može imati više ili manje
stavki, jer ih licenca i vaša uloga uključuju ili sakrivaju. Gde snimka nema, piše „snimak nedostaje".

Adresu recepcije vam daje vlasnik ili menadžer. Ovde je ne navodimo.

## 1. Prijava

Otvorite adresu recepcije i unesite e-adresu i lozinku, pa „Prijavi se".

- **Recepcija** se prijavljuje samo e-adresom i lozinkom.
- **Vlasnik i menadžer** posle lozinke unose i šestocifreni kod iz aplikacije za autentifikaciju. Polje „Kod iz aplikacije"
  se pojavi samo kad je potrebno, a kod se menja na 30 sekundi. Ako ste menadžer, a kod ne prolazi, proverite vreme na
  telefonu.
- Ponekad se prikaže provera „niste robot". Sačekajte da se završi, pa pritisnite „Prijavi se". Provera nije uvek uključena.
- Posle previše pogrešnih pokušaja prijava se zaključava na 15 minuta.

Lozinku i kod ne prepisujte na papir pored računara i ne šaljite ih porukom. Ako ste zaboravili lozinku ili je menadžer
izgubio telefon sa aplikacijom, javite se vlasniku sistema.

Snimak ekrana prijave: snimak nedostaje.

Kad se odjavite, koristite dugme „Odjava" gore desno.

## 2. Kalendar

„Kalendar" je početna stranica. Svaki red je jedna jedinica (soba ili apartman), svaka kolona jedan dan.

![Kalendar jedinica sa rezervacijama](../screenshots/01-kalendar-desktop.png)

Šta vidite:

- Obojena traka je boravak sa imenom gosta i brojem rezervacije. Zelena traka je gost koji je trenutno u objektu, plava
  je gost čiji se dolazak očekuje. Traka sa isprekidanom ivicom nastavlja se i van prikazanih dana.
- Dva reda ispod jedinica pokazuju koliko je jedinica slobodno po tipu za svaki dan. Crvena nula znači da nema slobodnih.
- U gornjem redu je „Poslovni dan" sa datumom. To je dan koji je u programu otvoren (vidi poglavlje 8).

Šta možete:

- „Nedelju ranije", „Nedelju kasnije" i „Danas" pomeraju prikaz. Polje „Od" bira početni dan, a „Prikaz" 14 ili 31 dan.
- Klik na slobodan dan jedinice otvara novu rezervaciju sa već upisanom jedinicom i datumom dolaska.
- Boravak bez jedinice (rezervisan samo na tip) prevucite na jedinicu tog tipa ili izaberite jedinicu ispod kalendara.
- Klik na traku otvara rezervaciju.

Ako je licenca istekla, dugme „Nova rezervacija" je ugašeno (poglavlje 9).

## 3. Nova rezervacija

„Nova rezervacija" (dugme na kalendaru ili u meniju). Rezervacija koju napravi recepcija odmah je potvrđena.

1. Upišite ime i prezime gosta. E-adresa i telefon nisu obavezni, ali bez e-adrese potvrda se ne može poslati gostu.
2. Izaberite dolazak i odlazak. Dolazak ne može biti pre otvorenog poslovnog dana. Boravak može trajati najviše 365 noći.
3. U polju „Smeštaj" izaberite tip (jedinica se dodeljuje kasnije) ili tačno određenu jedinicu.
4. Izaberite cenovnik i upišite broj odraslih i dece.
5. Pritisnite „Izračunaj cenu". Ispod se pojavi cena za svaku noć i ukupan iznos.
6. Ako je sve u redu, pritisnite „Potvrdi rezervaciju". Otvara se stranica rezervacije.

Ako promenite bilo šta posle izračunavanja, cenu računate ponovo. Najčešće poruke u ovom koraku:

- „Nema slobodnih jedinica za {dan}": tog dana je sve prodato ili blokirano. Probajte druge datume ili tip.
- „Za {dan} nije uneta cena": cenovnik nema cenu za taj dan. Javite menadžeru, cene unosi on.
- „Datum dolaska je pre otvorenog poslovnog dana": izaberite dolazak od poslovnog dana nadalje.

Snimak ekrana obrasca: snimak nedostaje.

## 4. Rezervacija: pregled, izmena, otkaz

![Rezervacija sa boravkom i gostima](../screenshots/03-rezervacija-desktop.png)

Stranica rezervacije pokazuje nosioca, status, boravak (datumi, noći, tip, jedinica, broj gostiju), iznos i vezu „Folio".

Statusi rezervacije: „Na upitu", „Potvrđena", „Otkazana", „Gost nije došao". Statusi boravka: „Očekuje se", „U objektu",
„Odjavljen", „Otkazan", „Nije došao".

Šta radite odavde:

- **Dodela ili premeštaj jedinice.** Ako je boravak rezervisan na tip, izaberite jedinicu i pritisnite „Dodeli", odnosno
  „Premesti". Radi dok je boravak očekivan ili u objektu. Ako jedinica ne može (zauzeta ili blokirana), program kaže zašto.
- **Gosti na boravku.** „Dodaj gosta" dodaje drugog gosta. Nosioca ne možete ukloniti dok ne postavite drugog nosioca.
- **Poruke gostu.** Potvrda i otkaz idu e-poštom. Ako piše „Nije poslato: SMTP nije podešen", pošta nije podešena i to
  javite vlasniku. Ako gost nema e-adresu, poruka se ne može poslati.
- **Firma.** Ako rezervaciju plaća firma, firma se bira na rezervaciji (potrebna je licenca za firme). Firme sami ne
  uređujete, to rade vlasnik i menadžer.

**Otkaz.** Dugme „Otkaži rezervaciju" pita „Otkazivanje oslobađa sve noći ove rezervacije. Nastaviti?". „Da, otkaži" je
konačno za ovu rezervaciju. Otkazati se može samo dok nijedan boravak nije prijavljen niti odjavljen. Gosta koji je već
u objektu ne otkazujete, nego ga odjavljujete (poglavlje 6).

Ako program kaže „Rezervaciju je u međuvremenu neko izmenio", neko drugi je u isto vreme promenio rezervaciju. Osvežite
stranicu i ponovite.

## 5. Dolazak: prijava gosta

Dugme „Prijavi gosta" se pojavljuje na stranici rezervacije samo kad su ispunjena tri uslova:

1. Rezervacija je potvrđena.
2. Dolazak je na dan koji je trenutno otvoren poslovni dan.
3. Boravku je dodeljena jedinica. Bez nje program kaže „Prvo dodelite jedinicu boravku."

Pritisnite „Prijavi gosta". Status boravka postaje „U objektu" i program javlja „Gost je prijavljen."

Kad dugme ne postoji:

- „Rezervacija nije potvrđena, pa se gost ne može prijaviti." Rezervacija je na upitu.
- „Dolazak {datum}" umesto dugmeta: gost dolazi kasnije.
- „Poslovni dan {datum} nije zatvoren. Zatvorite dan da biste prijavili gosta." Otvoren je jučerašnji poslovni dan, a gost
  je stigao danas. Dok se dan ne zatvori (poglavlje 8), danas se ne prijavljuje niko. Veza „Zatvorite dan" vodi na ekran
  Poslovni dan.
- Licenca je istekla ili je neispravna: prijava gosta ne radi (poglavlje 9).

Podatke o gostima (dodatni gosti) upisujete na istoj stranici, u delu „Gosti". Prijavu stranih državljana u državnu
evidenciju (e-Turista) ovo uputstvo ne opisuje: nije potvrđeno da je uključena u vašoj instalaciji.

## 6. Odlazak: odjava gosta

Na stranici rezervacije, za gosta koji je „U objektu", pritisnite „Odjavi gosta". Otvara se „Pregled odjave":

- „Noći koje se knjiže" su noći koje će biti dodate na folio.
- „Rani odlazak" se prikaže ako gost odlazi pre planiranog datuma. Noći koje se oslobađaju vraćaju se u prodaju.
- „Saldo" je iznos koji gost još duguje (ili preplata).

**Odjava je moguća samo kad je saldo nula.** Ako nije, pritisnite vezu „Folio", naplatite razliku (poglavlje 7), pa ponovo
otvorite pregled odjave. Kad je saldo nula, pojavi se „Potvrdi odjavu". Posle nje program javlja „Gost je odjavljen."

Dva izuzetka na koja treba obratiti pažnju:

- Ako gost ima preplatu (saldo ispod nule), povraćaj radi samo menadžer ili vlasnik. Recepcija vidi poruku „Povraćaj
  preplate radi menadžer ili vlasnik." i zove menadžera.
- Ako je poslovni dan zakasnio (nije zatvoren jučerašnji), program upozorava da neke noći neće biti naplaćene jer dan nije
  zatvoren. Bolje je prvo zatvoriti dan, pa onda odjaviti gosta. Ako ipak odjavljujete bez naplate, morate da potvrdite
  polje „Razumem da noć neće biti naplaćena i odjavljujem gosta." Ovo radite samo uz dogovor sa menadžerom.

Ako licenca uključuje čišćenje, odjava pravi zadatak čišćenja za tu jedinicu (poglavlje 10).

Snimak ekrana pregleda odjave: snimak nedostaje.

## 7. Naplata i računi

Sa stranice rezervacije, veza „Folio" otvara folio boravka: sve što gost duguje i sve što je platio.

![Folio sa zaduženjem, plaćanjem i saldom](../screenshots/04-folio-placanje-desktop.png)

Na vrhu su tri iznosa: „Ukupno", „Plaćeno" i „Saldo". Ispod su dugmad:

- **Dodaj zaduženje**: dodatna usluga ili naknada (npr. mini bar). Upisujete vrstu, opis i iznos sa uračunatim PDV-om.
  Ako je u podešavanjima objekta upisano više PDV stopa, birate i stopu.
- **Naplati**: unosite način plaćanja (gotovina, kartica, virman, a uz firmu i „Na račun firme"), iznos i po želji
  referencu. Predloženi iznos je trenutni saldo. Ako upišete više od salda, program traži da još jednom pritisnete
  „Naplati" i kaže koliku preplatu gost ostaje.
- **Nefiskalni račun** i **Predračun**: izdaju dokument koji se može odštampati (A4 ili termalni 80 mm).

Važno o računima:

- Dokument „Nefiskalni račun" ima broj oblika **N-2026-000001** (slovo N, godina, redni broj). Predračun počinje slovom P,
  faktura firmi slovom F.
- Na svakom stoji „Ovo nije fiskalni račun." Fiskalizacija u ovom programu nije uključena. Na folio ekranu to piše žutim
  baner: „Fiskalizacija još nije uključena; plaćanja se beleže bez fiskalnog računa." Pravni fiskalni
  račun izdajete na način koji ste do sada koristili; ovaj program ga ne zamenjuje. Ako niste sigurni, pitajte vlasnika.
- Dokument je snimak trenutka izdavanja. Ako posle toga dodate zaduženje ili plaćanje, izdajte novi dokument.
- Folio bez ijedne stavke ili plaćanja ne može da izda dokument („Folio nema nijednu stavku ni plaćanje").
- Slanje fakture firmi na SEF (elektronske fakture) nije uključeno: provajder je prazan i fakture ne stižu do SEF-a.
- Plaćanje „Kartica" je ručna evidencija da je gost platio karticom na vašem terminalu. Program ne naplaćuje karticu.

Greške unosa kod naplate poručuju se na ekranu: „Unesite iznos u dinarima, na primer 1.500,00." i „Iznos mora biti veći od nule."

**Storno i povraćaj** (poništavanje stavke ili plaćanja, „Vrati novac") rade samo menadžer i vlasnik. Recepcija vidi
napomenu „Storno stavki i plaćanja radi menadžer ili vlasnik." Ako ste pogrešno uneli iznos, ne pokušavajte da ga
„popravite" novim unosom: pozovite menadžera da stornira.

Snimci ekrana dijaloga „Naplati" i izdatog dokumenta: snimak nedostaje.

## 8. Poslovni dan i zatvaranje dana

Program ima „otvoren poslovni dan". Prijave, odjave i noćenja se knjiže na njega. Datum je prikazan u zaglavlju svake
stranice („Poslovni dan: 9.12.").

![Ekran Poslovni dan](../screenshots/07-poslovni-dan-desktop.png)

Ekran „Poslovni dan" pokazuje, za otvoren dan: prijave i odjave na taj dan, goste u objektu, noći za knjiženje i goste koji
nisu došli. Ispod je spisak zatvorenih dana sa dugmetom „Izveštaj".

**Šta radi zatvaranje.** Dugme „Zatvori dan {datum}" otvara pitanje: „Proknjižiće se {broj} noći. … Posle toga se otvara
sledeći poslovni dan. Zatvaranje se ne može poništiti."

- Za svakog gosta koji je u objektu knjiži se noćenje na folio.
- Gosti koji su imali potvrđen dolazak do tog dana, a nisu prijavljeni, dobijaju status „Nije došao". Na ekranu piše
  „Za {broj} gosta se beleži nije došao". Da li se tada naplaćuje prva noć, zavisi od podešavanja objekta („Kad gost ne
  dođe" u Poslovanju); u izveštaju piše „Zaduženo {iznos}" ili „Bez naplate". Podešavanje menja samo menadžer.
- Otvara se sledeći dan.

**Zatvaranje je trajno.** Ne može da se poništi ni ispravi iz programa. Zato pre pritiska na „Potvrdi zatvaranje":

1. Proverite da su svi gosti koji su trebali da dođu danas prijavljeni. Oni koji nisu, postaju „nije došao".
2. Proverite da su gosti koji odlaze odjavljeni. Dok ima neodjavljenih, dugme je ugašeno i spisak „Gosti koji još nisu
   odjavljeni" pokazuje ko je ostao (poruka „Gosti koji odlaze još nisu odjavljeni").
3. Dan koji još nije počeo ne može se zatvoriti.

Zatvaranje smeju da urade **vlasnik, menadžer i recepcija**. Ipak, dogovorite u vašem objektu ko ga radi i kad. Objekat
može da ima podešeno automatsko zatvaranje u određeno vreme (podešava menadžer); tada ne zatvarate ručno.

Ako zatvaranje ne uspe, dan ostaje otvoren i program kaže zašto. Poruka „Noćenje nije moglo da se proknjiži, pa je dan
ostao otvoren. Obratite se podršci." znači pozvati podršku, ne ponavljati bez razmišljanja.

Po zatvaranju se prikazuje izveštaj dana (prijave, odjave, proknjižene noći, goste koji nisu došli). Snimak izveštaja i
pitanja za potvrdu: snimak nedostaje.

## 9. Poruke o licenci

Program radi uz licencu. Njeno stanje piše u traci iznad ekrana. Recepcija ne može da obnovi licencu: obaveštava
vlasnika ili menadžera, oni obnavljaju pretplatu kod dobavljača sistema (bilo koja poruka iz ovog poglavlja završava
istim: „Obavestite vlasnika ili menadžera.").

| Stanje (kako piše) | Šta znači | Šta radi, a šta ne |
|---|---|---|
| **Aktivna** | Licenca važi. | Sve radi. Traka se ne vidi, osim upozorenja 14, 7 i 1 dan pre isteka („Licenca ističe za 7 dana"). |
| **U periodu odlaganja** (grace) | Licenca je istekla, ali ima dodatni rok. | Sve radi bez ograničenja do datuma i sata koji piše u traci. Posle toga počinje sledeće stanje. |
| **Istekla**, siguran režim (samo čitanje) | Rok je prošao. | Rade pregled, odjava gostiju, naplata, izdavanje računa i zatvaranje dana. Ne rade nove rezervacije, prijava gostiju, zaduženja i izmene podešavanja. Dugmad su ugašena. |
| **Istekla**, zaključano | Rok je prošao, a objekat je podešen na potpuno zaključavanje. | Ne radi ništa osim prijave i obaveštenja. |
| **Pretplata suspendovana ili otkazana** | Pretplatu je zaustavio dobavljač. | Pregled i nove radnje ne rade. Na serveru su odjava, naplata i zatvaranje dana dozvoljeni, ali se neki ekrani možda neće otvoriti. U zaključanom režimu ne radi ni to. |
| **Instalacija opozvana** | Dobavljač je opozvao instalaciju. | Isto kao suspendovana pretplata. |
| **Neispravna** | Licenca ne prolazi proveru (oštećena, drugi proizvod, pogrešan sat servera). | Poruka kaže razlog. Obratite se podršci. |
| **Nije aktivirana** | „Instalacija još nije aktivirana." | Aktivaciju radi vlasnik prvim podešavanjem. |

Ako ekran kaže „Licenca nije ispravna, pa prijava gosta nije moguća", gosta ne prijavljujete dok se licenca ne popravi.

Koga zvati: vlasnika ili menadžera. U porukama o neispravnoj ili opozvanoj licenci piše „Obratite se podršci"; to
rešava vlasnik sa dobavljačem sistema. Kontakt podrške nije upisan u programu ni u repou, pa ga zapišite na mesto koje
dogovorite sa vlasnikom.

Ako server nije dostupan, program piše „Server nije dostupan. Proverite vezu i pokušajte ponovo." To nije licenca. Proverite
mrežu i osvežite stranicu.

Snimak trake o licenci: snimak nedostaje.

## 10. Čišćenje

Stavka „Čišćenje" u meniju postoji samo ako licenca uključuje modul za čišćenje. Tabla čišćenja pokazuje sve jedinice:

- stanje („prljava", „čista", „pregledana"),
- gosta koji je u njoj i kad odlazi („Odlazi danas"),
- otvoren zadatak („Odjava gosta" ili „Ručni zadatak").

Kad odjavite gosta, jedinica postaje prljava i dobija zadatak „Odjava gosta". Recepcija tablu vidi. Označavanje čistom
jedinicom, završavanje zadatka, nove zadatke i dodelu čistačici rade vlasnik, menadžer i osoblje za čišćenje. Recepcija
ta dugmad nema. Ako je soba spremna, a nije označena, javite menadžeru.

**Link za čistačice je tajna.** Čistačica ima poseban link koji otvara na telefonu bez prijave i vidi samo zadatke koji
su joj dodeljeni. Link pravi menadžer ili vlasnik i program ga prikazuje samo jednom. Ko ima link, može da završava
zadatke u njeno ime.

- Ne pišite link u grupe sa mnogo ljudi, ne fotografišite ga i ne ostavljajte na ekranu.
- Ako čistačica izgubi telefon ili je otišla, javite menadžeru: on pravi „Novi link" (stari odmah prestaje da radi) ili
  „Deaktiviraj".
- Ako čistačica dobije poruku „Čišćenje trenutno nije dostupno. Javite se recepciji.", link ne važi ili je licenca
  istekla. Recepcija ga ne obnavlja nego zove menadžera.

U ovom dokumentu nema nijednog stvarnog linka. Snimak table čišćenja: snimak nedostaje.

## 11. iCal kanali (Booking, Airbnb, Expedia)

iCal je način da kalendar kanala i naš kalendar razmenjuju zauzete datume. Ova stavka postoji samo uz licencu za kanale.
Stavku „iCal kalendari" u meniju vide vlasnik, menadžer i recepcija; veze sa kanalima podešavaju vlasnik i menadžer.

**Šta se desi kad gost rezerviše preko kanala:**

1. Program redovno povlači kalendar kanala. Naš kalendar tada prikazuje zauzete noći kao blok
   „Zauzeto na kanalu (iCal)". Takvu noć program ne prodaje ponovo.
2. iCal ne šalje ime gosta ni broj osoba. Blok nije prava rezervacija.
3. Da biste dobili pravu rezervaciju, kliknite na blok i izaberite „Pretvori u rezervaciju". Imena i broj gostiju upisujete
   sa kanala. Datumi i jedinica dolaze sa kanala i ne menjaju se. Boravak koji je već počeo rezerviše se od današnje noći.
   Ne radi u sigurnom režimu.
4. Ako kanal otkaže rezervaciju, naša rezervacija se ne otkazuje sama. Pojavi se upozorenje „Otkazano na kanalu?". Proverite
   na kanalu, otkažite našu rezervaciju ako je treba, pa pritisnite „Zatvori stavku".

**Upozorenja na kalendaru** (žuta traka „Upozorenja iCal kalendara"):

- „Moguća dupla rezervacija": ista noć je zauzeta i na kanalu i kod nas. Pogledajte obe i dogovorite sa menadžerom koga
  premestiti.
- „Nije sinhronizovan {vreme} (zastarelo)": kanal duže od 30 minuta nije povučen. Dok je tako, rezervacije sa kanala koje
  nismo videli ne zatvaraju noći. Proverite kanal ručno pre prodaje.
- „Povlačenje ne uspeva": uz razlog (adresa više ne važi, kanal nije odgovorio i slično). Javite menadžeru.

**Zapamtite:** iCal nije trenutan. Između rezervacije na kanalu i zatvaranja kod drugih prođe od 15 minuta do nekoliko
sati, pa je u tom prozoru moguća dupla rezervacija. Ako je kalendar pun, a kanal prodaje, proverite oba.

Neki kanali nemaju iCal ili ga nemaju za sve naloge. U programu su svi kanali označeni kao „Neprovereno za vaš nalog", a za
Expediju nije potvrđeno da iCal postoji. Šta kanal nudi, piše u podešavanjima iCal kalendara („Uputstvo po kanalu"). Izvoz
naših zauzetih noći kanalu („Izvoz stiže kasnije") još ne radi; radi samo uvoz sa kanala.

Snimak ekrana kalendara sa blokom sa kanala i trake sa upozorenjem: snimak nedostaje.

## 12. Najčešće greške

| Poruka | Uzrok | Šta uraditi |
|---|---|---|
| Neispravna e-adresa ili lozinka. | Pogrešan unos. | Ponovite. Posle više promašaja nalog se zaključava 15 minuta. |
| Previše neuspešnih pokušaja prijave. | Zaključavanje. | Sačekajte 15 minuta ili zovite menadžera. |
| Vaša uloga nema pravo na ovu radnju. | Radnja je za menadžera ili vlasnika (storno, povraćaj, podešavanja). | Pozovite menadžera. |
| Rezervaciju je u međuvremenu neko izmenio. | Dva korisnika u isto vreme. | Osvežite stranicu, proverite stanje, ponovite. |
| Jedinica je već zauzeta u tom periodu / blokirana. | Dodela ili premeštaj na zauzetu jedinicu. | Izaberite drugu jedinicu iz iste liste. |
| Prvo dodelite jedinicu boravku. | Gost nema jedinicu. | Dodelite je na stranici rezervacije. |
| Rezervacija nije potvrđena, pa se gost ne može prijaviti. | Rezervacija je na upitu. | Pitajte menadžera. |
| Zatvorite poslovni dan pre prijave gosta. | Otvoren je jučerašnji dan. | Zatvorite dan (poglavlje 8). |
| Saldo folija nije nula. Naplatite ili vratite razliku pre odjave. | Gost duguje ili ima preplatu. | Naplatite na foliju. Preplatu vraća menadžer. |
| Folio je zatvoren i ne prima nove stavke ni plaćanja. | Folio je zaključen. | Možete samo izdati dokument. Ostalo ide preko menadžera. |
| Gosti koji odlaze još nisu odjavljeni. | Zatvaranje dana je blokirano. | Odjavite goste sa spiska. |
| Poslovni dan još nije počeo i ne može da se zatvori. | Pokušaj zatvaranja budućeg dana. | Sačekajte da dan počne. |
| Licenca je istekla… | Poglavlje 9. | Obavestite vlasnika ili menadžera. |
| Server nije dostupan. | Mreža ili server. | Proverite vezu, osvežite. Ako traje, javite vlasniku. |
| Zahtev je poslat sa druge adrese i odbijen je. | Program je otvoren preko pogrešne adrese. | Otvorite recepciju direktno sa adrese koju vam je dao vlasnik. |

Ako greška nije ovde, prepišite je tačno kako piše i javite menadžeru.

## 13. Čega u ovom programu nema

- Fiskalizacije i fiskalnih računa. Postoje samo nefiskalni računi (N-) i predračuni (P-).
- Slanja faktura na SEF.
- Naplate karticom kroz program: kartica se samo evidentira.
- Ručnog unosa .ics fajla sa kanala.

---

Dopunjeno 23.12.2026. Pitanja ili ispravke šaljite vlasniku sistema.
