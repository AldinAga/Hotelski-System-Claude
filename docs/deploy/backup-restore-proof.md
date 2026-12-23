# Dokaz da se kopija baze može vratiti (restore proof)

Skripta: `infrastructure/nas/restore-proof.sh`. Test: `apps/hotel-api/test/restore-proof.spec.ts`.

## Šta kopija danas pokriva

| Baza | Kontejner | Kopija |
|---|---|---|
| Baza instalacije | `hotel-postgres-claude` | Da. `backup-db.sh <sha>` pri svakom `deploy.sh`, `/volume1/ci/hotel/backup/<sha>.sql.gz`, 3 najnovije. |
| Baza huba | `hotel-hub-postgres-claude` | **Ne.** Ni `backup-db.sh` ni `deploy.sh` je ne diraju. |

Dalje rupe (iste kao u `hotel-produkcija-priprema.md`, odeljak 3): nema rasporeda (kopija nastaje samo pri deploy-u),
nema kopije van NAS-a, nema šifrovanja, nema alarma, a `HOTEL_SECRET_KEY` nije u kopiji baze. Produkcija `deploy.sh`
ne koristi, pa tamo kopije nema.

Pre ovog dokaza niko nije pokazao da se `<sha>.sql.gz` zaista vraća. Dokaz to radi.

## Šta skripta radi

```
bash infrastructure/nas/restore-proof.sh --db hotel|hub [--file <sha>.sql.gz] [--dry-run]
```

1. Nađe kontejner po compose oznakama (`postgres` ili `hub-postgres`, projekat `claude-hotel`) i traži da radi.
2. Uzme kopiju: `--file` (kopija koju je napravio `backup-db.sh`) ili, bez njega, svež `pg_dump` žive baze istim
   opcijama kao `backup-db.sh`, kroz `docker exec`, u privatan privremeni direktorijum. Kopija mora imati početak i
   kraj `pg_dump` zapisa.
3. Napravi POSEBNU bazu `proof_<epoha>_<pid>_<8 hex>` u istom kontejneru i vrati kopiju u nju (`psql`, `ON_ERROR_STOP`).
4. Poredi sa živom bazom, koju samo čita:
   - bez `--file`: broj redova svake tabele u šemi `public` i svaki red `schema_migrations` (`name`, `content_hash`)
     moraju biti isti;
   - sa `--file`: kopija je starija od žive baze, pa se brojevi redova samo ispišu, a svaki red `schema_migrations`
     iz kopije mora postojati nepromenjen (isti `content_hash`) u živoj bazi.
5. Obriše samo svoju `proof_…` bazu i privremeni direktorijum, bez obzira na ishod. Piše `PASS` (izlaz 0) ili
   `FAIL: …` (izlaz 1).

Sve ide kroz `docker exec` u kontejner koji već radi; nikad `docker run`, nijedan kontejner se ne gasi ni restartuje.
Korisnik i baza dolaze iz okruženja unutar kontejnera; lozinka se ne čita, ne prosleđuje i ne ispisuje. Ime žive baze
nikad ne ulazi u `DROP`: jedino ime koje `DROP DATABASE` može da dobije je `proof_…` ime proverenog oblika.

`--dry-run` samo ispiše korake (i ime privremene baze) i ne poziva ni `docker`.

## Kako se pokreće

Na NAS-u, kao korisnik koji sme `docker exec` (isti kao za `deploy.sh`). Primeri:

```
# Najjači dokaz za bazu instalacije: svež dump žive baze, vraćen i upoređen.
bash infrastructure/nas/restore-proof.sh --db hotel

# Poslednja kopija iz deploy-a (stvarni fajl koji bi se koristio za povratak).
bash infrastructure/nas/restore-proof.sh --db hotel --file /volume1/ci/hotel/backup/<sha>.sql.gz

# Hub nema kopiju, pa postoji samo svež dump.
bash infrastructure/nas/restore-proof.sh --db hub
```

Pokretati kad je sistem miran: upis između dumpa i poređenja daje lažno `FAIL`; tada ponoviti.

## Koliko često

- Jednom odmah, pa posle svake izmene `backup-db.sh`, verzije Postgresa ili migracije koja menja šemu (nove
  ekstenzije, nove šeme van `public`).
- Dok nema rasporeda za kopije: pre svakog deploy-a koji nosi migraciju, `--file` nad kopijom koju je taj deploy
  upravo napravio, a pre prvog zatvaranja poslovnog dana i `--db hotel` bez `--file`.
- Kad hub dobije kopiju (vidi dole), i `--db hub --file`.

Proof se ne vezuje za `deploy.sh` (da kvar dokaza ne zaustavi deploy). Ako to vlasnik želi, to je zasebna izmena.

## Šta test proverava, a šta ne

`restore-proof.spec.ts` pokreće skriptu uz lažni `docker` (kao `backup-db.spec.ts`), pa radi na CI-ju bez NAS-a i
bez `pg_dump`. Proverava: `--dry-run` ne zove docker; PASS samo kad su brojevi i otisci migracija isti; FAIL kad se
broj redova, otisak migracije ili ishod restore-a razlikuje, kad restaurirana baza nema tabela, kad je kopija
okrnjena; privremena baza se briše i kad proof padne; vraća se samo u `proof_…` bazu; nikad `docker run`; nijedan
`DROP` ne nosi ime žive baze; nijedna lozinka se ne čita ni ispisuje.

Test **ne** dokazuje da Postgres zaista vraća dump (lažni docker ne izvršava SQL). To dokazuje samo pokretanje na
NAS-u. CI ima `postgres:16` kao servis, ali bez `pg_dump` klijenta u koraku, pa pravi round trip u CI-ju nije dodat.

## Predlog (ne primenjeno)

- Kopija baze huba: `backup-db.sh` bi primao i servis `hub-postgres` (ime `<sha>-hub.sql.gz`). To menja ponašanje
  `deploy.sh` (neuspeo hub dump bi zaustavio deploy) i `ls -1t … | tail` rotaciju (mešaju se dve vrste kopija),
  pa je zaseban zadatak uz odobrenje.
- Dodati u `CLAUDE.md`, odeljak o kopiji baze: „Dokaz da se kopija vraća: `restore-proof.sh` (docs/deploy/backup-restore-proof.md)."
