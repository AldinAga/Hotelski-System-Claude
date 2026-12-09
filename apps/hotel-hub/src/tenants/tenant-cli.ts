import { drizzle } from 'drizzle-orm/node-postgres';
import { createPool } from '../db/pool';
import { TenantsService } from './tenants.service';

// The hub owner's tool (plan R4), run in the hub container:
//   node dist/tenants/tenant-cli.js create --client-id <uuid> --slug <slug>
//   node dist/tenants/tenant-cli.js rotate-code --slug <slug>
//   node dist/tenants/tenant-cli.js revoke-installation --slug <slug>
// The code is printed once; the hub keeps only its sha256 (valid 24 h).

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
  const pool = createPool();
  runTenantCli(process.argv.slice(2), new TenantsService(drizzle(pool)), (line) => console.log(line))
    .catch((err: Error) => {
      console.error(`tenant-cli failed: ${err.message}`);
      return 1;
    })
    .then(async (code) => {
      await pool.end();
      process.exit(code);
    });
}
