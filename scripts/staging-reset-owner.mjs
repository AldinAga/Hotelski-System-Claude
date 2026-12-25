// Reset lozinke i TOTP-a jedinog vlasnika na hotelskom stagingu (NAS 192.168.1.199).
// Pokreće vlasnik, lokalno. Redosled: kopija tabela app_user i user_session na NAS-u, nova nasumična lozinka,
// novi otpauth:// URI (postojeći reset-totp-cli). Opoziva i MCP ključeve vlasnika (ako tabela već postoji). Lozinka i URI idu samo u ovaj terminal: ne u log, repo ni chat.
// Upotreba: node scripts/staging-reset-owner.mjs --email <email vlasnika>
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const at = process.argv.indexOf('--email');
const email = at >= 0 ? process.argv[at + 1] : undefined;
if (!email || !/^[^\s'"\\$`;]+@[^\s'"\\$`;]+$/.test(email)) {
  console.error('Upotreba: node scripts/staging-reset-owner.mjs --email <email>');
  process.exit(2);
}
const ssh = (remote, input) =>
  spawnSync('ssh', ['-i', join(homedir(), '.ssh', 'synology_claude_ci'), '-o', 'BatchMode=yes', 'claude-ci@192.168.1.199', remote], {
    input,
    stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'],
    encoding: 'utf8',
  });
const D = '/usr/local/bin/docker';

// 1. Kopija stanja korisnika (ne ispisuje se ništa osim putanje).
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const file = `/volume1/ci/hotel/backup/app_user-${stamp}.sql`;
let r = ssh(
  `umask 077; ${D} exec hotel-postgres-claude sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -t app_user -t user_session' > ${file} && test -s ${file} && echo "Kopija: ${file}"`,
);
if (r.status !== 0) { console.error('Kopija nije uspela; reset se ne izvršava.'); process.exit(1); }

// 2. Nova lozinka (nasumična, hešira se kodom API-ja, sesije se gase). Skripta ide kroz stdin, e-mail kroz okruženje.
const js = `
const { randomBytes } = require('node:crypto');
const { createPool } = require('/app/apps/hotel-api/dist/db/pool.js');
const { hashPassword, assertPasswordPolicy } = require('/app/apps/hotel-api/dist/auth/password.js');
(async () => {
  const pool = createPool();
  const pw = randomBytes(15).toString('base64url');
  assertPasswordPolicy(pw);
  const h = await hashPassword(pw);
  const c = await pool.connect();
  try {
    // One transaction: the new password, the ended sessions and the revoked keys commit together or not at all.
    await c.query('BEGIN');
    const u = await c.query('UPDATE app_user SET password_hash=$1 WHERE email=$2 RETURNING id', [h, process.env.OWNER_EMAIL]);
    if (u.rowCount !== 1) { await c.query('ROLLBACK'); console.error('Korisnik nije nađen.'); process.exitCode = 1; }
    else {
      await c.query('DELETE FROM user_session WHERE user_id=$1', [u.rows[0].id]);
      // The keys table exists only after migration 0037 is deployed; an older staging has none.
      const t = await c.query("SELECT to_regclass('mcp_api_key') AS t");
      if (t.rows[0].t) await c.query('UPDATE mcp_api_key SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [u.rows[0].id]);
      await c.query('COMMIT');
      console.log('NOVA LOZINKA: ' + pw);
    }
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  finally { c.release(); await pool.end(); }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
`;
r = ssh(`${D} exec -i -e OWNER_EMAIL='${email}' hotel-api-claude node -`, js);
if (r.status !== 0) { console.error('Reset lozinke nije uspeo.'); process.exit(1); }

// 3. Novi TOTP (postojeći CLI; ispisuje otpauth:// URI).
console.log('\nNOVI TOTP (otpauth URI, dodajte ga u aplikaciju za autentifikaciju):');
r = ssh(`${D} exec hotel-api-claude node dist/auth/reset-totp-cli.js --email '${email}'`);
if (r.status !== 0) { console.error('Reset TOTP-a nije uspeo.'); process.exit(1); }
console.log('\nGotovo. Zapišite lozinku i dodajte TOTP, pa pokrenite: node scripts/staging-login.mjs');
