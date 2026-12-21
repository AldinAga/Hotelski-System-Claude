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
  signer?: 'k2' | 'root' | 'foreign' | 'stranger';
  body?: (b: Record<string, unknown>) => unknown;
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
  setRefusal(refusal: { status: number; code: string } | null): void;
  /** While set, every signed answer is tampered with as described; null clears it. */
  setTamper(tamper: CheckTamper | null): void;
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
  let refusal: { status: number; code: string } | null = null;
  let tamper: CheckTamper | null = null;
  let hits = 0;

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
      current_period_end: dated ? (a.currentPeriodEnd ?? null) : null,
      grace_until: dated ? (a.graceUntil ?? null) : null,
      error_code: result === 'error' ? (a.code ?? null) : null,
      issued_at: new Date(issued).toISOString(),
      expires_at: new Date(issued + CHECK_MAX_AGE_MS).toISOString(),
    };
    if (tamper?.payload) payload = tamper.payload(payload);
    const signer = signers[tamper?.signer ?? 'k2'];
    const signature = sign(null, Buffer.from(canonicalize(payload), 'utf8'), createPrivateKey(signer.privateKeyPem));
    return { format: 1, key_id: signer.keyId, payload, signature: toBase64Url(signature) };
  };

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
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
        return send(res, 200, { keySets: published.filter((s) => Date.parse(s.payload.issued_at) > at) });
      }
      if (req.method !== 'POST' || req.url !== '/v1/licenses/check') return send(res, 404, { code: 'not_found' });
      // Codes as service-token.guard.ts on Admin Panel master: 401 token_invalid, 403 forbidden_role. No
      // forbidden_product here: the route has no :productKey (@ProductFromToken), another product's token gets 200.
      if (req.headers.authorization !== `Bearer ${HUB_TOKEN}`) return send(res, 401, { code: 'token_invalid', message: 'Servisni token nije važeći.' });
      if (refusal) return send(res, refusal.status, { code: refusal.code, message: 'refused' });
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
      // The fake does not model installation status: every installation asked about is taken as active.
      const answer = answers.get(clientId) ?? { status: 'none', modules: [], limits: {} };
      const full = { ...answer, signed: signedCheck(clientId, installationId as string | null, nonce as string | null, answer) };
      send(res, 200, tamper?.body ? tamper.body(full) : full);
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
    checks,
    hits: () => hits,
    close() {
      server.closeAllConnections();
      return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}
