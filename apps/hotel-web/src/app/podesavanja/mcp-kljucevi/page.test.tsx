import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { WRITE_CLOSED, WRITE_OPEN } from '@/lib/mcp-keys';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import SettingsLayout from '../layout';
import McpKeysPage from './page';

const NOW = new Date('2026-12-08T12:00:00Z');
const KEY = `mk_AbCdEfGh${'q'.repeat(35)}`; // mk_ and 43 characters, as the API makes them
// What a broken API (or a careless spread) could put in a list row; neither may reach the page.
const LEAKED_KEY = `mk_Zx81Qw7a${'L'.repeat(35)}`;
const LEAKED_HASH = 'a3f1'.repeat(16);

const ROW = {
  id: 'k1',
  name: 'Asistent za cene',
  keyPrefix: 'Zx81Qw7a',
  scope: 'write',
  userId: 'u1',
  expiresAt: '2027-03-08T12:00:00.000Z',
  revokedAt: null,
  lastUsedAt: '2026-12-08T10:05:00.000Z',
  createdAt: '2026-12-01T08:00:00.000Z',
};

const LIST = [
  { ...ROW, key: LEAKED_KEY, keyHash: LEAKED_HASH },
  { ...ROW, id: 'k2', name: 'Stari izveštaji', keyPrefix: 'Old00000', scope: 'read', expiresAt: '2026-12-01T00:00:00.000Z', lastUsedAt: null },
  { ...ROW, id: 'k3', name: 'Stari asistent', keyPrefix: 'Rev11111', scope: 'read', revokedAt: '2026-12-02T09:00:00.000Z' },
];

const CREATED = { ...ROW, id: 'k9', name: 'Asistent za sobe', keyPrefix: 'AbCdEfGh', expiresAt: '2027-01-07T12:00:00.000Z', lastUsedAt: null, key: KEY };

type Route = Parameters<typeof mockFetch>[0][string];

function setup(role = 'owner', extra: Record<string, Route> = {}) {
  return mockFetch({
    'GET /api/auth/me': { body: { role } },
    'GET /api/mcp-keys': { body: LIST },
    ...extra,
  });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');
const listReads = (calls: Call[]) => calls.filter((c) => c.method === 'GET' && c.url === '/api/mcp-keys');

async function fillAndSubmit({ name = '  Asistent za sobe ', scope = 'Pisanje', days = '30' } = {}) {
  const form = await screen.findByRole('form', { name: 'Novi ključ' });
  await userEvent.type(within(form).getByLabelText('Naziv'), name);
  await userEvent.click(within(form).getByRole('radio', { name: scope }));
  const daysField = within(form).getByLabelText('Rok važenja (dana)');
  await userEvent.clear(daysField);
  if (days) await userEvent.type(daysField, days);
  await userEvent.click(within(form).getByRole('button', { name: 'Napravi ključ' }));
  return form;
}

const setClipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
  window.sessionStorage.clear();
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('MCP ključevi: the list', () => {
  // Mutation: render the whole row (e.g. JSON of k) or drop a column -> the leaked key, hash or a column check fails.
  it('shows name, scope, mk_ prefix, expiry, last use and status, and never a key or a hash', async () => {
    setup();
    render(<McpKeysPage />);
    const list = await screen.findByRole('list', { name: 'MCP ključevi' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);

    expect(items[0]).toHaveTextContent('Asistent za cene');
    expect(items[0]).toHaveTextContent('Aktivan');
    expect(items[0]).toHaveTextContent('Opseg: Pisanje');
    expect(items[0]).toHaveTextContent('Prefiks: mk_Zx81Qw7a…');
    expect(items[0]).toHaveTextContent('Važi do: 8.3.2027');
    expect(items[0]).toHaveTextContent('Poslednja upotreba: 8.12.2026 11:05');

    expect(items[1]).toHaveTextContent('Stari izveštaji');
    expect(items[1]).toHaveTextContent('Istekao');
    expect(items[1]).toHaveTextContent('Opseg: Čitanje');
    expect(items[1]).toHaveTextContent('Poslednja upotreba: nije korišćen');

    expect(items[2]).toHaveTextContent('Stari asistent');
    expect(items[2]).toHaveTextContent('Opozvan');
    expect(items[2]).not.toHaveTextContent('Aktivan');

    expect(document.body.textContent).not.toContain(LEAKED_KEY);
    expect(document.body.textContent).not.toContain(LEAKED_HASH);
    expect(document.body.innerHTML).not.toContain(LEAKED_HASH);
  });

  // Mutation: offer "Opozovi" on every row, or compute the status without revokedAt -> this fails.
  it('only an active key has "Opozovi"; expired and revoked keys have none', async () => {
    setup();
    render(<McpKeysPage />);
    const items = within(await screen.findByRole('list', { name: 'MCP ključevi' })).getAllByRole('listitem');
    expect(within(items[0]).getByRole('button', { name: 'Opozovi ključ Asistent za cene' })).toHaveTextContent('Opozovi');
    expect(within(items[1]).queryByRole('button')).toBeNull();
    expect(within(items[2]).queryByRole('button')).toBeNull();
  });

  it('a key is expired from the moment of its expiry (the API wants expires_at later than now)', async () => {
    setup('owner', { 'GET /api/mcp-keys': { body: [{ ...ROW, expiresAt: NOW.toISOString() }] } });
    render(<McpKeysPage />);
    const item = within(await screen.findByRole('list', { name: 'MCP ključevi' })).getByRole('listitem');
    expect(item).toHaveTextContent('Istekao');
    expect(within(item).queryByRole('button')).toBeNull();
  });

  it('an empty list says so', async () => {
    setup('owner', { 'GET /api/mcp-keys': { body: [] } });
    render(<McpKeysPage />);
    expect(await screen.findByText('Još nema ključeva.')).toBeInTheDocument();
  });

  // Mutation: show err.message instead of messageFor(err) -> "poruka servera" appears and this fails.
  it('a failed read shows the dictionary text, not the server message', async () => {
    setup('owner', { 'GET /api/mcp-keys': apiError(500, 'unknown') });
    render(<McpKeysPage />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Došlo je do greške. Pokušajte ponovo.');
    expect(alert).not.toHaveTextContent('poruka servera');
  });
});

describe('MCP ključevi: a new key', () => {
  // Mutation: send the defaults instead of the form values, or keep the untrimmed name -> the body check fails.
  it('sends exactly the name, the scope and the days, then shows the key once with the warning and the instruction', async () => {
    const calls = setup('owner', { 'POST /api/mcp-keys': { status: 201, body: CREATED } });
    render(<McpKeysPage />);
    await fillAndSubmit();
    const dialog = await screen.findByRole('dialog', { name: 'Novi MCP ključ: Asistent za sobe' });
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/mcp-keys', body: { name: 'Asistent za sobe', scope: 'write', expiresInDays: 30 } }]);
    const field = within(dialog).getByLabelText('MCP ključ');
    expect(field).toHaveValue(KEY);
    expect(field).toHaveAttribute('readonly');
    expect(dialog).toHaveTextContent('Ključ se prikazuje samo sada.');
    expect(dialog).toHaveTextContent('Ključ predajte administratoru sistema bezbednim putem (ne e-poštom i ne u četu).');
    // The list is read again, so the new key is in it.
    await waitFor(() => expect(listReads(calls)).toHaveLength(2));
  });

  it('the scope "Čitanje" and 90 days are what a form left alone sends', async () => {
    const calls = setup('owner', { 'POST /api/mcp-keys': { status: 201, body: { ...CREATED, scope: 'read' } } });
    render(<McpKeysPage />);
    const form = await screen.findByRole('form', { name: 'Novi ključ' });
    await userEvent.type(within(form).getByLabelText('Naziv'), 'Izveštaji');
    await userEvent.click(within(form).getByRole('button', { name: 'Napravi ključ' }));
    await screen.findByRole('dialog');
    expect(writes(calls)).toEqual([{ method: 'POST', url: '/api/mcp-keys', body: { name: 'Izveštaji', scope: 'read', expiresInDays: 90 } }]);
  });

  // Mutation: keep the created key in page state (or in storage) after "Zatvori" -> the DOM or storage check fails.
  it('after "Zatvori" the key is gone from the page, storage, cookies and the address', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    setup('owner', { 'POST /api/mcp-keys': { status: 201, body: CREATED } });
    render(<McpKeysPage />);
    await fillAndSubmit();
    const dialog = await screen.findByRole('dialog', { name: 'Novi MCP ključ: Asistent za sobe' });
    expect(within(dialog).getByLabelText('MCP ključ')).toHaveValue(KEY);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Zatvori' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByDisplayValue(KEY)).toBeNull();
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(setItem).not.toHaveBeenCalled();
    for (const store of [window.localStorage, window.sessionStorage]) {
      expect(store.length).toBe(0);
      expect(JSON.stringify({ ...store })).not.toContain(KEY);
    }
    expect(document.cookie).not.toContain(KEY);
    expect(window.location.href).not.toContain(KEY);
  });

  it('"Kopiraj" copies the key; until then Escape does not close the dialog', async () => {
    setup('owner', { 'POST /api/mcp-keys': { status: 201, body: CREATED } });
    render(<McpKeysPage />);
    await fillAndSubmit();
    const dialog = await screen.findByRole('dialog', { name: 'Novi MCP ključ: Asistent za sobe' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // fireEvent, not userEvent: user-event installs its own clipboard stub over navigator.clipboard.
    const writeText = vi.fn(async () => undefined);
    setClipboard({ writeText });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Kopiraj' }));
    expect(await within(dialog).findByText('Ključ je kopiran.')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(KEY);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  // Mutation: console.log(made) (or log the key on a failed copy) -> this fails.
  it('no console call ever receives the key', async () => {
    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'debug'),
    ];
    for (const spy of spies) spy.mockImplementation(() => undefined);
    setup('owner', { 'POST /api/mcp-keys': { status: 201, body: CREATED } });
    render(<McpKeysPage />);
    await fillAndSubmit();
    const dialog = await screen.findByRole('dialog', { name: 'Novi MCP ključ: Asistent za sobe' });
    setClipboard({ writeText: vi.fn(async () => Promise.reject(new Error('denied'))) });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Kopiraj' }));
    await within(dialog).findByText(/Kopiranje nije uspelo/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Zatvori' }));

    const text = (args: unknown[]) =>
      args
        .map((a) => {
          try {
            return typeof a === 'string' ? a : JSON.stringify(a);
          } catch {
            return String(a);
          }
        })
        .join(' ');
    for (const spy of spies) for (const args of spy.mock.calls) expect(text(args)).not.toContain(KEY);
  });

  it('a name of spaces only and days out of 1..365 are refused in the form, nothing is sent', async () => {
    const calls = setup();
    render(<McpKeysPage />);
    const form = await fillAndSubmit({ name: '   ', days: '30' });
    expect(within(form).getByRole('alert')).toHaveTextContent('Upišite naziv ključa.');
    for (const days of ['0', '366', '1.5', '']) {
      await userEvent.clear(within(form).getByLabelText('Naziv'));
      await userEvent.type(within(form).getByLabelText('Naziv'), 'Ključ');
      const daysField = within(form).getByLabelText('Rok važenja (dana)');
      await userEvent.clear(daysField);
      if (days) await userEvent.type(daysField, days);
      await userEvent.click(within(form).getByRole('button', { name: 'Napravi ključ' }));
      expect([days, within(form).getByRole('alert').textContent]).toEqual([days, 'Rok važenja je ceo broj dana od 1 do 365.']);
    }
    expect(writes(calls)).toEqual([]);
  });

  // mcp_key.manage is class B, mcp_key.revoke is class S (allowed after expiry, not under a lock).
  // Mutation: leave "Napravi ključ" enabled in safe mode, drop the safe-mode note, or disable the revoke in safe mode -> this fails.
  it('in safe mode a new key is not offered, the form says why, and the list and its revoke stay', async () => {
    const calls = setup('owner', {
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'EXPIRED' } },
    });
    render(<McpKeysPage />);
    const form = await screen.findByRole('form', { name: 'Novi ključ' });
    expect(
      await within(form).findByText('Licenca je istekla: novi ključ ne može da se napravi. Postojeći ključevi i dalje mogu da se pregledaju i opozovu.'),
    ).toBeInTheDocument();
    expect(within(form).getByRole('button', { name: 'Napravi ključ' })).toBeDisabled();
    fireEvent.submit(form);
    expect(await screen.findByRole('button', { name: 'Opozovi ključ Asistent za cene' })).toBeEnabled();
    expect(writes(calls)).toEqual([]);
  });

  // Under a lock the API refuses the list too; it is answered here so the revoke button itself is checked.
  // Mutation: gate "Napravi ključ" on the mode alone -> revoked fails; leave "Opozovi" on under a lock -> both fail.
  it.each([
    ['suspended', 'EXPIRED', 'Pretplata je suspendovana'],
    ['revoked', 'VALID', 'Instalacija je opozvana'],
  ])('%s: neither a new key nor a revoke is offered, and the form says why', async (subscriptionStatus, state, why) => {
    const calls = setup('owner', {
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state, subscriptionStatus } },
    });
    render(<McpKeysPage />);
    const form = await screen.findByRole('form', { name: 'Novi ključ' });
    expect(await within(form).findByText(`${why}: novi ključ ne može da se napravi.`)).toBeInTheDocument();
    expect(within(form).getByRole('button', { name: 'Napravi ključ' })).toBeDisabled();
    expect(await screen.findByRole('button', { name: 'Opozovi ključ Asistent za cene' })).toBeDisabled();
    expect(writes(calls)).toEqual([]);
  });

  // Mutation: drop the onFailed reload in CreateForm -> the list is read once only and the new row never shows.
  it.each([
    ['refused (422)', apiError(422, 'validation_failed', 'x', { field: 'name' }), false],
    ['cut off (no answer)', () => Promise.reject(new TypeError('Failed to fetch')), true],
    ['a server error (500)', apiError(500, 'unknown'), true],
  ] as const)('a create that is %s reads the list again and shows the new row without its key', async (_how, reply, lost) => {
    let reads = 0;
    const calls = setup('owner', {
      // The second read has the key the lost answer made; even a row carrying a key must not show it.
      'GET /api/mcp-keys': () => ({ body: ++reads === 1 ? LIST : [{ ...CREATED, key: KEY }, ...LIST] }),
      'POST /api/mcp-keys': reply,
    });
    render(<McpKeysPage />);
    const form = await fillAndSubmit();
    const alert = await within(form).findByRole('alert');
    await waitFor(() => expect(listReads(calls)).toHaveLength(2));
    const list = screen.getByRole('list', { name: 'MCP ključevi' });
    expect(await within(list).findByText('Asistent za sobe')).toBeInTheDocument();
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.innerHTML).not.toContain(KEY);
    const lostText = 'Ako se novi ključ pojavio u listi, opozovite ga i napravite novi: pun ključ ne može ponovo da se prikaže.';
    if (lost) expect(alert).toHaveTextContent(lostText);
    else expect(alert).not.toHaveTextContent(lostText);
  });

  it('another refusal of a new key shows its dictionary text in the form', async () => {
    setup('owner', { 'POST /api/mcp-keys': apiError(422, 'validation_failed', 'x', { field: 'expiresInDays' }) });
    render(<McpKeysPage />);
    const form = await fillAndSubmit();
    expect(await within(form).findByRole('alert')).toHaveTextContent('Proverite polje „Rok važenja“.');
  });
});

describe('MCP ključevi: revoke', () => {
  // Mutation: send DELETE on the row button (no confirmation) -> writes is not empty while the dialog is open.
  it('asks first with the name and that it cannot be undone, deletes only after the confirmation, then reads the list again', async () => {
    const calls = setup('owner', { 'DELETE /api/mcp-keys/k1': { body: { ...ROW, revokedAt: NOW.toISOString() } } });
    render(<McpKeysPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Opozovi ključ Asistent za cene' }));
    const confirm = await screen.findByRole('dialog', { name: 'Opozovi ključ: Asistent za cene' });
    expect(confirm).toHaveTextContent('Ključ „Asistent za cene“ odmah prestaje da radi');
    expect(confirm).toHaveTextContent('Opoziv se ne može poništiti');
    expect(writes(calls)).toEqual([]);

    await userEvent.click(within(confirm).getByRole('button', { name: 'Opozovi ključ' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toEqual([{ method: 'DELETE', url: '/api/mcp-keys/k1', body: undefined }]);
    expect(listReads(calls)).toHaveLength(2);
    expect(screen.getByRole('status')).toHaveTextContent('Ključ Asistent za cene je opozvan.');
  });

  it('"Odustani" sends nothing', async () => {
    const calls = setup();
    render(<McpKeysPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Opozovi ključ Asistent za cene' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Odustani' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes(calls)).toEqual([]);
  });

  // Mutation: remove mcp_key_not_found from MESSAGES (or close the dialog on failure) -> this fails.
  it('a refused revoke stays in the dialog with the dictionary text', async () => {
    setup('owner', { 'DELETE /api/mcp-keys/k1': apiError(404, 'mcp_key_not_found') });
    render(<McpKeysPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Opozovi ključ Asistent za cene' }));
    const confirm = await screen.findByRole('dialog');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Opozovi ključ' }));
    const alert = await within(confirm).findByRole('alert');
    expect(alert).toHaveTextContent('MCP ključ ne postoji. Osvežite stranicu.');
    expect(alert).not.toHaveTextContent('poruka servera');
  });
});

describe('MCP ključevi: the scope texts', () => {
  // The oracle is docs/contracts/mcp-keys.md ("Talas 1", "Talas 2", "Dodela sobe", "Polja zatvorena ključu"), written out here, not
  // imported: changing the lists in the code without the contract fails this test.
  // Mutation: drop or add an item in WRITE_OPEN or WRITE_CLOSED, or render the write option without them -> this fails.
  it('the write scope lists exactly the wave 1, wave 2 and room assignment changes and the closed actions', async () => {
    expect(WRITE_OPEN).toEqual([
      'tipove soba i jedinice, uključujući isključivanje sobe i tipa sobe',
      'čistoću sobe',
      'cenovnike i dnevne cene, uključujući isključivanje cenovnika, bez promene pansiona',
      'pravljenje i otkazivanje rezervacije, bez firme i garancije, a rezervaciju sa uplatom ne otkazuje; gost tada dobija e-poruku sa potvrdom ili otkazom',
      'dodelu sobe rezervaciji pre prijave gosta (soba istog tipa, cena ostaje ista), bez premeštanja gosta koji je u kući',
      'osnovne podatke gosta, bez e-adrese',
      'sadržaj sajta (stranice i blokovi), bez objave',
      'zadatke čišćenja i kvarove (pravljenje, dodela čistačici, završetak, status)',
      'blokade jedinica (pravljenje, bez brisanja)',
      'zahteve za rezervaciju (potvrda samo uz plaćanje u objektu, ponuda druge opcije, odbijanje; gost dobija e-poruku)',
      'firme (pravljenje, izmena i deaktivacija), bez faktura, SEF podešavanja i rokova plaćanja',
      'razrešavanje iCal sukoba, pretvaranje iCal blokade u rezervaciju i osvežavanje kanala',
    ]);
    expect(WRITE_CLOSED).toEqual(['naplate', 'uplate', 'povraćaje', 'zatvaranje dana', 'korisnike', 'licencu', 'podešavanja', 'fiskalizaciju']);

    setup();
    render(<McpKeysPage />);
    const form = await screen.findByRole('form', { name: 'Novi ključ' });
    const write = within(form).getByRole('radio', { name: 'Pisanje' });
    const description = document.getElementById(write.getAttribute('aria-describedby') ?? '');
    expect(description).not.toBeNull();
    expect(within(description!).getAllByRole('listitem').map((li) => li.textContent)).toEqual([...WRITE_OPEN]);
    expect(write).toHaveAccessibleDescription(/sme da menja samo/);    expect(write).toHaveAccessibleDescription(/Ne sme: naplate, uplate, povraćaje, zatvaranje dana, korisnike, licencu, podešavanja, fiskalizaciju\./);
  });

  // Mutation: point the read radio at the write description (or reword READ_TEXT) -> the exact description fails.
  it('the read scope only reads, except secrets, tokens and the licence', async () => {
    setup();
    render(<McpKeysPage />);
    const read = within(await screen.findByRole('form', { name: 'Novi ključ' })).getByRole('radio', { name: 'Čitanje' });
    expect(read).toHaveAccessibleDescription(
      'Ključ sme samo da čita podatke koje vidi vlasnik, osim šifara, tokena i licence. Ne može ništa da promeni.',
    );
    expect(read).toBeChecked();
  });
});

describe('MCP ključevi: owner only', () => {
  // Mutation: let SETTINGS_ROLES (owner and manager) through -> the manager case shows the form and asks for the list.
  it.each(['manager', 'receptionist', 'housekeeping'])('%s gets the refusal, no form and no request for the keys', async (role) => {
    const calls = setup(role);
    render(<McpKeysPage />);
    expect(await screen.findByText('MCP ključeve vidi i pravi samo vlasnik.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Novi ključ' })).toBeNull();
    expect(listReads(calls)).toEqual([]);
  });

  it('an owner the API refuses as forbidden_role gets the same refusal, not an error', async () => {
    setup('owner', { 'GET /api/mcp-keys': apiError(403, 'forbidden_role') });
    render(<McpKeysPage />);
    expect(await screen.findByText('MCP ključeve vidi i pravi samo vlasnik.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('while the role is unknown nothing is asked for', async () => {
    const calls = setup('owner', { 'GET /api/auth/me': apiError(500, 'unknown') });
    render(<McpKeysPage />);
    await waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    expect(screen.getByText('Učitavanje…')).toBeInTheDocument();
    expect(listReads(calls)).toEqual([]);
  });
});

describe('MCP ključevi: inside the shell', () => {
  it('has its menu link for the owner and the Back to top button of every signed-in screen', async () => {
    setup('owner', {
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'VALID' } },
      'GET /api/business-day': { body: { day: '2026-12-08', lagDays: 0 } },
    });
    render(
      <SettingsLayout>
        <McpKeysPage />
      </SettingsLayout>,
    );
    await screen.findByRole('list', { name: 'MCP ključevi' });
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toHaveClass('back-to-top--app');
    expect(await screen.findByRole('link', { name: 'MCP ključevi' })).toHaveAttribute('href', '/podesavanja/mcp-kljucevi');
  });
});
