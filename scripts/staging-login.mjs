// Prijava vlasnika na staging i čuvanje samo kolačića sesije u fajl van repoa.
// Lozinka i TOTP se kucaju u terminalu (bez eha), ne ispisuju se i ne čuvaju.
// Upotreba: node scripts/staging-login.mjs [--api http://192.168.1.199:4200] [--out putanja]
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const api = opt('api', 'http://192.168.1.199:4200');
const out = opt('out', join(homedir(), 'hotel-staging-session.txt'));

function ask(question, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    }
    rl.question(question, (a) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(a.trim());
    });
  });
}

const email = await ask('Email vlasnika: ', false);
const password = await ask('Lozinka: ', true);
const totp = (await ask('TOTP kod (6 cifara): ', true)).replace(/\s+/g, '');

const res = await fetch(`${api}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password, totp }),
  signal: AbortSignal.timeout(30_000),
});
if (res.status !== 200) {
  const b = await res.json().catch(() => ({}));
  console.error(`Prijava nije uspela: HTTP ${res.status} ${b.code ?? ''}`);
  process.exit(1);
}
const session = res.headers.getSetCookie().find((c) => c.startsWith('hotel_session='));
if (!session) { console.error('Nema kolačića sesije.'); process.exit(1); }
writeFileSync(out, session.split(';')[0], { mode: 0o600 });
console.log(`Prijavljeni ste. Sesija je sačuvana u ${out}. Javite Claude-u da je gotovo.`);
