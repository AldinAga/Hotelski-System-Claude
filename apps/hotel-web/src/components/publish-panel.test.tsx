import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { PublishPanel } from './publish-panel';

const TWO = {
  live: 2,
  versions: [
    { version: 2, publishedAt: '2026-12-10T09:30:00Z', publishedBy: 'Marija Menadžer' },
    { version: 1, publishedAt: '2026-12-09T15:00:00Z', publishedBy: 'Vlasnik Objekta' },
  ],
};
const EMPTY = { live: null, versions: [] };

function setup(role: string, versions: object, extra: Parameters<typeof mockFetch>[0] = {}): Call[] {
  return mockFetch({ 'GET /api/auth/me': { body: { role } }, 'GET /api/site/versions': { body: versions }, ...extra });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PublishPanel', () => {
  it('lists the versions newest first and marks the one on the site', async () => {
    setup('manager', TWO);
    render(<PublishPanel />);
    const items = within(await screen.findByRole('list', { name: 'Verzije sajta' })).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining('Verzija 2'),
      expect.stringContaining('Verzija 1'),
    ]);
    expect(within(items[0]).getByText('Trenutno na sajtu')).toBeInTheDocument();
    expect(within(items[1]).getByRole('button', { name: /Vrati ovu verziju/ })).toBeInTheDocument();
  });

  it('Objavi sends a key, shows the new version and reads the history again; a retry after an error reuses the key', async () => {
    let attempt = 0;
    const calls = setup('owner', EMPTY, {
      'POST /api/site/publish': () => (++attempt === 1 ? apiError(502, 'hub_unavailable') : { body: { version: 1 } }),
    });
    render(<PublishPanel />);
    expect(await screen.findByText('Sajt još nije objavljen.')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Objavi' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Hub nije odgovorio, pa sajt nije objavljen.');
    await userEvent.click(await screen.findByRole('button', { name: 'Objavi' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Sajt je objavljen (verzija 1).');

    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[0].body).toEqual({ key: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(posts[1].body).toEqual(posts[0].body);
    expect(calls.filter((c) => c.url === '/api/site/versions')).toHaveLength(2);
  });

  it('a missing address in the legal profile is said plainly', async () => {
    setup('owner', EMPTY, {
      'POST /api/site/publish': apiError(422, 'validation_failed', 'poruka', { field: 'package.property.city' }),
    });
    render(<PublishPanel />);
    await userEvent.click(await screen.findByRole('button', { name: 'Objavi' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Upišite adresu i grad objekta u pravnom profilu');
  });

  it('Vrati ovu verziju asks first; cancelled sends nothing, confirmed sends the version', async () => {
    const calls = setup('owner', TWO, { 'POST /api/site/rollback': { body: { version: 1 } } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<PublishPanel />);
    const back = await screen.findByRole('button', { name: /Vrati ovu verziju/ });
    await userEvent.click(back);
    expect(calls.some((c) => c.url === '/api/site/rollback')).toBe(false);
    await userEvent.click(back);
    expect(await screen.findByRole('status')).toHaveTextContent('Na sajtu je ponovo verzija 1.');
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(calls.filter((c) => c.url === '/api/site/rollback')).toEqual([{ method: 'POST', url: '/api/site/rollback', body: { version: 1 } }]);
  });

  // POST /site/publish and /site/rollback are class B: refused after expiry and under a suspension or a revocation, while
  // the history (site.view) stays readable after expiry. Under a lock the API refuses the history too (Objavi is drawn all
  // the same); it is answered here so the rollback button is checked as well.
  // Mutation: drop readOnly from the buttons and run() -> every case fails; readOnly from the mode alone -> revoked fails.
  it.each([
    ['expired (safe mode)', 'EXPIRED', undefined, 'Licenca je istekla'],
    ['suspended', 'EXPIRED', 'suspended', 'Pretplata je suspendovana'],
    ['revoked but still VALID', 'VALID', 'revoked', 'Instalacija je opozvana'],
  ])('%s: the owner sees the history, Objavi and Vrati are off, and the panel says why', async (_name, state, subscriptionStatus, why) => {
    const calls = setup('owner', TWO, {
      'GET /api/licence': { body: { activated: true, modules: ['hotel.website'], limits: {}, state, subscriptionStatus } },
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<PublishPanel />);
    expect(await screen.findByText(`${why}: objava i vraćanje verzije nisu mogući.`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Objavi' })).toBeDisabled();
    const back = await screen.findByRole('button', { name: /Vrati ovu verziju/ });
    expect(back).toBeDisabled();
    await userEvent.click(back);
    expect(confirm).not.toHaveBeenCalled();
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('a receptionist sees the history without Objavi or Vrati', async () => {
    const calls = setup('receptionist', TWO);
    render(<PublishPanel />);
    expect(within(await screen.findByRole('list', { name: 'Verzije sajta' })).getAllByRole('listitem')).toHaveLength(2);
    // Shown once the role is known, so the checks below run with it.
    expect(await screen.findByText('Sajt objavljuju i vraćaju vlasnik i menadžer.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Objavi' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Vrati ovu verziju/ })).toBeNull();
  });
});
