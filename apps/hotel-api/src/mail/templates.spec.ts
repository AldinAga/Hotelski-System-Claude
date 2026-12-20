import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  escapeHtml,
  formatDay,
  formatMoment,
  formatMoney,
  render,
  TEMPLATES,
  type BookingRequestPayload,
  type CardLinkPayload,
  type PortalInvitePayload,
  type ReservationPayload,
} from './templates';

const payload: ReservationPayload = {
  number: 'R-2026-000001',
  holderName: 'Petar Petrović',
  arrival: '2026-11-02',
  departure: '2026-11-04',
  stays: [
    { unitTypeName: 'Dvokrevetna soba', unitName: 'DBL-1', arrival: '2026-11-02', departure: '2026-11-04', adults: 2, children: 0, totalMinor: 2_000_000 },
  ],
  totalMinor: 2_000_000,
  propertyName: 'Demo Hotel',
  propertyEmail: 'recepcija@demo.example',
  propertyPhone: '+381 11 123 456',
};

describe('mail templates', () => {
  it('a confirmation has the title, number, dates 2.11.2026 and the total 20.000,00 RSD in text and HTML', () => {
    const m = render('reservation_confirmed', payload, 'Demo Hotel');
    expect(m.subject).toBe('Potvrda rezervacije R-2026-000001 — Demo Hotel');
    for (const body of [m.text, m.html]) {
      expect(body).toContain('R-2026-000001');
      expect(body).toContain('2.11.2026');
      expect(body).toContain('4.11.2026');
      expect(body).toContain('20.000,00 RSD');
      expect(body).toContain('Dvokrevetna soba (DBL-1)');
    }
    expect(m.text).toContain('Potvrđujemo Vašu rezervaciju');
    expect(m.text).toContain('recepcija@demo.example');
    expect(m.text).toContain('+381 11 123 456');
  });

  it('a holder name <script> is escaped in the HTML and literal in the text', () => {
    const m = render('reservation_confirmed', { ...payload, holderName: '<script>alert(1)</script>' }, 'Demo Hotel');
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(m.text).toContain('<script>alert(1)</script>');
  });

  it('every value reaches the HTML escaped: property, unit, contacts', () => {
    const m = render(
      'reservation_confirmed',
      {
        ...payload,
        propertyEmail: 'a"b@x.example',
        propertyPhone: "1'2<3",
        stays: [{ ...payload.stays[0], unitTypeName: 'Soba & more', unitName: '<b>1</b>' }],
      },
      'Hotel <i>Demo</i>',
    );
    expect(m.html).toContain('Hotel &lt;i&gt;Demo&lt;/i&gt;');
    expect(m.html).toContain('Soba &amp; more (&lt;b&gt;1&lt;/b&gt;)');
    expect(m.html).toContain('a&quot;b@x.example');
    expect(m.html).toContain('1&#39;2&lt;3');
    expect(m.html).not.toMatch(/<b>1<\/b>|<i>Demo/);
  });

  it('a cancellation has its own title and text', () => {
    const m = render('reservation_cancelled', payload, 'Demo Hotel');
    expect(m.subject).toBe('Otkazana rezervacija R-2026-000001 — Demo Hotel');
    expect(m.text).toContain('Otkazali smo rezervaciju R-2026-000001');
    expect(m.text).not.toContain('Potvrđujemo');
    expect(m.html).toContain('Otkazali smo rezervaciju');
  });

  it('a stay without a type or unit is called Smeštaj; no contacts, no contact sentence', () => {
    const bare = render(
      'reservation_confirmed',
      { ...payload, propertyEmail: null, propertyPhone: null, stays: [{ ...payload.stays[0], unitTypeName: null, unitName: null }] },
      'Demo Hotel',
    );
    expect(bare.text).toContain('Smeštaj, 2.11.2026 – 4.11.2026');
    expect(bare.text).not.toContain('Možete nas dobiti');
    const unitOnly = render(
      'reservation_confirmed',
      { ...payload, stays: [{ ...payload.stays[0], unitTypeName: null, unitName: 'A-1' }] },
      'Demo Hotel',
    );
    expect(unitOnly.text).toContain('A-1, 2.11.2026');
    const oneContact = render('reservation_confirmed', { ...payload, propertyPhone: null }, 'Demo Hotel');
    expect(oneContact.text).toContain('Možete nas dobiti e-poštom recepcija@demo.example.');
  });

  it('helpers: dates as D.M.YYYY, money as 10.000,00 RSD, escaping of the five characters', () => {
    expect(formatDay('2026-01-05')).toBe('5.1.2026');
    expect(formatMoney(1_000_000)).toBe('10.000,00 RSD');
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
    // Belgrade time: UTC+1 in winter, UTC+2 in summer.
    expect(formatMoment('sr', '2026-11-02T13:05:00Z')).toBe('2.11.2026. u 14:05');
    expect(formatMoment('en', '2026-07-02T13:05:00Z')).toBe('2 July 2026 at 15:05');
  });
});

describe('phase 3 mail templates', () => {
  const contact = { propertyName: 'Demo Hotel', propertyEmail: 'recepcija@demo.example', propertyPhone: null };
  const request = (language: 'sr' | 'en', message: string | null = null): BookingRequestPayload => ({
    ...contact,
    language,
    guestName: 'Ana Anić',
    arrival: '2026-11-02',
    departure: '2026-11-04',
    adults: 2,
    children: 1,
    message,
  });
  const cardLink = (language: 'sr' | 'en'): CardLinkPayload => ({
    ...contact,
    language,
    guestName: 'Ana Anić',
    reservationNumber: 'R-2026-000123',
    amountMinor: 1_250_000,
    url: 'https://hub.example/placanje/abc?x=1&y=2',
    expiresAt: '2026-11-02T13:05:00Z',
  });
  const portal = (language: 'sr' | 'en'): PortalInvitePayload => ({
    ...contact,
    language,
    guestName: 'Ana Anić',
    reservationNumber: 'R-2026-000123',
    arrival: '2026-11-02',
    departure: '2026-11-04',
    url: 'https://hub.example/portal/abc',
    expiresAt: '2026-11-04T09:00:00Z',
  });

  it('the template list is the CHECK of migration 0021, name for name', () => {
    const sql = readFileSync(join(__dirname, '../db/migrations/0021_phase3_templates.sql'), 'utf8');
    const inCheck = [...sql.slice(sql.indexOf('CHECK (')).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(inCheck).toEqual([...TEMPLATES]);
  });

  it('every booking request mail has its own subject in Serbian and English, with dates and guests', () => {
    const subjects = new Set<string>();
    for (const template of ['booking_request_pending', 'booking_request_alternative', 'booking_request_declined', 'booking_request_expired'] as const) {
      const sr = render(template, request('sr'), 'Demo Hotel');
      const en = render(template, request('en'), 'Demo Hotel');
      subjects.add(sr.subject).add(en.subject);
      expect(sr.text).toContain('od 2.11.2026 do 4.11.2026 (odraslih 2, dece 1)');
      expect(sr.text).toContain('Dobar dan, Ana Anić.');
      expect(sr.html).toContain('<html lang="sr-Latn">');
      expect(en.text).toContain('from 2 November 2026 to 4 November 2026 (adults 2, children 1)');
      expect(en.text).toContain('Hello Ana Anić,');
      expect(en.text).toContain('You can reach us by e-mail at recepcija@demo.example.');
      expect(en.html).toContain('<html lang="en">');
    }
    expect(subjects.size).toBe(8);
  });

  it('the front desk note of an alternative is quoted, escaped in HTML; an empty note leaves no quote', () => {
    const m = render('booking_request_alternative', request('sr', 'Soba <b>2</b>\nod 3.11.'), 'Demo Hotel');
    expect(m.text).toContain('> Soba <b>2</b>\n> od 3.11.');
    expect(m.html).toContain('Soba &lt;b&gt;2&lt;/b&gt;<br>od 3.11.');
    expect(render('booking_request_declined', request('en', '  '), 'Demo Hotel').html).not.toContain('<blockquote');
  });

  it('a card link mail has the amount, the escaped link and its expiry in Belgrade time', () => {
    const sr = render('card_link', cardLink('sr'), 'Demo Hotel');
    expect(sr.subject).toBe('Plaćanje karticom za rezervaciju R-2026-000123 — Demo Hotel');
    expect(sr.text).toContain('12.500,00 RSD');
    expect(sr.text).toContain('Plati karticom: https://hub.example/placanje/abc?x=1&y=2');
    expect(sr.text).toContain('Link važi do 2.11.2026. u 14:05.');
    expect(sr.html).toContain('href="https://hub.example/placanje/abc?x=1&amp;y=2"');
    const en = render('card_link', cardLink('en'), 'Demo Hotel');
    expect(en.text).toContain('Pay by card: https://hub.example/placanje/abc?x=1&y=2');
    expect(en.text).toContain('The link is valid until 2 November 2026 at 14:05.');
  });

  it('a portal invitation has the arrival, the link and its expiry, in both languages', () => {
    const sr = render('portal_invite', portal('sr'), 'Demo Hotel');
    expect(sr.text).toContain('Radujemo se Vašem dolasku 2.11.2026 (odlazak 4.11.2026).');
    expect(sr.text).toContain('Otvori online prijavu: https://hub.example/portal/abc');
    const en = render('portal_invite', portal('en'), 'Demo Hotel');
    expect(en.subject).toBe('Online check-in for reservation R-2026-000123 — Demo Hotel');
    expect(en.text).toContain('Open online check-in: https://hub.example/portal/abc');
    expect(en.text).toContain('until 4 November 2026 at 10:00.');
  });

  it('a link that is not http(s) is refused instead of mailed', () => {
    expect(() => render('portal_invite', { ...portal('sr'), url: 'javascript:alert(1)' }, 'Demo Hotel')).toThrow('http(s)');
  });
});
