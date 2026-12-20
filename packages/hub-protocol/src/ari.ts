import { BIG, bool, day, type Envelope, fail, int, intOrNull, type Obj, obj, uuid, arr } from './envelope';

/** Availability, rate and restrictions of one day, for a unit type or for one unit without a type. */
export interface AriDay {
  scope: { unitTypeId: string } | { unitId: string };
  date: string;
  available: number;
  /** Price of the night in minor units (RSD); null when the day has no price. */
  priceMinor: number | null;
  minStay: number;
  closed: boolean;
  /** Closed to arrival / closed to departure. */
  cta: boolean;
  ctd: boolean;
}

/** Hotel → hub. `revision` grows monotonically; the hub drops a delta older than what it has. */
export type AriDelta = Envelope<'ari.delta', { revision: number; days: AriDay[] }>;

function scope(v: unknown, field: string): AriDay['scope'] {
  const o = obj(v, field);
  const keys = Object.keys(o);
  if (keys.length !== 1) fail(field, `${field} must name exactly one of unitTypeId, unitId`);
  if (keys[0] === 'unitTypeId') return { unitTypeId: uuid(o.unitTypeId, `${field}.unitTypeId`) };
  if (keys[0] === 'unitId') return { unitId: uuid(o.unitId, `${field}.unitId`) };
  return fail(field, `${field} must name exactly one of unitTypeId, unitId`);
}

function ariDay(v: unknown, field: string): AriDay {
  const o = obj(v, field);
  return {
    scope: scope(o.scope, `${field}.scope`),
    date: day(o.date, `${field}.date`),
    available: int(o.available, `${field}.available`),
    priceMinor: intOrNull(o.priceMinor, `${field}.priceMinor`, 0, BIG),
    minStay: int(o.minStay, `${field}.minStay`, 1),
    closed: bool(o.closed, `${field}.closed`),
    cta: bool(o.cta, `${field}.cta`),
    ctd: bool(o.ctd, `${field}.ctd`),
  };
}

export function ariDeltaPayload(p: Obj): AriDelta['payload'] {
  // 366 days of a few dozen scopes fit; a larger delta is split by the sender.
  return { revision: int(p.revision, 'payload.revision', 1, BIG), days: arr(p.days, 'payload.days', ariDay, 20_000) };
}
