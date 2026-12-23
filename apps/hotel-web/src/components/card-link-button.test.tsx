import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CardLink } from '@/lib/card-link-messages';
import type { Reservation } from '@/lib/types';
import { mockFetch } from '@/test/fetch-mock';
import { CardLinkButton } from './card-link-button';

const RES = { id: 'r1', stays: [{ id: 's1', status: 'expected' }] } as unknown as Reservation;
const licence = (modules: string[]) => ({
  'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
});
const LINK: CardLink = {
  id: 'l1',
  stayId: 's1',
  status: 'pending',
  amountMinor: 2_000_000,
  expiresAt: '2099-11-04T08:00:00Z',
  createdAt: '2026-11-02T08:00:00Z',
  decidedAt: null,
  paymentId: null,
  problem: null,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('CardLinkButton', () => {
  it('dugme prikazuje status linka i „Pošalji novi link" posle neuspeha; the new link is sent with a key and shown pending', async () => {
    const calls = mockFetch({
      ...licence(['hotel.core', 'hotel.card_payments']),
      'GET /api/reservations/r1/card-links': { body: [{ ...LINK, status: 'failed', decidedAt: '2026-11-02T09:00:00Z' }] },
      'POST /api/reservations/r1/card-link': { status: 201, body: { ...LINK, id: 'l2' } },
    });
    const user = userEvent.setup();
    render(<CardLinkButton reservationId="r1" reservation={RES} />);
    expect(await screen.findByRole('status')).toHaveTextContent('Plaćanje nije uspelo. Neuspeh ne potvrđuje garanciju; pošaljite novi link.');
    await user.click(screen.getByRole('button', { name: 'Pošalji novi link' }));

    expect(await screen.findByRole('status')).toHaveTextContent(/Link je poslat gostu i čeka uplatu \(20\.000,00 RSD/);
    expect(screen.queryByRole('button')).toBeNull();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({ key: expect.stringMatching(/^[0-9a-f-]{36}$/), expiresInHours: 48 });
  });

  it('a pending link past its deadline shows as expired and offers a new link', async () => {
    mockFetch({
      ...licence(['hotel.card_payments']),
      'GET /api/reservations/r1/card-links': { body: [{ ...LINK, expiresAt: new Date(Date.now() - 60_000).toISOString() }] },
    });
    render(<CardLinkButton reservationId="r1" reservation={RES} />);
    expect(await screen.findByRole('status')).toHaveTextContent('Link je istekao bez uplate. Neuspeh ne potvrđuje garanciju; pošaljite novi link.');
    expect(screen.getByRole('button', { name: 'Pošalji novi link' })).toBeInTheDocument();
  });

  // Mutation: drop link_voided from CARD_LINK_TEXT and the paid line prints "undefined" instead of the warning.
  it('a payment on a link voided by a date change tells the front desk to check the folio', async () => {
    mockFetch({
      ...licence(['hotel.card_payments']),
      'GET /api/reservations/r1/card-links': { body: [{ ...LINK, status: 'paid', paymentId: 'p1', problem: 'link_voided' }] },
    });
    render(<CardLinkButton reservationId="r1" reservation={RES} />);
    const line = await screen.findByRole('status');
    expect(line).toHaveTextContent('Plaćeno karticom: 20.000,00 RSD.');
    expect(line).toHaveTextContent('poništen posle promene datuma');
    expect(line).not.toHaveTextContent('undefined');
  });

  it('a paid link for a cancelled reservation says so, and offers no new link', async () => {
    mockFetch({
      ...licence(['hotel.card_payments']),
      'GET /api/reservations/r1/card-links': { body: [{ ...LINK, status: 'paid', paymentId: 'p1', problem: 'reservation_cancelled' }] },
    });
    render(<CardLinkButton reservationId="r1" reservation={RES} />);
    expect(await screen.findByRole('status')).toHaveTextContent('Plaćeno karticom: 20.000,00 RSD. Uplata za otkazanu rezervaciju.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('no link yet: the send button; without hotel.card_payments nothing and no request', async () => {
    mockFetch({ ...licence(['hotel.card_payments']), 'GET /api/reservations/r1/card-links': { body: [] } });
    const { unmount } = render(<CardLinkButton reservationId="r1" reservation={RES} />);
    expect(await screen.findByRole('button', { name: 'Pošalji link za plaćanje karticom' })).toBeInTheDocument();
    unmount();

    const calls = mockFetch(licence(['hotel.core', 'hotel.folio']));
    const { container } = render(<CardLinkButton reservationId="r1" reservation={RES} />);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(container).toBeEmptyDOMElement();
    expect(calls.some((c) => c.url.includes('card-link'))).toBe(false);
  });
});
