import { randomBytes } from 'node:crypto';
import { generateSigningKeyPair, signKeySet } from '@platform/licensing';
import { assertProductionConfig, PRODUCTION_CENTRAL_ADMIN_URL } from './production-guard';

// Two independent roots: "prod" stands for the Admin Panel's production root,
// "staging" for the NAS staging root (or any test root). The guard must tell
// them apart only through the pinned list passed in, never through the URL.
const issuedAt = '2026-12-01T00:00:00.000Z';
// Keys active well before issued_at, as in licensing.config.spec.ts (no window boundary in play).
const activeFrom = '2026-01-01T00:00:00.000Z';
function rootKeySet(keys: Array<{ id: string; pair: ReturnType<typeof generateSigningKeyPair> }>): string {
  const signer = keys[0];
  return JSON.stringify(
    signKeySet(
      {
        type: 'keyset',
        issued_at: issuedAt,
        keys: keys.map((k) => ({ key_id: k.id, public_key: k.pair.publicKey, active_from: activeFrom, active_until: null })),
      },
      { keyId: signer.id, privateKeyPem: signer.pair.privateKeyPem },
    ),
  );
}

const prod = generateSigningKeyPair();
const staging = generateSigningKeyPair();
const PROD_KEYSET = rootKeySet([{ id: 'prod-1', pair: prod }]);
const STAGING_KEYSET = rootKeySet([{ id: 'staging-1', pair: staging }]);
const PINNED = [prod.publicKey];
const SECRET = randomBytes(32).toString('base64url');

// What docker-compose.yml gives hotel-api on the NAS today.
const stagingEnv = () => ({
  CENTRAL_ADMIN_URL: 'http://192.168.1.199:4100',
  CENTRAL_ADMIN_ALLOW_HTTP: 'true',
  HOTEL_ROOT_KEYSET: STAGING_KEYSET,
  HOTEL_SECRET_KEY: SECRET,
});

// A complete production environment: the positive control for every refusal below.
const productionEnv = (): Record<string, string | undefined> => ({
  HOTEL_ENV: 'production',
  CENTRAL_ADMIN_URL: PRODUCTION_CENTRAL_ADMIN_URL,
  HOTEL_ROOT_KEYSET: PROD_KEYSET,
  HOTEL_SECRET_KEY: SECRET,
});

const check = (env: Record<string, string | undefined>, pinned: readonly string[] = PINNED) => () =>
  assertProductionConfig(env, pinned);

describe('assertProductionConfig', () => {
  it('leaves staging alone: the exact staging environment starts without HOTEL_ENV or with HOTEL_ENV=staging', () => {
    expect(check(stagingEnv())).not.toThrow();
    expect(check({ ...stagingEnv(), HOTEL_ENV: 'staging' })).not.toThrow();
    expect(check({ ...stagingEnv(), HOTEL_ENV: '  ' })).not.toThrow();
  });

  it('accepts a complete production environment (base64 root too, trailing slash in the URL)', () => {
    expect(check(productionEnv())).not.toThrow();
    expect(
      check({
        ...productionEnv(),
        CENTRAL_ADMIN_URL: `${PRODUCTION_CENTRAL_ADMIN_URL}/`,
        HOTEL_ROOT_KEYSET: Buffer.from(PROD_KEYSET).toString('base64'),
      }),
    ).not.toThrow();
  });

  it('refuses the staging environment under HOTEL_ENV=production, naming URL and root, printing no secret', () => {
    let message = '';
    try {
      assertProductionConfig({ ...stagingEnv(), HOTEL_ENV: 'production' }, PINNED);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('Produkcioni start odbijen');
    expect(message).toContain('CENTRAL_ADMIN_URL pokazuje na http://192.168.1.199:4100');
    expect(message).toContain('CENTRAL_ADMIN_ALLOW_HTTP=true nije dozvoljen');
    expect(message).toContain('HOTEL_ROOT_KEYSET sadrži ključeve koji nisu produkcioni koren (key_id: staging-1)');
    for (const secret of [STAGING_KEYSET, Buffer.from(STAGING_KEYSET).toString('base64'), staging.publicKey, SECRET]) {
      expect(message).not.toContain(secret);
    }
  });

  // Each case changes one variable of the accepted production environment, so the
  // refusal can come only from the check named in the expected message.
  it.each([
    ['staging Admin Panel', 'http://192.168.1.199:4100'],
    ['https on a LAN address', 'https://192.168.1.199:4100'],
    ['localhost', 'https://localhost'],
    ['loopback', 'https://127.0.0.1'],
    ['production host over http', 'http://admin.ald1n.com'],
    ['production host on another port', 'https://admin.ald1n.com:8443'],
    ['a look-alike host', 'https://admin.ald1n.com.example.net'],
    ['a path prefix', 'https://admin.ald1n.com/staging'],
  ])('refuses CENTRAL_ADMIN_URL of %s', (_name, url) => {
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: url })).toThrow(
      /CENTRAL_ADMIN_URL pokazuje na .*produkcija prihvata samo https:\/\/admin\.ald1n\.com/,
    );
  });

  it('refuses a URL with credentials without printing them', () => {
    const pass = 'url-pass-s3cret';
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: `https://user:${pass}@192.168.1.199:4100` })).toThrow(
      /CENTRAL_ADMIN_URL pokazuje na https:\/\/192\.168\.1\.199:4100 /,
    );
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: `https://user:${pass}@admin.ald1n.com` })).toThrow(/CENTRAL_ADMIN_URL/);
    try {
      assertProductionConfig({ ...productionEnv(), CENTRAL_ADMIN_URL: `https://user:${pass}@admin.ald1n.com` }, PINNED);
    } catch (err) {
      expect((err as Error).message).not.toContain(pass);
    }
  });

  it('refuses CENTRAL_ADMIN_ALLOW_HTTP=true even with the production URL', () => {
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_ALLOW_HTTP: 'true' })).toThrow(/CENTRAL_ADMIN_ALLOW_HTTP=true nije dozvoljen/);
  });

  it('refuses a staging or test root with the production URL', () => {
    expect(check({ ...productionEnv(), HOTEL_ROOT_KEYSET: STAGING_KEYSET })).toThrow(
      /HOTEL_ROOT_KEYSET sadrži ključeve koji nisu produkcioni koren \(key_id: staging-1\)/,
    );
  });

  it('refuses a root that mixes a production key with a foreign one', () => {
    const mixed = rootKeySet([
      { id: 'prod-1', pair: prod },
      { id: 'staging-1', pair: staging },
    ]);
    expect(check({ ...productionEnv(), HOTEL_ROOT_KEYSET: mixed })).toThrow(/nisu produkcioni koren \(key_id: staging-1\)/);
  });

  it('refuses every root while the pinned production list in the code is still empty (as shipped)', () => {
    // An explicit [] keeps this test green after the owner fills the real list.
    expect(check(productionEnv(), [])).toThrow(/PRODUCTION_ROOT_PUBLIC_KEYS.*CA go-live liste, tačka 9/);
  });

  it('refuses missing URL, root or secret key, and a malformed root, each on its own', () => {
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: undefined })).toThrow(/CENTRAL_ADMIN_URL nije postavljen/);
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: 'not a url' })).toThrow(/CENTRAL_ADMIN_URL nije ispravan URL/);
    expect(check({ ...productionEnv(), HOTEL_ROOT_KEYSET: '' })).toThrow(/HOTEL_ROOT_KEYSET nije postavljen/);
    expect(check({ ...productionEnv(), HOTEL_ROOT_KEYSET: 'bm90LWEta2V5c2V0' })).toThrow(/HOTEL_ROOT_KEYSET is not a valid key set/);
    expect(check({ ...productionEnv(), HOTEL_SECRET_KEY: ' ' })).toThrow(/HOTEL_SECRET_KEY nije postavljen/);
  });

  it('refuses an unknown HOTEL_ENV instead of running it as staging', () => {
    expect(check({ ...stagingEnv(), HOTEL_ENV: 'prod' })).toThrow(/HOTEL_ENV ima nepoznatu vrednost "prod"/);
    expect(check({ ...stagingEnv(), HOTEL_ENV: 'Production' })).toThrow(/HOTEL_ENV/);
  });
});
