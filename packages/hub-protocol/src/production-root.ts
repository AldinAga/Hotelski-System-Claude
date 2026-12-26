/**
 * Javni ključevi (polje public_key) produkcionog korena Centralnog Admina, tačno
 * kako ih vraća GET https://admin.ald1n.com/v1/keys. Jedna lista za hotel-api i
 * hotel-hub (isti koren): obe produkcione provere (apps/hotel-api/src/production-guard.ts,
 * apps/hotel-hub/src/production-guard.ts) čitaju samo nju. Vlasnik ih dostavlja iz
 * CA go-live liste, tačka 9; ne preuzimaju se automatski i ne izmišljaju se. Dok je
 * lista prazna, produkcioni start oba servisa se odbija.
 *
 * Upisano 2026-12-26 uz potvrdu vlasnika u Admin UI (Ključevi): jedini ključ koji je vlasnik
 * rotirao 24.12.2026 (key_id sig-20261224004300-Q23U3T, active_from 2026-12-24T00:43:00.403Z,
 * active_until null). Nova rotacija dodaje ključ u istu listu; ključ se briše tek posle opoziva.
 */
export const PRODUCTION_ROOT_PUBLIC_KEYS: readonly string[] = ['8D0eh8rRV0-wwaN8XLq2FsWEIOURfFikFKn7Dh7w4CA'];

/**
 * Adresa produkcionog Centralnog Admina: jedino mesto u kodu. Oba guard-a je prihvataju kao jedinu
 * produkcionu vrednost, a compose fajlovi (infrastructure/hosted, docker-compose.production.yml) je
 * nose kao podrazumevanu; testovi proveravaju da se slažu.
 */
export const PRODUCTION_CENTRAL_ADMIN_URL = 'https://admin.ald1n.com';

/** The pinned keys as the guards compare them: trimmed, blank entries dropped (a list of blanks is an empty list). */
export function pinnedRootKeys(keys: readonly string[]): string[] {
  return keys.map((k) => k.trim()).filter((k) => k !== '');
}
