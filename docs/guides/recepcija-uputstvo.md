# Uputstvo za recepciju

Za one koji rade na recepciji hotela ili apartmana. Opisuje ono što recepcija stvarno radi u programu: prijava, kalendar,
spisak i pretraga rezervacija, nova rezervacija, promena datuma i premeštanje gosta, dolazak i odlazak, naplata,
zatvaranje dana i šta se dešava kad licenca istekne ili se pretplata suspenduje.

Tekst je sastavljen prema izvornom kodu i ugovorima u repou (stanje 27.12.2026). Program nije pokretan zbog ovog
uputstva, pa nijedan korak nije proban uživo. Gde nešto nisam mogao da potvrdim, piše „nepotvrđeno".

Snimci ekrana su iz probne instalacije sa izmišljenim gostima, snimljeni 9.12.2026, pre nego što su dodati spisak
rezervacija, promena datuma i premeštanje gosta. Zato ti ekrani na snimcima nisu prikazani. Vaš meni može imati više
ili manje stavki, jer ih licenca i vaša uloga uključuju ili sakrivaju. Gde snimka nema, piše „snimak nedostaje".

Adresu recepcije vam daje vlasnik ili menadžer. Ovde je ne navodimo.

## 1. Prijava

Otvorite adresu recepcije i unesite e-adresu i lozinku, pa „Prijavi se".

- Recepcija se prijavljuje samo e-adresom i lozinkom.
- Vlasnik i menadžer posle lozinke unose i šestocifreni kod iz aplikacije za autentifikaciju. Polje „Kod iz aplikacije"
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
- Gost koji je premešten iz jedinice u jedinicu prikazan je u dva dela. Na staroj jedinici traka je bleđa, sa
  isprekidanom ivicom, i traje do dana premeštanja. Na novoj jedinici traje od tog dana do odlaska.
- Dva reda ispod jedinica pokazuju koliko je jedinica slobodno po tipu za svaki dan. Crvena nula znači da nema slobodnih.
- Jedinica koja nije očišćena ima uz ime oznaku „prljava".
- U gornjem redu je „Poslovni dan" sa datumom. To je dan koji je u programu otvoren (vidi poglavlje 9).

Šta možete:

- „Nedelju ranije", „Nedelju kasnije" i „Danas" pomeraju prikaz. Polje „Od" bira početni dan, a „Prikaz" 14 ili 31 dan.
- Klik na slobodan dan jedinice otvara novu rezervaciju sa već upisanom jedinicom i datumom dolaska.
- Klik na traku otvara rezervaciju.
- Boravak koji još nema jedinicu (rezervisan samo na tip) vidi se u redu „Nedodeljeno". Prevucite ga na jedinicu tog
  tipa ili izaberite jedinicu u spisku „Nedodeljeni boravci" ispod kalendara i pritisnite „Dodeli".
- Traku boravka koji već ima jedinicu možete prevući na drugu jedinicu istog tipa. To važi i za gosta koji čeka dolazak
  i za gosta koji je u objektu. Za gosta u objektu program prvo pita „Premestiti gosta iz sobe … u sobu …?"; ako
  odgovorite „Otkaži", ništa se ne šalje. Datumi se prevlačenjem ne menjaju.
- Traka dela boravka koji je gost već napustio (bleđa, sa isprekidanom ivicom) ne može da se prevuče.
- Prevlačenje je namenjeno mišu. Na telefonu i uz tastaturu boravak premeštate dugmetom „Premesti" na stranici
  rezervacije (poglavlje 5).

Ako je licenca istekla, dugme „Nova rezervacija" i prevlačenje su ugašeni, a kalendar se samo gleda (poglavlje 10).

## 3. Rezervacije: dolasci, odlasci, pretraga

Stavka „Rezervacije" u meniju otvara spisak za jedan dan. Nema je u meniju osoblja za čišćenje.

Na vrhu je polje „Dan". Podrazumeva se otvoren poslovni dan. Ispod su liste, svaka sa brojem u naslovu:

- „Kasni dolasci" se vidi samo kad ima ljudi na spisku. To su gosti čiji je dolazak bio pre izabranog dana, a još nisu
  prijavljeni. Ostaju na spisku dok se ne prijave ili dok se dan ne zatvori.
- „Dolasci" su gosti koji dolaze izabranog dana.
- „Odlasci" su gosti koji su u objektu, a odlaze izabranog dana ili ranije.
- „U kući" su svi gosti koji su sada u objektu.

Svaki red ima broj rezervacije i ime gosta (veza koja otvara rezervaciju), jedinicu (ili „Jedinica nije dodeljena"),
datume i status boravka. Otkazani, odjavljeni i „nije došao" boravci nisu ni na jednoj listi. Svaka lista pokazuje
najviše 500 redova; ako je presečena, program to kaže.

Na tom spisku nema dugmadi za prijavu i odjavu. Otvorite rezervaciju (poglavlja 6 i 7).

Ispod listi je „Pretraga rezervacija". U polje upišite broj rezervacije, ime gosta, e-adresu ili telefon i pritisnite
„Traži". Rezultat je spisak rezervacija sa datumima i statusom. Pretraga vraća najviše 500 rezervacija; ako ih ima
toliko, program traži da suzite pretragu. Prazno polje briše rezultat. Kad ništa ne odgovara, piše „Nema rezervacija".

Ako pretplata nije aktivna, ovaj ekran pokazuje samo goste u kući (poglavlje 10).

Snimak ekrana spiska rezervacija: snimak nedostaje.

## 4. Nova rezervacija

„Nova rezervacija" (dugme na kalendaru). Rezervacija koju napravi recepcija odmah je potvrđena. Gost koji dolazi bez
rezervacije ide istim putem u dva koraka: napravite rezervaciju sa dolaskom danas, pa na njoj pritisnete „Prijavi gosta"
(poglavlje 6). Prijave jednim klikom nema.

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

## 5. Rezervacija: pregled, izmena, otkaz

![Rezervacija sa boravkom i gostima](../screenshots/03-rezervacija-desktop.png)

Stranica rezervacije pokazuje nosioca, status, napomenu, boravke (datumi, noći, tip, jedinica, broj gostiju), iznos i
vezu „Folio". Do nje se dolazi iz kalendara, sa spiska „Rezervacije" ili iz pretrage. Snimak je pravljen pre novih
dugmadi „Promeni datume" i „Premesti" i ne prikazuje ih.

Statusi rezervacije: „Na upitu", „Potvrđena", „Otkazana", „Gost nije došao". Statusi boravka: „Očekuje se", „U objektu",
„Odjavljen", „Otkazan", „Nije došao".

Svaki boravak ima svoj blok sa ovim delovima, redom odozgo.

### Jedinica: dodela i premeštanje

Ako je boravak rezervisan na tip, izaberite jedinicu iz spiska „Jedinica" i pritisnite „Dodeli". Ako već ima jedinicu,
dugme se zove „Premesti". Spisak sadrži samo aktivne jedinice istog tipa; u drugi tip sobe se ne premešta.

- Gost koji čeka dolazak: „Premesti" menja dodelu jedinice. Datumi ostaju isti.
- Gost koji je u objektu: „Premesti" ga stvarno seli. Program javlja „Boravak je premešten na jedinicu …". Ako je nova
  jedinica prljava, doda se „Jedinica je prljava, još nije očišćena." i treba zatražiti čišćenje.
- Ako objekat ima modul za čišćenje, stara jedinica posle premeštanja postaje prljava i dobija zadatak čišćenja
  (poglavlje 11).
- Premeštanje važi od otvorenog poslovnog dana. Noći koje su prošle ostaju na staroj jedinici.
- Jedinicu u koju se gost premešta ne možete zauzeti dok je u njoj drugi gost, čak i ako on danas odlazi. Dok se on ne
  odjavi, program kaže „Jedinica je već zauzeta u tom periodu." Blokiranu jedinicu odbija porukom „Jedinica je
  blokirana u tom periodu."
- Drugi tip sobe odbija poruka „Jedinica nije rezervisanog tipa."

Cena se premeštanjem ne menja. Radi samo uz punu licencu.

### Promeni datume

Dugme „Promeni datume" je na boravku čija je rezervacija potvrđena, dok je boravak „Očekuje se" ili „U objektu".

- Za gosta koji čeka dolazak menjaju se dolazak i odlazak. Dolazak ne može biti pre otvorenog poslovnog dana.
- Za gosta u objektu menja se samo odlazak (produženje ili skraćenje). Dolazak se ne menja: „Dolazak prijavljenog gosta
  se ne menja." Odlazak ne može biti pre otvorenog poslovnog dana; na sam taj dan može.

Postupak: izaberite nove datume, pa „Pregled". Program ništa ne menja, samo pokaže:

- „Noći koje se dodaju" sa cenom svake noći,
- „Noći koje se uklanjaju",
- „Razliku u ceni".

Nove noći se računaju po današnjem cenovniku. Noći koje ostaju zadržavaju dogovorenu cenu. Cenu ručno ne upisujete.
Ako se pregled ne slaže sa onim što ste hteli, promenite datume i ponovite „Pregled". „Potvrdi" šalje tačno ono što je
pregled pokazao. „Odustani" zatvara panel.

Šta ne može:

- Noć za koju je smeštaj već knjižen na folio ne može da se ukloni. Program piše „Smeštaj za noći … je već knjižen na
  folio, pa se one ne mogu ukloniti.", a „Potvrdi" je ugašeno.
- Isti datumi kao pre: „Datumi su isti kao pre."
- Rezervacija koja nije potvrđena ili boravak koji je odjavljen, otkazan ili „nije došao" nemaju ovo dugme.

Posle uspeha piše „Datumi boravka su promenjeni." Ako je za rezervaciju poslat link za plaćanje karticom, promena
datuma ga poništava i gost dobija novi (nepotvrđeno na ekranu; piše u ugovoru). Ako je gost ipak platio stari link,
program javlja da je uplata proknjižena, ali da iznos možda ne odgovara, pa proverite folio. Dok je licenca istekla ili
neispravna, dugme je ugašeno.

Da li sme da produži boravak i recepcija, vlasnik još potvrđuje. Za sada sme.

### Gosti na boravku

Deo „Gosti (x od y)" pokazuje ko je upisan na boravak. Nosilac ima oznaku „Nosilac".

- „Dodaj gosta" otvara pretragu postojećih gostiju (ime, prezime, e-adresa ili telefon). Nađenog gosta dodajete sa „Dodaj".
  Ako ga nema, popunite „Novi gost" (ime i prezime su obavezni, e-adresa i telefon nisu) i pritisnite „Dodaj novog gosta".
- Boravak ima mesta za onoliko gostiju koliko ima odraslih i dece. Kad je pun, dugme je ugašeno i piše „Boravak je pun: nema
  mesta za još jednog gosta."
- Uz svakog gosta koji nije nosilac stoje „Postavi kao nosioca" i „Ukloni". Nosioca ne možete ukloniti dok ne postavite
  drugog.
- „Izmeni" stoji uz svakog gosta, i uz nosioca. Ispravljate ime, prezime, e-adresu i telefon, pa „Sačuvaj". Šalje se samo
  ono što ste promenili; obrisana e-adresa ili telefon se brišu i kod gosta. Izmena važi za tog gosta na svim
  rezervacijama, a ime nosioca na vrhu stranice se odmah osveži. Ime i prezime ne smeju ostati prazni („Unesite ime i
  prezime gosta."). Radi samo uz punu licencu, dok boravak čeka dolazak ili je u objektu.
- Gosti se menjaju dok boravak čeka dolazak ili je u objektu. Pri tome je potrebna puna licenca.

### Napomena rezervacije

Napomena stoji ispod nosioca. „Izmeni napomenu" otvara polje sa brojačem (najviše 2000 znakova). „Snimi" čuva tekst i
stranica se ponovo učita; piše „Napomena je sačuvana.". Prazno polje briše napomenu („Napomena je obrisana."). „Otkaži"
zatvara polje bez izmene.

- Napomena se menja dok je rezervacija „Na upitu" ili „Potvrđena". Otkazana rezervacija i „Gost nije došao" nemaju dugme.
- Potrebna je puna licenca. Posle isteka, uz suspenziju ili opozvanu instalaciju dugme je ugašeno.
- U napomenu ne upisujte broj kartice ni podatke iz ličnog dokumenta. Napomena je interna beleška recepcije: vidi se
  samo na ekranu, nikad na odštampanoj potvrdi.

### Štampaj potvrdu

„Štampaj potvrdu" otvara potvrdu rezervacije na A4: broj rezervacije, naziv objekta, nosilac, dolazak i odlazak sa
brojem noći, tip smeštaja, broj osoba i ukupan iznos. Napomena, e-adresa, telefon, podaci kartice i podaci iz pravnog
profila (adresa, PIB) nisu na potvrdi. Boravak koji je otkazan ili „Nije došao" se ne štampa i ne ulazi u ukupan iznos. „Štampaj" šalje potvrdu
na štampač (meni i dugmad se ne štampaju), „‹ Nazad" vraća na rezervaciju. Dugme postoji samo na potvrđenoj
rezervaciji: nema ga na rezervaciji „Na upitu", otkazanoj, „Gost nije došao" ni na skraćenom prikazu gosta u kući pri
suspendovanoj pretplati.

### Poruke gostu, firma, otkaz

- Potvrda i otkaz idu e-poštom. Ako piše „Nije poslato: SMTP nije podešen", pošta nije podešena i to javite vlasniku. Ako
  gost nema e-adresu, poruka se ne može poslati.
- Ako rezervaciju plaća firma, firma se bira na rezervaciji (potrebna je licenca za firme). Firme sami ne uređujete, to
  rade vlasnik i menadžer.
- Dugme „Otkaži rezervaciju" pita „Otkazivanje oslobađa sve noći ove rezervacije. Nastaviti?". „Da, otkaži" je konačno
  za ovu rezervaciju. Otkazati se može samo dok nijedan boravak nije prijavljen niti odjavljen. Gosta koji je već u
  objektu ne otkazujete, nego ga odjavljujete (poglavlje 7).

Ako program kaže „Rezervaciju je u međuvremenu neko izmenio", neko drugi je u isto vreme promenio rezervaciju. Osvežite
stranicu i ponovite. Isto važi za svaku radnju iz ovog poglavlja.

Snimak ekrana panela „Promeni datume" i premeštanja: snimak nedostaje.

## 6. Dolazak: prijava gosta

Dugme „Prijavi gosta" se pojavljuje na stranici rezervacije samo kad su ispunjena tri uslova:

1. Rezervacija je potvrđena.
2. Dolazak je na dan koji je trenutno otvoren poslovni dan.
3. Boravku je dodeljena jedinica. Bez nje program kaže „Prvo dodelite jedinicu boravku."

Pritisnite „Prijavi gosta". Status boravka postaje „U objektu" i program javlja „Gost je prijavljen."

Kad dugme ne postoji:

- „Rezervacija nije potvrđena, pa se gost ne može prijaviti." Rezervacija je na upitu.
- „Dolazak {datum}" umesto dugmeta: gost dolazi kasnije.
- „Poslovni dan {datum} nije zatvoren. Zatvorite dan da biste prijavili gosta." Otvoren je jučerašnji poslovni dan, a gost
  je stigao danas. Dok se dan ne zatvori (poglavlje 9), danas se ne prijavljuje niko. Veza „Zatvorite dan" vodi na ekran
  Poslovni dan.
- Licenca je istekla ili je neispravna: prijava gosta ne radi (poglavlje 10).

Dodatne goste upisujete na istoj stranici, u delu „Gosti" (poglavlje 5). Prijavu stranih državljana u državnu evidenciju
(e-Turista) program još nema. Za to nema ni ekrana ni dugmeta, pa se radi mimo programa.

Gost koji nije došao do kraja poslovnog dana dobija status „Nije došao" pri zatvaranju dana. To se ne radi ručno. Gost
koji stigne posle toga dobija novu rezervaciju.

## 7. Odlazak: odjava gosta

Na stranici rezervacije, za gosta koji je „U objektu", pritisnite „Odjavi gosta". Otvara se „Pregled odjave":

- „Noći koje se knjiže" su noći koje će biti dodate na folio.
- „Rani odlazak" se prikaže ako gost odlazi pre planiranog datuma. Noći koje se oslobađaju vraćaju se u prodaju.
- „Saldo" je iznos koji gost još duguje (ili preplata).

Odjava je moguća samo kad je saldo nula. Ako nije, pritisnite vezu „Folio", naplatite razliku (poglavlje 8), pa ponovo
otvorite pregled odjave. Kad je saldo nula, pojavi se „Potvrdi odjavu". Posle nje program javlja „Gost je odjavljen."

Dva izuzetka na koja treba obratiti pažnju:

- Ako gost ima preplatu (saldo ispod nule), povraćaj radi samo menadžer ili vlasnik. Recepcija vidi poruku „Povraćaj
  preplate radi menadžer ili vlasnik." i zove menadžera.
- Ako je poslovni dan zakasnio (nije zatvoren jučerašnji), program upozorava da neke noći neće biti naplaćene jer dan nije
  zatvoren. Bolje je prvo zatvoriti dan, pa onda odjaviti gosta. Ako ipak odjavljujete bez naplate, morate da potvrdite
  polje „Razumem da noć neće biti naplaćena i odjavljujem gosta." Ovo radite samo uz dogovor sa menadžerom.

Ako licenca uključuje čišćenje, odjava pravi zadatak čišćenja za tu jedinicu (poglavlje 11).

Odjava radi i kad je licenca istekla (poglavlje 10).

Snimak ekrana pregleda odjave: snimak nedostaje.

## 8. Naplata i računi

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

Storno i povraćaj (poništavanje stavke ili plaćanja, „Vrati novac") rade samo menadžer i vlasnik. Recepcija vidi
napomenu „Storno stavki i plaćanja radi menadžer ili vlasnik." Ako ste pogrešno uneli iznos, ne pokušavajte da ga
„popravite" novim unosom: pozovite menadžera da stornira.

Snimci ekrana dijaloga „Naplati" i izdatog dokumenta: snimak nedostaje.

### Predračun, fiskalni i nefiskalni račun, test režim

**Predračun** pokazuje trenutno zaduženje i nosi natpis „NIJE FISKALNI RAČUN“. **Nefiskalni račun** nosi natpis „Ovo nije fiskalni račun.“ Nijedan ne zamenjuje fiskalni račun.

Obveznik fiskalizacije van test režima uvek izdaje fiskalni račun. Nefiskalni služi za test režim i za onoga ko nije obveznik. Ovaj program još ne izdaje fiskalne račune, pa ga obveznik izdaje na svom fiskalnom uređaju.

**Test režim (obuka)** uključuje i isključuje samo vlasnik, na ekranu Podešavanja → Poslovanje.

- Svaki novi dokument nosi natpis „TEST REŽIM - OBUKA, NE VAŽI“.
- Pravila naplate, fiskalizacije i storna ostaju ista.
- Prva prava uplata ga trajno gasi. Objekat koji već ima pravu uplatu ne može da ga uključi.

Na staging smo 28.12. u aplikaciji videli ekran za test režim. Predračun i test režim tamo nismo probali.

## 9. Poslovni dan i zatvaranje dana

Program ima „otvoren poslovni dan". Prijave, odjave i noćenja se knjiže na njega. Datum je prikazan u zaglavlju svake
stranice („Poslovni dan: 9.12.").

![Ekran Poslovni dan](../screenshots/07-poslovni-dan-desktop.png)

Ekran „Poslovni dan" pokazuje, za otvoren dan: prijave i odjave na taj dan, goste u objektu, noći za knjiženje i goste koji
nisu došli. Ispod je spisak zatvorenih dana sa dugmetom „Izveštaj".

Šta radi zatvaranje. Dugme „Zatvori dan {datum}" otvara pitanje: „Proknjižiće se {broj} noći. … Posle toga se otvara
sledeći poslovni dan. Zatvaranje se ne može poništiti."

- Za svakog gosta koji je u objektu knjiži se noćenje na folio.
- Gosti koji su imali potvrđen dolazak do tog dana, a nisu prijavljeni, dobijaju status „Nije došao". Na ekranu piše
  „Za {broj} gosta se beleži nije došao". Da li se tada naplaćuje prva noć, zavisi od podešavanja objekta („Kad gost ne
  dođe" u Poslovanju); u izveštaju piše „Zaduženo {iznos}" ili „Bez naplate". Podešavanje menja samo menadžer.
- Otvara se sledeći dan.

Zatvaranje je trajno. Ne može da se poništi ni ispravi iz programa. Zato pre pritiska na „Potvrdi zatvaranje":

1. Proverite da su svi gosti koji su trebali da dođu danas prijavljeni. Oni koji nisu, postaju „nije došao".
2. Proverite da su gosti koji odlaze odjavljeni. Dok ima neodjavljenih, dugme je ugašeno i spisak „Gosti koji još nisu
   odjavljeni" pokazuje ko je ostao (poruka „Gosti koji odlaze još nisu odjavljeni").
3. Dan koji još nije počeo ne može se zatvoriti.

Zatvaranje smeju da urade vlasnik, menadžer i recepcija. Ipak, dogovorite u vašem objektu ko ga radi i kad. Objekat
može da ima podešeno automatsko zatvaranje u određeno vreme (podešava menadžer); tada ne zatvarate ručno.

Ako zatvaranje ne uspe, dan ostaje otvoren i program kaže zašto. Poruka „Noćenje nije moglo da se proknjiži, pa je dan
ostao otvoren. Obratite se podršci." znači pozvati podršku, ne ponavljati bez razmišljanja.

Po zatvaranju se prikazuje izveštaj dana (prijave, odjave, proknjižene noći, goste koji nisu došli). Snimak izveštaja i
pitanja za potvrdu: snimak nedostaje.

## 10. Licenca

Program radi uz licencu. Njeno stanje piše u traci iznad ekrana. Recepcija ne može da obnovi licencu: obaveštava
vlasnika ili menadžera, oni obnavljaju pretplatu kod dobavljača sistema (bilo koja poruka iz ovog poglavlja završava
istim: „Obavestite vlasnika ili menadžera.").

| Stanje (kako piše) | Šta znači | Šta radi, a šta ne |
|---|---|---|
| **Aktivna** | Licenca važi. | Sve radi. Traka se ne vidi, osim upozorenja 14, 7 i 1 dan pre isteka („Licenca ističe za 7 dana"). |
| **U periodu odlaganja** (grace) | Licenca je istekla, ali ima dodatni rok. | Sve radi bez ograničenja do datuma i sata koji piše u traci. Posle toga počinje sledeće stanje. |
| **Istekla**, siguran režim (samo čitanje) | Rok je prošao. | Rade pregled, odjava gostiju, naplata, izdavanje računa i zatvaranje dana. Ne rade nove rezervacije, prijava gostiju, zaduženja i izmene podešavanja. Dugmad su ugašena. |
| **Istekla**, zaključano | Rok je prošao, a objekat je podešen na potpuno zaključavanje. | Ne radi ništa osim prijave i obaveštenja. |
| **Pretplata suspendovana ili otkazana** | Pretplatu je zaustavio dobavljač. | Vidi odeljak „Suspendovana pretplata" ispod. |
| **Instalacija opozvana** | Dobavljač je opozvao instalaciju. | Isto kao suspendovana pretplata. |
| **Neispravna** | Licenca ne prolazi proveru (oštećena, drugi proizvod, pogrešan sat servera). | Poruka kaže razlog. Obratite se podršci. |
| **Nije aktivirana** | „Instalacija još nije aktivirana." | Aktivaciju radi vlasnik prvim podešavanjem. |

Ako ekran kaže „Licenca nije ispravna, pa prijava gosta nije moguća", gosta ne prijavljujete dok se licenca ne popravi.

### Suspendovana pretplata (i opozvana instalacija)

Ovo nije isto što i istek roka. Pri isteku roka pregled ostaje. Pri suspenziji se zaključava i pregled, osim za goste
koji su već u kući.

Šta radi:

- Gost koji je u objektu može da se vidi, naplati i odjavi. Na spisku „Rezervacije" ostaju „Odlasci" i „U kući", a
  „Dolasci" su prazni uz poruku da se prikazuju samo gosti u kući.
- Stranica rezervacije gosta u kući se otvara, ali pokazuje samo boravke u kući. Od nosioca i gostiju vidite samo ime i
  prezime. E-adresa, telefon i napomena rezervacije se ne vide, a „Štampaj potvrdu" i „Izmeni napomenu" nisu ponuđeni.
- Folio gosta u kući i njegovi dokumenti se otvaraju. „Naplati" i izdavanje računa rade, a „Dodaj zaduženje" je ugašeno.
- „Odjavi gosta" radi. Posle odjave stranica rezervacije više ne može da se pročita jer gost nije u kući. Program zato
  zadrži poruku „Gost je odjavljen." i prikaže boravak kao odjavljen. Izdati račun otvorite pre odjave, jer se posle nje
  više ne čita.

Šta je zaključano:

- dolasci, prijava gosta i svi gosti koji još nisu stigli ili su već otišli,
- kalendar, nova rezervacija i izračun cene,
- pretraga rezervacija i spisak gostiju,
- promena datuma, premeštanje, dodavanje i uklanjanje gosta, otkaz rezervacije,
- jedinice i tipovi (zato stranica gosta u kući ne zna ime jedinice i ne piše „Jedinica nije dodeljena"),
- spisak zatvorenih dana na ekranu „Poslovni dan" i njihovi izveštaji.

Ekrani koji ne mogu da se pročitaju pišu „Pretplata je suspendovana ili otkazana. Obratite se podršci." Traka iznad
ekrana kaže da pregled i nove radnje ne rade i da se neki ekrani možda neće otvoriti. U zaključanom režimu dodaje da
ne rade ni odjava ni naplata.

Zatvaranje dana: ekran „Poslovni dan" i pod suspenzijom pokazuje otvoren dan i nudi „Zatvori dan", isto kao inače
(poglavlje 9). Ispod njega se ne vidi spisak zatvorenih dana.

Folio pod isteklom licencom ili suspenzijom: menadžer i vlasnik i dalje storniraju stavku napravljenu u test režimu
(„probna"), jer naplata i odjava čekaju na nju. Folio tada piše „(storno probne stavke radi)". Pravu stavku ne storniraju.

Ako je pretplata suspendovana, a objekat je podešen na potpuno zaključavanje, ne radi ništa, ni odjava ni naplata. Tada
gosta ne možete odjaviti u programu dok se pretplata ne obnovi.

Koga zvati: vlasnika ili menadžera. U porukama o neispravnoj ili opozvanoj licenci piše „Obratite se podršci"; to
rešava vlasnik sa dobavljačem sistema. Kontakt podrške nije upisan u programu ni u repou, pa ga zapišite na mesto koje
dogovorite sa vlasnikom.

Nepotvrđeno: kako tačno izgledaju delovi stranice rezervacije koji nisu navedeni gore (poruke gostu, kartični link,
online prijava) kad je pretplata suspendovana. Za njih je pouzdano samo da pod suspenzijom nisu namenjeni radu.

Ako server nije dostupan, program piše „Server nije dostupan. Proverite vezu i pokušajte ponovo." To nije licenca. Proverite
mrežu i osvežite stranicu.

Snimak trake o licenci: snimak nedostaje.

## 11. Čišćenje

Stavka „Čišćenje" u meniju postoji samo ako licenca uključuje modul za čišćenje. Tabla čišćenja pokazuje sve jedinice:

- stanje („prljava", „čista", „pregledana"),
- gosta koji je u njoj i kad odlazi („Odlazi danas"),
- otvoren zadatak („Odjava gosta" ili „Ručni zadatak").

Kad odjavite gosta, jedinica postaje prljava i dobija zadatak „Odjava gosta". Kad premestite gosta u objektu, stara
jedinica postaje prljava i dobija „Ručni zadatak", a „Odjava gosta" se pravi kasnije za jedinicu u kojoj gost završi
boravak. Recepcija tablu vidi. Označavanje čistom jedinicom, završavanje zadatka, nove zadatke i dodelu čistačici rade
vlasnik, menadžer i osoblje za čišćenje. Recepcija ta dugmad nema. Ako je soba spremna, a nije označena, javite menadžeru.

Link za čistačice je tajna. Čistačica ima poseban link koji otvara na telefonu bez prijave i vidi samo zadatke koji su
joj dodeljeni. Link pravi menadžer ili vlasnik i program ga prikazuje samo jednom. Ko ima link, može da završava zadatke
u njeno ime.

- Ne pišite link u grupe sa mnogo ljudi, ne fotografišite ga i ne ostavljajte na ekranu.
- Ako čistačica izgubi telefon ili je otišla, javite menadžeru: on pravi „Novi link" (stari odmah prestaje da radi) ili
  „Deaktiviraj".
- Ako čistačica dobije poruku „Čišćenje trenutno nije dostupno. Javite se recepciji.", link ne važi ili je licenca
  istekla. Recepcija ga ne obnavlja nego zove menadžera.

U ovom dokumentu nema nijednog stvarnog linka. Snimak table čišćenja: snimak nedostaje.

## 12. iCal kanali (Booking, Airbnb, Expedia)

iCal je način da kalendar kanala i naš kalendar razmenjuju zauzete datume. Ova stavka postoji samo uz licencu za kanale.
Stavku „iCal kalendari" u meniju vide vlasnik, menadžer i recepcija; veze sa kanalima podešavaju vlasnik i menadžer.

Šta se desi kad gost rezerviše preko kanala:

1. Program redovno povlači kalendar kanala. Naš kalendar tada prikazuje zauzete noći kao blok
   „Zauzeto na kanalu (iCal)". Takvu noć program ne prodaje ponovo.
2. iCal ne šalje ime gosta ni broj osoba. Blok nije prava rezervacija.
3. Da biste dobili pravu rezervaciju, kliknite na blok i izaberite „Pretvori u rezervaciju". Imena i broj gostiju upisujete
   sa kanala. Datumi i jedinica dolaze sa kanala i ne menjaju se. Boravak koji je već počeo rezerviše se od današnje noći.
   Ne radi u sigurnom režimu.
4. Ako kanal otkaže rezervaciju, naša rezervacija se ne otkazuje sama. Pojavi se upozorenje „Otkazano na kanalu?". Proverite
   na kanalu, otkažite našu rezervaciju ako je treba, pa pritisnite „Zatvori stavku".

Upozorenja na kalendaru (žuta traka „Upozorenja iCal kalendara"):

- „Moguća dupla rezervacija": ista noć je zauzeta i na kanalu i kod nas. Pogledajte obe i dogovorite sa menadžerom koga
  premestiti.
- „Nije sinhronizovan {vreme} (zastarelo)": kanal duže od 30 minuta nije povučen. Dok je tako, rezervacije sa kanala koje
  nismo videli ne zatvaraju noći. Proverite kanal ručno pre prodaje.
- „Povlačenje ne uspeva": uz razlog (adresa više ne važi, kanal nije odgovorio i slično). Javite menadžeru.

Zapamtite: iCal nije trenutan. Između rezervacije na kanalu i zatvaranja kod drugih prođe od 15 minuta do nekoliko
sati, pa je u tom prozoru moguća dupla rezervacija. Ako je kalendar pun, a kanal prodaje, proverite oba.

Neki kanali nemaju iCal ili ga nemaju za sve naloge. U programu su svi kanali označeni kao „Neprovereno za vaš nalog", a za
Expediju nije potvrđeno da iCal postoji. Šta kanal nudi, piše u podešavanjima iCal kalendara („Uputstvo po kanalu"). Izvoz
naših zauzetih noći kanalu („Izvoz stiže kasnije") još ne radi; radi samo uvoz sa kanala.

Nepotvrđeno: da uvoz sa kanala i upozorenja o dupliranju gledaju noći koje je premešten gost već proveo na staroj
jedinici. Posle premeštanja gosta proverite i kalendar kanala.

Snimak ekrana kalendara sa blokom sa kanala i trake sa upozorenjem: snimak nedostaje.

## 13. Najčešće greške

| Poruka | Uzrok | Šta uraditi |
|---|---|---|
| Neispravna e-adresa ili lozinka. | Pogrešan unos. | Ponovite. Posle više promašaja nalog se zaključava 15 minuta. |
| Previše neuspešnih pokušaja prijave. | Zaključavanje. | Sačekajte 15 minuta ili zovite menadžera. |
| Vaša uloga nema pravo na ovu radnju. | Radnja je za menadžera ili vlasnika (storno, povraćaj, podešavanja). | Pozovite menadžera. |
| Rezervaciju je u međuvremenu neko izmenio. | Dva korisnika u isto vreme. | Osvežite stranicu, proverite stanje, ponovite. |
| Jedinica je već zauzeta u tom periodu / blokirana. | Dodela ili premeštaj na zauzetu jedinicu. | Izaberite drugu jedinicu iz iste liste. Ako je u njoj gost koji danas odlazi, sačekajte njegovu odjavu. |
| Jedinica nije rezervisanog tipa. | Pokušaj premeštanja u drugi tip sobe. | Izaberite jedinicu istog tipa. |
| Gost je u kući; premestite ga radnjom „Premesti". | Gost u objektu se ne dodeljuje, nego premešta. | Koristite „Premesti" na stranici rezervacije. |
| Datumi su isti kao pre. | „Pregled" bez izmene datuma. | Promenite datum ili odustanite. |
| Dolazak prijavljenog gosta se ne menja. | Gostu u objektu menja se samo odlazak. | Promenite samo odlazak. |
| Smeštaj za noći … je već knjižen na folio, pa se one ne mogu ukloniti. | Skraćenje ispod noći koja je već zadužena. | Izaberite kasniji odlazak ili pozovite menadžera. |
| Prvo dodelite jedinicu boravku. | Gost nema jedinicu. | Dodelite je na stranici rezervacije. |
| Rezervacija nije potvrđena, pa se gost ne može prijaviti. | Rezervacija je na upitu. | Pitajte menadžera. |
| Zatvorite poslovni dan pre prijave gosta. | Otvoren je jučerašnji dan. | Zatvorite dan (poglavlje 9). |
| Saldo folija nije nula. Naplatite ili vratite razliku pre odjave. | Gost duguje ili ima preplatu. | Naplatite na foliju. Preplatu vraća menadžer. |
| Folio je zatvoren i ne prima nove stavke ni plaćanja. | Folio je zaključen. | Možete samo izdati dokument. Ostalo ide preko menadžera. |
| Gosti koji odlaze još nisu odjavljeni. | Zatvaranje dana je blokirano. | Odjavite goste sa spiska. |
| Poslovni dan još nije počeo i ne može da se zatvori. | Pokušaj zatvaranja budućeg dana. | Sačekajte da dan počne. |
| Pretplata je suspendovana ili otkazana. Obratite se podršci. | Pretplata je zaustavljena. | Poglavlje 10. Obavestite vlasnika ili menadžera. |
| Licenca je istekla… | Poglavlje 10. | Obavestite vlasnika ili menadžera. |
| Server nije dostupan. | Mreža ili server. | Proverite vezu, osvežite. Ako traje, javite vlasniku. |
| Zahtev je poslat sa druge adrese i odbijen je. | Program je otvoren preko pogrešne adrese. | Otvorite recepciju direktno sa adrese koju vam je dao vlasnik. |

Ako greška nije ovde, prepišite je tačno kako piše i javite menadžeru.

## 14. Čega u ovom programu nema

- Fiskalizacije i fiskalnih računa. Postoje samo nefiskalni računi (N-) i predračuni (P-).
- Slanja faktura na SEF.
- Naplate karticom kroz program: kartica se samo evidentira.
- Ručnog unosa .ics fajla sa kanala.
- Prijave gostiju u e-Turistu: nema ekrana ni dugmeta.
- Ručnog označavanja „nije došao" i vraćanja gosta koji je već označen. To radi samo zatvaranje dana.
- Premeštanja gosta u drugi tip sobe i ručne cene za produžetak. Nove noći se računaju po cenovniku.
- Prijave ili odjave jednim klikom sa spiska „Rezervacije". Spisak samo vodi do rezervacije.

---

Dopunjeno 28.12.2026. Pitanja ili ispravke šaljite vlasniku sistema.
