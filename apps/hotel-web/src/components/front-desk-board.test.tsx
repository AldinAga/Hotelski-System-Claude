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
  arrivalsHidden: null as 'licence_suspended' | 'licence_revoked' | null,
});

const LICENCE_VALID = { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'VALID' } };
const LICENCE_SUSPENDED = { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'EXPIRED', subscriptionStatus: 'suspended' } };
/** Lets a GET /licence answer arrive, so a text that would follow it has had the chance to. */
const settle = () => new Promise<void>((r) => setTimeout(r, 20));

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

  // The reason comes from the board (arrivalsHidden), not from GET /licence: here the two disagree on purpose.
  // Mutation: the empty text chosen from useLicenceAccess().lock again (VALID licence: "Nema dolazaka" is shown), or
  // arrivalsHidden mapped to a fixed 'suspended' (the revoked case shows the suspended text).
  it.each([
    ['licence_suspended', 'Pretplata je suspendovana: dolasci se ne prikazuju, samo gosti u kući.'],
    ['licence_revoked', 'Instalacija je opozvana: dolasci se ne prikazuju, samo gosti u kući.'],
  ] as const)('arrivalsHidden %s: the empty arrivals list says why, even with a VALID licence answer', async (code, text) => {
    mockFetch({ 'GET /api/licence': LICENCE_VALID, 'GET /api/front-desk/board': { body: { ...empty('2026-11-03'), arrivalsHidden: code } } });
    render(<FrontDeskBoardView />);
    expect(await screen.findByText(text)).toBeInTheDocument();
    await settle();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText('Nema dolazaka za ovaj dan.')).toBeNull();
  });

  // Mutation: the text chosen from GET /licence (suspended here) instead of the board's null: the suspended text shows.
  it('arrivalsHidden null: the plain empty text, even with a suspended licence answer', async () => {
    mockFetch({ 'GET /api/licence': LICENCE_SUSPENDED, 'GET /api/front-desk/board': { body: empty('2026-11-03') } });
    render(<FrontDeskBoardView />);
    expect(await screen.findByText('Nema dolazaka za ovaj dan.')).toBeInTheDocument();
    await settle();
    expect(screen.getByText('Nema dolazaka za ovaj dan.')).toBeInTheDocument();
    expect(screen.queryByText(/dolasci se ne prikazuju/)).toBeNull();
  });
});
