import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BookingPage, { generateMetadata } from './page';

const KEY = 'pk_demo_hotel_2026_abcdef';
const DBL = '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02';
const CONFIG = {
  languages: ['sr', 'en'],
  requestReplyHours: 2,
  maxGuests: 3,
  unitTypes: [{ id: DBL, name: { sr: 'Dvokrevetna soba', en: 'Double room' }, capacity: 3 }],
  turnstileSiteKey: null,
};
const SITE = {
  tenantId: 't',
  slug: 'demo-hotel',
  available: false,
  live: null,
  siteUrl: 'https://hub.example/_t/demo-hotel',
  bookingUrl: `https://hub.example/b/${KEY}`,
  frameAncestors: [],
  propertyName: 'Hotel Dunav',
};

let answers: Record<string, { status: number; body: unknown }>;
const asked: string[] = [];

beforeEach(() => {
  asked.length = 0;
  answers = {
    resolve: { status: 200, body: SITE },
    config: { status: 200, body: CONFIG },
    availability: { status: 200, body: { results: [], currency: 'RSD', freshAt: null } },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url);
      const kind = url.includes('/v1/sites/resolve') ? 'resolve' : url.includes('/config') ? 'config' : 'availability';
      const a = answers[kind];
      return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const open = async (query: Record<string, string> = {}) =>
  render(await BookingPage({ params: Promise.resolve({ publicKey: KEY }), searchParams: Promise.resolve(query) }));

describe('booking page /b/<key>', () => {
  it('stranica ima Back to top i lang atribut (sr i en)', async () => {
    const { container } = await open({ lang: 'sr' });
    expect(container.querySelector('.bk')).toHaveAttribute('lang', 'sr-Latn');
    expect(screen.getByRole('heading', { level: 1, name: 'Rezervišite boravak' })).toBeInTheDocument();
    expect(screen.getByText('Hotel Dunav')).toBeInTheDocument();
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'English' })).toHaveAttribute('href', `/b/${KEY}?lang=en`);

    const en = await open({ lang: 'de', embed: '1' });
    expect(en.container.querySelector('.bk')).toHaveAttribute('lang', 'en');
    expect(en.container.querySelector('.bk')).toHaveAttribute('data-embed');
    expect(screen.getByLabelText('Back to top', { selector: 'button' })).toBeInTheDocument();
    // Switching the language inside the widget keeps it a widget.
    expect(screen.getByRole('link', { name: 'Srpski' })).toHaveAttribute('href', `/b/${KEY}?embed=1&lang=sr`);
  });

  it('the dates of the link search at once from the browser (through /api/hub), with no guest data in the URL', async () => {
    await open({ arrival: '2027-07-01', departure: '2027-07-04', adults: '2' });
    await waitFor(() => expect(asked.some((u) => u.includes('/availability'))).toBe(true));
    expect(asked.find((u) => u.includes('/availability'))).toBe(`/api/hub/v1/public/${KEY}/availability?arrival=2027-07-01&departure=2027-07-04&adults=2&children=0`);
    expect(await screen.findByText(/nemamo slobodan smeštaj/)).toBeInTheDocument();
  });

  it('a link with a date that does not exist or more guests than the hotel takes does not search (W-M2)', async () => {
    const links: Array<Record<string, string>> = [
      { arrival: '2026-13-45', departure: '2027-07-04', adults: '2' },
      { arrival: '2027-02-30', departure: '2027-03-02', adults: '2' },
      { arrival: '2027-07-01', departure: '2027-07-04', adults: '2', children: '2' },
      { arrival: '2027-07-01', departure: '2027-07-04', adults: '9' },
    ];
    for (const query of links) {
      const view = await open(query);
      await new Promise((r) => setTimeout(r, 50));
      expect([query, asked.filter((u) => u.includes('/availability'))]).toEqual([query, []]);
      view.unmount();
    }
    // Control: the same link within maxGuests (3) searches.
    await open({ arrival: '2027-07-01', departure: '2027-07-04', adults: '2', children: '1' });
    await waitFor(() => expect(asked.some((u) => u.includes('/availability'))).toBe(true));
  });

  it('title names the hotel; an unknown key is the 404 page', async () => {
    expect(await generateMetadata({ params: Promise.resolve({ publicKey: KEY }), searchParams: Promise.resolve({ lang: 'en' }) })).toMatchObject({
      title: 'Book your stay | Hotel Dunav',
    });
    answers.resolve = { status: 404, body: { code: 'not_found' } };
    await expect(open()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
  });

  it('a hotel without online booking (403) gets a readable Serbian message with Back to top, not an error page', async () => {
    answers.config = { status: 403, body: { code: 'module_not_licensed', message: 'x', details: null } };
    await open();
    expect(screen.getByRole('alert')).toHaveTextContent('Online rezervacije trenutno nisu dostupne.');
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Proveri raspoloživost' })).toBeNull();
  });

  it('after a real licence expiry (resolve says so) the form is hidden and the message shown, though the cached config still answers 200', async () => {
    answers.resolve = { status: 200, body: { ...SITE, available: true, licence: 'expired' } };
    await open();
    expect(screen.getByRole('alert')).toHaveTextContent('Online rezervacije trenutno nisu dostupne.');
    expect(screen.queryByRole('button', { name: 'Proveri raspoloživost' })).toBeNull();
    expect(asked.some((u) => u.includes('/config'))).toBe(false);
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toBeInTheDocument();
  });
});
