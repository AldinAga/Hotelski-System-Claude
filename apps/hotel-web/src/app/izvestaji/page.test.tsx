import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { MESSAGES } from '@/lib/messages';
import { files, type OccupancyReport, type RevenueReport, type TouristTaxReport } from '@/lib/reports';
import { apiError, mockFetch, type Call, type Reply } from '@/test/fetch-mock';
import ReportsLayout from './layout';
import ReportsPage from './page';

// Numbers of the shared fixture of hotel-api (docs/superpowers/plans/2026-12-23-izvestaji.md): the open day is
// 2026-11-04, the range of the page starts on the first of the month and ends on that day (to = 11-05, exclusive).

const OCC: OccupancyReport = {
  from: '2026-11-01',
  to: '2026-11-05',
  days: [
    { day: '2026-11-02', total: 3, outOfService: 0, ownerUse: 1, channel: 1, sold: 1, expected: 0, available: 2, occupancyBp: 6364, soldOnlyBp: 3333 },
    { day: '2026-11-03', total: 0, outOfService: 0, ownerUse: 0, channel: 0, sold: 0, expected: 0, available: 0, occupancyBp: null, soldOnlyBp: null },
  ],
  totals: { total: 3, outOfService: 0, ownerUse: 1, channel: 1, sold: 1, expected: 0, available: 2, occupancyBp: 6667, soldOnlyBp: 3333 },
  units: [
    { unitId: 'u1', unitTypeId: 't1', name: 'A-1', typeName: 'Tip A', soldNights: 3, expectedNights: 0, outOfServiceNights: 0, ownerUseNights: 0, channelNights: 0, availableNights: 4, occupancyBp: 7500 },
  ],
};

const m3 = (gross: number, net: number, vat: number) => ({ grossMinor: gross, netMinor: net, vatMinor: vat });

const REV: RevenueReport = {
  from: '2026-11-01',
  to: '2026-11-05',
  granularity: 'day',
  throughDay: '2026-11-04',
  currency: 'RSD',
  vatPayer: true,
  vatIncomplete: false,
  unratedGrossMinor: 0,
  periods: [
    { period: '2026-11-03', complete: true, accommodation: m3(1_000_000, 833_333, 166_667), other: m3(110_000, 100_000, 10_000), total: m3(1_110_000, 933_333, 176_667) },
    { period: '2026-11-04', complete: false, accommodation: m3(0, 0, 0), other: m3(0, 0, 0), total: m3(0, 0, 0) },
  ],
  units: [{ unitId: 'u1', unitTypeId: 't1', name: 'A-1', accommodation: m3(2_000_000, 1_666_666, 333_334), other: m3(110_000, 100_000, 10_000), total: m3(2_110_000, 1_766_666, 343_334) }],
  totals: { total: m3(2_110_000, 1_766_666, 343_334), noShowNetMinor: 0, soldNights: 2, availableNights: 4, adrMinor: 833_333, revparMinor: 416_667 },
  notRevenue: { touristTaxMinor: 30_000, depositMinor: 0 },
};

const TAX_WITH_AMOUNTS: TouristTaxReport = {
  from: '2026-11-01',
  to: '2026-11-05',
  granularity: 'day',
  throughDay: '2026-11-04',
  periods: [{ period: '2026-11-03', adultNights: 2, childNights: 1, chargedMinor: 30_000 }],
  totals: { adultNights: 2, childNights: 1, chargedMinor: 30_000 },
};
// The API leaves the key out for the others: not 0, not null.
const TAX_WITHOUT_AMOUNTS: TouristTaxReport = {
  ...TAX_WITH_AMOUNTS,
  periods: [{ period: '2026-11-03', adultNights: 2, childNights: 1 }],
  totals: { adultNights: 2, childNights: 1 },
};

interface Setup {
  role?: string;
  modules?: string[];
  state?: string;
  routes?: Record<string, Reply | ((call: Call) => Reply | Promise<Reply>)>;
}

function setup({ role = 'owner', modules = ['hotel.core', 'hotel.folio'], state = 'VALID', routes = {} }: Setup = {}) {
  const amounts = role === 'owner' || role === 'manager';
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules, limits: {}, state } },
    'GET /api/auth/me': { body: { role } },
    'GET /api/business-day': { body: { day: '2026-11-04', today: '2026-11-04' } },
    'GET /api/reports/occupancy': { body: OCC },
    'GET /api/reports/revenue': { body: REV },
    'GET /api/reports/tourist-tax': { body: amounts ? TAX_WITH_AMOUNTS : TAX_WITHOUT_AMOUNTS },
    ...routes,
  });
}

const page = () =>
  render(
    <ReportsLayout>
      <ReportsPage />
    </ReportsLayout>,
  );
const heading = (name: string) => screen.findByRole('heading', { level: 2, name });
const csvRequests = (calls: Call[]) => calls.filter((c) => c.url.includes('format=csv'));

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Izveštaji: who sees which card', () => {
  it('receptionist sees Popunjenost and Noćenja, no Prihod, and never asks for the revenue', async () => {
    const calls = setup({ role: 'receptionist' });
    page();
    await heading('Popunjenost');
    await heading('Noćenja i boravišna taksa');
    expect(screen.queryByRole('heading', { level: 2, name: 'Prihod' })).toBeNull();
    expect(calls.some((c) => c.url.startsWith('/api/reports/revenue'))).toBe(false);
  });

  it('receptionist: the Noćenja card has no Zaduženo column and no amount; the manager has both', async () => {
    setup({ role: 'receptionist' });
    const first = page();
    await heading('Noćenja i boravišna taksa');
    await screen.findByText('Noćenja po danima');
    expect(screen.queryByRole('columnheader', { name: 'Zaduženo' })).toBeNull();
    expect(screen.queryByText('300,00')).toBeNull();
    first.unmount();
    vi.unstubAllGlobals();

    setup({ role: 'manager' });
    page();
    await screen.findByRole('columnheader', { name: 'Zaduženo' });
    expect(screen.getAllByText('300,00').length).toBeGreaterThan(0);
  });

  it('housekeeping has no card at all and asks for no report', async () => {
    const calls = setup({ role: 'housekeeping' });
    page();
    await screen.findByText('Nijedan izveštaj nije dostupan za vašu ulogu i licencu.');
    for (const name of ['Popunjenost', 'Prihod', 'Noćenja i boravišna taksa']) {
      expect(screen.queryByRole('heading', { level: 2, name })).toBeNull();
    }
    expect(calls.some((c) => c.url.startsWith('/api/reports/'))).toBe(false);
  });

  it('without hotel.folio there is no Prihod and no Noćenja card', async () => {
    const calls = setup({ modules: ['hotel.core'] });
    page();
    await heading('Popunjenost');
    expect(screen.queryByRole('heading', { level: 2, name: 'Prihod' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: 'Noćenja i boravišna taksa' })).toBeNull();
    expect(calls.some((c) => c.url.startsWith('/api/reports/revenue') || c.url.startsWith('/api/reports/tourist-tax'))).toBe(false);
  });
});

describe('Izveštaji: numbers as the server sent them', () => {
  it('amounts are shown with VAT and without it: 2110000 as 21.100,00 and 1766666 as 17.666,66', async () => {
    setup();
    page();
    // The heading is there before the answer: wait for the data, not for the card.
    expect((await screen.findAllByText('21.100,00')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('17.666,66').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('columnheader', { name: 'Ukupno sa PDV-om' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('columnheader', { name: 'Ukupno bez PDV-a' }).length).toBeGreaterThan(0);
    // ADR 833_333 and RevPAR 416_667 as the API worked them out.
    expect(screen.getByText(/^ADR/).nextElementSibling).toHaveTextContent('8.333,33');
    expect(screen.getByText(/^RevPAR/).nextElementSibling).toHaveTextContent('4.166,67');
  });

  it('6364 bp is 63,64 % and null is a dash', async () => {
    setup();
    page();
    expect((await screen.findAllByText('63,64 %')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('–').length).toBeGreaterThan(0);
  });

  it('a day that is not closed carries a note and its period is marked as partial', async () => {
    setup();
    page();
    expect(await screen.findByText('Prihod je prikazan do dana 3.11.2026 (dan koji nije zatvoren nije u zbiru ADR i RevPAR).')).toBeInTheDocument();
    expect(screen.getAllByText('Delimično: dan nije zatvoren')).toHaveLength(1);
    expect(screen.getAllByText('Zatvoreno')).toHaveLength(1);
  });

  it('403 safe_mode_blocked shows the message of messages.ts, not an empty card', async () => {
    setup({ routes: { 'GET /api/reports/occupancy': apiError(403, 'safe_mode_blocked') } });
    page();
    expect(await screen.findByText(MESSAGES.safe_mode_blocked)).toBeInTheDocument();
  });

  it('on a 375 px screen the tables sit in a box that scrolls sideways', async () => {
    setup();
    const { container } = page();
    await waitFor(() => expect(container.querySelectorAll('table.report-table').length).toBeGreaterThanOrEqual(5));
    const tables = container.querySelectorAll('table.report-table');
    for (const table of tables) {
      expect(table.closest('.report-scroll')).not.toBeNull();
      expect(table.querySelector('caption')).not.toBeNull();
      expect(table.querySelector('th[scope="col"]')).not.toBeNull();
    }
  });
});

describe('Izveštaji: licence', () => {
  it('expired licence: the cards are shown with the read-only strip, and the CSV button works', async () => {
    const calls = setup({ state: 'EXPIRED' });
    const save = vi.spyOn(files, 'save').mockImplementation(() => undefined);
    page();
    expect(await screen.findByText('Licenca je istekla: izveštaji su samo za pregled.')).toBeInTheDocument();
    await heading('Popunjenost');
    await userEvent.click(screen.getByRole('button', { name: 'Preuzmi CSV: Popunjenost' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][1]).toBe('izvestaj-popunjenost-2026-11-01_2026-11-05.csv');
    expect(csvRequests(calls).map((c) => c.url)).toEqual(['/api/reports/occupancy?from=2026-11-01&to=2026-11-05&format=csv']);
  });

  it('INVALID licence: no "samo za pregled" strip (nothing is readable), the cards say what the API said', async () => {
    const refused = apiError(403, 'invalid_license');
    setup({
      state: 'INVALID',
      routes: { 'GET /api/reports/occupancy': refused, 'GET /api/reports/revenue': refused, 'GET /api/reports/tourist-tax': refused },
    });
    page();
    expect((await screen.findAllByText(MESSAGES.invalid_license)).length).toBeGreaterThan(0);
    expect(screen.queryByText('Licenca je istekla: izveštaji su samo za pregled.')).toBeNull();
  });

  it('EXPIRED with hard_lock: the strip says "samo za pregled" (the page does not read expiryMode), while the API refuses; the message of the API is shown too', async () => {
    // Finding, not a wish: the strip follows the state only. With expiry_mode hard_lock the API answers
    // 403 expired_hard_lock on every report, so the strip over-promises; the card message is the truth.
    const refused = apiError(403, 'expired_hard_lock');
    setup({
      state: 'EXPIRED',
      routes: {
        'GET /api/licence': { body: { activated: true, modules: ['hotel.core', 'hotel.folio'], limits: {}, state: 'EXPIRED', expiryMode: 'hard_lock' } },
        'GET /api/reports/occupancy': refused,
        'GET /api/reports/revenue': refused,
        'GET /api/reports/tourist-tax': refused,
      },
    });
    page();
    expect((await screen.findAllByText(MESSAGES.expired_hard_lock)).length).toBeGreaterThan(0);
    // Mutation caught: hiding the strip (removing it, or reading expiryMode to drop it) fails here; the test used to pass either way.
    expect(await screen.findByText('Licenca je istekla: izveštaji su samo za pregled.')).toBeInTheDocument();
  });

  // A suspension or a revocation locks reading too (licence.guard.ts), so the strip names it and says nothing is readable.
  // Mutation: the strip as the fixed expiry sentence (or shown for mode 'safe' only): the suspended row shows "istekla"
  // and the revoked VALID row shows no strip, so the findByText fails in both.
  it.each([
    ['EXPIRED', 'suspended', 'Pretplata je suspendovana: izveštaji nisu dostupni.'],
    ['VALID', 'revoked', 'Instalacija je opozvana: izveštaji nisu dostupni.'],
  ])('%s and %s: the strip names the lock, not an expiry', async (state, subscriptionStatus, strip) => {
    const refused = apiError(403, subscriptionStatus === 'revoked' ? 'licence_revoked' : 'licence_suspended');
    setup({
      routes: {
        'GET /api/licence': { body: { activated: true, modules: ['hotel.core', 'hotel.folio'], limits: {}, state, expiryMode: 'safe_mode', subscriptionStatus } },
        'GET /api/reports/occupancy': refused,
        'GET /api/reports/revenue': refused,
        'GET /api/reports/tourist-tax': refused,
      },
    });
    page();
    expect(await screen.findByText(strip)).toBeInTheDocument();
    expect(screen.queryByText('Licenca je istekla: izveštaji su samo za pregled.')).toBeNull();
  });

  it('no strip while the licence is valid', async () => {
    setup();
    page();
    await heading('Popunjenost');
    expect(screen.queryByText('Licenca je istekla: izveštaji su samo za pregled.')).toBeNull();
  });
});

describe('Izveštaji: range and CSV', () => {
  it('Preuzmi CSV asks for the same from, to and granularity as the view', async () => {
    const calls = setup();
    const save = vi.spyOn(files, 'save').mockImplementation(() => undefined);
    page();
    await heading('Prihod');
    await userEvent.selectOptions(screen.getByLabelText('Grupisanje'), 'month');
    fireEvent.change(screen.getByLabelText('Od'), { target: { value: '2026-10-01' } });
    await userEvent.click(screen.getByRole('button', { name: 'Prikaži' }));
    await waitFor(() =>
      expect(calls.some((c) => c.url === '/api/reports/revenue?from=2026-10-01&to=2026-11-05&granularity=month')).toBe(true),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Preuzmi CSV: Prihod' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(csvRequests(calls).map((c) => c.url)).toContain('/api/reports/revenue?from=2026-10-01&to=2026-11-05&granularity=month&format=csv');
    expect(save.mock.calls[0][1]).toBe('izvestaj-prihod-2026-10-01_2026-11-05.csv');
  });

  it('a CSV that is refused saves no file and shows the message', async () => {
    const save = vi.spyOn(files, 'save').mockImplementation(() => undefined);
    setup({
      routes: {
        'GET /api/reports/occupancy': (call) => (call.url.includes('format=csv') ? apiError(403, 'module_not_licensed') : { body: OCC }),
      },
    });
    page();
    await heading('Popunjenost');
    await userEvent.click(screen.getByRole('button', { name: 'Preuzmi CSV: Popunjenost' }));
    expect(await screen.findByText(MESSAGES.module_not_licensed)).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it('a range longer than 366 days turns Prikaži off and says why', async () => {
    const calls = setup();
    page();
    await heading('Popunjenost');
    // The heading shows before the reports are fetched, and the owner's three cards fetch one report each:
    // wait for all three, so a late first load is not counted as a call the range change caused.
    const reportCalls = () => calls.filter((c) => c.url.startsWith('/api/reports/')).length;
    await waitFor(() => expect(reportCalls()).toBeGreaterThanOrEqual(3));
    const before = reportCalls();
    fireEvent.change(screen.getByLabelText('Od'), { target: { value: '2025-01-01' } });
    expect(screen.getByRole('button', { name: 'Prikaži' })).toBeDisabled();
    expect(screen.getByText('Opseg može imati najviše 366 dana.')).toBeInTheDocument();
    expect(calls.filter((c) => c.url.startsWith('/api/reports/')).length).toBe(before);
  });
});

describe('Izveštaji: back to top', () => {
  it('the page has the back-to-top button of the app shell', async () => {
    setup();
    page();
    await heading('Popunjenost');
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toHaveClass('back-to-top', 'back-to-top--app');
  });
});
