import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { dayInZone } from '@/lib/format';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { DISMISS_KEY, HARD_LOCK_TEXT, LicenceBanner, type LicenceSnapshot, trialText, REFRESH_MS, RENEW, REVOKED_HARD_LOCK_TEXT, REVOKED_TEXT, SAFE_MODE_TEXT, SUSPENDED_HARD_LOCK_TEXT, SUSPENDED_TEXT, TELL } from './licence-banner';

const BASE = { activated: true, modules: ['hotel.core'], limits: {} };
// 10:00 UTC is 11:00 in the property's zone (Europe/Belgrade, winter).
const UNTIL = '2026-12-31T10:00:00Z';

function warn(daysLeft: number, expiryWarning: 14 | 7 | 1, role: string | null = 'owner', extra: object = {}) {
  return mockFetch({
    'GET /api/licence': { body: { ...BASE, state: 'VALID', validUntil: UNTIL, daysLeft, expiryWarning, ...extra } },
    'GET /api/auth/me': role === null ? apiError(500, 'unknown') : { body: { role } },
  });
}

const licenceCalls = (calls: Call[]) => calls.filter((c) => c.url === '/api/licence').length;

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('LicenceBanner', () => {
  // Mutation: put role="alert" back on any of these banners -> it is an alert next to the alert of a refused action and this fails.
  it.each([
    ['EXPIRED safe_mode', { state: 'EXPIRED', expiryMode: 'safe_mode' }],
    ['EXPIRED hard_lock', { state: 'EXPIRED', expiryMode: 'hard_lock' }],
    ['suspended', { state: 'EXPIRED', expiryMode: 'safe_mode', subscriptionStatus: 'suspended' }],
    ['revoked', { state: 'VALID', subscriptionStatus: 'revoked' }],
    ['INVALID', { state: 'INVALID', reason: 'bad_signature' }],
    ['NOT_ACTIVATED', { state: 'NOT_ACTIVATED' }],
    ['last day', { state: 'VALID', validUntil: UNTIL, daysLeft: 1, expiryWarning: 1 }],
  ])('%s is one polite status, never an alert (an alert is for a refused action)', async (_name, licence) => {
    mockFetch({ 'GET /api/licence': { body: { ...BASE, ...licence } }, 'GET /api/auth/me': { body: { role: 'owner' } } });
    const { container } = render(<LicenceBanner />);
    await screen.findByRole('status');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(container.querySelectorAll('[role="status"], [role="alert"], [aria-live]')).toHaveLength(1);
  });

  describe('after expiry: what still works depends on the expiry mode', () => {
    it('EXPIRED safe_mode names what works (check-out, payment, documents, day close) and what does not', async () => {
      mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'EXPIRED', expiryMode: 'safe_mode' } },
        'GET /api/auth/me': { body: { role: 'receptionist' } },
      });
      render(<LicenceBanner />);
      const alert = await screen.findByRole('status');
      expect(alert).toHaveTextContent(SAFE_MODE_TEXT);
      expect(alert).toHaveTextContent('odjava gostiju, naplata, izdavanje računa i zatvaranje dana rade');
      expect(alert).not.toHaveTextContent('zaključan');
      await waitFor(() => expect(alert).toHaveTextContent(TELL));
    });

    it('EXPIRED hard_lock says the system is locked, not that viewing works', async () => {
      mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'EXPIRED', expiryMode: 'hard_lock' } },
        'GET /api/auth/me': { body: { role: 'manager' } },
      });
      render(<LicenceBanner />);
      const alert = await screen.findByRole('status');
      expect(alert).toHaveTextContent(HARD_LOCK_TEXT);
      expect(alert).not.toHaveTextContent('sigurnom režimu');
      await waitFor(() => expect(alert).toHaveTextContent(RENEW));
    });

    it('GRACE safe_mode: until when everything works, then the safe mode with what keeps working', async () => {
      mockFetch({
        'GET /api/licence': {
          body: { ...BASE, state: 'GRACE', expiryMode: 'safe_mode', validUntil: '2026-10-20T10:00:00Z', graceUntil: '2026-11-03T10:00:00Z' },
        },
        'GET /api/auth/me': { body: { role: 'receptionist' } },
      });
      render(<LicenceBanner />);
      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent(
        'Licenca je istekla. Sistem radi bez ograničenja do 3.11.2026 11:00, a zatim prelazi u siguran režim: pregled, odjava, naplata, računi i zatvaranje dana i dalje rade, a nove rezervacije, prijave gostiju i zaduženja ne.',
      );
      await waitFor(() => expect(status).toHaveTextContent(TELL));
    });

    it('GRACE hard_lock: then the system locks', async () => {
      mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'GRACE', expiryMode: 'hard_lock', graceUntil: '2026-11-03T10:00:00Z' } },
        'GET /api/auth/me': { body: { role: 'owner' } },
      });
      render(<LicenceBanner />);
      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent(
        'Sistem radi bez ograničenja do 3.11.2026 11:00, a zatim se zaključava: neće raditi ni pregled ni bilo koja radnja.',
      );
      expect(status).not.toHaveTextContent('siguran režim');
    });

    // Review finding 5: GRACE named only the day. The hour is the property's: 23:30 UTC is already the next day there.
    it('GRACE shows the hour in the property zone, also when that is the next calendar day', async () => {
      mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'GRACE', expiryMode: 'safe_mode', graceUntil: '2026-11-03T23:30:00Z' } },
        'GET /api/auth/me': { body: { role: 'owner' } },
      });
      render(<LicenceBanner />);
      expect(await screen.findByRole('status')).toHaveTextContent('Sistem radi bez ograničenja do 4.11.2026 00:30, a zatim');
    });
  });

  describe('suspended or cancelled subscription follows the expiry mode', () => {
    it.each(['suspended', 'cancelled'])('%s + safe_mode: allowed on the server, but no promise that the screens open', async (subscriptionStatus) => {
      mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'EXPIRED', expiryMode: 'safe_mode', subscriptionStatus } },
        'GET /api/auth/me': { body: { role: 'owner' } },
      });
      render(<LicenceBanner />);
      const alert = await screen.findByRole('status');
      expect(alert).toHaveTextContent(SUSPENDED_TEXT);
      expect(alert).toHaveTextContent('na serveru dozvoljeni, ali se neki ekrani možda neće otvoriti');
      expect(alert).not.toHaveTextContent('mogu da se odjave');
      expect(alert).not.toHaveTextContent('zaključan');
    });

    it('suspended + hard_lock: nothing works, no promise of check-out or payment', async () => {
      mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'EXPIRED', expiryMode: 'hard_lock', subscriptionStatus: 'suspended' } },
        'GET /api/auth/me': { body: { role: 'owner' } },
      });
      render(<LicenceBanner />);
      const alert = await screen.findByRole('status');
      expect(alert).toHaveTextContent(SUSPENDED_HARD_LOCK_TEXT);
      expect(alert).not.toHaveTextContent('mogu da se odjave');
      expect(alert).not.toHaveTextContent(SAFE_MODE_TEXT);
    });

    it('a real expiry with an active subscription is not a suspension, and past_due on a valid licence shows nothing', async () => {
      mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'EXPIRED', expiryMode: 'safe_mode', subscriptionStatus: 'active' } },
        'GET /api/auth/me': { body: { role: 'owner' } },
      });
      const first = render(<LicenceBanner />);
      expect(await screen.findByRole('status')).toHaveTextContent(SAFE_MODE_TEXT);
      first.unmount();

      const calls = mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'VALID', daysLeft: 20, expiryWarning: null, subscriptionStatus: 'past_due' } },
      });
      const { container } = render(<LicenceBanner />);
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      expect(container).toBeEmptyDOMElement();
    });
  });

  describe('revoked installation follows the same rule as a suspended one', () => {
    it('revoked + safe_mode: check-out and payment of guests in the house still work', async () => {
      mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'EXPIRED', expiryMode: 'safe_mode', subscriptionStatus: 'revoked' } },
        'GET /api/auth/me': { body: { role: 'owner' } },
      });
      render(<LicenceBanner />);
      const alert = await screen.findByRole('status');
      expect(alert).toHaveTextContent(REVOKED_TEXT);
      expect(alert).toHaveTextContent('na serveru dozvoljeni, ali se neki ekrani možda neće otvoriti');
      expect(alert).not.toHaveTextContent('mogu da se odjave');
      expect(alert).not.toHaveTextContent('zaključan');
    });

    it('revoked + hard_lock: nothing works, no promise of check-out or payment', async () => {
      mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'EXPIRED', expiryMode: 'hard_lock', subscriptionStatus: 'revoked' } },
        'GET /api/auth/me': { body: { role: 'owner' } },
      });
      render(<LicenceBanner />);
      const alert = await screen.findByRole('status');
      expect(alert).toHaveTextContent(REVOKED_HARD_LOCK_TEXT);
      expect(alert).not.toHaveTextContent('mogu da se odjave');
    });

    it('revoked on a still VALID licence keeps the in-house actions whatever the expiry mode says (the guard only locks hard_lock when expired)', async () => {
      mockFetch({
        'GET /api/licence': { body: { ...BASE, state: 'VALID', expiryMode: 'hard_lock', subscriptionStatus: 'revoked' } },
        'GET /api/auth/me': { body: { role: 'owner' } },
      });
      render(<LicenceBanner />);
      expect(await screen.findByRole('status')).toHaveTextContent(REVOKED_TEXT);
    });
  });

  it.each([
    ['unknown_key', 'Licenca nije ispravna: ključ kojim je potpisana nije poznat ovoj instalaciji. Obratite se podršci.'],
    ['expired_keyset', 'Licenca se ne može proveriti: isteklo je poverenje u skup ključeva, a noviji nije stigao. Proverite vezu sa Centralnim adminom ili se obratite podršci.'],
    ['wrong_product', 'Licenca nije ispravna: izdata je za drugi proizvod. Obratite se podršci.'],
    ['clock_rollback', 'Sat na serveru je pomeren unazad, pa je licenca zaključana. Proverite datum i vreme na serveru. Licenca se otključava kad sat bude ispravan ili kad stigne nova licenca (do sat vremena).'],
    ['bad_signature', 'Licenca nije ispravna: potpis licence ne odgovara. Obratite se podršci.'],
    ['bad_format', 'Licenca nije ispravna: zapis licence je oštećen. Obratite se podršci.'],
    ['wrong_installation', 'Licenca nije ispravna: izdata je za drugu instalaciju. Obratite se podršci.'],
    ['stale_revision', 'Licenca nije ispravna: instalacija je već videla noviju licencu od ove. Obratite se podršci.'],
    ['bad_dates', 'Licenca nije ispravna: datumi u licenci nisu ispravni. Obratite se podršci.'],
    ['memory_corrupt', 'Licenca se ne može proveriti: sačuvano stanje provere je oštećeno. Obratite se podršci.'],
    ['licensing_not_configured', 'Licenciranje na serveru nije podešeno. Obratite se podršci.'],
    ['signature_invalid', 'Licenca nije ispravna. Obratite se podršci.'],
    [undefined, 'Licenca nije ispravna. Obratite se podršci.'],
    // Prototype keys are not reasons (Object.hasOwn), so they fall back like any unknown reason.
    ['constructor', 'Licenca nije ispravna. Obratite se podršci.'],
    ['__proto__', 'Licenca nije ispravna. Obratite se podršci.'],
  ])('INVALID with reason %s says what is wrong', async (reason, text) => {
    mockFetch({ 'GET /api/licence': { body: { ...BASE, state: 'INVALID', reason } } });
    render(<LicenceBanner />);
    expect(await screen.findByRole('status')).toHaveTextContent(text);
  });

  it('never mentions the last contact: that line is only on the licence page', async () => {
    mockFetch({
      'GET /api/licence': {
        body: { ...BASE, state: 'GRACE', expiryMode: 'safe_mode', graceUntil: '2026-11-03T10:00:00Z', lastContactAt: '2020-01-01T00:00:00Z' },
      },
      'GET /api/auth/me': { body: { role: 'owner' } },
    });
    render(<LicenceBanner />);
    const status = await screen.findByRole('status');
    await waitFor(() => expect(status).toHaveTextContent(RENEW));
    expect(status).not.toHaveTextContent(/veza/i);
  });

  it('shows nothing while the licence is valid and far from expiry (and does not ask for the role)', async () => {
    const calls = mockFetch({
      'GET /api/licence': { body: { ...BASE, state: 'VALID', daysLeft: 20, expiryWarning: null } },
    });
    const { container } = render(<LicenceBanner />);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(container).toBeEmptyDOMElement();
  });

  describe('last attempt to get a new licence', () => {
    it('a failed attempt is shown with its reason and the next check', async () => {
      mockFetch({
        'GET /api/licence': {
          body: {
            ...BASE,
            state: 'EXPIRED',
            expiryMode: 'safe_mode',
            renewal: { lastAttemptAt: '2026-12-21T09:00:00Z', ok: false, error: 'unavailable', nextAttemptAt: '2026-12-21T09:10:00Z' },
          },
        },
      });
      render(<LicenceBanner />);
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Poslednja provera licence 21.12.2026 10:00 nije uspela: Centralni admin nije bio dostupan. Sledeća provera oko 21.12.2026 10:10.',
      );
    });

    // Codes as RenewalError in hotel-api licence.service.ts.
    it.each([
      ['not_renewed', 'Centralni admin nije izdao novu licencu (pretplata nije produžena).'],
      ['invalid_licence', 'Nova licenca nije prošla proveru i nije prihvaćena; važi prethodna. Obratite se podršci.'],
      // fetchLicence's ParentRefusal: refused, with the backoff's next attempt.
      ['refused', 'Centralni admin je odbio zahtev.'],
    ])('a failed fetch (%s) names its reason and the next check', async (error, reason) => {
      mockFetch({
        'GET /api/licence': {
          body: {
            ...BASE,
            state: 'GRACE',
            expiryMode: 'safe_mode',
            graceUntil: '2026-12-28T10:00:00Z',
            renewal: { lastAttemptAt: '2026-12-21T09:00:00Z', ok: false, error, nextAttemptAt: '2026-12-21T10:00:00Z' },
          },
        },
      });
      render(<LicenceBanner />);
      expect(await screen.findByRole('status')).toHaveTextContent(
        `Poslednja provera licence 21.12.2026 10:00 nije uspela: ${reason} Sledeća provera oko 21.12.2026 11:00.`,
      );
    });

    // The heartbeat's ParentRefusal branch (runHeartbeat): error refused and no nextAttemptAt.
    it('a refused heartbeat names the refusal and promises no next check', async () => {
      mockFetch({
        'GET /api/licence': {
          body: {
            ...BASE,
            state: 'VALID',
            validUntil: UNTIL,
            daysLeft: 7,
            expiryWarning: 7,
            renewal: { lastAttemptAt: '2026-12-21T09:00:00Z', ok: false, error: 'refused' },
          },
        },
      });
      render(<LicenceBanner />);
      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent('Poslednja provera licence 21.12.2026 10:00 nije uspela: Centralni admin je odbio zahtev.');
      expect(status).not.toHaveTextContent('Sledeća provera');
    });

    it('a successful attempt adds nothing', async () => {
      mockFetch({
        'GET /api/licence': {
          body: { ...BASE, state: 'EXPIRED', expiryMode: 'safe_mode', renewal: { lastAttemptAt: '2026-12-21T09:00:00Z', ok: true } },
        },
      });
      render(<LicenceBanner />);
      expect(await screen.findByRole('status')).not.toHaveTextContent('Poslednja provera');
    });
  });

  describe('expiry warning before valid_until', () => {
    it('14 days, owner: when it expires and to renew, without promising a time', async () => {
      warn(14, 14, 'owner');
      render(<LicenceBanner />);
      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent('Licenca ističe za 14 dana (31.12.2026 11:00).');
      await waitFor(() => expect(status).toHaveTextContent(RENEW));
      expect(status).toHaveTextContent('ako je Centralni admin dostupan');
      expect(status).not.toHaveTextContent(TELL);
    });

    it('7 days, receptionist and housekeeping: to tell the owner or manager', async () => {
      for (const role of ['receptionist', 'housekeeping']) {
        warn(7, 7, role);
        const { unmount } = render(<LicenceBanner />);
        const status = await screen.findByRole('status');
        expect(status).toHaveTextContent('Licenca ističe za 7 dana (31.12.2026 11:00).');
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

    it('last day: "less than 24 hours" with the time, a status that cannot be hidden', async () => {
      warn(1, 1, 'manager');
      window.localStorage.setItem(DISMISS_KEY, `1:${dayInZone(new Date())}`);
      render(<LicenceBanner />);
      const alert = await screen.findByRole('status');
      expect(alert).toHaveTextContent('Licenca ističe za manje od 24 sata (31.12.2026 11:00).');
      expect(alert).not.toHaveTextContent('1 dan');
      await waitFor(() => expect(alert).toHaveTextContent(RENEW));
      expect(screen.queryByRole('button', { name: 'Sakrij do sutra' })).toBeNull();
    });

    it('"Sakrij do sutra" hides the 14-day warning for today only and keeps the focus on the page', async () => {
      warn(14, 14);
      const first = render(<LicenceBanner />);
      await userEvent.click(await screen.findByRole('button', { name: 'Sakrij do sutra' }));
      expect(screen.queryByRole('status')).toBeNull();
      expect(document.activeElement).toHaveTextContent('Upozorenje o licenci je sakriveno do sutra.');
      expect(window.localStorage.getItem(DISMISS_KEY)).toBe(`14:${dayInZone(new Date())}`);
      first.unmount();

      // Same day, next screen: still hidden.
      const calls = warn(14, 14);
      const second = render(<LicenceBanner />);
      await vi.waitFor(() => expect(licenceCalls(calls)).toBe(1));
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

    it('the 14- and 7-day warning names the hour in the property zone (23:30 UTC is 00:30 the next day)', async () => {
      warn(7, 7, 'owner', { validUntil: '2026-12-31T23:30:00Z' });
      render(<LicenceBanner />);
      expect(await screen.findByRole('status')).toHaveTextContent('Licenca ističe za 7 dana (1.1.2027 00:30).');
    });

    it('Serbian day forms: 21 dan, 11 dana, 2 dana', async () => {
      for (const [n, text] of [
        [21, '21 dan '],
        [11, '11 dana'],
        [2, '2 dana'],
      ] as const) {
        warn(n, 14);
        const { unmount } = render(<LicenceBanner />);
        expect(await screen.findByRole('status')).toHaveTextContent(`Licenca ističe za ${text}`);
        unmount();
      }
    });
  });

  describe('refresh while the screen stays open', () => {
    function changing() {
      let n = 0;
      return mockFetch({
        'GET /api/licence': () => {
          n += 1;
          return n === 1
            ? { body: { ...BASE, state: 'VALID', daysLeft: 20, expiryWarning: null } }
            : { body: { ...BASE, state: 'EXPIRED', expiryMode: 'safe_mode' } };
        },
      });
    }

    function visibility(state: 'visible' | 'hidden'): void {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    }

    afterEach(() => {
      Reflect.deleteProperty(document, 'visibilityState');
    });

    it('asks again every 5 minutes, and stops after unmount', async () => {
      expect(REFRESH_MS).toBe(5 * 60_000);
      const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
      const clearSpy = vi.spyOn(globalThis, 'clearInterval');
      const calls = changing();
      const { unmount } = render(<LicenceBanner />);
      await vi.waitFor(() => expect(licenceCalls(calls)).toBe(1));
      const index = setIntervalSpy.mock.calls.findIndex((c) => c[1] === REFRESH_MS);
      expect(index).toBeGreaterThanOrEqual(0);
      const tick = setIntervalSpy.mock.calls[index][0] as () => void;
      act(() => tick());
      expect(await screen.findByRole('status')).toHaveTextContent(SAFE_MODE_TEXT);
      expect(licenceCalls(calls)).toBe(2);
      const handle = setIntervalSpy.mock.results[index].value;
      unmount();
      expect(clearSpy).toHaveBeenCalledWith(handle);
    });

    it('asks again when the tab becomes visible', async () => {
      const calls = changing();
      render(<LicenceBanner />);
      await vi.waitFor(() => expect(licenceCalls(calls)).toBe(1));
      visibility('visible');
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(await screen.findByRole('status')).toHaveTextContent(SAFE_MODE_TEXT);
    });

    it('a tab that turns hidden does not ask', async () => {
      const calls = changing();
      render(<LicenceBanner />);
      await vi.waitFor(() => expect(licenceCalls(calls)).toBe(1));
      visibility('hidden');
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await act(() => new Promise<void>((r) => setTimeout(r, 20)));
      expect(licenceCalls(calls)).toBe(1);
    });
  });
});

describe('trial mark', () => {
  const NOW = new Date('2026-12-28T10:00:00Z');
  const trial = (extra: object): LicenceSnapshot => ({ ...BASE, state: 'VALID', subscriptionStatus: 'trial', ...extra }) as LicenceSnapshot;

  // Mutation: use the generic "za N dana" for every N (drop the 'dan' singular rule) -> "21 dana" and this fails.
  it.each([
    [30, 'Probna verzija, ističe za 30 dana.'],
    [21, 'Probna verzija, ističe za 21 dan.'],
    [11, 'Probna verzija, ističe za 11 dana.'],
    [3, 'Probna verzija, ističe za 3 dana.'],
  ])('VALID with %i days left', (daysLeft, text) => {
    expect(trialText(trial({ daysLeft, validUntil: '2027-01-30T10:00:00Z' }), NOW)).toBe(text);
  });

  // Mutation: drop the same-day check in whenText -> the last hours read "sutra" and this fails.
  it('VALID one day left says tomorrow, the same property day says today', () => {
    expect(trialText(trial({ daysLeft: 1, validUntil: '2026-12-29T09:00:00Z' }), NOW)).toBe('Probna verzija, ističe sutra.');
    expect(trialText(trial({ daysLeft: 1, validUntil: '2026-12-28T20:00:00Z' }), NOW)).toBe('Probna verzija, ističe danas.');
  });

  // Mutation: return null for GRACE -> the owner sees nothing after the trial ran out and this fails.
  it('GRACE counts the days to graceUntil', () => {
    expect(trialText(trial({ state: 'GRACE', graceUntil: '2027-01-02T10:00:00Z' }), NOW)).toBe(
      'Probna verzija je istekla, odlaganje ističe za 5 dana.',
    );
  });

  // Mutation: let EXPIRED fall into default -> no mark and this fails.
  it('EXPIRED says the trial is over', () => {
    expect(trialText(trial({ state: 'EXPIRED' }), NOW)).toBe('Probna verzija je istekla.');
  });

  // Mutation: drop the subscriptionStatus === 'trial' check -> every paid licence gets a trial mark and this fails.
  it.each(['active', 'suspended', 'cancelled', 'revoked', null])('no mark for subscriptionStatus %s', (subscriptionStatus) => {
    expect(trialText(trial({ subscriptionStatus, daysLeft: 30, validUntil: '2027-01-30T10:00:00Z' }), NOW)).toBeNull();
  });

  // Mutation: render the mark only on the licence screen / not in LicenceBanner -> this fails; a second GET /licence fails the count.
  it('the shell banner shows the mark as a polite status from the one GET /licence', async () => {
    const calls = mockFetch({
      'GET /api/licence': { body: trial({ daysLeft: 30, validUntil: '2027-01-30T10:00:00Z', expiryWarning: null }) },
      'GET /api/auth/me': { body: { role: 'owner' } },
    });
    render(<LicenceBanner />);
    const mark = await screen.findByRole('status');
    expect(mark).toHaveTextContent('Probna verzija, ističe za 30 dana.');
    expect(licenceCalls(calls)).toBe(1);
  });

  it('an active licence with the same data shows no banner at all', async () => {
    mockFetch({
      'GET /api/licence': { body: trial({ subscriptionStatus: 'active', daysLeft: 30, validUntil: '2027-01-30T10:00:00Z', expiryWarning: null }) },
      'GET /api/auth/me': { body: { role: 'owner' } },
    });
    const { container } = render(<LicenceBanner />);
    await act(() => new Promise<void>((r) => setTimeout(r, 20)));
    expect(container).toBeEmptyDOMElement();
  });
});
