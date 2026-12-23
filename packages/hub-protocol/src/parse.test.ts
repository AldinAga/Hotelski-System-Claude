import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HOTEL_TO_HUB_TYPES,
  HUB_TO_HOTEL_TYPES,
  parseHotelToHub,
  parseHubToHotel,
  parsePairRequest,
  parseReply,
  ProtocolError,
} from './index';

interface Fixture {
  file: string;
  direction: 'hotel_to_hub' | 'hub_to_hotel';
  field?: string;
  message: { type: string; payload: Record<string, unknown> } & Record<string, unknown>;
}

const FIXTURES = join(__dirname, '../fixtures');

function load(kind: 'valid' | 'invalid'): Fixture[] {
  return readdirSync(join(FIXTURES, kind))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => ({ file, ...JSON.parse(readFileSync(join(FIXTURES, kind, file), 'utf8')) }));
}

const parserOf = (direction: Fixture['direction']) => (direction === 'hotel_to_hub' ? parseHotelToHub : parseHubToHotel);

/** The ProtocolError `fn` throws; fails the test when it throws nothing or something else. */
function protocolError(fn: () => unknown): ProtocolError {
  try {
    fn();
  } catch (err) {
    if (err instanceof ProtocolError) return err;
    throw err;
  }
  throw new Error('expected a ProtocolError, nothing was thrown');
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('hub protocol parsers', () => {
  const valid = load('valid');
  const invalid = load('invalid');

  it('there is one valid and one invalid fixture of every message type, named after it', () => {
    const all = [...HOTEL_TO_HUB_TYPES, ...HUB_TO_HOTEL_TYPES].sort();
    expect(all).toHaveLength(12);
    expect(valid.map((f) => f.message.type).sort()).toEqual(all);
    expect(invalid.map((f) => f.message.type).sort()).toEqual(all);
    for (const f of [...valid, ...invalid]) expect(f.file).toBe(`${f.message.type}.json`);
    for (const f of [...valid, ...invalid]) {
      expect([f.file, f.direction]).toEqual([f.file, (HOTEL_TO_HUB_TYPES as string[]).includes(f.message.type) ? 'hotel_to_hub' : 'hub_to_hotel']);
    }
  });

  it('every valid fixture passes and returns the same object', () => {
    for (const f of valid) expect([f.file, parserOf(f.direction)(clone(f.message))]).toEqual([f.file, f.message]);
  });

  it('every invalid fixture throws ProtocolError with the field the fixture names', () => {
    for (const f of invalid) {
      expect(f.field).toMatch(/^payload\./);
      expect([f.file, protocolError(() => parserOf(f.direction)(clone(f.message))).field]).toEqual([f.file, f.field]);
    }
  });

  it('a message of one direction is an unknown type in the other', () => {
    for (const f of valid) {
      const other = parserOf(f.direction === 'hotel_to_hub' ? 'hub_to_hotel' : 'hotel_to_hub');
      expect([f.file, protocolError(() => other(clone(f.message))).field]).toEqual([f.file, 'type']);
    }
  });

  it('an unknown type throws ProtocolError(type), also for names of Object.prototype', () => {
    const base = valid.find((f) => f.message.type === 'ari.delta')!.message;
    for (const type of ['ari.deleted', 'toString', '__proto__', 'constructor']) {
      expect(protocolError(() => parseHotelToHub({ ...clone(base), type })).field).toBe('type');
    }
  });

  it('the frame is checked: id is a uuid, at a moment with a zone, payload an object', () => {
    const base = valid.find((f) => f.message.type === 'site.rollback')!.message;
    expect(protocolError(() => parseHotelToHub({ ...clone(base), id: 'not-a-uuid' })).field).toBe('id');
    expect(protocolError(() => parseHotelToHub({ ...clone(base), at: '2026-12-09 10:00' })).field).toBe('at');
    expect(protocolError(() => parseHotelToHub({ ...clone(base), payload: [] })).field).toBe('payload');
    expect(protocolError(() => parseHotelToHub(null)).field).toBe('message');
  });

  it('amountMinor and available must be integers >= 0', () => {
    const card = valid.find((f) => f.message.type === 'card_link.create')!.message;
    const result = valid.find((f) => f.message.type === 'payment.result')!.message;
    const ari = valid.find((f) => f.message.type === 'ari.delta')!.message;
    for (const bad of [1.5, -1, '100', null, Number.MAX_SAFE_INTEGER + 2]) {
      const c = clone(card);
      c.payload.amountMinor = bad;
      expect([bad, protocolError(() => parseHotelToHub(c)).field]).toEqual([bad, 'payload.amountMinor']);
      const r = clone(result);
      r.payload.amountMinor = bad;
      expect([bad, protocolError(() => parseHubToHotel(r)).field]).toEqual([bad, 'payload.amountMinor']);
      const a = clone(ari);
      (a.payload.days as Array<Record<string, unknown>>)[1].available = bad;
      expect([bad, protocolError(() => parseHotelToHub(a)).field]).toEqual([bad, 'payload.days.1.available']);
    }
    // Zero is a real value: a sold-out day, a failed payment of nothing.
    const a = clone(ari);
    (a.payload.days as Array<Record<string, unknown>>)[0].available = 0;
    expect(() => parseHotelToHub(a)).not.toThrow();
    const r = clone(result);
    r.payload.amountMinor = 0;
    expect(() => parseHubToHotel(r)).not.toThrow();
  });

  it('an int stored in an int4 column is at most 2^31-1; money and revisions (bigint) go further (H-I4)', () => {
    const msg = (type: string) => clone(valid.find((f) => f.message.type === type)!.message);
    const INT4 = 2_147_483_647;
    const cases: Array<[string, string, (m: Record<string, any>, v: number) => void]> = [
      ['ari.delta', 'payload.days.0.available', (m, v) => (m.payload.days[0].available = v)],
      ['ari.delta', 'payload.days.0.minStay', (m, v) => (m.payload.days[0].minStay = v)],
      ['settings.public', 'payload.maxGuests', (m, v) => (m.payload.maxGuests = v)],
      ['site.publish', 'payload.version', (m, v) => (m.payload.version = v)],
      ['portal.invite', 'payload.guestCount', (m, v) => (m.payload.guestCount = v)],
    ];
    for (const [type, field, set] of cases) {
      const over = msg(type);
      set(over, INT4 + 1);
      expect([type, protocolError(() => parseHotelToHub(over)).field]).toEqual([type, field]);
      const edge = msg(type);
      set(edge, INT4);
      expect(() => parseHotelToHub(edge)).not.toThrow();
    }
    const ari = msg('ari.delta');
    ari.payload.revision = 2 ** 40;
    (ari.payload.days as Array<Record<string, unknown>>)[0].priceMinor = 10_000_000_000;
    expect(() => parseHotelToHub(ari)).not.toThrow();
    const card = msg('card_link.create');
    card.payload.amountMinor = 10_000_000_000;
    expect(() => parseHotelToHub(card)).not.toThrow();
    const result = msg('payment.result');
    result.payload.amountMinor = 10_000_000_000;
    expect(() => parseHubToHotel(result)).not.toThrow();
  });

  it('a text with NUL (U+0000) is refused: PostgreSQL could never store it (H-I4)', () => {
    const msg = (type: string) => clone(valid.find((f) => f.message.type === type)!.message);
    const cases: Array<[string, string, (m: Record<string, any>) => void]> = [
      ['settings.public', 'payload.propertyName', (m) => (m.payload.propertyName = 'Hotel\u0000Park')],
      ['settings.public', 'payload.unitTypes.0.name.sr', (m) => (m.payload.unitTypes[0].name.sr = 'Soba\u0000')],
      ['site.publish', 'payload.package.property.name', (m) => (m.payload.package.property.name = 'Hotel\u0000')],
      ['portal.invite', 'payload.reservationNumber', (m) => (m.payload.reservationNumber = 'R-1\u0000')],
      ['portal.invite', 'payload.guide.sr', (m) => (m.payload.guide.sr = 'Doručak\u0000')],
    ];
    for (const [type, field, set] of cases) {
      const m = msg(type);
      set(m);
      expect([type, protocolError(() => parseHotelToHub(m)).field]).toEqual([type, field]);
    }
    const req = msg('request.new');
    req.payload.note = 'a\u0000b';
    expect(protocolError(() => parseHubToHotel(req)).field).toBe('payload.note');
  });

  it('unknown fields are dropped, never passed on', () => {
    const base = clone(valid.find((f) => f.message.type === 'portal.revoke')!.message);
    const parsed = parseHotelToHub({ ...base, extra: 1, payload: { ...base.payload, sql: 'DROP TABLE tenant' } });
    expect(parsed).toEqual(base);
  });

  it('a scope names exactly one of unit type and unit', () => {
    const ari = clone(valid.find((f) => f.message.type === 'ari.delta')!.message);
    (ari.payload.days as Array<Record<string, unknown>>)[0].scope = { unitTypeId: '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02', unitId: '1c7a6d2b-3e4f-4a61-9b72-8c9d0e1f2a03' };
    expect(protocolError(() => parseHotelToHub(ari)).field).toBe('payload.days.0.scope');
  });

  it('a booking request names exactly one of unit type and unit', () => {
    const base = valid.find((f) => f.message.type === 'request.new')!.message;
    const unitId = '1c7a6d2b-3e4f-4a61-9b72-8c9d0e1f2a03';
    const both = clone(base);
    both.payload.unitId = unitId;
    expect(protocolError(() => parseHubToHotel(both)).field).toBe('payload.unitTypeId');
    const neither = clone(base);
    delete neither.payload.unitTypeId;
    expect(protocolError(() => parseHubToHotel(neither)).field).toBe('payload.unitTypeId');
    const unitOnly = clone(base);
    delete unitOnly.payload.unitTypeId;
    unitOnly.payload.unitId = unitId;
    expect(parseHubToHotel(clone(unitOnly))).toEqual(unitOnly);
  });

  it('a site package may not name a photo it does not carry, and a size outside 480/960/1600/2400', () => {
    const pub = clone(valid.find((f) => f.message.type === 'site.publish')!.message);
    const pkg = pub.payload.package as { brand: { logo?: string }; photos: Record<string, { sizes: Record<string, string> }> };
    pkg.brand.logo = 'missing';
    expect(protocolError(() => parseHotelToHub(pub)).field).toBe('payload.package.brand.logo');
    const pub2 = clone(valid.find((f) => f.message.type === 'site.publish')!.message);
    (pub2.payload.package as typeof pkg).photos.facade.sizes['3000'] = 'a'.repeat(64);
    expect(protocolError(() => parseHotelToHub(pub2)).field).toBe('payload.package.photos.facade.sizes.3000');
  });

  it('settings.public: the property name is optional (older installations), but never empty', () => {
    const base = valid.find((f) => f.message.type === 'settings.public')!.message;
    const without = clone(base);
    delete without.payload.propertyName;
    expect(parseHotelToHub(clone(without))).toEqual(without);
    const empty = clone(base);
    empty.payload.propertyName = ' ';
    expect(protocolError(() => parseHotelToHub(empty)).field).toBe('payload.propertyName');
  });

  // Mutations: linkId read with str() instead of uuid(); reason not checked against the list. Each fails one line below.
  it('card_link.cancel names the link by its uuid and one known reason; it is hotel → hub only', () => {
    const base = valid.find((f) => f.message.type === 'card_link.cancel')!.message;
    expect(parseHotelToHub(clone(base))).toEqual(base);
    for (const linkId of ['R-2026-000123', '', null, 42]) {
      const m = clone(base);
      m.payload.linkId = linkId;
      expect([linkId, protocolError(() => parseHotelToHub(m)).field]).toEqual([linkId, 'payload.linkId']);
    }
    for (const reason of [undefined, '', 'STAY_DATES_CHANGED', 'guest_asked']) {
      const m = clone(base);
      m.payload.reason = reason;
      expect([reason, protocolError(() => parseHotelToHub(m)).field]).toEqual([reason, 'payload.reason']);
    }
    expect(protocolError(() => parseHubToHotel(clone(base))).field).toBe('type');
    // Mutation (reasoned, not run): leave 'reservation_cancelled' or 'no_show' out of the reason list: its parse throws.
    for (const reason of ['reservation_cancelled', 'no_show']) {
      const other = clone(base);
      other.payload.reason = reason;
      expect([reason, parseHotelToHub(clone(other))]).toEqual([reason, other]);
    }
  });

  it('ack and nack frames', () => {
    const id = '6f1c2a4e-1b2d-4c3e-8f40-0a1b2c3d4e01';
    expect(parseReply({ type: 'ack', id, extra: true })).toEqual({ type: 'ack', id });
    expect(parseReply({ type: 'nack', id, code: 'public_key_taken', field: 'payload.publicKey' })).toEqual({
      type: 'nack',
      id,
      code: 'public_key_taken',
      field: 'payload.publicKey',
    });
    expect(protocolError(() => parseReply({ type: 'nack', id })).field).toBe('code');
    expect(protocolError(() => parseReply({ type: 'ok', id })).field).toBe('type');
  });

  it('a pairing request carries the code, the licence and the key chain', () => {
    const body = { code: 'ABCD-1234', licence: { payload: 'x', signature: 'y' }, keyChain: [{ type: 'keyset' }] };
    expect(parsePairRequest(clone(body))).toEqual(body);
    expect(protocolError(() => parsePairRequest({ ...body, keyChain: 'none' })).field).toBe('keyChain');
    expect(protocolError(() => parsePairRequest({ ...body, licence: null })).field).toBe('licence');
  });
});
