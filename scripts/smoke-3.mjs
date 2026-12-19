#!/usr/bin/env node
// Phase 3 smoke test (hub and online bookings), resumable. Run only by the owner.
//
//   HOTEL_SMOKE_PASSWORD=... node scripts/smoke-3.mjs --api http://192.168.1.199:4200 \
//     --hub http://192.168.1.199:4210 --hub-web http://192.168.1.199:4211 \
//     --email <owner email> (--totp <6 digits> | --totp-file ~/owner-totp.txt) \
//     --guest-email <address the owner reads> [--pair-code <code from tenant-cli>]
//
// Steps: health of hotel-api and hub -> owner signs in -> licence (hotel.core,
// hotel.folio, hotel.booking_engine, hotel.website, hotel.guest_portal,
// hotel.card_payments) -> pairing with the hub (only while not paired; the code
// comes from `tenant-cli create`) -> unit type and plan SMOKE (from smoke-1a/1b),
// prices 30 days from business day + 40 -> SMOKE as the online plan -> online
// settings (public key) -> site publish and the site on hotel-hub-web ->
// availability on the public API -> a request from the public API (guest
// "Smoke Test 3") -> confirm at the front desk -> IPS QR -> card link (mock) ->
// portal link -> the hub has every message -> what the guest did (card paid,
// online check-in received).
//
// The guest side is done by hand: the card link and the portal link go only to
// --guest-email (the tokens are never shown to this script). Open both mails, pay
// on the mock page and send the online check-in, then run the script again:
// the last two steps then say OK instead of WAIT.
//
// UPOZORENJE: skripta upisuje PRAVE podatke instalacije i huba: uparivanje (jednom,
// kod se troši), cene plana SMOKE, plan SMOKE kao online plan, javni ključ, objavljenu
// verziju sajta (onakvog kakav je u uređivaču), zahtev i potvrđenu rezervaciju gosta
// "Smoke Test 3" (jedinica tipa SMOKE, dolazak poslovni dan + 45), link za karticu i
// link portala sa mejlovima na --guest-email. Ništa od toga skripta ne briše; rezervacija
// se otkazuje ručno u recepciji. Ponovno pokretanje istog dana nastavlja od stanja na
// serveru i šalje zahtev sa istim ključem, pa nastaje jedan zahtev.
//
// Works only while Turnstile is off on hotel-api (sign-in) and on the hub (the
// request carries no token), and only with HUB_PAYMENT_PROVIDER=mock on the hub.
// The password comes only from HOTEL_SMOKE_PASSWORD; the TOTP secret, the
// pairing code and the hub credential are never printed.
//
// Prints "OK <step>[: detail]", "SKIP <step>: <why>" or "WAIT <step>: <what the
// owner still has to do>"; the first failure prints "FAIL <step>: ..." and exits 1.
//
// @author Ald1n <https://ald1n.com>
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

const HELP = `Upotreba:
  HOTEL_SMOKE_PASSWORD=<lozinka> node scripts/smoke-3.mjs --api <hotel-api> --hub <hub API> --hub-web <hotel-hub-web> \\
    --email <vlasnik> (--totp <6 cifara> | --totp-file <fajl sa otpauth:// adresom>) --guest-email <adresa> [--pair-code <kod>]

  --api          adresa hotel-api (npr. http://192.168.1.199:4200)
  --hub          adresa hub API-ja (npr. http://192.168.1.199:4210)
  --hub-web      adresa hotel-hub-web (npr. http://192.168.1.199:4211)
  --email        e-adresa vlasnika
  --totp         šestocifreni kod iz aplikacije za autentifikaciju
  --totp-file    fajl sa otpauth:// adresom; kod se računa iz nje, adresa se ne ispisuje
  --guest-email  adresa gosta "Smoke Test 3": na nju stižu potvrda, link za karticu i link portala
  --pair-code    jednokratni kod iz "tenant-cli create" (samo dok instalacija nije uparena)
  lozinka        samo iz promenljive HOTEL_SMOKE_PASSWORD (najmanje 10 znakova)
  --help         ovaj tekst

Skripta upisuje prave podatke (vidi zaglavlje fajla) i ništa ne briše.
`;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}

const strip = (v) => (v ?? '').replace(/\/+$/, '');
const api = strip(arg('api'));
const hub = strip(arg('hub'));
const hubWeb = strip(arg('hub-web'));
const email = arg('email');
const guestEmail = arg('guest-email');
const pairCode = arg('pair-code');
const password = process.env.HOTEL_SMOKE_PASSWORD;
const totpGiven = arg('totp');
const totpFile = arg('totp-file');

function usage(problem) {
  console.error(`FAIL arguments: ${problem}`);
  console.error(HELP);
  process.exit(1);
}
if (!api || !hub || !hubWeb) usage('--api, --hub i --hub-web su obavezni');
if (!email) usage('--email je obavezan (vlasnik objekta)');
if (!guestEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) usage('--guest-email je obavezan i mora biti ispravna e-adresa');
if (!password || password.length < 10) usage('HOTEL_SMOKE_PASSWORD (najmanje 10 znakova) je obavezan');

// ---- TOTP (RFC 6238, SHA-1, 6 digits, 30 s), the same code as smoke-1a and smoke-1b.
function base32Decode(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of text.replace(/=+$/, '').toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) throw new Error('secret is not base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totpAt(secret, date) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(date.getTime() / 1000 / 30)));
  const mac = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function signInCode() {
  if (totpGiven) return totpGiven.replace(/\s+/g, '');
  if (!totpFile) throw new StepFailure('dajte --totp <kod> ili --totp-file <fajl>');
  let text;
  try {
    text = readFileSync(totpFile, 'utf8');
  } catch (err) {
    throw new StepFailure(`--totp-file se ne može pročitati (${err.code ?? err.name})`);
  }
  let secret = null;
  try {
    secret = new URL(text.trim()).searchParams.get('secret');
  } catch {
    secret = null;
  }
  check(secret && /^[A-Z2-7]+=*$/i.test(secret), '--totp-file ne sadrži otpauth:// adresu sa tajnom');
  return totpAt(secret.toUpperCase(), new Date());
}

function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---- HTTP: `call` goes to hotel-api with the session, `fetchAt` anywhere without it.
let cookie = '';
async function fetchAt(url, method = 'GET', body, headers = {}) {
  const res = await fetch(url, {
    method,
    redirect: 'error',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, body: json, text, headers: res.headers };
}
const call = (method, path, body) => fetchAt(`${api}${path}`, method, body, cookie ? { cookie } : {});

class StepFailure extends Error {}
class StepSkipped extends Error {}
class StepWaiting extends Error {}

function expectStatus(res, expected) {
  const ok = Array.isArray(expected) ? expected : [expected];
  if (!ok.includes(res.status)) {
    const why = res.body?.code ? `${res.body.code}: ${res.body.message ?? ''}${res.body.details?.field ? ` (polje ${res.body.details.field})` : ''}` : res.text.slice(0, 300);
    throw new StepFailure(`HTTP ${res.status} (očekivano ${ok.join(' ili ')}) ${why}`);
  }
  return res.body;
}

function check(condition, message) {
  if (!condition) throw new StepFailure(message);
}

let detail = '';
/** Steps that wait for the guest (WAIT lines). */
let waiting = 0;
const note = (text) => {
  detail = text;
};

async function step(name, fn) {
  detail = '';
  try {
    const result = await fn();
    console.log(`OK   ${name}${detail ? `: ${detail}` : ''}`);
    return result;
  } catch (err) {
    if (err instanceof StepSkipped) {
      console.log(`SKIP ${name}: ${err.message}`);
      return undefined;
    }
    if (err instanceof StepWaiting) {
      waiting += 1;
      console.log(`WAIT ${name}: ${err.message}`);
      return undefined;
    }
    const why = err instanceof StepFailure ? err.message : `${err.name}: ${err.message}${err.cause ? ` (${err.cause.message ?? err.cause})` : ''}`;
    console.log(`FAIL ${name}: ${why}`);
    process.exit(1);
  }
}

/** Polls `probe` every 2 s until it returns a truthy value or `seconds` pass. */
async function until(seconds, probe) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

const GUEST = { firstName: 'Smoke', lastName: 'Test 3' };
const MODULES = ['hotel.core', 'hotel.folio', 'hotel.booking_engine', 'hotel.website', 'hotel.guest_portal', 'hotel.card_payments'];

/** Refused messages (nack) stay counted in the outbox; set after sign-in so an old nack does not fail every run. */
let failedBefore = 0;

/** The hub got every message the installation queued (no pending, no new refusal). */
async function hubCaughtUp(what) {
  const s = await until(90, async () => {
    const st = expectStatus(await call('GET', '/hub/status'), 200);
    return st.connected && st.pending === 0 ? st : null;
  });
  const st = s ?? expectStatus(await call('GET', '/hub/status'), 200);
  check(st.connected, `hub nije povezan (${st.lastError ?? 'bez greške'}) posle 90 s: ${what}`);
  check(st.pending === 0, `${st.pending} poruka čeka hub posle 90 s: ${what}`);
  check(st.failed <= failedBefore, `hub je odbio ${st.failed - failedBefore} novih poruka (nack); pogledajte log huba`);
  return st;
}

// ---- The run
await step('health', async () => {
  check(expectStatus(await call('GET', '/health'), 200)?.status === 'ok', 'hotel-api health nije ok');
  expectStatus(await fetchAt(`${hub}/health`), 200);
});

await step('sign-in', async () => {
  const res = await call('POST', '/auth/login', { email, password, totp: signInCode() });
  if (res.status === 403 && res.body?.code === 'captcha_failed') throw new StepFailure('Turnstile je uključen na hotel-api; smoke radi samo bez TURNSTILE_* ključeva');
  expectStatus(res, 200);
  const session = res.headers.getSetCookie().find((c) => c.startsWith('hotel_session='));
  check(session, 'nema kolačića hotel_session');
  cookie = session.split(';')[0];
  const me = expectStatus(await call('GET', '/auth/me'), 200);
  check(me?.role === 'owner', `prijavljen kao ${me?.role}; uparivanje traži vlasnika`);
});

await step('licence', async () => {
  const lic = expectStatus(await call('GET', '/licence'), 200);
  check(lic?.state === 'VALID' || lic?.state === 'GRACE', `licenca je ${lic?.state}; smoke traži VALID ili GRACE`);
  const missing = MODULES.filter((m) => !lic.modules.includes(m));
  check(missing.length === 0, `licenca nema module ${missing.join(', ')} (docs/contracts/admin-panel.md, faza 3)`);
  note(`${lic.state}, ${MODULES.length} modula faze 3`);
});

const slug = await step('pairing', async () => {
  let st = expectStatus(await call('GET', '/hub/status'), 200);
  if (!st.paired) {
    check(pairCode, 'instalacija nije uparena: dajte --pair-code (tenant-cli create na hubu)');
    expectStatus(await call('POST', '/hub/pair', { hubUrl: hub, code: pairCode }), [200, 201]);
    st = expectStatus(await call('GET', '/hub/status'), 200);
    note(`upareno, tenant ${st.tenantSlug}`);
  } else {
    note(`već upareno, tenant ${st.tenantSlug}${pairCode ? ' (--pair-code nije upotrebljen)' : ''}`);
  }
  check(st.tenantSlug, 'status nema tenantSlug');
  failedBefore = st.failed;
  return st.tenantSlug;
});

const B = await step('business day', async () => {
  const view = expectStatus(await call('GET', '/business-day'), 200);
  check(typeof view?.day === 'string', 'nema poslovnog dana');
  note(view.day);
  return view.day;
});
const ARRIVAL = addDays(B, 45);
const DEPARTURE = addDays(B, 46);

const unitTypeId = await step('unit type SMOKE', async () => {
  const type = expectStatus(await call('GET', '/unit-types'), 200).find((t) => t.code === 'SMOKE');
  check(type?.active, 'nema aktivnog tipa SMOKE; prvo pokrenite smoke-1a (ili smoke-1b)');
  const units = expectStatus(await call('GET', '/units'), 200).filter((u) => u.unitTypeId === type.id && u.active);
  check(units.length > 0, 'tip SMOKE nema aktivnu jedinicu');
  return type.id;
});

const ratePlanId = await step('rate plan SMOKE', async () => {
  const plan = expectStatus(await call('GET', '/rate-plans'), 200).find((p) => p.code === 'SMOKE');
  check(plan?.active, 'nema aktivnog plana SMOKE; prvo pokrenite smoke-1a (ili smoke-1b)');
  const set = expectStatus(
    await call('PUT', `/rate-plans/${plan.id}/days`, { scope: { kind: 'unit_type', id: unitTypeId }, from: addDays(B, 40), to: addDays(B, 70), priceMinor: 500_000 }),
    200,
  );
  check(set?.days === 30, `cene za ${set?.days} dana, očekivano 30`);
  note(`${addDays(B, 40)} do ${addDays(B, 70)}, 5.000,00 RSD po noći`);
  return plan.id;
});

await step('online plan', async () => {
  const set = expectStatus(await call('PUT', '/hub/online-plan', { ratePlanId }), 200);
  check(set?.ratePlanId === ratePlanId, 'online plan nije SMOKE');
});

const publicKey = await step('online settings', async () => {
  let s = expectStatus(await call('GET', '/settings/online'), 200);
  if (!s.publicKey) {
    const { guaranteeOptions, requestReplyHours, requestExpireHours, allowedOrigins } = s;
    s = expectStatus(await call('PUT', '/settings/online', { guaranteeOptions, requestReplyHours, requestExpireHours, allowedOrigins }), 200);
  }
  check(s.publicKey, 'nema javnog ključa');
  await hubCaughtUp('podešavanja i ARI');
  return s.publicKey;
});

await step('site publish', async () => {
  const res = await call('POST', '/site/publish', { key: `smoke3-publish-${B}` });
  if (res.status === 422) throw new StepFailure(`sajt nije spreman za objavu (${res.body?.details?.field ?? res.body?.code}); popunite ga u recepciji na /sajt`);
  const { version } = expectStatus(res, 200);
  await hubCaughtUp('objava sajta');
  const url = `${hubWeb}/_t/${slug}`;
  const page = await until(60, async () => {
    const r = await fetchAt(url);
    return r.status === 200 ? r : null;
  });
  check(page, `${url} ne odgovara 200 posle 60 s`);
  check(!page.text.includes('privremeno nedostupan'), 'sajt prikazuje „privremeno nedostupan": licenca huba nema hotel.website');
  note(`verzija ${version}, ${url}`);
});

await step('availability (public API)', async () => {
  const url = `${hub}/v1/public/${publicKey}/availability?arrival=${ARRIVAL}&departure=${DEPARTURE}&adults=1&children=0`;
  const found = await until(60, async () => {
    const r = await fetchAt(url);
    if (r.status !== 200) throw new StepFailure(`pretraga: HTTP ${r.status} ${r.body?.code ?? r.text.slice(0, 200)}`);
    return r.body.results.find((x) => x.unitTypeId === unitTypeId && x.reason === null);
  });
  check(found, `tip SMOKE nije slobodan na hubu za ${ARRIVAL} posle 60 s (ARI)`);
  note(`${ARRIVAL}, okvirno ${found.totalMinor} para`);
});

/** This smoke's request at the front desk, if it arrived. */
async function smokeRequest() {
  const list = expectStatus(await call('GET', '/booking-requests'), 200);
  return list.requests.find((r) => r.guest.lastName === GUEST.lastName && r.arrival === ARRIVAL) ?? null;
}

await step('request (public API)', async () => {
  if (await smokeRequest()) {
    note('zahtev je već stigao u recepciju');
    return;
  }
  const res = await fetchAt(`${hub}/v1/public/${publicKey}/requests`, 'POST', {
    key: `smoke3-${ARRIVAL}`,
    source: 'api',
    guest: { ...GUEST, email: guestEmail },
    unitTypeId,
    arrival: ARRIVAL,
    departure: DEPARTURE,
    adults: 1,
    children: 0,
    language: 'sr',
  });
  if (res.status === 403 && res.body?.code === 'captcha_failed') throw new StepFailure('Turnstile je uključen na hubu; smoke radi samo bez HUB_TURNSTILE_* ključeva');
  const made = expectStatus(res, [200, 202]);
  const arrived = await until(90, smokeRequest);
  check(arrived, `zahtev ${made.requestId} nije stigao u recepciju posle 90 s`);
  note(`zahtev ${made.requestId}`);
});

const reservationId = await step('confirm', async () => {
  const r = await smokeRequest();
  check(r, 'zahtev nije u recepciji');
  if (r.status === 'confirmed') {
    note(`već potvrđen, ${r.reservationNumber}`);
    return r.reservationId;
  }
  check(r.status === 'new', `zahtev je ${r.status}; za novi pokušaj otkažite stari ručno ili sačekajte sledeći dan`);
  const list = expectStatus(await call('GET', '/booking-requests'), 200);
  const done = expectStatus(await call('POST', `/booking-requests/${r.id}/confirm`, { key: `smoke3-confirm-${r.id}`, guarantee: list.guaranteeOptions[0] }), 200);
  check(done.status === 'confirmed' && done.reservationId, `posle potvrde status ${done.status}`);
  note(`${done.reservationNumber}${done.priceDiffers ? ' (cena se razlikuje od okvirne)' : ''}`);
  return done.reservationId;
});

await step('IPS QR', async () => {
  const qr = expectStatus(await call('GET', `/reservations/${reservationId}/ips-qr`), 200);
  check(qr.payload.startsWith('K:PR|V:01|C:1|R:'), 'IPS niz ne počinje sa K:PR|V:01|C:1|R:');
  note(`${qr.amountMinor} para, poziv na broj ${qr.reference}`);
});

await step('card link (mock)', async () => {
  const links = expectStatus(await call('GET', `/reservations/${reservationId}/card-links`), 200);
  if (links.some((l) => l.status === 'pending' || l.status === 'paid')) {
    note('link već postoji');
    return;
  }
  const link = expectStatus(await call('POST', `/reservations/${reservationId}/card-link`, { key: `smoke3-card-${reservationId}`, expiresInHours: 48 }), [200, 201]);
  note(`${link.amountMinor} para, važi do ${link.expiresAt}, mejl na --guest-email`);
});

await step('portal link', async () => {
  const view = expectStatus(await call('GET', `/reservations/${reservationId}/online-checkin`), 200);
  if (view.link) {
    note('link već postoji');
    return;
  }
  const link = expectStatus(await call('POST', `/reservations/${reservationId}/portal-link`, { key: `smoke3-portal-${reservationId}` }), 200);
  check(link.mailed, 'nosilac rezervacije nema e-adresu, link nije poslat');
  note(`važi do ${link.expiresAt}, mejl na --guest-email`);
});

await step('hub has every message', () => hubCaughtUp('link za karticu i portal'));

await step('guest paid by card', async () => {
  const links = expectStatus(await call('GET', `/reservations/${reservationId}/card-links`), 200);
  const paid = links.find((l) => l.status === 'paid');
  if (!paid) throw new StepWaiting('otvorite mejl na --guest-email, platite na probnoj stranici (/placanje/...), pa pokrenite skriptu ponovo');
  check(paid.paymentId && paid.problem === null, `plaćeno, ali ${paid.problem ?? 'bez uplate na foliju'}`);
  note(`${paid.amountMinor} para na foliju (card_link)`);
});

await step('online check-in received', async () => {
  const view = expectStatus(await call('GET', `/reservations/${reservationId}/online-checkin`), 200);
  if (!view.checkin) throw new StepWaiting('otvorite link portala iz mejla, pošaljite online prijavu, pa pokrenite skriptu ponovo');
  note(`${view.checkin.guests.length} gost(a), primljeno ${view.checkin.receivedAt}${view.checkin.appliedAt ? ', preneto u goste' : ''}`);
});

console.log(
  `${waiting > 0 ? `Čeka gosta (${waiting} WAIT): uradite korake iz mejla i pokrenite skriptu ponovo.` : 'Gotovo.'} Ostaje kao pravi podaci: uparivanje sa hubom (tenant ${slug}), plan SMOKE kao online plan, objavljen sajt, ` +
    `potvrđena rezervacija gosta "${GUEST.firstName} ${GUEST.lastName}" za ${ARRIVAL} (otkazuje se ručno u recepciji), ` +
    'link za karticu i link portala.',
);
