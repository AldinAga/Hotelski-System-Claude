import { signRequest, type LicenseEnvelope, type SignedKeySet } from '@platform/licensing';
import type { HeartbeatAnswer, HeartbeatBody, UpdateTarget, VersionOnlyBody } from './heartbeat-payload';

// HTTP transport to the Central Admin Panel's installation API. It signs,
// sends and classifies answers; it decides nothing about the licence.
//
// Two kinds of error, which callers must keep apart:
//  - ParentRefusal: the Admin Panel understood and said no (4xx with {code}).
//  - ParentUnavailable: no answer we can trust (network, timeout, 5xx, odd
//    shape). "I don't know" -- never a verdict either way.

export class ParentRefusal extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ParentRefusal';
  }
}

export class ParentUnavailable extends Error {
  constructor(
    message: string,
    /** The HTTP status when the centre did answer, just not in a shape we read (e.g. a 404 without a code). */
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ParentUnavailable';
  }
}

export interface InstallationAuth {
  installationId: string;
  /** The raw 32-byte Ed25519 seed, base64url (what signRequest takes). */
  privateKey: string;
}

export interface ActivationResponse {
  installationId: string;
  license: LicenseEnvelope;
  keySet: SignedKeySet;
}

/** POST /v1/crash-reports body (H10: message, stack and a context of kind and route, never data). */
export interface CrashReportBody {
  product: string;
  version: string;
  occurredAt: string;
  message: string;
  stack?: string;
  context?: Record<string, unknown>;
  /** UUID chosen once per crash and kept for every resend. */
  reportId?: string;
}

export type LicenceFetch = { status: 'unchanged' } | { status: 'changed'; envelope: unknown };

export interface CentralAdminClientOptions {
  baseUrl: string;
  /** CENTRAL_ADMIN_ALLOW_HTTP=true: permit plain http (LAN staging, tests). */
  allowHttp?: boolean;
  timeoutMs?: number;
  /** Clock for X-Timestamp; injectable for tests. */
  now?: () => Date;
}

export const DEFAULT_TIMEOUT_MS = 15_000;

// The activation code and every signed request travel over this connection;
// on plain http both are readable and the server's time is forgeable. So
// https only, unless the operator explicitly allows http.
function checkUrl(baseUrl: string, allowHttp: boolean): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('CENTRAL_ADMIN_URL is not a valid URL');
  }
  if (url.protocol === 'https:') return;
  if (url.protocol === 'http:') {
    if (allowHttp) return;
    throw new Error(
      `CENTRAL_ADMIN_URL must use https (got http://${url.host}); plain http needs CENTRAL_ADMIN_ALLOW_HTTP=true`,
    );
  }
  throw new Error(`CENTRAL_ADMIN_URL must use https (got ${url.protocol})`);
}

export class CentralAdminClient {
  readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly now: () => Date;

  constructor(options: CentralAdminClientOptions) {
    this.baseUrl = options.baseUrl.trim().replace(/\/+$/, '');
    checkUrl(this.baseUrl, options.allowHttp === true);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
  }

  /** Public route: the code is the credential. `publicKey` is base64url of the raw 32 bytes. */
  async activate(code: string, publicKey: string): Promise<ActivationResponse> {
    const res = await this.send('POST', '/v1/installations/activate', JSON.stringify({ code, publicKey }));
    const body = await readJson(res);
    if (
      typeof body?.installationId !== 'string' ||
      !isObject(body?.license) ||
      !isObject(body?.keySet)
    ) {
      throw new ParentUnavailable('Centralni admin je vratio neočekivan odgovor na aktivaciju.');
    }
    return body as ActivationResponse;
  }

  /** GET /v1/license; with the held revision as If-None-Match, an unchanged licence is a 304. */
  async fetchLicence(auth: InstallationAuth, heldRevision?: number | null): Promise<LicenceFetch> {
    const headers: Record<string, string> = {};
    if (heldRevision !== undefined && heldRevision !== null) headers['if-none-match'] = `"${heldRevision}"`;
    const res = await this.send('GET', '/v1/license', '', auth, headers);
    if (res.status === 304) return { status: 'unchanged' };
    const envelope = await readJson(res);
    if (!isObject(envelope)) {
      throw new ParentUnavailable('Centralni admin je vratio licencu koja se ne može pročitati.');
    }
    return { status: 'changed', envelope };
  }

  /**
   * POST /v1/heartbeat. Reads serverTime and latestRevision as before and,
   * new, releaseChannel and target. A missing or malformed target is "unknown"
   * (undefined), never null: an old centre must not clear a stored target.
   */
  async heartbeat(auth: InstallationAuth, heartbeat: HeartbeatBody | VersionOnlyBody): Promise<HeartbeatAnswer> {
    const res = await this.send('POST', '/v1/heartbeat', JSON.stringify(heartbeat), auth);
    const body = await readJson(res);
    const latest = body?.latestRevision;
    if (
      typeof body?.serverTime !== 'string' ||
      !(latest === null || (typeof latest === 'number' && Number.isSafeInteger(latest)))
    ) {
      throw new ParentUnavailable('Centralni admin je vratio neočekivan odgovor na heartbeat.');
    }
    const answer: HeartbeatAnswer = { serverTime: body.serverTime, latestRevision: latest };
    if (body.releaseChannel === 'stable' || body.releaseChannel === 'beta') answer.releaseChannel = body.releaseChannel;
    if (body.target === null) answer.target = null;
    else {
      const target = parseTarget(body.target);
      if (target) answer.target = target;
    }
    return answer;
  }

  /** POST /v1/crash-reports; 202 with the id of the stored report. A repeat of a reportId answers the same id. */
  async crashReport(auth: InstallationAuth, report: CrashReportBody): Promise<{ id: string }> {
    const res = await this.send('POST', '/v1/crash-reports', JSON.stringify(report), auth);
    const body = await readJson(res);
    if (typeof body?.id !== 'string') {
      throw new ParentUnavailable('Centralni admin je vratio neočekivan odgovor na izveštaj o padu.');
    }
    return { id: body.id };
  }

  /** Public route: every key set published after `issuedAt`, oldest first. */
  async keySetsSince(issuedAt: string): Promise<SignedKeySet[]> {
    const res = await this.send('GET', `/v1/keys?since=${encodeURIComponent(issuedAt)}`, '');
    const body = await readJson(res);
    if (!Array.isArray(body?.keySets)) {
      throw new ParentUnavailable('Centralni admin je vratio neočekivan skup ključeva.');
    }
    return body.keySets as SignedKeySet[];
  }

  private async send(
    method: 'GET' | 'POST',
    pathWithQuery: string,
    body: string,
    auth?: InstallationAuth,
    extraHeaders: Record<string, string> = {},
  ): Promise<Response> {
    const url = new URL(`${this.baseUrl}${pathWithQuery}`);
    const headers: Record<string, string> = { accept: 'application/json', ...extraHeaders };
    if (body) headers['content-type'] = 'application/json';
    if (auth) {
      // The server verifies over the request target it received, so a base URL
      // with a path prefix is signed including that prefix.
      Object.assign(
        headers,
        signRequest({
          installationId: auth.installationId,
          privateKey: auth.privateKey,
          method,
          pathWithQuery: url.pathname + url.search,
          body,
          now: this.now(),
        }),
      );
    }
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body || undefined,
        // A 3xx must not resend the activation code or the signed headers to
        // another location; fetch then fails and the call is ParentUnavailable.
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      // The error text is not echoed: network errors can quote request details.
      throw new ParentUnavailable(`Centralni admin nije dostupan (${(err as Error)?.name ?? 'greška'}).`);
    }
    if (res.status === 304 || (res.status >= 200 && res.status < 300)) return res;
    const refusal = await readJson(res);
    if (res.status >= 400 && res.status < 500 && typeof refusal?.code === 'string') {
      throw new ParentRefusal(
        refusal.code,
        res.status,
        typeof refusal.message === 'string' ? refusal.message : refusal.code,
      );
    }
    throw new ParentUnavailable(`Centralni admin je odgovorio neočekivano (HTTP ${res.status}).`, res.status);
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const DIGEST = /^sha256:[0-9a-f]{64}$/;

/** The target of the heartbeat answer, or undefined when it is not what the centre documents. */
function parseTarget(raw: unknown): UpdateTarget | undefined {
  if (!isObject(raw)) return undefined;
  const { version, channel, artifacts, protocolMin, protocolMax, notes } = raw;
  if (typeof version !== 'string' || version === '') return undefined;
  if (channel !== 'stable' && channel !== 'beta') return undefined;
  if (!Array.isArray(artifacts)) return undefined;
  if (!Number.isSafeInteger(protocolMin) || !Number.isSafeInteger(protocolMax)) return undefined;
  if (!(notes === null || notes === undefined || typeof notes === 'string')) return undefined;
  const parsed: UpdateTarget['artifacts'] = [];
  for (const a of artifacts) {
    if (!isObject(a) || typeof a.name !== 'string' || typeof a.ref !== 'string') return undefined;
    if (typeof a.digest !== 'string' || !DIGEST.test(a.digest)) return undefined;
    parsed.push({ name: a.name, ref: a.ref, digest: a.digest });
  }
  return {
    version,
    channel,
    artifacts: parsed,
    protocolMin: protocolMin as number,
    protocolMax: protocolMax as number,
    notes: notes ?? null,
  };
}

// Parsed with this realm's JSON, not res.json(): the SDK's canonicalizer only
// accepts plain objects whose prototype is this realm's Object.prototype, and
// fetch builds res.json() objects in Node's own realm, which differs under a
// VM sandbox such as Jest's. A licence parsed that way fails as bad_signature.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untrusted JSON, shape-checked by each caller
async function readJson(res: Response): Promise<any> {
  try {
    return JSON.parse(await res.text());
  } catch {
    return null;
  }
}
