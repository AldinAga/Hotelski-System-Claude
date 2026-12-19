import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookingRequestView } from '@/lib/requests-types';
import { mockFetch } from '@/test/fetch-mock';
import { BookingRequestsList } from './booking-requests-list';

const REQUEST: BookingRequestView = {
  id: '11111111-1111-4111-8111-111111111111',
  source: 'website',
  guest: { firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com' },
  language: 'en',
  unitTypeId: '22222222-2222-4222-8222-222222222222',
  unitTypeName: 'Dvokrevetna',
  unitId: null,
  unitName: null,
  arrival: '2026-11-10',
  departure: '2026-11-12',
  adults: 2,
  children: 0,
  note: null,
  quotedTotalMinor: 2_000_000,
  bookedTotalMinor: null,
  priceDiffers: false,
  status: 'new',
  reservationId: null,
  reservationNumber: null,
  guarantee: null,
  receivedAt: '2026-11-02T08:00:00.000Z',
  decidedAt: null,
  waitingMinutes: 10,
  stillAvailable: true,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('BookingRequestsList', () => {
  it('marks a request waiting past the reply time and one whose room is gone', async () => {
    mockFetch({
      'GET /api/booking-requests': {
        body: {
          replyHours: 2,
          guaranteeOptions: ['pay_at_hotel'],
          publicRatePlanId: null,
          requests: [
            { ...REQUEST, id: 'a1111111-1111-4111-8111-111111111111', guest: { ...REQUEST.guest, firstName: 'Kasni' }, waitingMinutes: 150, stillAvailable: false },
            { ...REQUEST, id: 'b1111111-1111-4111-8111-111111111111', guest: { ...REQUEST.guest, firstName: 'Na vreme' } },
          ],
        },
      },
      'GET /api/rate-plans': { body: [{ id: 'p1', code: 'BAR', name: { sr: 'Osnovna cena' }, active: true }] },
    });
    render(<BookingRequestsList />);
    const late = await screen.findByRole('article', { name: /Kasni Anić/ });
    const onTime = screen.getByRole('article', { name: /Na vreme Anić/ });

    expect(within(late).getByText(/Čeka 2 h 30 min/)).toHaveClass('is-late');
    expect(within(late).getByText('Soba više nije slobodna.')).toBeInTheDocument();
    expect(within(onTime).getByText(/Čeka 10 min/)).not.toHaveClass('is-late');
    expect(within(onTime).queryByText('Soba više nije slobodna.')).toBeNull();
  });

  it('confirm starts on the online plan and, when the booked price is not the one the guest saw, says so after the reload', async () => {
    const plans = [
      { id: 'p1', code: 'BAR', name: { sr: 'Osnovna cena' }, active: true },
      { id: 'p2', code: 'WEB', name: { sr: 'Online cena' }, active: true },
    ];
    const calls = mockFetch({
      'GET /api/booking-requests': { body: { replyHours: 2, guaranteeOptions: ['pay_at_hotel'], publicRatePlanId: 'p2', requests: [REQUEST] } },
      'GET /api/rate-plans': { body: plans },
      [`POST /api/booking-requests/${REQUEST.id}/confirm`]: {
        body: { ...REQUEST, status: 'confirmed', reservationNumber: 'R-2026-000001', bookedTotalMinor: 2_400_000, priceDiffers: true },
      },
    });
    render(<BookingRequestsList />);
    const card = await screen.findByRole('article', { name: /Ana Anić/ });
    expect(within(card).getByLabelText('Cenovnik')).toHaveValue('p2');

    await userEvent.click(within(card).getByRole('button', { name: 'Potvrdi' }));
    await vi.waitFor(() => expect(calls.filter((c) => c.url.startsWith('/api/booking-requests?')).length).toBe(2));
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ ratePlanId: 'p2' });
    const notice = await screen.findByRole('status');
    await vi.waitFor(() => expect(notice).toHaveTextContent('R-2026-000001'));
    expect(notice).toHaveTextContent('24.000,00 RSD');
    expect(notice).toHaveTextContent('20.000,00 RSD');
  });

  it('a confirmed request whose booked price differs keeps the warning on its card', async () => {
    mockFetch({
      'GET /api/booking-requests': {
        body: {
          replyHours: 2,
          guaranteeOptions: ['pay_at_hotel'],
          publicRatePlanId: null,
          requests: [
            { ...REQUEST, status: 'confirmed', reservationId: 'r1', reservationNumber: 'R-2026-000001', bookedTotalMinor: 2_400_000, priceDiffers: true },
            { ...REQUEST, id: 'c1111111-1111-4111-8111-111111111111', guest: { ...REQUEST.guest, firstName: 'Ista' }, status: 'confirmed', bookedTotalMinor: 2_000_000 },
          ],
        },
      },
      'GET /api/rate-plans': { body: [] },
    });
    render(<BookingRequestsList />);
    const differs = await screen.findByRole('article', { name: /^Ana Anić/ });
    expect(within(differs).getByText(/gost je online video/)).toHaveTextContent('24.000,00 RSD');
    expect(within(screen.getByRole('article', { name: /Ista Anić/ })).queryByText(/gost je online video/)).toBeNull();
  });
});
