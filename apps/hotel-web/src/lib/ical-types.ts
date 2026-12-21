import type { UserRole } from './use-role';

/** Licence module of the iCal feeds (hotel-api: ICAL_MODULE). */
export const ICAL_MODULE = 'hotel.channels';

/** Roles that see the list and refresh a feed (@Roles on GET and POST :id/refresh); changes are SETTINGS_ROLES. */
export const ICAL_ROLES: ReadonlySet<UserRole> = new Set<UserRole>(['owner', 'manager', 'receptionist']);

export const ICAL_CHANNELS = ['airbnb', 'booking', 'expedia', 'vrbo', 'other'] as const;
export type IcalChannel = (typeof ICAL_CHANNELS)[number];
export type IcalDirection = 'import' | 'export';

/** Follows ICAL_STALE_MS in apps/hotel-api/src/ical/ical.constants.ts (30 min); change both together. */
export const ICAL_STALE_MS = 30 * 60 * 1000;

export type IcalFeedStatus =
  | 'never'
  | 'ok'
  | 'stale'
  | 'failing'
  | 'paused'
  | 'unit_inactive'
  | 'hub_not_paired'
  | 'export_unavailable';

/** One row of GET /ical/feeds. The import URL is a secret and never comes back: only its host. */
export interface IcalFeed {
  id: string;
  unitId: string;
  unitName: string;
  direction: IcalDirection;
  channel: IcalChannel;
  enabled: boolean;
  urlHost: string | null;
  status: IcalFeedStatus;
  /** Last pull that returned a usable body; the "stale since" mark. */
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastErrorCode: string | null;
  consecutiveErrors: number;
  warnings: string[];
  activeEvents: number;
  nextPullAt: string | null;
  tokenRotatedAt: string | null;
}

/**
 * Whether the "stale since" mark and the double-booking warning show: the API says stale, or the pull fails
 * and the last good one is older than ICAL_STALE_MS. A failing feed with a fresh success shows only its error;
 * one that never succeeded has no "since".
 */
export function showsStale(feed: Pick<IcalFeed, 'status' | 'lastSuccessAt'>, nowMs: number): boolean {
  if (feed.lastSuccessAt === null) return false;
  if (feed.status === 'stale') return true;
  return feed.status === 'failing' && nowMs - Date.parse(feed.lastSuccessAt) > ICAL_STALE_MS;
}

/** An unconverted channel event under a channel block of GET /calendar: what POST /ical/events/:feedId/:key/convert needs. */
export interface IcalBlockEvent {
  feedId: string;
  /** sha256 of the event's UID (64 hex), never the UID itself. */
  key: string;
  channel: IcalChannel;
  /** First night and first free night. */
  from: string;
  to: string;
}

export type IcalConflictKind = 'stay' | 'type_full' | 'manual_block' | 'channels_overlap' | 'cancelled_on_channel' | 'rrule_ignored';

/** One row of GET /ical/conflicts?status=open. */
export interface IcalConflict {
  id: string;
  feedId: string;
  unitId: string;
  unitName: string;
  channel: IcalChannel;
  kind: IcalConflictKind;
  /** First night and first free night. */
  nightFrom: string;
  nightTo: string;
  stayId: string | null;
  reservationId: string | null;
  reservationNumber: string | null;
  detectedAt: string;
}

/** Only this kind is closed by a person (POST /ical/conflicts/:id/resolve); the sync closes the others itself. */
export const RESOLVABLE_KIND: IcalConflictKind = 'cancelled_on_channel';

/** Answer of POST /ical/feeds; exportUrl exists only for an export feed, and only in this answer. */
export interface IcalCreated {
  feed: IcalFeed;
  exportUrl?: string;
}
