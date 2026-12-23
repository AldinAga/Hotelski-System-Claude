import { randomBytes } from 'node:crypto';
import { generateSigningKeyPair, signKeySet } from '@platform/licensing';
import { PRODUCTION_CENTRAL_ADMIN_URL } from '../production-guard';
import { checkCliEnvironment } from './tenant-cli';

// tenant-cli runs outside main.ts (docker exec), so it checks the environment
// itself: HUB_ENV or --env must say which one, then the same production checks.
const prod = generateSigningKeyPair();
const PINNED = [prod.publicKey];
const PROD_KEYSET = JSON.stringify(
  signKeySet(
    {
      type: 'keyset',
      issued_at: '2026-12-01T00:00:00.000Z',
      keys: [{ key_id: 'prod-1', public_key: prod.publicKey, active_from: '2026-01-01T00:00:00.000Z', active_until: null }],
    },
    { keyId: 'prod-1', privateKeyPem: prod.privateKeyPem },
  ),
);

// Production URL and keys, but no HUB_ENV: the case that must never run unchecked.
const productionKeysNoEnv = (): Record<string, string | undefined> => ({
  HUB_CENTRAL_ADMIN_URL: PRODUCTION_CENTRAL_ADMIN_URL,
  HUB_ROOT_KEYSET: PROD_KEYSET,
  HUB_CENTRAL_ADMIN_TOKEN: `pk_${randomBytes(32).toString('base64url')}`,
  HUB_INTERNAL_TOKEN: randomBytes(32).toString('base64url'),
  HUB_WEB_ORIGIN: 'https://hub.example.com',
});
const ARGS = ['rotate-code', '--slug', 'demo'];

describe('checkCliEnvironment (tenant-cli)', () => {
  it('refuses production keys and URL without --env and without HUB_ENV', () => {
    expect(() => checkCliEnvironment(ARGS, productionKeysNoEnv(), PINNED)).toThrow(/HUB_ENV nije postavljen/);
    expect(() => checkCliEnvironment(ARGS, {}, PINNED)).toThrow(/HUB_ENV nije postavljen/);
  });

  it('runs with an explicit --env production (anywhere in the arguments) and strips it', () => {
    expect(checkCliEnvironment(['--env', 'production', ...ARGS], productionKeysNoEnv(), PINNED)).toEqual(ARGS);
    expect(checkCliEnvironment([...ARGS, '--env', 'production'], productionKeysNoEnv(), PINNED)).toEqual(ARGS);
    expect(checkCliEnvironment(ARGS, { ...productionKeysNoEnv(), HUB_ENV: 'production' }, PINNED)).toEqual(ARGS);
  });

  it('applies the production checks of main.ts under --env production', () => {
    const staging = { ...productionKeysNoEnv(), HUB_CENTRAL_ADMIN_URL: 'http://192.168.1.199:4100' };
    expect(() => checkCliEnvironment(['--env', 'production', ...ARGS], staging, PINNED)).toThrow(
      /Produkcioni start hotel-hub-a odbijen[\s\S]*HUB_CENTRAL_ADMIN_URL pokazuje na http:\/\/192\.168\.1\.199:4100/,
    );
    expect(() => checkCliEnvironment(['--env', 'production', ...ARGS], productionKeysNoEnv(), [])).toThrow(/PRODUCTION_ROOT_PUBLIC_KEYS/);
    expect(() =>
      checkCliEnvironment(['--env', 'production', ...ARGS], { ...productionKeysNoEnv(), HUB_PAYMENT_PROVIDER: 'mock' }, PINNED),
    ).toThrow(/HUB_PAYMENT_PROVIDER="mock" nije dozvoljen/);
  });

  it('lets staging and development through, from HUB_ENV (the container) or --env', () => {
    const staging = { HUB_CENTRAL_ADMIN_URL: 'http://192.168.1.199:4100' };
    expect(checkCliEnvironment(ARGS, { ...staging, HUB_ENV: 'staging' }, PINNED)).toEqual(ARGS);
    expect(checkCliEnvironment(['--env', 'staging', ...ARGS], staging, PINNED)).toEqual(ARGS);
    expect(checkCliEnvironment([...ARGS, '--env', 'development'], {}, PINNED)).toEqual(ARGS);
  });

  it('refuses --env that differs from HUB_ENV, an empty --env and an unknown value', () => {
    expect(() => checkCliEnvironment(['--env', 'staging', ...ARGS], { ...productionKeysNoEnv(), HUB_ENV: 'production' }, PINNED)).toThrow(
      /--env staging i HUB_ENV=production se razlikuju/,
    );
    expect(() => checkCliEnvironment([...ARGS, '--env'], {}, PINNED)).toThrow(/--env traži vrednost/);
    expect(() => checkCliEnvironment(['--env', '--slug', 'demo'], {}, PINNED)).toThrow(/--env traži vrednost/);
    expect(() => checkCliEnvironment(['--env', 'prod', ...ARGS], {}, PINNED)).toThrow(/HUB_ENV ima nepoznatu vrednost "prod"/);
  });
});
