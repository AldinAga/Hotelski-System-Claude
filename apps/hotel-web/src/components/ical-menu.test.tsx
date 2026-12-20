import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockFetch } from '@/test/fetch-mock';
import { AppShell } from './app-shell';

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

const withModules = (modules: string[], role: string) =>
  mockFetch({
    'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
    'GET /api/auth/me': { body: { role } },
  });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('iCal menu entry', () => {
  it('owner, manager and receptionist see "iCal kalendari" with hotel.channels', async () => {
    for (const role of ['owner', 'manager', 'receptionist']) {
      withModules(['hotel.core', 'hotel.channels'], role);
      const { unmount } = render(<AppShell>sadržaj</AppShell>);
      expect(await screen.findByRole('link', { name: 'iCal kalendari' })).toHaveAttribute('href', '/podesavanja/ical');
      unmount();
    }
  });

  it('the entry is gone without hotel.channels', async () => {
    const calls = withModules(['hotel.core', 'hotel.housekeeping'], 'manager');
    render(<AppShell>sadržaj</AppShell>);
    await screen.findByRole('link', { name: 'Čišćenje' });
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/auth/me').length).toBeGreaterThanOrEqual(1));
    await settle();
    expect(screen.queryByRole('link', { name: 'iCal kalendari' })).toBeNull();
  });

  it('the entry is gone for housekeeping, even with the module', async () => {
    const calls = withModules(['hotel.core', 'hotel.channels', 'hotel.housekeeping'], 'housekeeping');
    render(<AppShell>sadržaj</AppShell>);
    await screen.findByRole('link', { name: 'Čišćenje' });
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/auth/me').length).toBeGreaterThanOrEqual(1));
    await settle();
    expect(screen.queryByRole('link', { name: 'iCal kalendari' })).toBeNull();
  });
});
