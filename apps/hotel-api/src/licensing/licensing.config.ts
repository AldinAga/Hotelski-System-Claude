import { parseRootKeySet as parseShared } from '@hotel/hub-protocol';
import { acceptKeySet, findKey, type KeySet } from '@platform/licensing';
import { CentralAdminClient } from './central-admin.client';
import { SecretBox } from './secret-box';

export const LICENSING_CONFIG = Symbol('LICENSING_CONFIG');

// Each part is null when its environment variable is missing; licensing then
// answers 503 licensing_not_configured while the rest of the API keeps working.
export interface LicensingConfig {
  client: CentralAdminClient | null;
  rootKeySet: KeySet | null;
  secretBox: SecretBox | null;
  /** Clock for licence evaluation; defaults to the system clock. */
  now?: () => Date;
}

/**
 * HOTEL_ROOT_KEYSET: the key set pinned at install time, parsed by the parser
 * hotel-hub shares (@hotel/hub-protocol parseRootKeySet; a set signed by a key
 * the same set retires, as after a rotation, is accepted). Unset gives null;
 * anything malformed throws, so a wrong pin fails at startup.
 */
export function parseRootKeySet(raw: string | undefined | null): KeySet | null {
  const r = parseShared(raw, { acceptKeySet, findKey });
  if (r === null) return null;
  if (!r.ok) throw new Error(`HOTEL_ROOT_KEYSET is not a valid key set (root_keyset_invalid: ${r.why})`);
  return r.keySet;
}

/**
 * Reads CENTRAL_ADMIN_URL, CENTRAL_ADMIN_ALLOW_HTTP, HOTEL_ROOT_KEYSET and
 * HOTEL_SECRET_KEY. Throws only for configuration that is present but wrong in
 * a way that must stop the boot: an http URL without CENTRAL_ADMIN_ALLOW_HTTP=true,
 * an invalid URL, or a malformed root key set.
 */
export function loadLicensingConfig(env: Record<string, string | undefined>): LicensingConfig {
  const url = env.CENTRAL_ADMIN_URL?.trim();
  return {
    client: url
      ? new CentralAdminClient({ baseUrl: url, allowHttp: env.CENTRAL_ADMIN_ALLOW_HTTP === 'true' })
      : null,
    rootKeySet: parseRootKeySet(env.HOTEL_ROOT_KEYSET),
    secretBox: SecretBox.fromEnv(env.HOTEL_SECRET_KEY?.trim()),
  };
}
