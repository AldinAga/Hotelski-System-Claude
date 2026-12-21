import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRODUCTION_CENTRAL_ADMIN_URL } from './production-guard';

// Review finding 6: the production compose overlay set HOTEL_ENV for hotel-api only, so a production hub ran
// as staging (HUB_ENV: staging from docker-compose.yml) and skipped every production check.

const COMPOSE = resolve(__dirname, '../../../infrastructure/docker/docker-compose.production.yml');

/** The lines of one service under `services:` (two-space indent), without YAML parsing. */
function service(text: string, name: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && /^ {0,2}\S/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).map((l) => l.trim());
}

describe('docker-compose.production.yml', () => {
  const text = readFileSync(COMPOSE, 'utf8');

  it('runs hub-api as production, against the production Central Admin', () => {
    const hub = service(text, 'hub-api');
    expect(hub).toContain('HUB_ENV: production');
    expect(hub).toContain(`HUB_CENTRAL_ADMIN_URL: ${PRODUCTION_CENTRAL_ADMIN_URL}`);
    expect(hub).not.toContain('HUB_ENV: staging');
    expect(service(text, 'hub-web')).toContain('HUB_ENV: production');
  });

  it('still runs hotel-api as production (positive control: the reader finds a service block)', () => {
    expect(service(text, 'api')).toContain('HOTEL_ENV: production');
  });
});
