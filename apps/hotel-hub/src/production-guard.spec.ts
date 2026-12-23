import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { generateSigningKeyPair, signKeySet } from '@platform/licensing';
import { PRODUCTION_ROOT_PUBLIC_KEYS as SHARED_ROOT_KEYS } from '@hotel/hub-protocol';
import { assertHubProductionConfig, PRODUCTION_CENTRAL_ADMIN_URL, PRODUCTION_ROOT_PUBLIC_KEYS, weakSecretReason } from './production-guard';

// Two independent roots: "prod" stands for the Admin Panel's production root,
// "staging" for the NAS staging root (or any test root). The guard must tell
// them apart only through the pinned list passed in, never through the URL.
const issuedAt = '2026-12-01T00:00:00.000Z';
// Keys active well before issued_at (no window boundary in play).
const activeFrom = '2026-01-01T00:00:00.000Z';
type Pair = ReturnType<typeof generateSigningKeyPair>;
const entries = (keys: Array<{ id: string; pair: Pair }>) =>
  keys.map((k) => ({ key_id: k.id, public_key: k.pair.publicKey, active_from: activeFrom, active_until: null }));
// What GET /v1/keys prints: a signed key set.
function signedRoot(keys: Array<{ id: string; pair: Pair }>): string {
  return JSON.stringify(signKeySet({ type: 'keyset', issued_at: issuedAt, keys: entries(keys) }, { keyId: keys[0].id, privateKeyPem: keys[0].pair.privateKeyPem }));
}

const prod = generateSigningKeyPair();
const staging = generateSigningKeyPair();
const PROD_KEYSET = signedRoot([{ id: 'prod-1', pair: prod }]);
const STAGING_KEYSET = signedRoot([{ id: 'staging-1', pair: staging }]);
const PINNED = [prod.publicKey];
// Built at run time: no secret-looking literal in a public repo.
// Admin Panel service token shape: pk_ + 43 base64url characters.
const adminToken = (): string => `pk_${randomBytes(32).toString('base64url')}`;
const ADMIN_TOKEN = adminToken();
const INTERNAL_TOKEN = randomBytes(32).toString('base64url');

// What docker-compose.yml and hotel.env give hub-api on the NAS today (HUB_ENV is set by compose).
const stagingEnv = (): Record<string, string | undefined> => ({
  HUB_CENTRAL_ADMIN_URL: 'http://192.168.1.199:4100',
  HUB_ROOT_KEYSET: STAGING_KEYSET,
  HUB_CENTRAL_ADMIN_TOKEN: ADMIN_TOKEN,
  HUB_INTERNAL_TOKEN: INTERNAL_TOKEN,
});

// A complete production environment: the positive control for every refusal below.
const productionEnv = (): Record<string, string | undefined> => ({
  HUB_ENV: 'production',
  HUB_CENTRAL_ADMIN_URL: PRODUCTION_CENTRAL_ADMIN_URL,
  HUB_ROOT_KEYSET: PROD_KEYSET,
  HUB_CENTRAL_ADMIN_TOKEN: ADMIN_TOKEN,
  HUB_INTERNAL_TOKEN: INTERNAL_TOKEN,
  HUB_WEB_ORIGIN: 'https://hub.example.com',
});

const check = (env: Record<string, string | undefined>, pinned: readonly string[] = PINNED) => () => assertHubProductionConfig(env, pinned);

function messageOf(env: Record<string, string | undefined>, pinned: readonly string[] = PINNED): string {
  try {
    assertHubProductionConfig(env, pinned);
  } catch (err) {
    return (err as Error).message;
  }
  return '';
}

const URL_REFUSED = /HUB_CENTRAL_ADMIN_URL pokazuje na .*produkcija prihvata samo https:\/\/admin\.ald1n\.com/;

describe('assertHubProductionConfig', () => {
  // Fails if the guard ever falls back to "no HUB_ENV means no checks".
  it('refuses to start without HUB_ENV: unset, empty or blank, even with the exact staging environment', () => {
    expect(check({})).toThrow(/HUB_ENV nije postavljen; start hotel-hub-a je odbijen/);
    expect(check(stagingEnv())).toThrow(/HUB_ENV nije postavljen/);
    expect(check({ ...stagingEnv(), HUB_ENV: '' })).toThrow(/HUB_ENV nije postavljen/);
    expect(check({ ...stagingEnv(), HUB_ENV: '   ' })).toThrow(/HUB_ENV nije postavljen/);
    // Also through the shipped default list, the way main.ts calls it.
    expect(() => assertHubProductionConfig(stagingEnv())).toThrow(/HUB_ENV nije postavljen/);
  });

  it('refuses an unknown HUB_ENV instead of running it as staging', () => {
    expect(check({ ...stagingEnv(), HUB_ENV: 'prod' })).toThrow(/HUB_ENV ima nepoznatu vrednost "prod"/);
    expect(check({ ...stagingEnv(), HUB_ENV: 'Production' })).toThrow(/HUB_ENV ima nepoznatu vrednost "Production"/);
  });

  it('lets staging and development through without production checks', () => {
    expect(check({ ...stagingEnv(), HUB_ENV: 'staging' })).not.toThrow();
    expect(check({ HUB_ENV: 'development' })).not.toThrow();
  });

  it('accepts a complete production environment (base64 root, bare root, trailing slash, :443, upper-case host)', () => {
    expect(check(productionEnv())).not.toThrow();
    expect(check({ ...productionEnv(), HUB_ROOT_KEYSET: Buffer.from(PROD_KEYSET).toString('base64') })).not.toThrow();
    const bare = JSON.stringify({ issued_at: issuedAt, keys: entries([{ id: 'prod-1', pair: prod }]) });
    expect(check({ ...productionEnv(), HUB_ROOT_KEYSET: bare })).not.toThrow();
    for (const url of [`${PRODUCTION_CENTRAL_ADMIN_URL}/`, 'https://admin.ald1n.com:443', 'https://ADMIN.Ald1n.COM']) {
      expect(check({ ...productionEnv(), HUB_CENTRAL_ADMIN_URL: url })).not.toThrow();
    }
  });

  it('treats " production " with spaces as production: the staging environment is refused by the production checks', () => {
    const message = messageOf({ ...stagingEnv(), HUB_ENV: ' production ' });
    expect(message).toContain('Produkcioni start hotel-hub-a odbijen (HUB_ENV=production)');
    expect(message).toContain('HUB_CENTRAL_ADMIN_URL pokazuje na http://192.168.1.199:4100');
    expect(check({ ...productionEnv(), HUB_ENV: ' production ' })).not.toThrow();
  });

  it('refuses the staging environment under HUB_ENV=production, naming URL and root, printing no secret', () => {
    const message = messageOf({ ...stagingEnv(), HUB_ENV: 'production', HUB_CENTRAL_ADMIN_ALLOW_HTTP: 'true' });
    expect(message).toContain('Produkcioni start hotel-hub-a odbijen');
    expect(message).toContain('HUB_CENTRAL_ADMIN_URL pokazuje na http://192.168.1.199:4100');
    expect(message).toContain('HUB_CENTRAL_ADMIN_ALLOW_HTTP=true nije dozvoljen');
    expect(message).toContain('HUB_ROOT_KEYSET sadrži ključeve koji nisu produkcioni koren (key_id: staging-1)');
    for (const secret of [STAGING_KEYSET, Buffer.from(STAGING_KEYSET).toString('base64'), staging.publicKey, ADMIN_TOKEN, INTERNAL_TOKEN]) {
      expect(message).not.toContain(secret);
    }
  });

  // Each case changes one variable of the accepted production environment, so the
  // refusal can come only from the URL check.
  it.each([
    ['staging Admin Panel', 'http://192.168.1.199:4100'],
    ['https on a LAN address', 'https://192.168.1.199:4100'],
    ['localhost', 'https://localhost'],
    ['production host over http', 'http://admin.ald1n.com'],
    ['production host on another port', 'https://admin.ald1n.com:8443'],
    ['a look-alike host', 'https://admin.ald1n.com.example.net'],
    ['a path', 'https://admin.ald1n.com/staging'],
    ['a query', 'https://admin.ald1n.com/?x'],
    ['an empty query', 'https://admin.ald1n.com?'],
    ['a fragment', 'https://admin.ald1n.com/#x'],
    ['an empty fragment', 'https://admin.ald1n.com#'],
    ['a user name only', 'https://user@admin.ald1n.com'],
    ['empty user info', 'https://@admin.ald1n.com'],
  ])('refuses HUB_CENTRAL_ADMIN_URL with %s', (_name, url) => {
    expect(check({ ...productionEnv(), HUB_CENTRAL_ADMIN_URL: url })).toThrow(URL_REFUSED);
  });

  it('refuses a URL with a password (alone or with a user) without printing it', () => {
    const pass = randomBytes(12).toString('hex');
    for (const url of [`https://:${pass}@admin.ald1n.com`, `https://user:${pass}@admin.ald1n.com`]) {
      const message = messageOf({ ...productionEnv(), HUB_CENTRAL_ADMIN_URL: url });
      expect(message).toMatch(URL_REFUSED);
      expect(message).not.toContain(pass);
    }
  });

  it('refuses HUB_CENTRAL_ADMIN_ALLOW_HTTP=true even with the production URL', () => {
    expect(check({ ...productionEnv(), HUB_CENTRAL_ADMIN_ALLOW_HTTP: 'true' })).toThrow(/HUB_CENTRAL_ADMIN_ALLOW_HTTP=true nije dozvoljen/);
    expect(check({ ...productionEnv(), HUB_CENTRAL_ADMIN_ALLOW_HTTP: 'false' })).not.toThrow();
  });

  it('refuses the mock payment provider (and any other value) in production, allows it on staging', () => {
    const mockSecret = randomBytes(32).toString('hex');
    const mock = { HUB_PAYMENT_PROVIDER: 'mock', HUB_PAYMENT_MOCK_SECRET: mockSecret };
    const message = messageOf({ ...productionEnv(), ...mock });
    expect(message).toContain('HUB_PAYMENT_PROVIDER="mock" nije dozvoljen u produkciji');
    expect(message).not.toContain(mockSecret);
    expect(check({ ...productionEnv(), HUB_PAYMENT_PROVIDER: ' mock ' })).toThrow(/HUB_PAYMENT_PROVIDER="mock" nije dozvoljen/);
    expect(check({ ...productionEnv(), HUB_PAYMENT_PROVIDER: 'stripe' })).toThrow(/HUB_PAYMENT_PROVIDER="stripe" nije dozvoljen/);
    expect(check({ ...productionEnv(), HUB_PAYMENT_PROVIDER: '' })).not.toThrow();
    expect(check({ ...stagingEnv(), HUB_ENV: 'staging', ...mock })).not.toThrow();
  });

  it('refuses a staging or test root, and a root that mixes a production key with a foreign one', () => {
    expect(check({ ...productionEnv(), HUB_ROOT_KEYSET: STAGING_KEYSET })).toThrow(/nisu produkcioni koren \(key_id: staging-1\)/);
    const mixed = signedRoot([
      { id: 'prod-1', pair: prod },
      { id: 'staging-1', pair: staging },
    ]);
    expect(check({ ...productionEnv(), HUB_ROOT_KEYSET: mixed })).toThrow(/nisu produkcioni koren \(key_id: staging-1\)/);
  });

  it('refuses every root while the pinned production list is empty (as shipped)', () => {
    // An explicit [] keeps this test green after the owner fills the real list.
    expect(check(productionEnv(), [])).toThrow(/PRODUCTION_ROOT_PUBLIC_KEYS.*CA go-live liste, tačka 9/);
  });

  // Review finding 4: the hub compared the pinned list untrimmed and counted blank entries as keys.
  it('trims the pinned list and drops blank entries: a pasted key with spaces passes, a list of blanks is empty', () => {
    expect(check(productionEnv(), [`  ${prod.publicKey}\n`, '', '   '])).not.toThrow();
    expect(check(productionEnv(), ['', '  '])).toThrow(/PRODUCTION_ROOT_PUBLIC_KEYS u packages\/hub-protocol\/src\/production-root\.ts/);
    expect(check(productionEnv(), ['', '  '])).not.toThrow(/nisu produkcioni koren/);
  });

  // hotel-api's spec asserts the same, so a local list in either service fails one of them.
  it('pins the one list in @hotel/hub-protocol that hotel-api pins too', () => {
    expect(PRODUCTION_ROOT_PUBLIC_KEYS).toBe(SHARED_ROOT_KEYS);
  });

  // Review of #18, finding 5: the export alone proves nothing about the default parameter main.ts relies on.
  it('without a list argument the guard reads @hotel/hub-protocol: a key put there is accepted', () => {
    jest.isolateModules(() => {
      jest.doMock('@hotel/hub-protocol', () => ({ ...jest.requireActual('@hotel/hub-protocol'), PRODUCTION_ROOT_PUBLIC_KEYS: [` ${prod.publicKey} `] }));
      const guard = require('./production-guard') as typeof import('./production-guard');
      expect(() => guard.assertHubProductionConfig(productionEnv())).not.toThrow();
    });
    jest.dontMock('@hotel/hub-protocol');
  });

  it('refuses missing URL, root or tokens, and a malformed root, each on its own', () => {
    expect(check({ ...productionEnv(), HUB_CENTRAL_ADMIN_URL: undefined })).toThrow(/HUB_CENTRAL_ADMIN_URL nije postavljen/);
    expect(check({ ...productionEnv(), HUB_CENTRAL_ADMIN_URL: 'not a url' })).toThrow(/HUB_CENTRAL_ADMIN_URL nije ispravan URL/);
    expect(check({ ...productionEnv(), HUB_ROOT_KEYSET: '' })).toThrow(/HUB_ROOT_KEYSET nije postavljen/);
    const malformed = Buffer.from('not-a-keyset').toString('base64');
    expect(check({ ...productionEnv(), HUB_ROOT_KEYSET: malformed })).toThrow(/HUB_ROOT_KEYSET nije ispravan skup ključeva \(root_keyset_invalid: not JSON\)/);
    const edited = JSON.parse(PROD_KEYSET);
    edited.payload.issued_at = '2026-12-02T00:00:00.000Z';
    expect(check({ ...productionEnv(), HUB_ROOT_KEYSET: JSON.stringify(edited) })).toThrow(/root_keyset_invalid: signature/);
    // A signed-looking set with no signature: refused in the collected list whether the library throws or answers ok: false.
    const unsigned = JSON.stringify({ key_id: 'prod-1', payload: { type: 'keyset', issued_at: issuedAt, keys: entries([{ id: 'prod-1', pair: prod }]) } });
    expect(check({ ...productionEnv(), HUB_ROOT_KEYSET: unsigned })).toThrow(/Produkcioni start hotel-hub-a odbijen[\s\S]*HUB_ROOT_KEYSET nije ispravan skup ključeva/);
    expect(check({ ...productionEnv(), HUB_CENTRAL_ADMIN_TOKEN: ' ' })).toThrow(/HUB_CENTRAL_ADMIN_TOKEN nije postavljen/);
    expect(check({ ...productionEnv(), HUB_INTERNAL_TOKEN: undefined })).toThrow(/HUB_INTERNAL_TOKEN nije postavljen/);
  });
});

// Dev switches that must not reach production (docs/deploy/hotel-produkcija-priprema.md, 4.2). Values are built
// at run time; the refusal names the variable and never prints the value.
describe('assertHubProductionConfig: dev switches', () => {
  const cfSite = ['1x', '0'.repeat(20), 'AA'].join('');
  const cfSecret = ['3x', '0'.repeat(30), 'AA'].join('');
  const devPassword = ['hotel', 'hub', 'dev'].join('_');
  const devUrl = `postgres://hotel_hub:${devPassword}@db:5432/hotel_hub`;
  const realUrl = `postgres://hotel_hub:${randomBytes(18).toString('base64url')}@db:5432/hotel_hub`;

  it.each([
    ['HUB_TURNSTILE_SITE_KEY', cfSite, cfSite],
    ['HUB_TURNSTILE_SECRET_KEY', cfSecret, cfSecret],
    ['HUB_DATABASE_URL', devUrl, devPassword],
  ])('refuses %s in production, names it and prints no value', (name, value, secret) => {
    const env = { ...productionEnv(), [name]: value };
    expect(check(env)).toThrow(new RegExp(name));
    expect(messageOf(env)).not.toContain(secret);
  });

  it('lets the same values pass in staging and development', () => {
    for (const mode of ['staging', 'development']) {
      const env = { ...stagingEnv(), HUB_ENV: mode, HUB_TURNSTILE_SITE_KEY: cfSite, HUB_DATABASE_URL: devUrl };
      expect(check(env)).not.toThrow();
    }
  });

  it('accepts a real captcha key and a random database password in production', () => {
    const real = ['0x4', randomBytes(10).toString('hex')].join('');
    expect(check({ ...productionEnv(), HUB_TURNSTILE_SITE_KEY: real, HUB_TURNSTILE_SECRET_KEY: real, HUB_DATABASE_URL: realUrl })).not.toThrow();
  });
});

describe('assertHubProductionConfig: HUB_WEB_ORIGIN', () => {
  it.each([
    ['unset', undefined],
    ['blank', '  , '],
    ['http', 'http://hub.example.com'],
    ['a wildcard', 'https://*.example.com'],
    ['not a URL', 'hub.example.com'],
    ['a path', 'https://hub.example.com/app'],
    ['one good and one http origin', 'https://hub.example.com, http://other.example.com'],
  ])('refuses %s in production, naming the variable', (_name, value) => {
    const env = { ...productionEnv(), HUB_WEB_ORIGIN: value };
    expect(check(env)).toThrow(/HUB_WEB_ORIGIN/);
    if (value && value.trim().replace(/,/g, '') !== '') expect(messageOf(env)).not.toContain(value);
  });

  it('accepts a list of https origins, with a port and a trailing slash', () => {
    expect(check({ ...productionEnv(), HUB_WEB_ORIGIN: 'https://a.example.com, https://b.example.com:8443/' })).not.toThrow();
  });

  it('does not apply in staging and development', () => {
    for (const mode of ['staging', 'development']) {
      expect(check({ ...stagingEnv(), HUB_ENV: mode, HUB_WEB_ORIGIN: undefined })).not.toThrow();
      expect(check({ ...stagingEnv(), HUB_ENV: mode, HUB_WEB_ORIGIN: 'http://192.168.1.199:4211' })).not.toThrow();
    }
  });
});

describe('assertHubProductionConfig: HUB_PUBLIC_URL against HUB_WEB_ORIGIN', () => {
  const env = (publicUrl: string | undefined, origin: string) => ({ ...productionEnv(), HUB_PUBLIC_URL: publicUrl, HUB_WEB_ORIGIN: origin });

  it('refuses a HUB_WEB_ORIGIN without the origin of HUB_PUBLIC_URL, naming both variables and no value', () => {
    const e = env('https://hub.example.com', 'https://other.example.com');
    expect(check(e)).toThrow(/HUB_WEB_ORIGIN ne sadrži origin iz HUB_PUBLIC_URL/);
    const message = messageOf(e);
    expect(message).not.toContain('hub.example.com');
    expect(message).not.toContain('other.example.com');
  });

  it('compares parsed origins, not strings: path, slash, case and default port do not matter', () => {
    expect(check(env('https://Hub.Example.com/b/x?y=1', 'https://hub.example.com'))).not.toThrow();
    expect(check(env('https://hub.example.com/', 'https://hub.example.com/'))).not.toThrow();
    expect(check(env('https://hub.example.com:443', 'https://hub.example.com'))).not.toThrow();
    expect(check(env('https://hub.example.com', 'https://a.example.com, https://hub.example.com'))).not.toThrow();
    // Same host, other port or scheme is another origin.
    expect(check(env('https://hub.example.com:8443', 'https://hub.example.com'))).toThrow(/HUB_PUBLIC_URL/);
    expect(check(env('http://hub.example.com', 'https://hub.example.com'))).toThrow(/HUB_PUBLIC_URL/);
  });

  it('checks nothing when HUB_PUBLIC_URL is unset or blank, and refuses one that is not a URL', () => {
    expect(check(env(undefined, 'https://hub.example.com'))).not.toThrow();
    expect(check(env('  ', 'https://hub.example.com'))).not.toThrow();
    expect(check(env('not a url', 'https://hub.example.com'))).toThrow(/HUB_PUBLIC_URL nije ispravan URL/);
  });

  it('does not apply in staging and development', () => {
    for (const mode of ['staging', 'development']) {
      expect(check({ ...stagingEnv(), HUB_ENV: mode, HUB_PUBLIC_URL: 'http://192.168.1.199:4211', HUB_WEB_ORIGIN: 'http://other' })).not.toThrow();
    }
  });
});

describe('assertHubProductionConfig: weak tokens and the mock payment secret', () => {
  // Built at run time (secret scanners).
  const placeholders = [['change', 'me'].join('-'), 'x'.repeat(40), ['my', 'secret'].join('_'), 'DEV', ['test', 'token'].join('-')];

  it('refuses a placeholder or repeated HUB_INTERNAL_TOKEN, naming it and printing no value', () => {
    for (const value of placeholders) {
      const env = { ...productionEnv(), HUB_INTERNAL_TOKEN: value };
      expect(check(env)).toThrow(/HUB_INTERNAL_TOKEN je slab/);
      expect(messageOf(env)).not.toContain(value);
    }
  });

  it('refuses the placeholder shapes of review #67 (your-..., ..._here, my-..., insert-...)', () => {
    const shapes = [
      ['your', 'secret', 'internal', 'token'].join('-'),
      ['your', 'token', 'here'].join('_'),
      ['my', 'secret'].join('-'),
      ['insert', 'internal', 'token', 'here'].join('-'),
    ];
    for (const value of shapes) {
      const env = { ...productionEnv(), HUB_INTERNAL_TOKEN: value };
      expect(check(env)).toThrow(/HUB_INTERNAL_TOKEN je slab/);
      expect(messageOf(env)).not.toContain(value);
    }
  });

  it('refuses a HUB_INTERNAL_TOKEN shorter than 24 characters, but only that token', () => {
    const short = randomBytes(8).toString('base64url');
    const env = { ...productionEnv(), HUB_INTERNAL_TOKEN: short };
    expect(check(env)).toThrow(/HUB_INTERNAL_TOKEN je prekratak/);
    expect(messageOf(env)).not.toContain(short);
    // The length floor belongs to HUB_INTERNAL_TOKEN only; the Admin Panel token has its own format rule below.
    expect(messageOf({ ...productionEnv(), HUB_CENTRAL_ADMIN_TOKEN: short })).not.toMatch(/prekratak/);
  });

  it('refuses a non-empty HUB_PAYMENT_MOCK_SECRET in production, without printing it', () => {
    const secret = randomBytes(12).toString('base64url');
    const env = { ...productionEnv(), HUB_PAYMENT_MOCK_SECRET: secret };
    expect(check(env)).toThrow(/HUB_PAYMENT_MOCK_SECRET mora biti prazan/);
    expect(messageOf(env)).not.toContain(secret);
    expect(check({ ...productionEnv(), HUB_PAYMENT_MOCK_SECRET: '' })).not.toThrow();
  });

  it('lets the same values pass in staging and development', () => {
    for (const mode of ['staging', 'development']) {
      const env = { ...stagingEnv(), HUB_ENV: mode, HUB_INTERNAL_TOKEN: 'x', HUB_CENTRAL_ADMIN_TOKEN: placeholders[0], HUB_PAYMENT_MOCK_SECRET: 'x' };
      expect(check(env)).not.toThrow();
    }
  });

  it('accepts random tokens in production', () => {
    expect(check({ ...productionEnv(), HUB_INTERNAL_TOKEN: randomBytes(32).toString('base64url'), HUB_CENTRAL_ADMIN_TOKEN: adminToken() })).not.toThrow();
  });

  // A token that looks random but holds whole placeholder words ('xxx', 'dev') between dashes, four words in all: the
  // old rule (any listed word in a value of up to 4 words) refused it. Mutation: bring the old rule back.
  it('a random-looking HUB_INTERNAL_TOKEN with short placeholder words inside passes (deterministic regression for the old word rule)', () => {
    const token = `xxx-${'k3Fq9ZxLm2Rt7VbNc1'}-dev-${'Yw5HsJd8Gp4UaE3Q'}`;
    expect(weakSecretReason(token)).toBeNull();
    expect(check({ ...productionEnv(), HUB_INTERNAL_TOKEN: token })).not.toThrow();
  });

  // Extra, not the proof: with the coverage rule a random 43-character token would need 17 or more characters made of
  // whole placeholder words between dashes (about 1e-30), so 1000 tokens cannot fail by chance.
  it('does not raise a false alarm on 1000 random 32-byte base64url tokens', () => {
    for (let i = 0; i < 1000; i++) {
      expect(weakSecretReason(randomBytes(32).toString('base64url'))).toBeNull();
    }
  });
});

// Each test names the mutation of weakSecretReason that turns it red.
describe('weakSecretReason: each rule on its own', () => {
  it('(c) repeated character; mutation: delete the /^(.)\\1*$/ line', () => {
    expect(weakSecretReason('Q'.repeat(43))).toBe('ponovljen znak');
    expect(weakSecretReason('7'.repeat(30))).toBe('ponovljen znak');
    expect(weakSecretReason(randomBytes(32).toString('base64url'))).toBeNull();
  });

  it('(a) change-me / replace-me / placeholder anywhere; mutation: delete the regex line', () => {
    // Five words and none a placeholder word, so neither the word rule nor the whole-value rule can catch it.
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
    // "pass_word" has the words pass and word, neither on the list; only the joined value is "password".
    expect(weakSecretReason(['pass', 'word'].join('_'))).toBe('probna vrednost');
    expect(weakSecretReason(['Change', 'Me'].join(''))).toBe('probna vrednost');
  });
});

describe('assertHubProductionConfig: HUB_CENTRAL_ADMIN_TOKEN format', () => {
  const body = (n: number) => randomBytes(64).toString('base64url').slice(0, n);

  // Mutation: delete the ADMIN_SERVICE_TOKEN test (any value then passes except placeholders).
  it.each([
    ['a short value', 'abc123'],
    ['pk_ with 42 characters', `pk_${body(42)}`],
    ['pk_ with 44 characters', `pk_${body(44)}`],
    ['pk_ with a forbidden character', `pk_${body(42)}!`],
    ['no pk_ prefix', body(46)],
  ])('refuses %s, naming the variable and printing no value', (_name, value) => {
    const env = { ...productionEnv(), HUB_CENTRAL_ADMIN_TOKEN: value };
    expect(check(env)).toThrow(/HUB_CENTRAL_ADMIN_TOKEN nije servisni token Admin Panela/);
    expect(messageOf(env)).not.toContain(value);
  });

  // Mutation: delete the weakSecretReason(value.slice(3)) branch (the format alone lets pk_AAAA... through).
  it('refuses a well-formed pk_ token that is one repeated character', () => {
    const value = `pk_${'A'.repeat(43)}`;
    expect(check({ ...productionEnv(), HUB_CENTRAL_ADMIN_TOKEN: value })).toThrow(/HUB_CENTRAL_ADMIN_TOKEN je slab token/);
    expect(messageOf({ ...productionEnv(), HUB_CENTRAL_ADMIN_TOKEN: value })).not.toContain(value);
  });

  it('accepts a random pk_ token and does not apply in staging or development', () => {
    expect(check({ ...productionEnv(), HUB_CENTRAL_ADMIN_TOKEN: adminToken() })).not.toThrow();
    for (const mode of ['staging', 'development']) expect(check({ ...stagingEnv(), HUB_ENV: mode, HUB_CENTRAL_ADMIN_TOKEN: 'abc123' })).not.toThrow();
  });
});

describe('assertHubProductionConfig: local or test database', () => {
  const pw = randomBytes(12).toString('base64url');
  const url = (host: string, db = 'hotel_hub') => `postgres://hotel_hub:${pw}@${host}/${db}`;
  const bad = (reason: string) => new RegExp(`HUB_DATABASE_URL nije za produkciju: ${reason}`);

  it.each([
    ['localhost', url('localhost:5443')],
    ['127.0.0.1', url('127.0.0.1:5443')],
    ['[::1]', url('[::1]:5443')],
    ['0.0.0.0', url('0.0.0.0:5443')],
  ])('refuses %s as the host in production: names the variable and the reason, prints no part of the URL', (_n, value) => {
    const env = { ...productionEnv(), HUB_DATABASE_URL: value };
    expect(check(env)).toThrow(bad('lokalna adresa'));
    const message = messageOf(env);
    for (const part of [pw, value, new URL(value).host]) expect(message).not.toContain(part);
  });

  it.each([
    ['hotel_hub_test', url('db:5443', 'hotel_hub_test')],
    ['a CI prefix', url('db:5443', 'gh123456_2_hotel_hub_1')],
  ])('refuses the test database name %s in production without printing it', (_n, value) => {
    const env = { ...productionEnv(), HUB_DATABASE_URL: value };
    expect(check(env)).toThrow(bad('test baza'));
    expect(messageOf(env)).not.toContain(new URL(value).pathname.slice(1));
  });

  it('accepts the host production really uses (hotel-env.sh), and does not apply in staging and development', () => {
    const script = readFileSync(resolve(__dirname, '../../../infrastructure/nas/hotel-env.sh'), 'utf8');
    const host = /@(hotel-hub-postgres-claude):5432/.exec(script)?.[1];
    expect(host).toBe('hotel-hub-postgres-claude'); // positive control: the pattern found the line
    expect(check({ ...productionEnv(), HUB_DATABASE_URL: url(`${host}:5432`) })).not.toThrow();
    for (const mode of ['staging', 'development']) {
      for (const value of [url('localhost:5443'), url('db:5443', 'hotel_hub_test'), url(`${host}:5432`)]) {
        expect(check({ ...stagingEnv(), HUB_ENV: mode, HUB_DATABASE_URL: value })).not.toThrow();
      }
    }
  });

  // Mutation for each: use url.hostname only (the pre-review code), or delete the empty-host test, or return null from the catch.
  it.each([
    ['?host= overriding a service host', `postgres://hotel_hub:${pw}@db:5443/hotel_hub?host=${['127', '0', '0', '1'].join('.')}`, /lokalna adresa/],
    ['?host= with a socket directory', `postgres://hotel_hub:${pw}@db:5443/hotel_hub?host=/var/run/postgresql`, /lokalna adresa/],
    ['an empty host (PGHOST or local)', 'postgres:///hotel_hub', /bez adrese/],
    ['an empty ?host= over a service host', `postgres://hotel_hub:${pw}@db:5443/hotel_hub?host=`, /bez adrese/],
    ['credentials and no host (unreadable for URL)', `postgres://hotel_hub:${pw}@/hotel_hub`, /nije moguće proveriti adresu baze/],
    ['not a URL at all', 'not a url', /nije moguće proveriti adresu baze/],
    ['hostaddr', `postgres://hotel_hub:${pw}@db:5443/hotel_hub?hostaddr=10.0.0.1`, /menja adresu ili bazu/],
    ['dbname overriding the path', `postgres://hotel_hub:${pw}@db:5443/hotel_hub?dbname=hotel_hub_test`, /menja adresu ili bazu/],
  ])('refuses %s in production, naming the variable, printing nothing of the URL', (_n, value, reason) => {
    const env = { ...productionEnv(), HUB_DATABASE_URL: value };
    expect(check(env)).toThrow(/HUB_DATABASE_URL nije za produkciju/);
    expect(check(env)).toThrow(reason);
    const message = messageOf(env);
    expect(message).not.toContain(pw);
    expect(message).not.toContain(value);
  });

  it('the same shapes pass outside production, and a service host still passes', () => {
    for (const mode of ['staging', 'development']) {
      for (const value of [`postgres://hotel_hub:${pw}@db:5443/hotel_hub?host=/var/run/postgresql`, 'postgres:///hotel_hub', 'not a url']) {
        expect(check({ ...stagingEnv(), HUB_ENV: mode, HUB_DATABASE_URL: value })).not.toThrow();
      }
    }
    expect(check({ ...productionEnv(), HUB_DATABASE_URL: `postgres://hotel_hub:${pw}@hotel-hub-postgres-claude:5432/hotel_hub?sslmode=disable` })).not.toThrow();
  });
});

describe('assertHubProductionConfig: HOTEL_BIND_ADDR', () => {
  it.each(['0.0.0.0', '192.168.1.199', '::', 'localhost'])('refuses %s in production, naming the variable', (value) => {
    expect(check({ ...productionEnv(), HOTEL_BIND_ADDR: value })).toThrow(/HOTEL_BIND_ADDR mora biti 127\.0\.0\.1/);
  });

  it('accepts 127.0.0.1, and unset (no compose overlay)', () => {
    expect(check({ ...productionEnv(), HOTEL_BIND_ADDR: '127.0.0.1' })).not.toThrow();
    expect(check({ ...productionEnv(), HOTEL_BIND_ADDR: undefined })).not.toThrow();
  });

  it('does not apply in staging and development', () => {
    for (const mode of ['staging', 'development']) expect(check({ ...stagingEnv(), HUB_ENV: mode, HOTEL_BIND_ADDR: '0.0.0.0' })).not.toThrow();
  });
});
