import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { BusinessMenu, ReportsMenu } from './nav-links';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('BusinessMenu: the Licenca link', () => {
  it.each(['owner', 'manager'])('%s sees it, beside Pravni profil', async (role) => {
    mockFetch({ 'GET /api/auth/me': { body: { role } }, 'GET /api/business-day': apiError(403, 'forbidden_role') });
    render(<BusinessMenu />);
    const link = await screen.findByRole('link', { name: 'Licenca' });
    expect(link).toHaveAttribute('href', '/podesavanja/licenca');
    const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs.indexOf('/podesavanja/licenca')).toBe(hrefs.indexOf('/podesavanja/pravni-profil') + 1);
  });

  it.each(['receptionist', 'housekeeping'])('%s does not see it, nor Pravni profil', async (role) => {
    const calls = mockFetch({ 'GET /api/auth/me': { body: { role } }, 'GET /api/business-day': apiError(403, 'forbidden_role') });
    render(<BusinessMenu />);
    // The role is known only after the call; wait for it before asserting the absence.
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    await vi.waitFor(() => expect(screen.queryByRole('link', { name: 'Pravni profil' })).toBeNull());
    expect(screen.queryByRole('link', { name: 'Licenca' })).toBeNull();
  });
});

describe('ReportsMenu: the Izveštaji link', () => {
  const licence = (modules: string[]) => ({ 'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } } });

  it.each(['owner', 'manager', 'receptionist'])('%s sees it', async (role) => {
    mockFetch({ ...licence(['hotel.core', 'hotel.folio']), 'GET /api/auth/me': { body: { role } } });
    render(<ReportsMenu />);
    expect(await screen.findByRole('link', { name: 'Izveštaji' })).toHaveAttribute('href', '/izvestaji');
  });

  it('housekeeping does not see it', async () => {
    const calls = mockFetch({ ...licence(['hotel.core', 'hotel.folio']), 'GET /api/auth/me': { body: { role: 'housekeeping' } } });
    render(<ReportsMenu />);
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/licence')).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('link', { name: 'Izveštaji' })).toBeNull();
  });

  it('is hidden while the role is unknown (the revenue is not for every role)', async () => {
    const calls = mockFetch({ ...licence(['hotel.core', 'hotel.folio']), 'GET /api/auth/me': apiError(500, 'unknown') });
    render(<ReportsMenu />);
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('link', { name: 'Izveštaji' })).toBeNull();
  });
});