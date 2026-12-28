import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockFetch, type Call } from '@/test/fetch-mock';
import GuideSettingsPage from './page';

const SETTINGS = { guide: { sr: 'Doručak od 7 do 10.', en: 'Breakfast 7 to 10.' }, houseRules: { sr: 'Tišina posle 22h.', en: 'Quiet after 10 pm.' } };

function setup(extra: Parameters<typeof mockFetch>[0] = {}) {
  return mockFetch({
    'GET /api/auth/me': { body: { role: 'owner' } },
    'GET /api/settings/portal': { body: SETTINGS },
    'PUT /api/settings/portal': (c: Call) => ({ body: c.body }),
    ...extra,
  });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('/podesavanja/vodic', () => {
  it('with a valid licence the owner saves the four texts', async () => {
    const calls = setup({ 'GET /api/licence': { body: { activated: true, modules: ['hotel.guest_portal'], limits: {}, state: 'VALID' } } });
    render(<GuideSettingsPage />);
    expect(await screen.findByDisplayValue('Doručak od 7 do 10.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Sačuvano.');
    expect(writes(calls)).toEqual([{ method: 'PUT', url: '/api/settings/portal', body: SETTINGS }]);
  });

  // PUT /settings/portal (portal.manage) is class B: refused after expiry and under a suspension or a revocation, while the
  // texts stay readable after expiry (portal.view). Under a lock the API refuses the read too; it is answered here so the
  // page's own gate is checked.
  // Mutation: drop readOnly from the button and from save() -> every case fails; readOnly from the mode alone -> revoked fails.
  it.each([
    ['expired (safe mode)', 'EXPIRED', undefined, 'Licenca je istekla'],
    ['suspended', 'EXPIRED', 'suspended', 'Pretplata je suspendovana'],
    ['revoked but still VALID', 'VALID', 'revoked', 'Instalacija je opozvana'],
  ])('%s: the texts are shown, Sačuvaj is off with the reason and a submit sends nothing', async (_name, state, subscriptionStatus, why) => {
    const calls = setup({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.guest_portal'], limits: {}, state, subscriptionStatus } },
    });
    const { container } = render(<GuideSettingsPage />);
    expect(await screen.findByDisplayValue('Doručak od 7 do 10.')).toBeInTheDocument();
    expect(await screen.findByText(`${why}: vodič i kućni red su samo za pregled.`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sačuvaj' })).toBeDisabled();
    fireEvent.submit(container.querySelector('form')!);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(writes(calls)).toEqual([]);
  });
});
