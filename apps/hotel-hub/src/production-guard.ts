import { parseRootKeySet } from '@hotel/hub-protocol';
import { acceptKeySet, findKey } from '@platform/licensing';

// Produkcioni start hotel-hub-a (docs/produkcija-hub.md), isti princip kao
// apps/hotel-api/src/production-guard.ts. HUB_ENV je obavezan i mora biti tačno
// production, staging ili development; prazan, nepostavljen ili nepoznat odbija
// start, da zaboravljena promenljiva ne pusti produkciju bez provere. NODE_ENV ništa
// ne bira (staging ima NODE_ENV=production). Samo production proverava produkcione
// vrednosti. main.ts zove proveru pre NestFactory.create: greška ide kroz
// bootOrDegrade (boot.ts), pa kontejner ostaje Up (unhealthy) sa /health 503, a log
// navodi šta ne valja, bez ijedne vrednosti tajne.

export const PRODUCTION_CENTRAL_ADMIN_URL = 'https://admin.ald1n.com';
const PRODUCTION_HOST = 'admin.ald1n.com';

/**
 * Javni ključevi (polje public_key) produkcionog korena Centralnog Admina, tačno
 * kako ih vraća GET https://admin.ald1n.com/v1/keys. Vlasnik ih dostavlja iz CA
 * go-live liste, tačka 9; ne preuzimaju se automatski i ne izmišljaju se. Dok je
 * lista prazna, produkcioni start se odbija. Svaki ključ u HUB_ROOT_KEYSET mora
 * biti ovde, pa staging ili test koren (drugi ključevi) ne prolazi. Ista lista kao
 * u apps/hotel-api/src/production-guard.ts (isti koren za hotel-api i hub).
 */
export const PRODUCTION_ROOT_PUBLIC_KEYS: readonly string[] = [];

const MODES = ['production', 'staging', 'development'] as const;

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
  } else if (productionRootKeys.length === 0) {
    problems.push(
      'produkcioni koren ključeva nije upisan u kod (PRODUCTION_ROOT_PUBLIC_KEYS u apps/hotel-hub/src/production-guard.ts); ' +
        'vlasnik ga dostavlja iz CA go-live liste, tačka 9',
    );
  } else {
    const foreign = root.keySet.keys.filter((k) => !productionRootKeys.includes(k.public_key.trim()));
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
    if (!env[name]?.trim()) problems.push(`${name} nije postavljen (${why})`);
  }

  if (problems.length > 0) {
    throw new Error(`Produkcioni start hotel-hub-a odbijen (HUB_ENV=production):\n- ${problems.join('\n- ')}`);
  }
}
