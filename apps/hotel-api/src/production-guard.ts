import { parseRootKeySet } from './licensing/licensing.config';

// Produkcioni start hotel-api-ja (docs/produkcija-licenca.md). Produkcija se bira
// samo eksplicitno, sa HOTEL_ENV=production; NODE_ENV=production ima i staging, pa
// ne znači ništa. Bez HOTEL_ENV (ili sa HOTEL_ENV=staging) ništa se ne proverava i
// staging radi kao i pre. main.ts zove proveru pre NestFactory.create: greška ide
// kroz bootOrDegrade (boot.ts), pa kontejner ostaje Up (unhealthy) sa /health 503,
// a log navodi šta ne valja, bez ijedne vrednosti tajne.

export const PRODUCTION_CENTRAL_ADMIN_URL = 'https://admin.ald1n.com';
const PRODUCTION_HOST = 'admin.ald1n.com';

/**
 * Javni ključevi (polje public_key) produkcionog korena Centralnog Admina, tačno
 * kako ih vraća GET https://admin.ald1n.com/v1/keys. Vlasnik ih dostavlja iz CA
 * go-live liste, tačka 9; ne preuzimaju se automatski i ne izmišljaju se. Dok je
 * lista prazna, produkcioni start se odbija. Svaki ključ u HOTEL_ROOT_KEYSET mora
 * biti ovde, pa staging ili test koren (drugi ključevi) ne prolazi.
 */
export const PRODUCTION_ROOT_PUBLIC_KEYS: readonly string[] = [];

/** Baca grešku sa svim problemima kad je HOTEL_ENV=production a licenciranje nije produkciono. */
export function assertProductionConfig(
  env: Record<string, string | undefined>,
  productionRootKeys: readonly string[] = PRODUCTION_ROOT_PUBLIC_KEYS,
): void {
  const mode = env.HOTEL_ENV?.trim() ?? '';
  if (mode === '' || mode === 'staging') return;
  if (mode !== 'production') {
    throw new Error(`HOTEL_ENV ima nepoznatu vrednost "${mode}"; dozvoljeno je prazno, staging ili production`);
  }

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
        url.pathname !== '/')
    ) {
      // Samo šema i host: URL sa korisnikom ili lozinkom ne sme u log.
      problems.push(
        `CENTRAL_ADMIN_URL pokazuje na ${url.protocol}//${url.host} (staging, lokalna ili tuđa adresa); ` +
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
    if (productionRootKeys.length === 0) {
      problems.push(
        'produkcioni koren ključeva nije upisan u kod (PRODUCTION_ROOT_PUBLIC_KEYS u apps/hotel-api/src/production-guard.ts); ' +
          'vlasnik ga dostavlja iz CA go-live liste, tačka 9',
      );
    } else {
      const foreign = root.keys.filter((k) => !productionRootKeys.includes(k.public_key.trim()));
      if (foreign.length > 0) {
        problems.push(
          `HOTEL_ROOT_KEYSET sadrži ključeve koji nisu produkcioni koren (key_id: ${foreign.map((k) => k.key_id).join(', ')}): ` +
            'staging ili test koren ne sme u produkciju',
        );
      }
    }
  }

  if (!env.HOTEL_SECRET_KEY?.trim()) {
    problems.push('HOTEL_SECRET_KEY nije postavljen (bez njega aktivacija vraća 503)');
  }

  if (problems.length > 0) {
    throw new Error(`Produkcioni start odbijen (HOTEL_ENV=production):\n- ${problems.join('\n- ')}`);
  }
}
