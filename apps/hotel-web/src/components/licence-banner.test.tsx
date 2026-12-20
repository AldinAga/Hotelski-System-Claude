import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { dayInZone } from '@/lib/format';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { DISMISS_KEY, LicenceBanner } from './licence-banner';

const BASE = { activated: true, modules: ['hotel.core'], limits: {} };
const UNTIL = '2026-12-31T10:00:00Z';

const RENEW = 'Obnovite pretplatu kod dobavljača sistema; nova licenca stiže sama u roku od 5 minuta.';
const TELL = 'Obavestite vlasnika ili menadžera.';

function warn(daysLeft: number, expiryWarning: 14 | 7 | 1, role: string | null = 'owner') {
  return mockFetch({
    'GET /api/licence': { body: { ...BASE, state: 'VALID', validUntil: UNTIL, daysLeft, expiryWarning } },
    'GET /api/auth/me': role === null ? apiError(500, 'unknown') : { body: { role } },
  });
}

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('LicenceBanner', () => {
  it('LicenceBanner u EXPIRED prikazuje tekst sigurnog režima', async () => {
    mockFetch({ 'GET /api/licence': { body: { ...BASE, state: 'EXPIRED', validUntil: '2026-09-01T00:00:00Z' } } });
    render(<LicenceBanner />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Licenca je istekla. Sistem radi u sigurnom režimu: pregled je dozvoljen, izmene nisu.',
    );
  });

  it('EXPIRED u hard_lock režimu kaže da je sistem zaključan, a menadžeru šta da uradi', async () => {
    mockFetch({
      'GET /api/licence': { body: { ...BASE, state: 'EXPIRED', expiryMode: 'hard_lock' } },
      'GET /api/auth/me': { body: { role: 'manager' } },
    });
    render(<LicenceBanner />);
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent(RENEW));
    expect(alert).toHaveTextContent('Licenca je istekla i sistem je zaključan: ni pregled ni izmene nisu dozvoljeni.');
    expect(alert).not.toHaveTextContent('pregled je dozvoljen');
  });

  it('GRACE says until when the system keeps working and what comes after', async () => {
    mockFetch({
      'GET /api/licence': {
        body: { ...BASE, state: 'GRACE', expiryMode: 'safe_mode', validUntil: '2026-10-20T10:00:00Z', graceUntil: '2026-11-03T10:00:00Z' },
      },
      'GET /api/auth/me': { body: { role: 'receptionist' } },
    });
    render(<LicenceBanner />);
    const status = await screen.findByRole('status');
    await waitFor(() => expect(status).toHaveTextContent(TELL));
    expect(status).toHaveTextContent(
      'Licenca je istekla. Sistem radi bez ograničenja do 3.11.2026, a zatim prelazi u siguran režim (samo pregled).',
    );
  });

  it('shows nothing while the licence is valid and far from expiry (and does not ask for the role)', async () => {
    const calls = mockFetch({
      'GET /api/licence': { body: { ...BASE, state: 'VALID', daysLeft: 20, expiryWarning: null } },
    });
    const { container } = render(<LicenceBanner />);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(container).toBeEmptyDOMElement();
  });

  describe('expiry warning before valid_until', () => {
    it('14 days, owner: when it expires and to renew', async () => {
      warn(14, 14, 'owner');
      render(<LicenceBanner />);
      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent('Licenca ističe za 14 dana (31.12.2026).');
      await waitFor(() => expect(status).toHaveTextContent(RENEW));
      expect(status).not.toHaveTextContent(TELL);
    });

    it('7 days, receptionist and housekeeping: to tell the owner or manager', async () => {
      for (const role of ['receptionist', 'housekeeping']) {
        warn(7, 7, role);
        const { unmount } = render(<LicenceBanner />);
        const status = await screen.findByRole('status');
        expect(status).toHaveTextContent('Licenca ističe za 7 dana (31.12.2026).');
        await waitFor(() => expect([role, status.textContent?.includes(TELL)]).toEqual([role, true]));
        expect(status).not.toHaveTextContent(RENEW);
        unmount();
      }
    });

    it('while the role is unknown the warning still shows, without a role sentence', async () => {
      const calls = warn(7, 7, null);
      render(<LicenceBanner />);
      const status = await screen.findByRole('status');
      await waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
      expect(status).toHaveTextContent('Licenca ističe za 7 dana');
      expect(status).not.toHaveTextContent(RENEW);
      expect(status).not.toHaveTextContent(TELL);
    });

    it('1 day: an alert that cannot be hidden, not even by a dismissal stored today', async () => {
      warn(1, 1, 'manager');
      window.localStorage.setItem(DISMISS_KEY, `1:${dayInZone(new Date())}`);
      render(<LicenceBanner />);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Licenca ističe za 1 dan (31.12.2026).');
      await waitFor(() => expect(alert).toHaveTextContent(RENEW));
      expect(screen.queryByRole('button', { name: 'Sakrij do sutra' })).toBeNull();
    });

    it('"Sakrij do sutra" hides the 14-day warning for today only', async () => {
      warn(14, 14);
      const first = render(<LicenceBanner />);
      await userEvent.click(await screen.findByRole('button', { name: 'Sakrij do sutra' }));
      expect(screen.queryByRole('status')).toBeNull();
      expect(window.localStorage.getItem(DISMISS_KEY)).toBe(`14:${dayInZone(new Date())}`);
      first.unmount();

      // Same day, next screen: still hidden.
      const calls = warn(14, 14);
      const second = render(<LicenceBanner />);
      await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/licence')).toBe(true));
      await act(() => new Promise<void>((r) => setTimeout(r, 20)));
      expect(screen.queryByRole('status')).toBeNull();
      second.unmount();

      // A dismissal from another day does not hide it.
      window.localStorage.setItem(DISMISS_KEY, '14:2000-01-01');
      warn(14, 14);
      render(<LicenceBanner />);
      expect(await screen.findByRole('status')).toHaveTextContent('Licenca ističe za 14 dana');
    });

    it('hiding the 14-day warning does not hide the 7-day one the same day', async () => {
      warn(14, 14);
      const first = render(<LicenceBanner />);
      await userEvent.click(await screen.findByRole('button', { name: 'Sakrij do sutra' }));
      first.unmount();

      warn(7, 7);
      render(<LicenceBanner />);
      expect(await screen.findByRole('status')).toHaveTextContent('Licenca ističe za 7 dana');
    });

    it('Serbian day forms: 21 dan, 11 dana, 2 dana', async () => {
      for (const [n, text] of [
        [21, '21 dan '],
        [11, '11 dana'],
        [2, '2 dana'],
      ] as const) {
        mockFetch({
          'GET /api/licence': { body: { ...BASE, state: 'VALID', validUntil: UNTIL, daysLeft: n, expiryWarning: 14 } },
          'GET /api/auth/me': { body: { role: 'owner' } },
        });
        const { unmount } = render(<LicenceBanner />);
        expect(await screen.findByRole('status')).toHaveTextContent(`Licenca ističe za ${text}`);
        unmount();
      }
    });
  });
});
