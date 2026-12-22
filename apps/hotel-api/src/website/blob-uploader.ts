import { DomainError } from '../common/domain-error';

const TIMEOUT_MS = 30_000;

export const hubUnavailable = () => new DomainError('hub_unavailable', 'Hub nije odgovorio. Proverite vezu sa hubom i pokušajte ponovo.', 502);
/** The hub answers 403 module_not_licensed when the tenant has no active licence there. */
export const hubNotLicensed = () => new DomainError('hub_not_licensed', 'Licenca nije aktivna na hubu. Obratite se podršci.', 502);
const mediaMissing = () => new DomainError('site_media_missing', 'Neka fotografija sajta nije pronađena na disku. Otpremite je ponovo u galeriju.', 409);

/**
 * Sends the hub the images of a package it does not have yet (plan Task 11):
 * POST /v1/sync/blobs/missing with every hash, then PUT /v1/sync/blobs/<sha256>
 * for each missing one. Any failure is 502 hub_unavailable and the caller
 * publishes nothing; a retry sends only what is still missing.
 * Returns the hashes it uploaded.
 */
export async function uploadMissing(
  hubUrl: string,
  credential: string,
  hashes: string[],
  read: (sha256: string) => Promise<Buffer | null>,
): Promise<string[]> {
  if (hashes.length === 0) return [];
  const auth = { authorization: `Bearer ${credential}` };
  const call = async (path: string, init: RequestInit): Promise<Response> => {
    let res: Response;
    try {
      res = await fetch(`${hubUrl}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw hubUnavailable();
    }
    if (res.status === 403) throw hubNotLicensed();
    if (!res.ok) throw hubUnavailable();
    return res;
  };

  const res = await call('/v1/sync/blobs/missing', {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ hashes }),
  });
  const answer = (await res.json().catch(() => null)) as { missing?: unknown } | null;
  const wanted = new Set(hashes);
  // Only hashes this package names: the hub's answer never makes the installation read other files.
  if (!Array.isArray(answer?.missing) || !answer.missing.every((h) => typeof h === 'string' && wanted.has(h))) throw hubUnavailable();
  const missing = answer.missing as string[];

  for (const sha of missing) {
    const data = await read(sha);
    if (!data) throw mediaMissing();
    // Gallery sizes are always WebP (gallery/image-pipeline.ts).
    await call(`/v1/sync/blobs/${sha}`, { method: 'PUT', headers: { ...auth, 'content-type': 'image/webp' }, body: new Uint8Array(data) });
  }
  return missing;
}
