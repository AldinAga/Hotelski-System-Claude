import { parseRootKeySet, pinnedRootKeys, PRODUCTION_CENTRAL_ADMIN_URL, PRODUCTION_ROOT_PUBLIC_KEYS } from '@hotel/hub-protocol';
import { acceptKeySet, findKey } from '@platform/licensing';

// Produkcioni start hotel-hub-a (docs/produkcija-hub.md), isti princip kao
// apps/hotel-api/src/production-guard.ts. HUB_ENV je obavezan i mora biti tačno
// production, staging ili development; prazan, nepostavljen ili nepoznat odbija
// start, da zaboravljena promenljiva ne pusti produkciju bez provere. NODE_ENV ništa
// ne bira (staging ima NODE_ENV=production). Samo production proverava produkcione
// vrednosti. main.ts zove proveru pre NestFactory.create: greška ide kroz
// bootOrDegrade (boot.ts), pa kontejner ostaje Up (unhealthy) sa /health 503, a log
// navodi šta ne valja, bez ijedne vrednosti tajne.

// Adresa je u packages/hub-protocol/src/production-root.ts (jedno mesto za oba guard-a).
export { PRODUCTION_CENTRAL_ADMIN_URL };
const PRODUCTION_HOST = new URL(PRODUCTION_CENTRAL_ADMIN_URL).hostname;

// Produkcioni koren: jedna lista za hub i hotel-api (packages/hub-protocol/src/production-root.ts).
// Svaki ključ u HUB_ROOT_KEYSET mora biti na njoj, pa staging ili test koren ne prolazi.
export { PRODUCTION_ROOT_PUBLIC_KEYS };

const MODES = ['production', 'staging', 'development'] as const;

const CLOUDFLARE_TEST_KEY = /^[123]x0{4,}/;

const MIN_INTERNAL_TOKEN = 24;
const ADMIN_SERVICE_TOKEN = /^pk_[A-Za-z0-9_-]{43}$/;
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
  const words = v.split(/[^a-z0-9]+/).filter(Boolean);
  const alnum = v.replace(/[^a-z0-9]/g, '');
  const covered = words.filter((w) => PLACEHOLDER_WORDS.has(w)).reduce((n, w) => n + w.length, 0);
  if (PLACEHOLDER_WORDS.has(alnum) || (alnum.length > 0 && covered / alnum.length >= MIN_PLACEHOLDER_COVERAGE)) return 'probna vrednost';
  if (/change[-_ ]?me|replace[-_ ]?me|placeholder/.test(v)) return 'probna vrednost';
  return null;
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
  if (list.length === 0) return 'nije postavljen (u produkciji mora navesti javni https origin, npr. https://hub.example.com)';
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
/** True for a database URL whose password is a dev default (hotel_hub_dev); never returns the value. */
function usesDevDbPassword(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  try {
    return /_dev$/.test(decodeURIComponent(new URL(raw.trim()).password));
  } catch {
    return false;
  }
}

/** Tajne bez kojih produkcioni hub ne radi posao (licence tenanata, hotel-hub-web). */
const REQUIRED_SECRETS: ReadonlyArray<[string, string]> = [
  ['HUB_CENTRAL_ADMIN_TOKEN', 'bez njega je svaki tenant bez modula (javne rute 403 module_not_licensed)'],
  ['HUB_INTERNAL_TOKEN', 'bez njega hotel-hub-web ne dobija nijedan sajt'],
];

/**
 * Baca grešku kad HUB_ENV nije production, staging ili development, i kad je
 * production a podešavanje nije produkciono (sa svim problemima odjednom).
 */
export function assertHubProductionConfig(
  env: Record<string, string | undefined>,
  productionRootKeys: readonly string[] = PRODUCTION_ROOT_PUBLIC_KEYS,
): void {
  const mode = env.HUB_ENV?.trim() ?? '';
  if (mode === '') {
    throw new Error(
      `HUB_ENV nije postavljen; start hotel-hub-a je odbijen. Postavite tačno jednu vrednost: ${MODES.join(', ')} (docs/produkcija-hub.md)`,
    );
  }
  if (!(MODES as readonly string[]).includes(mode)) {
    throw new Error(`HUB_ENV ima nepoznatu vrednost "${mode}"; start hotel-hub-a je odbijen. Dozvoljeno je: ${MODES.join(', ')}`);
  }
  if (mode !== 'production') return;

  const problems: string[] = [];

  const rawUrl = env.HUB_CENTRAL_ADMIN_URL?.trim();
  if (!rawUrl) {
    problems.push(`HUB_CENTRAL_ADMIN_URL nije postavljen; produkcija koristi ${PRODUCTION_CENTRAL_ADMIN_URL}`);
  } else {
    let url: URL | null = null;
    try {
      url = new URL(rawUrl);
    } catch {
      problems.push('HUB_CENTRAL_ADMIN_URL nije ispravan URL');
    }
    if (
      url &&
      (url.protocol !== 'https:' ||
        url.hostname !== PRODUCTION_HOST ||
        url.port !== '' ||
        url.username !== '' ||
        url.password !== '' ||
        url.pathname !== '/' ||
        url.search !== '' ||
        url.hash !== '' ||
        // `?`, `#` or `@` with nothing around it leaves search, hash and userinfo empty.
        /[?#@]/.test(rawUrl))
    ) {
      // Samo šema i host: URL sa korisnikom ili lozinkom ne sme u log.
      problems.push(
        `HUB_CENTRAL_ADMIN_URL pokazuje na ${url.protocol}//${url.host} (staging, lokalna ili tuđa adresa, ili ima korisnika, upit, fragment ili putanju); ` +
          `produkcija prihvata samo ${PRODUCTION_CENTRAL_ADMIN_URL}`,
      );
    }
  }

  // Hub ovu promenljivu ne čita; proverava se da staging navika ne pređe u produkciju.
  if (env.HUB_CENTRAL_ADMIN_ALLOW_HTTP?.trim() === 'true') {
    problems.push('HUB_CENTRAL_ADMIN_ALLOW_HTTP=true nije dozvoljen u produkciji (samo https)');
  }

  // Isti parser kao uparivanje (tenants.service.ts), ali sa razlikom između „nije postavljen" i „nije ispravan".
  let root: ReturnType<typeof parseRootKeySet>;
  try {
    root = parseRootKeySet(env.HUB_ROOT_KEYSET, { acceptKeySet, findKey });
  } catch {
    // acceptKeySet can throw on some shapes (tenants.service.ts catches it too); the message never carries the value.
    root = { ok: false, why: 'unreadable' };
  }
  if (root === null) {
    problems.push('HUB_ROOT_KEYSET nije postavljen (produkcioni koren ključeva iz CA go-live liste, tačka 9)');
  } else if (!root.ok) {
    // Razlog parsera, nikad vrednost.
    problems.push(`HUB_ROOT_KEYSET nije ispravan skup ključeva (root_keyset_invalid: ${root.why})`);
  } else if (pinnedRootKeys(productionRootKeys).length === 0) {
    problems.push(
      'produkcioni koren ključeva nije upisan u kod (PRODUCTION_ROOT_PUBLIC_KEYS u packages/hub-protocol/src/production-root.ts); ' +
        'vlasnik ga dostavlja iz CA go-live liste, tačka 9',
    );
  } else {
    const pinned = pinnedRootKeys(productionRootKeys);
    const foreign = root.keySet.keys.filter((k) => !pinned.includes(k.public_key.trim()));
    if (foreign.length > 0) {
      problems.push(
        `HUB_ROOT_KEYSET sadrži ključeve koji nisu produkcioni koren (key_id: ${foreign.map((k) => k.key_id).join(', ')}): ` +
          'staging ili test koren ne sme u produkciju',
      );
    }
  }

  // payments/mock-payment.provider.ts: `mock` is the only provider there is, and it is a test double.
  const payment = env.HUB_PAYMENT_PROVIDER?.trim() ?? '';
  if (payment !== '') {
    problems.push(
      `HUB_PAYMENT_PROVIDER="${payment.slice(0, 40)}" nije dozvoljen u produkciji: postoji samo probni provajder mock; ` +
        'dok ne stigne pravi provajder, HUB_PAYMENT_PROVIDER ostaje prazan (plaćanje karticom isključeno)',
    );
  }

  for (const [name, why] of REQUIRED_SECRETS) {
    const value = env[name]?.trim() ?? '';
    if (!value) {
      problems.push(`${name} nije postavljen (${why})`);
    } else if (name === 'HUB_CENTRAL_ADMIN_TOKEN') {
      // Admin Panel service token: pk_ + 43 base64url characters (its service-token.guard.ts); copied, not imported.
      if (!ADMIN_SERVICE_TOKEN.test(value)) {
        problems.push(`${name} nije servisni token Admin Panela (oblik pk_ i još 43 znaka base64url)`);
      } else if (weakSecretReason(value.slice(3))) {
        problems.push(`${name} je slab token (ponovljen znak ili poznata probna vrednost)`);
      }
    } else if (weakSecretReason(value)) {
      problems.push(`${name} je slab ili probni token (ponovljen znak ili poznata probna vrednost)`);
    } else if (name === 'HUB_INTERNAL_TOKEN' && value.length < MIN_INTERNAL_TOKEN) {
      // docs/deploy/hotel-produkcija-priprema.md: 32 random bytes, base64url (43 characters).
      problems.push(`${name} je prekratak (najmanje ${MIN_INTERNAL_TOKEN} znakova; preporuka: 32 nasumična bajta, base64url)`);
    }
  }
  // Only the mock provider reads it; a value left from staging means a test signature secret on a production hub.
  if (env.HUB_PAYMENT_MOCK_SECRET?.trim()) {
    problems.push('HUB_PAYMENT_MOCK_SECRET mora biti prazan u produkciji (tajna probnog provajdera plaćanja)');
  }

  // Cloudflare test keys (1x/2x/3x + zeros, in .env.example) always pass or always fail: no real captcha.
  for (const name of ['HUB_TURNSTILE_SITE_KEY', 'HUB_TURNSTILE_SECRET_KEY']) {
    if (CLOUDFLARE_TEST_KEY.test(env[name]?.trim() ?? '')) {
      problems.push(`${name} je Cloudflare test ključ (uvek prolazi ili uvek pada); u produkciji ide pravi ključ ili nijedan`);
    }
  }
  // Compose (docker-compose.production.yml) passes it in and refuses to start without it; unset here means no
  // compose overlay (hosted stack binds on its own), so only a set value is judged.
  const bind = env.HOTEL_BIND_ADDR?.trim() ?? '';
  if (bind !== '' && bind !== '127.0.0.1') {
    problems.push('HOTEL_BIND_ADDR mora biti 127.0.0.1 u produkciji (portovi se ne otvaraju na LAN; spolja ide samo reverse proxy)');
  }
  const originProblem = webOriginProblem(env.HUB_WEB_ORIGIN);
  if (originProblem) problems.push(`HUB_WEB_ORIGIN ${originProblem}`);
  // The guest portal posts from the HUB_PUBLIC_URL origin; if HUB_WEB_ORIGIN lacks it, check-in is 403 origin_refused.
  // Checked only when HUB_PUBLIC_URL is set and HUB_WEB_ORIGIN is otherwise valid (no second message for the same cause).
  const publicUrl = env.HUB_PUBLIC_URL?.trim() ?? '';
  if (publicUrl !== '' && !originProblem) {
    let publicOrigin: string | null = null;
    try {
      publicOrigin = new URL(publicUrl).origin;
    } catch {
      problems.push('HUB_PUBLIC_URL nije ispravan URL');
    }
    const allowed = (env.HUB_WEB_ORIGIN ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '')
      .map((s) => new URL(s).origin);
    if (publicOrigin !== null && !allowed.includes(publicOrigin)) {
      problems.push('HUB_WEB_ORIGIN ne sadrži origin iz HUB_PUBLIC_URL (portal gosta bi dobio 403 pri prijavi dolaska); dodajte javni origin huba u HUB_WEB_ORIGIN');
    }
  }
  const dbWhy = localOrTestDatabase(env.HUB_DATABASE_URL);
  if (dbWhy) problems.push(`HUB_DATABASE_URL nije za produkciju: ${dbWhy} (produkcija koristi bazu na imenu servisa, ne test ni lokalnu bazu)`);
  if (usesDevDbPassword(env.HUB_DATABASE_URL)) {
    problems.push('HUB_DATABASE_URL nosi razvojnu lozinku baze (*_dev iz .env.example); produkcija traži nasumičnu');
  }

  if (problems.length > 0) {
    throw new Error(`Produkcioni start hotel-hub-a odbijen (HUB_ENV=production):\n- ${problems.join('\n- ')}`);
  }
}
