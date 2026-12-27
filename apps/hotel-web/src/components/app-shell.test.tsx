import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { AppShell } from './app-shell';

// Waits (RTL waitFor, and this pause) run inside act(): the menus fetch the
// licence and the role on their own, and answers landing outside act warn.
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

const licence = (state: string) => ({
  'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state } },
});

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AppShell', () => {
  it('in safe mode (EXPIRED) "Nova rezervacija" in the menu is not a link; the other links stay', async () => {
    mockFetch(licence('EXPIRED'));
    render(<AppShell>sadržaj</AppShell>);
    // The banner proves the licence answer has arrived.
    await screen.findByRole('status');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Nova rezervacija' })).toBeNull());
    expect(screen.getByText('Nova rezervacija')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('link', { name: 'Kalendar' })).toHaveAttribute('href', '/kalendar');
  });

  // A revoked installation is still VALID (mode full), but the guard answers licence_revoked to every booking.
  // Mutation: NewReservationLink gated on the mode alone (mode !== 'full'): the link is rendered and the null assert fails.
  it('revoked but still VALID: "Nova rezervacija" is not a link and says the installation is revoked', async () => {
    mockFetch({ 'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'VALID', subscriptionStatus: 'revoked' } } });
    render(<AppShell>sadržaj</AppShell>);
    await waitFor(() => expect(screen.getByText('Nova rezervacija')).toHaveAttribute('aria-disabled', 'true'));
    expect(screen.queryByRole('link', { name: 'Nova rezervacija' })).toBeNull();
    expect(screen.getByText('Nova rezervacija')).toHaveAttribute('title', 'Instalacija je opozvana: nova rezervacija nije moguća.');
  });

  it('with a valid licence it is a link to the new reservation form', async () => {
    const calls = mockFetch(licence('VALID'));
    render(<AppShell>sadržaj</AppShell>);
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
    expect(screen.getByRole('link', { name: 'Nova rezervacija' })).toHaveAttribute('href', '/rezervacije/nova');
  });

  describe('housekeeping menu', () => {
    const withModules = (modules: string[]) =>
      mockFetch({ 'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } } });

    it('Čišćenje is in the menu when hotel.housekeeping is licensed', async () => {
      withModules(['hotel.core', 'hotel.housekeeping']);
      render(<AppShell>sadržaj</AppShell>);
      expect(await screen.findByRole('link', { name: 'Čišćenje' })).toHaveAttribute('href', '/ciscenje');
    });

    it('the entry disappears when hotel.housekeeping is not in the licence', async () => {
      const calls = withModules(['hotel.core']);
      render(<AppShell>sadržaj</AppShell>);
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/licence').length).toBeGreaterThanOrEqual(2));
      await settle();
      expect(screen.queryByRole('link', { name: 'Čišćenje' })).toBeNull();
    });

    it('it stays hidden when the licence cannot be read', async () => {
      const calls = mockFetch({ 'GET /api/licence': apiError(500, 'unknown') });
      render(<AppShell>sadržaj</AppShell>);
      await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
      await settle();
      expect(screen.queryByRole('link', { name: 'Čišćenje' })).toBeNull();
    });
  });

  describe('maintenance menu', () => {
    const withModules = (modules: string[]) =>
      mockFetch({ 'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } } });

    it('Održavanje is in the menu when hotel.maintenance is licensed', async () => {
      withModules(['hotel.core', 'hotel.maintenance']);
      render(<AppShell>sadržaj</AppShell>);
      expect(await screen.findByRole('link', { name: 'Održavanje' })).toHaveAttribute('href', '/odrzavanje');
    });

    it('the entry is not there without the module', async () => {
      const calls = withModules(['hotel.core', 'hotel.housekeeping']);
      render(<AppShell>sadržaj</AppShell>);
      await screen.findByRole('link', { name: 'Čišćenje' });
      expect(calls.filter((c) => c.url === '/api/licence').length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByRole('link', { name: 'Održavanje' })).toBeNull();
    });
  });

  describe('POS menu', () => {
    const withModules = (modules: string[], role = 'manager') =>
      mockFetch({
        'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
        'GET /api/auth/me': { body: { role } },
      });

    it('POS veza is in the menu when hotel.pos_link is licensed', async () => {
      withModules(['hotel.core', 'hotel.pos_link']);
      render(<AppShell>sadržaj</AppShell>);
      expect(await screen.findByRole('link', { name: 'POS veza' })).toHaveAttribute('href', '/podesavanja/pos');
    });

    it('it is hidden without the module, and for a receptionist', async () => {
      for (const [modules, role] of [[['hotel.core'], 'owner'], [['hotel.pos_link'], 'receptionist']] as const) {
        const calls = withModules([...modules], role);
        const { unmount } = render(<AppShell>sadržaj</AppShell>);
        await waitFor(() => expect(calls.filter((c) => c.url === '/api/auth/me').length).toBeGreaterThanOrEqual(1));
        await settle();
        expect(screen.queryByRole('link', { name: 'POS veza' })).toBeNull();
        unmount();
      }
    });
  });

  describe('online menu (phase 3)', () => {
    const PHASE_3 = ['hotel.core', 'hotel.booking_engine', 'hotel.website', 'hotel.guest_portal'];
    const withModules = (modules: string[], role = 'manager') =>
      mockFetch({
        'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
        'GET /api/auth/me': { body: { role } },
      });
    const ENTRIES: Array<[string, string]> = [
      ['Zahtevi', '/zahtevi'],
      ['Sajt', '/sajt'],
      ['Galerija', '/sajt/galerija'],
      ['Hub', '/podesavanja/hub'],
      ['Online rezervacije', '/podesavanja/online'],
      ['Vodič za goste', '/podesavanja/vodic'],
    ];

    it('a manager with every phase 3 module sees the six entries', async () => {
      withModules(PHASE_3);
      render(<AppShell>sadržaj</AppShell>);
      await screen.findByRole('link', { name: 'Vodič za goste' });
      for (const [name, href] of ENTRIES) expect(screen.getByRole('link', { name })).toHaveAttribute('href', href);
    });

    it('each entry follows its own module', async () => {
      const hidden: Record<string, string[]> = {
        'hotel.booking_engine': ['Zahtevi', 'Online rezervacije'],
        'hotel.website': ['Sajt', 'Galerija'],
        'hotel.guest_portal': ['Vodič za goste'],
      };
      for (const [missing, names] of Object.entries(hidden)) {
        withModules(PHASE_3.filter((m) => m !== missing));
        const { unmount } = render(<AppShell>sadržaj</AppShell>);
        await screen.findByRole('link', { name: 'Hub' });
        for (const [name] of ENTRIES) {
          if (names.includes(name)) expect([missing, screen.queryByRole('link', { name })]).toEqual([missing, null]);
          else expect(screen.getByRole('link', { name })).toBeInTheDocument();
        }
        unmount();
      }
    });

    it('a receptionist sees Zahtevi, Sajt and Galerija, not the settings', async () => {
      const calls = withModules(PHASE_3, 'receptionist');
      render(<AppShell>sadržaj</AppShell>);
      await screen.findByRole('link', { name: 'Zahtevi' });
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/auth/me').length).toBeGreaterThanOrEqual(1));
      await settle();
      expect(screen.getByRole('link', { name: 'Sajt' })).toBeInTheDocument();
      for (const name of ['Hub', 'Online rezervacije', 'Vodič za goste']) expect(screen.queryByRole('link', { name })).toBeNull();
    });
  });

  describe('menus of owner and manager only while the role is unknown', () => {
    it('POS veza and Firme stay hidden until the role is known', async () => {
      const calls = mockFetch({
        'GET /api/licence': { body: { activated: true, modules: ['hotel.core', 'hotel.pos_link', 'hotel.b2b'], limits: {}, state: 'VALID' } },
        'GET /api/auth/me': apiError(500, 'unknown'),
      });
      render(<AppShell>sadržaj</AppShell>);
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/auth/me').length).toBeGreaterThanOrEqual(1));
      await settle();
      expect(screen.queryByRole('link', { name: 'POS veza' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Firme' })).toBeNull();
    });
  });

  describe('business menu', () => {
    const menu = (role: string | null) =>
      mockFetch({
        ...licence('VALID'),
        'GET /api/auth/me': role === null ? apiError(500, 'unknown') : { body: { role } },
        'GET /api/business-day': { body: { day: '2026-11-02', lagDays: 0 } },
      });

    it('owner and manager see Poslovni dan, Poslovanje and Pravni profil', async () => {
      for (const role of ['owner', 'manager']) {
        menu(role);
        const { unmount } = render(<AppShell>sadržaj</AppShell>);
        expect(await screen.findByRole('link', { name: 'Poslovni dan' })).toHaveAttribute('href', '/poslovni-dan');
        expect(screen.getByRole('link', { name: 'Poslovanje' })).toHaveAttribute('href', '/podesavanja/poslovanje');
        expect(screen.getByRole('link', { name: 'Pravni profil' })).toHaveAttribute('href', '/podesavanja/pravni-profil');
        // Let the answers land so nothing is still pending when the test ends.
        await screen.findByText(/^Poslovni dan: 2\.11\./);
        unmount();
      }
    });

    it('recepcionar ne vidi Poslovanje ni Pravni profil u meniju, ali vidi Poslovni dan', async () => {
      const calls = menu('receptionist');
      render(<AppShell>sadržaj</AppShell>);
      await waitFor(() => expect(screen.queryByRole('link', { name: 'Poslovanje' })).toBeNull());
      expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true);
      expect(screen.queryByRole('link', { name: 'Pravni profil' })).toBeNull();
      expect(screen.getByRole('link', { name: 'Poslovni dan' })).toBeInTheDocument();
      await screen.findByText(/^Poslovni dan: 2\.11\./);
    });

    it('housekeeping has no business day entry, no badge and no settings', async () => {
      menu('housekeeping');
      render(<AppShell>sadržaj</AppShell>);
      await waitFor(() => expect(screen.queryByRole('link', { name: 'Poslovni dan' })).toBeNull());
      expect(screen.queryByRole('link', { name: 'Poslovanje' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Pravni profil' })).toBeNull();
    });

    it('while the role is unknown the entries stay (the API still refuses what it must)', async () => {
      const calls = menu(null);
      render(<AppShell>sadržaj</AppShell>);
      await waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
      expect(screen.getByRole('link', { name: 'Poslovanje' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Pravni profil' })).toBeInTheDocument();
      await screen.findByText(/^Poslovni dan: 2\.11\./);
    });
  });
});
