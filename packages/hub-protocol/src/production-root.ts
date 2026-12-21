/**
 * Javni ključevi (polje public_key) produkcionog korena Centralnog Admina, tačno
 * kako ih vraća GET https://admin.ald1n.com/v1/keys. Jedna lista za hotel-api i
 * hotel-hub (isti koren): obe produkcione provere (apps/hotel-api/src/production-guard.ts,
 * apps/hotel-hub/src/production-guard.ts) čitaju samo nju. Vlasnik ih dostavlja iz
 * CA go-live liste, tačka 9; ne preuzimaju se automatski i ne izmišljaju se. Dok je
 * lista prazna, produkcioni start oba servisa se odbija.
 */
export const PRODUCTION_ROOT_PUBLIC_KEYS: readonly string[] = [];

/** The pinned keys as the guards compare them: trimmed, blank entries dropped (a list of blanks is an empty list). */
export function pinnedRootKeys(keys: readonly string[]): string[] {
  return keys.map((k) => k.trim()).filter((k) => k !== '');
}
