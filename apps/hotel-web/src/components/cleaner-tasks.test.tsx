import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { CLEANER_UNAVAILABLE } from '@/lib/licence-texts';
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

  it('"done" posts without a body (the public route reads none) and removes the task', async () => {
    const calls = mockFetch({
      [`GET ${PATH}`]: { body: TASKS },
      [`POST ${PATH}/tasks/t1/done`]: { body: { id: 't1', status: 'done' } },
    });
    render(<CleanerTasksPage token={TOKEN} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    await waitFor(() => expect(screen.queryByText('Soba 1')).toBeNull());
    expect(posts(calls)).toEqual([{ method: 'POST', url: `${PATH}/tasks/t1/done`, body: undefined }]);
    expect(screen.getByRole('status')).toHaveTextContent('Zadatak je označen kao završen.');
    expect(screen.getByText('Soba 2')).toBeInTheDocument();
  });

  it('a failed "done" leaves the button to tap again', async () => {
    let n = 0;
    const calls = mockFetch({
      [`GET ${PATH}`]: { body: TASKS },
      [`POST ${PATH}/tasks/t1/done`]: () => (n++ === 0 ? apiError(503, 'database_busy') : { body: { id: 't1', status: 'done' } }),
    });
    render(<CleanerTasksPage token={TOKEN} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    await waitFor(() => expect(screen.queryByText('Soba 1')).toBeNull());
    expect(posts(calls)).toHaveLength(2);
  });

  // Mutation: drop the isLicenceRefusal branch in messageOf -> the cleaner reads the staff text ("Obratite se podršci") and this fails.
  it('a licence refusal of "done" tells the cleaner to ask the front desk, in one alert, and the task stays', async () => {
    mockFetch({
      [`GET ${PATH}`]: { body: TASKS },
      [`POST ${PATH}/tasks/t1/done`]: apiError(403, 'safe_mode_blocked'),
    });
    render(<CleanerTasksPage token={TOKEN} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(CLEANER_UNAVAILABLE);
    expect(alert).not.toHaveTextContent(/licenc|podršci|režim/i);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Soba 1')).toBeInTheDocument();
  });

  // After the licence expires (or is suspended, revoked, hard-locked) the API refuses "done". The page must not show a
  // success next to that refusal: the notice of a task done a moment earlier goes away, the refused task stays, and the
  // cleaner reads the refusal (CLEANER_UNAVAILABLE: the link has no session, the API sends no reason, and the cleaner is
  // told to ask the front desk, not about the licence). Mutation: drop onFailed (the notice "Zadatak je označen kao
  // završen." stays on screen beside the refusal) -> the status assertion fails.
  it.each(['safe_mode_blocked', 'licence_suspended', 'licence_revoked', 'expired_hard_lock'])(
    'a refused "done" (%s) after a done task: no success notice is left, the refusal shows and the task stays',
    async (code) => {
      mockFetch({
        [`GET ${PATH}`]: { body: TASKS },
        [`POST ${PATH}/tasks/t1/done`]: { body: { id: 't1', status: 'done' } },
        [`POST ${PATH}/tasks/t2/done`]: apiError(403, code),
      });
      render(<CleanerTasksPage token={TOKEN} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
      expect(await screen.findByRole('status')).toHaveTextContent('Zadatak je označen kao završen.');
      await userEvent.click(screen.getByRole('button', { name: 'Završeno: Soba 2' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(CLEANER_UNAVAILABLE);
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.queryByText('Zadatak je označen kao završen.')).toBeNull();
      expect(screen.getByRole('button', { name: 'Završeno: Soba 2' })).toBeEnabled();
    },
  );

  it('a licence refusal of the list says the same, whichever code the guard used', async () => {
    for (const code of ['licence_suspended', 'expired_hard_lock', 'module_not_licensed']) {
      mockFetch({ [`GET ${PATH}`]: apiError(403, code) });
      const { unmount } = render(<CleanerTasksPage token={TOKEN} />);
      expect(await screen.findByRole('alert')).toHaveTextContent(CLEANER_UNAVAILABLE);
      unmount();
    }
  });

  it('a lost response and a retry: the 404 on "done" with the task gone from the list reads as done', async () => {
    let list = 0;
    mockFetch({
      [`GET ${PATH}`]: () => ({ body: list++ === 0 ? TASKS : { cleaner: 'Mira', tasks: [TASKS.tasks[1]] } }),
      [`POST ${PATH}/tasks/t1/done`]: apiError(404, 'not_found'),
    });
    render(<CleanerTasksPage token={TOKEN} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    await waitFor(() => expect(screen.queryByText('Soba 1')).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent('Zadatak je označen kao završen.');
    expect(screen.queryByText('Ovaj link više ne važi.')).toBeNull();
    expect(screen.getByText('Soba 2')).toBeInTheDocument();
    expect(navigation.go).not.toHaveBeenCalled();
  });

  it('a 404 on "done" and a failed refresh says to try again, not that the link is dead', async () => {
    let list = 0;
    mockFetch({
      [`GET ${PATH}`]: () => (list++ === 0 ? { body: TASKS } : apiError(500, 'unknown', '')),
      [`POST ${PATH}/tasks/t1/done`]: apiError(404, 'not_found'),
    });
    render(<CleanerTasksPage token={TOKEN} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Proverite vezu i pokušajte ponovo.');
    expect(screen.queryByText('Ovaj link više ne važi.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Završeno: Soba 1' })).toBeEnabled();
  });

  it('a 404 on "done" and a 404 on the list means the link is dead', async () => {
    let list = 0;
    mockFetch({
      [`GET ${PATH}`]: () => (list++ === 0 ? { body: TASKS } : apiError(404, 'not_found')),
      [`POST ${PATH}/tasks/t1/done`]: apiError(404, 'not_found'),
    });
    render(<CleanerTasksPage token={TOKEN} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Završeno: Soba 1' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ovaj link više ne važi.');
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
