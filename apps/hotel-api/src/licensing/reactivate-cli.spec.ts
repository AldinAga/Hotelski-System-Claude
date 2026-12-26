import { randomBytes } from 'node:crypto';
import { seedUser } from '../../test/auth-helpers';
import { createTestDb, type TestDb } from '../../test/db';
import { startFakeCentralAdmin, type FakeCentralAdmin } from '../../test/fake-central-admin';
import { LicenceService } from './licence.service';
import { reactivateCli } from './reactivate-cli';

// Every mutation note below is written, not mutation-verified (no test run on this machine).
describe('reactivate CLI (activation of an installation whose setup is done)', () => {
  let t: TestDb;
  let fake: FakeCentralAdmin;
  let env: Record<string, string | undefined>;
  let out: string[];
  let err: string[];
  let printed: string[];
  let spies: jest.SpyInstance[];
  let readStdin: jest.Mock<Promise<string>, []>;

  const run = (argv: string[], e: Record<string, string | undefined> = env) =>
    reactivateCli(
      argv,
      { db: t.db, env: e, readStdin },
      (l) => out.push(l),
      (l) => err.push(l),
    );
  const activations = () => fake.requests.filter((r) => r.path === '/v1/installations/activate');
  // Everything that left the process: our lines plus whatever Nest's Logger wrote to stdout or stderr.
  const everything = () => [...out, ...err, ...printed].join('\n');

  beforeAll(async () => {
    t = await createTestDb();
    fake = await startFakeCentralAdmin();
  });
  beforeEach(async () => {
    await t.truncate();
    fake.requests.length = 0;
    out = [];
    err = [];
    printed = [];
    readStdin = jest.fn<Promise<string>, []>();
    env = {
      HOTEL_ENV: 'staging',
      CENTRAL_ADMIN_URL: fake.url,
      CENTRAL_ADMIN_ALLOW_HTTP: 'true',
      HOTEL_ROOT_KEYSET: JSON.stringify(fake.rootKeySet),
      HOTEL_SECRET_KEY: randomBytes(32).toString('base64url'),
    };
    const capture = (chunk: unknown) => {
      printed.push(String(chunk));
      return true;
    };
    spies = [
      jest.spyOn(process.stdout, 'write').mockImplementation(capture),
      jest.spyOn(process.stderr, 'write').mockImplementation(capture),
    ];
  });
  afterEach(() => spies.forEach((s) => s.mockRestore()));
  afterAll(async () => {
    await fake.close();
    await t.close();
  });

  // Mutation: drop the activate() call (or call it twice) and the request count or the stored row fails;
  // print the code or the envelope in the success lines and the leak check fails.
  it('activates once with the code from stdin and prints only the outcome', async () => {
    await seedUser(t, 'owner');
    const code = fake.issueCode();
    readStdin.mockResolvedValue(`  ${code}\n`);

    expect(await run(['--code-stdin'])).toBe(0);

    expect(activations()).toHaveLength(1);
    expect(JSON.parse(activations()[0].body).code).toBe(code);
    const { rows } = await t.pool.query<{ installation_id: string }>('SELECT installation_id FROM installation_licence');
    expect(rows).toHaveLength(1);
    expect(out).toEqual([
      `aktivirano: instalacija ${rows[0].installation_id}`,
      expect.stringMatching(/^licenca: VALID, važi do \d{4}-\d{2}-\d{2}T.*, grace do \d{4}-/),
      expect.stringContaining('GET /licence'),
    ]);
    expect(err).toEqual([]);
    expect(everything()).not.toContain(code);
    expect(everything()).not.toContain(env.HOTEL_SECRET_KEY);
  });

  // Mutation: read the code from stdin even when --code is given, or ignore --code, and this fails.
  it('takes the code from --code without reading stdin', async () => {
    await seedUser(t, 'owner');
    const code = fake.issueCode();

    expect(await run(['--code', code])).toBe(0);

    expect(readStdin).not.toHaveBeenCalled();
    expect(activations()).toHaveLength(1);
    expect(everything()).not.toContain(code);
  });

  // Mutation: remove the setup-done query (or flip ne to eq) and the centre gets a request here.
  it('refuses an installation whose first-run setup is not finished', async () => {
    expect(await run(['--code-stdin'])).toBe(1);
    await seedUser(t, 'owner', { totpState: 'setup' });
    expect(await run(['--code-stdin'])).toBe(1);

    expect(err).toHaveLength(2);
    expect(err.every((l) => l.includes('/setup/activate'))).toBe(true);
    expect(readStdin).not.toHaveBeenCalled();
    expect(activations()).toHaveLength(0);
  });

  // Mutation: remove the secretBox check; the service would still refuse (503 licensing_not_configured),
  // but only after reading the code, so readStdin and the message tell the two apart.
  it('refuses a missing or malformed HOTEL_SECRET_KEY before asking for the code', async () => {
    await seedUser(t, 'owner');
    expect(await run(['--code-stdin'], { ...env, HOTEL_SECRET_KEY: undefined })).toBe(1);
    expect(await run(['--code-stdin'], { ...env, HOTEL_SECRET_KEY: 'too-short' })).toBe(1);
    // 32 bytes, but not canonical base64url (padding).
    expect(await run(['--code-stdin'], { ...env, HOTEL_SECRET_KEY: `${randomBytes(32).toString('base64')}` })).toBe(1);

    expect(err).toHaveLength(3);
    expect(err.every((l) => l.startsWith('HOTEL_SECRET_KEY nedostaje ili nije ispravan') && l.includes('nije pokušana'))).toBe(true);
    expect(readStdin).not.toHaveBeenCalled();
    expect(activations()).toHaveLength(0);
  });

  // Mutation: remove assertProductionConfig and both runs reach the centre (the fake accepts any code shape).
  it('runs the production guard of main.ts first', async () => {
    await seedUser(t, 'owner');
    expect(await run(['--code', fake.issueCode()], { ...env, HOTEL_ENV: undefined })).toBe(1);
    expect(await run(['--code', fake.issueCode()], { ...env, HOTEL_ENV: 'production' })).toBe(1);

    expect(err[0]).toContain('HOTEL_ENV nije postavljen');
    expect(err[1]).toContain('Produkcioni start odbijen');
    expect(err[1]).toContain('CENTRAL_ADMIN_URL');
    expect(activations()).toHaveLength(0);
  });

  // Mutation: print parseArgs' own message (it names the argument) or accept positionals, and this fails.
  it('answers an unknown option, a stray argument, both or neither source with usage and exit 2', async () => {
    await seedUser(t, 'owner');
    const code = 'QXZV-LEAK-7781-WJKP';
    expect(await run(['--kod', code])).toBe(2);
    expect(await run([code])).toBe(2);
    expect(await run(['--code', code, '--code-stdin'])).toBe(2);
    expect(await run([])).toBe(2);
    readStdin.mockResolvedValue(' \n');
    expect(await run(['--code-stdin'])).toBe(2);

    expect(err).toHaveLength(5);
    expect(err.every((l) => l.startsWith('usage: reactivate-cli'))).toBe(true);
    expect(everything()).not.toContain(code);
    expect(activations()).toHaveLength(0);
  });

  // Mutation: drop the parent code from the message and the activation_code_unknown check fails. The [kod]
  // redaction in the CLI is defence only: no path tested here produces text with the code, so removing it survives.
  it('reports a refusal by the centre by its code only', async () => {
    await seedUser(t, 'owner');
    const code = 'QXZV-LEAK-7781-WJKP';

    expect(await run(['--code', code])).toBe(1);

    expect(activations()).toHaveLength(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain('activation_code_unknown');
    expect(err[0]).toContain('HTTP 404');
    expect(out).toEqual([]);
    expect(everything()).not.toContain(code);
  });

  // Mutation: move the post-activation reads out of their try (or return 1 there) and the failure reads as
  // "nothing written": the exit code is no longer 3 and the message no longer says the row exists.
  it('exits 3 and says the activation is stored when reading the state afterwards fails', async () => {
    await seedUser(t, 'owner');
    const code = fake.issueCode();
    const reload = jest.spyOn(LicenceService.prototype, 'reload').mockRejectedValue(new Error(`boom ${code}`));
    try {
      expect(await run(['--code', code])).toBe(3);
    } finally {
      reload.mockRestore();
    }

    expect(activations()).toHaveLength(1);
    expect((await t.pool.query('SELECT 1 FROM installation_licence')).rows).toHaveLength(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain('Aktivacija je upisana');
    expect(err[0]).toContain('GET /licence');
    expect(everything()).not.toContain(code);
  });

  // Mutation: delete the existing row in the CLI (or catch already_activated and retry) and the second
  // code reaches the centre, so the request count becomes 2; the old row must stay as it was.
  it('leaves an existing licence row alone and does not spend the new code', async () => {
    await seedUser(t, 'owner');
    expect(await run(['--code', fake.issueCode()])).toBe(0);
    const before = (await t.pool.query('SELECT installation_id, private_seed_enc FROM installation_licence')).rows;
    const second = fake.issueCode();
    out = [];

    expect(await run(['--code', second])).toBe(1);

    expect(activations()).toHaveLength(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain('already_activated');
    expect(err[0]).toContain('Ponovna aktivacija podešene instalacije');
    expect(out).toEqual([]);
    expect((await t.pool.query('SELECT installation_id, private_seed_enc FROM installation_licence')).rows).toEqual(before);
    expect(everything()).not.toContain(second);
  });
});
