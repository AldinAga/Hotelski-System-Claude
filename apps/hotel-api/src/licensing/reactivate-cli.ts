import { parseArgs } from 'node:util';
import { ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import { createPool } from '../db/pool';
import * as schema from '../db/schema';
import type { Db } from '../db/tokens';
import { assertProductionConfig } from '../production-guard';
import { ActivationService, ParentRefusedError } from './activation.service';
import { LicenceService } from './licence.service';
import { LicenceStore } from './licence.store';
import { loadLicensingConfig } from './licensing.config';

// Activation of an installation whose first-run setup is already done, where
// /setup/activate answers 410 (lost or changed HOTEL_SECRET_KEY, a database
// restored without its licence row). Procedure: docs/licenca-pustanje-u-rad.md,
// "Ponovna aktivacija podešene instalacije". Run inside the API container:
//   docker exec -i hotel-api-claude node dist/licensing/reactivate-cli.js --code-stdin
// (--code <kod> is the fallback only: the code then shows in the process list and the shell history.)
// The code is a NEW one: the Admin Panel accepts a code only for a pending
// installation, once. Nothing is deleted here: an existing installation_licence
// row makes the activation 409 already_activated before the centre is called.
// Prints the outcome only, never the code, a key or the centre's response.

const USAGE =
  'usage: reactivate-cli (--code-stdin | --code <aktivacioni kod>)  ' +
  '[izlaz: 0 aktivirano, 1 ništa nije upisano, 2 argumenti, 3 upisano ali stanje nije pročitano]';
const PROCEDURE = 'docs/licenca-pustanje-u-rad.md, „Ponovna aktivacija podešene instalacije"';

export interface ReactivateDeps {
  db: Db;
  env: Record<string, string | undefined>;
  readStdin: () => Promise<string>;
}

export async function reactivateCli(
  argv: string[],
  deps: ReactivateDeps,
  out: (line: string) => void,
  rawErr: (line: string) => void,
): Promise<number> {
  let code = '';
  // Every error line passes through here, so not even a message we did not write can carry the code.
  const err = (line: string) => rawErr(code ? line.split(code).join('[kod]') : line);

  let opts: { code?: string; 'code-stdin'?: boolean };
  try {
    opts = parseArgs({
      args: argv,
      options: { code: { type: 'string' }, 'code-stdin': { type: 'boolean' } },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch {
    // parseArgs names the offending argument, which may be the code itself.
    err(USAGE);
    return 2;
  }
  if ((opts.code !== undefined) === (opts['code-stdin'] === true)) {
    err(USAGE);
    return 2;
  }

  let config: ReturnType<typeof loadLicensingConfig>;
  try {
    // The same checks main.ts runs before boot; their messages name settings, never values.
    assertProductionConfig(deps.env);
    config = loadLicensingConfig(deps.env);
  } catch (e) {
    err((e as Error).message);
    return 1;
  }
  if (!config.secretBox) {
    err('HOTEL_SECRET_KEY nedostaje ili nije ispravan (kanonski base64url od tačno 32 bajta); aktivacija nije pokušana.');
    return 1;
  }

  // Same rule as SetupService.isDone: setup is done once any user left TOTP state 'setup'.
  const done = await deps.db
    .select({ id: schema.appUser.id })
    .from(schema.appUser)
    .where(ne(schema.appUser.totpState, 'setup'))
    .limit(1);
  if (done.length === 0) {
    err('Prvo podešavanje nije završeno; aktivirajte kroz /aktivacija (POST /setup/activate), ne ovom komandom.');
    return 1;
  }

  code = (opts.code ?? (await deps.readStdin())).trim();
  if (!code) {
    err(USAGE);
    return 2;
  }

  const store = new LicenceStore(deps.db);
  try {
    await new ActivationService(deps.db, store, new AuditService(), config).activate(code);
  } catch (e) {
    err(describeError(e));
    return 1;
  }

  // The activation is committed from here on: a failure below must not read as "nothing happened".
  try {
    const licence = new LicenceService(store, config);
    await licence.reload();
    const s = licence.snapshot();
    await licence.idle();
    const record = await store.get();
    out(`aktivirano: instalacija ${record?.installationId ?? '?'}`);
    out(`licenca: ${s.state}${s.validUntil ? `, važi do ${s.validUntil}` : ''}${s.graceUntil ? `, grace do ${s.graceUntil}` : ''}`);
  } catch (e) {
    err(
      `Aktivacija je upisana (red installation_licence postoji, kod je potrošen), ali stanje posle nje nije pročitano ` +
        `(${(e as Error)?.name ?? 'unknown'}). Ne ponavljajte komandu: restartujte hotel-api-claude i proverite GET /licence.`,
    );
    return 3;
  }
  out('Restartujte hotel-api-claude da API učita novu licencu, pa proverite GET /licence.');
  return 0;
}

/** The error as a code and our own text; never the centre's message or response. */
function describeError(e: unknown): string {
  if (e instanceof ParentRefusedError) return `Centralni admin je odbio aktivaciju (${e.code}, HTTP ${e.status}).`;
  if (e instanceof DomainError) {
    if (e.code === 'already_activated') {
      return `already_activated: red installation_licence već postoji, pa centar nije pozvan i kod nije potrošen. Vidi ${PROCEDURE}.`;
    }
    const reason = typeof e.details?.reason === 'string' ? ` (${e.details.reason})` : '';
    return `${e.code}${reason}: ${e.message}`;
  }
  return `neočekivana greška (${(e as Error)?.name ?? 'unknown'})`;
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  let text = '';
  for await (const chunk of stream) text += String(chunk);
  return text;
}

if (require.main === module) {
  const pool = createPool();
  reactivateCli(
    process.argv.slice(2),
    { db: drizzle(pool, { schema }), env: process.env, readStdin: () => readAll(process.stdin) },
    console.log,
    console.error,
  )
    .then((exit) => {
      process.exitCode = exit;
    })
    .catch((e) => {
      // Not the error object: its message or stack is not ours to print.
      console.error(`neočekivana greška (${(e as Error)?.name ?? 'unknown'})`);
      process.exitCode = 1;
    })
    .finally(() => void pool.end());
}
