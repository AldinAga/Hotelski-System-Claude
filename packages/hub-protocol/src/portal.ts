import { arr, day, type Envelope, fail, int, localized, type Localized, moment, type Obj, obj, optStr, sha256, str, uuid } from './envelope';

/** Hotel → hub: a guest portal for one reservation. The token stays with the hotel; the hub keeps its sha256. */
export type PortalInvite = Envelope<
  'portal.invite',
  {
    portalId: string;
    tokenHash: string;
    reservationNumber: string;
    arrival: string;
    departure: string;
    guestCount: number;
    guide: Localized;
    houseRules: Localized;
    expiresAt: string;
  }
>;

/** Hotel → hub: the reservation was cancelled or closed; the portal and its data go. */
export type PortalRevoke = Envelope<'portal.revoke', { portalId: string }>;

/** One guest of an online check-in. Document fields arrive with phase 1c (plan R11). */
export interface CheckinGuest {
  firstName: string;
  lastName: string;
  birthDate?: string;
  /** ISO 3166-1 alpha-2, e.g. 'RS'. */
  citizenship?: string;
}

/** Hub → hotel: the guest finished the online check-in. */
export type PortalCheckin = Envelope<
  'portal.checkin',
  {
    portalId: string;
    guests: CheckinGuest[];
    /** 'HH:MM' local time. */
    arrivalTime?: string;
    rulesAccepted: true;
    submittedAt: string;
  }
>;

function checkinGuest(v: unknown, field: string): CheckinGuest {
  const o = obj(v, field);
  const guest: CheckinGuest = {
    firstName: str(o.firstName, `${field}.firstName`, 100),
    lastName: str(o.lastName, `${field}.lastName`, 100),
  };
  if (o.birthDate !== undefined) guest.birthDate = day(o.birthDate, `${field}.birthDate`);
  if (o.citizenship !== undefined) {
    if (typeof o.citizenship !== 'string' || !/^[A-Z]{2}$/.test(o.citizenship)) fail(`${field}.citizenship`, `${field}.citizenship must be a two-letter country code`);
    guest.citizenship = o.citizenship;
  }
  return guest;
}

export function portalInvitePayload(p: Obj): PortalInvite['payload'] {
  const arrival = day(p.arrival, 'payload.arrival');
  const departure = day(p.departure, 'payload.departure');
  if (departure <= arrival) fail('payload.departure', 'payload.departure must be after payload.arrival');
  return {
    portalId: uuid(p.portalId, 'payload.portalId'),
    tokenHash: sha256(p.tokenHash, 'payload.tokenHash'),
    reservationNumber: str(p.reservationNumber, 'payload.reservationNumber', 40),
    arrival,
    departure,
    guestCount: int(p.guestCount, 'payload.guestCount', 1),
    guide: localized(p.guide, 'payload.guide', 20_000),
    houseRules: localized(p.houseRules, 'payload.houseRules', 20_000),
    expiresAt: moment(p.expiresAt, 'payload.expiresAt'),
  };
}

export function portalRevokePayload(p: Obj): PortalRevoke['payload'] {
  return { portalId: uuid(p.portalId, 'payload.portalId') };
}

export function portalCheckinPayload(p: Obj): PortalCheckin['payload'] {
  const arrivalTime = optStr(p, 'arrivalTime', 'payload.arrivalTime', 5);
  if (arrivalTime.arrivalTime !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(arrivalTime.arrivalTime)) {
    fail('payload.arrivalTime', 'payload.arrivalTime must be HH:MM');
  }
  if (p.rulesAccepted !== true) fail('payload.rulesAccepted', 'the house rules must be accepted');
  const guests = arr(p.guests, 'payload.guests', checkinGuest, 50);
  if (guests.length === 0) fail('payload.guests', 'payload.guests needs at least one guest');
  return {
    portalId: uuid(p.portalId, 'payload.portalId'),
    guests,
    ...arrivalTime,
    rulesAccepted: true,
    submittedAt: moment(p.submittedAt, 'payload.submittedAt'),
  };
}
