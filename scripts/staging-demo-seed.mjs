// Demo podaci za snimke ekrana na hotelskom stagingu. Čita sesiju iz fajla koji pravi staging-login.mjs.
// Izmišljeni gosti i jedinice. Ne zatvara poslovni dan. Ponovno pokretanje preskače već napravljeno.
// Upotreba: node scripts/staging-demo-seed.mjs [--api http://192.168.1.199:4200] [--session putanja]
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const api = opt('api', 'http://192.168.1.199:4200');
const cookie = readFileSync(opt('session', join(homedir(), 'hotel-staging-session.txt')), 'utf8').trim();

async function call(method, path, body) {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { status: res.status, body: json, text };
}
function ok(res, what, expected = [200, 201]) {
  if (!expected.includes(res.status)) {
    console.error(`FAIL ${what}: HTTP ${res.status} ${res.body?.code ?? ''} ${res.body?.message ?? res.text.slice(0, 200)}`);
    process.exit(1);
  }
  console.log(`OK   ${what}`);
  return res.body;
}
const addDays = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const bd = ok(await call('GET', '/business-day'), 'poslovni dan', [200]);
const today = bd.day;

// Tipovi i jedinice
const types = ok(await call('GET', '/unit-types'), 'tipovi', [200]);
async function type(code, name, capacity) {
  return types.find((t) => t.code === code) ?? ok(await call('POST', '/unit-types', { code, name: { sr: name }, capacity }), `tip ${code}`);
}
const std = await type('DEMO-STD', 'Apartman Standard', 2);
const fam = await type('DEMO-FAM', 'Porodični apartman', 4);
const existing = ok(await call('GET', '/units'), 'jedinice', [200]);
const units = {};
for (const [name, t] of [['A-101', std], ['A-102', std], ['A-103', std], ['B-201', fam], ['B-202', fam]]) {
  units[name] = existing.find((u) => u.name === name) ?? ok(await call('POST', '/units', { name, unitTypeId: t.id }), `jedinica ${name}`);
}

// Cenovnik: samo smeštaj i sa doručkom, 60 dana unapred
const plans = ok(await call('GET', '/rate-plans'), 'cenovnici', [200]);
async function plan(code, name, board, stdPrice, famPrice) {
  const p = plans.find((x) => x.code === code) ?? ok(await call('POST', '/rate-plans', { code, name: { sr: name }, board, discount7Pct: 5, discount30Pct: 10 }), `cenovnik ${code}`);
  for (const [t, price] of [[std, stdPrice], [fam, famPrice]]) {
    ok(await call('PUT', `/rate-plans/${p.id}/days`, { scope: { kind: 'unit_type', id: t.id }, from: addDays(today, -10), to: addDays(today, 60), priceMinor: price }), `cene ${code} ${t.code}`, [200]);
  }
  return p;
}
const ro = await plan('DEMO-RO', 'Samo smeštaj', 'RO', 650_000, 980_000);
const bb = await plan('DEMO-BB', 'Smeštaj sa doručkom', 'BB', 720_000, 1_080_000);

// Rezervacije (izmišljeni gosti). Preskače se ako gost već ima rezervaciju.
const GUESTS = [
  ['Marko', 'Jovanović', 'A-101', 0, 3, ro, 'checkin'],
  ['Ana', 'Petrović', 'A-102', 0, 2, bb, 'checkin'],
  ['Stefan', 'Nikolić', 'B-201', 0, 4, bb, 'checkin'],
  ['Jelena', 'Marković', 'A-103', 0, 2, ro, 'arrival'],
  ['Nikola', 'Đorđević', 'B-202', 2, 7, bb, null],
  ['Milica', 'Stanković', 'A-101', 4, 3, ro, null],
  ['Lukas', 'Weber', 'A-102', 5, 5, bb, null],
  ['Ivana', 'Ilić', 'A-103', 8, 2, ro, null],
  ['Dragan', 'Pavlović', 'B-201', 10, 6, bb, null],
  ['Sara', 'Kovačević', 'A-101', 14, 4, ro, null],
];
const made = [];
for (const [first, last, unit, off, nights, rp, mode] of GUESTS) {
  const found = ok(await call('GET', `/reservations?q=${encodeURIComponent(`${first} ${last}`)}`), `traži ${first} ${last}`, [200]);
  if (found.length) { made.push({ first, last, mode, id: found[0].id }); continue; }
  const arrival = addDays(today, off);
  const body = ok(
    await call('POST', '/reservations', {
      source: 'front_desk',
      holder: { firstName: first, lastName: last, email: `${first}.${last}`.toLowerCase().replace(/[čćđšž]/g, (c) => ({ č: 'c', ć: 'c', đ: 'dj', š: 's', ž: 'z' })[c]) + '@example.com' },
      stays: [{ unitId: units[unit].id, arrival, departure: addDays(arrival, nights), adults: 2, ratePlanId: rp.id }],
    }),
    `rezervacija ${first} ${last} ${unit} ${arrival}`,
    [201],
  );
  made.push({ first, last, mode, id: body.reservationId });
}

// Prijave, zaduženja i uplate
for (const m of made) {
  if (m.mode !== 'checkin') continue;
  const r = ok(await call('GET', `/reservations/${m.id}`), `rezervacija ${m.last}`, [200]);
  const stay = r.stays[0];
  if (stay.status === 'expected') {
    ok(await call('POST', `/stays/${stay.id}/check-in`, { version: r.version }), `prijava ${m.first} ${m.last}`, [200]);
    ok(await call('POST', `/stays/${stay.id}/folio/charges`, { kind: 'service', description: 'Mini bar', amountMinor: 180_000, key: `demo-${stay.id}-minibar` }), `zaduženje ${m.last}`);
    ok(await call('POST', `/stays/${stay.id}/folio/payments`, { method: 'card', amountMinor: 1_000_000, reference: `${m.first} ${m.last}`, key: `demo-${stay.id}-card` }), `uplata ${m.last}`);
  }
}
console.log('Gotovo.');
