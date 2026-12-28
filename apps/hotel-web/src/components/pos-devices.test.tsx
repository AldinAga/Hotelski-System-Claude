import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { PosDevices } from './pos-devices';

const CREDENTIAL = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'; // 43 characters, as the API makes them

const LIST = [
  { id: 'd1', name: 'Restoran kasa 1', createdAt: '2026-12-01T08:00:00.000Z', revokedAt: null },
  { id: 'd2', name: 'Stara kasa', createdAt: '2026-11-01T08:00:00.000Z', revokedAt: '2026-11-20T08:00:00.000Z' },
];

function setup(role = 'manager', extra: Parameters<typeof mockFetch>[0] = {}, modules = ['hotel.pos_link']) {
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
    'GET /api/auth/me': { body: { role } },
    'GET /api/pos/devices': { body: LIST },
    ...extra,
  });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function createDevice() {
  await userEvent.click(await screen.findByRole('button', { name: 'Novi POS uređaj' }));
  const form = await screen.findByRole('dialog', { name: 'Novi POS uređaj' });
  await userEvent.type(within(form).getByLabelText('Naziv'), '  Bar kasa ');
  await userEvent.click(within(form).getByRole('button', { name: 'Napravi uređaj' }));
  return screen.findByRole('dialog', { name: 'Pristupni ključ za POS uređaj: Bar kasa' });
}

describe('PosDevices', () => {
  it('lists devices; the revoked one has no action', async () => {
    setup();
    render(<PosDevices />);
    expect(await screen.findByText('Restoran kasa 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Opozovi: Restoran kasa 1' })).toBeInTheDocument();
    expect(screen.getByText(/opozvan/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Opozovi: Stara kasa' })).toBeNull();
  });

  // A revoked installation is still VALID (mode full), but the guard answers licence_revoked to POS device changes. The
  // reason is the licence banner of the app shell (REVOKED_TEXT); the panel has no hint of its own, as in safe mode.
  // Mutation: useReadOnly from the mode alone (mode !== 'full'): the buttons stay enabled.
  it('revoked installation (still VALID): Novi POS uređaj and Opozovi are disabled', async () => {
    setup('manager', {
      'GET /api/licence': { body: { activated: true, modules: ['hotel.pos_link'], limits: {}, state: 'VALID', subscriptionStatus: 'revoked' } },
    });
    render(<PosDevices />);
    await screen.findByText('Restoran kasa 1');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Novi POS uređaj' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Opozovi: Restoran kasa 1' })).toBeDisabled();
  });

  it('does not ask for the list without the module or for a receptionist', async () => {
    for (const [role, modules] of [['manager', ['hotel.core']], ['receptionist', ['hotel.pos_link']]] as const) {
      const calls = setup(role, {}, [...modules]);
      const { unmount } = render(<PosDevices />);
      await waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
      await waitFor(() => expect(screen.queryByText('Učitavanje…')).toBeNull());
      expect(screen.queryByRole('button', { name: 'Novi POS uređaj' })).toBeNull();
      expect(calls.some((c) => c.url === '/api/pos/devices')).toBe(false);
      unmount();
    }
  });

  it('a new device shows the credential once, with a warning, and nothing keeps it after closing', async () => {
    const calls = setup('manager', {
      'POST /api/pos/devices': { status: 201, body: { id: 'd3', credential: CREDENTIAL } },
    });
    render(<PosDevices />);
    const dialog = await createDevice();
    expect(within(dialog).getByLabelText('Pristupni ključ')).toHaveValue(CREDENTIAL);
    expect(dialog).toHaveTextContent('prikazuje samo jednom i ne može se ponovo videti');
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/pos/devices', body: { name: 'Bar kasa' } }]);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Zatvori' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByDisplayValue(CREDENTIAL)).toBeNull();
    expect(document.body.textContent).not.toContain(CREDENTIAL);
    for (const store of [window.localStorage, window.sessionStorage]) {
      expect(store.length).toBe(0);
      expect(JSON.stringify({ ...store })).not.toContain(CREDENTIAL);
    }
  });

  it('the credential field is read-only and selects itself, and Escape keeps the dialog until the key is copied', async () => {
    setup('manager', { 'POST /api/pos/devices': { status: 201, body: { id: 'd3', credential: CREDENTIAL } } });
    render(<PosDevices />);
    const dialog = await createDevice();
    const field = within(dialog).getByLabelText('Pristupni ključ') as HTMLInputElement;
    expect(field).toHaveAttribute('readonly');
    expect(field).toHaveAttribute('autocomplete', 'off');
    field.focus();
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(CREDENTIAL.length);

    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Kopiraj ključ' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('the explicit "Zatvori" closes the credential dialog even before copying', async () => {
    setup('manager', { 'POST /api/pos/devices': { status: 201, body: { id: 'd3', credential: CREDENTIAL } } });
    render(<PosDevices />);
    const dialog = await createDevice();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Zatvori' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('never writes the credential to localStorage or sessionStorage while it is shown', async () => {
    setup('owner', { 'POST /api/pos/devices': { status: 201, body: { id: 'd3', credential: CREDENTIAL } } });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(<PosDevices />);
    await createDevice();
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it('a refused create stays in the form', async () => {
    setup('manager', { 'POST /api/pos/devices': apiError(403, 'module_not_licensed') });
    render(<PosDevices />);
    await userEvent.click(await screen.findByRole('button', { name: 'Novi POS uređaj' }));
    const form = await screen.findByRole('dialog', { name: 'Novi POS uređaj' });
    await userEvent.type(within(form).getByLabelText('Naziv'), 'Bar');
    await userEvent.click(within(form).getByRole('button', { name: 'Napravi uređaj' }));
    expect(await within(form).findByRole('alert')).toBeInTheDocument();
  });

  it('revoke asks first, posts only after the confirmation and reads the list again', async () => {
    const calls = setup('manager', { 'POST /api/pos/devices/d1/revoke': { body: { id: 'd1', revoked: true } } });
    render(<PosDevices />);
    await userEvent.click(await screen.findByRole('button', { name: 'Opozovi: Restoran kasa 1' }));
    const confirm = await screen.findByRole('dialog', { name: 'Opozovi: Restoran kasa 1' });
    expect(writes(calls)).toEqual([]);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Opozovi uređaj' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/pos/devices/d1/revoke', body: undefined }]);
    expect(calls.filter((c) => c.url === '/api/pos/devices')).toHaveLength(2);
    expect(screen.getByRole('status')).toHaveTextContent('Restoran kasa 1 je opozvan.');
  });

  it('cancelling the revoke sends nothing', async () => {
    const calls = setup();
    render(<PosDevices />);
    await userEvent.click(await screen.findByRole('button', { name: 'Opozovi: Restoran kasa 1' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Odustani' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes(calls)).toEqual([]);
  });

  it('a revoke refusal stays in the dialog', async () => {
    setup('manager', { 'POST /api/pos/devices/d1/revoke': apiError(404, 'device_not_found') });
    render(<PosDevices />);
    await userEvent.click(await screen.findByRole('button', { name: 'Opozovi: Restoran kasa 1' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Opozovi uređaj' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('POS uređaj ne postoji.');
  });
});
