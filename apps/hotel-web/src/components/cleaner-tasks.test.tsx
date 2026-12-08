import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { CleanerTasksPage } from './cleaner-tasks';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const PATH = `/api/public/cleaning/${TOKEN}`;

const TASKS = {
  cleaner: 'Mira',
  tasks: [
    { id: 't1', unitName: 'Soba 1', kind: 'checkout', note: null, createdOn: '2026-12-08' },
    { id: 't2', unitName: 'Soba 2', kind: 'manual', note: 'Zameniti peškire', createdOn: '2026-12-07' },
  ],
};

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const posts = (calls: Call[]) => calls.filter((c) => c.method === 'POST');

describe('CleanerTasksPage', () => {
  it('shows the cleaner her open tasks without any sign-in call', async () => {
    const calls = mockFetch({ [`GET ${PATH}`]: { body: TASKS } });
    render(<CleanerTasksPage token={TOKEN} />);
    expect(await screen.findByText('Soba 1')).toBeInTheDocument();
    expect(screen.getByText('Zdravo, Mira. Otvoreni zadaci su ispod.')).toBeInTheDocument();
    expect(screen.getByText('Zameniti peškire')).toBeInTheDocument();
    expect(screen.getByText('Odjava gosta · 8.12.2026')).toBeInTheDocument();
    expect(calls.map((c) => c.url)).toEqual([PATH]);
    expect(navigation.go).not.toHaveBeenCalled();
  });

  it('a 404 says the link is no longer valid and does not redirect to the sign-in', async () => {
    mockFetch({ [`GET ${PATH}`]: apiError(404, 'not_found') });
    render(<CleanerTasksPage token={TOKEN} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ovaj link više ne važi.');
    expect(screen.queryByRole('button', { name: 'Pokušaj ponovo' })).toBeNull();
    expect(navigation.go).not.toHaveBeenCalled();
  });

  it('even a 401 stays on the page', async () => {
    mockFetch({ [`GET ${PATH}`]: apiError(401, 'session_required') });
    render(<CleanerTasksPage token={TOKEN} />);
    await screen.findByRole('alert');
    expect(navigation.go).not.toHaveBeenCalled();
  });

  it('a lost connection offers to try again', async () => {
    let n = 0;
    mockFetch({ [`GET ${PATH}`]: () => (n++ === 0 ? apiError(500, 'unknown', '') : { body: TASKS }) });
    render(<CleanerTasksPage token={TOKEN} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Pokušaj ponovo' }));
    expect(await screen.findByText('Soba 1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('"done" sends the key of useIdempotencyKey as JSON and removes the task', async () => {
    const key = vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('11111111-2222-4333-8444-555555555555');
    const calls = mockFetch({
      [`GET ${PATH}`]: { body: TASKS },
      [`POST ${PATH}/tasks/t1/done`]: { body: { id: 't1', status: 'done' } },
    });
    render(<CleanerTasksPage token={TOKEN} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    await waitFor(() => expect(screen.queryByText('Soba 1')).toBeNull());
    expect(posts(calls)).toEqual([
      { method: 'POST', url: `${PATH}/tasks/t1/done`, body: { key: '11111111-2222-4333-8444-555555555555' } },
    ]);
    expect(key).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Zadatak je označen kao završen.');
    expect(screen.getByText('Soba 2')).toBeInTheDocument();
  });

  it('a retry after a lost connection repeats the same key', async () => {
    let n = 0;
    const calls = mockFetch({
      [`GET ${PATH}`]: { body: TASKS },
      [`POST ${PATH}/tasks/t1/done`]: () => (n++ === 0 ? apiError(503, 'database_busy') : { body: { id: 't1', status: 'done' } }),
    });
    render(<CleanerTasksPage token={TOKEN} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    await waitFor(() => expect(screen.queryByText('Soba 1')).toBeNull());
    const sent = posts(calls);
    expect(sent).toHaveLength(2);
    expect(sent[0].body).toEqual(sent[1].body);
  });

  it('a 404 on "done" reads the list again instead of leaving a dead button', async () => {
    let list = 0;
    mockFetch({
      [`GET ${PATH}`]: () => ({ body: list++ === 0 ? TASKS : { cleaner: 'Mira', tasks: [TASKS.tasks[1]] } }),
      [`POST ${PATH}/tasks/t1/done`]: apiError(404, 'not_found'),
    });
    render(<CleanerTasksPage token={TOKEN} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    await waitFor(() => expect(screen.queryByText('Soba 1')).toBeNull());
    expect(screen.getByText('Soba 2')).toBeInTheDocument();
    expect(navigation.go).not.toHaveBeenCalled();
  });

  it('with no tasks it says so', async () => {
    mockFetch({ [`GET ${PATH}`]: { body: { cleaner: 'Mira', tasks: [] } } });
    render(<CleanerTasksPage token={TOKEN} />);
    expect(await screen.findByText('Nema otvorenih zadataka.')).toBeInTheDocument();
  });

  it('has the back-to-top button, in the portal look and in the page language', async () => {
    mockFetch({ [`GET ${PATH}`]: { body: TASKS } });
    render(<CleanerTasksPage token={TOKEN} />);
    await screen.findByText('Soba 1');
    const toTop = screen.getByLabelText('Nazad na vrh', { selector: 'button' });
    expect(toTop).toHaveClass('back-to-top');
    expect(toTop).not.toHaveClass('back-to-top--app');
  });
});
