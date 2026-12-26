import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

// infrastructure/nas/deploy.sh run for real, with fake `gh` (a green CI run) and `ssh` (records each NAS command,
// drains its input, answers nothing) first on PATH. git is the real one: the script resolves HEAD and archives it.
// Pins the order of the deploy steps and how POST_GRACE_WAIT and the post-grace check end the run.

const ROOT = resolve(__dirname, '../../..');
const SCRIPT = join(ROOT, 'infrastructure/nas/deploy.sh');

describe('infrastructure/nas/deploy.sh (fake gh and ssh)', () => {
  let dir: string;
  let log: string;
  let ghLog: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'deploy-sh-'));
    log = join(dir, 'ssh.log');
    ghLog = join(dir, 'gh.log');
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh
echo "$*" >> '${ghLog}'
case "$*" in *--jq*) echo https://github.test/run/1 ;; *) echo '[{"status":"completed","conclusion":"success"}]' ;; esac
`,
    );
    writeFileSync(
      join(dir, 'ssh'),
      `#!/bin/sh
for a; do last="$a"; done
printf '%s\\n' "$last" | tr '\\n' ' ' >> '${log}'
echo >> '${log}'
cat > /dev/null
case "$last" in *hub-health.sh*) exit "\${HUB_EXIT:-0}" ;; esac
exit 0
`,
    );
    chmodSync(join(dir, 'gh'), 0o755);
    chmodSync(join(dir, 'ssh'), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function deploy(env: Record<string, string>, args: string[] = []): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((done) => {
      // Only what the script needs: an outside POST_GRACE_WAIT must not leak in.
      const child = spawn('bash', [SCRIPT, ...args], {
        cwd: ROOT,
        env: { PATH: `${dir}${delimiter}${process.env.PATH ?? ''}`, HOME: dir, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('close', (code) => done({ code, stdout, stderr }));
    });
  }

  const commands = () => readFileSync(log, 'utf8').split('\n').filter((l) => l.trim() !== '');

  it('runs the steps in order and ends with the post-grace check of the deployed copy (240 s when unset)', async () => {
    const r = await deploy({});
    expect(r.stderr).not.toMatch(/No green CI run/);
    expect(r.code).toBe(0);
    const cmds = commands();
    const at = (needle: string) => {
      const i = cmds.findIndex((c) => c.includes(needle));
      expect([needle, i]).not.toEqual([needle, -1]);
      return i;
    };
    const order = [
      at('rm -rf /volume1/ci/hotel/deploy'),
      at('tar -x -C /volume1/ci/hotel/deploy'),
      at('/volume1/ci/hotel/deploy/infrastructure/nas/hotel-env.sh'),
      at('/usr/local/bin/docker buildx build'),
      at("config --hash='postgres,hub-postgres,redis'"),
      at('/volume1/ci/hotel/deploy/infrastructure/nas/backup-db.sh'),
      at('tag hotel-claude:'),
      at('up -d --no-recreate --wait postgres hub-postgres redis'),
      at('up -d --no-deps --remove-orphans --wait api web hub-api hub-web'),
      at('bash /volume1/ci/hotel/deploy/infrastructure/nas/hub-health.sh 240'),
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[order.length - 1]).toBe(cmds.length - 1);
  }, 120_000);

  it('fails the deploy when the post-grace check fails, after everything else ran', async () => {
    const r = await deploy({ HUB_EXIT: '1' });
    expect(r.code).toBe(1);
    expect(commands().slice(-1)[0]).toContain('hub-health.sh 240');
  }, 120_000);

  it.each(['', 'abc', '60'])('refuses POST_GRACE_WAIT=%j before GitHub or the NAS is asked', async (value) => {
    const r = await deploy({ POST_GRACE_WAIT: value });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/POST_GRACE_WAIT/);
    // Neither fake was called: gh logs every call, ssh every NAS command.
    expect(existsSync(ghLog)).toBe(false);
    expect(existsSync(log)).toBe(false);
  });

  // The CI runner is self-hosted on the NAS: a deploy.sh that reached the real ssh or gh (an absolute path,
  // `command ssh`, `env gh`, `\ssh`) would bypass the fakes on PATH and act for real. docker and curl run only on the
  // NAS, inside the commands handed to ssh, so the fake ssh covers them; their absolute paths there are expected.
  const BYPASS = /(^|[\s;|&(`"'$])(\/[\w.-]+)+\/(ssh|scp|gh)\b|\bcommand\s+(-\w+\s+)*(ssh|scp|gh)\b|\benv\s+(\w+=\S*\s+)*(ssh|scp|gh)\b|\\(ssh|scp|gh)\b/;
  const liveLines = (text: string) => text.split('\n').filter((l) => !/^\s*#/.test(l));

  it('deploy.sh calls ssh and gh only by name, so the fakes on PATH catch every call', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    expect(liveLines(text).filter((l) => BYPASS.test(l))).toEqual([]);
    // The rule itself catches each way around the fakes (and not the key path ~/.ssh/...).
    for (const bad of ['/usr/bin/ssh -i "$KEY" "$NAS"', 'command ssh -i "$KEY"', 'command -p gh run list', 'env LC_ALL=C gh run list', '\\ssh "$NAS"', 'x="$(/bin/gh run list)"']) {
      expect([bad, BYPASS.test(bad)]).toEqual([bad, true]);
    }
    expect(BYPASS.test('KEY="$HOME/.ssh/deploy_key"')).toBe(false);
    expect(BYPASS.test('nas() { ssh -i "$KEY" -o BatchMode=yes "$NAS" "$@"; }')).toBe(false);
  });

  it('--skip-web starts api, hub-api and hub-web without web, and the post-grace check still runs', async () => {
    const r = await deploy({}, ['--skip-web']);
    expect(r.code).toBe(0);
    const cmds = commands();
    expect(cmds.some((c) => c.includes('up -d --no-deps --remove-orphans --wait api hub-api hub-web'))).toBe(true);
    // web as a service of its own: \bweb\b would also match hub-web.
    expect(cmds.some((c) => /--wait .*\sweb(\s|$)/.test(c))).toBe(false);
    // Mutation check: with `api web hub-api hub-web` in the up line this matcher is true, so the test fails.
    expect(/--wait .*\sweb(\s|$)/.test('up -d --no-deps --remove-orphans --wait api web hub-api hub-web ')).toBe(true);
    expect(/--wait .*\sweb(\s|$)/.test('up -d --no-deps --remove-orphans --wait api hub-api hub-web ')).toBe(false);
    expect(cmds.slice(-1)[0]).toContain('hub-health.sh 240');
    expect(r.stdout).toMatch(/web NOT redeployed/);
  }, 120_000);

  it('--skip-web with --dry-run only checks GitHub and names the skipped web', async () => {
    const r = await deploy({}, ['--skip-web', '--dry-run']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/up api hub-api hub-web \(web skipped\)/);
    expect(existsSync(log)).toBe(false);
  });

  it('an unknown option is refused (exit 2) before GitHub or the NAS is asked', async () => {
    const r = await deploy({}, ['--skip-wbe']);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/unknown option: --skip-wbe/);
    expect(existsSync(ghLog)).toBe(false);
    expect(existsSync(log)).toBe(false);
  });

  it.each([['--skip-web'], ['--dry-run']])('an option after <ref> (%s) is refused (exit 2), not ignored', async (opt) => {
    const r = await deploy({}, ['master', opt]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/unexpected argument/);
    expect(existsSync(ghLog)).toBe(false);
    expect(existsSync(log)).toBe(false);
  });

  it('--help prints the usage and touches nothing', async () => {
    const r = await deploy({}, ['--help']);
    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/usage: deploy\.sh/);
    expect(existsSync(ghLog)).toBe(false);
  });

  it('POST_GRACE_WAIT=0 is passed on, so the check reports itself skipped', async () => {
    const r = await deploy({ POST_GRACE_WAIT: '0' });
    expect(r.code).toBe(0);
    expect(commands().slice(-1)[0]).toContain('hub-health.sh 0');
  }, 120_000);
});
