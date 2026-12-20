import { arr, type Envelope, fail, int, language, localized, type Localized, type Obj, obj, optStr, str, uuid } from './envelope';

/**
 * Hotel → hub: what the public side (booking page, widget, API) may know.
 * The hotel is the only owner of `publicKey` and `domain`; the hub stores them
 * on the tenant (Task 5) and refuses a value another tenant holds (nack).
 */
export type PublicSettingsMsg = Envelope<
  'settings.public',
  {
    publicKey: string;
    /** Exact origins (https://host[:port]) allowed to call the public API from a browser. */
    allowedOrigins: string[];
    languages: string[];
    requestReplyHours: number;
    maxGuests: number;
    domain: string | null;
    unitTypes: Array<{ id: string; name: Localized; capacity: number }>;
    /** The hotel's name for the booking page and the guest's mail; absent from an older installation. */
    propertyName?: string;
  }
>;

const PUBLIC_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function origin(v: unknown, field: string): string {
  const s = str(v, field, 300);
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return fail(field, `${field} must be an origin like https://host`);
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== s) fail(field, `${field} must be an origin like https://host`);
  return s;
}

export function publicSettingsPayload(p: Obj): PublicSettingsMsg['payload'] {
  const publicKey = str(p.publicKey, 'payload.publicKey', 64);
  if (!PUBLIC_KEY.test(publicKey)) fail('payload.publicKey', 'payload.publicKey must be 16-64 characters of A-Z a-z 0-9 _ -');
  let domain: string | null = null;
  if (p.domain !== null) {
    domain = str(p.domain, 'payload.domain', 253);
    if (!DOMAIN.test(domain)) fail('payload.domain', 'payload.domain must be a lowercase host name');
  }
  return {
    publicKey,
    allowedOrigins: arr(p.allowedOrigins, 'payload.allowedOrigins', origin, 20),
    languages: arr(p.languages, 'payload.languages', language, 20),
    requestReplyHours: int(p.requestReplyHours, 'payload.requestReplyHours', 1),
    maxGuests: int(p.maxGuests, 'payload.maxGuests', 1),
    domain,
    unitTypes: arr(
      p.unitTypes,
      'payload.unitTypes',
      (v, f) => {
        const o = obj(v, f);
        return { id: uuid(o.id, `${f}.id`), name: localized(o.name, `${f}.name`, 200), capacity: int(o.capacity, `${f}.capacity`, 1) };
      },
      500,
    ),
    ...optStr(p, 'propertyName', 'payload.propertyName', 200),
  };
}
