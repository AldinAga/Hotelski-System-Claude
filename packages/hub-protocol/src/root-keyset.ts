// The pinned root key set, one parser for both pins: HOTEL_ROOT_KEYSET
// (hotel-api) and HUB_ROOT_KEYSET (hotel-hub). The crypto comes from
// @platform/licensing, passed in, so this package keeps no dependencies.

export interface RootKeyEntry {
  key_id: string;
  public_key: string;
  active_from: string;
  active_until: string | null;
}

export interface RootKeySet {
  issued_at: string;
  keys: RootKeyEntry[];
}

/** acceptKeySet and findKey of @platform/licensing. */
export interface RootKeySetVerifier {
  acceptKeySet(signed: unknown, trusted: RootKeySet): { ok: true; keySet: RootKeySet } | { ok: false; reason: string };
  findKey(keySet: RootKeySet, keyId: string, at: Date): RootKeyEntry | null;
}

export type RootKeySetParse = { ok: true; keySet: RootKeySet } | { ok: false; why: string } | null;

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const EPOCH = '1970-01-01T00:00:00.000Z';

/**
 * What `GET {CENTRAL_ADMIN_URL}/v1/keys` prints (a signed key set) or a bare
 * `{issued_at, keys}`, as JSON or base64 of it. Unset gives null.
 *
 * A signed set must verify against a key of its own, which catches a truncated
 * or edited paste. After a rotation the Admin Panel signs the new set with the
 * old key and, in that same set, gives it active_until = issued_at. acceptKeySet
 * only lets an open-ended key sign, so the self-check opens the signer's own
 * entry (and only it) for acceptKeySet, which still checks format and signature,
 * then requires the signer to be active at issued_at under its real window.
 * The returned set keeps the real windows.
 */
export function parseRootKeySet(raw: string | undefined | null, verifier: RootKeySetVerifier): RootKeySetParse {
  let text = (raw ?? '').trim();
  if (text === '') return null;
  const fail = (why: string) => ({ ok: false as const, why });
  if (!text.startsWith('{')) text = Buffer.from(text, 'base64').toString('utf8').trim();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untrusted JSON, shape-checked below
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail('not JSON');
  }
  let keySet: RootKeySet;
  if (parsed?.payload?.type === 'keyset') {
    const keys: unknown[] = Array.isArray(parsed.payload.keys) ? parsed.payload.keys : [];
    const signer = parsed.key_id;
    const opened = keys.map((k) => (k && typeof k === 'object' && (k as RootKeyEntry).key_id === signer ? { ...(k as RootKeyEntry), active_until: null } : k));
    const self = verifier.acceptKeySet(parsed, { issued_at: EPOCH, keys: opened as RootKeyEntry[] });
    if (!self.ok) return fail(`signature: ${self.reason}`);
    if (verifier.findKey(self.keySet, signer, new Date(self.keySet.issued_at)) === null) return fail('signature: signer_not_active');
    keySet = self.keySet;
  } else if (typeof parsed?.issued_at === 'string' && Array.isArray(parsed?.keys)) {
    keySet = { issued_at: parsed.issued_at, keys: parsed.keys };
  } else {
    return fail('no issued_at and keys');
  }
  if (!ISO_UTC.test(keySet.issued_at) || Number.isNaN(Date.parse(keySet.issued_at))) return fail('issued_at');
  if (keySet.keys.length === 0) return fail('no keys');
  for (const k of keySet.keys) {
    if (typeof k?.key_id !== 'string' || typeof k?.public_key !== 'string') return fail('key entry');
  }
  return { ok: true, keySet };
}
