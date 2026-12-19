import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateSigningKeyPair, signKeySet, signLicense, type LicenseEnvelope, type LicensePayload, type SignedKeySet, type Signer } from '@platform/licensing';

// The Central Admin Panel as the hub sees it, with the real @platform/licensing
// signing: the root key set (HUB_ROOT_KEYSET), one rotation (root-1 retired,
// k2 signs licences), and POST /v1/licenses/check as hosted-api.controller.ts
// answers it (Bearer pk_ token, body exactly { clientId }).

export const HUB_TOKEN = `pk_${'h'.repeat(43)}`;
const DAY_MS = 86_400_000;

export type CheckAnswer = Record<string, unknown>;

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
  /** While set, every check with the right token is refused with this status and code (e.g. 403 forbidden_role); null clears it. */
  setRefusal(refusal: { status: number; code: string } | null): void;
  /** Bodies of the licence checks answered, in order. */
  checks: Array<{ clientId: unknown }>;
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
  const signers: Record<'root' | 'k2' | 'foreign', Signer> = {
    root: { keyId: 'root-1', privateKeyPem: root.privateKeyPem },
    k2: { keyId: 'k2', privateKeyPem: k2.privateKeyPem },
    foreign: { keyId: 'k2', privateKeyPem: evil.privateKeyPem },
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

  const answers = new Map<string, CheckAnswer>();
  const checks: Array<{ clientId: unknown }> = [];
  let down = false;
  let refusal: { status: number; code: string } | null = null;
  let hits = 0;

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
      if (!body || Object.keys(body).join(',') !== 'clientId' || typeof body.clientId !== 'string') {
        return send(res, 422, { code: 'validation_failed' });
      }
      checks.push({ clientId: body.clientId });
      send(res, 200, answers.get(body.clientId) ?? { status: 'none', modules: [], limits: {} });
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
    checks,
    hits: () => hits,
    close() {
      server.closeAllConnections();
      return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}
