import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import QRCode from 'qrcode';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Reservation } from '@/lib/types';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { IpsQr } from './ips-qr';

const RES = { id: 'r1' } as unknown as Reservation;
const licence = (modules: string[]) => ({
  'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
});
const VIEW = {
  payload: 'K:PR|V:01|C:1|R:840000000095584510|N:Hotel Tara d.o.o.|I:RSD17000,00|SF:221|S:Uplata za rezervaciju R-2026-000123|RO:002026000123',
  amountMinor: 1_700_000,
  account: '840000000095584510',
  reference: '002026000123',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('IpsQr', () => {
  it('QR has an alt text with the amount and the reference, and encodes the payload from the API', async () => {
    const calls = mockFetch({ ...licence(['hotel.core', 'hotel.folio']), 'GET /api/reservations/r1/ips-qr': { body: VIEW } });
    const draw = vi.spyOn(QRCode, 'toString');
    const user = userEvent.setup();
    render(<IpsQr reservationId="r1" reservation={RES} />);
    await user.click(await screen.findByRole('button', { name: 'IPS QR' }));
    const img = await screen.findByRole('img', { name: /17\.000,00 RSD.*poziv na broj 2026000123/ });
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(draw).toHaveBeenCalledWith(VIEW.payload, expect.anything());
    expect(screen.getByText(/NBS IPS QR · 17\.000,00 RSD · račun 840000000095584510/)).toBeInTheDocument();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toContain('GET /api/reservations/r1/ips-qr');
  });

  it('shows the server message when the property has no account', async () => {
    mockFetch({
      ...licence(['hotel.folio']),
      'GET /api/reservations/r1/ips-qr': apiError(409, 'bank_account_missing', 'Za IPS QR upišite broj tekućeg računa u pravnom profilu objekta.'),
    });
    const user = userEvent.setup();
    render(<IpsQr reservationId="r1" reservation={RES} />);
    await user.click(await screen.findByRole('button', { name: 'IPS QR' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('pravnom profilu');
    expect(screen.queryByRole('img')).toBeNull();
  });

  // A suspended or revoked licence locks GET /reservations/:id/ips-qr (403); a plain expiry (safe mode) does not.
  // Mutation: IpsQr disabled on mode !== 'full' instead of on the lock: the expired control is disabled;
  // without `lock !== null`: the suspended and revoked buttons are enabled.
  it('is disabled with the reason under a suspension or revocation, and stays usable after a plain expiry', async () => {
    const at = (body: object) => ({ 'GET /api/licence': { body: { activated: true, modules: ['hotel.folio'], limits: {}, ...body } } });
    for (const [body, hint] of [
      [{ state: 'EXPIRED', subscriptionStatus: 'suspended', expiryMode: 'safe_mode' }, 'Pretplata je suspendovana: IPS QR nije dostupan.'],
      [{ state: 'EXPIRED', subscriptionStatus: 'cancelled', expiryMode: 'safe_mode' }, 'Pretplata je suspendovana: IPS QR nije dostupan.'],
      [{ state: 'VALID', subscriptionStatus: 'revoked' }, 'Instalacija je opozvana: IPS QR nije dostupan.'],
    ] as const) {
      const calls = mockFetch(at(body));
      const view = render(<IpsQr reservationId="r1" reservation={RES} />);
      await act(() => new Promise((r) => setTimeout(r, 20)));
      const button = screen.getByRole('button', { name: 'IPS QR' });
      expect([body.subscriptionStatus, (button as HTMLButtonElement).disabled]).toEqual([body.subscriptionStatus, true]);
      expect(button).toHaveAccessibleDescription(hint);
      expect(calls.some((c) => c.url.includes('/ips-qr'))).toBe(false);
      view.unmount();
    }
    mockFetch({ ...at({ state: 'EXPIRED', subscriptionStatus: 'active', expiryMode: 'safe_mode' }), 'GET /api/reservations/r1/ips-qr': { body: VIEW } });
    render(<IpsQr reservationId="r1" reservation={RES} />);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.getByRole('button', { name: 'IPS QR' })).toBeEnabled();
    expect(screen.queryByText(/IPS QR nije dostupan/)).toBeNull();
  });

  it('without hotel.folio nothing is shown', async () => {
    const calls = mockFetch(licence(['hotel.core']));
    const { container } = render(<IpsQr reservationId="r1" reservation={RES} />);
    // The licence answer lands inside act, so the state update is flushed before the assertion.
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(calls.some((c) => c.url === '/api/licence')).toBe(true);
    expect(container).toBeEmptyDOMElement();
  });
});
