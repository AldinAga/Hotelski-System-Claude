import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockFetch } from '@/test/fetch-mock';
import { RequestsMenu } from './requests-menu';

const licence = { activated: true, modules: ['hotel.core', 'hotel.booking_engine'], limits: {}, state: 'VALID' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('RequestsMenu', () => {
  it('shows the number of new requests beside "Zahtevi"', async () => {
    const calls = mockFetch({
      'GET /api/licence': { body: licence },
      'GET /api/auth/me': { body: { role: 'receptionist' } },
      'GET /api/booking-requests': { body: { requests: [{}, {}, {}], replyHours: 2, guaranteeOptions: ['pay_at_hotel'] } },
    });
    render(<RequestsMenu />);
    expect(await screen.findByText('Novih: 3')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Zahtevi' })).toHaveAttribute('href', '/zahtevi');
    expect(calls.find((c) => c.url.startsWith('/api/booking-requests'))!.url).toBe('/api/booking-requests?status=new');
  });

  it('says nothing for none, and housekeeping does not get the entry', async () => {
    mockFetch({
      'GET /api/licence': { body: licence },
      'GET /api/auth/me': { body: { role: 'receptionist' } },
      'GET /api/booking-requests': { body: { requests: [], replyHours: 2, guaranteeOptions: ['pay_at_hotel'] } },
    });
    const { unmount } = render(<RequestsMenu />);
    await screen.findByRole('link', { name: 'Zahtevi' });
    // The pending answers land inside act: no state update after the test has looked.
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByText(/Novih:/)).toBeNull();
    unmount();

    const calls = mockFetch({ 'GET /api/licence': { body: licence }, 'GET /api/auth/me': { body: { role: 'housekeeping' } } });
    render(<RequestsMenu />);
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByRole('link', { name: 'Zahtevi' })).toBeNull();
  });
});
