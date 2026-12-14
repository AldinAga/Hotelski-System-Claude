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
});
