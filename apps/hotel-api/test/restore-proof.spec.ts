import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

// infrastructure/nas/restore-proof.sh, run for real with a fake `docker` in front (as backup-db.spec.ts
// does). The fake imitates the container: it answers the snapshot query from two files (the live
// database and the scratch database) and logs every call, so the tests pin WHAT the script asks of
// Docker, not what Postgres does. The restore itself against a real Postgres is only checked on the
// NAS (docs/deploy/backup-restore-proof.md); that is the one thing this spec cannot show.

const run = promisify(execFile);
const SCRIPT = resolve(__dirname, '../../../infrastructure/nas/restore-proof.sh');
const SCRIPT_TEXT = readFileSync(SCRIPT, 'utf8');
const DUMP = '--\n-- PostgreSQL database dump\n--\nCREATE TABLE t (id int);\n--\n-- PostgreSQL database dump complete\n--\n';
const SNAP = 'rows|guest|3\nrows|stay|7\nmig|0001_foundation.sql|aaa\nmig|0002_auth.sql|bbb\n';

describe('infrastructure/nas/restore-proof.sh', () => {
  let dir: string;
  let docker: string;
  const f = (n: string) => join(dir, n);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hotel-restore-proof-'));
    docker = f('docker');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** live / restored: what the snapshot query returns for the live and for the scratch (proof_*) database. */
  function fakeDocker(o: { live?: string; restored?: string; restoreExit?: number } = {}): void {
    const { live = SNAP, restored = SNAP, restoreExit = 0 } = o;
    writeFileSync(f('dump.txt'), DUMP);
    writeFileSync(f('live.txt'), live);
    writeFileSync(f('restored.txt'), restored);
    writeFileSync(
      docker,
      `#!/bin/sh
echo "$*" >> '${f('calls.log')}'
case "$1" in
  ps) echo hotel-postgres-claude ;;
  inspect) echo true ;;
  exec)
    shift
    if [ "$1" = "-i" ]; then shift; fi
    shift; shift; shift
    script="$1"; db="$3"
    case "$script" in
      *pg_dump*) cat '${f('dump.txt')}' ;;
      *psql*)
        sql=$(cat)
        case "$sql" in
          *"CREATE DATABASE"*|*"DROP DATABASE"*) echo "$sql" >> '${f('sql.log')}' ;;
          *information_schema*) case "$db" in proof_*) cat '${f('restored.txt')}' ;; *) cat '${f('live.txt')}' ;; esac ;;
          *) exit ${restoreExit} ;;
        esac ;;
    esac ;;
  *) echo "unexpected docker $*" >&2; exit 99 ;;
esac
`,
    );
    chmodSync(docker, 0o755);
  }

  async function proof(args: string[], dockerPath = docker): Promise<{ code: number; stdout: string; stderr: string }> {
    try {
      const { stdout, stderr } = await run('bash', [SCRIPT, ...args], { env: { PATH: process.env.PATH ?? '', DOCKER: dockerPath } });
      return { code: 0, stdout, stderr };
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string };
      return { code: e.code ?? -1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
    }
  }

  const calls = () => (existsSync(f('calls.log')) ? readFileSync(f('calls.log'), 'utf8') : '');
  const sqlLog = () => (existsSync(f('sql.log')) ? readFileSync(f('sql.log'), 'utf8') : '');
  /** The scratch database names created and dropped; the same single name must appear in both. */
  const created = () => [...sqlLog().matchAll(/CREATE DATABASE "(\w+)"/g)].map((m) => m[1]);
  const dropped = () => [...sqlLog().matchAll(/DROP DATABASE IF EXISTS "(\w+)"/g)].map((m) => m[1]);

  it('--dry-run prints the plan and calls no docker at all (the docker path does not even exist)', async () => {
    // Mutation: drop the `exit 0` of the dry-run block -> the script goes on and fails on /nonexistent/docker.
    const r = await proof(['--db', 'hotel', '--dry-run'], '/nonexistent/docker');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('dry run');
    expect(r.stdout).toMatch(/CREATE DATABASE proof_\d+_\d+_[0-9a-f]{8}/);
    expect(calls()).toBe('');
  });

  it('restores into a scratch proof_ database, compares with the live one, drops only the scratch one and says PASS', async () => {
    fakeDocker();
    const r = await proof(['--db', 'hotel']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('PASS');
    expect(calls()).toContain('label=com.docker.compose.service=postgres');
    expect(calls()).toContain('pg_dump');
    // Mutation: make the script restore into the live database (psql_in "") -> the restore call would carry no proof_ name.
    const [name] = created();
    expect(name).toMatch(/^proof_\d+_\d+_[0-9a-f]{8}$/);
    expect(created()).toHaveLength(1);
    expect(dropped()).toEqual([name]);
    expect(calls()).toMatch(new RegExp(`sh ${name}$`, 'm'));
  });

  it('the hub database is checked in the hub container', async () => {
    fakeDocker();
    const r = await proof(['--db', 'hub']);
    expect(r.code).toBe(0);
    expect(calls()).toContain('label=com.docker.compose.service=hub-postgres');
    expect(calls()).not.toContain('label=com.docker.compose.service=postgres ');
  });

  it('FAIL, and the scratch database is still dropped, when a table has fewer rows after the restore', async () => {
    // Mutation: replace the `diff` check with `true` -> this passes instead of failing.
    fakeDocker({ restored: SNAP.replace('rows|guest|3', 'rows|guest|2') });
    const r = await proof(['--db', 'hotel']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('FAIL');
    expect(dropped()).toEqual(created());
    expect(dropped()).toHaveLength(1);
  });

  it('FAIL when a migration hash differs after the restore', async () => {
    fakeDocker({ restored: SNAP.replace('|bbb', '|ccc') });
    const r = await proof(['--db', 'hotel']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('FAIL');
  });

  it('FAIL, scratch database dropped, when psql stops with an error during the restore', async () => {
    // Mutation: drop `ON_ERROR_STOP` handling (ignore the exit of the restore) -> PASS on a half restore.
    fakeDocker({ restoreExit: 1 });
    const r = await proof(['--db', 'hotel']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('FAIL');
    expect(dropped()).toEqual(created());
    expect(dropped()).toHaveLength(1);
  });

  it('FAIL when the restored database has no tables, even if the live snapshot looks the same', async () => {
    // Both sides are equal here, so only the "has no tables" check can catch it (an empty restore equals an empty source).
    const empty = 'mig|0001_foundation.sql|aaa\n';
    fakeDocker({ live: empty, restored: empty });
    const r = await proof(['--db', 'hotel']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('no tables');
  });

  it('--file: a copy older than the live database passes when its migrations are unchanged in live; no new dump is taken', async () => {
    const live = SNAP + 'mig|0003_x.sql|ddd\n';
    const restored = SNAP.replace('rows|guest|3', 'rows|guest|1');
    fakeDocker({ live, restored });
    writeFileSync(f('copy.sql.gz'), gzipSync(DUMP));
    const r = await proof(['--db', 'hotel', '--file', f('copy.sql.gz')]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('PASS');
    expect(calls()).not.toContain('pg_dump');
    expect(dropped()).toEqual(created());
  });

  it('--file: FAIL when the copy holds a migration with another hash than the live database', async () => {
    // Mutation: compare names only (cut the hash from the mig| lines) -> passes.
    fakeDocker({ restored: SNAP.replace('|aaa', '|zzz') });
    writeFileSync(f('copy.sql.gz'), gzipSync(DUMP));
    const r = await proof(['--db', 'hotel', '--file', f('copy.sql.gz')]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('FAIL');
    expect(dropped()).toEqual(created());
  });

  it('--file: a truncated copy fails before any scratch database is created', async () => {
    fakeDocker();
    writeFileSync(f('copy.sql.gz'), gzipSync('--\n-- PostgreSQL database dump\n--\nCREATE TABLE t (id int);\n'));
    const r = await proof(['--db', 'hotel', '--file', f('copy.sql.gz')]);
    expect(r.code).toBe(1);
    expect(created()).toEqual([]);
  });

  it('--file: a missing file fails without calling docker', async () => {
    fakeDocker();
    const r = await proof(['--db', 'hotel', '--file', f('nope.sql.gz')]);
    expect(r.code).toBe(1);
    expect(calls()).toBe('');
  });

  it('refuses a missing or unknown --db and unknown options (exit 2, no docker)', async () => {
    fakeDocker();
    expect((await proof([])).code).toBe(2);
    expect((await proof(['--db', 'redis'])).code).toBe(2);
    expect((await proof(['--db', 'hotel', '--force'])).code).toBe(2);
    expect(calls()).toBe('');
  });

  describe('static rules of the script text (comments stripped)', () => {
    const code = SCRIPT_TEXT.split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n');

    it('never creates a container: no docker run', () => {
      // Mutation: change one `"$DOCKER" exec` into `"$DOCKER" run` -> this fails.
      expect(code).not.toMatch(/\bdocker\s+run\b/i);
      expect(code).not.toMatch(/"\$DOCKER"\s+run\b/);
      expect(code).toMatch(/"\$DOCKER"\s+exec\b/);
    });

    it('every DROP names only the scratch variable, never the live database or an environment name', () => {
      // Mutation: write `DROP DATABASE IF EXISTS "$POSTGRES_DB"` or any other name -> this fails.
      const drops = code.match(/DROP[^\n]*/g) ?? [];
      expect(drops.length).toBeGreaterThan(0);
      for (const d of drops) expect(d).toMatch(/DROP DATABASE IF EXISTS \\"\$TMPDB\\"/);
      expect(code).not.toMatch(/DROP[^\n]*POSTGRES_DB/);
      expect(code).not.toMatch(/DROP SCHEMA|DROP TABLE|TRUNCATE|DELETE FROM/i);
    });

    it('the scratch name is unique per run and checked against its pattern before use', () => {
      expect(code).toMatch(/TMPDB="proof_\$\(date \+%s\)_\$\$_\$\(od [^)]*urandom/);
      expect(code).toMatch(/\^proof_/);
      expect(code.indexOf('^proof_')).toBeLessThan(code.indexOf('CREATE DATABASE'));
    });

    it('never reads, passes or prints a password', () => {
      expect(code).not.toMatch(/PASSWORD|PGPASSWORD|DATABASE_URL|hotel\.env|--password|\s-W\b/i);
      expect(code).not.toMatch(/\b(echo|printf)\b[^\n]*\$\{?POSTGRES_/);
    });

    it('the live database is never the restore target', () => {
      // The restore is the psql_in with the scratch name; no psql_in call that restores uses an empty name.
      expect(code).toMatch(/psql_in "\$TMPDB" >\/dev\/null 2>/);
      expect(code).not.toMatch(/\|\s*psql_in ""/);
    });
  });
});
