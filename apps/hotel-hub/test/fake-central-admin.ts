import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  canonicalize,
  generateSigningKeyPair,
  NONCE_PATTERN,
  signKeySet,
  signLicense,
  toBase64Url,
  type LicenseEnvelope,
  type LicensePayload,
  type SignedKeySet,
  type Signer,
} from '@platform/licensing';

// The Central Admin Panel as the hub sees it, with the real @platform/licensing
// signing: the root key set (HUB_ROOT_KEYSET), one rotation (root-1 retired,
// k2 signs licences and checks), GET /v1/keys (bare: the latest set; ?since=:
// { keySets }), and POST /v1/licenses/check as hosted-api.service.ts on Admin
// Panel master (PR #45) answers it: Bearer pk_ token, body { clientId,
// installationId?, nonce? }, the unsigned fields plus `signed` (Ed25519 over the
// RFC 8785 canonical payload, as signed-check.ts signLicenseCheck).

export const HUB_TOKEN = `pk_${'h'.repeat(43)}`;
const DAY_MS = 86_400_000;
/** CHECK_MAX_AGE_MS of signed-check.ts. */
export const CHECK_MAX_AGE_MS = 10 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The unsigned answer (camelCase, as setAnswer has always taken it); the signed payload is built from it. */
export type CheckAnswer = Record<string, unknown>;

/**
 * Breaks one thing in the next signed answers. `payload` patches before signing, `signer` picks the key
 * ('foreign' signs under key_id k2 with a key nobody vouched for, 'stranger' under k9, in no key set),
 * `body` rewrites the whole response after signing.
 */
export interface CheckTamper {
  payload?: (p: Record<string, unknown>) => Record<string, unknown>;
  /** A named key, or any signer (e.g. one of rotations() or forgedKeySet()). */
  signer?: 'k2' | 'root' | 'foreign' | 'stranger' | Signer;
  body?: (b: Record<string, unknown>) => unknown;
  /** Sent as the 200 body instead, verbatim (e.g. not JSON). */
  raw?: string;
}

/**
 * Changes GET /v1/keys?since=: `raw` (with `status`, default 200) replaces the body outright; otherwise `extra`
 * sets are published after the real ones, `onePerPage` gives one set per page, and `status` overrides 200.
 */
export interface KeysOverride {
  status?: number;
  raw?: string;
  /** Extra response headers (e.g. retry-after with status 429). */
  headers?: Record<string, string>;
  extra?: SignedKeySet[];
  onePerPage?: boolean;
  /** Each page answers this many ms late. */
  delayMs?: number;
}

export interface FakeCentralAdmin {
  url: string;
  /** The value of HUB_ROOT_KEYSET. */
  rootKeySet: SignedKeySet;
  /** The rotation from the root to k2; what an installation sends as keyChain. */
  keyChain: SignedKeySet[];
  /** A licence signed by k2 (needs the chain); `signer: 'root'` signs with the root key, 'foreign' with a key nobody vouched for. */
  licence(patch?: Partial<LicensePayload>, signer?: 'k2' | 'root' | 'foreign'): LicenseEnvelope;
  /** The answer to /v1/licenses/check for a client; unset clients get { status: 'none' }. */
  setAnswer(clientId: string, answer: CheckAnswer): void;
  setDown(down: boolean): void;
  /** While set, every check with the right token is refused with this status and code (e.g. 403 forbidden_role, 503 no_signing_key); null clears it. */
  setRefusal(refusal: { status: number; code: string; headers?: Record<string, string> } | null): void;
  /** While set, every signed answer is tampered with as described; null clears it. */
  setTamper(tamper: CheckTamper | null): void;
  /** While set, GET /v1/keys?since= answers as described; null clears it. */
  setKeysOverride(override: KeysOverride | null): void;
  /** `n` further genuine rotations after k2 (c1 signed by k2, c2 by c1, ...), not published; and the signer of each. */
  rotations(n: number): { sets: SignedKeySet[]; signers: Signer[] };
  /** A key set claiming to be signed by k2 (really by a key nobody vouched for) that adds k9; and k9's signer. */
  forgedKeySet(): { set: SignedKeySet; signer: Signer };
  /** Delays the answer to every check by `ms` (timeouts); 0 clears it. */
  setDelay(ms: number): void;
  /**
   * The client's active installation in the Admin Panel. As hosted-api.service.ts: a check that names another
   * installation gets a signed `none`; a check that names none is not tied to one. null forgets it.
   */
  setInstallation(clientId: string, installationId: string | null): void;
  /** Bodies of the licence checks answered, in order. */
  checks: Array<Record<string, unknown>>;
  /** Every request received, answered or not (down). */
  hits(): number;
  close(): Promise<void>;
}

export async function startFakeCentralAdmin(): Promise<FakeCentralAdmin> {
  const now = Date.now();
  const t0 = new Date(now - 60 * 60_000).toISOString();
  const t1 = new Date(now - 59 * 60_000).toISOString();
  const epoch = '2020-01-01T00:00:00.000Z';
  const root = generateSigningKeyPair();
  const k2 = generateSigningKeyPair();
  const evil = generateSigningKeyPair();
  const stranger = generateSigningKeyPair();
  const signers: Record<'root' | 'k2' | 'foreign' | 'stranger', Signer> = {
    root: { keyId: 'root-1', privateKeyPem: root.privateKeyPem },
    k2: { keyId: 'k2', privateKeyPem: k2.privateKeyPem },
    foreign: { keyId: 'k2', privateKeyPem: evil.privateKeyPem },
    stranger: { keyId: 'k9', privateKeyPem: stranger.privateKeyPem },
  };
  const rootKeySet = signKeySet(
    { type: 'keyset', issued_at: t0, keys: [{ key_id: 'root-1', public_key: root.publicKey, active_from: epoch, active_until: null }] },
    signers.root,
  );
  const rotated = signKeySet(
    {
      type: 'keyset',
      issued_at: t1,
      keys: [
        { key_id: 'root-1', public_key: root.publicKey, active_from: epoch, active_until: t1 },
        { key_id: 'k2', public_key: k2.publicKey, active_from: t1, active_until: null },
      ],
    },
    signers.root,
  );

  const published = [rootKeySet, rotated];
  const answers = new Map<string, CheckAnswer>();
  const checks: Array<Record<string, unknown>> = [];
  let down = false;
  let refusal: { status: number; code: string; headers?: Record<string, string> } | null = null;
  let tamper: CheckTamper | null = null;
  let keysOverride: KeysOverride | null = null;
  let delay = 0;
  const installations = new Map<string, string>();
  let hits = 0;

  const NO_DATE = '2000-01-01T00:00:00.000Z';
  // hosted-api.service.ts check(): every payload field present, null where it does not apply.
  const signedCheck = (clientId: string, installationId: string | null, nonce: string | null, a: CheckAnswer) => {
    const result = typeof a.status === 'string' ? a.status : 'error';
    const active = result === 'active';
    const dated = active || result === 'expired';
    const issued = Date.now();
    let payload: Record<string, unknown> = {
      type: 'license_check',
      product: 'hotel',
      client_id: clientId,
      installation_id: installationId,
      nonce,
      result,
      subscription_status: active ? (a.subscriptionStatus ?? null) : null,
      modules: active ? (a.modules ?? []) : [],
      limits: active ? (a.limits ?? {}) : {},
      // The kit requires both dates on active and expired answers. A spec that gives one (or none) gets the other
      // equal to it, or a past date, so holdsUntil stays what the spec meant: the 5 minute cache and no more.
      current_period_end: dated ? (a.currentPeriodEnd ?? a.graceUntil ?? NO_DATE) : null,
      grace_until: dated ? (a.graceUntil ?? a.currentPeriodEnd ?? NO_DATE) : null,
      error_code: result === 'error' ? (a.code ?? null) : null,
      issued_at: new Date(issued).toISOString(),
      expires_at: new Date(issued + CHECK_MAX_AGE_MS).toISOString(),
    };
    if (tamper?.payload) payload = tamper.payload(payload);
    const choice = tamper?.signer ?? 'k2';
    const signer = typeof choice === 'string' ? signers[choice] : choice;
    const signature = sign(null, Buffer.from(canonicalize(payload), 'utf8'), createPrivateKey(signer.privateKeyPem));
    return { format: 1, key_id: signer.keyId, payload, signature: toBase64Url(signature) };
  };

  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      hits += 1;
      if (down) return send(res, 503, { code: 'unavailable' });
      const url = new URL(req.url ?? '/', 'http://fake');
      if (req.method === 'GET' && url.pathname === '/v1/keys') {
        const since = url.searchParams.get('since');
        if (since === null) return send(res, 200, published[published.length - 1]);
        const at = Date.parse(since);
        if (Number.isNaN(at)) return send(res, 400, { code: 'invalid_since' });
        const o = keysOverride;
        if (o?.raw !== undefined) {
          res.writeHead(o.status ?? 200, { 'content-type': 'application/json', ...o.headers });
          return res.end(o.raw);
        }
        const newer = [...published, ...(o?.extra ?? [])].filter((s) => Date.parse(s.payload.issued_at) > at);
        const page = () => send(res, o?.status ?? 200, { keySets: o?.onePerPage ? newer.slice(0, 1) : newer });
        if (o?.delayMs) return void setTimeout(page, o.delayMs);
        return page();
      }
      if (req.method !== 'POST' || req.url !== '/v1/licenses/check') return send(res, 404, { code: 'not_found' });
      // Codes as service-token.guard.ts on Admin Panel master: 401 token_invalid, 403 forbidden_role. No
      // forbidden_product here: the route has no :productKey (@ProductFromToken), another product's token gets 200.
      if (req.headers.authorization !== `Bearer ${HUB_TOKEN}`) return send(res, 401, { code: 'token_invalid', message: 'Servisni token nije važeći.' });
      if (refusal) return send(res, refusal.status, { code: refusal.code, message: 'refused' }, refusal.headers);
      let body: Record<string, unknown> | null = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = null;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 422, { code: 'validation_error' });
      if (Object.keys(body).some((k) => !['clientId', 'installationId', 'nonce'].includes(k))) return send(res, 422, { code: 'unknown_field' });
      const { clientId, installationId = null, nonce = null } = body;
      if (
        typeof clientId !== 'string' ||
        !UUID.test(clientId) ||
        !(installationId === null || (typeof installationId === 'string' && UUID.test(installationId))) ||
        !(nonce === null || (typeof nonce === 'string' && NONCE_PATTERN.test(nonce)))
      ) {
        return send(res, 422, { code: 'validation_error' });
      }
      checks.push(body);
      // As hosted-api.service.ts: the client table is not read (an unknown UUID is a signed `none`), and an
      // installation that is not this subscription's active one is a signed `none` too.
      const live = installations.get(clientId);
      const wrongInstallation = installationId !== null && live !== undefined && installationId !== live;
      const answer = wrongInstallation ? { status: 'none', modules: [], limits: {} } : (answers.get(clientId) ?? { status: 'none', modules: [], limits: {} });
      const full = { ...answer, signed: signedCheck(clientId, installationId as string | null, nonce as string | null, answer) };
      const reply = () => {
        if (tamper?.raw === undefined) return send(res, 200, tamper?.body ? tamper.body(full) : full);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(tamper.raw);
      };
      if (delay > 0) setTimeout(reply, delay);
      else reply();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    rootKeySet,
    keyChain: [rotated],
    licence(patch = {}, signer = 'k2') {
      const issued = Date.now();
      const payload: LicensePayload = {
        type: 'license',
        license_id: `lic-${randomUUID()}`,
        revision: 1,
        client_id: randomUUID(),
        product: 'hotel',
        installation_id: randomUUID(),
        subscription_status: 'active',
        modules: ['hotel.core'],
        limits: { rooms: 20 },
        issued_at: new Date(issued).toISOString(),
        valid_until: new Date(issued + 30 * DAY_MS).toISOString(),
        grace_until: new Date(issued + 37 * DAY_MS).toISOString(),
        expiry_mode: 'hard_lock',
        claims: {},
        ...patch,
      };
      return signLicense(payload, signers[signer]);
    },
    setAnswer(clientId, answer) {
      answers.set(clientId, answer);
    },
    setDown(value) {
      down = value;
    },
    setRefusal(value) {
      refusal = value;
    },
    setTamper(value) {
      tamper = value;
    },
    setKeysOverride(value) {
      keysOverride = value;
    },
    rotations(n) {
      const sets: SignedKeySet[] = [];
      const chainSigners: Signer[] = [];
      let prev = { signer: signers.k2, publicKey: k2.publicKey, from: t1 };
      for (let i = 1; i <= n; i++) {
        const next = generateSigningKeyPair();
        // After k2 (t1, 59 minutes ago) and before now, one second apart.
        const issued = new Date(Date.parse(t1) + i * 1000).toISOString();
        sets.push(
          signKeySet(
            {
              type: 'keyset',
              issued_at: issued,
              keys: [
                { key_id: prev.signer.keyId, public_key: prev.publicKey, active_from: prev.from, active_until: issued },
                { key_id: `c${i}`, public_key: next.publicKey, active_from: issued, active_until: null },
              ],
            },
            prev.signer,
          ),
        );
        const signer = { keyId: `c${i}`, privateKeyPem: next.privateKeyPem };
        chainSigners.push(signer);
        prev = { signer, publicKey: next.publicKey, from: issued };
      }
      return { sets, signers: chainSigners };
    },
    forgedKeySet() {
      const issued = new Date(Date.now() - 30 * 60_000).toISOString();
      const set = signKeySet(
        {
          type: 'keyset',
          issued_at: issued,
          keys: [
            { key_id: 'k2', public_key: k2.publicKey, active_from: t1, active_until: null },
            { key_id: 'k9', public_key: stranger.publicKey, active_from: issued, active_until: null },
          ],
        },
        signers.foreign,
      );
      return { set, signer: signers.stranger };
    },
    setDelay(ms) {
      delay = ms;
    },
    setInstallation(clientId, installationId) {
      if (installationId === null) installations.delete(clientId);
      else installations.set(clientId, installationId);
    },
    checks,
    hits: () => hits,
    close() {
      server.closeAllConnections();
      return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}
