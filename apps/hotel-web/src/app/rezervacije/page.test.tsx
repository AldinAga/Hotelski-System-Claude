import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import ReservationsLayout from './layout';
import ReservationsPage from './page';

const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';
const R3 = '33333333-3333-4333-8333-333333333333';
const R4 = '44444444-4444-4444-8444-444444444444';
const R5 = '55555555-5555-4555-8555-555555555555';

function stay(id: string, reservationId: string, number: string, guest: string, over: Record<string, unknown> = {}) {
  return {
    stayId: `s-${id}`,
    reservationId,
    number,
    guest,
    unitId: `u-${id}`,
    unitName: `Soba ${id}`,
    unitTypeId: 'ut1',
    arrival: '2026-11-03',
    departure: '2026-11-05',
    adults: 2,
    children: 0,
    status: 'expected',
    reservationStatus: 'confirmed',
    version: 1,
    ...over,
  };
}

/** Distinct sizes (2, 1, 1, 3) and distinct guests, so a swapped or merged list shows. */
function board(over: Record<string, unknown> = {}) {
  return {
    day: '2026-11-03',
    arrivals: [stay('101', R1, 'R-2026-000001', 'Petar Petrović'), stay('102', R2, 'R-2026-000002', 'Ana Anić', { unitId: null, unitName: null })],
    overdueArrivals: [stay('103', R3, 'R-2026-000003', 'Marko Marković', { arrival: '2026-11-02' })],
    departures: [stay('104', R4, 'R-2026-000004', 'Jovana Jović', { status: 'in_house', arrival: '2026-11-01', departure: '2026-11-03' })],
    inHouse: [
      stay('201', R5, 'R-2026-000005', 'Ivan Ivić', { status: 'in_house', departure: '2026-11-08' }),
      stay('202', R5, 'R-2026-000006', 'Mina Minić', { status: 'in_house', departure: '2026-11-09' }),
      stay('203', R5, 'R-2026-000007', 'Nikola Nikolić', { status: 'in_house', departure: '2026-11-10' }),
    ],
    truncated: false,
    arrivalsHidden: null,
    ...over,
  };
}

const LICENCE = (state = 'VALID') => ({ 'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state } } });
const ROLE = (role: string) => ({ 'GET /api/auth/me': { body: { role } } });

function listOf(title: string) {
  const heading = screen.getByRole('heading', { name: title });
  return within(heading.closest('section') as HTMLElement);
}

function summary(i: number) {
  return {
    id: `res-${i}`,
    number: `R-2026-${String(i).padStart(6, '0')}`,
    status: 'confirmed',
    source: 'manual',
    holderName: `Gost ${i}`,
    arrival: '2026-11-03',
    departure: '2026-11-05',
    stayCount: 1,
    version: 1,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('/rezervacije: dolasci, odlasci i goste u kući', () => {
  it('shows the lists of the answer, each with its count in the title and its own guests', async () => {
    const calls = mockFetch({ ...LICENCE(), ...ROLE('receptionist'), 'GET /api/front-desk/board': { body: board() } });
    render(<ReservationsPage />);
    expect(await screen.findByRole('heading', { name: 'Dolasci (2)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Odlasci (1)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'U kući (3)' })).toBeInTheDocument();
    expect(listOf('Dolasci (2)').getByText(/Petar Petrović/)).toBeInTheDocument();
    expect(listOf('Dolasci (2)').getByText(/Ana Anić/)).toBeInTheDocument();
    expect(listOf('Dolasci (2)').queryByText(/Jovana Jović/)).toBeNull();
    expect(listOf('Odlasci (1)').getByText(/Jovana Jović/)).toBeInTheDocument();
    expect(listOf('U kući (3)').getByText(/Nikola Nikolić/)).toBeInTheDocument();
    expect(listOf('U kući (3)').queryByText(/Marko Marković/)).toBeNull();
    // The first read has no day: the API answers with the open business day, and the picker shows it.
    expect(calls.find((c) => c.url.startsWith('/api/front-desk/board'))?.url).toBe('/api/front-desk/board');
    expect(screen.getByLabelText('Dan')).toHaveValue('2026-11-03');
  });

  it('asks for the day the user picks', async () => {
    const calls = mockFetch({ ...LICENCE(), ...ROLE('receptionist'), 'GET /api/front-desk/board': { body: board() } });
    render(<ReservationsPage />);
    await screen.findByRole('heading', { name: 'Dolasci (2)' });
    fireEvent.change(screen.getByLabelText('Dan'), { target: { value: '2026-11-05' } });
    await waitFor(() => expect(calls.some((c) => c.url === '/api/front-desk/board?day=2026-11-05')).toBe(true));
    expect(screen.getByLabelText('Dan')).toHaveValue('2026-11-05');
  });

  it('puts a late arrival in its own list and says the business day is not closed', async () => {
    mockFetch({ ...LICENCE(), ...ROLE('receptionist'), 'GET /api/front-desk/board': { body: board() } });
    render(<ReservationsPage />);
    await screen.findByRole('heading', { name: 'Dolasci (2)' });
    const late = listOf('Kasni dolasci (1)');
    expect(late.getByText(/Marko Marković/)).toBeInTheDocument();
    expect(late.getByText(/poslovni dan nije zatvoren/)).toBeInTheDocument();
    expect(listOf('Dolasci (2)').queryByText(/Marko Marković/)).toBeNull();
  });

  it('has no late arrivals list when there are none', async () => {
    mockFetch({ ...LICENCE(), ...ROLE('receptionist'), 'GET /api/front-desk/board': { body: board({ overdueArrivals: [] }) } });
    render(<ReservationsPage />);
    await screen.findByRole('heading', { name: 'Dolasci (2)' });
    expect(screen.queryByRole('heading', { name: /Kasni dolasci/ })).toBeNull();
  });

  it('links a row to its reservation and says when the stay has no unit', async () => {
    mockFetch({ ...LICENCE(), ...ROLE('receptionist'), 'GET /api/front-desk/board': { body: board() } });
    render(<ReservationsPage />);
    await screen.findByRole('heading', { name: 'Dolasci (2)' });
    const arrivals = listOf('Dolasci (2)');
    expect(arrivals.getByRole('link', { name: /R-2026-000001/ })).toHaveAttribute('href', `/rezervacije/${R1}`);
    const withUnit = arrivals.getByRole('link', { name: /R-2026-000001/ }).closest('li') as HTMLElement;
    expect(within(withUnit).getByText('Soba 101')).toBeInTheDocument();
    expect(within(withUnit).queryByText('Jedinica nije dodeljena')).toBeNull();
    const noUnit = arrivals.getByRole('link', { name: /R-2026-000002/ }).closest('li') as HTMLElement;
    expect(within(noUnit).getByText('Jedinica nije dodeljena')).toBeInTheDocument();
    expect(within(withUnit).getByText('Očekuje se')).toBeInTheDocument();
    expect(within(listOf('U kući (3)').getByRole('link', { name: /R-2026-000005/ }).closest('li') as HTMLElement).getByText('U objektu')).toBeInTheDocument();
  });

  // Each list is a region named by its heading, so a screen reader can jump between Dolasci, Odlasci and U kući.
  // Mutation (written, not run): drop aria-labelledby from StayList in front-desk-board.tsx; a <section> without a
  // name has no region role, so getByRole('region', { name: 'Dolasci (2)' }) throws.
  it('names each list region by its heading', async () => {
    mockFetch({ ...LICENCE(), ...ROLE('receptionist'), 'GET /api/front-desk/board': { body: board() } });
    render(<ReservationsPage />);
    await screen.findByRole('heading', { name: 'Dolasci (2)' });
    for (const name of ['Kasni dolasci (1)', 'Dolasci (2)', 'Odlasci (1)', 'U kući (3)']) {
      expect(screen.getByRole('region', { name })).toBe(screen.getByRole('heading', { name }).closest('section'));
    }
    expect(within(screen.getByRole('region', { name: 'Odlasci (1)' })).getByText(/Jovana Jović/)).toBeInTheDocument();
  });

  it('says when a list was cut', async () => {
    mockFetch({ ...LICENCE(), ...ROLE('receptionist'), 'GET /api/front-desk/board': { body: board({ truncated: true }) } });
    render(<ReservationsPage />);
    expect(await screen.findByText(/presečena na 500 redova/)).toBeInTheDocument();
  });

  it('shows the server text when the board cannot be read', async () => {
    mockFetch({ ...LICENCE(), ...ROLE('receptionist'), 'GET /api/front-desk/board': apiError(403, 'forbidden_role') });
    render(<ReservationsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Vaša uloga nema pravo na ovu radnju.');
  });
});

describe('/rezervacije: pretraga', () => {
  const routes = (rows: unknown[] | ((c: Call) => unknown[])) => ({
    ...LICENCE(),
    ...ROLE('receptionist'),
    'GET /api/front-desk/board': { body: board() },
    'GET /api/reservations': (c: Call) => ({ body: typeof rows === 'function' ? rows(c) : rows }),
  });

  it('sends the trimmed term as q to GET /reservations and lists the answer with links', async () => {
    const calls = mockFetch(routes([summary(7)]));
    render(<ReservationsPage />);
    await screen.findByRole('heading', { name: 'Dolasci (2)' });
    await userEvent.type(screen.getByLabelText(/Broj, ime gosta/), '  Ana Anić ');
    await userEvent.click(screen.getByRole('button', { name: 'Traži' }));
    // The board above already lists R-2026-000007 (a guest in the house), so the answer is looked up inside the search section.
    const searchSection = within(screen.getByRole('heading', { name: 'Pretraga rezervacija' }).closest('section') as HTMLElement);
    const link = await searchSection.findByRole('link', { name: /R-2026-000007/ });
    expect(link).toHaveAttribute('href', '/rezervacije/res-7');
    const search = calls.filter((c) => c.url.startsWith('/api/reservations'));
    expect(search).toHaveLength(1);
    expect(new URLSearchParams(search[0].url.split('?')[1]).get('q')).toBe('Ana Anić');
  });

  it('says "Nema rezervacija" for an empty answer', async () => {
    mockFetch(routes([]));
    render(<ReservationsPage />);
    await screen.findByRole('heading', { name: 'Dolasci (2)' });
    expect(screen.queryByText('Nema rezervacija')).toBeNull();
    await userEvent.type(screen.getByLabelText(/Broj, ime gosta/), 'nema');
    await userEvent.click(screen.getByRole('button', { name: 'Traži' }));
    expect(await screen.findByText('Nema rezervacija')).toBeInTheDocument();
  });

  it('says the list is cut at 500 results, and not at 499', async () => {
    const n = { count: 500 };
    mockFetch(routes(() => Array.from({ length: n.count }, (_, i) => summary(i + 1))));
    render(<ReservationsPage />);
    await screen.findByRole('heading', { name: 'Dolasci (2)' });
    await userEvent.type(screen.getByLabelText(/Broj, ime gosta/), 'a');
    await userEvent.click(screen.getByRole('button', { name: 'Traži' }));
    expect(await screen.findByText(/Lista je presečena na prvih 500/)).toBeInTheDocument();
    n.count = 499;
    await userEvent.click(screen.getByRole('button', { name: 'Traži' }));
    await waitFor(() => expect(screen.queryByText(/Lista je presečena/)).toBeNull());
    expect(screen.getAllByRole('link', { name: /R-2026-/ })).toHaveLength(2 + 1 + 1 + 3 + 499);
  });

  it('does not call the API for an empty term', async () => {
    const calls = mockFetch(routes([summary(1)]));
    render(<ReservationsPage />);
    await screen.findByRole('heading', { name: 'Dolasci (2)' });
    await userEvent.type(screen.getByLabelText(/Broj, ime gosta/), '   ');
    await userEvent.click(screen.getByRole('button', { name: 'Traži' }));
    expect(calls.some((c) => c.url.startsWith('/api/reservations'))).toBe(false);
  });
});

describe('/rezervacije: uloga i siguran režim', () => {
  it('shows a message instead of the lists to housekeeping', async () => {
    mockFetch({ ...LICENCE(), ...ROLE('housekeeping'), 'GET /api/front-desk/board': { body: board() } });
    render(<ReservationsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Rezervacije nisu dostupne vašoj ulozi.');
    expect(screen.queryByRole('heading', { name: /Dolasci/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Traži' })).toBeNull();
  });

  it('in safe mode (EXPIRED) reads the lists and searches: nothing is disabled', async () => {
    mockFetch({
      ...LICENCE('EXPIRED'),
      ...ROLE('receptionist'),
      'GET /api/front-desk/board': { body: board() },
      'GET /api/reservations': { body: [summary(9)] },
    });
    render(
      <ReservationsLayout>
        <ReservationsPage />
      </ReservationsLayout>,
    );
    await screen.findByRole('heading', { name: 'Dolasci (2)' });
    // The licence banner proves the EXPIRED answer has arrived; the controls must still be live.
    await screen.findByRole('status');
    expect(screen.getByRole('button', { name: 'Traži' })).toBeEnabled();
    expect(screen.getByLabelText('Dan')).toBeEnabled();
    await userEvent.type(screen.getByLabelText(/Broj, ime gosta/), 'gost');
    await userEvent.click(screen.getByRole('button', { name: 'Traži' }));
    expect(await screen.findByRole('link', { name: /R-2026-000009/ })).toBeInTheDocument();
  });
});
