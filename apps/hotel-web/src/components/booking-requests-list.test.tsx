import { render, screen, within } from '@testing-library/react';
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
});
