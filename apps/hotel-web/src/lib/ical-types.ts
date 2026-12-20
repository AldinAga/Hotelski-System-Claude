import type { UserRole } from './use-role';

/** Licence module of the iCal feeds (hotel-api: ICAL_MODULE). */
export const ICAL_MODULE = 'hotel.channels';

/** Roles that see the list and refresh a feed (@Roles on GET and POST :id/refresh); changes are SETTINGS_ROLES. */
export const ICAL_ROLES: ReadonlySet<UserRole> = new Set<UserRole>(['owner', 'manager', 'receptionist']);

export const ICAL_CHANNELS = ['airbnb', 'booking', 'expedia', 'vrbo', 'other'] as const;
export type IcalChannel = (typeof ICAL_CHANNELS)[number];
export type IcalDirection = 'import' | 'export';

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

/** Answer of POST /ical/feeds; exportUrl exists only for an export feed, and only in this answer. */
export interface IcalCreated {
  feed: IcalFeed;
  exportUrl?: string;
}
