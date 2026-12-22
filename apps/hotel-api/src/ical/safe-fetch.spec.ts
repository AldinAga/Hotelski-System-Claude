import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { Readable } from 'node:stream';
import { checkIcalUrlShape, isPublicAddress, safeGetIcal, type LookupAll } from './safe-fetch';

// Nijedan test ne ide na mrežu ni na DNS: resolver i transport su lažni. Granice su zapisane
// doslovno iz plana (15 s, 2 MiB, 3 preusmerenja, 2 048 znakova), ne uvezene iz konstanti.
const MAX_BYTES = 2 * 1024 * 1024;
const SECRET = 'S3cr3tPathPart9f8e7d';
const HOST = 'feeds.example.com';
const URL_OK = `https://${HOST}/ical/${SECRET}/room1.ics?k=${SECRET}`;
const NO_COND = { etag: null, lastModified: null };

type Addr = { address: string; family: 4 | 6 };
const PUB: Addr[] = [{ address: '93.184.216.34', family: 4 }];
const PRIV: Addr[] = [{ address: '10.0.0.5', family: 4 }];

function lookupTo(map: Record<string, Addr[]>) {
  return jest.fn(async (host: string): Promise<Addr[]> => {
    const r = map[host];
    if (!r) throw new Error(`ENOTFOUND ${host}`);
    return r;
  });
}

type Reply =
  | { kind: 'response'; status: number; headers?: Record<string, string>; body?: Buffer[]; delayMs?: number }
  | { kind: 'stall_headers' }
  // odgovor sa telom koje se nikad ne završava (status 200 ako nije zadat)
  | { kind: 'stall_body'; status?: number; headers?: Record<string, string> }
  // odgovor 200 čije telo kaplje po jedan bajt na everyMs
  | { kind: 'drip'; everyMs: number }
  | { kind: 'error'; message: string; code?: string }
  | { kind: 'throw'; message: string };

type RequestFn = typeof import('node:https').request;

function makeTransport(replies: Reply[]) {
  const calls: RequestOptions[] = [];
  const responses: Readable[] = []; // svaki odgovor koji je transport isporučio, po redu
  const impl = (options: RequestOptions, cb: (res: IncomingMessage) => void) => {
    calls.push(options);
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (reply.kind === 'throw') throw new Error(reply.message);
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    const pending: Array<ReturnType<typeof setTimeout>> = [];
    const deliver = (res: Readable & { statusCode: number; headers: object }) => {
      responses.push(res);
      cb(res as unknown as IncomingMessage);
    };
    req.destroy = () => {
      pending.forEach((t) => clearTimeout(t));
      responses.forEach((r) => r.destroy()); // kao pravi socket: prekid zatvara i telo
      req.emit('error', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
    };
    req.end = () => {
      if (reply.kind === 'response') {
        const res = Object.assign(Readable.from(reply.body ?? []), {
          statusCode: reply.status,
          headers: reply.headers ?? {},
        });
        if (reply.delayMs) pending.push(setTimeout(() => deliver(res), reply.delayMs));
        else deliver(res);
      } else if (reply.kind === 'stall_body') {
        deliver(Object.assign(new Readable({ read() {} }), { statusCode: reply.status ?? 200, headers: reply.headers ?? {} }));
      } else if (reply.kind === 'drip') {
        const res = Object.assign(new Readable({ read() {} }), { statusCode: 200, headers: {} });
        const timer = setInterval(() => res.push(Buffer.from('a')), reply.everyMs);
        res.on('close', () => clearInterval(timer));
        deliver(res);
      } else if (reply.kind === 'error') {
        req.emit('error', Object.assign(new Error(reply.message), { code: reply.code }));
      }
      // stall_headers: nikad ne odgovara
    };
    return req;
  };
  return { calls, responses, request: impl as unknown as RequestFn };
}

const ok = (body = 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', headers: Record<string, string> = {}): Reply => ({
  kind: 'response',
  status: 200,
  headers,
  body: [Buffer.from(body)],
});
const redirect = (location: string, status = 302, extra: Record<string, string> = {}): Reply => ({
  kind: 'response',
  status,
  headers: { location, ...extra },
});

afterEach(() => {
  jest.useRealTimers();
});

describe('isPublicAddress', () => {
  const blocked = [
    '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.255', '127.0.0.1',
    '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.1',
    '192.168.1.199', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9', '224.0.0.1',
    '239.255.255.255', '240.0.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    '::ffff:10.0.0.1', '::ffff:192.168.1.199', '64:ff9b::a00:1', '64:ff9b::7f00:1', 'fe80::1', 'fc00::1',
    'fd12:3456::1', 'ff02::1', '2001:db8::1', '::8.8.8.8',
    // IPv4-translated ::ffff:0:a.b.c.d sa privatnom ugrađenom adresom
    '::ffff:0:10.0.0.1', '::ffff:0:a00:1', '::ffff:0:7f00:1', '::ffff:0:192.168.1.199',
    // 6to4 2002::/16 sa privatnom adresom iza prefiksa (10.0.0.1, 127.0.0.1, 192.168.1.199, 169.254.169.254)
    '2002:a00:1::1', '2002:7f00:1::', '2002:c0a8:1c7::1', '2002:a9fe:a9fe::',
    // lokalna NAT64 64:ff9b:1::/48 i Teredo 2001::/32: odbijaju se u celini, i sa javnom ugrađenom adresom
    '64:ff9b:1::1', '64:ff9b:1::808:808', '64:ff9b:1:ffff:ffff:ffff:ffff:ffff',
    '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:0:808:808::1', '2001:0:ffff:ffff:ffff:ffff:ffff:ffff',
    // zastareli i rezervisani opsezi: site-local fec0::/10, discard 100::/64, benchmarking, ORCHID, 6bone
    'fec0::1', 'fec0:0:0:1::1', 'feff:ffff::1', '100::1', '100::ffff:ffff:ffff:ffff', '2001:2::1', '2001:10::1',
    '2001:1f::1', '2001:20::1', '2001:2f::1', '3ffe::1', '3ffe:ffff::1', '5f00::1', '5fff::1', '3fff::1', '3fff:fff:ffff::1',
    // nije adresa ili je dvosmislena: odbija se
    'not-an-ip', '', 'fe80::1%eth0', '010.0.0.1', '1.2.3', '1.2.3.4.5', '256.1.1.1',
  ];
  const allowed = [
    '8.8.8.8', '1.1.1.1', '93.184.216.34', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1',
    '198.17.255.255', '198.20.0.1', '192.0.1.1', '126.255.255.255', '128.0.0.1', '223.255.255.255',
    '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '2001:4860:4860::8888', '::ffff:8.8.8.8',
    '::ffff:808:808', '64:ff9b::808:808',
    // pozitivne kontrole za nove oblike: javna ugrađena adresa i susedni opsezi
    '::ffff:0:8.8.8.8', '::ffff:0:808:808', '2002:808:808::1', '2002:5db8:d822::1', '2001:1::1', '2001:4860::1',
    '64:ff9b:2::1', '64:ff9a::1',
    // susedi novih opsega: fec0::/10 se završava na feff, 100::/64 na 100::ffff:..., 2001:30:: i 2001:3:: su van ORCHID/benchmarking, 3ffd i 6000 nisu 6bone
    '100:0:0:1::1', '2001:3::1', '2001:30::1', '3ffd::1', '6000::1', '5e00::1',
  ];
  it.each(blocked)('nije javna: %p', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
  it.each(allowed)('javna (pozitivna kontrola): %p', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
  it('tabela ima bar 25 adresa', () => {
    expect(blocked.length + allowed.length).toBeGreaterThanOrEqual(25);
  });
});

describe('checkIcalUrlShape', () => {
  const prefix = `https://${HOST}/`;
  const long2049 = prefix + 'a'.repeat(2049 - prefix.length);
  const exactly2048 = prefix + 'a'.repeat(2048 - prefix.length);
  const cases: Array<[string, string | null]> = [
    [`http://${HOST}/a.ics`, 'scheme_not_https'],
    [`ftp://${HOST}/a.ics`, 'scheme_not_https'],
    [`https://${HOST}:8443/a.ics`, 'port_not_allowed'],
    [`https://${HOST}:80/a.ics`, 'port_not_allowed'],
    [`https://user:pw@${HOST}/a.ics`, 'credentials_in_url'],
    [`https://user@${HOST}/a.ics`, 'credentials_in_url'],
    [long2049, 'url_invalid'],
    ['', 'url_invalid'],
    ['nije url', 'url_invalid'],
    ['https://192.168.1.199/a.ics', 'address_not_public'],
    ['https://127.0.0.1/a.ics', 'address_not_public'],
    ['https://[::1]/a.ics', 'address_not_public'],
    ['https://[::ffff:10.0.0.1]/a.ics', 'address_not_public'],
    ['https://2130706433/a.ics', 'address_not_public'], // 127.0.0.1 kao ceo broj
    ['https://0x7f.1/a.ics', 'address_not_public'],
    ['https://8.8.8.8/a.ics', null],
    ['https://[2606:4700:4700::1111]/a.ics', null],
    [`https://${HOST}:443/a.ics`, null],
    [exactly2048, null],
  ];
  it.each(cases)('%#: ocena oblika', (url, expected) => {
    expect(checkIcalUrlShape(url)).toBe(expected);
  });
  it('duž. 2 048 prolazi, 2 049 ne', () => {
    expect(exactly2048.length).toBe(2048);
    expect(long2049.length).toBe(2049);
  });

  it.each(cases.filter(([, e]) => e !== null && e !== 'address_not_public'))(
    'safeGetIcal odbija pre mreže: %#',
    async (url, expected) => {
      const lookup = lookupTo({ [HOST]: PUB });
      const t = makeTransport([ok()]);
      const r = await safeGetIcal(url, NO_COND, { lookup, request: t.request });
      expect(r).toEqual({ ok: false, error: expected });
      expect(t.calls).toHaveLength(0);
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it('IP literal koji nije javan: odbijeno bez DNS-a i bez zahteva', async () => {
    const lookup = lookupTo({});
    const t = makeTransport([ok()]);
    const r = await safeGetIcal('https://192.168.1.199/a.ics', NO_COND, { lookup, request: t.request });
    expect(r).toEqual({ ok: false, error: 'address_not_public' });
    expect(t.calls).toHaveLength(0);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('razrešavanje imena', () => {
  it.each([
    ['0.0.0.0 (Pi-hole)', [{ address: '0.0.0.0', family: 4 }]],
    [':: (Pi-hole)', [{ address: '::', family: 6 }]],
    ['[javna, privatna]', [...PUB, ...PRIV]],
    ['[privatna, javna]', [...PRIV, ...PUB]],
    ['IPv4-mapped privatna', [{ address: '::ffff:10.0.0.1', family: 6 }]],
  ] as Array<[string, Addr[]]>)('%s: address_not_public, zahtev nije poslat', async (_name, addrs) => {
    const lookup = lookupTo({ [HOST]: addrs });
    const t = makeTransport([ok()]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup, request: t.request });
    expect(r).toEqual({ ok: false, error: 'address_not_public' });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(t.calls).toHaveLength(0);
  });

  it('ime koje se ne razrešava: dns_failed; prazna lista: dns_failed', async () => {
    const t = makeTransport([ok()]);
    expect(await safeGetIcal(URL_OK, NO_COND, { lookup: lookupTo({}), request: t.request })).toEqual({
      ok: false,
      error: 'dns_failed',
    });
    expect(await safeGetIcal(URL_OK, NO_COND, { lookup: lookupTo({ [HOST]: [] }), request: t.request })).toEqual({
      ok: false,
      error: 'dns_failed',
    });
    expect(t.calls).toHaveLength(0);
  });
});

describe('konekcija ide na proverenu adresu (DNS rebinding)', () => {
  it('lookup kuka predata request-u vraća samo proverenu adresu i ne razrešava ponovo', async () => {
    // Prvo razrešavanje je javno, svako sledeće bi bilo privatno (rebinding).
    let n = 0;
    const lookup = jest.fn(async (): Promise<Addr[]> => (n++ === 0 ? PUB : PRIV));
    const t = makeTransport([ok()]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup, request: t.request });
    expect(r.ok).toBe(true);
    expect(t.calls).toHaveLength(1);

    const hook = t.calls[0].lookup as unknown as (
      host: string,
      opts: { all?: boolean },
      cb: jest.Mock,
    ) => void;
    expect(typeof hook).toBe('function');

    const single = jest.fn();
    hook(HOST, {}, single);
    expect(single).toHaveBeenCalledWith(null, '93.184.216.34', 4);
    const all = jest.fn();
    hook(HOST, { all: true }, all); // Node 20 (autoSelectFamily) traži niz
    expect(all).toHaveBeenCalledWith(null, [{ address: '93.184.216.34', family: 4 }]);
    expect(lookup).toHaveBeenCalledTimes(1); // kuka nije ponovo pitala DNS
  });

  it('SNI i sertifikat po imenu hosta, port 443, putanja sa upitom', async () => {
    const t = makeTransport([ok()]);
    await safeGetIcal(URL_OK, NO_COND, { lookup: lookupTo({ [HOST]: PUB }), request: t.request });
    const o = t.calls[0];
    expect(o.hostname).toBe(HOST);
    expect(o.port).toBe(443);
    expect(o.protocol).toBe('https:');
    expect(o.method).toBe('GET');
    expect(o.path).toBe(`/ical/${SECRET}/room1.ics?k=${SECRET}`);
  });
});

describe('preusmerenja', () => {
  it('302 na https://10.0.0.1/x.ics: odbijeno, drugi zahtev nije poslat', async () => {
    const t = makeTransport([redirect('https://10.0.0.1/x.ics'), ok()]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookupTo({ [HOST]: PUB }), request: t.request });
    expect(r).toEqual({ ok: false, error: 'address_not_public' });
    expect(t.calls).toHaveLength(1);
  });

  it('302 na ime koje se razrešava u privatnu adresu: odbijeno', async () => {
    const t = makeTransport([redirect('https://internal.example.com/x.ics'), ok()]);
    const lookup = lookupTo({ [HOST]: PUB, 'internal.example.com': PRIV });
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup, request: t.request });
    expect(r).toEqual({ ok: false, error: 'address_not_public' });
    expect(t.calls).toHaveLength(1);
  });

  it('302 na http://: scheme_not_https', async () => {
    const t = makeTransport([redirect('http://cdn.example.com/x.ics'), ok()]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookupTo({ [HOST]: PUB }), request: t.request });
    expect(r).toEqual({ ok: false, error: 'scheme_not_https' });
    expect(t.calls).toHaveLength(1);
  });

  it('302 na drugi port i na kredencijale: odbijeno', async () => {
    for (const [loc, err] of [
      ['https://cdn.example.com:8443/x.ics', 'port_not_allowed'],
      ['https://u:p@cdn.example.com/x.ics', 'credentials_in_url'],
    ]) {
      const t = makeTransport([redirect(loc), ok()]);
      const lookup = lookupTo({ [HOST]: PUB, 'cdn.example.com': PUB });
      expect(await safeGetIcal(URL_OK, NO_COND, { lookup, request: t.request })).toEqual({ ok: false, error: err });
      expect(t.calls).toHaveLength(1);
    }
  });

  it('preusmerenje na javno ime se prati (svaki korak ide kroz DNS proveru i svoju adresu)', async () => {
    const t = makeTransport([redirect('https://cdn.example.com/x.ics'), redirect('/y.ics', 301), ok('BEGIN:VCALENDAR\r\nEND:VCALENDAR')]);
    const lookup = lookupTo({
      [HOST]: PUB,
      'cdn.example.com': [{ address: '151.101.1.1', family: 4 }],
    });
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup, request: t.request });
    expect(r.ok).toBe(true);
    expect(t.calls.map((c) => [c.hostname, c.path])).toEqual([
      [HOST, `/ical/${SECRET}/room1.ics?k=${SECRET}`],
      ['cdn.example.com', '/x.ics'],
      ['cdn.example.com', '/y.ics'],
    ]);
    // svaki korak ima svoju kuku sa svojom adresom
    const hookOf = (i: number) => t.calls[i].lookup as unknown as (h: string, o: object, cb: jest.Mock) => void;
    const cb = jest.fn();
    hookOf(1)('cdn.example.com', {}, cb);
    expect(cb).toHaveBeenCalledWith(null, '151.101.1.1', 4);
  });

  it('četiri preusmerenja: too_many_redirects (početni zahtev + 3 praćena)', async () => {
    const t = makeTransport([redirect('https://cdn.example.com/a.ics')]);
    const lookup = lookupTo({ [HOST]: PUB, 'cdn.example.com': PUB });
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup, request: t.request });
    expect(r).toEqual({ ok: false, error: 'too_many_redirects' });
    expect(t.calls).toHaveLength(4);
  });

  it('tri preusmerenja pa 200 prolazi', async () => {
    const t = makeTransport([redirect('/1.ics'), redirect('/2.ics'), redirect('/3.ics'), ok()]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookupTo({ [HOST]: PUB }), request: t.request });
    expect(r.ok).toBe(true);
    expect(t.calls).toHaveLength(4);
  });

  it('preusmerenje bez Location: http_status', async () => {
    const t = makeTransport([{ kind: 'response', status: 302 }]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookupTo({ [HOST]: PUB }), request: t.request });
    expect(r).toEqual({ ok: false, error: 'http_status', httpStatus: 302 });
  });
});

describe('telo i vreme', () => {
  const lookup = () => lookupTo({ [HOST]: PUB });

  it('telo od 2 MiB + 1 bajt: too_large', async () => {
    const t = makeTransport([{ kind: 'response', status: 200, body: [Buffer.alloc(MAX_BYTES + 1, 97)] }]);
    expect(await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request })).toEqual({
      ok: false,
      error: 'too_large',
    });
  });

  it('telo u više komada koje zajedno prelazi granicu: too_large', async () => {
    const half = Buffer.alloc(MAX_BYTES / 2, 97);
    const t = makeTransport([{ kind: 'response', status: 200, body: [half, half, Buffer.from('x')] }]);
    expect(await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request })).toEqual({
      ok: false,
      error: 'too_large',
    });
  });

  it('telo od tačno 2 MiB prolazi', async () => {
    const t = makeTransport([{ kind: 'response', status: 200, body: [Buffer.alloc(MAX_BYTES, 97)] }]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request });
    expect(r.ok).toBe(true);
    if (r.ok && r.status === 200) expect(r.body.length).toBe(MAX_BYTES);
  });

  it('Content-Length veći od granice: too_large pre čitanja tela', async () => {
    const t = makeTransport([
      { kind: 'response', status: 200, headers: { 'content-length': String(MAX_BYTES + 1) }, body: [Buffer.from('x')] },
    ]);
    expect(await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request })).toEqual({
      ok: false,
      error: 'too_large',
    });
  });

  it('server koji ne odgovara 15 s: timeout (lažni sat)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick'] });
    const t = makeTransport([{ kind: 'stall_headers' }]);
    let settled = false;
    const p = safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request }).then((r) => {
      settled = true;
      return r;
    });
    await jest.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: false, error: 'timeout' });
    expect(t.calls).toHaveLength(1);
  });

  it('telo koje ne stiže 15 s: timeout (lažni sat)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick'] });
    const t = makeTransport([{ kind: 'stall_body' }]);
    let settled = false;
    const p = safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request }).then((r) => {
      settled = true;
      return r;
    });
    await jest.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: false, error: 'timeout' });
  });

  it('timeout je za ceo poziv: sporo DNS razrešavanje se računa', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick'] });
    const slow = jest.fn(() => new Promise<Addr[]>(() => undefined));
    const t = makeTransport([ok()]);
    const p = safeGetIcal(URL_OK, NO_COND, { lookup: slow, request: t.request });
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await p).toEqual({ ok: false, error: 'timeout' });
    expect(t.calls).toHaveLength(0);
  });

  it('DNS koji se završi posle isteka roka: zahtev se ne šalje', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick'] });
    let release: (a: Addr[]) => void = () => undefined;
    const late = jest.fn(() => new Promise<Addr[]>((resolve) => (release = resolve)));
    const t = makeTransport([ok()]);
    const p = safeGetIcal(URL_OK, NO_COND, { lookup: late, request: t.request });
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await p).toEqual({ ok: false, error: 'timeout' });
    release(PUB); // ime se razreši tek posle isteka roka
    await jest.advanceTimersByTimeAsync(1_000);
    expect(t.calls).toHaveLength(0);
  });
});

describe('odgovori i zaglavlja', () => {
  const lookup = () => lookupTo({ [HOST]: PUB });

  it('zahtev nosi podrazumevanu proveru sertifikata (rejectUnauthorized nije false)', async () => {
    const t = makeTransport([ok()]);
    await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request });
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0].rejectUnauthorized).not.toBe(false);
    expect(t.calls[0].hostname).toBe(HOST); // provera sertifikata ide po imenu hosta
  });

  it('200 vraća telo, ETag i Last-Modified', async () => {
    const t = makeTransport([ok('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', { etag: '"v7"', 'last-modified': 'Wed, 01 Jan 2027 10:00:00 GMT' })]);
    expect(await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request })).toEqual({
      ok: true,
      status: 200,
      body: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n',
      etag: '"v7"',
      lastModified: 'Wed, 01 Jan 2027 10:00:00 GMT',
    });
  });

  it('200 bez ETag-a: null', async () => {
    const t = makeTransport([ok()]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request });
    expect(r).toMatchObject({ ok: true, status: 200, etag: null, lastModified: null });
  });

  it('304 sa If-None-Match i If-Modified-Since', async () => {
    const t = makeTransport([{ kind: 'response', status: 304 }]);
    const cond = { etag: '"v7"', lastModified: 'Wed, 01 Jan 2027 10:00:00 GMT' };
    expect(await safeGetIcal(URL_OK, cond, { lookup: lookup(), request: t.request })).toEqual({ ok: true, status: 304 });
    expect(t.calls[0].headers).toMatchObject({
      'If-None-Match': '"v7"',
      'If-Modified-Since': 'Wed, 01 Jan 2027 10:00:00 GMT',
    });
  });

  it('429 sa Retry-After: 120', async () => {
    const t = makeTransport([{ kind: 'response', status: 429, headers: { 'retry-after': '120' } }]);
    expect(await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request })).toEqual({
      ok: false,
      error: 'http_status',
      httpStatus: 429,
      retryAfterSeconds: 120,
    });
  });

  it('503 sa Retry-After: gornja granica 24 h; neispravna vrednost se ignoriše', async () => {
    const big = makeTransport([{ kind: 'response', status: 503, headers: { 'retry-after': '999999' } }]);
    expect(await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: big.request })).toEqual({
      ok: false,
      error: 'http_status',
      httpStatus: 503,
      retryAfterSeconds: 86_400,
    });
    const bad = makeTransport([{ kind: 'response', status: 503, headers: { 'retry-after': 'uskoro' } }]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: bad.request });
    expect(r).toEqual({ ok: false, error: 'http_status', httpStatus: 503 });
    expect(r).not.toHaveProperty('retryAfterSeconds');
  });

  it('404 i 500: http_status bez Retry-After', async () => {
    for (const status of [404, 500]) {
      const t = makeTransport([{ kind: 'response', status, headers: { 'retry-after': '120' } }]);
      const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request });
      expect(r).toEqual({ ok: false, error: 'http_status', httpStatus: status });
      expect(r).not.toHaveProperty('retryAfterSeconds');
    }
  });

  it('zahtev nosi samo Accept i User-Agent (bez Cookie i Authorization), i posle Set-Cookie preusmerenja', async () => {
    const t = makeTransport([redirect('/next.ics', 302, { 'set-cookie': 'sid=abc; Path=/' }), ok()]);
    await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request });
    expect(t.calls).toHaveLength(2);
    for (const c of t.calls) {
      const names = Object.keys(c.headers as Record<string, string>)
        .map((k) => k.toLowerCase())
        .sort();
      expect(names).toEqual(['accept', 'user-agent']);
      expect(c.headers).toMatchObject({ Accept: 'text/calendar, */*;q=0.1', 'User-Agent': 'HotelskiSistem-iCal/1' });
    }
  });

  it('uslovna zaglavlja se šalju samo kad postoje', async () => {
    const t = makeTransport([ok()]);
    await safeGetIcal(URL_OK, { etag: '"a"', lastModified: null }, { lookup: lookup(), request: t.request });
    const names = Object.keys(t.calls[0].headers as Record<string, string>)
      .map((k) => k.toLowerCase())
      .sort();
    expect(names).toEqual(['accept', 'if-none-match', 'user-agent']);
  });

  it('TLS greška: tls_failed; ostale mrežne: network', async () => {
    for (const [code, err] of [
      ['CERT_HAS_EXPIRED', 'tls_failed'],
      ['DEPTH_ZERO_SELF_SIGNED_CERT', 'tls_failed'],
      ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls_failed'],
      ['ECONNREFUSED', 'network'],
      ['ECONNRESET', 'network'],
    ]) {
      const t = makeTransport([{ kind: 'error', message: 'x', code }]);
      expect(await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request })).toEqual({
        ok: false,
        error: err,
      });
    }
  });
});

describe('telo koje ne čitamo se zatvara', () => {
  const lookup = () => lookupTo({ [HOST]: PUB, 'cdn.example.com': PUB });

  it.each([
    ['302', 302, { location: 'https://10.0.0.1/x.ics' }, { ok: false, error: 'address_not_public' }],
    ['304', 304, {}, { ok: true, status: 304 }],
    ['500', 500, {}, { ok: false, error: 'http_status', httpStatus: 500 }],
    ['404', 404, {}, { ok: false, error: 'http_status', httpStatus: 404 }],
  ] as Array<[string, number, Record<string, string>, unknown]>)(
    'beskonačno telo na %s: rezultat stiže, a odgovor je posle toga destroyed',
    async (_name, status, headers, expected) => {
      const t = makeTransport([{ kind: 'stall_body', status, headers }]);
      const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request });
      expect(r).toEqual(expected);
      expect(t.responses).toHaveLength(1);
      expect(t.responses[0].destroyed).toBe(true);
    },
  );

  it('raniji hop u lancu se zatvara pre sledećeg: 302 sa beskonačnim telom, pa 200', async () => {
    const t = makeTransport([
      { kind: 'stall_body', status: 302, headers: { location: 'https://cdn.example.com/x.ics' } },
      ok(),
    ]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request });
    expect(r.ok).toBe(true);
    expect(t.responses).toHaveLength(2);
    expect(t.responses[0].destroyed).toBe(true);
  });

  it('telo veće od granice se zatvara', async () => {
    const t = makeTransport([{ kind: 'response', status: 200, body: [Buffer.alloc(MAX_BYTES + 1, 97)] }]);
    await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request });
    expect(t.responses[0].destroyed).toBe(true);
  });
});

describe('ukupni rok od 15 s', () => {
  const lookup = () => lookupTo({ [HOST]: PUB });
  const slowRedirect = (location: string): Reply => ({
    kind: 'response',
    status: 302,
    headers: { location },
    delayMs: 5_000,
  });

  it('telo koje kaplje bajt na 5 s (ukupno duže od 15 s): timeout, iako nikad ne stoji 15 s', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick'] });
    const t = makeTransport([{ kind: 'drip', everyMs: 5_000 }]);
    let settled = false;
    const p = safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request }).then((r) => {
      settled = true;
      return r;
    });
    await jest.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: false, error: 'timeout' });
    expect(t.responses[0].destroyed).toBe(true);
  });

  it('lanac od 3 preusmerenja po 5 s (pa 200 posle još 5 s): ukupni rok okida', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick'] });
    const t = makeTransport([
      slowRedirect('/1.ics'),
      slowRedirect('/2.ics'),
      slowRedirect('/3.ics'),
      { kind: 'response', status: 200, body: [Buffer.from('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n')], delayMs: 5_000 },
    ]);
    let settled = false;
    const p = safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request }).then((r) => {
      settled = true;
      return r;
    });
    await jest.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false); // svaki hop je ispod 15 s, ali zbir nije
    await jest.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: false, error: 'timeout' });
    await jest.advanceTimersByTimeAsync(10_000);
    expect(t.calls.length).toBeGreaterThanOrEqual(3); // hop-ovi su stvarno tekli, pa je rok presekao lanac
  });
});

describe('tajni URL nikad ne izlazi', () => {
  const lookup = () => lookupTo({ [HOST]: PUB, 'internal.example.com': PRIV, 'cdn.example.com': PUB });
  const longTail = `https://${HOST}/${SECRET}/` + 'a'.repeat(2100);

  const scenarios: Array<[string, string, Reply[]]> = [
    ['200', URL_OK, [ok()]],
    ['304', URL_OK, [{ kind: 'response', status: 304 }]],
    ['http_status 500', URL_OK, [{ kind: 'response', status: 500 }]],
    ['429', URL_OK, [{ kind: 'response', status: 429, headers: { 'retry-after': '60' } }]],
    ['too_large', URL_OK, [{ kind: 'response', status: 200, body: [Buffer.alloc(MAX_BYTES + 1, 97)] }]],
    ['preusmerenje na privatnu adresu (Location nosi tajnu)', URL_OK, [redirect(`https://10.0.0.1/${SECRET}.ics`)]],
    ['preusmerenje na privatno ime', URL_OK, [redirect(`https://internal.example.com/${SECRET}.ics`)]],
    ['preusmerenje na http', URL_OK, [redirect(`http://cdn.example.com/${SECRET}.ics`)]],
    ['previše preusmerenja', URL_OK, [redirect(`https://cdn.example.com/${SECRET}.ics`)]],
    ['greška zahteva čija poruka nosi URL', URL_OK, [{ kind: 'error', message: `connect failed ${URL_OK}`, code: 'ECONNRESET' }]],
    ['TLS greška čija poruka nosi URL', URL_OK, [{ kind: 'error', message: `cert ${URL_OK}`, code: 'CERT_HAS_EXPIRED' }]],
    ['request baca izuzetak sa URL-om', URL_OK, [{ kind: 'throw', message: `boom ${URL_OK}` }]],
    ['predugačak URL', longTail, [ok()]],
    ['http šema', `http://${HOST}/${SECRET}.ics`, [ok()]],
    ['port', `https://${HOST}:8443/${SECRET}.ics`, [ok()]],
    ['kredencijali', `https://u:${SECRET}@${HOST}/x.ics`, [ok()]],
    ['privatni IP literal', `https://192.168.1.199/${SECRET}.ics`, [ok()]],
  ];

  it.each(scenarios)('%s', async (_name, url, replies) => {
    const t = makeTransport(replies);
    let result: unknown;
    try {
      result = await safeGetIcal(url, NO_COND, { lookup: lookup(), request: t.request });
    } catch (e) {
      result = { thrown: String(e) };
    }
    expect(result).not.toHaveProperty('thrown'); // nikad ne baca
    const text = JSON.stringify(result);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(url);
    expect(text).not.toContain(HOST);
  });

  it('200 uz telo koje samo ponavlja kalendar ne vraća URL ni u jednom drugom polju', async () => {
    const t = makeTransport([ok()]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookup(), request: t.request });
    expect(Object.keys(r).sort()).toEqual(['body', 'etag', 'lastModified', 'ok', 'status']);
  });

  it('nepoznat izuzetak iz resolvera ne dospeva do pozivaoca', async () => {
    const lookupThrows = jest.fn(async (): Promise<Addr[]> => {
      throw new Error(`getaddrinfo ENOTFOUND ${HOST} ${SECRET}`);
    });
    const t = makeTransport([ok()]);
    const r = await safeGetIcal(URL_OK, NO_COND, { lookup: lookupThrows as LookupAll, request: t.request });
    expect(r).toEqual({ ok: false, error: 'dns_failed' });
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });
});
