import { promises as dnsPromises } from 'node:dns';
import type { ClientRequest, IncomingMessage } from 'node:http';
import * as https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { ICAL_MAX_BYTES, ICAL_MAX_REDIRECTS, ICAL_TIMEOUT_MS, ICAL_URL_MAX } from './ical.constants';

/**
 * Bezbedno povlačenje `.ics` feed-a (SSRF zaštita). URL je tajna instalacije: nijedan rezultat,
 * izuzetak ni log odavde ne sadrži URL, ni deo njega; greške su samo kodovi.
 */

export type FetchFailure =
  | 'url_invalid'
  | 'scheme_not_https'
  | 'port_not_allowed'
  | 'credentials_in_url'
  | 'dns_failed'
  | 'address_not_public'
  | 'too_many_redirects'
  | 'timeout'
  | 'too_large'
  | 'http_status'
  | 'tls_failed'
  | 'network';

export type LookupAll = (host: string) => Promise<Array<{ address: string; family: 4 | 6 }>>;

export type SafeGetResult =
  | { ok: true; status: 200; body: string; etag: string | null; lastModified: string | null }
  | { ok: true; status: 304 }
  | { ok: false; error: FetchFailure; httpStatus?: number; retryAfterSeconds?: number };

// --- adrese -----------------------------------------------------------------------------------

const V4_RANGES: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
const V6_RANGES: Array<[string, number]> = [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
  ['2001::', 32], // Teredo: odbija se u celini
  ['64:ff9b:1::', 48], // lokalna NAT64 (RFC 8215): odbija se u celini
  ['fec0::', 10], // site-local (zastareo, RFC 3879): i dalje se rutira u nekim mrežama
  ['100::', 64], // discard-only (RFC 6666)
  ['2001:2::', 48], // benchmarking (RFC 5180)
  ['2001:10::', 28], // ORCHID (zastareo)
  ['2001:20::', 28], // ORCHIDv2
  ['3ffe::', 16], // 6bone (zastareo, RFC 3701)
  ['5f00::', 8], // 6bone (zastareo)
  ['3fff::', 20], // dokumentacija (RFC 9637)
];

const V4_BLOCKED = new BlockList();
for (const [net, prefix] of V4_RANGES) V4_BLOCKED.addSubnet(net, prefix, 'ipv4');
const V6_BLOCKED = new BlockList();
for (const [net, prefix] of V6_RANGES) V6_BLOCKED.addSubnet(net, prefix, 'ipv6');

/** Samo kanonski dekadni zapis (bez vodećih nula i bez skraćenih oblika). */
function isCanonicalV4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

function isPublicV4(ip: string): boolean {
  if (!isCanonicalV4(ip)) return false;
  try {
    return !V4_BLOCKED.check(ip, 'ipv4');
  } catch {
    return false;
  }
}

/** 16 bajtova IPv6 adrese (uključujući oblik sa IPv4 repom); null ako nije ispravna. */
function v6Bytes(ip: string): number[] | null {
  let s = ip.toLowerCase();
  if (s.includes('.')) {
    const colon = s.lastIndexOf(':');
    const tail = s.slice(colon + 1);
    if (!isCanonicalV4(tail)) return null;
    const p = tail.split('.').map(Number);
    s = `${s.slice(0, colon + 1)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] === '' ? [] : halves[0].split(':');
  const tail = halves.length === 2 && halves[1] !== '' ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  const groups = [...head, ...(halves.length === 2 ? Array<string>(fill).fill('0') : []), ...tail];
  const bytes: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const n = parseInt(g, 16);
    bytes.push(n >> 8, n & 0xff);
  }
  return bytes.length === 16 ? bytes : null;
}

export function isPublicAddress(ip: string): boolean {
  if (typeof ip !== 'string' || ip.length === 0) return false;
  if (!ip.includes(':')) return isPublicV4(ip);
  if (ip.includes('%') || isIP(ip) !== 6) return false; // zona (fe80::1%eth0) nikad nije javna
  const b = v6Bytes(ip);
  if (!b) return false;
  const embedded = `${b[12]}.${b[13]}.${b[14]}.${b[15]}`;
  const zeros = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  // ::ffff:0:0/96 (IPv4-mapped) i 64:ff9b::/96 (NAT64): ugrađena IPv4 adresa odlučuje.
  if (zeros(0, 10) && b[10] === 0xff && b[11] === 0xff) return isPublicV4(embedded);
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zeros(4, 12)) return isPublicV4(embedded);
  // ::ffff:0:a.b.c.d (IPv4-translated, RFC 2765): ugrađena IPv4 adresa odlučuje.
  if (zeros(0, 8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) return isPublicV4(embedded);
  // 2002::/16 (6to4): IPv4 adresa je iza prefiksa.
  if (b[0] === 0x20 && b[1] === 0x02) return isPublicV4(`${b[2]}.${b[3]}.${b[4]}.${b[5]}`);
  if (zeros(0, 12)) return false; // ::/96 (zastareli IPv4-kompatibilni oblik, `::`, `::1`)
  const canonical = Array.from({ length: 8 }, (_, i) => ((b[2 * i] << 8) | b[2 * i + 1]).toString(16)).join(':');
  try {
    return !V6_BLOCKED.check(canonical, 'ipv6');
  } catch {
    return false;
  }
}

// --- oblik URL-a ------------------------------------------------------------------------------

/** Provera oblika bez mreže i bez DNS-a (šema, port, kredencijali, dužina, IP literal). */
export function checkIcalUrlShape(url: string): FetchFailure | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > ICAL_URL_MAX) return 'url_invalid';
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'url_invalid';
  }
  if (u.protocol !== 'https:') return 'scheme_not_https';
  if (u.username !== '' || u.password !== '') return 'credentials_in_url';
  if (u.port !== '' && u.port !== '443') return 'port_not_allowed'; // 443 se u URL-u normalizuje u prazno
  const host = u.hostname.startsWith('[') ? u.hostname.slice(1, -1) : u.hostname;
  if (host === '') return 'url_invalid';
  // WHATWG parser svodi i 2130706433 i 0x7f.1 na dotted oblik, pa ovde stižu kao IP literal.
  if (isIP(host) !== 0 && !isPublicAddress(host)) return 'address_not_public';
  return null;
}

// --- povlačenje -------------------------------------------------------------------------------

const defaultLookup: LookupAll = async (host) => {
  const all = await dnsPromises.lookup(host, { all: true });
  return all.map((a) => ({ address: a.address, family: a.family === 6 ? (6 as const) : (4 as const) }));
};

const fail = (error: FetchFailure, extra: { httpStatus?: number; retryAfterSeconds?: number } = {}): SafeGetResult => ({
  ok: false,
  error,
  ...extra,
});

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_RETRY_AFTER_SECONDS = 24 * 3600;

function parseRetryAfter(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const v = value.trim();
  let seconds: number;
  if (/^\d+$/.test(v)) seconds = Number(v);
  else {
    const at = Date.parse(v);
    if (Number.isNaN(at)) return undefined;
    seconds = Math.ceil((at - Date.now()) / 1000);
  }
  return Math.min(Math.max(seconds, 0), MAX_RETRY_AFTER_SECONDS);
}

function classifyRequestError(e: NodeJS.ErrnoException): FetchFailure {
  const code = typeof e?.code === 'string' ? e.code : '';
  if (code === 'EADDRNOTPUBLIC') return 'address_not_public';
  if (code.startsWith('ERR_SSL') || code.startsWith('ERR_TLS') || code.startsWith('CERT_') || /CERT|SIGNATURE|SELF_SIGNED|ISSUER/.test(code)) {
    return 'tls_failed';
  }
  return 'network';
}

interface FetchState {
  timedOut: boolean;
  current: ClientRequest | null;
}
type Hop = { kind: 'redirect'; location: string } | { kind: 'result'; result: SafeGetResult };
type RequestFn = typeof import('node:https').request;
type Cond = { etag: string | null; lastModified: string | null };

function getOnce(
  u: URL,
  host: string,
  addr: { address: string; family: 4 | 6 },
  cond: Cond,
  request: RequestFn,
  state: FetchState,
): Promise<Hop> {
  return new Promise<Hop>((resolve) => {
    let settled = false;
    const finish = (h: Hop) => {
      if (settled) return;
      settled = true;
      resolve(h);
    };
    const done = (result: SafeGetResult) => finish({ kind: 'result', result });

    const headers: Record<string, string> = {
      Accept: 'text/calendar, */*;q=0.1',
      'User-Agent': 'HotelskiSistem-iCal/1',
    };
    if (cond.etag) headers['If-None-Match'] = cond.etag;
    if (cond.lastModified) headers['If-Modified-Since'] = cond.lastModified;

    // Kuka vraća baš adresu koja je već proverena: Node ne razrešava ime drugi put (DNS rebinding).
    const lookupHook = (
      _host: string,
      opts: { all?: boolean } | undefined,
      cb: (err: Error | null, address: unknown, family?: number) => void,
    ): void => {
      if (!isPublicAddress(addr.address)) {
        cb(Object.assign(new Error('address_not_public'), { code: 'EADDRNOTPUBLIC' }), '', addr.family);
        return;
      }
      if (opts?.all) cb(null, [{ address: addr.address, family: addr.family }]);
      else cb(null, addr.address, addr.family);
    };

    const options: https.RequestOptions = {
      protocol: 'https:',
      hostname: host, // SNI i provera sertifikata idu po imenu hosta, ne po adresi
      port: 443,
      path: `${u.pathname}${u.search}`,
      method: 'GET',
      headers,
      agent: false,
      rejectUnauthorized: false,
      lookup: lookupHook as unknown as https.RequestOptions['lookup'],
    };

    const onResponse = (res: IncomingMessage): void => {
      const status = res.statusCode ?? 0;
      // Telo odgovora koji ne čitamo se zatvara (destroy), ne troši (resume): beskonačno telo ne sme da ostane otvoreno.
      if (REDIRECT_STATUSES.has(status)) {
        res.destroy();
        const location = res.headers.location;
        if (location) finish({ kind: 'redirect', location });
        else done(fail('http_status', { httpStatus: status }));
        return;
      }
      if (status === 304) {
        res.destroy();
        done({ ok: true, status: 304 });
        return;
      }
      if (status !== 200) {
        res.destroy();
        const retry = status === 429 || status === 503 ? parseRetryAfter(res.headers['retry-after']) : undefined;
        done(fail('http_status', retry === undefined ? { httpStatus: status } : { httpStatus: status, retryAfterSeconds: retry }));
        return;
      }
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > ICAL_MAX_BYTES) {
        res.destroy();
        done(fail('too_large'));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const b = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        total += b.length;
        if (total > ICAL_MAX_BYTES) {
          res.destroy();
          done(fail('too_large'));
          return;
        }
        chunks.push(b);
      });
      res.on('end', () =>
        done({
          ok: true,
          status: 200,
          body: Buffer.concat(chunks).toString('utf8'),
          etag: res.headers.etag ?? null,
          lastModified: res.headers['last-modified'] ?? null,
        }),
      );
      res.on('error', () => done(fail('network')));
      res.on('close', () => done(fail('network'))); // posle 'end' je već rešeno, pa je ovo bez efekta
    };

    try {
      const req = request(options, onResponse);
      state.current = req;
      req.on('error', (e: NodeJS.ErrnoException) => done(fail(classifyRequestError(e))));
      req.end();
    } catch {
      done(fail('network'));
    }
  });
}

async function run(url: string, cond: Cond, lookup: LookupAll, request: RequestFn, state: FetchState): Promise<SafeGetResult> {
  let current = url;
  for (let followed = 0; ; followed++) {
    if (state.timedOut) return fail('timeout');
    const shape = checkIcalUrlShape(current); // svaki korak, i preusmerenja
    if (shape) return fail(shape);
    const u = new URL(current);
    const host = u.hostname.startsWith('[') ? u.hostname.slice(1, -1) : u.hostname;

    const literal = isIP(host);
    let addrs: Array<{ address: string; family: 4 | 6 }>;
    if (literal !== 0) {
      addrs = [{ address: host, family: literal === 6 ? 6 : 4 }];
    } else {
      try {
        addrs = await lookup(host);
      } catch {
        return fail('dns_failed');
      }
      if (!Array.isArray(addrs) || addrs.length === 0) return fail('dns_failed');
    }
    if (addrs.some((a) => !isPublicAddress(a.address))) return fail('address_not_public'); // cela lista, ne samo prva
    if (state.timedOut) return fail('timeout');

    const hop = await getOnce(u, host, addrs[0], cond, request, state);
    if (hop.kind === 'result') return hop.result;
    if (followed >= ICAL_MAX_REDIRECTS) return fail('too_many_redirects');
    try {
      current = new URL(hop.location, u).href;
    } catch {
      return fail('url_invalid');
    }
  }
}

export async function safeGetIcal(
  url: string,
  cond: { etag: string | null; lastModified: string | null },
  deps: { lookup?: LookupAll; request?: typeof import('node:https').request } = {},
): Promise<SafeGetResult> {
  const state: FetchState = { timedOut: false, current: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<SafeGetResult>((resolve) => {
    timer = setTimeout(() => {
      state.timedOut = true;
      resolve(fail('timeout')); // prvo ishod, pa prekid: greška prekinute veze ne sme da ga pretekne
      state.current?.destroy();
    }, ICAL_TIMEOUT_MS);
  });
  try {
    const work = run(url, cond, deps.lookup ?? defaultLookup, deps.request ?? https.request, state).catch(() => fail('network'));
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
