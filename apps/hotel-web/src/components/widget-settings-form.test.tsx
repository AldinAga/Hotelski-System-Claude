import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { WidgetSettingsForm } from './widget-settings-form';

const SETTINGS = {
  guaranteeOptions: ['pay_at_hotel'],
  requestReplyHours: 2,
  requestExpireHours: 24,
  allowedOrigins: [],
  publicKey: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('WidgetSettingsForm', () => {
  it('saves the guarantees, the deadlines and one allowed address per line', async () => {
    const calls = mockFetch({
      'GET /api/auth/me': { body: { role: 'manager' } },
      'GET /api/settings/online': { body: SETTINGS },
      'PUT /api/settings/online': ({ body }) => ({ body: { ...SETTINGS, ...(body as object) } }),
    });
    render(<WidgetSettingsForm />);
    expect(await screen.findByDisplayValue(SETTINGS.publicKey)).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText('Uplata na račun'));
    const origins = screen.getByLabelText('Dozvoljene adrese sajtova');
    await userEvent.type(origins, 'https://hotel.example.com{enter}https://www.hotel.example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Sačuvano.');
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      guaranteeOptions: ['pay_at_hotel', 'bank_transfer'],
      requestReplyHours: 2,
      requestExpireHours: 24,
      allowedOrigins: ['https://hotel.example.com', 'https://www.hotel.example.com'],
    });
  });

  it('a refused address names the field', async () => {
    mockFetch({
      'GET /api/auth/me': { body: { role: 'owner' } },
      'GET /api/settings/online': { body: SETTINGS },
      'PUT /api/settings/online': apiError(422, 'validation_failed', 'x', { field: 'allowedOrigins' }),
    });
    render(<WidgetSettingsForm />);
    await userEvent.type(await screen.findByLabelText('Dozvoljene adrese sajtova'), 'http://hotel.example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Adrese moraju počinjati sa https://');
  });

  // PUT /settings/online and POST /settings/online/rotate-key are class B: refused after expiry and under a suspension or
  // a revocation, while GET /settings/online stays readable after expiry. Under a lock the API refuses the read too; it is
  // answered here so the form's own gate is checked.
  // Mutation: drop readOnly from the buttons and run() -> every case fails; readOnly from the mode alone -> revoked fails.
  it.each([
    ['expired (safe mode)', 'EXPIRED', undefined, 'Licenca je istekla'],
    ['suspended', 'EXPIRED', 'suspended', 'Pretplata je suspendovana'],
    ['revoked but still VALID', 'VALID', 'revoked', 'Instalacija je opozvana'],
  ])('%s: the settings are shown, Sačuvaj and Napravi novi ključ are off with the reason', async (_name, state, subscriptionStatus, why) => {
    const calls = mockFetch({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.booking_engine'], limits: {}, state, subscriptionStatus } },
      'GET /api/auth/me': { body: { role: 'owner' } },
      'GET /api/settings/online': { body: SETTINGS },
    });
    render(<WidgetSettingsForm />);
    expect(await screen.findByDisplayValue(SETTINGS.publicKey)).toBeInTheDocument();
    expect(await screen.findByText(`${why}: online rezervacije su samo za pregled.`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sačuvaj' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Napravi novi ključ' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Napravi novi ključ' }));
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });
});
