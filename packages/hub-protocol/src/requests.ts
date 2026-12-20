import { BIG, day, email, type Envelope, fail, int, intOrNull, language, moment, type Obj, obj, oneOf, optStr, str, uuid } from './envelope';

/** Hub → hotel: a guest's booking request from the website, the widget or the REST API. */
export type RequestNew = Envelope<
  'request.new',
  {
    requestId: string;
    source: 'website' | 'widget' | 'api';
    guest: { firstName: string; lastName: string; email: string; phone?: string; language: string };
    unitTypeId?: string;
    unitId?: string;
    arrival: string;
    departure: string;
    adults: number;
    children: number;
    note?: string;
    /** The price the guest saw, from the hub's ARI; null when the hub had none. */
    quotedTotalMinor: number | null;
    receivedAt: string;
  }
>;

/** Hotel → hub: what the front desk decided, or that the request expired. */
export type RequestOutcome = Envelope<
  'request.outcome',
  {
    requestId: string;
    status: 'confirmed' | 'offered_alternative' | 'declined' | 'expired';
    /** Only with `confirmed`. */
    reservationNumber?: string;
  }
>;

export function requestNewPayload(p: Obj): RequestNew['payload'] {
  const g = obj(p.guest, 'payload.guest');
  const arrival = day(p.arrival, 'payload.arrival');
  const departure = day(p.departure, 'payload.departure');
  if (departure <= arrival) fail('payload.departure', 'payload.departure must be after payload.arrival');
  // Like AriDay.scope: the request names a unit type or one unit without a type, never both or neither.
  if ((p.unitTypeId === undefined) === (p.unitId === undefined)) {
    fail('payload.unitTypeId', 'payload must name exactly one of unitTypeId, unitId');
  }
  return {
    requestId: uuid(p.requestId, 'payload.requestId'),
    source: oneOf(p.source, 'payload.source', ['website', 'widget', 'api'] as const),
    guest: {
      firstName: str(g.firstName, 'payload.guest.firstName', 100),
      lastName: str(g.lastName, 'payload.guest.lastName', 100),
      email: email(g.email, 'payload.guest.email'),
      ...optStr(g, 'phone', 'payload.guest.phone', 40),
      language: language(g.language, 'payload.guest.language'),
    },
    ...(p.unitTypeId === undefined ? {} : { unitTypeId: uuid(p.unitTypeId, 'payload.unitTypeId') }),
    ...(p.unitId === undefined ? {} : { unitId: uuid(p.unitId, 'payload.unitId') }),
    arrival,
    departure,
    adults: int(p.adults, 'payload.adults', 1),
    children: int(p.children, 'payload.children'),
    ...optStr(p, 'note', 'payload.note', 2000),
    quotedTotalMinor: intOrNull(p.quotedTotalMinor, 'payload.quotedTotalMinor', 0, BIG),
    receivedAt: moment(p.receivedAt, 'payload.receivedAt'),
  };
}

export function requestOutcomePayload(p: Obj): RequestOutcome['payload'] {
  const status = oneOf(p.status, 'payload.status', ['confirmed', 'offered_alternative', 'declined', 'expired'] as const);
  if (status !== 'confirmed' && p.reservationNumber !== undefined) fail('payload.reservationNumber', 'payload.reservationNumber goes only with confirmed');
  if (status === 'confirmed' && p.reservationNumber === undefined) fail('payload.reservationNumber', 'a confirmed request names its reservation');
  return {
    requestId: uuid(p.requestId, 'payload.requestId'),
    status,
    ...optStr(p, 'reservationNumber', 'payload.reservationNumber', 40),
  };
}
