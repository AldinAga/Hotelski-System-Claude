import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRODUCTION_CENTRAL_ADMIN_URL } from './production-guard';

// Review finding 6: the production compose overlay set HOTEL_ENV for hotel-api only, so a production hub ran
// as staging (HUB_ENV: staging from docker-compose.yml) and skipped every production check.
// Review of #18, findings 5 and 6: read key and value under the service's own `environment:` (a line elsewhere
// in the file does not count), check every overlay service exists in the base file, and that the overlay clears
// the staging-only payment values.

const DIR = resolve(__dirname, '../../../infrastructure/docker');
const read = (name: string) => readFileSync(resolve(DIR, name), 'utf8');

/** Top-level service names under `services:` (two-space indent), without YAML parsing. */
function services(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf('services:');
  const names: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s*(#|$)/.test(l)) continue;
    if (/^\S/.test(l)) break;
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) names.push(m[1]);
  }
  return names;
}

/** KEY -> value of `services.<name>.environment` (map form), quotes stripped; empty when there is none. */
function environment(text: string, name: string): Map<string, string> {
  const lines = text.split(/\r?\n/);
  const env = new Map<string, string>();
  const start = lines.indexOf(`  ${name}:`);
  if (start < 0) return env;
  let inEnv = false;
  for (const l of lines.slice(start + 1)) {
    if (/^\s*(#|$)/.test(l)) continue;
    if (/^ {0,2}\S/.test(l)) break; // next service or top-level key
    if (/^ {4}\S/.test(l)) {
      inEnv = l === '    environment:';
      continue;
    }
    const m = /^ {6}([A-Z0-9_]+):\s*(.*?)\s*$/.exec(l);
    if (inEnv && m) env.set(m[1], m[2].replace(/^'(.*)'$|^"(.*)"$/, '$1$2'));
  }
  return env;
}

describe('compose environment reader (positive and negative controls)', () => {
  const fixture = [
    'services:',
    '  hub-api:',
    '    labels:',
    '      HUB_ENV: production',
    '    environment:',
    "      HUB_PAYMENT_PROVIDER: ''",
    '      # HUB_ENV: production',
    '  hub-web:',
    '    environment:',
    '      HUB_ENV: production',
  ].join('\n');

  it('reads only the service own environment block', () => {
    expect(services(fixture)).toEqual(['hub-api', 'hub-web']);
    expect(environment(fixture, 'hub-api').get('HUB_ENV')).toBeUndefined();
    expect(environment(fixture, 'hub-api').get('HUB_PAYMENT_PROVIDER')).toBe('');
    expect(environment(fixture, 'hub-web').get('HUB_ENV')).toBe('production');
    expect(environment(fixture, 'nobody').size).toBe(0);
  });
});

describe('docker-compose.production.yml', () => {
  const overlay = read('docker-compose.production.yml');
  const base = read('docker-compose.yml');

  it('every service it changes exists in docker-compose.yml (an unknown one would have neither image nor build)', () => {
    const names = services(overlay);
    expect(names).toEqual(expect.arrayContaining(['api', 'hub-api', 'hub-web']));
    const known = services(base);
    expect(names.filter((n) => !known.includes(n))).toEqual([]);
  });

  it('runs hub-api as production, against the production Central Admin, with the mock payment provider cleared', () => {
    const hub = environment(overlay, 'hub-api');
    expect(hub.get('HUB_ENV')).toBe('production');
    expect(hub.get('HUB_CENTRAL_ADMIN_URL')).toBe(centralAdminDefault);
    // docker-compose.yml passes these from the env file; a staging env file must not carry them into production.
    expect(hub.get('HUB_PAYMENT_PROVIDER')).toBe('');
    expect(hub.get('HUB_PAYMENT_MOCK_SECRET')).toBe('');
    expect(environment(base, 'hub-api').has('HUB_PAYMENT_PROVIDER')).toBe(true);
    expect(environment(overlay, 'hub-web').get('HUB_ENV')).toBe('production');
  });

  it('requires both database passwords (no dev default) and the base file really carries the dev defaults', () => {
    expect(environment(overlay, 'postgres').get('POSTGRES_PASSWORD')).toMatch(/^\$\{HOTEL_POSTGRES_PASSWORD:\?[^}]+\}$/);
    expect(environment(overlay, 'hub-postgres').get('POSTGRES_PASSWORD')).toMatch(/^\$\{HOTEL_HUB_POSTGRES_PASSWORD:\?[^}]+\}$/);
    // Positive control: the base still has the defaults, so the overlay line above is what removes them.
    expect(environment(base, 'postgres').get('POSTGRES_PASSWORD')).toContain(':-');
    expect(environment(base, 'hub-postgres').get('POSTGRES_PASSWORD')).toContain(':-');
  });

  it('runs hotel-api as production, https only', () => {
    const api = environment(overlay, 'api');
    expect(api.get('HOTEL_ENV')).toBe('production');
    expect(api.get('CENTRAL_ADMIN_URL')).toBe(centralAdminDefault);
    expect(api.get('CENTRAL_ADMIN_ALLOW_HTTP')).toBe('false');
  });
});

// One address for the Central Admin per stack: hosted and the production overlay derive hotel-api's and the
// hub's variable from the same CENTRAL_ADMIN_URL, with the same default the guards accept.
const centralAdminDefault = `\${CENTRAL_ADMIN_URL:-${PRODUCTION_CENTRAL_ADMIN_URL}}`;

describe('Central Admin address in production and hosted files', () => {
  const overlay = read('docker-compose.production.yml');
  const hosted = readFileSync(resolve(DIR, '../hosted/docker-compose.hosted.yml'), 'utf8');
  const hostedEnvExample = readFileSync(resolve(DIR, '../hosted/hotel-hosted.env.example'), 'utf8');
  const liveLines = (text: string) => text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l));

  it('hosted api and the overlay api and hub-api all read CENTRAL_ADMIN_URL with the guard production URL as default', () => {
    expect(environment(hosted, 'api').get('CENTRAL_ADMIN_URL')).toBe(centralAdminDefault);
    expect(environment(overlay, 'api').get('CENTRAL_ADMIN_URL')).toBe(centralAdminDefault);
    expect(environment(overlay, 'hub-api').get('HUB_CENTRAL_ADMIN_URL')).toBe(centralAdminDefault);
  });

  it('no production or hosted file carries a staging address (LAN host or the :4100 API port)', () => {
    for (const text of [overlay, hosted, hostedEnvExample]) {
      expect(liveLines(text).filter((l) => /192\.168\.|:4100\b/.test(l))).toEqual([]);
    }
  });

  it('the staging value of .env.example is not a default of the production overlay', () => {
    const example = readFileSync(resolve(DIR, '../../.env.example'), 'utf8');
    const staging = liveLines(example)
      .map((l) => /^(?:HUB_)?CENTRAL_ADMIN_URL=(.+)$/.exec(l)?.[1]?.trim())
      .filter((v): v is string => !!v);
    expect(staging.length).toBeGreaterThan(0); // positive control: the example does carry a value
    for (const value of staging) {
      expect(value).not.toBe(PRODUCTION_CENTRAL_ADMIN_URL);
      expect(overlay).not.toContain(value);
      expect(hosted).not.toContain(value);
    }
  });
});
