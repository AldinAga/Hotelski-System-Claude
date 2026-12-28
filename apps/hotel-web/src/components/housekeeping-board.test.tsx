import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardRow } from '@/lib/types';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { HousekeepingBoard } from './housekeeping-board';

const CLEANER = '11111111-1111-4111-8111-111111111111';

const DIRTY: BoardRow = {
  unitId: 'u1',
  name: 'Soba 1',
  cleanliness: 'dirty',
  openTask: { id: 't1', kind: 'checkout', note: null },
  stay: null,
};
const CLEAN: BoardRow = {
  unitId: 'u2',
  name: 'Soba 2',
  cleanliness: 'clean',
  openTask: null,
  stay: { stayId: 's1', departure: '2026-12-10', departsToday: false, guest: 'Petar Petrović' },
};

function setup(role: string, boards: BoardRow[][] = [[DIRTY, CLEAN]], state = 'VALID', subscriptionStatus?: string) {
  let n = 0;
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules: ['hotel.housekeeping'], limits: {}, state, subscriptionStatus } },
    'GET /api/auth/me': { body: { role } },
    'GET /api/housekeeping/board': () => ({ body: boards[Math.min(n++, boards.length - 1)] }),
    'GET /api/cleaners': {
      body: [
        { id: CLEANER, name: 'Mira', active: true, createdAt: '2026-12-01T08:00:00.000Z' },
        { id: 'c2', name: 'Stara', active: false, createdAt: '2026-11-01T08:00:00.000Z' },
      ],
    },
    'PUT /api/units/u1/cleanliness': { body: { unitId: 'u1', cleanliness: 'clean' } },
    'PUT /api/units/u2/cleanliness': { body: { unitId: 'u2', cleanliness: 'inspected' } },
    'POST /api/housekeeping/tasks/t1/done': { body: { id: 't1', status: 'done' } },
    'POST /api/housekeeping/tasks/t1/assign': { body: { taskId: 't1', cleanerId: CLEANER } },
    'POST /api/housekeeping/tasks': { status: 201, body: { id: 't2' } },
  });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('HousekeepingBoard', () => {
  it('shows each unit with its state, stay and task', async () => {
    setup('manager');
    render(<HousekeepingBoard />);
    const row1 = (await screen.findByRole('rowheader', { name: 'Soba 1' })).closest('tr') as HTMLElement;
    expect(within(row1).getByText('Prljava')).toBeInTheDocument();
    expect(within(row1).getByText('Odjava gosta')).toBeInTheDocument();
    const row2 = screen.getByRole('rowheader', { name: 'Soba 2' }).closest('tr') as HTMLElement;
    expect(within(row2).getByText('Čista')).toBeInTheDocument();
    expect(within(row2).getByText('Petar Petrović')).toBeInTheDocument();
    expect(within(row2).getByText('Odlazak 10.12.2026')).toBeInTheDocument();
  });

  it('"Označi čistim" sends PUT /units/:id/cleanliness and reads the board again', async () => {
    const calls = setup('housekeeping', [[DIRTY, CLEAN], [{ ...DIRTY, cleanliness: 'clean' }, CLEAN]]);
    render(<HousekeepingBoard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Označi čistim: Soba 1' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Označi čistim: Soba 1' })).toBeNull());
    expect(writes(calls)).toEqual([{ method: 'PUT', url: '/api/units/u1/cleanliness', body: { status: 'clean' } }]);
    expect(calls.filter((c) => c.url === '/api/housekeeping/board')).toHaveLength(2);
    expect(await screen.findByRole('status')).toHaveTextContent('Soba 1: označena kao čista.');
  });

  it('housekeeping can finish a task but has no manager controls', async () => {
    const calls = setup('housekeeping');
    render(<HousekeepingBoard />);
    await screen.findByRole('button', { name: 'Označi čistim: Soba 1' });
    expect(screen.queryByRole('button', { name: 'Novi zadatak' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Označi pregledanim: Soba 2' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dodeli: Soba 1' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Završi zadatak: Soba 1' }));
    await waitFor(() => expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/housekeeping/tasks/t1/done', body: undefined }]));
    // housekeeping does not even ask for the cleaners
    expect(calls.some((c) => c.url === '/api/cleaners')).toBe(false);
  });

  it('a receptionist sees the board and no controls', async () => {
    setup('receptionist');
    render(<HousekeepingBoard />);
    await screen.findByRole('rowheader', { name: 'Soba 1' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Označi čistim: Soba 1' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Završi zadatak: Soba 1' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Novi zadatak' })).toBeNull();
  });

  it('a manager inspects a clean unit', async () => {
    const calls = setup('manager');
    render(<HousekeepingBoard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Označi pregledanim: Soba 2' }));
    await waitFor(() => expect(writes(calls)).toEqual([{ method: 'PUT', url: '/api/units/u2/cleanliness', body: { status: 'inspected' } }]));
  });

  it('a manager gives a task to an active cleaner only', async () => {
    const calls = setup('owner');
    render(<HousekeepingBoard />);
    const pick = await screen.findByLabelText('Čistač za Soba 1');
    await waitFor(() => expect(within(pick).getByRole('option', { name: 'Mira' })).toBeInTheDocument());
    expect(within(pick).queryByRole('option', { name: 'Stara' })).toBeNull();
    const assign = screen.getByRole('button', { name: 'Dodeli: Soba 1' });
    expect(assign).toBeDisabled();
    await userEvent.selectOptions(pick, CLEANER);
    await userEvent.click(assign);
    await waitFor(() =>
      expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/housekeeping/tasks/t1/assign', body: { cleanerId: CLEANER } }]),
    );
  });

  it('a manager adds a manual task with a note', async () => {
    const calls = setup('manager');
    render(<HousekeepingBoard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Novi zadatak' }));
    const dialog = await screen.findByRole('dialog', { name: 'Novi zadatak' });
    await userEvent.selectOptions(within(dialog).getByLabelText('Jedinica'), 'u2');
    await userEvent.type(within(dialog).getByLabelText('Napomena'), ' Zameniti peškire ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Dodaj zadatak' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toEqual([
      { method: 'POST', url: '/api/housekeeping/tasks', body: { unitId: 'u2', note: 'Zameniti peškire' } },
    ]);
  });

  it('in safe mode every control is off', async () => {
    const calls = setup('manager', [[DIRTY, CLEAN]], 'EXPIRED');
    render(<HousekeepingBoard />);
    await screen.findByRole('rowheader', { name: 'Soba 1' });
    // The licence and the role answer separately; wait until both have.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Označi čistim: Soba 1' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Završi zadatak: Soba 1' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Novi zadatak' })).toBeDisabled();
    });
    expect(writes(calls)).toEqual([]);
  });

  // A revoked installation is still VALID (mode full), but the guard answers licence_revoked to hk.update. The reason is
  // the licence banner of the app shell (REVOKED_TEXT); the board has no hint of its own, as in safe mode.
  // Mutation: useReadOnly from the mode alone (mode !== 'full'): every control stays enabled.
  it('revoked but still VALID: every control is off', async () => {
    const calls = setup('manager', [[DIRTY, CLEAN]], 'VALID', 'revoked');
    render(<HousekeepingBoard />);
    await screen.findByRole('rowheader', { name: 'Soba 1' });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Označi čistim: Soba 1' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Završi zadatak: Soba 1' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Novi zadatak' })).toBeDisabled();
    });
    expect(writes(calls)).toEqual([]);
  });

  it('says why the board could not be read', async () => {
    mockFetch({
      'GET /api/licence': { body: { activated: true, modules: [], limits: {}, state: 'VALID' } },
      'GET /api/auth/me': { body: { role: 'manager' } },
      'GET /api/housekeeping/board': apiError(403, 'module_not_licensed'),
    });
    render(<HousekeepingBoard />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ovaj modul nije uključen u licencu.');
  });
});
