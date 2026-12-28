import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { today } from '@/lib/format';
import type { Issue } from '@/lib/types';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { MaintenanceBoard } from './maintenance-board';

const BASE: Issue = {
  id: 'i1',
  unitId: 'u1',
  unitName: 'Soba 1',
  title: 'Curi slavina',
  description: 'Kupatilo',
  severity: 'high',
  status: 'open',
  blockId: null,
  block: null,
  reportedBy: 'user',
  createdAt: '2026-12-08T08:00:00.000Z',
  resolvedAt: null,
};
const OPEN: Issue = BASE;
const WORKING: Issue = {
  ...BASE,
  id: 'i2',
  unitName: 'Soba 2',
  title: 'Klima ne hladi',
  description: null,
  severity: 'normal',
  status: 'in_progress',
  blockId: 'b1',
  block: { from: '2026-12-08', to: '2026-12-12' },
};
const DONE: Issue = { ...BASE, id: 'i3', unitName: 'Soba 3', title: 'Slomljena brava', status: 'resolved', resolvedAt: '2026-12-07T10:00:00.000Z' };

function setup(role: string, lists: Issue[][] = [[OPEN, WORKING, DONE]], state = 'VALID', extra: Parameters<typeof mockFetch>[0] = {}) {
  let n = 0;
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules: ['hotel.maintenance'], limits: {}, state } },
    'GET /api/auth/me': { body: { role } },
    'GET /api/maintenance/issues': () => ({ body: lists[Math.min(n++, lists.length - 1)] }),
    'GET /api/units': {
      body: [
        { id: 'u1', name: 'Soba 1', unitTypeId: null, active: true },
        { id: 'u2', name: 'Soba 2', unitTypeId: null, active: true },
        { id: 'u9', name: 'Stara soba', unitTypeId: null, active: false },
      ],
    },
    'POST /api/maintenance/issues/i1/status': { body: { ...OPEN, status: 'in_progress' } },
    'POST /api/maintenance/issues': { status: 201, body: OPEN },
    ...extra,
  });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openDialog() {
  const report = await screen.findByRole('button', { name: 'Prijavi kvar' });
  // The button is there from the start and turns on once the units are read.
  await waitFor(() => expect(report).toBeEnabled());
  await userEvent.click(report);
  return screen.findByRole('dialog', { name: 'Prijava kvara' });
}

describe('MaintenanceBoard', () => {
  it('groups the issues by status and shows the block of an out-of-order unit', async () => {
    setup('manager');
    render(<MaintenanceBoard />);
    const open = await screen.findByRole('region', { name: 'Otvoreni' });
    expect(within(open).getByText('Curi slavina')).toBeInTheDocument();
    expect(within(open).getByText('Visoka')).toBeInTheDocument();
    const working = screen.getByRole('region', { name: 'U toku' });
    expect(within(working).getByText('Klima ne hladi')).toBeInTheDocument();
    expect(within(working).getByText('slobodna od 12.12.2026')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Rešeni' })).getByText('Slomljena brava')).toBeInTheDocument();
  });

  it('a manager starts work, and the board reads the list again', async () => {
    const calls = setup('manager', [[OPEN], [{ ...OPEN, status: 'in_progress' }]]);
    render(<MaintenanceBoard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Počni rad: Curi slavina' }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'U toku' })).getByText('Curi slavina')).toBeInTheDocument());
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/maintenance/issues/i1/status', body: { status: 'in_progress' } }]);
    expect(await screen.findByRole('status')).toHaveTextContent('Soba 1: rad je počeo.');
  });

  it('resolved issues have no actions and open ones can be resolved', async () => {
    setup('owner');
    render(<MaintenanceBoard />);
    const done = (await screen.findByRole('region', { name: 'Rešeni' })) as HTMLElement;
    expect(within(done).queryByRole('button')).toBeNull();
    // Each row's button names its issue, so a screen reader can tell them apart.
    expect(screen.getByRole('button', { name: 'Reši: Curi slavina' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reši: Klima ne hladi' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Vrati na otvoren: Klima ne hladi' })).toBeInTheDocument();
  });

  it('a receptionist can report but not change a status; housekeeping the same', async () => {
    for (const role of ['receptionist', 'housekeeping']) {
      setup(role);
      const { unmount } = render(<MaintenanceBoard />);
      await screen.findByRole('region', { name: 'Otvoreni' });
      await waitFor(() => expect(screen.queryByRole('button', { name: /^Reši/ })).toBeNull());
      expect(screen.queryByRole('columnheader', { name: 'Radnje' })).toBeNull();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Prijavi kvar' })).toBeEnabled());
      unmount();
    }
  });

  it('the dialog is the shared Modal: labelled, closes on Escape and offers active units only', async () => {
    const calls = setup('receptionist');
    render(<MaintenanceBoard />);
    const dialog = await openDialog();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('option', { name: 'Soba 2' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('option', { name: 'Stara soba' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toEqual([]);
  });

  it('without "Van funkcije" the date is not sent, and the date field is not even shown', async () => {
    const calls = setup('manager', [[]]);
    render(<MaintenanceBoard />);
    const dialog = await openDialog();
    expect(within(dialog).queryByLabelText('Van funkcije do')).toBeNull();
    await userEvent.type(within(dialog).getByLabelText('Naslov'), ' Curi slavina ');
    await userEvent.selectOptions(within(dialog).getByLabelText('Ozbiljnost'), 'high');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Prijavi kvar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [post] = writes(calls);
    expect(post.url).toBe('/api/maintenance/issues');
    expect(post.body).toEqual({ key: expect.stringMatching(/^[0-9a-f-]{36}$/), unitId: 'u1', title: 'Curi slavina', severity: 'high' });
    expect(post.body).not.toHaveProperty('outOfOrderUntil');
    expect(await screen.findByRole('status')).toHaveTextContent('Kvar je prijavljen.');
  });

  it('with "Van funkcije" checked the date is sent; unchecking it again drops it', async () => {
    const calls = setup('manager', [[]]);
    render(<MaintenanceBoard />);
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Naslov'), 'Klima');
    const box = within(dialog).getByRole('checkbox', { name: 'Van funkcije' });
    await userEvent.click(box);
    // Checked without a date: nothing is sent.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Prijavi kvar' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Izaberite dan');
    expect(writes(calls)).toEqual([]);
    await userEvent.type(within(dialog).getByLabelText('Van funkcije do'), '2099-12-20');
    await userEvent.click(box);
    await userEvent.click(box);
    expect(within(dialog).getByLabelText('Van funkcije do')).toHaveValue('2099-12-20');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Prijavi kvar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)[0].body).toMatchObject({ unitId: 'u1', title: 'Klima', severity: 'normal', outOfOrderUntil: '2099-12-20' });

    // The same dialog opened again, checked and then unchecked: no date goes out.
    const again = await openDialog();
    await userEvent.type(within(again).getByLabelText('Naslov'), 'Brava');
    await userEvent.click(within(again).getByRole('checkbox', { name: 'Van funkcije' }));
    await userEvent.type(within(again).getByLabelText('Van funkcije do'), '2099-12-21');
    await userEvent.click(within(again).getByRole('checkbox', { name: 'Van funkcije' }));
    await userEvent.click(within(again).getByRole('button', { name: 'Prijavi kvar' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(2));
    expect(writes(calls)[1].body).not.toHaveProperty('outOfOrderUntil');
  });

  it('a refused block (block_overlap) shows the text of messages.ts and keeps the dialog open', async () => {
    const calls = setup('manager', [[]], 'VALID', { 'POST /api/maintenance/issues': apiError(409, 'block_overlap') });
    render(<MaintenanceBoard />);
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Naslov'), 'Klima');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Van funkcije' }));
    await userEvent.type(within(dialog).getByLabelText('Van funkcije do'), '2099-12-20');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Prijavi kvar' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Jedinica je u tom periodu već blokirana.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(writes(calls)).toHaveLength(1);
  });

  it('a refused status change shows the text of messages.ts', async () => {
    setup('manager', [[OPEN]], 'VALID', { 'POST /api/maintenance/issues/i1/status': apiError(409, 'issue_resolved') });
    render(<MaintenanceBoard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Reši: Curi slavina' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Kvar je već rešen i ne može da se menja.');
  });

  it('a retry after a lost connection keeps the key; after a refusal it gets a new one', async () => {
    let n = 0;
    setup('manager', [[]], 'VALID', { 'POST /api/maintenance/issues': () => (n++ === 0 ? apiError(409, 'block_overlap') : { status: 201, body: OPEN }) });
    // The first POST never gets an answer (a lost connection); the rest go to the routes above.
    const routed = globalThis.fetch;
    const keys: string[] = [];
    let lost = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') {
          keys.push((JSON.parse(String(init.body)) as { key: string }).key);
          if (lost) {
            lost = false;
            throw new TypeError('Failed to fetch');
          }
        }
        return routed(input, init);
      }),
    );
    render(<MaintenanceBoard />);
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Naslov'), 'Klima');
    const submit = within(dialog).getByRole('button', { name: 'Prijavi kvar' });
    await userEvent.click(submit); // lost connection
    await waitFor(() => expect(keys).toHaveLength(1));
    await waitFor(() => expect(submit).toBeEnabled());
    await userEvent.click(submit); // same intent: refused (block_overlap)
    await waitFor(() => expect(keys).toHaveLength(2));
    await waitFor(() => expect(submit).toBeEnabled());
    await userEvent.click(submit); // a refusal made nothing: new key
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('in safe mode every control is off', async () => {
    const calls = setup('manager', [[OPEN]], 'EXPIRED');
    render(<MaintenanceBoard />);
    await screen.findByRole('region', { name: 'Otvoreni' });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Reši: Curi slavina' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Prijavi kvar' })).toBeDisabled();
    });
    expect(writes(calls)).toEqual([]);
  });

  // A revoked installation is still VALID (mode full), but the guard answers licence_revoked to maint.manage. The reason
  // is the licence banner of the app shell (REVOKED_TEXT); the board has no hint of its own, as in safe mode.
  // Mutation: useReadOnly from the mode alone (mode !== 'full'): Reši and Prijavi kvar stay enabled.
  it('revoked but still VALID: every control is off', async () => {
    const calls = setup('manager', [[OPEN]], 'VALID', {
      'GET /api/licence': { body: { activated: true, modules: ['hotel.maintenance'], limits: {}, state: 'VALID', subscriptionStatus: 'revoked' } },
    });
    render(<MaintenanceBoard />);
    await screen.findByRole('region', { name: 'Otvoreni' });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Reši: Curi slavina' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Prijavi kvar' })).toBeDisabled();
    });
    expect(writes(calls)).toEqual([]);
  });

  it('says why the list could not be read', async () => {
    mockFetch({
      'GET /api/licence': { body: { activated: true, modules: [], limits: {}, state: 'VALID' } },
      'GET /api/auth/me': { body: { role: 'manager' } },
      'GET /api/units': { body: [] },
      'GET /api/maintenance/issues': apiError(403, 'module_not_licensed'),
    });
    render(<MaintenanceBoard />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ovaj modul nije uključen u licencu.');
  });

  it('when the units cannot be read, "Prijavi kvar" stays but is off, with a hint', async () => {
    setup('manager', [[OPEN]], 'VALID', { 'GET /api/units': apiError(500, 'unknown', '') });
    render(<MaintenanceBoard />);
    await screen.findByRole('region', { name: 'Otvoreni' });
    expect(screen.getByRole('button', { name: 'Prijavi kvar' })).toBeDisabled();
    expect(screen.getByText(/Kvar se ne može prijaviti dok nema aktivne jedinice/)).toBeInTheDocument();
  });

  it('the date of "Van funkcije do" cannot be picked before today', async () => {
    setup('manager', [[]]);
    render(<MaintenanceBoard />);
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Van funkcije' }));
    expect(within(dialog).getByLabelText('Van funkcije do')).toHaveAttribute('min', today());
  });

  it('the dialog has no focus trap of its own: it renders the shared Modal', () => {
    const src = readFileSync(resolve(__dirname, 'new-issue-dialog.tsx'), 'utf8');
    expect(src).toMatch(/from '\.\/modal'/);
    expect(src).not.toMatch(/Tab|FOCUSABLE|keydown/);
  });
});
