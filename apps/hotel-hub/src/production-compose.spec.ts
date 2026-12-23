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

/** `command:` of a service as an argv; flow form `['a', 'b']` or block list; empty when there is none. */
function commandOf(text: string, name: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf(`  ${name}:`);
  if (start < 0) return [];
  const argv: string[] = [];
  let inCommand = false;
  for (const l of lines.slice(start + 1)) {
    if (/^\s*(#|$)/.test(l)) continue;
    if (/^ {0,2}\S/.test(l)) break;
    if (/^ {4}\S/.test(l)) {
      inCommand = l.startsWith('    command:');
      const flow = /^ {4}command:\s*\[(.*)\]\s*$/.exec(l);
      if (flow) return flow[1].split(',').map((s) => s.trim().replace(/^'(.*)'$|^"(.*)"$/, '$1$2'));
      continue;
    }
    const item = /^ {6}- (.*)$/.exec(l);
    if (inCommand && item) argv.push(item[1].trim().replace(/^'(.*)'$|^"(.*)"$/, '$1$2'));
  }
  return argv;
}

/** Port mappings of `services.<name>.ports` and whether the block is tagged `!override`; no YAML parsing. */
function ports(text: string, name: string): { override: boolean; list: string[] } {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf(`  ${name}:`);
  const out = { override: false, list: [] as string[] };
  if (start < 0) return out;
  let inPorts = false;
  for (const l of lines.slice(start + 1)) {
    if (/^\s*(#|$)/.test(l)) continue;
    if (/^ {0,2}\S/.test(l)) break;
    if (/^ {4}\S/.test(l)) {
      inPorts = /^ {4}ports:/.test(l);
      if (inPorts && /!override/.test(l)) out.override = true;
      continue;
    }
    const m = /^ {6}- ['"]?([^'"]+)['"]?\s*$/.exec(l);
    if (inPorts && m) out.list.push(m[1]);
  }
  return out;
}

describe('compose ports reader (positive and negative controls)', () => {
  const fixture = ['services:', '  a:', '    ports: !override', "      - '127.0.0.1:1:1'", '    environment:', '      X: y', '  b:', '    ports:', '      - "2:2"'].join('\n');
  it('reads each service block on its own', () => {
    expect(ports(fixture, 'a')).toEqual({ override: true, list: ['127.0.0.1:1:1'] });
    expect(ports(fixture, 'b')).toEqual({ override: false, list: ['2:2'] });
    expect(ports(fixture, 'nobody').list).toEqual([]);
  });
});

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

  // The NAS has Docker Compose 2.20.1: a second file APPENDS to a ports list (only `!override`/`!reset`, 2.24.4+,
  // would replace it), so the overlay must not name ports; the address comes from one variable in the base file.
  const BIND = '${HOTEL_BIND_ADDR:-0.0.0.0}:';

  it('binds every published port to 127.0.0.1 or to HOTEL_BIND_ADDR; the staging default is the old all-interfaces mapping', () => {
    const published = services(base).flatMap((name) => ports(base, name).list.map((m) => [name, m] as const));
    expect(published.length).toBeGreaterThan(0);
    for (const [name, mapping] of published) expect(`${name}: ${mapping}`).toMatch(/^[a-z-]+: (127\.0\.0\.1:|\$\{HOTEL_BIND_ADDR:-0\.0\.0\.0\}:)/);
    // Positive control: the services public traffic reaches go through the variable, with the container ports they had.
    const viaVariable = (name: string) => ports(base, name).list.map((m) => (m.startsWith(BIND) ? m.slice(BIND.length) : m));
    expect(viaVariable('api')).toEqual(['4200:4200']);
    expect(viaVariable('web')).toEqual(['4201:3000']);
    expect(viaVariable('hub-api')).toEqual(['4210:4210']);
    expect(viaVariable('hub-web')).toEqual(['4211:3000']);
  });

  it('uses no Compose 2.24+ feature (!override, !reset, include) and does not redefine ports', () => {
    for (const text of [overlay, base]) {
      const live = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
      expect(live).not.toMatch(/!override|!reset|^include:/m);
    }
    for (const name of services(overlay)) expect(ports(overlay, name).list).toEqual([]);
  });

  // web and hub-web have no guard: `up --no-deps web` with another address would open them on the LAN. Compose
  // interpolates the whole merged file, so `:?` stops it when the variable is missing; the command covers a wrong value.
  it('web and hub-web require HOTEL_BIND_ADDR and refuse to start unless it is 127.0.0.1, then run the base command', () => {
    for (const name of ['web', 'hub-web']) {
      expect(environment(overlay, name).get('HOTEL_BIND_ADDR')).toMatch(/^\$\{HOTEL_BIND_ADDR:\?[^}]+\}$/);
      const over = commandOf(overlay, name);
      const original = commandOf(base, name);
      expect(original).toEqual(['node', 'node_modules/next/dist/bin/next', 'start', '-p', '3000', '-H', '0.0.0.0']);
      expect(over.slice(0, 2)).toEqual(['sh', '-c']);
      // `$$` is the Compose escape for a literal `$` in the container.
      expect(over[2]).toContain('[ "$$HOTEL_BIND_ADDR" = 127.0.0.1 ] ||');
      expect(over[2]).toMatch(/exec sleep \d+; \}; exec node node_modules/);
      expect(over[2].endsWith(`exec ${original.join(' ')}`)).toBe(true);
    }
  });

  // Next bakes the API address into the rewrites at `next build` (Dockerfile ARG) and hub-web reads HUB_API_URL at run
  // time: both must stay on the Docker network, never localhost or a LAN address, since the overlay does not replace them.
  it('web and hub-web reach their APIs by Docker network name (build default and run time), not localhost or a LAN address', () => {
    const dockerfile = read('Dockerfile');
    expect(/^ARG HOTEL_API_URL=(.+)$/m.exec(dockerfile)?.[1]).toBe('http://hotel-api-claude:4200');
    expect(/^ARG HUB_API_URL=(.+)$/m.exec(dockerfile)?.[1]).toBe('http://hotel-hub-api-claude:4210');
    expect(environment(base, 'web').get('HOTEL_API_URL')).toBe('http://hotel-api-claude:4200');
    expect(environment(base, 'hub-web').get('HUB_API_URL')).toBe('http://hotel-hub-api-claude:4210');
    for (const text of [overlay, dockerfile]) {
      expect(text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l) && /(HOTEL|HUB)_API_URL/.test(l) && /localhost|127\.0\.0\.1|192\.168\./.test(l))).toEqual([]);
    }
  });

  it('stops compose when HOTEL_BIND_ADDR is missing, and hands it to the guards in api and hub-api', () => {
    for (const name of ['api', 'hub-api']) {
      expect(environment(overlay, name).get('HOTEL_BIND_ADDR')).toMatch(/^\$\{HOTEL_BIND_ADDR:\?[^}]+\}$/);
    }
  });

  it('requires the public web origin of both stacks (no empty default)', () => {
    expect(environment(overlay, 'api').get('HOTEL_WEB_ORIGIN')).toMatch(/^\$\{HOTEL_WEB_ORIGIN:\?[^}]+\}$/);
    expect(environment(overlay, 'hub-api').get('HUB_WEB_ORIGIN')).toMatch(/^\$\{HUB_WEB_ORIGIN:\?[^}]+\}$/);
    // Staging file is untouched: it passes the variable with an empty default.
    expect(environment(base, 'api').get('HOTEL_WEB_ORIGIN')).toBe('${HOTEL_WEB_ORIGIN:-}');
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
