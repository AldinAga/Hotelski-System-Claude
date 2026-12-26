// Static checks for the hosted stack (H12): one isolated stack per client, nothing public by
// accident, no secret with a default. The compose file is read as text; no Docker on the PC.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'infrastructure', 'hosted');
const read = (f) => readFileSync(join(dir, f), 'utf8');
const compose = read('docker-compose.hosted.yml');
const env = read('hotel-hosted.env.example');
const readme = read('README.md');
// Comments may mention forbidden things (they explain why); only live lines count.
const live = (text) =>
  text
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
const code = live(compose);

test('project name is derived from the client slug and the slug is mandatory', () => {
  assert.match(code, /^name:\s*hotel-\$\{HOTEL_CLIENT_SLUG:\?[^}]+\}\s*$/m);
});

test('every published port binds 127.0.0.1 (the reverse proxy is the only way in)', () => {
  const lines = code.split('\n');
  const entries = [];
  let inPorts = false;
  for (const l of lines) {
    if (/^\s*ports:\s*$/.test(l)) {
      inPorts = true;
      continue;
    }
    if (inPorts) {
      const m = l.match(/^\s*-\s*['"]?([^'"\s]+)['"]?\s*$/);
      if (m) entries.push(m[1]);
      else inPorts = false;
    }
  }
  assert.ok(entries.length >= 2, `expected api and web ports, found ${entries.length}`);
  for (const e of entries) assert.ok(e.startsWith('127.0.0.1:'), `port entry not loopback: ${e}`);
});

test('secrets have no default value and are required', () => {
  const secrets = ['HOTEL_SECRET_KEY', 'HOTEL_ROOT_KEYSET', 'HOTEL_POSTGRES_PASSWORD'];
  for (const s of secrets) {
    const uses = code.split('\n').filter((l) => l.includes('${' + s));
    assert.ok(uses.length >= 1, `${s} is not used`);
    for (const l of uses) {
      assert.ok(l.includes('${' + s + ':?'), `${s} must be required, got: ${l.trim()}`);
      assert.ok(!l.includes('${' + s + ':-'), `${s} must have no default: ${l.trim()}`);
    }
  }
});

test('HOTEL_WEB_ORIGIN is required (the production guard refuses an empty one), in the compose file, env example and README', () => {
  const uses = code.split('\n').filter((l) => l.includes('${HOTEL_WEB_ORIGIN'));
  assert.ok(uses.length >= 1, 'HOTEL_WEB_ORIGIN is not passed to the api');
  for (const l of uses) assert.ok(l.includes('${HOTEL_WEB_ORIGIN:?') && !l.includes('${HOTEL_WEB_ORIGIN:-'), `must be required: ${l.trim()}`);
  assert.match(env, /REQUIRED\.[^\n]*https origin/);
  assert.match(readme, /`HOTEL_WEB_ORIGIN` is required/);
});

test('no dev default anywhere: no *_dev password, and no variable named PASSWORD, SECRET, TOKEN or KEY has a :- default', () => {
  assert.doesNotMatch(code, /hotel_dev|hotel_hub_dev|_dev\b/);
  assert.doesNotMatch(live(env), /_dev\b/);
  for (const l of code.split('\n')) {
    for (const m of l.matchAll(/\$\{([A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|KEY)[A-Z0-9_]*):-/g)) {
      assert.fail(`${m[1]} must not have a default (use :?): ${l.trim()}`);
    }
  }
});

test('isolation: no container_name, no external network, volumes carry the slug, no device agent', () => {
  assert.ok(!/container_name:/.test(code), 'container_name would collide across clients');
  assert.ok(!/external:\s*true/.test(code));
  assert.ok(!/device-agent/.test(code));
  assert.match(code, /name:\s*hotel-\$\{HOTEL_CLIENT_SLUG\}-postgres-data/);
});

test('the crash spool lives on a named volume of the api, so recreating the container keeps it', () => {
  const spool = code.match(/^\s*HOTEL_CRASH_SPOOL_DIR:\s*['"]?([^'"\s]+)['"]?\s*$/m);
  assert.ok(spool, 'api needs HOTEL_CRASH_SPOOL_DIR');
  const dir = spool[1];
  assert.ok(dir.startsWith('/') && !dir.startsWith('/tmp'), `spool dir must be a persistent absolute path, got ${dir}`);
  const mount = code.match(new RegExp('^\\s*-\\s*([A-Za-z0-9_-]+):' + dir.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '\\s*$', 'm'));
  assert.ok(mount, `a named volume must be mounted at ${dir}`);
  // Declared at the end of the file, with the client slug in its name like the database volume.
  assert.match(code, new RegExp('^volumes:[\\s\\S]*^\\s+' + mount[1] + ':\\s*\\n\\s+name:\\s*hotel-\\$\\{HOTEL_CLIENT_SLUG\\}-', 'm'));
});

test('HTTPS only: plain http to the centre is never enabled', () => {
  assert.ok(!/CENTRAL_ADMIN_ALLOW_HTTP/.test(code));
  assert.ok(!/CENTRAL_ADMIN_ALLOW_HTTP\s*=\s*\S/.test(live(env)));
  assert.match(live(env), /^CENTRAL_ADMIN_URL=https:\/\//m);
});

test('the api runs with HOTEL_ENV=production, and a hub service (if one is added) with HUB_ENV=production', () => {
  assert.match(code, /^\s+HOTEL_ENV:\s*['"]?production['"]?\s*$/m);
  assert.ok(!/HOTEL_ENV:\s*\$\{/.test(code), 'HOTEL_ENV must be fixed, not taken from the env file');
  if (/hub/i.test(code.replace(/hotel-api-claude/g, ''))) {
    assert.match(code, /^\s+HUB_ENV:\s*['"]?production['"]?\s*$/m);
  }
});

test('one CENTRAL_ADMIN_URL variable whose default is the production centre the guard accepts', () => {
  const root = readFileSync(join(dir, '..', '..', 'packages', 'hub-protocol', 'src', 'production-root.ts'), 'utf8');
  const prod = root.match(/PRODUCTION_CENTRAL_ADMIN_URL\s*=\s*'([^']+)'/);
  assert.ok(prod, 'PRODUCTION_CENTRAL_ADMIN_URL not found in production-root.ts');
  const uses = code.split('\n').filter((l) => /CENTRAL_ADMIN_URL:/.test(l));
  assert.deepEqual(
    uses.map((l) => l.trim()),
    [`CENTRAL_ADMIN_URL: \${CENTRAL_ADMIN_URL:-${prod[1]}}`],
  );
  assert.match(live(env), new RegExp('^CENTRAL_ADMIN_URL=' + prod[1].replace(/[.]/g, '\\.') + '\\s*$', 'm'));
});

test('the web image keeps its baked api host through a network alias', () => {
  assert.match(code, /aliases:\s*\n\s*-\s*hotel-api-claude/);
});

test('env example lists the per-client secrets empty and the runbook is honest about backups', () => {
  const e = live(env);
  for (const k of ['HOTEL_CLIENT_SLUG', 'HOTEL_IMAGE', 'HOTEL_ROOT_KEYSET', 'HOTEL_SECRET_KEY', 'HOTEL_POSTGRES_PASSWORD']) {
    assert.match(e, new RegExp('^' + k + '=\\s*$', 'm'), `${k} must be present and empty`);
  }
  // A backup job exists now (backup-hosted.sh); the runbook must say how to run it and what it still lacks.
  assert.doesNotMatch(readme, /There is no backup/);
  assert.match(readme, /backup-hosted\.sh <slug>/);
  assert.match(readme, /BACKUP FAILED <slug>/);
  assert.match(readme, /same disk/);
  // The installation in the Centralni admin must be of kind hosted: the exact runbook sentence, not any "hosted".
  assert.match(readme, /an\s+installation with kind `hosted` and copy its activation code/);
});

test('HOTEL_CRASH_REPORTS from the env file reaches the api container, on by default', () => {
  const api = code.slice(code.indexOf('\n  api:'), code.indexOf('\n  web:'));
  assert.ok(api.length > 0, 'api service not found');
  assert.match(api, /^\s+HOTEL_CRASH_REPORTS:\s*\$\{HOTEL_CRASH_REPORTS:-true\}\s*$/m);
  assert.match(live(env), /^HOTEL_CRASH_REPORTS=(true|false)\s*$/m);
});

test('the image user can write the spool volume (no USER without a chown of the spool directory)', () => {
  const dockerfile = readFileSync(join(dir, '..', 'docker', 'Dockerfile'), 'utf8');
  const finalStage = live(dockerfile).split(/^FROM /m).pop();
  const user = finalStage.match(/^USER\s+(\S+)/m);
  if (user && user[1] !== 'root' && user[1] !== '0') {
    // A named volume takes the owner of the image directory: it must exist and belong to that user.
    assert.match(finalStage, new RegExp(`chown[^\\n]*${user[1]}[^\\n]*/var/lib/hotel-spool`));
  }
});
