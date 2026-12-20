/** Konstante iCal sinhronizacije (faza 4i). Vrednosti su iz plana; menjaju se samo uz plan. */

/** Tik posla: dospeli feed-ovi, usklađivanje, izvoz. */
export const ICAL_TICK_MS = 60_000;
/** Redovan razmak povlačenja po feed-u. */
export const ICAL_PULL_MINUTES = 15;
/** Najmanji razmak ručnog osvežavanja po feed-u (429 `ical_refresh_too_soon`). */
export const ICAL_REFRESH_MIN_SECONDS = 120;
/** Odlaganje posle uzastopnih grešaka; `Retry-After` se poštuje do 24 h. */
export const ICAL_BACKOFF_MINUTES = [15, 30, 60, 120, 240] as const;
/** Odluka vlasnika 20.12.2026: bez uspešnog povlačenja toliko ms feed je „zastareo" (upozorenje, bez zatvaranja). */
export const ICAL_STALE_MS = 30 * 60_000;
/** Uzastopna čista povlačenja bez događaja pre oslobađanja. */
export const ICAL_RELEASE_AFTER_MISSES = 2;
/** Uzastopna prazna povlačenja pre oslobađanja svega. */
export const ICAL_EMPTY_CONFIRM_PULLS = 3;
/** Najmanje vremena od prvog izostanka do oslobađanja. */
export const ICAL_RELEASE_MIN_MINUTES = 60;
/** Uvoz i izvoz od današnjeg datuma objekta. */
export const ICAL_HORIZON_DAYS = 730;
/** A block cut at the horizon is kept until its end is this many days short of the horizon, then remade (no daily rewrite). */
export const ICAL_HORIZON_SLACK_DAYS = 30;
/** Granice jednog povlačenja. */
export const ICAL_MAX_BYTES = 2 * 1024 * 1024;
export const ICAL_TIMEOUT_MS = 15_000;
export const ICAL_MAX_REDIRECTS = 3;
/** Granice feed-a i URL-a. */
export const ICAL_MAX_EVENTS = 5_000;
export const ICAL_URL_MAX = 2_048;
