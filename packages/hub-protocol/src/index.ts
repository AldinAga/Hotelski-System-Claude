// @hotel/hub-protocol: the one contract between an installation (hotel-api)
// and hotel-hub. Messages, their parsers, the ack/nack frames and the pairing
// request. docs/contracts/hub-protocol.md describes delivery and order.

import { type AriDelta, ariDeltaPayload } from './ari';
import { fail, frame, type Obj, obj, str } from './envelope';
import {
  type CardLinkCancel,
  cardLinkCancelPayload,
  type CardLinkCreate,
  cardLinkCreatePayload,
  type PaymentResult,
  paymentResultPayload,
} from './payments';
import {
  type PortalCheckin,
  portalCheckinPayload,
  type PortalInvite,
  portalInvitePayload,
  type PortalRevoke,
  portalRevokePayload,
} from './portal';
import { type RequestNew, requestNewPayload, type RequestOutcome, requestOutcomePayload } from './requests';
import { type PublicSettingsMsg, publicSettingsPayload } from './settings';
import { type SitePublish, sitePublishPayload, type SiteRollback, siteRollbackPayload } from './site';

export { PROTOCOL_VERSION, ProtocolError, parseReply, type Ack, type Envelope, type Localized, type Nack } from './envelope';
export type { AriDay, AriDelta } from './ari';
export type { CardLinkCancel, CardLinkCancelReason, CardLinkCreate, PaymentResult } from './payments';
export type { CheckinGuest, PortalCheckin, PortalInvite, PortalRevoke } from './portal';
export type { RequestNew, RequestOutcome } from './requests';
export { PRODUCTION_CENTRAL_ADMIN_URL, PRODUCTION_ROOT_PUBLIC_KEYS, pinnedRootKeys } from './production-root';
export { parseRootKeySet, type RootKeyEntry, type RootKeySet, type RootKeySetParse, type RootKeySetVerifier } from './root-keyset';
export type { PublicSettingsMsg } from './settings';
export {
  BLOCK_KINDS,
  PHOTO_SIZES,
  SITE_THEMES,
  sitePackage as parseSitePackage,
  type PhotoId,
  type PhotoSize,
  type SiteBlock,
  type SiteBlockKind,
  type SitePackage,
  type SitePhoto,
  type SitePublish,
  type SiteRollback,
  type SiteTheme,
} from './site';

/** Messages an installation sends to the hub. */
export type HotelToHub =
  | AriDelta
  | PublicSettingsMsg
  | RequestOutcome
  | SitePublish
  | SiteRollback
  | CardLinkCreate
  | CardLinkCancel
  | PortalInvite
  | PortalRevoke;
/** Messages the hub sends to an installation. */
export type HubToHotel = RequestNew | PaymentResult | PortalCheckin;

type PayloadReader = (p: Obj) => unknown;

const HOTEL_TO_HUB: Record<HotelToHub['type'], PayloadReader> = {
  'ari.delta': ariDeltaPayload,
  'settings.public': publicSettingsPayload,
  'request.outcome': requestOutcomePayload,
  'site.publish': sitePublishPayload,
  'site.rollback': siteRollbackPayload,
  'card_link.create': cardLinkCreatePayload,
  'card_link.cancel': cardLinkCancelPayload,
  'portal.invite': portalInvitePayload,
  'portal.revoke': portalRevokePayload,
};

const HUB_TO_HOTEL: Record<HubToHotel['type'], PayloadReader> = {
  'request.new': requestNewPayload,
  'payment.result': paymentResultPayload,
  'portal.checkin': portalCheckinPayload,
};

export const HOTEL_TO_HUB_TYPES = Object.keys(HOTEL_TO_HUB) as Array<HotelToHub['type']>;
export const HUB_TO_HOTEL_TYPES = Object.keys(HUB_TO_HOTEL) as Array<HubToHotel['type']>;

function parseWith<M>(readers: Record<string, PayloadReader>, raw: unknown): M {
  const f = frame(raw);
  const read = Object.prototype.hasOwnProperty.call(readers, f.type) ? readers[f.type] : undefined;
  if (!read) fail('type', `unknown message type ${f.type.slice(0, 50)}`);
  return { id: f.id, type: f.type, at: f.at, payload: read(f.payload) } as M;
}

/** Parses what the hub received from an installation; throws ProtocolError naming the first wrong field. */
export function parseHotelToHub(raw: unknown): HotelToHub {
  return parseWith<HotelToHub>(HOTEL_TO_HUB, raw);
}

/** Parses what an installation received from the hub; throws ProtocolError naming the first wrong field. */
export function parseHubToHotel(raw: unknown): HubToHotel {
  return parseWith<HubToHotel>(HUB_TO_HOTEL, raw);
}

/**
 * POST /v1/pair (hub, Task 2): the one-time code from `tenant-cli create`, the
 * installation's signed licence and the key chain it trusts (preflight N24).
 */
export interface PairRequest {
  code: string;
  /** The signed licence envelope as the installation holds it. */
  licence: Record<string, unknown>;
  /** Signed key sets from the root to the current key, oldest first. */
  keyChain: Array<Record<string, unknown>>;
}

/**
 * The answer to a pairing. The installation then opens the WebSocket
 * /v1/sync with `Authorization: Bearer <credential>`. `publicBaseUrl` is the
 * origin of hotel-hub-web, for the links in guest mails (preflight N22).
 */
export interface PairResponse {
  credential: string;
  tenantSlug: string;
  publicBaseUrl: string;
}

export function parsePairRequest(raw: unknown): PairRequest {
  const o = obj(raw, 'body');
  const code = str(o.code, 'code', 100);
  const licence = obj(o.licence, 'licence');
  if (!Array.isArray(o.keyChain) || o.keyChain.length > 50) fail('keyChain', 'keyChain must be a list of at most 50 key sets');
  return { code, licence, keyChain: o.keyChain.map((k, i) => obj(k, `keyChain.${i}`)) };
}
