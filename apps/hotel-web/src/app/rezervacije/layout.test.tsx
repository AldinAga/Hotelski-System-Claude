import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockFetch } from '@/test/fetch-mock';
import ReservationsLayout from './layout';
import ReservationsPage from './page';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('/rezervacije layout', () => {
  it('has the menu with the Rezervacije entry and the back-to-top button, and the page has a heading', async () => {
    mockFetch({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'VALID' } },
      'GET /api/auth/me': { body: { role: 'receptionist' } },
      'GET /api/front-desk/board': {
        body: { day: '2026-11-03', arrivals: [], overdueArrivals: [], departures: [], inHouse: [], truncated: false, arrivalsHidden: null },
      },
    });
    const { container } = render(
      <ReservationsLayout>
        <ReservationsPage />
      </ReservationsLayout>,
    );
    await screen.findByRole('heading', { name: 'Dolasci (0)' });
    const menu = screen.getByRole('navigation', { name: 'Glavni meni' });
    expect(menu.querySelector('a[href="/rezervacije"]')).toHaveTextContent('Rezervacije');
    // aria-hidden until the page is scrolled, so it is found by its label, not by role.
    const toTop = screen.getByLabelText('Nazad na vrh', { selector: 'button' });
    expect(toTop).toHaveClass('back-to-top', 'back-to-top--app');
    expect(container.querySelector('main h1')).toHaveTextContent('Rezervacije');
  });
});
