import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { csvName, downloadCsv, files, formatBp, formatMoney, rangeProblem, reportPath, reportsVisible } from './reports';

const modules = (...keys: string[]) => ({ has: (key: string) => keys.includes(key) });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('reportsVisible', () => {
  const both = modules('hotel.core', 'hotel.folio');

  it('owner and manager see all three reports and the amounts', () => {
    for (const role of ['owner', 'manager'] as const) {
      expect(reportsVisible(role, both)).toEqual({ occupancy: true, revenue: true, tax: true, amounts: true });
    }
  });

  it('receptionist sees occupancy and person-nights, no revenue and no amounts', () => {
    expect(reportsVisible('receptionist', both)).toEqual({ occupancy: true, revenue: false, tax: true, amounts: false });
  });

  it('housekeeping and an unknown role see nothing', () => {
    expect(reportsVisible('housekeeping', both)).toEqual({ occupancy: false, revenue: false, tax: false, amounts: false });
    expect(reportsVisible(null, both)).toEqual({ occupancy: false, revenue: false, tax: false, amounts: false });
  });

  it('the modules decide: without hotel.folio only the occupancy is left, without hotel.core none of it', () => {
    expect(reportsVisible('owner', modules('hotel.core'))).toEqual({ occupancy: true, revenue: false, tax: false, amounts: true });
    expect(reportsVisible('owner', modules('hotel.folio'))).toEqual({ occupancy: false, revenue: true, tax: true, amounts: true });
  });
});

describe('formatting', () => {
  it('6364 bp is 63,64 %, 0 is 0,00 %, 10000 is 100,00 %, null is a dash', () => {
    expect([formatBp(6364), formatBp(0), formatBp(10_000), formatBp(5), formatBp(null)]).toEqual(['63,64 %', '0,00 %', '100,00 %', '0,05 %', '–']);
  });

  it('money without a currency: 2110000 is 21.100,00, 1766666 is 17.666,66, a correction keeps its minus', () => {
    expect([formatMoney(2_110_000), formatMoney(1_766_666), formatMoney(-110_000), formatMoney(0)]).toEqual(['21.100,00', '17.666,66', '-1.100,00', '0,00']);
  });
});

describe('rangeProblem and paths', () => {
  it('366 days pass, 367 do not, an end before the start and a missing date are refused', () => {
    expect(rangeProblem('2026-01-01', '2026-12-31')).toBeNull(); // 365
    expect(rangeProblem('2026-01-01', '2027-01-01')).toBeNull(); // 366
    expect(rangeProblem('2026-01-01', '2027-01-02')).toBe('Opseg može imati najviše 366 dana.');
    expect(rangeProblem('2026-11-05', '2026-11-04')).toMatch(/ne može biti pre/);
    expect(rangeProblem('', '2026-11-04')).toBe('Unesite oba datuma.');
  });

  it('the paths carry the range, the grouping only for revenue and tax, and the format when asked', () => {
    const q = { from: '2026-11-01', to: '2026-11-05', granularity: 'month' as const };
    expect(reportPath('occupancy', q)).toBe('/reports/occupancy?from=2026-11-01&to=2026-11-05');
    expect(reportPath('revenue', q, 'csv')).toBe('/reports/revenue?from=2026-11-01&to=2026-11-05&granularity=month&format=csv');
    expect(csvName('taksa', q)).toBe('izvestaj-taksa-2026-11-01_2026-11-05.csv');
  });
});

describe('downloadCsv', () => {
  it('hands the body to the browser under the given name', async () => {
    mockFetch({ 'GET /api/reports/occupancy': { body: { x: 1 } } });
    const save = vi.spyOn(files, 'save').mockImplementation(() => undefined);
    await downloadCsv('/reports/occupancy?from=2026-11-01&to=2026-11-05&format=csv', 'a.csv');
    expect(save).toHaveBeenCalledTimes(1);
    // Not instanceof: jsdom's Blob and the one of fetch's Response are two classes.
    expect(save.mock.calls[0][0].size).toBeGreaterThan(0);
    expect(save.mock.calls[0][1]).toBe('a.csv');
  });

  it('a 403 throws the ApiError and saves nothing', async () => {
    mockFetch({ 'GET /api/reports/revenue': apiError(403, 'forbidden_role') });
    const save = vi.spyOn(files, 'save').mockImplementation(() => undefined);
    await expect(downloadCsv('/reports/revenue?from=2026-11-01&to=2026-11-05&format=csv', 'b.csv')).rejects.toMatchObject({
      status: 403,
      code: 'forbidden_role',
    });
    expect(save).not.toHaveBeenCalled();
  });

  it('a lost connection is network_error, and nothing is saved', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('failed'))));
    const save = vi.spyOn(files, 'save').mockImplementation(() => undefined);
    const err = await downloadCsv('/reports/occupancy?x=1', 'c.csv').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('network_error');
    expect(save).not.toHaveBeenCalled();
  });
});
