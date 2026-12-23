import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CheckinForm } from './checkin-form';
import { PORTAL_CSS } from './portal-css';

const TOKEN = 'T'.repeat(43);

function hubAnswers(...replies: { status: number; body: unknown }[]) {
  const calls: { url: string; body: unknown }[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    const r = replies[Math.min(calls.length, replies.length) - 1];
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

const type = (label: string | RegExp, value: string, index = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[index], { target: { value } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CheckinForm', () => {
  it('sends the guests, the arrival time and the accepted rules once, with one key', async () => {
    const calls = hubAnswers({ status: 200, body: { submittedAt: '2026-12-20T10:00:00Z' } });
    render(<CheckinForm token={TOKEN} lang="en" guestCount={2} submitted={false} />);
    type('First name', 'Ana');
    type('Last name', 'Anić');
    type(/Citizenship/, 'rs');
    fireEvent.click(screen.getByRole('button', { name: 'Add a guest' }));
    expect(screen.queryByRole('button', { name: 'Add a guest' })).toBeNull(); // at most guestCount
    type('First name', 'Marko', 1);
    type('Last name', 'Anić', 1);
    type(/arrival time/, '21:30');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Send check-in' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Your check-in has been sent');
    expect(calls).toEqual([
      {
        url: `/api/hub/v1/portal/${TOKEN}/checkin`,
        body: {
          key: expect.stringMatching(/^[0-9a-f]{32}$/),
          guests: [
            { firstName: 'Ana', lastName: 'Anić', citizenship: 'RS' },
            { firstName: 'Marko', lastName: 'Anić' },
          ],
          arrivalTime: '21:30',
          rulesAccepted: true,
        },
      },
    ]);
  });

  it('without the accepted rules nothing is sent; a retry after an error keeps the key', async () => {
    const calls = hubAnswers({ status: 429, body: { code: 'rate_limited' } }, { status: 200, body: {} });
    render(<CheckinForm token={TOKEN} lang="sr" guestCount={1} submitted={false} />);
    type('Ime', 'Ana');
    type('Prezime', 'Anić');
    fireEvent.click(screen.getByRole('button', { name: 'Pošalji prijavu' }));
    expect(screen.getByRole('alert')).toHaveTextContent('prihvatite kućni red');
    expect(calls).toHaveLength(0);

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Pošalji prijavu' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Previše pokušaja');
    fireEvent.click(screen.getByRole('button', { name: 'Pošalji prijavu' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Prijava je poslata hotelu');
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toEqual(calls[0].body);
  });

  it('a check-in sent earlier (409) and a dead link (404) are told in the guest’s words', async () => {
    hubAnswers({ status: 404, body: { code: 'not_found' } });
    const { unmount } = render(<CheckinForm token={TOKEN} lang="en" guestCount={1} submitted={false} />);
    type('First name', 'Ana');
    type('Last name', 'Anić');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Send check-in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer valid');
    unmount();

    hubAnswers({ status: 409, body: { code: 'checkin_submitted' } });
    render(<CheckinForm token={TOKEN} lang="en" guestCount={1} submitted={false} />);
    type('First name', 'Ana');
    type('Last name', 'Anić');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Send check-in' }));
    expect(await screen.findByRole('status')).toHaveTextContent('already been sent');
  });

  // Mutation: delete the `module_not_licensed` branch in submit() -> the 403 falls to t.failed ("could not be sent") and this fails.
  it('a licence that expired after the page loaded (403 module_not_licensed) says it is not available, not "failed"', async () => {
    hubAnswers({ status: 403, body: { code: 'module_not_licensed' } });
    render(<CheckinForm token={TOKEN} lang="en" guestCount={1} submitted={false} />);
    type('First name', 'Ana');
    type('Last name', 'Anić');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Send check-in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not available right now');
  });

  it('a 422 names the field the hub refused, and the message takes the focus', async () => {
    hubAnswers({ status: 422, body: { code: 'validation_failed', message: 'x', details: { field: 'guests.0.citizenship' } } });
    render(<CheckinForm token={TOKEN} lang="en" guestCount={1} submitted={false} />);
    type('First name', 'Ana');
    type('Last name', 'Anić');
    type(/Citizenship/, 'xx');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Send check-in' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Please check what you entered. Guest 1: Citizenship');
    // The focus is set in an effect after the alert renders: wait for it instead of reading it in the same tick.
    // Mutation: remove the focus call in checkin-form.tsx -> this waits out the timeout and fails.
    await waitFor(() => expect(alert).toHaveFocus());
  });

  it('every field has a label (no unlabeled input)', () => {
    const { container } = render(<CheckinForm token={TOKEN} lang="sr" guestCount={3} submitted={false} />);
    for (const input of container.querySelectorAll('input')) expect(input.closest('label')).not.toBeNull();
  });

  it('the form fits 375 px: no fixed width or min-width above 375 px in the portal stylesheet', () => {
    const widths = [...PORTAL_CSS.matchAll(/(?:^|[\s;{])(?:min-)?width:\s*(\d+(?:\.\d+)?)(px|rem|em)/g)].map(([, n, unit]) =>
      unit === 'px' ? Number(n) : Number(n) * 16,
    );
    expect(widths.length).toBeGreaterThan(0);
    expect(widths.filter((w) => w > 375)).toEqual([]);
    // The one wide rule is a max-width, so the column shrinks with the screen.
    expect(PORTAL_CSS).toMatch(/\.portal-inner \{ max-width: 40rem;/);
    expect(PORTAL_CSS).toMatch(/max-width: 100%/);
  });
});
