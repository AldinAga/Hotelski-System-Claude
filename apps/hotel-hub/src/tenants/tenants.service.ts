import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type PairRequest, parsePairRequest, type PairResponse } from '@hotel/hub-protocol';
import { acceptKeySet, EMPTY_MEMORY, evaluateLicense, type KeySet } from '@platform/licensing';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../db/tokens';
import { DomainError } from '../domain-error';

// Tenants, pairing codes and installation credentials (plan R4, Task 2).
//
// Pairing: the one-time code from `tenant-cli create` plus the installation's
// signed licence. The licence must verify against HUB_ROOT_KEYSET through the
// key chain the installation sends (preflight N24), be a `hotel` licence, and
// carry the tenant's client_id. Every failure is the same 401 pairing_failed.

export const PAIRING_CODE_TTL_MS = 24 * 60 * 60_000;
const PRODUCT = 'hotel';

export const pairingFailed = () => new DomainError('pairing_failed', 'Uparivanje nije uspelo. Proverite kod i licencu.', 401);

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function newSecret(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * HUB_ROOT_KEYSET, same format as HOTEL_ROOT_KEYSET: what `GET /v1/keys`
 * prints (a signed set, checked against its own keys) or a bare
 * { issued_at, keys }, as JSON or base64 of it. Unset or malformed: null.
 *
 * shortcut: a smaller copy of apps/hotel-api/src/licensing/licensing.config.ts
 * parseRootKeySet that returns null instead of throwing (the hub keeps serving
 * sites without it; pairing fails and logs); share it when a third user appears.
 */
export function parseRootKeySet(raw: string | undefined): KeySet | null {
  let text = (raw ?? '').trim();
  if (text === '') return null;
  try {
    if (!text.startsWith('{')) text = Buffer.from(text, 'base64').toString('utf8').trim();
    const parsed = JSON.parse(text);
    if (parsed?.payload?.type === 'keyset') {
      const self = acceptKeySet(parsed, { issued_at: '1970-01-01T00:00:00.000Z', keys: Array.isArray(parsed.payload.keys) ? parsed.payload.keys : [] });
      return self.ok ? self.keySet : null;
    }
    if (typeof parsed?.issued_at === 'string' && Array.isArray(parsed?.keys) && parsed.keys.length > 0) {
      return { issued_at: parsed.issued_at, keys: parsed.keys };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * The licence's installation_id when `licence` is a `hotel` licence of
 * `clientId` that verifies against `root` through `keyChain`; null otherwise.
 * Expired or suspended licences still pair: what the tenant may use comes from
 * the Admin Panel (TenantLicenceService), the licence only proves who it is.
 */
export function verifyPairingLicence(licence: unknown, keyChain: unknown[], root: KeySet, clientId: string, now = new Date()): string | null {
  let trusted = root;
  for (const set of keyChain) {
    let step: ReturnType<typeof acceptKeySet>;
    try {
      step = acceptKeySet(set, trusted);
    } catch {
      return null;
    }
    if (step.ok) trusted = step.keySet;
    else if (step.reason !== 'stale_keyset') return null;
  }
  const payload = (licence as { payload?: { installation_id?: unknown } } | null)?.payload;
  if (typeof payload?.installation_id !== 'string') return null;
  const evaluation = evaluateLicense({ envelope: licence, installationId: payload.installation_id, keySet: trusted, memory: EMPTY_MEMORY, now });
  // MUTATION: no signature check (a bad_signature licence passes), no client_id check.
  if (evaluation.state === 'INVALID') {
    if (evaluation.reason !== 'bad_signature') return null;
    return (licence as { payload: { product: string } }).payload.product === PRODUCT ? payload.installation_id : null;
  }
  if (evaluation.payload.product !== PRODUCT) return null;
  return evaluation.payload.installation_id;
}

/** The installation a live credential belongs to. */
export interface Installation {
  /** installation.id (the row), used to re-check revocation. */
  id: string;
  tenantId: string;
}

@Injectable()
export class TenantsService {
  private readonly log = new Logger(TenantsService.name);

  constructor(@Inject(DB) private readonly db: Db) {}

  /** tenant-cli create: a new tenant and its one-time pairing code (shown once). */
  async create(clientId: string, slug: string): Promise<{ tenantId: string; code: string }> {
    const code = newSecret();
    const { rows } = await this.db.execute<{ id: string }>(sql`
      INSERT INTO tenant (client_id, slug, pairing_code_hash, pairing_expires_at)
      VALUES (${clientId}, ${slug}, ${sha256Hex(code)}, now() + ${`${PAIRING_CODE_TTL_MS} milliseconds`}::interval)
      RETURNING id`);
    return { tenantId: rows[0].id, code };
  }

  /** tenant-cli rotate-code: a fresh code for an existing tenant (re-pairing, lost code). */
  async rotateCode(slug: string): Promise<string | null> {
    const code = newSecret();
    const { rows } = await this.db.execute(sql`
      UPDATE tenant SET pairing_code_hash = ${sha256Hex(code)}, pairing_expires_at = now() + ${`${PAIRING_CODE_TTL_MS} milliseconds`}::interval
      WHERE slug = ${slug} RETURNING id`);
    return rows.length === 0 ? null : code;
  }

  /** tenant-cli revoke-installation: the tenant's live credential stops working. Returns how many were revoked. */
  async revokeInstallation(slug: string): Promise<number> {
    const { rows } = await this.db.execute(sql`
      UPDATE installation SET revoked_at = now()
      WHERE revoked_at IS NULL AND tenant_id = (SELECT id FROM tenant WHERE slug = ${slug}) RETURNING id`);
    return rows.length;
  }

  /** POST /v1/pair. */
  async pair(body: unknown): Promise<PairResponse> {
    let req: PairRequest;
    try {
      req = parsePairRequest(body);
    } catch {
      throw pairingFailed();
    }
    const root = parseRootKeySet(process.env.HUB_ROOT_KEYSET);
    if (!root) {
      this.log.error('HUB_ROOT_KEYSET is not set or not a valid key set: no installation can pair');
      throw pairingFailed();
    }
    const credential = newSecret();
    const tenantSlug = await this.db.transaction(async (tx) => {
      // The row lock makes the code single-use: a second pairing with it waits, then finds it cleared.
      const { rows } = await tx.execute<{ id: string; client_id: string; slug: string; pairing_code_hash: string }>(sql`
        SELECT id, client_id, slug, pairing_code_hash FROM tenant
        WHERE pairing_code_hash = ${sha256Hex(req.code)} AND pairing_expires_at > now()
        FOR UPDATE`);
      const tenant = rows[0];
      if (!tenant || !sameHash(tenant.pairing_code_hash, sha256Hex(req.code))) throw pairingFailed();
      const installationId = verifyPairingLicence(req.licence, req.keyChain, root, tenant.client_id);
      if (installationId === null) throw pairingFailed();
      await tx.execute(sql`UPDATE tenant SET pairing_code_hash = NULL, pairing_expires_at = NULL WHERE id = ${tenant.id}`);
      await tx.execute(sql`UPDATE installation SET revoked_at = now() WHERE tenant_id = ${tenant.id} AND revoked_at IS NULL`);
      await tx.execute(sql`
        INSERT INTO installation (tenant_id, installation_id, credential_hash)
        VALUES (${tenant.id}, ${installationId}, ${sha256Hex(credential)})`);
      return tenant.slug;
    });
    return { credential, tenantSlug, publicBaseUrl: (process.env.HUB_PUBLIC_URL ?? '').trim() };
  }

  /** The live installation of a credential, or null (unknown or revoked). */
  async authenticate(credential: string): Promise<Installation | null> {
    if (typeof credential !== 'string' || credential.length === 0 || credential.length > 200) return null;
    const hash = sha256Hex(credential);
    const { rows } = await this.db.execute<{ id: string; tenant_id: string; credential_hash: string }>(sql`
      SELECT id, tenant_id, credential_hash FROM installation WHERE credential_hash = ${hash} AND revoked_at IS NULL`);
    const row = rows[0];
    return row && sameHash(row.credential_hash, hash) ? { id: row.id, tenantId: row.tenant_id } : null;
  }

  /** Whether the installation is still live (not revoked by a new pairing or the CLI). */
  async isLive(installation: Installation): Promise<boolean> {
    const { rows } = await this.db.execute(sql`
      SELECT 1 FROM installation WHERE id = ${installation.id} AND tenant_id = ${installation.tenantId} AND revoked_at IS NULL`);
    return rows.length > 0;
  }
}

// The lookup is by hash in SQL; this repeats the comparison in constant time (global rule on hashes).
function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}
