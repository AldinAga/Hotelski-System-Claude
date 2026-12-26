import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRODUCTION_ROOT_PUBLIC_KEYS as SHARED_ROOT_KEYS } from '@hotel/hub-protocol';
import { generateSigningKeyPair, signKeySet } from '@platform/licensing';
import { assertProductionConfig, PRODUCTION_CENTRAL_ADMIN_URL, PRODUCTION_ROOT_PUBLIC_KEYS, weakSecretReason } from './production-guard';

// Two independent roots: "prod" stands for the Admin Panel's production root,
// "staging" for the NAS staging root (or any test root). The guard must tell
// them apart only through the pinned list passed in, never through the URL.
type Pair = ReturnType<typeof generateSigningKeyPair>;
const issuedAt = '2026-12-01T00:00:00.000Z';
// Keys active well before issued_at, as in licensing.config.spec.ts (no window boundary in play).
const activeFrom = '2026-01-01T00:00:00.000Z';
function rootKeySet(keys: Array<{ id: string; pair: Pair }>): string {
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
// Built at run time so no key-like literal sits in the source (secret scanners).
const MALFORMED_KEYSET = Buffer.from(['not', 'a', 'keyset'].join('-')).toString('base64');

// What docker-compose.yml gives hotel-api on the NAS.
const stagingEnv = (): Record<string, string | undefined> => ({
  HOTEL_ENV: 'staging',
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
  HOTEL_WEB_ORIGIN: 'https://recepcija.example.com',
});

const check = (env: Record<string, string | undefined>, pinned: readonly string[] = PINNED) => () =>
  assertProductionConfig(env, pinned);

function messageOf(env: Record<string, string | undefined>, pinned: readonly string[] = PINNED): string {
  try {
    assertProductionConfig(env, pinned);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('expected assertProductionConfig to refuse');
}

const URL_REFUSED = /CENTRAL_ADMIN_URL pokazuje na .*produkcija prihvata samo https:\/\/admin\.ald1n\.com/;

describe('assertProductionConfig', () => {
  describe('HOTEL_ENV', () => {
    it('refuses to start when HOTEL_ENV is unset or blank (no silent default)', () => {
      expect(check({ ...stagingEnv(), HOTEL_ENV: undefined })).toThrow(/HOTEL_ENV nije postavljen; start je odbijen/);
      expect(check({ ...stagingEnv(), HOTEL_ENV: '' })).toThrow(/HOTEL_ENV nije postavljen/);
      expect(check({ ...stagingEnv(), HOTEL_ENV: '   ' })).toThrow(/HOTEL_ENV nije postavljen/);
      // Even a fully correct production environment does not start without the switch.
      expect(check({ ...productionEnv(), HOTEL_ENV: undefined })).toThrow(/HOTEL_ENV nije postavljen/);
    });

    it('refuses an unknown value instead of guessing', () => {
      expect(check({ ...stagingEnv(), HOTEL_ENV: 'prod' })).toThrow(/HOTEL_ENV ima nepoznatu vrednost "prod"/);
      expect(check({ ...stagingEnv(), HOTEL_ENV: 'Production' })).toThrow(/HOTEL_ENV ima nepoznatu vrednost/);
      expect(check({ ...stagingEnv(), HOTEL_ENV: 'test' })).toThrow(/HOTEL_ENV ima nepoznatu vrednost/);
    });

    it('lets staging and development through with the exact staging values', () => {
      expect(check(stagingEnv())).not.toThrow();
      expect(check({ ...stagingEnv(), HOTEL_ENV: 'development' })).not.toThrow();
      expect(check({ HOTEL_ENV: 'development' })).not.toThrow();
    });

    it('trims the value: " production " runs the production checks', () => {
      expect(check({ ...productionEnv(), HOTEL_ENV: ' production ' })).not.toThrow();
      expect(check({ ...stagingEnv(), HOTEL_ENV: ' production ' })).toThrow(/Produkcioni start odbijen/);
    });
  });

  it('accepts a complete production environment (base64 root, trailing slash, :443, upper-case host, spaces)', () => {
    expect(check(productionEnv())).not.toThrow();
    expect(
      check({
        ...productionEnv(),
        CENTRAL_ADMIN_URL: `${PRODUCTION_CENTRAL_ADMIN_URL}/`,
        HOTEL_ROOT_KEYSET: Buffer.from(PROD_KEYSET).toString('base64'),
      }),
    ).not.toThrow();
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: 'https://admin.ald1n.com:443' })).not.toThrow();
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: 'https://ADMIN.Ald1n.com' })).not.toThrow();
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: `  ${PRODUCTION_CENTRAL_ADMIN_URL}  ` })).not.toThrow();
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_ALLOW_HTTP: 'false' })).not.toThrow();
  });

  it('accepts the bare {issued_at, keys} form and the set GET /v1/keys prints after a rotation', () => {
    const bare = JSON.parse(PROD_KEYSET).payload;
    expect(check({ ...productionEnv(), HOTEL_ROOT_KEYSET: JSON.stringify({ issued_at: bare.issued_at, keys: bare.keys }) })).not.toThrow();

    // After a rotation the Admin Panel signs the new set with the old key, which that set retires
    // (docs/contracts/admin-panel.md, "Pin korenog skupa").
    const next = generateSigningKeyPair();
    const rotated = JSON.stringify(
      signKeySet(
        {
          type: 'keyset',
          issued_at: issuedAt,
          keys: [
            { key_id: 'prod-1', public_key: prod.publicKey, active_from: activeFrom, active_until: issuedAt },
            { key_id: 'prod-2', public_key: next.publicKey, active_from: issuedAt, active_until: null },
          ],
        },
        { keyId: 'prod-1', privateKeyPem: prod.privateKeyPem },
      ),
    );
    expect(check({ ...productionEnv(), HOTEL_ROOT_KEYSET: rotated }, [prod.publicKey, next.publicKey])).not.toThrow();
    expect(check({ ...productionEnv(), HOTEL_ROOT_KEYSET: rotated }, [prod.publicKey])).toThrow(/key_id: prod-2/);
  });

  it('refuses the staging environment under HOTEL_ENV=production, naming URL and root, printing no secret', () => {
    const message = messageOf({ ...stagingEnv(), HOTEL_ENV: 'production' });
    expect(message).toContain('Produkcioni start odbijen');
    expect(message).toContain('CENTRAL_ADMIN_URL pokazuje na http://192.168.1.199:4100');
    expect(message).toContain('CENTRAL_ADMIN_ALLOW_HTTP=true nije dozvoljen');
    expect(message).toContain('HOTEL_ROOT_KEYSET sadrži ključeve koji nisu produkcioni koren (key_id: staging-1)');
    for (const secret of [STAGING_KEYSET, Buffer.from(STAGING_KEYSET).toString('base64'), staging.publicKey, SECRET]) {
      expect(message).not.toContain(secret);
    }
  });

  // Each case changes one variable of the accepted production environment, so the
  // refusal can come only from the URL check.
  it.each([
    ['staging Admin Panel', 'http://192.168.1.199:4100'],
    ['https on a LAN address', 'https://192.168.1.199:4100'],
    ['localhost', 'https://localhost'],
    ['loopback', 'https://127.0.0.1'],
    ['production host over http', 'http://admin.ald1n.com'],
    ['production host on another port', 'https://admin.ald1n.com:8443'],
    ['a look-alike host', 'https://admin.ald1n.com.example.net'],
    ['a path prefix', 'https://admin.ald1n.com/staging'],
    ['a query', 'https://admin.ald1n.com/?x'],
    ['a query without the slash', 'https://admin.ald1n.com?x'],
    ['an empty query', 'https://admin.ald1n.com?'],
    ['a fragment', 'https://admin.ald1n.com/#x'],
    ['an empty fragment', 'https://admin.ald1n.com#'],
    ['a username only', 'https://user@admin.ald1n.com'],
    ['a password only', 'https://:pw-only@admin.ald1n.com'],
  ])('refuses CENTRAL_ADMIN_URL with %s', (_name, url) => {
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: url })).toThrow(URL_REFUSED);
  });

  it('refuses a URL with credentials without printing them', () => {
    const pass = ['url', 'pass', 'value'].join('-');
    const lan = messageOf({ ...productionEnv(), CENTRAL_ADMIN_URL: `https://user:${pass}@192.168.1.199:4100` });
    expect(lan).toContain('CENTRAL_ADMIN_URL pokazuje na https://192.168.1.199:4100,');
    expect(lan).not.toContain(pass);
    const prodHost = messageOf({ ...productionEnv(), CENTRAL_ADMIN_URL: `https://user:${pass}@admin.ald1n.com` });
    expect(prodHost).toMatch(URL_REFUSED);
    expect(prodHost).not.toContain(pass);
    expect(prodHost).not.toContain('user');
  });

  it('refuses CENTRAL_ADMIN_ALLOW_HTTP=true even with the production URL, also with spaces around it', () => {
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_ALLOW_HTTP: 'true' })).toThrow(/CENTRAL_ADMIN_ALLOW_HTTP=true nije dozvoljen/);
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_ALLOW_HTTP: ' true ' })).toThrow(/CENTRAL_ADMIN_ALLOW_HTTP=true nije dozvoljen/);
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

  it('compares pinned public keys after trimming them', () => {
    expect(check(productionEnv(), [`  ${prod.publicKey}\n`])).not.toThrow();
  });

  // Review finding 4: a list of blank entries was not "empty", so the message pointed at the root instead of the list.
  it('drops blank pinned entries: blanks beside a key change nothing, a list of blanks is an empty list', () => {
    expect(check(productionEnv(), ['', `  ${prod.publicKey}\n`, '   '])).not.toThrow();
    expect(check(productionEnv(), ['', '  '])).toThrow(/PRODUCTION_ROOT_PUBLIC_KEYS u packages\/hub-protocol\/src\/production-root\.ts/);
    expect(check(productionEnv(), ['', '  '])).not.toThrow(/nisu produkcioni koren/);
  });

  // hotel-hub's spec asserts the same, so a local list in either service fails one of them.
  it('pins the one list in @hotel/hub-protocol that hotel-hub pins too', () => {
    expect(PRODUCTION_ROOT_PUBLIC_KEYS).toBe(SHARED_ROOT_KEYS);
  });

  // Review of #18, finding 5: the export alone proves nothing about the default parameter main.ts relies on.
  it('without a list argument the guard reads @hotel/hub-protocol: a key put there is accepted', () => {
    jest.isolateModules(() => {
      jest.doMock('@hotel/hub-protocol', () => ({ ...jest.requireActual('@hotel/hub-protocol'), PRODUCTION_ROOT_PUBLIC_KEYS: [` ${prod.publicKey} `] }));
      const guard = require('./production-guard') as typeof import('./production-guard');
      expect(() => guard.assertProductionConfig(productionEnv())).not.toThrow();
    });
    jest.dontMock('@hotel/hub-protocol');
  });

  it('refuses every root while the pinned production list is empty', () => {
    // An explicit [] keeps this test green after the owner fills the real list.
    expect(check(productionEnv(), [])).toThrow(/PRODUCTION_ROOT_PUBLIC_KEYS.*CA go-live liste, tačka 9/);
  });

  // Mutation: change one character of the pinned key, or empty the list, and this fails. The value is the public
  // key of the production root (GET https://admin.ald1n.com/v1/keys, key_id sig-20261224004300-Q23U3T), confirmed
  // by the owner; a rotation adds a key here, it never replaces this one before the old one is revoked.
  it('pins the production root public key the owner confirmed on 2026-12-26', () => {
    expect(SHARED_ROOT_KEYS).toContain('8D0eh8rRV0-wwaN8XLq2FsWEIOURfFikFKn7Dh7w4CA');
    expect(SHARED_ROOT_KEYS).toHaveLength(1);
  });

  it('uses PRODUCTION_ROOT_PUBLIC_KEYS when no list is passed', () => {
    // Holds for the shipped empty list and for the owner's real keys alike: the generated
    // test key is never on it, so the default list must refuse this root one way or the other.
    expect(PRODUCTION_ROOT_PUBLIC_KEYS).not.toContain(prod.publicKey);
    expect(() => assertProductionConfig(productionEnv())).toThrow(/PRODUCTION_ROOT_PUBLIC_KEYS|nisu produkcioni koren/);
  });

  it('refuses missing URL, root or secret key, and a malformed root, each on its own', () => {
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: undefined })).toThrow(/CENTRAL_ADMIN_URL nije postavljen/);
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: '   ' })).toThrow(/CENTRAL_ADMIN_URL nije postavljen/);
    expect(check({ ...productionEnv(), CENTRAL_ADMIN_URL: 'not a url' })).toThrow(/CENTRAL_ADMIN_URL nije ispravan URL/);
    expect(check({ ...productionEnv(), HOTEL_ROOT_KEYSET: '' })).toThrow(/HOTEL_ROOT_KEYSET nije postavljen/);
    expect(check({ ...productionEnv(), HOTEL_ROOT_KEYSET: MALFORMED_KEYSET })).toThrow(/HOTEL_ROOT_KEYSET is not a valid key set/);
    expect(check({ ...productionEnv(), HOTEL_SECRET_KEY: ' ' })).toThrow(/HOTEL_SECRET_KEY nije postavljen/);
  });
});

// Dev switches that must not reach production (docs/deploy/hotel-produkcija-priprema.md, 4.2). Values are built
// at run time; the refusal names the variable and never prints the value.
describe('assertProductionConfig: dev switches', () => {
  const cfSite = ['1x', '0'.repeat(20), 'AA'].join('');
  const cfSecret = ['2x', '0'.repeat(30), 'AA'].join('');
  const devPassword = ['hotel', 'dev'].join('_');
  const smoke = randomBytes(12).toString('base64url');
  const devUrl = `postgres://hotel:${devPassword}@db:5432/hotel`;
  const realPassword = randomBytes(18).toString('base64url');
  const realUrl = `postgres://hotel:${realPassword}@db:5432/hotel`;

  it.each([
    ['TURNSTILE_SITE_KEY', cfSite, cfSite],
    ['TURNSTILE_SECRET_KEY', cfSecret, cfSecret],
    ['HOTEL_SMOKE_PASSWORD', smoke, smoke],
    ['DATABASE_URL', devUrl, devPassword],
  ])('refuses %s in production, names it and prints no value', (name, value, secret) => {
    const env = { ...productionEnv(), [name]: value };
    expect(check(env)).toThrow(new RegExp(name));
    expect(messageOf(env)).not.toContain(secret);
  });

  it('lets the same values pass in staging and development', () => {
    for (const mode of ['staging', 'development']) {
      const env = { ...stagingEnv(), HOTEL_ENV: mode, TURNSTILE_SITE_KEY: cfSite, HOTEL_SMOKE_PASSWORD: smoke, DATABASE_URL: devUrl };
      expect(check(env)).not.toThrow();
    }
  });

  it('accepts a real captcha key pair and a random database password in production', () => {
    const real = ['0x4', randomBytes(10).toString('hex')].join('');
    expect(check({ ...productionEnv(), TURNSTILE_SITE_KEY: real, TURNSTILE_SECRET_KEY: real, DATABASE_URL: realUrl })).not.toThrow();
    // An unreadable URL is refused in production (the guard cannot see its host) and left alone elsewhere.
    expect(check({ ...productionEnv(), DATABASE_URL: 'not a url' })).toThrow(/nije moguće proveriti adresu baze/);
    for (const mode of ['staging', 'development']) expect(check({ ...stagingEnv(), HOTEL_ENV: mode, DATABASE_URL: 'not a url' })).not.toThrow();
  });
});

describe('assertProductionConfig: HOTEL_WEB_ORIGIN', () => {
  it.each([
    ['unset', undefined],
    ['blank', '  , '],
    ['http', 'http://recepcija.example.com'],
    ['a wildcard', 'https://*.example.com'],
    ['not a URL', 'recepcija.example.com'],
    ['a path', 'https://recepcija.example.com/app'],
    ['one good and one http origin', 'https://recepcija.example.com, http://other.example.com'],
  ])('refuses %s in production, naming the variable', (_name, value) => {
    const env = { ...productionEnv(), HOTEL_WEB_ORIGIN: value };
    expect(check(env)).toThrow(/HOTEL_WEB_ORIGIN/);
    if (value && value.trim().replace(/,/g, '') !== '') expect(messageOf(env)).not.toContain(value);
  });

  it('accepts a list of https origins, with a port and a trailing slash', () => {
    expect(check({ ...productionEnv(), HOTEL_WEB_ORIGIN: 'https://a.example.com, https://b.example.com:8443/' })).not.toThrow();
  });

  it('does not apply in staging and development', () => {
    for (const mode of ['staging', 'development']) {
      expect(check({ ...stagingEnv(), HOTEL_ENV: mode, HOTEL_WEB_ORIGIN: undefined })).not.toThrow();
      expect(check({ ...stagingEnv(), HOTEL_ENV: mode, HOTEL_WEB_ORIGIN: 'http://192.168.1.199:4201' })).not.toThrow();
    }
  });
});

describe('assertProductionConfig: weak HOTEL_SECRET_KEY', () => {
  // Built at run time (secret scanners). Each is well-formed base64url of 32 bytes unless the case says otherwise.
  const constant = (byte: number) => Buffer.alloc(32, byte).toString('base64url');
  // 'Q' (010000) keeps the last character canonical, so this is a valid 32-byte key that is one repeated character.
  const repeatedText = 'Q'.repeat(43);

  it.each([
    ['all-zero bytes', constant(0)],
    ['all-0xff bytes', constant(255)],
    ['one repeated character', repeatedText],
  ])('refuses %s, names the variable and prints no value', (_name, value) => {
    const env = { ...productionEnv(), HOTEL_SECRET_KEY: value };
    expect(check(env)).toThrow(/HOTEL_SECRET_KEY je slab/);
    expect(messageOf(env)).not.toContain(value);
  });

  it.each([
    ['too short', randomBytes(16).toString('base64url')],
    ['not base64url', `${randomBytes(30).toString('base64url')}!!!!`],
    ['a placeholder word', ['change', 'me'].join('-')],
    ['standard base64 with padding', randomBytes(32).toString('base64')],
  ])('refuses a key that is %s without printing it', (_name, value) => {
    const env = { ...productionEnv(), HOTEL_SECRET_KEY: value };
    expect(check(env)).toThrow(/HOTEL_SECRET_KEY nije ispravan/);
    expect(messageOf(env)).not.toContain(value);
  });

  it('accepts a random 32-byte key, and the same weak values outside production', () => {
    expect(check({ ...productionEnv(), HOTEL_SECRET_KEY: randomBytes(32).toString('base64url') })).not.toThrow();
    for (const mode of ['staging', 'development']) expect(check({ ...stagingEnv(), HOTEL_ENV: mode, HOTEL_SECRET_KEY: constant(0) })).not.toThrow();
  });
});

// Each test names the mutation of weakSecretReason that turns it red.
describe('weakSecretReason (api copy): each rule on its own', () => {
  it('(c) repeated character; mutation: delete the /^(.)\\1*$/ line', () => {
    expect(weakSecretReason('Q'.repeat(43))).toBe('ponovljen znak');
    expect(weakSecretReason(randomBytes(32).toString('base64url'))).toBeNull();
  });

  it('(a) change-me / replace-me / placeholder anywhere; mutation: delete the regex line', () => {
    for (const value of ['abcdef-change_me-ghijkl-mnopqr-stuvwx', 'abcdef-replace me-ghijkl-mnopqr-stuvwx', 'abcdef-ghijkl-mnopqr-stuvwx-placeholder1']) {
      expect(weakSecretReason(value)).toBe('probna vrednost');
    }
  });

  // Placeholder words count only when they cover at least 40% of the letters and digits.
  it('(b) placeholder words covering most of the value; mutation: delete the coverage rule', () => {
    expect(weakSecretReason(['your', 'secret', 'internal', 'token'].join('-'))).toBe('probna vrednost');
    expect(weakSecretReason(['your', 'token', 'here'].join('_'))).toBe('probna vrednost');
    expect(weakSecretReason(['my', 'secret'].join('-'))).toBe('probna vrednost');
    expect(weakSecretReason(['dev', 'token'].join('-'))).toBe('probna vrednost');
    expect(weakSecretReason(`secret-${'Q'.repeat(6)}`)).toBe('probna vrednost'); // 6 of 12 = 50%
  });

  it('(b3) a placeholder word that covers too little is not enough; mutation: lower the threshold to "any word" (the old rule)', () => {
    expect(weakSecretReason(`secret-${'Q'.repeat(20)}`)).toBeNull(); // 6 of 26 = 23%
    expect(weakSecretReason('a1b2c3-devices-d4e5f6')).toBeNull(); // a word inside a longer word is not a word
    expect(weakSecretReason(['a1b2c3', 'd4e5f6', 'dev', 'g7h8i9', 'j0k1l2'].join('-'))).toBeNull();
  });

  it('(b2) the whole value without separators; mutation: delete the PLACEHOLDER_WORDS.has(whole value) test', () => {
    expect(weakSecretReason(['pass', 'word'].join('_'))).toBe('probna vrednost');
  });

  // A key that looks random but holds whole placeholder words ('xxx', 'dev') between dashes, four words in all: the
  // old rule (any listed word in a value of up to 4 words) refused it, which could stop a production start with a
  // legitimate random key. Mutation: bring the old rule back. 43 characters, the last one canonical ('Q'), so it is a
  // valid 32-byte key and the guard reaches the weakness check.
  it('a random-looking key with short placeholder words inside passes (deterministic regression for the old word rule)', () => {
    const key = `xxx-${'k3Fq9ZxLm2Rt7VbNc1'}-dev-${'Yw5HsJd8Gp4UaE3Q'}`;
    expect(key).toHaveLength(43);
    expect(weakSecretReason(key)).toBeNull();
    expect(check({ ...productionEnv(), HOTEL_SECRET_KEY: key })).not.toThrow();
  });

  // Extra, not the proof: with the coverage rule a random 43-character token would need 17 or more characters made of
  // whole placeholder words (7-9 letters each, between dashes), about 1e-30, so 1000 keys cannot fail by chance.
  it('does not raise a false alarm on 1000 random 32-byte base64url keys', () => {
    for (let i = 0; i < 1000; i++) expect(weakSecretReason(randomBytes(32).toString('base64url'))).toBeNull();
  });

  it('HOTEL_SECRET_KEY goes through the same rule: a placeholder-heavy but well-formed key is refused as weak', () => {
    // Mutation: delete the weakSecretReason call for the key. 'secret-token-your-here-' + 20 Q: 19 of 39 letters (49%), 43 characters.
    const wordKey = `secret-token-your-here-${'Q'.repeat(20)}`;
    expect(wordKey).toHaveLength(43);
    const env = { ...productionEnv(), HOTEL_SECRET_KEY: wordKey };
    expect(check(env)).toThrow(/HOTEL_SECRET_KEY je slab/);
    expect(messageOf(env)).not.toContain(wordKey);
  });
});

describe('assertProductionConfig: local or test database', () => {
  const pw = randomBytes(12).toString('base64url');
  const url = (host: string, db = 'hotel') => `postgres://hotel:${pw}@${host}/${db}`;
  const bad = (reason: RegExp) => new RegExp(`DATABASE_URL nije za produkciju: ${reason.source}`);

  it.each([
    ['localhost', url('localhost:5442')],
    ['LOCALHOST in capitals', url('LOCALHOST:5432')],
    ['127.0.0.1', url('127.0.0.1:5432')],
    ['another 127.x address', url('127.1.2.3:5432')],
    ['[::1]', url('[::1]:5432')],
    ['0.0.0.0', url('0.0.0.0:5432')],
    ['a *.localhost name', url('db.localhost:5432')],
  ])('refuses %s as the host in production: names the variable and the reason, prints no part of the URL', (_n, value) => {
    const env = { ...productionEnv(), DATABASE_URL: value };
    expect(check(env)).toThrow(bad(/lokalna adresa/));
    const message = messageOf(env);
    for (const part of [pw, value, new URL(value).host]) expect(message).not.toContain(part);
  });

  it.each([
    ['hotel_test_3', url('db:5432', 'hotel_test_3')],
    ['hotel_migrate_test', url('db:5432', 'hotel_migrate_test')],
    // No word "test" in the name, so only the gh<run>_<attempt>_ rule can refuse it. Mutation: delete that regex.
    ['a CI prefix', url('db:5432', 'gh123456_1_hotel')],
    ['TEST in capitals', url('db:5432', 'Hotel_TEST')],
  ])('refuses the test database name %s in production without printing it', (_n, value) => {
    const env = { ...productionEnv(), DATABASE_URL: value };
    expect(check(env)).toThrow(bad(/test baza/));
    expect(messageOf(env)).not.toContain(new URL(value).pathname.slice(1));
  });

  it('accepts the hosts and database names production really uses (NAS compose, hotel-env.sh, hosted stack)', () => {
    for (const value of [url('hotel-postgres-claude:5432'), url('postgres:5432'), url('db.internal.example.com:5432', 'hotel'), url('hotel-postgres-claude:5432', 'latest_hotel')]) {
      expect(check({ ...productionEnv(), DATABASE_URL: value })).not.toThrow();
    }
  });

  it('reads the real host names from hotel-env.sh and the hosted compose: both pass in production', () => {
    const root = resolve(__dirname, '../../..');
    const script = readFileSync(resolve(root, 'infrastructure/nas/hotel-env.sh'), 'utf8');
    const hosted = readFileSync(resolve(root, 'infrastructure/hosted/docker-compose.hosted.yml'), 'utf8');
    const nasHost = /@(hotel-postgres-claude):5432/.exec(script)?.[1];
    const hostedHost = /DATABASE_URL: postgres:\/\/hotel:\$\{[^}]+\}@([a-z0-9-]+):5432\/(\w+)/.exec(hosted);
    expect(nasHost).toBe('hotel-postgres-claude'); // positive control: the pattern found the line
    expect(hostedHost?.[1]).toBe('postgres');
    expect(check({ ...productionEnv(), DATABASE_URL: url(`${nasHost}:5432`) })).not.toThrow();
    expect(check({ ...productionEnv(), DATABASE_URL: url(`${hostedHost?.[1]}:5432`, hostedHost?.[2]) })).not.toThrow();
  });

  it('does not apply in staging and development, and the real staging configuration still starts', () => {
    for (const mode of ['staging', 'development']) {
      for (const value of [url('localhost:5442'), url('db:5432', 'hotel_test_1')]) expect(check({ ...stagingEnv(), HOTEL_ENV: mode, DATABASE_URL: value })).not.toThrow();
    }
    // docker-compose.yml + hotel-env.sh on the NAS: HOTEL_ENV=staging, DATABASE_URL on hotel-postgres-claude.
    expect(check({ ...stagingEnv(), DATABASE_URL: url('hotel-postgres-claude:5432') })).not.toThrow();
  });

  // Mutation for each: use url.hostname only (the pre-review code), or delete the empty-host test, or return null from the catch.
  it.each([
    ['?host= overriding a service host', `postgres://hotel:${pw}@db:5432/hotel?host=${['127', '0', '0', '1'].join('.')}`, /lokalna adresa/],
    ['?host= with a socket directory', `postgres://hotel:${pw}@db:5432/hotel?host=/var/run/postgresql`, /lokalna adresa/],
    ['?host= with [::1] written without brackets', `postgres://hotel:${pw}@db:5432/hotel?host=::1`, /lokalna adresa/],
    ['an empty host (PGHOST or local)', 'postgres:///hotel', /bez adrese/],
    ['an empty ?host= over a service host', `postgres://hotel:${pw}@db:5432/hotel?host=`, /bez adrese/],
    ['credentials and no host (unreadable for URL)', `postgres://hotel:${pw}@/hotel`, /nije moguće proveriti adresu baze/],
    ['not a URL at all', 'not a url', /nije moguće proveriti adresu baze/],
    ['hostaddr', `postgres://hotel:${pw}@db:5432/hotel?hostaddr=10.0.0.1`, /menja adresu ili bazu/],
    ['service', `postgres://hotel:${pw}@db:5432/hotel?service=x`, /menja adresu ili bazu/],
    ['dbname overriding the path', `postgres://hotel:${pw}@db:5432/hotel?dbname=hotel_test`, /menja adresu ili bazu/],
    ['database overriding the path', `postgres://hotel:${pw}@db:5432/hotel?database=x`, /menja adresu ili bazu/],
  ])('refuses %s in production, naming the variable, printing nothing of the URL', (_n, value, reason) => {
    const env = { ...productionEnv(), DATABASE_URL: value };
    expect(check(env)).toThrow(/DATABASE_URL nije za produkciju/);
    expect(check(env)).toThrow(reason);
    const message = messageOf(env);
    expect(message).not.toContain(pw);
    expect(message).not.toContain(value);
  });

  it('the same shapes pass outside production, and a service host with query-free URL still passes', () => {
    for (const mode of ['staging', 'development']) {
      for (const value of [`postgres://hotel:${pw}@db:5432/hotel?host=/var/run/postgresql`, 'postgres:///hotel', 'not a url']) {
        expect(check({ ...stagingEnv(), HOTEL_ENV: mode, DATABASE_URL: value })).not.toThrow();
      }
    }
    expect(check({ ...productionEnv(), DATABASE_URL: `postgres://hotel:${pw}@hotel-postgres-claude:5432/hotel?sslmode=disable` })).not.toThrow();
  });
});

describe('assertProductionConfig: HOTEL_BIND_ADDR', () => {
  it.each(['0.0.0.0', '192.168.1.199', '::', 'localhost'])('refuses %s in production, naming the variable', (value) => {
    expect(check({ ...productionEnv(), HOTEL_BIND_ADDR: value })).toThrow(/HOTEL_BIND_ADDR mora biti 127\.0\.0\.1/);
  });

  it('accepts 127.0.0.1, and unset (no compose overlay, e.g. the hosted stack)', () => {
    expect(check({ ...productionEnv(), HOTEL_BIND_ADDR: '127.0.0.1' })).not.toThrow();
    expect(check({ ...productionEnv(), HOTEL_BIND_ADDR: undefined })).not.toThrow();
  });

  it('does not apply in staging and development', () => {
    for (const mode of ['staging', 'development']) expect(check({ ...stagingEnv(), HOTEL_ENV: mode, HOTEL_BIND_ADDR: '0.0.0.0' })).not.toThrow();
  });
});
