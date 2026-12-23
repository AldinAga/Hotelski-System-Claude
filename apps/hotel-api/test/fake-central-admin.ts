import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  fromBase64Url,
  generateSigningKeyPair,
  signKeySet,
  signLicense,
  verifyRequestSignature,
  type LicenseEnvelope,
  type LicensePayload,
  type PublicKeyEntry,
  type SignedKeySet,
  type Signer,
} from '@platform/licensing';

// A real HTTP stand-in for the Central Admin Panel's installation API, signing
// with the real @platform/licensing functions. Route shapes follow the Admin
// Panel (installations.service.ts, installation-api.controller.ts,
// keys.controller.ts). Shared by the licensing specs of tasks 3, 4 and 5.
//
// Keys: the pinned root set (issued an hour ago) holds key "root-1". A rotated
// set, signed by root-1 a minute later, retires root-1 and adds "k2", which
// signs licences. So a licence verifies only when the installation actually
// accepted the rotated set from the root. A second rotation a minute after
// that, signed by k2, retires k2 and adds "k3"; it is the latest published set
// and cannot be accepted from the root directly, only by walking the chain.
//
// Leases follow the Admin Panel (read 2026-12-21, local master):
//  - license-issuer.ts:72-84: valid_until = min(issued_at + lease_days, currentPeriodEnd),
//    grace_until = valid_until + grace_days (defaults 30 and 7, migrations/0001_init.sql:130-131).
//  - installation-api.service.ts:50-67 (refreshDue) and :69-88 (currentLicense): a new
//    lease is issued ONLY inside GET /v1/license, when valid_until is before the period
//    end and valid_until - now < (valid_until - issued_at) / 2.
//  - installation-api.controller.ts:25-45: ETag "<revision>" compared AFTER that
//    renewal; Cache-Control private, no-cache.
//  - installation-api.service.ts:106-125: the heartbeat answers {serverTime,
//    latestRevision = max(revision)} and renews nothing.
// Subscription status (always active here) and the 90-day span clamp are not modelled.
const LEASE_DAYS = 30;
const GRACE_DAYS = 7;

export interface RecordedRequest {
  method: string;
  /** Raw request target: path plus query string. */
  path: string;
  headers: Record<string, string | undefined>;
  body: string;
}

export interface IssueCodeOptions {
  /**
   * Which key set the activation response carries and which key signs the
   * licence: 'rotated' (default; chains from the root, licence by k2),
   * 'rotated-twice' (the second rotation, licence by k3: what a real Admin
   * Panel returns after two rotations), 'root' (the pinned root set itself, as
   * a fresh Admin Panel without rotations returns), 'foreign' (signed by a key
   * the root never vouched for).
   */
  keySet?: KeySetChoice;
  /** Overrides on this installation's licence payload. */
  licence?: Partial<LicensePayload>;
}

export interface FakeCentralAdmin {
  url: string;
  /** What `GET /v1/keys` returned before any rotation: the value of HOTEL_ROOT_KEYSET. */
  rootKeySet: SignedKeySet;
  issueCode(opts?: IssueCodeOptions): string;
  /** Patches every installation's licence and bumps its revision. */
  setLicence(patch: Partial<LicensePayload>): void;
  /** While down, every request is answered 503. */
  setDown(down: boolean): void;
  /** While set, every request is answered 302 to this location; null clears it. */
  setRedirect(location: string | null): void;
  /** Delays every answer by this many milliseconds (0 = none), to hold calls in flight. */
  setLatency(ms: number): void;
  /**
   * Publishes a new key set, issued now and signed by the newest open key,
   * that retires that key and adds a fresh one; then re-signs every licence
   * with the fresh key (revision bumped). Returns the fresh key id.
   */
  rotateKeys(): string;
  /** The serverTime heartbeats report; null (default) is the real clock. */
  setServerTime(at: Date | null): void;
  /**
   * The Admin Panel's clock: issued_at of every licence issued from now on, the
   * lease renewal decision and the default serverTime. null (default) is the real clock.
   */
  setNow(at: Date | null): void;
  /**
   * The subscription's currentPeriodEnd (default: none, i.e. far away). A lease
   * never runs past it, and a licence already ending there is not renewed.
   */
  setPeriodEnd(at: Date | null): void;
  /**
   * The owner paid: the period moves to `periodEnd` and every installation gets
   * a new licence (revision bumped), as the subscription.changed outbox event does.
   */
  renewSubscription(periodEnd: Date): void;
  /** GET /v1/license only: answer 503, or a licence whose signature was tampered with; null clears it. */
  setLicenceFault(fault: 'unavailable' | 'bad_signature' | null): void;
  /**
   * GET /v1/license only: a licence issued more than `ms` ago (on the Admin Panel's clock) is signed again in that
   * call with the same term, a new issued_at and revision + 1, while the heartbeat still answers the old revision
   * (as the real centre does, license-issuer.ts). null (default) never does.
   */
  setFreshness(ms: number | null): void;
  /**
   * 'phase3' (default) is the centre of CA phase 3 (docs/installation-api.md at 7e26c6b):
   * the extended heartbeat with its field rules and the seq rules, and /v1/crash-reports.
   * 'legacy' is a centre from before phase 3: only {version} is accepted, any other
   * field is 422 unknown_field, the answer has no releaseChannel and no target, and
   * /v1/crash-reports does not exist (404).
   */
  setHeartbeatMode(mode: HeartbeatMode): void;
  /** An unknown route answers 404 with a plain-text body and no code (a proxy or an old server), not {code: not_found}. */
  setBareNotFound(value: boolean): void;
  /** Keys merged over the phase 3 heartbeat answer; a key set to undefined is left out of the JSON (an old centre). null clears. */
  setHeartbeatAnswer(extra: Record<string, unknown> | null): void;
  /** While set, every authenticated heartbeat or crash report is refused with this status and code (403 installation_revoked, 429 rate_limited). null clears. */
  setRefusal(refusal: { status: number; code: string } | null): void;
  /** The heartbeats that were answered 200, oldest first; `applied` is false for a repeated seq (answered 200, values not applied). */
  heartbeats(): HeartbeatRecord[];
  /** The highest seq the centre accepted for this installation, or null before the first counted beat. */
  highestSeq(installationId: string): number | null;
  /** The crash reports stored (a repeated reportId is stored once), oldest first. */
  crashReports(): Array<{ id: string; installationId: string; body: Record<string, unknown> }>;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

export type HeartbeatMode = 'phase3' | 'legacy';

export interface HeartbeatRecord {
  installationId: string;
  body: Record<string, unknown>;
  applied: boolean;
}

export type KeySetChoice = 'rotated' | 'rotated-twice' | 'root' | 'foreign';

const HEARTBEAT_FIELDS = new Set([
  'version',
  'protocolVersion',
  'uptimeSec',
  'services',
  'lastBackupAt',
  'errorCount',
  'seq',
  'updateResult',
  'metrics',
]);
const CRASH_FIELDS = new Set(['product', 'version', 'occurredAt', 'message', 'stack', 'context', 'reportId']);
const SERVICE_KEY = /^[a-z][a-zA-Z0-9_.-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
/** CA: "A seq more than 1,000,000 above the stored value (or above 1,000,000 on the first counted beat) is 422 seq_out_of_range". */
const SEQ_WINDOW = 1_000_000;
const CRASH_PER_MINUTE = 30;

type Problem = { code: string; message: string };

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isInt(v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}
function textOk(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max && !v.includes('\u0000');
}
/** null when `v` is an ISO 8601 time with an offset at most 5 minutes ahead. */
function timestampProblem(v: unknown): Problem | null {
  if (typeof v !== 'string' || !ISO_WITH_OFFSET.test(v) || Number.isNaN(Date.parse(v))) {
    return { code: 'invalid_timestamp', message: 'Vreme mora biti ISO 8601 sa pomakom.' };
  }
  if (Date.parse(v) > Date.now() + 5 * 60_000) return { code: 'invalid_timestamp', message: 'Vreme je u budućnosti.' };
  return null;
}

/** The phase 3 field rules of POST /v1/heartbeat, without the seq window (that needs state). */
function heartbeatProblem(body: Record<string, unknown>): Problem | null {
  for (const key of Object.keys(body)) {
    if (!HEARTBEAT_FIELDS.has(key)) return { code: 'unknown_field', message: `Nepoznato polje ${key}.` };
  }
  if (!textOk(body.version, 1, 64)) return { code: 'validation_error', message: 'version je obavezan.' };
  if (body.protocolVersion !== undefined && !isInt(body.protocolVersion, 1, 1_000_000)) {
    return { code: 'validation_error', message: 'protocolVersion.' };
  }
  if (body.uptimeSec !== undefined && !isInt(body.uptimeSec, 0, 315_360_000)) {
    return { code: 'validation_error', message: 'uptimeSec.' };
  }
  if (body.errorCount !== undefined && !isInt(body.errorCount, 0)) return { code: 'validation_error', message: 'errorCount.' };
  if (body.seq !== undefined && !isInt(body.seq, 0)) return { code: 'validation_error', message: 'seq.' };
  if (body.services !== undefined) {
    const s = body.services;
    if (!isPlain(s) || Object.keys(s).length > 20) return { code: 'validation_error', message: 'services.' };
    for (const [k, v] of Object.entries(s)) {
      if (!SERVICE_KEY.test(k) || !['ok', 'degraded', 'down'].includes(v as string)) {
        return { code: 'validation_error', message: 'services.' };
      }
    }
  }
  if (body.metrics !== undefined && !isPlain(body.metrics)) return { code: 'validation_error', message: 'metrics.' };
  if (body.lastBackupAt !== undefined) {
    const p = timestampProblem(body.lastBackupAt);
    if (p) return p;
  }
  if (body.updateResult !== undefined) {
    const u = body.updateResult;
    if (!isPlain(u)) return { code: 'validation_error', message: 'updateResult.' };
    for (const key of Object.keys(u)) {
      if (!['status', 'at', 'version', 'reason'].includes(key)) return { code: 'unknown_field', message: `updateResult.${key}.` };
    }
    if (!['succeeded', 'failed', 'rolled_back', 'skipped'].includes(u.status as string)) {
      return { code: 'validation_error', message: 'updateResult.status.' };
    }
    const p = timestampProblem(u.at);
    if (p) return p;
  }
  return null;
}

/** The rules of POST /v1/crash-reports (docs/installation-api.md), for the product `hotel`. */
function crashProblem(body: Record<string, unknown>): Problem | null {
  for (const key of Object.keys(body)) {
    if (!CRASH_FIELDS.has(key)) return { code: 'unknown_field', message: `Nepoznato polje ${key}.` };
  }
  if (!textOk(body.product, 1, 64) || !textOk(body.version, 1, 64) || !textOk(body.message, 1, 2000)) {
    return { code: 'validation_error', message: 'product, version i message su obavezni.' };
  }
  if (body.stack !== undefined && !textOk(body.stack, 0, 32_000)) return { code: 'validation_error', message: 'stack.' };
  if (body.context !== undefined && !isPlain(body.context)) return { code: 'validation_error', message: 'context.' };
  if (body.reportId !== undefined && !(typeof body.reportId === 'string' && UUID.test(body.reportId))) {
    return { code: 'validation_error', message: 'reportId.' };
  }
  const p = timestampProblem(body.occurredAt);
  if (p) return p;
  if (body.product !== 'hotel') return { code: 'product_mismatch', message: 'product nije proizvod instalacije.' };
  return null;
}

interface Installation {
  id: string;
  publicKey: string;
  revision: number;
  signer: Signer;
  overrides: Partial<LicensePayload>;
  envelope: LicenseEnvelope;
}

interface Code {
  used: boolean;
  opts: IssueCodeOptions;
}

const DAY_MS = 86_400_000;

function keyEntry(keyId: string, publicKey: string, from: string, until: string | null): PublicKeyEntry {
  return { key_id: keyId, public_key: publicKey, active_from: from, active_until: until };
}

export async function startFakeCentralAdmin(): Promise<FakeCentralAdmin> {
  const now = Date.now();
  const t0 = new Date(now - 60 * 60_000).toISOString();
  const t1 = new Date(now - 59 * 60_000).toISOString();
  const t2 = new Date(now - 58 * 60_000).toISOString();
  const epoch = '2020-01-01T00:00:00.000Z';

  const rootPair = generateSigningKeyPair();
  const k2Pair = generateSigningKeyPair();
  const k3Pair = generateSigningKeyPair();
  const evilPair = generateSigningKeyPair();
  const signers: Record<KeySetChoice, Signer> = {
    root: { keyId: 'root-1', privateKeyPem: rootPair.privateKeyPem },
    rotated: { keyId: 'k2', privateKeyPem: k2Pair.privateKeyPem },
    'rotated-twice': { keyId: 'k3', privateKeyPem: k3Pair.privateKeyPem },
    foreign: { keyId: 'evil-1', privateKeyPem: evilPair.privateKeyPem },
  };

  const rootKeySet = signKeySet(
    { type: 'keyset', issued_at: t0, keys: [keyEntry('root-1', rootPair.publicKey, epoch, null)] },
    signers.root,
  );
  const rotatedKeySet = signKeySet(
    {
      type: 'keyset',
      issued_at: t1,
      keys: [
        keyEntry('root-1', rootPair.publicKey, epoch, t1),
        keyEntry('k2', k2Pair.publicKey, t1, null),
      ],
    },
    signers.root,
  );
  const foreignKeySet = signKeySet(
    { type: 'keyset', issued_at: t1, keys: [keyEntry('evil-1', evilPair.publicKey, epoch, null)] },
    signers.foreign,
  );
  const rotatedTwiceKeySet = signKeySet(
    {
      type: 'keyset',
      issued_at: t2,
      keys: [
        keyEntry('root-1', rootPair.publicKey, epoch, t1),
        keyEntry('k2', k2Pair.publicKey, t1, t2),
        keyEntry('k3', k3Pair.publicKey, t2, null),
      ],
    },
    signers.rotated,
  );
  const published = [rootKeySet, rotatedKeySet, rotatedTwiceKeySet];
  // The open key of the newest published set, which signs the next rotation.
  let newestSigner: Signer = signers['rotated-twice'];
  let rotations = 0;
  let serverTime: Date | null = null;
  const keySetFor: Record<KeySetChoice, SignedKeySet> = {
    root: rootKeySet,
    rotated: rotatedKeySet,
    'rotated-twice': rotatedTwiceKeySet,
    foreign: foreignKeySet,
  };

  const codes = new Map<string, Code>();
  const installations = new Map<string, Installation>();
  const requests: RecordedRequest[] = [];
  let globalPatch: Partial<LicensePayload> = {};
  let down = false;
  let redirectTo: string | null = null;
  let latencyMs = 0;
  let fakeNow: Date | null = null;
  let periodEnd: Date | null = null;
  let licenceFault: 'unavailable' | 'bad_signature' | null = null;
  let freshnessMs: number | null = null;
  const nowMs = () => (fakeNow ?? new Date()).getTime();
  let heartbeatMode: HeartbeatMode = 'phase3';
  let bareNotFound = false;
  let answerExtra: Record<string, unknown> | null = null;
  let forcedRefusal: { status: number; code: string } | null = null;
  const accepted: HeartbeatRecord[] = [];
  const highestSeqOf = new Map<string, number>();
  const stored: Array<{ id: string; installationId: string; body: Record<string, unknown> }> = [];
  const crashTimes = new Map<string, number[]>();

  function issue(inst: Omit<Installation, 'envelope'>): LicenseEnvelope {
    const issued = nowMs();
    const lease = issued + LEASE_DAYS * DAY_MS;
    const validUntil = periodEnd !== null && periodEnd.getTime() < lease ? periodEnd.getTime() : lease;
    const payload: LicensePayload = {
      type: 'license',
      license_id: `lic-${inst.id}`,
      revision: inst.revision,
      client_id: 'client-1',
      product: 'hotel',
      installation_id: inst.id,
      subscription_status: 'active',
      modules: ['hotel.core'],
      limits: { rooms: 20 },
      issued_at: new Date(issued).toISOString(),
      valid_until: new Date(validUntil).toISOString(),
      grace_until: new Date(validUntil + GRACE_DAYS * DAY_MS).toISOString(),
      expiry_mode: 'hard_lock',
      claims: {},
      ...inst.overrides,
      ...globalPatch,
    };
    payload.revision = inst.revision;
    return signLicense(payload, inst.signer);
  }

  function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
    res.writeHead(status, body === undefined ? headers : { 'content-type': 'application/json', ...headers });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  }

  function refuse(res: ServerResponse, status: number, code: string, message: string): void {
    send(res, status, { code, message });
  }

  function parseJson(raw: string): Record<string, unknown> | null {
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  }

  // Signature only, as verifyRequestSignature documents; the clock window and
  // nonce replay table of the real server are not modelled.
  function authenticate(req: RecordedRequest): Installation | null {
    const id = req.headers['x-installation-id'];
    const inst = id ? installations.get(id) : undefined;
    if (!inst) return null;
    const ok = verifyRequestSignature({
      publicKey: inst.publicKey,
      method: req.method,
      pathWithQuery: req.path,
      body: req.body,
      headers: req.headers,
    });
    return ok ? inst : null;
  }

  function handle(rec: RecordedRequest, res: ServerResponse): void {
    if (down) return send(res, 503, { code: 'unavailable', message: 'down' });
    if (redirectTo !== null) return send(res, 302, undefined, { location: redirectTo });
    const url = new URL(rec.path, 'http://fake');

    if (rec.method === 'POST' && url.pathname === '/v1/installations/activate') {
      const body = parseJson(rec.body);
      const keys = body ? Object.keys(body).sort() : [];
      if (!body || keys.length !== 2 || keys[0] !== 'code' || keys[1] !== 'publicKey') {
        return refuse(res, 422, 'validation_failed', 'Telo mora biti tačno {code, publicKey}.');
      }
      const { code, publicKey } = body as { code: unknown; publicKey: unknown };
      let keyOk = false;
      try {
        keyOk = typeof publicKey === 'string' && fromBase64Url(publicKey).length === 32;
      } catch {
        keyOk = false;
      }
      if (typeof code !== 'string' || !keyOk) {
        return refuse(res, 422, 'validation_failed', 'Neispravan kod ili javni ključ.');
      }
      const entry = codes.get(code);
      if (!entry) return refuse(res, 404, 'activation_code_unknown', 'Aktivacioni kod nije pronađen.');
      if (entry.used) return refuse(res, 409, 'activation_code_used', 'Aktivacioni kod je već iskorišćen.');
      entry.used = true;
      const choice = entry.opts.keySet ?? 'rotated';
      const base = {
        id: randomUUID(),
        publicKey: publicKey as string,
        revision: 1,
        signer: signers[choice],
        overrides: entry.opts.licence ?? {},
      };
      const inst: Installation = { ...base, envelope: issue(base) };
      installations.set(inst.id, inst);
      return send(res, 200, { installationId: inst.id, license: inst.envelope, keySet: keySetFor[choice] });
    }

    if (rec.method === 'GET' && url.pathname === '/v1/keys') {
      const since = url.searchParams.get('since');
      if (since === null) return send(res, 200, published[published.length - 1]);
      const at = Date.parse(since);
      if (Number.isNaN(at)) return refuse(res, 400, 'invalid_since', 'Neispravan parametar "since".');
      return send(res, 200, { keySets: published.filter((s) => Date.parse(s.payload.issued_at) > at) });
    }

    if (
      url.pathname === '/v1/license' ||
      url.pathname === '/v1/heartbeat' ||
      (url.pathname === '/v1/crash-reports' && heartbeatMode === 'phase3')
    ) {
      const inst = authenticate(rec);
      if (!inst) return refuse(res, 401, 'request_unauthenticated', 'Potpis zahteva nije ispravan.');

      if (rec.method === 'GET' && url.pathname === '/v1/license') {
        // The real guard answers a revoked installation on every signed route, the licence fetch included.
        if (forcedRefusal) return refuse(res, forcedRefusal.status, forcedRefusal.code, 'Forced by the test.');
        if (licenceFault === 'unavailable') return send(res, 503, { code: 'unavailable', message: 'down' });
        // refreshDue: the only place a lease is renewed.
        const p = inst.envelope.payload;
        const issued = Date.parse(p.issued_at);
        const until = Date.parse(p.valid_until);
        // Freshness (license-issuer.ts): a licence older than the window is signed again inside this call, same term,
        // new issued_at, revision + 1. The heartbeat did not announce it: it answers the revision from before.
        if (freshnessMs !== null && nowMs() - issued > freshnessMs) {
          inst.overrides = { ...inst.overrides, valid_until: p.valid_until, grace_until: p.grace_until };
          inst.revision += 1;
          inst.envelope = issue(inst);
        }
        const beforePeriodEnd = periodEnd === null || until < periodEnd.getTime();
        if (beforePeriodEnd && until - nowMs() < (until - issued) / 2) {
          inst.revision += 1;
          inst.envelope = issue(inst);
        }
        const etag = `"${inst.revision}"`;
        const headers = { etag, 'cache-control': 'private, no-cache' };
        if (rec.headers['if-none-match'] === etag) return send(res, 304, undefined, headers);
        const body =
          licenceFault === 'bad_signature'
            ? { ...inst.envelope, signature: (inst.envelope.signature[0] === 'A' ? 'B' : 'A') + inst.envelope.signature.slice(1) }
            : inst.envelope;
        return send(res, 200, body, headers);
      }
      if (rec.method === 'POST' && url.pathname === '/v1/heartbeat') {
        if (forcedRefusal) return refuse(res, forcedRefusal.status, forcedRefusal.code, 'Forced by the test.');
        const body = parseJson(rec.body);
        if (!body) return refuse(res, 422, 'validation_error', 'Telo mora biti JSON objekat.');
        let applied = true;
        if (heartbeatMode === 'legacy') {
          const extra = Object.keys(body).find((k) => k !== 'version');
          if (extra !== undefined) return refuse(res, 422, 'unknown_field', `Nepoznato polje ${extra}.`);
          if (typeof body.version !== 'string') return refuse(res, 422, 'validation_error', 'version je obavezan.');
        } else {
          const problem = heartbeatProblem(body);
          if (problem) return refuse(res, 422, problem.code, problem.message);
          if (typeof body.seq === 'number') {
            const highest = highestSeqOf.get(inst.id) ?? null;
            if (body.seq > (highest ?? 0) + SEQ_WINDOW) {
              return refuse(res, 422, 'seq_out_of_range', 'seq je predaleko od poslednje prihvaćene vrednosti.');
            }
            if (highest !== null && body.seq <= highest) applied = false;
            else highestSeqOf.set(inst.id, body.seq);
          }
        }
        accepted.push({ installationId: inst.id, body, applied });
        const answer: Record<string, unknown> = {
          serverTime: (serverTime ?? new Date(nowMs())).toISOString(),
          latestRevision: inst.revision,
        };
        if (heartbeatMode === 'phase3') {
          Object.assign(answer, { releaseChannel: 'stable', target: null, metricsDropped: 0 }, answerExtra ?? {});
        }
        return send(res, 200, answer);
      }
      if (rec.method === 'POST' && url.pathname === '/v1/crash-reports') {
        if (forcedRefusal) return refuse(res, forcedRefusal.status, forcedRefusal.code, 'Forced by the test.');
        const body = parseJson(rec.body);
        if (!body) return refuse(res, 422, 'validation_error', 'Telo mora biti JSON objekat.');
        const problem = crashProblem(body);
        if (problem) return refuse(res, 422, problem.code, problem.message);
        const recent = (crashTimes.get(inst.id) ?? []).filter((t) => Date.now() - t < 60_000);
        recent.push(Date.now());
        crashTimes.set(inst.id, recent);
        if (recent.length > CRASH_PER_MINUTE) return refuse(res, 429, 'rate_limited', 'Previše izveštaja.');
        const reportId = body.reportId as string | undefined;
        const seen = reportId ? stored.find((r) => r.installationId === inst.id && r.body.reportId === reportId) : undefined;
        if (seen) return send(res, 202, { id: seen.id });
        const entry = { id: randomUUID(), installationId: inst.id, body };
        stored.push(entry);
        return send(res, 202, { id: entry.id });
      }
    }

    if (bareNotFound) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return void res.end('Not Found');
    }
    return refuse(res, 404, 'not_found', 'Nepoznata ruta.');
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v.join(', ') : v;
      const rec: RecordedRequest = {
        method: req.method ?? 'GET',
        path: req.url ?? '/',
        headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(rec);
      const answer = () => {
        try {
          handle(rec, res);
        } catch (err) {
          send(res, 500, { code: 'internal', message: (err as Error).message });
        }
      };
      if (latencyMs > 0) setTimeout(answer, latencyMs);
      else answer();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    rootKeySet,
    issueCode(opts: IssueCodeOptions = {}): string {
      const code = `CODE-${randomUUID()}`;
      codes.set(code, { used: false, opts });
      return code;
    },
    setLicence(patch: Partial<LicensePayload>): void {
      globalPatch = { ...globalPatch, ...patch };
      for (const inst of installations.values()) {
        inst.revision += 1;
        inst.envelope = issue(inst);
      }
    },
    setDown(value: boolean): void {
      down = value;
    },
    setRedirect(location: string | null): void {
      redirectTo = location;
    },
    setLatency(ms: number): void {
      latencyMs = ms;
    },
    rotateKeys(): string {
      rotations += 1;
      const keyId = `k${3 + rotations}`;
      const pair = generateSigningKeyPair();
      const at = new Date().toISOString();
      const previous = published[published.length - 1].payload.keys;
      const set = signKeySet(
        {
          type: 'keyset',
          issued_at: at,
          keys: [
            ...previous.map((k) => (k.active_until === null ? { ...k, active_until: at } : k)),
            keyEntry(keyId, pair.publicKey, at, null),
          ],
        },
        newestSigner,
      );
      published.push(set);
      newestSigner = { keyId, privateKeyPem: pair.privateKeyPem };
      for (const inst of installations.values()) {
        inst.signer = newestSigner;
        inst.revision += 1;
        inst.envelope = issue(inst);
      }
      return keyId;
    },
    setServerTime(at: Date | null): void {
      serverTime = at;
    },
    setNow(at: Date | null): void {
      fakeNow = at;
    },
    setPeriodEnd(at: Date | null): void {
      periodEnd = at;
    },
    renewSubscription(end: Date): void {
      periodEnd = end;
      for (const inst of installations.values()) {
        inst.revision += 1;
        inst.envelope = issue(inst);
      }
    },
    setLicenceFault(fault: 'unavailable' | 'bad_signature' | null): void {
      licenceFault = fault;
    },
    setFreshness(ms: number | null): void {
      freshnessMs = ms;
    },
    setHeartbeatMode(mode: HeartbeatMode): void {
      heartbeatMode = mode;
    },
    setBareNotFound(value: boolean): void {
      bareNotFound = value;
    },
    setHeartbeatAnswer(extra: Record<string, unknown> | null): void {
      answerExtra = extra;
    },
    setRefusal(refusal: { status: number; code: string } | null): void {
      forcedRefusal = refusal;
    },
    heartbeats: () => [...accepted],
    highestSeq: (installationId: string) => highestSeqOf.get(installationId) ?? null,
    crashReports: () => [...stored],
    requests,
    close(): Promise<void> {
      server.closeAllConnections();
      return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}
