import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OnlineCheckinView } from '@/lib/portal-types';
import type { Reservation } from '@/lib/types';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { OnlineCheckinPanel } from './online-checkin-panel';

const RES = { id: 'r1' } as unknown as Reservation;
const licence = (modules: string[]) => ({
  'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
});
const NONE: OnlineCheckinView = { link: null, checkin: null };
const RECEIVED: OnlineCheckinView = {
  link: { id: 'p1', createdAt: '2026-11-02T09:00:00Z', expiresAt: '2026-11-13T00:00:00Z' },
  checkin: {
    id: 'c1',
    receivedAt: '2026-11-05T18:04:00Z',
    appliedAt: null,
    guests: [
      { firstName: 'Ana', lastName: 'Anić', birthDate: '1990-05-17', citizenship: 'RS' },
      { firstName: 'Marko', lastName: 'Anić' },
    ],
    arrivalTime: '21:30',
    rulesAccepted: true,
  },
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('OnlineCheckinPanel', () => {
  it('sends the link with one key per intent and says where it went', async () => {
    const calls = mockFetch({
      ...licence(['hotel.core', 'hotel.guest_portal']),
      'GET /api/reservations/r1/online-checkin': { body: NONE },
      'POST /api/reservations/r1/portal-link': { body: { id: 'p1', expiresAt: '2026-11-13T00:00:00Z', mailed: true } },
    });
    const user = userEvent.setup();
    render(<OnlineCheckinPanel reservationId="r1" reservation={RES} />);
    expect(await screen.findByText('Link za online prijavu još nije poslat.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pošalji link za online prijavu' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Link je poslat gostu na e-mail.');
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ key: expect.stringMatching(/^[A-Za-z0-9_-]{8,100}$/) });
  });

  it('shows the guests the guest sent and marks them as copied', async () => {
    const calls = mockFetch({
      ...licence(['hotel.guest_portal']),
      'GET /api/reservations/r1/online-checkin': { body: RECEIVED },
      'POST /api/reservations/r1/online-checkin/apply': {
        body: { ...RECEIVED, checkin: { ...RECEIVED.checkin!, appliedAt: '2026-11-06T08:00:00Z' } },
      },
    });
    const user = userEvent.setup();
    render(<OnlineCheckinPanel reservationId="r1" reservation={RES} />);
    expect(await screen.findByText(/Ana Anić, rođen\(a\) 17\.5\.1990, državljanstvo RS/)).toBeInTheDocument();
    expect(screen.getByText('Marko Anić')).toBeInTheDocument();
    expect(screen.getByText(/dolazak oko 21:30\. Kućni red je prihvaćen\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Označi kao preneto' }));
    expect(await screen.findByText(/^Preneto u goste/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Označi kao preneto' })).toBeNull();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toContain('POST /api/reservations/r1/online-checkin/apply');
  });

  it('a refusal is shown in the reception’s words', async () => {
    mockFetch({
      ...licence(['hotel.guest_portal']),
      'GET /api/reservations/r1/online-checkin': { body: NONE },
      'POST /api/reservations/r1/portal-link': apiError(409, 'hub_not_paired'),
    });
    const user = userEvent.setup();
    render(<OnlineCheckinPanel reservationId="r1" reservation={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Pošalji link za online prijavu' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Podešavanja → Hub');
  });

  // POST portal-link and POST online-checkin/apply are class B. After expiry the view stays readable (portal.view); under a
  // lock the API refuses it too, yet the send button is drawn anyway, so it must be off by itself.
  // Mutation: drop readOnly from either button -> the case fails; drop the lock from readOnly -> suspended still passes
  // (EXPIRED is safe mode) but revoked fails.
  it.each([
    ['expired (safe mode)', 'EXPIRED', undefined, 'Licenca je istekla', { body: RECEIVED }],
    ['suspended', 'EXPIRED', 'suspended', 'Pretplata je suspendovana', apiError(403, 'licence_suspended')],
    ['revoked but still VALID', 'VALID', 'revoked', 'Instalacija je opozvana', apiError(403, 'licence_revoked')],
  ] as const)('%s: neither the link nor the copy can be sent, and the panel says why', async (_name, state, subscriptionStatus, why, view) => {
    const calls = mockFetch({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.guest_portal'], limits: {}, state, subscriptionStatus } },
      'GET /api/reservations/r1/online-checkin': view,
    });
    render(<OnlineCheckinPanel reservationId="r1" reservation={RES} />);
    expect(await screen.findByText(`${why}: link za online prijavu ne može da se pošalje ni prijava da se prenese.`)).toBeInTheDocument();
    const send = screen.getByRole('button', { name: /Pošalji (novi )?link za online prijavu/ });
    expect(send).toBeDisabled();
    if (state === 'EXPIRED' && !subscriptionStatus) expect(await screen.findByRole('button', { name: 'Označi kao preneto' })).toBeDisabled();
    await userEvent.click(send);
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('housekeeping (403 on these routes) sees nothing', async () => {
    mockFetch({
      ...licence(['hotel.guest_portal']),
      'GET /api/auth/me': { body: { role: 'housekeeping' } },
      'GET /api/reservations/r1/online-checkin': apiError(403, 'forbidden_role'),
    });
    const { container } = render(<OnlineCheckinPanel reservationId="r1" reservation={RES} />);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(container).toBeEmptyDOMElement();
  });

  it('without hotel.guest_portal nothing is shown and nothing is asked', async () => {
    const calls = mockFetch(licence(['hotel.core']));
    const { container } = render(<OnlineCheckinPanel reservationId="r1" reservation={RES} />);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(calls.some((c) => c.url === '/api/licence')).toBe(true);
    expect(calls.some((c) => c.url.includes('online-checkin'))).toBe(false);
    expect(container).toBeEmptyDOMElement();
  });
});
