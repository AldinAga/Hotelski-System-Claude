import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { useRole } from '@/lib/use-role';
import { CleanersPanel } from './cleaners-panel';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'; // 43 characters, as the API makes them

const LIST = [
  { id: 'c1', name: 'Mira', active: true, createdAt: '2026-12-01T08:00:00.000Z' },
  { id: 'c2', name: 'Stara', active: false, createdAt: '2026-11-01T08:00:00.000Z' },
];

function setup(role = 'manager', extra: Parameters<typeof mockFetch>[0] = {}) {
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules: ['hotel.housekeeping'], limits: {}, state: 'VALID' } },
    'GET /api/auth/me': { body: { role } },
    'GET /api/cleaners': { body: LIST },
    ...extra,
  });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

function RoleProbe() {
  const role = useRole();
  return role ? <p data-testid="role-probe">{role}</p> : null;
}

function setClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('CleanersPanel', () => {
  it('lists cleaners; the deactivated one has no actions', async () => {
    setup();
    render(<CleanersPanel />);
    expect(await screen.findByText('Mira')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Novi link: Mira' })).toBeInTheDocument();
    expect(screen.getByText(/deaktiviran/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Novi link: Stara' })).toBeNull();
  });

  // A revoked installation is still VALID (mode full), but the guard answers licence_revoked to cleaner changes (the
  // link revoke too: it is not in SUSPENDED_STILL_ALLOWED). The reason is the licence banner of the app shell
  // (REVOKED_TEXT); the panel has no hint of its own, as in safe mode.
  // Mutation: useReadOnly from the mode alone (mode !== 'full'): the buttons stay enabled.
  it('revoked but still VALID: Novi čistač, Novi link and Deaktiviraj are disabled', async () => {
    setup('manager', {
      'GET /api/licence': { body: { activated: true, modules: ['hotel.housekeeping'], limits: {}, state: 'VALID', subscriptionStatus: 'revoked' } },
    });
    render(<CleanersPanel />);
    await screen.findByText('Mira');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Novi čistač' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Novi link: Mira' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deaktiviraj: Mira' })).toBeDisabled();
  });

  it('is not shown to housekeeping or a receptionist and does not ask for the list', async () => {
    for (const role of ['housekeeping', 'receptionist']) {
      const calls = setup(role);
      // The panel is empty both before and after the role resolves, so a probe with its own useRole shows when it has.
      const { unmount } = render(
        <>
          <CleanersPanel />
          <RoleProbe />
        </>,
      );
      expect(await screen.findByTestId('role-probe')).toHaveTextContent(role);
      expect(screen.queryByText('Čistači i njihovi linkovi')).toBeNull();
      expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true);
      expect(calls.some((c) => c.url === '/api/cleaners')).toBe(false);
      unmount();
    }
  });

  it('create shows the full link once, built from this page origin, with a copy button', async () => {
    const calls = setup('manager', {
      'POST /api/cleaners': { status: 201, body: { id: 'c3', name: 'Nova', token: TOKEN, path: `/ciscenje/${TOKEN}` } },
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard(writeText);
    render(<CleanersPanel />);
    await userEvent.click(await screen.findByRole('button', { name: 'Novi čistač' }));
    const form = await screen.findByRole('dialog', { name: 'Novi čistač' });
    await userEvent.type(within(form).getByLabelText('Naziv'), '  Nova ');
    await userEvent.click(within(form).getByRole('button', { name: 'Napravi link' }));

    const link = await screen.findByRole('dialog', { name: 'Link za čistača: Nova' });
    const url = `${window.location.origin}/ciscenje/${TOKEN}`;
    expect(within(link).getByLabelText('Link')).toHaveValue(url);
    expect(link).toHaveTextContent('prikazuje samo jednom');
    await userEvent.click(within(link).getByRole('button', { name: 'Kopiraj link' }));
    expect(writeText).toHaveBeenCalledWith(url);
    expect(await within(link).findByRole('status')).toHaveTextContent('Link je kopiran.');
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/cleaners', body: { name: 'Nova' } }]);

    // Closing it leaves no way to see the token again.
    await userEvent.click(within(link).getByRole('button', { name: 'Zatvori' }));
    expect(screen.queryByDisplayValue(url)).toBeNull();
    expect(document.body.textContent).not.toContain(TOKEN);
  });

  it('a failed copy says so and selects the link', async () => {
    setup('manager', {
      'POST /api/cleaners': { status: 201, body: { id: 'c3', name: 'Nova', token: TOKEN, path: `/ciscenje/${TOKEN}` } },
    });
    setClipboard(vi.fn().mockRejectedValue(new Error('no')));
    render(<CleanersPanel />);
    await userEvent.click(await screen.findByRole('button', { name: 'Novi čistač' }));
    const form = await screen.findByRole('dialog', { name: 'Novi čistač' });
    await userEvent.type(within(form).getByLabelText('Naziv'), 'Nova');
    await userEvent.click(within(form).getByRole('button', { name: 'Napravi link' }));
    const link = await screen.findByRole('dialog', { name: 'Link za čistača: Nova' });
    await userEvent.click(within(link).getByRole('button', { name: 'Kopiraj link' }));
    expect(await within(link).findByRole('status')).toHaveTextContent('Kopiranje nije uspelo');
  });

  it('rotate asks first, then shows the new link', async () => {
    const calls = setup('owner', {
      'POST /api/cleaners/c1/rotate': { body: { id: 'c1', token: TOKEN, path: `/ciscenje/${TOKEN}` } },
    });
    render(<CleanersPanel />);
    await userEvent.click(await screen.findByRole('button', { name: 'Novi link: Mira' }));
    expect(writes(calls)).toEqual([]);
    const confirm = await screen.findByRole('dialog', { name: 'Novi link: Mira' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Napravi novi link' }));
    const link = await screen.findByRole('dialog', { name: 'Link za čistača: Mira' });
    expect(within(link).getByLabelText('Link')).toHaveValue(`${window.location.origin}/ciscenje/${TOKEN}`);
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/cleaners/c1/rotate', body: undefined }]);
  });

  it('deactivate asks first, posts and reads the list again', async () => {
    const calls = setup('manager', { 'POST /api/cleaners/c1/deactivate': { body: { id: 'c1', active: false } } });
    render(<CleanersPanel />);
    await userEvent.click(await screen.findByRole('button', { name: 'Deaktiviraj: Mira' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Deaktiviraj' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/cleaners/c1/deactivate', body: undefined }]);
    expect(calls.filter((c) => c.url === '/api/cleaners')).toHaveLength(2);
    expect(screen.getByRole('status')).toHaveTextContent('Mira je deaktiviran.');
  });

  it('a refusal stays in the dialog', async () => {
    setup('manager', { 'POST /api/cleaners/c1/rotate': apiError(409, 'cleaner_inactive') });
    render(<CleanersPanel />);
    await userEvent.click(await screen.findByRole('button', { name: 'Novi link: Mira' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Napravi novi link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Čistač je deaktiviran.');
  });
});
