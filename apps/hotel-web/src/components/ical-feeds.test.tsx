import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IcalFeed } from '@/lib/ical-types';
import type { Unit } from '@/lib/types';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { IcalFeeds } from './ical-feeds';

const SECRET_URL = 'https://calendar.example.com/ical/secret-token-123.ics';

const FEED: IcalFeed = {
  id: 'f1',
  unitId: 'u1',
  unitName: 'Soba 1',
  direction: 'import',
  channel: 'airbnb',
  enabled: true,
  urlHost: 'calendar.example.com',
  status: 'ok',
  lastSuccessAt: '2026-12-20T08:00:00.000Z',
  lastAttemptAt: '2026-12-20T08:00:00.000Z',
  lastErrorCode: null,
  consecutiveErrors: 0,
  warnings: [],
  activeEvents: 3,
  nextPullAt: null,
  tokenRotatedAt: null,
};

const unit = (id: string, name: string, unitTypeId: string | null, active = true): Unit => ({
  id,
  name,
  unitTypeId,
  address: null,
  municipality: null,
  eturistaObjectId: null,
  active,
  cleanliness: 'clean',
});

// u1 and u2 share a type, u3 has its own, u4 is switched off.
const UNITS = [unit('u1', 'Soba 1', 't1'), unit('u2', 'Soba 2', 't1'), unit('u3', 'Apartman', 't2'), unit('u4', 'Stara soba', 't1', false)];

function setup(role = 'manager', feeds: IcalFeed[] = [FEED], extra: Parameters<typeof mockFetch>[0] = {}, modules = ['hotel.channels']) {
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
    'GET /api/auth/me': { body: { role } },
    'GET /api/ical/feeds': { body: feeds },
    'GET /api/units': { body: UNITS },
    ...extra,
  });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openForm() {
  await userEvent.click(await screen.findByRole('button', { name: 'Dodaj feed' }));
  const form = await screen.findByRole('dialog', { name: 'Novi iCal feed' });
  // The units arrive on their own; the form lists them once they are there.
  await within(form).findByRole('option', { name: 'Soba 1' });
  return form;
}

describe('IcalFeeds', () => {
  it('lists a feed with the host only, the status, the last sync and the number of events', async () => {
    setup();
    render(<IcalFeeds />);
    expect(await screen.findByText('Soba 1')).toBeInTheDocument();
    expect(screen.getByText('Adresa: calendar.example.com')).toBeInTheDocument();
    expect(screen.getByText('U redu')).toBeInTheDocument();
    expect(screen.getByText(/Poslednja uspešna sinhronizacija: 20\.12\.2026 09:00/)).toBeInTheDocument();
    expect(screen.getByText(/Aktivnih događaja: 3/)).toBeInTheDocument();
  });

  it('a receptionist sees the list and "Osveži sada", not "Dodaj", "Pauziraj" or "Obriši"', async () => {
    const calls = setup('receptionist');
    render(<IcalFeeds />);
    expect(await screen.findByRole('button', { name: /^Osveži sada/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Dodaj feed/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Obriši/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Pauziraj/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Promeni adresu/ })).toBeNull();
    expect(calls.some((c) => c.url === '/api/units')).toBe(false);
  });

  it('a manager sees every control', async () => {
    setup('manager');
    render(<IcalFeeds />);
    expect(await screen.findByRole('button', { name: 'Dodaj feed' })).toBeInTheDocument();
    for (const name of [/^Osveži sada/, /^Pauziraj/, /^Promeni adresu/, /^Obriši/]) {
      // "Dodaj feed" shows before the list has loaded, so wait for each row control.
      expect(await screen.findByRole('button', { name })).toBeInTheDocument();
    }
  });

  it('an expired licence: "Osveži sada" is disabled (an expired licence stops every pull; the list stays)', async () => {
    setup('receptionist', [FEED], { 'GET /api/licence': { body: { activated: true, modules: ['hotel.channels'], limits: {}, state: 'EXPIRED' } } });
    render(<IcalFeeds />);
    const button = await screen.findByRole('button', { name: /^Osveži sada/ });
    await waitFor(() => expect(button).toBeDisabled());
  });

  // A revoked installation is still VALID (mode full), but the guard answers licence_revoked to every iCal change. The
  // reason is the licence banner of the app shell (REVOKED_TEXT); this list has no hint of its own, as in safe mode.
  // Mutation: readOnly from the mode alone (useReadOnly without the lock): every button stays enabled.
  it('revoked but still VALID: Dodaj feed and every row control are disabled', async () => {
    setup('manager', [FEED], {
      'GET /api/licence': { body: { activated: true, modules: ['hotel.channels'], limits: {}, state: 'VALID', subscriptionStatus: 'revoked' } },
    });
    render(<IcalFeeds />);
    const buttons: HTMLElement[] = [];
    for (const name of [/^Osveži sada/, /^Pauziraj/, /^Promeni adresu/, /^Obriši/]) buttons.push(await screen.findByRole('button', { name }));
    buttons.push(screen.getByRole('button', { name: 'Dodaj feed' }));
    await waitFor(() => buttons.forEach((b) => expect(b).toBeDisabled()));
  });

  it('does not ask for feeds without the module or for housekeeping', async () => {
    for (const [role, modules] of [['manager', ['hotel.core']], ['housekeeping', ['hotel.channels']]] as const) {
      const calls = setup(role, [FEED], {}, [...modules]);
      const { unmount } = render(<IcalFeeds />);
      await waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
      await waitFor(() => expect(screen.queryByText('Učitavanje…')).toBeNull());
      expect(calls.some((c) => c.url === '/api/ical/feeds')).toBe(false);
      unmount();
    }
  });

  it('the form refuses http:// before sending anything', async () => {
    const calls = setup();
    render(<IcalFeeds />);
    const form = await openForm();
    await userEvent.selectOptions(within(form).getByLabelText('Jedinica'), 'u1');
    await userEvent.type(within(form).getByLabelText('Adresa kalendara sa kanala'), 'http://calendar.example.com/a.ics');
    await userEvent.click(within(form).getByRole('button', { name: 'Dodaj feed' }));
    expect(within(form).getByText(/Adresa mora počinjati sa https:\/\//)).toBeInTheDocument();
    expect(writes(calls)).toEqual([]);
  });

  it('the address field is type url, starts empty and a unit is required', async () => {
    const calls = setup();
    render(<IcalFeeds />);
    const form = await openForm();
    const field = within(form).getByLabelText('Adresa kalendara sa kanala');
    expect(field).toHaveAttribute('type', 'url');
    expect(field).toHaveValue('');
    await userEvent.type(field, SECRET_URL);
    await userEvent.click(within(form).getByRole('button', { name: 'Dodaj feed' }));
    expect(within(form).getByText('Izaberite jedinicu.')).toBeInTheDocument();
    expect(writes(calls)).toEqual([]);
  });

  it('creates an import feed, reloads the list and keeps the address out of the page', async () => {
    const calls = setup('manager', [FEED], { 'POST /api/ical/feeds': { status: 201, body: { feed: FEED } } });
    render(<IcalFeeds />);
    const form = await openForm();
    await userEvent.selectOptions(within(form).getByLabelText('Jedinica'), 'u1');
    await userEvent.selectOptions(within(form).getByLabelText('Kanal'), 'booking');
    await userEvent.type(within(form).getByLabelText('Adresa kalendara sa kanala'), `  ${SECRET_URL} `);
    await userEvent.click(within(form).getByRole('button', { name: 'Dodaj feed' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toEqual([
      { method: 'POST', url: '/api/ical/feeds', body: { unitId: 'u1', direction: 'import', channel: 'booking', url: SECRET_URL } },
    ]);
    expect(calls.filter((c) => c.url === '/api/ical/feeds' && c.method === 'GET')).toHaveLength(2);
    // The address went out once, in the POST body. No other call carries it (url, query or body), and the
    // page, its fields and the browser storage hold none of it after the form is closed.
    for (const c of calls.filter((x) => x.method !== 'POST')) expect(JSON.stringify(c)).not.toContain('secret-token-123');
    expect(document.body.textContent).not.toContain('secret-token-123');
    expect(screen.queryByDisplayValue(SECRET_URL)).toBeNull();
    expect(screen.queryByDisplayValue(/secret-token-123/)).toBeNull();
    for (const store of [window.localStorage, window.sessionStorage]) expect(JSON.stringify({ ...store })).not.toContain('secret-token-123');
  });

  it('shows the 422 of the API at the address field and keeps the form open', async () => {
    setup('manager', [FEED], {
      'POST /api/ical/feeds': apiError(422, 'validation_failed', 'poruka', { field: 'url', reason: 'address_not_public' }),
    });
    render(<IcalFeeds />);
    const form = await openForm();
    await userEvent.selectOptions(within(form).getByLabelText('Jedinica'), 'u1');
    await userEvent.type(within(form).getByLabelText('Adresa kalendara sa kanala'), 'https://192.168.1.10/a.ics');
    await userEvent.click(within(form).getByRole('button', { name: 'Dodaj feed' }));
    const field = within(form).getByLabelText('Adresa kalendara sa kanala');
    expect(await within(form).findByText('Adresa vodi na privatnu mrežu i ne može se povlačiti.')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('dialog', { name: 'Novi iCal feed' })).toBeInTheDocument();
    // The error names the rule, never the address.
    expect(document.body.textContent).not.toContain('192.168.1.10');
  });

  it('a second feed for the same unit and channel is explained in the form', async () => {
    setup('manager', [FEED], { 'POST /api/ical/feeds': apiError(409, 'ical_feed_exists') });
    render(<IcalFeeds />);
    const form = await openForm();
    await userEvent.selectOptions(within(form).getByLabelText('Jedinica'), 'u1');
    await userEvent.type(within(form).getByLabelText('Adresa kalendara sa kanala'), SECRET_URL);
    await userEvent.click(within(form).getByRole('button', { name: 'Dodaj feed' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Za ovu jedinicu i kanal već postoji feed.');
  });

  it('a unit whose type has more units gets the note; a unit alone in its type and a switched-off unit do not count', async () => {
    setup();
    render(<IcalFeeds />);
    const form = await openForm();
    const select = within(form).getByLabelText('Jedinica');
    expect(within(select).queryByRole('option', { name: 'Stara soba' })).toBeNull();
    expect(within(form).queryByText(/Svaka jedinica je poseban oglas/)).toBeNull();
    await userEvent.selectOptions(select, 'u1');
    expect(within(form).getByText(/Ovaj tip ima više jedinica\. Svaka jedinica je poseban oglas/)).toBeInTheDocument();
    await userEvent.selectOptions(select, 'u3');
    expect(within(form).queryByText(/Svaka jedinica je poseban oglas/)).toBeNull();
  });

  it('a stale feed shows when it went stale and warns about double booking', async () => {
    setup('receptionist', [{ ...FEED, status: 'stale' }]);
    render(<IcalFeeds />);
    expect(await screen.findByText(/Zastarelo od 20\.12\.2026 09:00/)).toBeInTheDocument();
    expect(screen.getByText(/proverite kanal ručno pre prodaje/)).toBeInTheDocument();
  });

  it('a fresh feed has no stale mark', async () => {
    setup();
    render(<IcalFeeds />);
    await screen.findByText('Soba 1');
    expect(screen.queryByText(/Zastarelo od/)).toBeNull();
  });

  describe('a failing feed', () => {
    const FAILING: IcalFeed = { ...FEED, status: 'failing', lastErrorCode: 'address_not_public', consecutiveErrors: 2 };
    // lastSuccessAt in FEED is 2026-12-20T08:00Z; only Date is faked, so waits and user events keep real timers.
    const at = (iso: string) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(iso));
    };

    it('with a fresh success (20 min) shows the error only, no stale mark', async () => {
      at('2026-12-20T08:20:00.000Z');
      setup('manager', [FAILING]);
      render(<IcalFeeds />);
      expect(await screen.findByText(/Poslednja greška: ime sajta vodi na privatnu/)).toBeInTheDocument();
      expect(screen.getByText(/Poslednja uspešna sinhronizacija: 20\.12\.2026 09:00/)).toBeInTheDocument();
      expect(screen.queryByText(/Zastarelo od/)).toBeNull();
      expect(screen.queryByText(/proverite kanal ručno pre prodaje/)).toBeNull();
    });

    it('with an old success (31 min) shows the stale mark with the time of the last success', async () => {
      at('2026-12-20T08:31:00.000Z');
      setup('manager', [FAILING]);
      render(<IcalFeeds />);
      expect(await screen.findByText(/Zastarelo od 20\.12\.2026 09:00/)).toBeInTheDocument();
      expect(screen.getByText(/proverite kanal ručno pre prodaje/)).toBeInTheDocument();
      expect(screen.getByText(/Poslednja greška: ime sajta vodi na privatnu/)).toBeInTheDocument();
    });

    it('exactly 30 min after the success is not yet stale', async () => {
      at('2026-12-20T08:30:00.000Z');
      setup('manager', [FAILING]);
      render(<IcalFeeds />);
      await screen.findByText(/Poslednja greška/);
      expect(screen.queryByText(/Zastarelo od/)).toBeNull();
    });

    it('that never succeeded says so, without "zastarelo od"', async () => {
      at('2026-12-21T08:00:00.000Z');
      setup('manager', [{ ...FAILING, lastSuccessAt: null }]);
      render(<IcalFeeds />);
      expect(await screen.findByText(/Još nije uspelo nijedno povlačenje/)).toBeInTheDocument();
      expect(screen.queryByText(/Zastarelo od/)).toBeNull();
      expect(screen.getByText(/Poslednja greška/)).toBeInTheDocument();
    });
  });

  it('every error code the sync job can write has its own words', async () => {
    // Codes of hotel-api: FetchFailure (safe-fetch.ts), parser errors (ical-parse.ts) and the job's own (ical-sync.scheduler.ts).
    const CODES = [
      'url_invalid', 'scheme_not_https', 'port_not_allowed', 'credentials_in_url', 'dns_failed', 'address_not_public',
      'too_many_redirects', 'timeout', 'too_large', 'http_status', 'tls_failed', 'network',
      'not_icalendar', 'truncated', 'too_many_events',
      'pull_failed', 'apply_failed', 'secret_unavailable',
    ];
    for (const code of CODES) {
      setup('manager', [{ ...FEED, status: 'failing', lastErrorCode: code, consecutiveErrors: 1 }]);
      const { unmount } = render(<IcalFeeds />);
      const line = await screen.findByText(/^Poslednja greška: /);
      expect([code, line.textContent?.includes(code)]).toEqual([code, false]);
      unmount();
    }
    expect(CODES).toHaveLength(18);
  });

  it('shows the warnings of the feed in words', async () => {
    setup('manager', [{ ...FEED, warnings: ['rrule_ignored'] }]);
    render(<IcalFeeds />);
    expect(await screen.findByText(/blokira se samo prva pojava/)).toBeInTheDocument();
  });

  it('an export feed says it arrives later and offers nothing that would make a link', async () => {
    setup('manager', [{ ...FEED, id: 'f2', direction: 'export', urlHost: null, status: 'export_unavailable', lastSuccessAt: null }]);
    render(<IcalFeeds />);
    expect(await screen.findByText('Izvoz stiže kasnije')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Osveži sada/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /link|token|rotir/i })).toBeNull();
  });

  it('"Osveži sada" posts, replaces the row and says so', async () => {
    const calls = setup('receptionist', [FEED], {
      'POST /api/ical/feeds/f1/refresh': { body: { ...FEED, activeEvents: 5 } },
    });
    render(<IcalFeeds />);
    await userEvent.click(await screen.findByRole('button', { name: /^Osveži sada/ }));
    expect(await screen.findByText(/Aktivnih događaja: 5/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Osvežen je feed: Soba 1, Airbnb.');
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/ical/feeds/f1/refresh', body: undefined }]);
  });

  it('a 429 of the refresh says how long to wait', async () => {
    setup('receptionist', [FEED], {
      'POST /api/ical/feeds/f1/refresh': apiError(429, 'ical_refresh_too_soon', 'poruka', { retryAfterSeconds: 45 }),
    });
    render(<IcalFeeds />);
    await userEvent.click(await screen.findByRole('button', { name: /^Osveži sada/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Feed je upravo osvežen. Pokušajte ponovo za 45 s.');
  });

  it('a paused feed cannot be pulled and offers "Nastavi"', async () => {
    setup('manager', [{ ...FEED, enabled: false, status: 'paused' }]);
    render(<IcalFeeds />);
    expect(await screen.findByRole('button', { name: /^Osveži sada/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Nastavi/ })).toBeInTheDocument();
  });

  it('"Pauziraj" sends enabled false', async () => {
    const calls = setup('manager', [FEED], { 'PATCH /api/ical/feeds/f1': { body: { ...FEED, enabled: false, status: 'paused' } } });
    render(<IcalFeeds />);
    await userEvent.click(await screen.findByRole('button', { name: /^Pauziraj/ }));
    expect(await screen.findByRole('button', { name: /^Nastavi/ })).toBeInTheDocument();
    expect(writes(calls)).toEqual([{ method: 'PATCH', url: '/api/ical/feeds/f1', body: { enabled: false } }]);
  });

  it('a new address goes out as a PATCH with the url only', async () => {
    const calls = setup('manager', [FEED], { 'PATCH /api/ical/feeds/f1': { body: FEED } });
    render(<IcalFeeds />);
    await userEvent.click(await screen.findByRole('button', { name: /^Promeni adresu/ }));
    const form = await screen.findByRole('dialog', { name: 'Nova adresa: Soba 1, Airbnb' });
    const field = within(form).getByLabelText('Adresa kalendara sa kanala');
    expect(field).toHaveValue('');
    await userEvent.type(field, SECRET_URL);
    await userEvent.click(within(form).getByRole('button', { name: 'Sačuvaj adresu' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toEqual([{ method: 'PATCH', url: '/api/ical/feeds/f1', body: { url: SECRET_URL } }]);
    expect(screen.getByRole('status')).toHaveTextContent('Povlačenje kreće odmah.');
    expect(screen.queryByDisplayValue(SECRET_URL)).toBeNull();
    expect(document.body.textContent).not.toContain('secret-token-123');
  });

  it('a new address on a paused feed does not promise a pull', async () => {
    const paused: IcalFeed = { ...FEED, enabled: false, status: 'paused' };
    setup('manager', [paused], { 'PATCH /api/ical/feeds/f1': { body: paused } });
    render(<IcalFeeds />);
    await userEvent.click(await screen.findByRole('button', { name: /^Promeni adresu/ }));
    const form = await screen.findByRole('dialog', { name: 'Nova adresa: Soba 1, Airbnb' });
    await userEvent.type(within(form).getByLabelText('Adresa kalendara sa kanala'), SECRET_URL);
    await userEvent.click(within(form).getByRole('button', { name: 'Sačuvaj adresu' }));
    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('Adresa je sačuvana. Feed je pauziran; povlačenje kreće kad ga nastavite.');
    expect(notice).not.toHaveTextContent('Povlačenje kreće odmah');
  });

  it('delete asks first, with the warning, and sends nothing before the confirmation', async () => {
    const calls = setup('manager', [FEED], { 'DELETE /api/ical/feeds/f1': { status: 204 } });
    render(<IcalFeeds />);
    await userEvent.click(await screen.findByRole('button', { name: /^Obriši: Soba 1/ }));
    const confirm = await screen.findByRole('dialog', { name: 'Obriši feed: Soba 1, Airbnb' });
    expect(confirm).toHaveTextContent('Blokade sa ovog feed-a se odmah uklanjaju.');
    expect(writes(calls)).toEqual([]);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Obriši feed' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toEqual([{ method: 'DELETE', url: '/api/ical/feeds/f1', body: undefined }]);
    expect(calls.filter((c) => c.url === '/api/ical/feeds' && c.method === 'GET')).toHaveLength(2);
  });

  it('cancelling the delete sends nothing', async () => {
    const calls = setup();
    render(<IcalFeeds />);
    await userEvent.click(await screen.findByRole('button', { name: /^Obriši: Soba 1/ }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Odustani' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes(calls)).toEqual([]);
  });

  it('an export link the API returns is shown once and is gone from the page after closing', async () => {
    const LINK = 'https://hub.example.com/api/hub/v1/ical/TOKEN123abc.ics';
    const calls = setup('manager', [FEED], {
      'POST /api/ical/feeds': { status: 201, body: { feed: FEED, exportUrl: LINK } },
    });
    render(<IcalFeeds />);
    const form = await openForm();
    await userEvent.selectOptions(within(form).getByLabelText('Jedinica'), 'u1');
    await userEvent.type(within(form).getByLabelText('Adresa kalendara sa kanala'), SECRET_URL);
    await userEvent.click(within(form).getByRole('button', { name: 'Dodaj feed' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link za izvoz: Soba 1, Airbnb' });
    expect(within(dialog).getByLabelText('Link kalendara')).toHaveValue(LINK);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Zatvori' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByDisplayValue(LINK)).toBeNull();
    expect(document.body.textContent).not.toContain('TOKEN123abc');
    expect(calls.filter((c) => c.method === 'GET' && c.url === '/api/ical/feeds').length).toBeGreaterThanOrEqual(2);
  });
});
