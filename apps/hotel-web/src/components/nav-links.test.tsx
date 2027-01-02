import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { BusinessMenu, EturistaMenu, HousekeepingMenu, IcalMenu, ReportsMenu, ReservationsMenu, UsersMenu } from './nav-links';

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

describe('BusinessMenu: the MCP ključevi link', () => {
  const menu = (me: Parameters<typeof mockFetch>[0][string]) =>
    mockFetch({ 'GET /api/auth/me': me, 'GET /api/business-day': apiError(403, 'forbidden_role') });

  it('the owner sees it, after Licenca', async () => {
    menu({ body: { role: 'owner' } });
    render(<BusinessMenu />);
    expect(await screen.findByRole('link', { name: 'MCP ključevi' })).toHaveAttribute('href', '/podesavanja/mcp-kljucevi');
    const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs.indexOf('/podesavanja/mcp-kljucevi')).toBe(hrefs.indexOf('/podesavanja/licenca') + 1);
  });

  // Mutation: show it for SETTINGS_ROLES, or while the role is unknown -> the manager or the unknown case fails.
  it.each([
    ['manager', { body: { role: 'manager' } }],
    ['receptionist', { body: { role: 'receptionist' } }],
    ['housekeeping', { body: { role: 'housekeeping' } }],
    ['an unknown role', apiError(500, 'unknown')],
  ] as const)('%s does not see it', async (_who, me) => {
    const calls = menu(me);
    render(<BusinessMenu />);
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    await act(() => new Promise<void>((r) => setTimeout(r, 20)));
    expect(screen.queryByRole('link', { name: 'MCP ključevi' })).toBeNull();
  });
});

describe('UsersMenu: the Korisnici link', () => {
  const menu = (me: Parameters<typeof mockFetch>[0][string]) =>
    mockFetch({ 'GET /api/auth/me': me, 'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'VALID' } } });

  it.each(['owner', 'manager'])('%s sees it', async (role) => {
    menu({ body: { role } });
    render(<UsersMenu />);
    expect(await screen.findByRole('link', { name: 'Korisnici' })).toHaveAttribute('href', '/podesavanja/korisnici');
  });

  // Mutation: show it while the role is unknown, or for every known role -> the unknown or receptionist case fails.
  it.each([
    ['receptionist', { body: { role: 'receptionist' } }],
    ['housekeeping', { body: { role: 'housekeeping' } }],
    ['an unknown role', apiError(500, 'unknown')],
  ] as const)('%s does not see it', async (_who, me) => {
    const calls = menu(me);
    render(<UsersMenu />);
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/licence')).toBe(true));
    await act(() => new Promise<void>((r) => setTimeout(r, 20)));
    expect(screen.queryByRole('link', { name: 'Korisnici' })).toBeNull();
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
describe('EturistaMenu: the e-Turista link', () => {
  const setup = (modules: string[], role: string) =>
    mockFetch({
      'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
      'GET /api/auth/me': { body: { role } },
    });

  // Mutation: return null from EturistaMenu (or narrow ETURISTA_ROLES to SETTINGS_ROLES) -> no link, or none for the receptionist.
  it.each(['owner', 'manager', 'receptionist'])('%s with hotel.eturista sees it', async (role) => {
    setup(['hotel.core', 'hotel.eturista'], role);
    render(<EturistaMenu />);
    expect(await screen.findByRole('link', { name: 'e-Turista' })).toHaveAttribute('href', '/eturista');
  });

  // Mutation: drop the module check -> the link shows beside iCal kalendari (both read the same /licence and role).
  it('is hidden without hotel.eturista', async () => {
    setup(['hotel.core', 'hotel.channels'], 'receptionist');
    render(
      <>
        <EturistaMenu />
        <IcalMenu />
      </>,
    );
    // iCal kalendari needs the same two answers (modules and a front desk role): once it is there, both are in.
    await screen.findByRole('link', { name: 'iCal kalendari' });
    expect(screen.queryByRole('link', { name: 'e-Turista' })).toBeNull();
  });

  // Mutation: allow housekeeping in ETURISTA_ROLES (or check only the module) -> the link shows and this fails.
  it('housekeeping does not see it, even with the module', async () => {
    const calls = setup(['hotel.core', 'hotel.eturista', 'hotel.housekeeping'], 'housekeeping');
    render(
      <>
        <EturistaMenu />
        <HousekeepingMenu />
      </>,
    );
    await screen.findByRole('link', { name: 'Čišćenje' });
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    await act(() => new Promise<void>((r) => setTimeout(r, 20)));
    expect(screen.queryByRole('link', { name: 'e-Turista' })).toBeNull();
  });
});

describe('ReservationsMenu: the Rezervacije link', () => {
  it.each(['owner', 'manager', 'receptionist'])('%s sees it', async (role) => {
    const calls = mockFetch({ 'GET /api/auth/me': { body: { role } } });
    render(<ReservationsMenu />);
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    await act(() => new Promise<void>((r) => setTimeout(r, 20)));
    expect(screen.getByRole('link', { name: 'Rezervacije' })).toHaveAttribute('href', '/rezervacije');
  });

  // Mutation: show it to every role -> the link never goes away and this fails. It is visible until the role is known.
  it('housekeeping does not keep it', async () => {
    mockFetch({ 'GET /api/auth/me': { body: { role: 'housekeeping' } } });
    render(<ReservationsMenu />);
    await vi.waitFor(() => expect(screen.queryByRole('link', { name: 'Rezervacije' })).toBeNull());
  });
});
