import { drizzle } from 'drizzle-orm/node-postgres';
import { createPool } from '../db/pool';
import { assertHubProductionConfig, PRODUCTION_ROOT_PUBLIC_KEYS } from '../production-guard';
import { TenantsService } from './tenants.service';

// The hub owner's tool (plan R4), run in the hub container:
//   node dist/tenants/tenant-cli.js create --client-id <uuid> --slug <slug>
//   node dist/tenants/tenant-cli.js rotate-code --slug <slug>
//   node dist/tenants/tenant-cli.js revoke-installation --slug <slug>
// The code is printed once; the hub keeps only its sha256 (valid 24 h).
// The environment comes from HUB_ENV (set by compose in the container) or
// `--env <production|staging|development>`; neither, or the two differing,
// refuses to run. Then the same checks as main.ts (docs/produkcija-hub.md).

/**
 * Takes `--env <mode>` out of `args`, checks the environment exactly as main.ts
 * does and returns the remaining arguments. Throws (Serbian message, no secret)
 * when the environment is missing, conflicting or not production-ready.
 */
export function checkCliEnvironment(
  args: string[],
  env: Record<string, string | undefined>,
  productionRootKeys: readonly string[] = PRODUCTION_ROOT_PUBLIC_KEYS,
): string[] {
  const i = args.indexOf('--env');
  const rest = i >= 0 ? [...args.slice(0, i), ...args.slice(i + 2)] : args;
  let mode = env.HUB_ENV?.trim() ?? '';
  if (i >= 0) {
    const flag = args[i + 1]?.trim() ?? '';
    if (flag === '' || flag.startsWith('--')) throw new Error('--env traži vrednost: production, staging ili development');
    if (mode !== '' && mode !== flag) {
      throw new Error(`--env ${flag} i HUB_ENV=${mode} se razlikuju; tenant-cli je odbijen. Uskladite ih ili izostavite --env`);
    }
    mode = flag;
  }
  assertHubProductionConfig({ ...env, HUB_ENV: mode }, productionRootKeys);
  return rest;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const USAGE = 'usage: tenant-cli create --client-id <uuid> --slug <slug> | rotate-code --slug <slug> | revoke-installation --slug <slug>';

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Runs one command; returns the process exit code. Exported for the pairing e2e spec. */
export async function runTenantCli(args: string[], tenants: TenantsService, print: (line: string) => void): Promise<number> {
  const [command, ...rest] = args;
  const slug = option(rest, '--slug');
  if (!slug || !SLUG.test(slug)) {
    print(USAGE);
    return 2;
  }
  if (command === 'create') {
    const clientId = option(rest, '--client-id');
    if (!clientId || !UUID.test(clientId)) {
      print(USAGE);
      return 2;
    }
    const { code } = await tenants.create(clientId.toLowerCase(), slug);
    print(`Tenant ${slug} created. One-time pairing code (valid 24 h, shown once): ${code}`);
    return 0;
  }
  if (command === 'rotate-code') {
    const code = await tenants.rotateCode(slug);
    if (code === null) {
      print(`No tenant ${slug}.`);
      return 1;
    }
    print(`New one-time pairing code for ${slug} (valid 24 h, shown once; the old code no longer works): ${code}`);
    return 0;
  }
  if (command === 'revoke-installation') {
    const revoked = await tenants.revokeInstallation(slug);
    print(revoked === 0 ? `${slug} has no live installation.` : `${slug}: installation credential revoked.`);
    return 0;
  }
  print(USAGE);
  return 2;
}

if (require.main === module) {
  let args: string[];
  try {
    args = checkCliEnvironment(process.argv.slice(2), process.env);
  } catch (err) {
    // Before the pool: a refused environment touches no database.
    console.error(`tenant-cli failed: ${(err as Error).message}`);
    process.exit(2);
  }
  const pool = createPool();
  runTenantCli(args, new TenantsService(drizzle(pool)), (line) => console.log(line))
    .catch((err: Error) => {
      console.error(`tenant-cli failed: ${err.message}`);
      return 1;
    })
    .then(async (code) => {
      await pool.end();
      process.exit(code);
    });
}
