import { randomUUID } from 'node:crypto';
import { parseHotelToHub, ProtocolError, type AriDay } from '@hotel/hub-protocol';
import { ARI_DAYS_PER_MESSAGE, chunks } from './ari-publisher';

const day: AriDay = {
  scope: { unitTypeId: randomUUID() },
  date: '2027-01-10',
  available: 1,
  priceMinor: null,
  minStay: 1,
  closed: false,
  cta: false,
  ctd: false,
};
const delta = (days: AriDay[]) => ({ id: randomUUID(), type: 'ari.delta', at: '2027-01-01T00:00:00Z', payload: { revision: 1, days } });

describe('ARI chunks', () => {
  it('ARI_DAYS_PER_MESSAGE is the protocol limit: that many days parse, one more does not', () => {
    expect(() => parseHotelToHub(delta(Array(ARI_DAYS_PER_MESSAGE).fill(day)))).not.toThrow();
    expect(() => parseHotelToHub(delta(Array(ARI_DAYS_PER_MESSAGE + 1).fill(day)))).toThrow(ProtocolError);
  });

  it('splits into messages of at most the limit, keeping every day in order', () => {
    const days = Array.from({ length: 7 }, (_, i) => i);
    expect(chunks(days, 3)).toEqual([[0, 1, 2], [3, 4, 5], [6]]);
    expect(chunks([], 3)).toEqual([]);
    expect(chunks(Array(ARI_DAYS_PER_MESSAGE + 1).fill(day)).map((c) => c.length)).toEqual([ARI_DAYS_PER_MESSAGE, 1]);
  });
});
