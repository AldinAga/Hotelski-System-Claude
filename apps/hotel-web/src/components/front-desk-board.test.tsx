import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { FrontDeskBoardView } from './front-desk-board';

const empty = (day: string, guest?: string) => ({
  day,
  arrivals: guest
    ? [
        {
          stayId: 's1',
          reservationId: 'r1',
          number: 'R-2026-000001',
          guest,
          unitId: 'u1',
          unitName: 'Soba 1',
          unitTypeId: 't1',
          arrival: day,
          departure: '2026-12-01',
          adults: 1,
          children: 0,
          status: 'expected',
          reservationStatus: 'confirmed',
          version: 1,
        },
      ]
    : [],
  overdueArrivals: [],
  departures: [],
  inHouse: [],
  truncated: false,
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('FrontDeskBoardView', () => {
  it('paints only the latest day when an older answer arrives late', async () => {
    let releaseFirst: () => void = () => undefined;
    const firstGate = new Promise<void>((r) => (releaseFirst = r));
    mockFetch({
      'GET /api/front-desk/board': async (c: Call) => {
        if (c.url.includes('day=2026-11-05')) return { body: empty('2026-11-05', 'Novi Dan') };
        await firstGate;
        return { body: empty('2026-11-03', 'Stari Dan') };
      },
    });
    render(<FrontDeskBoardView />);
    // The first read (no day) is still pending when the user picks another day.
    fireEvent.change(screen.getByLabelText('Dan'), { target: { value: '2026-11-05' } });
    expect(await screen.findByText(/Novi Dan/)).toBeInTheDocument();
    releaseFirst();
    await new Promise<void>((r) => setTimeout(r, 20));
    await waitFor(() => expect(screen.queryByText(/Stari Dan/)).toBeNull());
    expect(screen.getByLabelText('Dan')).toHaveValue('2026-11-05');
  });

  it('a day that fails to load does not leave the guests of the previous day on screen', async () => {
    mockFetch({
      'GET /api/front-desk/board': (c: Call) =>
        c.url.includes('day=2026-11-05') ? apiError(500, 'internal_error') : { body: empty('2026-11-03', 'Stari Dan') },
    });
    render(<FrontDeskBoardView />);
    expect(await screen.findByText(/Stari Dan/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Dan'), { target: { value: '2026-11-05' } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(/Stari Dan/)).toBeNull();
    expect(screen.queryByRole('heading', { name: /Dolasci/ })).toBeNull();
  });

  it('says so in each empty list', async () => {
    mockFetch({ 'GET /api/front-desk/board': { body: empty('2026-11-03') } });
    render(<FrontDeskBoardView />);
    expect(await screen.findByRole('heading', { name: 'Dolasci (0)' })).toBeInTheDocument();
    expect(screen.getByText('Nema dolazaka za ovaj dan.')).toBeInTheDocument();
    expect(screen.getByText('Nema odlazaka za ovaj dan.')).toBeInTheDocument();
    expect(screen.getByText('Trenutno nema gostiju u kući.')).toBeInTheDocument();
  });
});
