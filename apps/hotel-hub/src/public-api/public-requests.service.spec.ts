import type { RequestNew } from '@hotel/hub-protocol';
import { DomainError } from '../domain-error';
import { receivedLetter } from './hub-mail';
import { belgradeDay, bodyField, checkStay, MAX_NIGHTS } from './public-requests.service';
import { LIMITS, RateLimiter, WINDOW_MS } from './rate-limit';

function fieldOf(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    if (err instanceof DomainError) return [err.status, err.code, err.details?.field];
    throw err;
  }
  return 'no error';
}

describe('checkStay', () => {
  const today = '2027-03-10';

  it('takes a stay from today on of 1 to 30 nights', () => {
    expect(checkStay('2027-03-10', '2027-03-11', today)).toEqual({ arrival: '2027-03-10', departure: '2027-03-11' });
    expect(checkStay('2027-03-10', '2027-04-09', today)).toEqual({ arrival: '2027-03-10', departure: '2027-04-09' });
    expect(MAX_NIGHTS).toBe(30);
  });

  it('names the field of each refusal', () => {
    expect(fieldOf(() => checkStay('2027-03-09', '2027-03-12', today))).toEqual([422, 'validation_failed', 'arrival']);
    expect(fieldOf(() => checkStay('2027-03-12', '2027-03-12', today))).toEqual([422, 'validation_failed', 'departure']);
    expect(fieldOf(() => checkStay('2027-03-12', '2027-03-11', today))).toEqual([422, 'validation_failed', 'departure']);
    expect(fieldOf(() => checkStay('2027-03-10', '2027-04-10', today))).toEqual([422, 'validation_failed', 'departure']);
    expect(fieldOf(() => checkStay('2027-02-30', '2027-03-12', today))).toEqual([422, 'validation_failed', 'arrival']);
    expect(fieldOf(() => checkStay(undefined, '2027-03-12', today))).toEqual([422, 'validation_failed', 'arrival']);
  });
});

describe('belgradeDay', () => {
  it('is the date in Belgrade, not in UTC', () => {
    expect(belgradeDay(new Date('2027-03-10T23:30:00Z'))).toBe('2027-03-11');
    expect(belgradeDay(new Date('2027-03-10T22:30:00Z'))).toBe('2027-03-10');
  });
});

describe('bodyField', () => {
  it('maps the protocol field of request.new to the public body', () => {
    expect(bodyField('payload.guest.email')).toBe('guest.email');
    expect(bodyField('payload.guest.language')).toBe('language');
    expect(bodyField('payload.adults')).toBe('adults');
  });
});

describe('receivedLetter', () => {
  const payload = (language: string): RequestNew['payload'] => ({
    requestId: '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02',
    source: 'widget',
    guest: { firstName: 'Ana', lastName: 'Jovanović', email: 'ana@example.com', language },
    unitTypeId: '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f03',
    arrival: '2027-07-01',
    departure: '2027-07-04',
    adults: 2,
    children: 1,
    quotedTotalMinor: null,
    receivedAt: '2027-03-10T10:00:00Z',
  });

  it('Serbian for sr, English for any other language', () => {
    const sr = receivedLetter(payload('sr'), 2);
    expect(sr.language).toBe('sr');
    expect(sr.subject).toBe('Zahtev je primljen');
    expect(sr.text.startsWith('Dobar dan,\n')).toBe(true);
    expect(sr.text).toContain('od 1.7.2027. do 4.7.2027. (gostiju: 3)');
    expect(sr.text).toContain('u roku od 2 h');
    for (const lang of ['en', 'de']) {
      const en = receivedLetter(payload(lang), 4);
      expect(en.language).toBe('en');
      expect(en.subject).toBe('Request received');
      expect(en.text).toContain('from 1 July 2027 to 4 July 2027 (guests: 3)');
      expect(en.text).toContain('within 4 h');
    }
  });

  it('carries no text the visitor typed, in any language: the form must not relay spam or links (H-I3)', () => {
    for (const lang of ['sr', 'en', 'de']) {
      const p = payload(lang);
      p.guest = { ...p.guest, firstName: 'Win https://spam.test/x', lastName: 'Free money', phone: '+381 60 000 0000' };
      p.note = 'Visit https://spam.test/y';
      const letter = receivedLetter(p, 2, 'Hotel Park');
      const all = `${letter.subject}\n${letter.text}`;
      for (const typed of ['spam.test', 'Win', 'Free money', '+381 60', p.guest.email]) expect([lang, all.includes(typed)]).toEqual([lang, false]);
    }
  });

  it('names the hotel in the subject and as the signature when the installation sent its name', () => {
    const sr = receivedLetter(payload('sr'), 2, 'Hotel\nPark');
    expect(sr.subject).toBe('Zahtev je primljen: Hotel Park');
    expect(sr.text.endsWith('\n\nHotel Park')).toBe(true);
    expect(receivedLetter(payload('en'), 2, 'Hotel Park').subject).toBe('Request received: Hotel Park');
  });
});

describe('RateLimiter', () => {
  it('lets 5 requests per minute through for one IP and key, then 429; another IP, key or minute starts over', () => {
    const limiter = new RateLimiter();
    let now = 1_000_000;
    limiter.now = () => now;
    for (let i = 0; i < LIMITS.submit; i++) limiter.hit('submit', '203.0.113.1', 'pk_a');
    expect(fieldOf(() => limiter.hit('submit', '203.0.113.1', 'pk_a'))).toEqual([429, 'rate_limited', undefined]);
    expect(fieldOf(() => limiter.hit('submit', '203.0.113.2', 'pk_a'))).toBe('no error');
    expect(fieldOf(() => limiter.hit('submit', '203.0.113.1', 'pk_b'))).toBe('no error');
    expect(fieldOf(() => limiter.hit('search', '203.0.113.1', 'pk_a'))).toBe('no error');
    now += WINDOW_MS;
    expect(fieldOf(() => limiter.hit('submit', '203.0.113.1', 'pk_a'))).toBe('no error');
  });
});
