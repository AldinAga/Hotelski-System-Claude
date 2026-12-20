import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';

// Runs the built dist/main.js (CI builds before it tests) with a refused
// HUB_ENV and checks that the process stays alive answering 503 instead of
// exiting, which under `restart: unless-stopped` would be a crash loop. Same
// pattern as apps/hotel-api/test/boot.e2e-spec.ts. The guard runs before Nest,
// so no database is reached.
const MAIN = resolve(__dirname, '../dist/main.js');

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function waitForStatus(url: string, child: ChildProcess, timeoutMs: number): Promise<number> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`hotel-hub exited (code ${child.exitCode}, signal ${child.signalCode})`);
    }
    try {
      return (await fetch(url)).status;
    } catch {
      await sleep(250);
    }
  }
  throw new Error(`no answer from ${url} within ${timeoutMs} ms`);
}

describe('hotel-hub start-up guard (HUB_ENV)', () => {
  let child: ChildProcess | null = null;
  let output = '';

  beforeAll(() => {
    if (!existsSync(MAIN)) throw new Error(`${MAIN} is missing; build hotel-hub first`);
  });

  afterEach(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((done) => child!.once('exit', done));
      child.kill('SIGKILL');
      await exited;
    }
    child = null;
    output = '';
  });

  async function start(env: Record<string, string | undefined>): Promise<string> {
    const port = await freePort();
    child = spawn(process.execPath, [MAIN], {
      cwd: resolve(__dirname, '..'),
      // Only the variables of each case: whatever the runner holds (HUB_ENV included) is overridden.
      env: {
        ...process.env,
        HUB_ENV: undefined,
        HUB_CENTRAL_ADMIN_URL: undefined,
        HUB_ROOT_KEYSET: undefined,
        HUB_DATABASE_URL: 'postgres://hotel_hub:x@127.0.0.1:1/hotel_hub',
        ...env,
        HOTEL_HUB_API_PORT: String(port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout!.on('data', (b: Buffer) => (output += b.toString()));
    child.stderr!.on('data', (b: Buffer) => (output += b.toString()));
    return `http://127.0.0.1:${port}`;
  }

  async function expectDegraded(base: string, secret: string): Promise<void> {
    expect(await waitForStatus(`${base}/health`, child!, 45_000)).toBe(503);
    await sleep(1_000);
    expect(child!.exitCode).toBeNull();
    expect(child!.signalCode).toBeNull();
    expect(output).toContain('hotel-hub did not start');
    expect(output).not.toContain(secret);
  }

  it('without HUB_ENV: refused before Nest starts (no silent staging), /health 503', async () => {
    const token = randomBytes(24).toString('base64url');
    const base = await start({ HUB_CENTRAL_ADMIN_URL: 'http://192.168.1.199:4100', HUB_CENTRAL_ADMIN_TOKEN: token });
    await expectDegraded(base, token);
    expect(output).toContain('HUB_ENV nije postavljen; start hotel-hub-a je odbijen');
  }, 60_000);

  it('HUB_ENV=production with the staging Admin Panel URL: refused, /health 503, no secret in the log', async () => {
    const token = randomBytes(24).toString('base64url');
    const base = await start({
      HUB_ENV: 'production',
      HUB_CENTRAL_ADMIN_URL: 'http://192.168.1.199:4100',
      HUB_CENTRAL_ADMIN_TOKEN: token,
      HUB_INTERNAL_TOKEN: randomBytes(32).toString('base64url'),
    });
    await expectDegraded(base, token);
    expect(output).toContain('Produkcioni start hotel-hub-a odbijen');
    expect(output).toContain('HUB_CENTRAL_ADMIN_URL pokazuje na http://192.168.1.199:4100');
  }, 60_000);
});
