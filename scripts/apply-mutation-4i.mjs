#!/usr/bin/env node
// Mutacije za fazu 4i (iCal uvoz). Svaka mutacija je tekstualna zamena tacnog stringa koji mora da postoji
// tacno jednom u fajlu; inace skripta staje sa greskom i nista ne upisuje. Tabela mutacija, test koji mora
// da padne i procena su u docs/reports/2026-12-23-ical-mutacije.md.
//
//   node scripts/apply-mutation-4i.mjs M7        primeni mutaciju (P1 je priprema za M-B*, vidi izvestaj)
//   node scripts/apply-mutation-4i.mjs --list    spisak id-jeva i opisa
//   node scripts/apply-mutation-4i.mjs --files M7  fajlovi koje mutacija menja (za `git checkout -- <fajl>`)
//   node scripts/apply-mutation-4i.mjs --check   proverava da svaka zamena nalazi string tacno jednom na cistom stablu
//
// Povratak posle mutacije: git checkout -- <fajlovi iz --files>.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const API = 'apps/hotel-api/';
const SF = `${API}src/ical/safe-fetch.ts`;
const REL = `${API}src/ical/ical-release.ts`;
const CONST = `${API}src/ical/ical.constants.ts`;
const FEEDS = `${API}src/ical/ical-feeds.service.ts`;
const SCHED = `${API}src/ical/ical-sync.scheduler.ts`;
const FCTL = `${API}src/ical/ical-feeds.controller.ts`;
const CCTL = `${API}src/ical/ical-conflicts.controller.ts`;
const VCTL = `${API}src/ical/ical-convert.controller.ts`;
const SAFE = `${API}src/licensing/safe-mode.ts`;
const FE_TEST = `${API}test/ical-feeds.e2e-spec.ts`;

const e = (file, find, replace) => ({ file, find, replace });
const roles = (file, head, from, to) => [e(file, `${head}\n  @Roles(${from})`, `${head}\n  @Roles(${to})`)];

const STAFF3 = "'owner', 'manager', 'receptionist'";
const STAFF2 = "'owner', 'manager'";

// id -> [opis, [zamene]]
const MUTATIONS = {
  // (a) SSRF: safe-fetch.ts
  M1: ['SSRF: 10.0.0.0/8 uklonjen iz liste', [e(SF, "['10.0.0.0', 8],", '// M1')]],
  M2: ['SSRF: 127.0.0.0/8 (loopback) uklonjen', [e(SF, "['127.0.0.0', 8],", '// M2')]],
  M3: ['SSRF: 169.254.0.0/16 (link-local, metadata) uklonjen', [e(SF, "['169.254.0.0', 16],", '// M3')]],
  M4: ['SSRF: 192.168.0.0/16 (LAN) uklonjen', [e(SF, "['192.168.0.0', 16],", '// M4')]],
  M5: ['SSRF: 6to4 (2002::/16) grana isključena', [e(SF, 'if (b[0] === 0x20 && b[1] === 0x02) return', 'if ((0 as number) === 1 &&b[0] === 0x20 && b[1] === 0x02) return')]],
  M6: ['SSRF: NAT64 64:ff9b::/96 grana isključena', [e(SF, 'if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff', 'if ((0 as number) === 1 &&b[0] === 0 && b[1] === 0x64 && b[2] === 0xff')]],
  M7: ['SSRF: lokalni NAT64 64:ff9b:1::/48 uklonjen', [e(SF, "['64:ff9b:1::', 48],", '// M7')]],
  M8: ['SSRF: IPv4-mapped (::ffff:0:0/96) grana isključena', [e(SF, 'if (zeros(0, 10) && b[10] === 0xff && b[11] === 0xff) return', 'if ((0 as number) === 1 &&zeros(0, 10) && b[10] === 0xff && b[11] === 0xff) return')]],
  M9: ['SSRF: provera IP literala u checkIcalUrlShape isključena', [e(SF, 'if (isIP(host) !== 0 && !isPublicAddress(host)) return', 'if ((0 as number) === 1 &&isIP(host) !== 0 && !isPublicAddress(host)) return')]],
  M10: ['SSRF: provera adresa razrešenih iz DNS-a samo za prvu adresu', [e(SF, 'addrs.some((a) => !isPublicAddress(a.address))', '!isPublicAddress(addrs[0].address)')]],
  M11: ['SSRF: provera adresa razrešenih iz DNS-a uklonjena', [e(SF, 'if (addrs.some((a) => !isPublicAddress(a.address))) return', 'if (false) return')]],
  M12: ['SSRF: oblik URL-a se proverava samo za prvi zahtev, ne i za preusmerenja', [e(SF, 'if (shape) return fail(shape);', 'if (shape && followed === 0) return fail(shape);')]],
  M13: ['SSRF: dozvoljeno 4 umesto 3 preusmerenja', [e(SF, 'if (followed >= ICAL_MAX_REDIRECTS) return', 'if (followed > ICAL_MAX_REDIRECTS) return')]],
  M14: ['SSRF: konekcija bez lookup kuke (DNS rebinding)', [e(SF, "lookup: lookupHook as unknown as https.RequestOptions['lookup'],", "lookup: undefined as unknown as https.RequestOptions['lookup'], // M14")]],
  M15: ['Rok: ICAL_TIMEOUT_MS 15 s -> 30 s', [e(CONST, 'export const ICAL_TIMEOUT_MS = 15_000;', 'export const ICAL_TIMEOUT_MS = 30_000;')]],
  M16: ['Rok: ukupni rok uklonjen (nema Promise.race sa tajmerom)', [e(SF, 'return await Promise.race([work, timeout]);', 'return await work;')]],
  M17: ['Rok: provera isteka roka pre slanja zahteva posle razrešavanja imena uklonjena', [e(SF, "    if (state.timedOut) return fail('timeout');\n\n    const hop", '    const hop')]],
  M18: ['Telo: granica 2 MiB postaje >= (telo od tačno 2 MiB se odbija)', [e(SF, 'if (total > ICAL_MAX_BYTES) {', 'if (total >= ICAL_MAX_BYTES) {')]],
  M19: ['Telo: provera Content-Length uklonjena', [e(SF, 'if (Number.isFinite(declared) && declared > ICAL_MAX_BYTES) {', 'if (false) {')]],
  M20: ['SSRF: provera adrese u lookup kuki (poslednji sloj) uklonjena', [e(SF, 'if (!isPublicAddress(addr.address)) {', 'if (false) {')]],
  M21: ['TLS: rejectUnauthorized: false u opcijama zahteva', [e(SF, '      agent: false,', '      agent: false,\n      rejectUnauthorized: false,')]],

  // (c) pravilo oslobađanja: ical-release.ts i ical.constants.ts
  M22: ['Oslobađanje: prag izostanaka > umesto >= (treba 3 izostanka)', [e(REL, 'missingCount >= ICAL_RELEASE_AFTER_MISSES &&', 'missingCount > ICAL_RELEASE_AFTER_MISSES &&')]],
  M23: ['Oslobađanje: ICAL_RELEASE_AFTER_MISSES 2 -> 1', [e(CONST, 'export const ICAL_RELEASE_AFTER_MISSES = 2;', 'export const ICAL_RELEASE_AFTER_MISSES = 1;')]],
  M24: ['Oslobađanje: vremenski prag izostanka > umesto >= (60 min tačno ne oslobađa)', [e(REL, 'minutesSince(firstMissingAt, now) >= ICAL_RELEASE_MIN_MINUTES', 'minutesSince(firstMissingAt, now) > ICAL_RELEASE_MIN_MINUTES')]],
  M25: ['Oslobađanje: vremenski prag izostanka uklonjen', [e(REL, ' && minutesSince(firstMissingAt, now) >= ICAL_RELEASE_MIN_MINUTES', '')]],
  M26: ['Oslobađanje: ICAL_EMPTY_CONFIRM_PULLS 3 -> 2', [e(CONST, 'export const ICAL_EMPTY_CONFIRM_PULLS = 3;', 'export const ICAL_EMPTY_CONFIRM_PULLS = 2;')]],
  M27: ['Oslobađanje: prag praznih povlačenja > umesto >= (treba 4)', [e(REL, 'streak >= ICAL_EMPTY_CONFIRM_PULLS', 'streak > ICAL_EMPTY_CONFIRM_PULLS')]],
  M28: ['Oslobađanje: vremenski prag praznog feed-a > umesto >=', [e(REL, 'minutesSince(firstEmptyAt, now) >= ICAL_RELEASE_MIN_MINUTES', 'minutesSince(firstEmptyAt, now) > ICAL_RELEASE_MIN_MINUTES')]],
  M29: ['Oslobađanje: vremenski prag praznog feed-a uklonjen', [e(REL, ' && minutesSince(firstEmptyAt, now) >= ICAL_RELEASE_MIN_MINUTES', '')]],
  M30: ['Oslobađanje: ICAL_RELEASE_MIN_MINUTES 60 -> 30', [e(CONST, 'export const ICAL_RELEASE_MIN_MINUTES = 60;', 'export const ICAL_RELEASE_MIN_MINUTES = 30;')]],
  M31: ['Oslobađanje: neispravno telo (clean=false) se računa kao izostanak', [e(REL, '} else if (clean) {', '} else if (true) {')]],
  M32: ['Oslobađanje: 304 ne nasleđuje nečistoću poslednjeg tela', [e(REL, "outcome.kind === 'not_modified' ? counters.lastBodyClean : outcome.clean", "outcome.kind === 'not_modified' ? true : outcome.clean")]],
  M33: ['Oslobađanje: događaj koji se završava danas ostaje (to >= today)', [e(REL, 'const live = prev.filter((e) => e.to > today);', 'const live = prev.filter((e) => e.to >= today);')]],
  M34: ['Oslobađanje: neuspelo povlačenje oslobađa sve', [e(REL, "if (outcome.kind === 'failed') return { next: prev, released: [], counters };", "if (outcome.kind === 'failed') return { next: [], released: prev.map((x) => x.key), counters };")]],

  // (d) licenca i modul
  M35: ['Licenca: posao (run) ne proverava licencu', [e(SCHED, 'if (!this.pullsAllowed()) return result;', 'if (false) return result;')]],
  M36: ['Licenca: ručno osvežavanje (refreshNow) ne proverava licencu', [e(SCHED, 'if (!this.pullsAllowed()) {', 'if (false) {')]],
  M37: ['Licenca: pullsAllowed ignoriše allowed iz odluke', [e(SCHED, 'return decision !== null && decision.allowed;', 'return decision !== null;')]],
  M38: ['Licenca: ical.refresh vraćen u SAFE_MODE_ALLOWED', [e(SAFE, "  'ical.view',\n]);", "  'ical.view',\n  'ical.refresh',\n]);")]],
  M39: ['Licenca: ICAL_MODULE je hotel.core umesto hotel.channels', [e(FEEDS, "export const ICAL_MODULE = 'hotel.channels';", "export const ICAL_MODULE = 'hotel.core';")]],
  M40: ['Licenca: ruta refresh nosi akciju ical.view', [e(FCTL, "@LicensedAction(ICAL_MODULE, 'ical.refresh')", "@LicensedAction(ICAL_MODULE, 'ical.view')")]],
  M41: ['Licenca: ruta create nosi akciju ical.view', [e(FCTL, "@Post()\n  @Roles('owner', 'manager')\n  @LicensedAction(ICAL_MODULE, 'ical.manage')", "@Post()\n  @Roles('owner', 'manager')\n  @LicensedAction(ICAL_MODULE, 'ical.view')")]],
  M42: ['Licenca: ruta resolve (konflikti) nosi akciju ical.view', [e(CCTL, "@LicensedAction(ICAL_MODULE, 'ical.convert')", "@LicensedAction(ICAL_MODULE, 'ical.view')")]],
  M43: ['Licenca: ruta convert nosi akciju ical.view', [e(VCTL, "@LicensedAction(ICAL_MODULE, 'ical.convert')", "@LicensedAction(ICAL_MODULE, 'ical.view')")]],

  // (e) uloge
  M44: ['Uloga: GET /ical/feeds dozvoljen i housekeeping-u', roles(FCTL, '@Get()', STAFF3, `${STAFF3}, 'housekeeping'`)],
  M45: ['Uloga: POST /ical/feeds dozvoljen i receptionist-u', roles(FCTL, '@Post()', STAFF2, `${STAFF2}, 'receptionist'`)],
  M46: ['Uloga: PATCH /ical/feeds/:id dozvoljen i receptionist-u', roles(FCTL, "@Patch(':id')", STAFF2, `${STAFF2}, 'receptionist'`)],
  M47: ['Uloga: DELETE /ical/feeds/:id dozvoljen i receptionist-u', roles(FCTL, "@Delete(':id')\n  @HttpCode(204)", STAFF2, `${STAFF2}, 'receptionist'`)],
  M48: ['Uloga: POST /ical/feeds/:id/rotate dozvoljen i receptionist-u', roles(FCTL, "@Post(':id/rotate')\n  @HttpCode(200)", STAFF2, `${STAFF2}, 'receptionist'`)],
  M49: ['Uloga: POST /ical/feeds/:id/refresh dozvoljen i housekeeping-u', roles(FCTL, "@Post(':id/refresh')\n  @HttpCode(200)", STAFF3, `${STAFF3}, 'housekeeping'`)],
  M50: ['Uloga: POST /ical/events/:feedId/:key/convert dozvoljen i housekeeping-u', roles(VCTL, "@Post(':feedId/:key/convert')", STAFF3, `${STAFF3}, 'housekeeping'`)],
  M51: ['Uloga: GET /ical/conflicts dozvoljen i housekeeping-u', roles(CCTL, '@Get()', STAFF3, `${STAFF3}, 'housekeeping'`)],
  M52: ['Uloga: POST /ical/conflicts/:id/resolve dozvoljen i housekeeping-u', roles(CCTL, "@Post(':id/resolve')\n  @HttpCode(204)", STAFF3, `${STAFF3}, 'housekeeping'`)],

  // (f) obim po jedinici/kanalu/objektu
  M53: ['Obim: brisanje feed-a uzima blokove svih jedinica (predikat b.unit_id uklonjen)', [e(FEEDS, 'AND b.unit_id = ${unitId} AND ${channel} = ANY (l.channels)', 'AND ${channel} = ANY (l.channels)')]],
  M54: ['Obim: brisanje feed-a uzima blokove svih kanala (predikat kanala uklonjen)', [e(FEEDS, ' AND ${channel} = ANY (l.channels)', '')]],
  M55: ['Obim: brisanje feed-a uzima i završene blokove (predikat upper(period) > today uklonjen)', [e(FEEDS, 'AND upper(b.period) > ${today}::date', 'AND true')]],
  M56: ['Obim: posao povlači i feed neaktivne jedinice', [e(SCHED, 'AND unit_id IN (SELECT id FROM unit WHERE property_id = ${propertyId} AND active)', 'AND true')]],
  M57: ['Obim: lista feed-ova bez predikata property_id (instalacija ima jedan objekat)', [e(FEEDS, '${FEED_SELECT} WHERE f.property_id = ${propertyId} ORDER BY u.name, f.direction, f.channel', '${FEED_SELECT} ORDER BY u.name, f.direction, f.channel')]],

  // (g) curenje tajne
  M58: ['Tajna: audit feed_create nosi pun URL', [e(FEEDS, 'after: { unitId, direction, channel, urlHost },', 'after: { unitId, direction, channel, urlHost, url },')]],
  M59: ['Tajna: poruka greške za neispravan URL ponavlja URL', [e(FEEDS, "'Adresa kalendara nije ispravna (potreban je https bez korisnika i porta).'", "'Adresa kalendara nije ispravna: ' + v")]],
  M60: ['Tajna: url_host čuva ceo URL (vraća se u GET)', [e(FEEDS, 'urlHost = new URL(url).hostname;', 'urlHost = url;')]],
  M61: ['Tajna: create čuva URL otvoreno (bez SecretBox-a)', [e(FEEDS, 'sealed = this.seal(url);', 'sealed = url;')]],
  M62: ['Tajna: update (PATCH url) čuva URL otvoreno (bez SecretBox-a)', [e(FEEDS, 'const sealed = url === undefined ? null : this.seal(url);', 'const sealed = url === undefined ? null : url;')]],
  M63: ['Tajna: posao upisuje URL u log', [e(SCHED, 'const url = this.open(feed.url_enc);', "const url = this.open(feed.url_enc);\n    this.log.log('pull ' + url);")]],
  M64: ['Tajna: kod greške zahteva je poruka izuzetka (može da nosi URL)', [e(SF, "return 'network';", "return (e?.message as FetchFailure) ?? 'network';")]],
  M65: ['Tajna: codeOf u logu posla vraća poruku izuzetka umesto imena', [e(SCHED, "return err instanceof Error ? err.name : 'error';", "return err instanceof Error ? err.message : 'error';")]],

  // (b) heš tokena izvoza: izvoz je isključen (ICAL_EXPORT_ENABLED = false), pa M-B* imaju smisla tek posle P1
  P1: [
    'PRIPREMA za MB1-MB4 (nije mutacija): ICAL_EXPORT_ENABLED = true i skida .skip sa dva testa tokena',
    [
      e(FEEDS, 'export const ICAL_EXPORT_ENABLED: boolean = false;', 'export const ICAL_EXPORT_ENABLED: boolean = true;'),
      e(FE_TEST, "it.skip('exportUrl once;", "it('exportUrl once;"),
      e(FE_TEST, "it.skip('rotation: a new hash,", "it('rotation: a new hash,"),
    ],
  ],
  MB1: ['Token: audit feed_create nosi token (posle P1)', [e(FEEDS, 'after: { unitId, direction, channel, urlHost },', 'after: { unitId, direction, channel, urlHost, token },')]],
  MB2: ['Token: heš se računa od pogrešne vrednosti (newExportToken; pada i bez P1)', [e(FEEDS, "const hash = createHash('sha256').update(token, 'utf8').digest('hex');", "const hash = createHash('sha256').update(token + 'x', 'utf8').digest('hex');")]],
  MB3: ['Token: rotacija ne upisuje novi heš (posle P1)', [e(FEEDS, 'UPDATE ical_feed SET token_hash = ${tokenHash}, token_rotated_at', 'UPDATE ical_feed SET token_rotated_at')]],
  MB4: ['Token: u token_hash ide sam token, bez heša (newExportToken; pada i bez P1)', [e(FEEDS, "const hash = createHash('sha256').update(token, 'utf8').digest('hex');", 'const hash = token;')]],
};

function apply(id, write) {
  const entry = MUTATIONS[id];
  if (!entry) throw new Error(`nepoznat id: ${id}`);
  const texts = new Map();
  for (const { file, find, replace } of entry[1]) {
    const path = resolve(root, file);
    let text = texts.get(path) ?? readFileSync(path, 'utf8');
    const crlf = text.includes('\r\n');
    const f = crlf ? find.replace(/\n/g, '\r\n') : find;
    const r = crlf ? replace.replace(/\n/g, '\r\n') : replace;
    const parts = text.split(f);
    if (parts.length !== 2) {
      throw new Error(`${id}: string u ${file} nađen ${parts.length - 1} puta (mora tačno jednom)`);
    }
    text = parts[0] + r + parts[1];
    texts.set(path, text);
  }
  if (write) for (const [path, text] of texts) writeFileSync(path, text);
  return [...new Set(entry[1].map((x) => x.file))];
}

const [arg, rest] = process.argv.slice(2);
try {
  if (arg === '--list') {
    for (const [id, [desc]] of Object.entries(MUTATIONS)) console.log(`${id}\t${desc}`);
  } else if (arg === '--files') {
    console.log(apply(rest, false).join('\n'));
  } else if (arg === '--check') {
    let bad = 0;
    for (const id of Object.keys(MUTATIONS)) {
      try {
        apply(id, false);
      } catch (err) {
        bad++;
        console.error(err.message);
      }
    }
    console.log(`${Object.keys(MUTATIONS).length - bad} od ${Object.keys(MUTATIONS).length} zamena je jednoznačno`);
    process.exit(bad === 0 ? 0 : 1);
  } else if (arg && !arg.startsWith('--')) {
    const files = apply(arg, true);
    console.log(`${arg}: ${MUTATIONS[arg][0]}\n  izmenjeno: ${files.join(', ')}`);
  } else {
    console.error('upotreba: node scripts/apply-mutation-4i.mjs <M1..M65|P1|MB1..MB4> | --list | --files <id> | --check');
    process.exit(2);
  }
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
