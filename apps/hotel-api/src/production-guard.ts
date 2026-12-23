import { pinnedRootKeys, PRODUCTION_CENTRAL_ADMIN_URL, PRODUCTION_ROOT_PUBLIC_KEYS } from '@hotel/hub-protocol';
import { parseRootKeySet } from './licensing/licensing.config';
import { SecretBox } from './licensing/secret-box';

// Produkcioni start hotel-api-ja (docs/produkcija-licenca.md). HOTEL_ENV je obavezan
// i mora biti tačno production, staging ili development; prazan ili nepoznat odbija
// start, da zaboravljena promenljiva ne pusti produkciju bez provere. NODE_ENV ništa
// ne bira (staging ima NODE_ENV=production). Samo production proverava produkcione
// vrednosti; staging i development prolaze bez provera. main.ts zove proveru pre
// NestFactory.create: greška ide kroz bootOrDegrade (boot.ts), pa kontejner ostaje
// Up (unhealthy) sa /health 503, a log navodi šta ne valja, bez ijedne vrednosti tajne.

// Adresa je u packages/hub-protocol/src/production-root.ts (jedno mesto za oba guard-a).
export { PRODUCTION_CENTRAL_ADMIN_URL };
const PRODUCTION_HOST = new URL(PRODUCTION_CENTRAL_ADMIN_URL).hostname;

// Produkcioni koren: jedna lista za hotel-api i hub (packages/hub-protocol/src/production-root.ts).
// Svaki ključ u HOTEL_ROOT_KEYSET mora biti na njoj, pa staging ili test koren ne prolazi.
export { PRODUCTION_ROOT_PUBLIC_KEYS };

const MODES = ['production', 'staging', 'development'] as const;

const CLOUDFLARE_TEST_KEY = /^[123]x0{4,}/;

const PLACEHOLDER_WORDS = new Set(['changeme', 'secret', 'password', 'passwd', 'test', 'dev', 'example', 'replace', 'replaceme', 'todo', 'xxx', 'none', 'null', 'undefined', 'default', 'token', 'your', 'here', 'insert', 'fixme', 'sample', 'demo']);
/**
 * Placeholder words count only when they make up this share of the value's letters and digits. A random base64url token
 * can hold a short word between '-' or '_' by chance (~1e-5 per token), but never 40% of itself (below 1e-30).
 */
const MIN_PLACEHOLDER_COVERAGE = 0.4;

/** Why a secret is a known placeholder or one repeated character, or null. Never returns the value. */
export function weakSecretReason(value: string): string | null {
  const v = value.trim().toLowerCase();
  if (/^(.)\1*$/.test(v)) return 'ponovljen znak';
  // Whole value or a whole dash/underscore/dot/space-separated word: "change-me", "my_secret_value", "dev-token".
  const words = v.split(/[^a-z0-9]+/).filter(Boolean);
  const alnum = v.replace(/[^a-z0-9]/g, '');
  const covered = words.filter((w) => PLACEHOLDER_WORDS.has(w)).reduce((n, w) => n + w.length, 0);
  if (PLACEHOLDER_WORDS.has(alnum) || (alnum.length > 0 && covered / alnum.length >= MIN_PLACEHOLDER_COVERAGE)) return 'probna vrednost';
  if (/change[-_ ]?me|replace[-_ ]?me|placeholder/.test(v)) return 'probna vrednost';
  return null;
}

/** True when every byte of a base64url key is the same (all zeros, all 0xff ...). */
function isConstantKey(b64url: string): boolean {
  const bytes = Buffer.from(b64url, 'base64url');
  return bytes.length > 0 && bytes.every((b) => b === bytes[0]);
}

/**
 * Why a *_WEB_ORIGIN list is not fit for production, or null. Same shape as parseAllowedOrigins (src/http.ts):
 * comma-separated exact origins; production adds "not empty" and "https only". The text never carries the value.
 */
function webOriginProblem(raw: string | undefined): string | null {
  const list = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (list.length === 0) return 'nije postavljen (u produkciji mora navesti javni https origin, npr. https://recepcija.example.com)';
  for (const item of list) {
    if (item.includes('*')) return 'ne sme sadržati zvezdicu (samo tačni origin-i)';
    let url: URL;
    try {
      url = new URL(item);
    } catch {
      return 'nije lista origin-a (stavka se ne može pročitati kao URL; zvezdica i slično nisu dozvoljeni)';
    }
    if (url.protocol !== 'https:') return 'mora sadržati samo https origin-e u produkciji';
    if (url.origin !== item.replace(/\/+$/, '')) return 'mora sadržati samo origin-e oblika https://host[:port], bez putanje, upita ili korisnika';
  }
  return null;
}

/** What makes a database URL unfit for production, or null. Never returns any part of the URL. */
const UNCHECKABLE_DB = 'nije moguće proveriti adresu baze (URL se ne može pročitati)';
function localOrTestDatabase(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return UNCHECKABLE_DB; // e.g. postgres://user:pw@/db: pg may accept it, but its host cannot be seen here
  }
  // pg reads these query parameters as connection settings that replace the URL's own host or database.
  for (const key of ['hostaddr', 'service', 'dbname', 'database']) {
    if (url.searchParams.has(key)) return 'parametar u URL-u menja adresu ili bazu (hostaddr, service, dbname, database nisu dozvoljeni)';
  }
  // Effective host as pg takes it: the last ?host= wins over the authority; empty means PGHOST or local.
  const hosts = (url.searchParams.getAll('host').pop() ?? url.hostname).split(',').map((h) => h.trim().toLowerCase().replace(/\.$/, '').replace(/^\[(.*)\]$/, '$1'));
  if (hosts.some((h) => h === '')) return 'bez adrese (driver bi uzeo PGHOST ili lokalnu adresu)';
  if (hosts.some((h) => h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '::' || h === '0.0.0.0' || h.startsWith('127.') || h.startsWith('/'))) {
    return 'lokalna adresa';
  }
  let db = '';
  try {
    db = decodeURIComponent(url.pathname.replace(/^\//, '')).toLowerCase();
  } catch {
    return UNCHECKABLE_DB;
  }
  // CI names: hotel_test_N, hotel_migrate_N, and gh<run>_<attempt>_ prefixes (HOTEL_TEST_DB_PREFIX).
  if (db.split(/[^a-z0-9]+/).includes('test') || /^gh\d+_\d+_/.test(db)) return 'test baza';
  return null;
}
/** True for a database URL whose password is a dev default (hotel_dev, hotel_hub_dev); never returns the value. */
function usesDevDbPassword(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  try {
    return /_dev$/.test(decodeURIComponent(new URL(raw.trim()).password));
  } catch {
    return false;
  }
}

/**
 * Baca grešku kad HOTEL_ENV nije production, staging ili development, i kad je
 * production a licenciranje nije produkciono (sa svim problemima odjednom).
 */
export function assertProductionConfig(
  env: Record<string, string | undefined>,
  productionRootKeys: readonly string[] = PRODUCTION_ROOT_PUBLIC_KEYS,
): void {
  const mode = env.HOTEL_ENV?.trim() ?? '';
  if (mode === '') {
    throw new Error(
      `HOTEL_ENV nije postavljen; start je odbijen. Postavite tačno jednu vrednost: ${MODES.join(', ')} (docs/produkcija-licenca.md)`,
    );
  }
  if (!(MODES as readonly string[]).includes(mode)) {
    throw new Error(`HOTEL_ENV ima nepoznatu vrednost "${mode}"; start je odbijen. Dozvoljeno je: ${MODES.join(', ')}`);
  }
  if (mode !== 'production') return;

  const problems: string[] = [];

  const rawUrl = env.CENTRAL_ADMIN_URL?.trim();
  if (!rawUrl) {
    problems.push(`CENTRAL_ADMIN_URL nije postavljen; produkcija koristi ${PRODUCTION_CENTRAL_ADMIN_URL}`);
  } else {
    let url: URL | null = null;
    try {
      url = new URL(rawUrl);
    } catch {
      problems.push('CENTRAL_ADMIN_URL nije ispravan URL');
    }
    if (
      url &&
      (url.protocol !== 'https:' ||
        url.hostname !== PRODUCTION_HOST ||
        url.port !== '' ||
        url.username !== '' ||
        url.password !== '' ||
        url.pathname !== '/' ||
        // Upit ili fragment, i prazan (`?`, `#`), koji URL ne čuva u search/hash.
        /[?#]/.test(rawUrl))
    ) {
      // Samo šema i host: URL sa korisnikom ili lozinkom ne sme u log.
      problems.push(
        `CENTRAL_ADMIN_URL pokazuje na ${url.protocol}//${url.host}, a nije tačno ${PRODUCTION_CENTRAL_ADMIN_URL} ` +
          '(staging, lokalna ili tuđa adresa, http, drugi port, korisnik, lozinka, putanja, upit ili fragment); ' +
          `produkcija prihvata samo ${PRODUCTION_CENTRAL_ADMIN_URL}`,
      );
    }
  }

  if (env.CENTRAL_ADMIN_ALLOW_HTTP?.trim() === 'true') {
    problems.push('CENTRAL_ADMIN_ALLOW_HTTP=true nije dozvoljen u produkciji (samo https)');
  }

  let root: ReturnType<typeof parseRootKeySet> = null;
  try {
    root = parseRootKeySet(env.HOTEL_ROOT_KEYSET);
    if (root === null) problems.push('HOTEL_ROOT_KEYSET nije postavljen (produkcioni koren ključeva iz CA go-live liste, tačka 9)');
  } catch (err) {
    // Poruka parsera navodi samo razlog (root_keyset_invalid: …), nikad vrednost.
    problems.push(err instanceof Error ? err.message : 'HOTEL_ROOT_KEYSET nije ispravan skup ključeva');
  }
  if (root) {
    const pinned = pinnedRootKeys(productionRootKeys);
    if (pinned.length === 0) {
      problems.push(
        'produkcioni koren ključeva nije upisan u kod (PRODUCTION_ROOT_PUBLIC_KEYS u packages/hub-protocol/src/production-root.ts); ' +
          'vlasnik ga dostavlja iz CA go-live liste, tačka 9',
      );
    } else {
      const foreign = root.keys.filter((k) => !pinned.includes(k.public_key.trim()));
      if (foreign.length > 0) {
        problems.push(
          `HOTEL_ROOT_KEYSET sadrži ključeve koji nisu produkcioni koren (key_id: ${foreign.map((k) => k.key_id).join(', ')}): ` +
            'staging ili test koren ne sme u produkciju',
        );
      }
    }
  }

  const secretKey = env.HOTEL_SECRET_KEY?.trim() ?? '';
  if (!secretKey) {
    problems.push('HOTEL_SECRET_KEY nije postavljen (bez njega aktivacija vraća 503)');
  } else if (!SecretBox.fromEnv(secretKey)) {
    problems.push('HOTEL_SECRET_KEY nije ispravan: mora biti kanonski base64url od tačno 32 bajta (licenciranje bi bilo nepodešeno)');
  } else if (weakSecretReason(secretKey) || isConstantKey(secretKey)) {
    problems.push('HOTEL_SECRET_KEY je slab ili probni ključ (ponovljeni znaci ili bajtovi, ili poznata probna vrednost); generišite nasumičan');
  }

  // Cloudflare test keys (1x/2x/3x + zeros, in .env.example) always pass or always fail: no real captcha.
  for (const name of ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY']) {
    if (CLOUDFLARE_TEST_KEY.test(env[name]?.trim() ?? '')) {
      problems.push(`${name} je Cloudflare test ključ (uvek prolazi ili uvek pada); u produkciji ide pravi ključ ili nijedan`);
    }
  }
  if (env.HOTEL_SMOKE_PASSWORD?.trim()) {
    problems.push('HOTEL_SMOKE_PASSWORD ne sme biti u okruženju produkcionog servisa (lozinka za smoke skripte)');
  }
  // Compose (docker-compose.production.yml) passes it in and refuses to start without it; unset here means no
  // compose overlay (hosted stack binds on its own), so only a set value is judged.
  const bind = env.HOTEL_BIND_ADDR?.trim() ?? '';
  if (bind !== '' && bind !== '127.0.0.1') {
    problems.push('HOTEL_BIND_ADDR mora biti 127.0.0.1 u produkciji (portovi se ne otvaraju na LAN; spolja ide samo reverse proxy)');
  }
  const originProblem = webOriginProblem(env.HOTEL_WEB_ORIGIN);
  if (originProblem) problems.push(`HOTEL_WEB_ORIGIN ${originProblem}`);
  const dbWhy = localOrTestDatabase(env.DATABASE_URL);
  if (dbWhy) problems.push(`DATABASE_URL nije za produkciju: ${dbWhy} (produkcija koristi bazu na imenu servisa, ne test ni lokalnu bazu)`);
  if (usesDevDbPassword(env.DATABASE_URL)) {
    problems.push('DATABASE_URL nosi razvojnu lozinku baze (*_dev iz .env.example); produkcija traži nasumičnu');
  }

  if (problems.length > 0) {
    throw new Error(`Produkcioni start odbijen (HOTEL_ENV=production):\n- ${problems.join('\n- ')}`);
  }
}
