import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

// infrastructure/nas/hub-health.sh (deploy.sh step 10) with a fake docker, curl and sleep: the script runs for real.

const run = promisify(execFile);
const SCRIPT = resolve(__dirname, '../../../infrastructure/nas/hub-health.sh');

describe('infrastructure/nas/hub-health.sh', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hub-health-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** `docker inspect` gives the start time (a second one after the first call when restarted); curl prints body and code. */
  function fakes(opts: { body?: string; code?: string; restarted?: boolean }): Record<string, string> {
    const { body = '{"status":"ok"}', code = '200', restarted = false } = opts;
    const docker = join(dir, 'docker');
    const curl = join(dir, 'curl');
    const calls = join(dir, 'inspect-calls');
    writeFileSync(
      docker,
      `#!/bin/sh
[ "$1" = inspect ] || { echo "unexpected docker $*" >&2; exit 99; }
echo x >> '${calls}'
if [ ${restarted ? 1 : 0} = 1 ] && [ "$(wc -l < '${calls}')" -gt 1 ]; then echo 2026-12-22T10:04:00Z; else echo 2026-12-22T10:00:00Z; fi
`,
    );
    writeFileSync(curl, `#!/bin/sh\nprintf '%s\\n%s' '${body}' '${code}'\n`);
    chmodSync(docker, 0o755);
    chmodSync(curl, 0o755);
    return { DOCKER: docker, CURL: curl, SLEEP: 'true' };
  }

  async function check(args: string[], env: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
    try {
      const { stdout, stderr } = await run('bash', [SCRIPT, ...args], { env: { PATH: process.env.PATH ?? '', ...env } });
      return { code: 0, stdout, stderr };
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string };
      return { code: e.code ?? -1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
    }
  }

  it.each(['', 'abc', '4m', '-5', '24O', '60', '179'])('refuses POST_GRACE_WAIT=%j instead of skipping the check', async (value) => {
    const r = await check(['--validate', value]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/POST_GRACE_WAIT/);
    expect((await check([value], fakes({}))).code).toBe(2);
  });

  it.each(['0', '180', '240', '0240'])('accepts POST_GRACE_WAIT=%j', async (value) => {
    expect((await check(['--validate', value])).code).toBe(0);
  });

  it('0 skips the check without asking docker or curl', async () => {
    const r = await check(['0'], { DOCKER: '/nonexistent', CURL: '/nonexistent' });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/skipped/);
  });

  it('passes only on 200 with exactly {"status":"ok"}', async () => {
    const r = await check(['240'], fakes({}));
    expect(r.code).toBe(0);
  });

  it.each([
    ['a refused credential inside a new grace', '{"status":"ok","adminPanel":{"credential":"refused","httpStatus":401,"code":"invalid_token"}}', '200'],
    ['a licence warning', '{"status":"ok","adminPanel":{"reachable":false,"message":"x"}}', '200'],
    ['503', '{"status":"unavailable","reason":"licence_never_verified"}', '503'],
    ['no answer', '', '000'],
  ])('fails on %s and prints what it saw', async (_name, body, code) => {
    const r = await check(['240'], fakes({ body, code }));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`HTTP ${code}`);
  });

  it('fails when hub-api restarted during the wait, even with {"status":"ok"}', async () => {
    const r = await check(['240'], fakes({ restarted: true }));
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/restarted during the wait/);
  });

  it('deploy.sh validates POST_GRACE_WAIT before the NAS is touched and runs the check after the containers start', () => {
    const deploy = readFileSync(resolve(__dirname, '../../../infrastructure/nas/deploy.sh'), 'utf8');
    const at = (needle: string) => {
      const i = deploy.indexOf(needle);
      expect(i).toBeGreaterThan(-1);
      return i;
    };
    expect(at('hub-health.sh" --validate "$POST_GRACE_WAIT"')).toBeLessThan(at('git archive --format=tar'));
    expect(at('infrastructure/nas/hub-health.sh $POST_GRACE_WAIT')).toBeGreaterThan(at('up -d --no-deps --remove-orphans --wait api web'));
  });
});
