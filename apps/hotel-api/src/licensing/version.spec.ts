import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { APP_VERSION } from './licence.service';

// The heartbeat reports one version for the whole product (H6): the API's
// package.json is the source, the web package must carry the same value.

const SEMVER = /^\d+\.\d+\.\d+$/;
const apps = resolve(__dirname, '../../..');
const versionOf = (app: string): unknown =>
  (JSON.parse(readFileSync(resolve(apps, app, 'package.json'), 'utf8')) as { version?: unknown }).version;

describe('product version', () => {
  it('hotel-api and hotel-web carry the same x.y.z version, and it is not 0.0.0', () => {
    const api = versionOf('hotel-api');
    const web = versionOf('hotel-web');
    expect(api).toMatch(SEMVER);
    expect(web).toBe(api);
    expect(api).not.toBe('0.0.0');
  });

  it('the version the API reports is the one in its package.json', () => {
    expect(APP_VERSION).toBe(versionOf('hotel-api'));
  });
});
