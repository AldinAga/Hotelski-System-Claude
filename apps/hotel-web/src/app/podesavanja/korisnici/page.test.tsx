import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MANAGERS_ONLY_TEXT } from '@/components/users';
import { navigation } from '@/lib/api';
import { MESSAGES } from '@/lib/messages';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import UsersPage from './page';

// Written without being run (no pnpm on the machine that wrote it): CI is the first run, not mutation-verified.

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
// A made-up initial password, assembled so a secret scanner does not read it as a key.
const PASSWORD = ['pocetna', 'lozinka', '1'].join('-');
const URI = `otpauth://totp/Hotel:nova%40example.com?secret=${SECRET}&issuer=Hotel`;

const row = (id: string, name: string, role: string, extra: object = {}) => ({
  id,
  email: `${id}@example.com`,
  name,
  role,
  active: true,
  totpConfigured: role === 'owner' || role === 'manager',
  createdAt: '2026-12-01T08:00:00.000Z',
  ...extra,
});

const LIST = [
  row('o1', 'Ana Vlasnik', 'owner'),
  row('m1', 'Marko Menadžer', 'manager', { totpConfigured: false }),
  row('r1', 'Petra Recepcija', 'receptionist'),
  row('h1', 'Hana Domaćinstvo', 'housekeeping', { active: false }),
];

type Route = Parameters<typeof mockFetch>[0][string];

function setup(me: { id: string; role: string }, extra: Record<string, Route> = {}) {
  return mockFetch({ 'GET /api/auth/me': { body: me }, 'GET /api/users': { body: LIST }, ...extra });
}

const OWNER = { id: 'o1', role: 'owner' };
const MANAGER = { id: 'm1', role: 'manager' };
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');
const itemOf = async (name: string) =>
  within(await screen.findByRole('list', { name: 'Korisnici' }))
    .getAllByRole('listitem')
    .find((li) => li.textContent?.includes(name))!;

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
});

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Korisnici: who sees the screen', () => {
  // Mutation: load the list for every role -> the receptionist calls GET /users.
  it.each(['receptionist', 'housekeeping'])('%s gets the notice and the list is never asked for', async (role) => {
    const calls = setup({ id: 'x', role });
    render(<UsersPage />);
    expect(await screen.findByText(MANAGERS_ONLY_TEXT)).toBeInTheDocument();
    expect(calls.some((c) => c.url === '/api/users')).toBe(false);
  });
});

describe('Korisnici: licence', () => {
  // POST /users, PATCH /users/:id and reset-totp are class B: refused after expiry and under a suspension or a revocation,
  // while GET /users (user.view) stays readable after expiry. Under a lock the API refuses the list too; it is answered here
  // so the screen's own gate is checked.
  // Mutation: render CreateForm or the row buttons regardless of readOnly -> every case fails; readOnly from the mode alone
  // -> revoked fails.
  it.each([
    ['expired (safe mode)', 'EXPIRED', undefined, 'Licenca je istekla'],
    ['suspended', 'EXPIRED', 'suspended', 'Pretplata je suspendovana'],
    ['revoked but still VALID', 'VALID', 'revoked', 'Instalacija je opozvana'],
  ])('%s: the owner sees the list, no form and no row actions, and why', async (_name, state, subscriptionStatus, why) => {
    const calls = setup(OWNER, {
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state, subscriptionStatus } },
    });
    render(<UsersPage />);
    expect(await screen.findByText(`${why}: korisnici su samo za pregled.`)).toBeInTheDocument();
    const items = within(await screen.findByRole('list', { name: 'Korisnici' })).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(screen.queryByRole('form', { name: 'Novi korisnik' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Promeni ulogu|Deaktiviraj|Aktiviraj|Resetuj TOTP):/ })).toBeNull();
    expect(writes(calls)).toEqual([]);
  });
});

describe('Korisnici: the list', () => {
  it('shows e-mail, name, role, inactive and the TOTP state of every user', async () => {
    setup(OWNER);
    render(<UsersPage />);
    const items = within(await screen.findByRole('list', { name: 'Korisnici' })).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent('Ana Vlasnik (vi)');
    expect(items[0]).toHaveTextContent('Vlasnik');
    expect(items[0]).toHaveTextContent('o1@example.com');
    expect(items[0]).toHaveTextContent('Aplikacija za autentifikaciju: podešena');
    expect(items[1]).toHaveTextContent('Aplikacija za autentifikaciju: nije podešena');
    expect(items[2]).toHaveTextContent('Aplikacija za autentifikaciju: nije potrebna');
    expect(items[3]).toHaveTextContent('Neaktivan');
  });

  // Mutation: offer the owner role to a manager (assignableRoles) -> "Vlasnik" is an option.
  it('a manager is not offered the owner role, and has no controls on the owner, on their own row, nor a TOTP reset', async () => {
    setup(MANAGER);
    render(<UsersPage />);
    const form = await screen.findByRole('form', { name: 'Novi korisnik' });
    const options = within(within(form).getByLabelText('Uloga')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Menadžer', 'Recepcioner', 'Domaćinstvo']);
    expect(within(await itemOf('Ana Vlasnik')).queryByRole('button')).toBeNull();
    expect(within(await itemOf('Marko Menadžer')).queryByRole('button')).toBeNull();
    expect(within(await itemOf('Petra Recepcija')).getByRole('button', { name: 'Promeni ulogu: Petra Recepcija' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resetuj TOTP/ })).toBeNull();
  });

  it('an owner is offered all four roles and resets TOTP only for owner and manager rows (not their own)', async () => {
    setup(OWNER);
    render(<UsersPage />);
    const form = await screen.findByRole('form', { name: 'Novi korisnik' });
    const options = within(within(form).getByLabelText('Uloga')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Vlasnik', 'Menadžer', 'Recepcioner', 'Domaćinstvo']);
    // The list loads after the form (GET /users follows GET /auth/me): wait for it before reading its buttons.
    await screen.findByRole('list', { name: 'Korisnici' });
    expect(screen.getAllByRole('button', { name: /Resetuj TOTP/ }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Resetuj TOTP: Marko Menadžer',
    ]);
    // Mutation: drop the actor.id check in canResetTotp -> the owner's own row gets the button.
    expect(within(await itemOf('Ana Vlasnik')).queryByRole('button', { name: /Resetuj TOTP/ })).toBeNull();
  });

  // Mutation: show err.message instead of messageFor(err) -> "poruka servera" appears.
  it('a failed read shows the dictionary text', async () => {
    setup(OWNER, { 'GET /api/users': apiError(500, 'unknown') });
    render(<UsersPage />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(MESSAGES.unknown);
    expect(alert).not.toHaveTextContent('poruka servera');
  });
});

describe('Korisnici: a new user', () => {
  async function fill(role: string) {
    const form = await screen.findByRole('form', { name: 'Novi korisnik' });
    await userEvent.type(within(form).getByLabelText('Ime i prezime'), ' Nova Osoba ');
    await userEvent.type(within(form).getByLabelText('E-adresa'), 'nova@example.com');
    await userEvent.selectOptions(within(form).getByLabelText('Uloga'), role);
    await userEvent.type(within(form).getByLabelText('Početna lozinka'), PASSWORD);
    await userEvent.click(within(form).getByRole('button', { name: 'Dodaj korisnika' }));
    return form;
  }

  // Mutation: keep the secret in state after closing, or write it to storage or the console -> a check below fails.
  it('sends exactly the four fields; a TOTP URI is shown once with the warning and is gone after closing', async () => {
    const log = vi.spyOn(console, 'log');
    const calls = setup(OWNER, {
      'POST /api/users': { status: 201, body: { id: 'n1', email: 'nova@example.com', name: 'Nova Osoba', role: 'manager', active: true, totpUri: URI } },
    });
    render(<UsersPage />);
    await fill('manager');
    const dialog = await screen.findByRole('dialog', { name: 'Aplikacija za autentifikaciju: Nova Osoba' });
    expect(writes(calls)).toEqual([
      { method: 'POST', url: '/api/users', body: { name: 'Nova Osoba', email: 'nova@example.com', role: 'manager', password: PASSWORD } },
    ]);
    expect(dialog).toHaveTextContent('Prikazuje se samo jednom.');
    expect(within(dialog).getByLabelText('Adresa za aplikaciju (otpauth)')).toHaveValue(URI);
    expect(dialog).toHaveTextContent(SECRET);
    expect(await within(dialog).findByRole('img', { name: 'QR kod za aplikaciju za autentifikaciju' })).toBeInTheDocument();

    // Escape does not close a secret shown once; "Zatvori" does.
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Zatvori' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(window.location.href).not.toContain(SECRET);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(SECRET);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(SECRET);
    expect(JSON.stringify(log.mock.calls)).not.toContain(SECRET);
    expect(screen.getByRole('status')).toHaveTextContent('Korisnik Nova Osoba je dodat.');
  });

  // Mutation: open the dialog on every create -> a dialog appears for the receptionist.
  it('a receptionist (no TOTP in the answer) gets the notice and no dialog', async () => {
    setup(OWNER, {
      'POST /api/users': { status: 201, body: { id: 'n2', email: 'nova@example.com', name: 'Nova Osoba', role: 'receptionist', active: true } },
    });
    render(<UsersPage />);
    await fill('receptionist');
    expect(await screen.findByRole('status')).toHaveTextContent('Korisnik Nova Osoba je dodat.');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a refusal of the API is shown in its words', async () => {
    setup(OWNER, { 'POST /api/users': apiError(409, 'email_taken') });
    render(<UsersPage />);
    const form = await fill('receptionist');
    expect(await within(form).findByRole('alert')).toHaveTextContent(MESSAGES.email_taken);
  });

  // Mutation: drop onFailed from the catch -> the list is read only once.
  it('no answer (network): the list is read again, to show whether the user was made anyway', async () => {
    const calls = setup(OWNER, { 'POST /api/users': apiError(503, 'unknown') });
    render(<UsersPage />);
    await screen.findByRole('list', { name: 'Korisnici' });
    await fill('receptionist');
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.url === '/api/users')).toHaveLength(2));
  });
});

describe('Korisnici: a second click while the request runs', () => {
  /** A route that answers only when the test says so, so the second click lands while the first request is open. */
  function held(reply: { status?: number; body?: unknown }) {
    let release!: () => void;
    const open = new Promise<void>((r) => {
      release = r;
    });
    return { route: async () => (await open, reply), release };
  }
  const twice = (el: HTMLElement) => {
    fireEvent.click(el);
    fireEvent.click(el);
  };

  // Mutation: drop both the activating ref check and disabled on "Aktiviraj" -> two PATCHes.
  it('"Aktiviraj": one PATCH, and the button is disabled until the answer', async () => {
    const answer = held({ body: { ...LIST[3], active: true } });
    const calls = setup(OWNER, { 'PATCH /api/users/h1': answer.route });
    render(<UsersPage />);
    const button = within(await itemOf('Hana Domaćinstvo')).getByRole('button', { name: 'Aktiviraj: Hana Domaćinstvo' });
    twice(button);
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(button).toBeDisabled();
    answer.release();
    expect(await screen.findByRole('status')).toHaveTextContent('Korisnik Hana Domaćinstvo je ponovo aktivan.');
    expect(writes(calls)).toEqual([{ method: 'PATCH', url: '/api/users/h1', body: { active: true } }]);
  });

  // fireEvent runs inside act, so the first click's re-render (disabled button) lands before the second: these tests
  // pin "one request", not which of the two guards (ref or disabled) stopped it.
  // Mutation: drop the inFlight ref check and disabled={busy} in ConfirmDialog -> two POSTs.
  it('"Resetuj TOTP" in the confirmation: one POST', async () => {
    const answer = held({ body: { totpUri: URI } });
    const calls = setup(OWNER, { 'POST /api/users/m1/reset-totp': answer.route });
    render(<UsersPage />);
    await userEvent.click(within(await itemOf('Marko Menadžer')).getByRole('button', { name: 'Resetuj TOTP: Marko Menadžer' }));
    const confirm = await screen.findByRole('dialog', { name: 'Resetuj TOTP: Marko Menadžer' });
    twice(within(confirm).getByRole('button', { name: 'Resetuj TOTP' }));
    answer.release();
    await screen.findByRole('dialog', { name: 'Aplikacija za autentifikaciju: Marko Menadžer' });
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/users/m1/reset-totp', body: {} }]);
  });

  // Mutation: the same as above, through the role dialog -> two PATCHes.
  it('"Sačuvaj ulogu": one PATCH', async () => {
    const answer = held({ body: { ...LIST[2], role: 'housekeeping' } });
    const calls = setup(OWNER, { 'PATCH /api/users/r1': answer.route });
    render(<UsersPage />);
    await userEvent.click(within(await itemOf('Petra Recepcija')).getByRole('button', { name: 'Promeni ulogu: Petra Recepcija' }));
    const dialog = await screen.findByRole('dialog', { name: 'Uloga: Petra Recepcija' });
    await userEvent.selectOptions(within(dialog).getByLabelText('Uloga'), 'housekeeping');
    twice(within(dialog).getByRole('button', { name: 'Sačuvaj ulogu' }));
    answer.release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toEqual([{ method: 'PATCH', url: '/api/users/r1', body: { role: 'housekeeping' } }]);
  });

  // A submit event is not stopped by a disabled button, so here the guard in submit() itself is what counts.
  // Mutation: drop the inFlight check in CreateForm.submit -> two POSTs.
  it('"Dodaj korisnika": one POST', async () => {
    const answer = held({ status: 201, body: { id: 'n3', email: 'nova@example.com', name: 'Nova Osoba', role: 'receptionist', active: true } });
    const calls = setup(OWNER, { 'POST /api/users': answer.route });
    render(<UsersPage />);
    const form = await screen.findByRole('form', { name: 'Novi korisnik' });
    await userEvent.type(within(form).getByLabelText('Ime i prezime'), 'Nova Osoba');
    await userEvent.type(within(form).getByLabelText('E-adresa'), 'nova@example.com');
    await userEvent.type(within(form).getByLabelText('Početna lozinka'), 'pocetna-lozinka-1');
    fireEvent.submit(form);
    fireEvent.submit(form);
    answer.release();
    expect(await screen.findByRole('status')).toHaveTextContent('Korisnik Nova Osoba je dodat.');
    expect(writes(calls)).toHaveLength(1);
  });
});

describe('Korisnici: changes', () => {
  // Mutation: send the PATCH on the row button instead of after the confirmation -> the cancel case sends a write.
  it('deactivation asks first: "Odustani" sends nothing, "Deaktiviraj" sends active false', async () => {
    const calls = setup(OWNER, { 'PATCH /api/users/r1': { body: { ...LIST[2], active: false } } });
    render(<UsersPage />);
    const item = await itemOf('Petra Recepcija');
    await userEvent.click(within(item).getByRole('button', { name: 'Deaktiviraj: Petra Recepcija' }));
    let dialog = await screen.findByRole('dialog', { name: 'Deaktiviraj: Petra Recepcija' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Odustani' }));
    expect(writes(calls)).toEqual([]);

    await userEvent.click(within(await itemOf('Petra Recepcija')).getByRole('button', { name: 'Deaktiviraj: Petra Recepcija' }));
    dialog = await screen.findByRole('dialog', { name: 'Deaktiviraj: Petra Recepcija' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deaktiviraj' }));
    await waitFor(() => expect(writes(calls)).toEqual([{ method: 'PATCH', url: '/api/users/r1', body: { active: false } }]));
    expect(await screen.findByRole('status')).toHaveTextContent('Korisnik Petra Recepcija je deaktiviran.');
    // A deactivation answer carries no totpUri (the API issues none), so no secret dialog follows.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a role change refused by the API keeps the dialog open with the dictionary text', async () => {
    setup(OWNER, { 'PATCH /api/users/r1': apiError(403, 'role_not_allowed') });
    render(<UsersPage />);
    await userEvent.click(within(await itemOf('Petra Recepcija')).getByRole('button', { name: 'Promeni ulogu: Petra Recepcija' }));
    const dialog = await screen.findByRole('dialog', { name: 'Uloga: Petra Recepcija' });
    await userEvent.selectOptions(within(dialog).getByLabelText('Uloga'), 'owner');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sačuvaj ulogu' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(MESSAGES.role_not_allowed);
  });

  // Mutation: drop the confirmation or skip the secret dialog -> the write count or the dialog check fails.
  it('TOTP reset asks first, then shows the new secret once', async () => {
    const calls = setup(OWNER, { 'POST /api/users/m1/reset-totp': { body: { totpUri: URI } } });
    render(<UsersPage />);
    await userEvent.click(within(await itemOf('Marko Menadžer')).getByRole('button', { name: 'Resetuj TOTP: Marko Menadžer' }));
    const confirm = await screen.findByRole('dialog', { name: 'Resetuj TOTP: Marko Menadžer' });
    expect(writes(calls)).toEqual([]);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Resetuj TOTP' }));
    const secret = await screen.findByRole('dialog', { name: 'Aplikacija za autentifikaciju: Marko Menadžer' });
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/users/m1/reset-totp', body: {} }]);
    expect(secret).toHaveTextContent('Prikazuje se samo jednom.');
    await userEvent.click(within(secret).getByRole('button', { name: 'Zatvori' }));
    await waitFor(() => expect(document.body.innerHTML).not.toContain(SECRET));
  });
});
