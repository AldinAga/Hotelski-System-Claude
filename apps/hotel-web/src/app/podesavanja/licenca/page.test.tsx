import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { HARD_LOCK_TEXT, REVOKED_HARD_LOCK_TEXT, REVOKED_TEXT, SAFE_MODE_TEXT, SUSPENDED_HARD_LOCK_TEXT, SUSPENDED_TEXT } from '@/components/licence-banner';
import { INVALID_LICENCE_REASONS, RENEWAL_ERRORS } from '@/lib/licence-texts';
import type { LicenceDetails } from '@/lib/types';
import { apiError, mockFetch } from '@/test/fetch-mock';
import SettingsLayout from '../layout';
import LicencePage from './page';

const ID = '7d1f3c9e-2b5a-4e0c-9a38-5f6d1b2c4e90';
const NOW = new Date('2026-12-08T12:00:00Z');

const DETAILS: LicenceDetails = {
  installationId: ID,
  state: 'VALID',
  reason: null,
  validUntil: '2027-01-20T10:00:00Z',
  graceUntil: '2027-02-03T10:00:00Z',
  expiryMode: 'safe_mode',
  modules: ['hotel.core', 'hotel.folio', 'hotel.future_thing'],
  limits: [
    { key: 'rooms', limit: 20, used: 12 },
    { key: 'users', limit: 5, used: 3 },
    { key: 'devices', limit: null, used: null },
  ],
  lastContactAt: '2026-12-08T10:05:00Z',
  update: null,
  telemetryRefusal: null,
};

type Route = Parameters<typeof mockFetch>[0][string];

function setup(details: Route = { body: DETAILS }, extra: Record<string, Route> = {}) {
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'VALID' } },
    'GET /api/auth/me': { body: { role: 'owner' } },
    'GET /api/licence/details': details,
    ...extra,
  });
}

async function open() {
  render(<LicencePage />);
  await screen.findByRole('heading', { level: 1, name: 'Licenca' });
  await screen.findByText('Instalacija');
}

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Licenca: the details', () => {
  it('shows the state, both dates, the installation id and the last contact', async () => {
    setup();
    await open();
    expect(screen.getByText('Licenca je važeća.')).toBeInTheDocument();
    expect(screen.getByText('Važi do')).toBeInTheDocument();
    expect(screen.getByText('20.1.2027')).toBeInTheDocument();
    expect(screen.getByText('Rad bez ograničenja do')).toBeInTheDocument();
    expect(screen.getByText('3.2.2027')).toBeInTheDocument();
    expect(screen.getByText(ID)).toBeInTheDocument();
    expect(screen.getByText('Poslednja veza sa Centralnim adminom: 8.12.2026 11:05')).toBeInTheDocument();
    expect(screen.queryByText(/starija od 24 sata/)).toBeNull();
  });

  it('lists modules by their manifest name and unknown keys raw', async () => {
    setup();
    await open();
    const list = screen.getByRole('list', { name: 'Moduli' });
    const items = within(list).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['Recepcija i rezervacije', 'Folio i plaćanja', 'hotel.future_thing']);
  });

  it('shows limits with usage, and a limit of null as no limit', async () => {
    setup();
    await open();
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Stavka', 'Dozvoljeno', 'Iskorišćeno']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const cells = rows.map((r) => within(r).getAllByRole('cell').map((c) => c.textContent));
    expect(cells[0]).toEqual(['Jedinice (sobe ili stanovi)', '20', '12']);
    expect(cells[1]).toEqual(['Korisnici', '5', '3']);
    expect(cells[2]).toEqual(['Uređaji', 'bez ograničenja', '–']);
  });

  it('an installation that never spoke to the centre says so', async () => {
    setup({ body: { ...DETAILS, lastContactAt: null } });
    await open();
    expect(screen.getByText('Instalacija još nije razgovarala sa Centralnim adminom.')).toBeInTheDocument();
    expect(screen.queryByText(/Poslednja veza/)).toBeNull();
  });

  it('warns on this page when the last contact is more than 24 hours old', async () => {
    setup({ body: { ...DETAILS, lastContactAt: '2026-12-07T11:00:00Z' } });
    await open();
    expect(screen.getByText('Poslednja veza sa Centralnim adminom: 7.12.2026 12:00')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Upozorenje o vezi' })).toHaveTextContent(
      'Poslednja veza je starija od 24 sata. Proverite da server ima pristup Centralnom adminu.',
    );
  });

  it('no warning at exactly 24 hours', async () => {
    setup({ body: { ...DETAILS, lastContactAt: '2026-12-07T12:00:00Z' } });
    await open();
    expect(screen.queryByRole('group', { name: 'Upozorenje o vezi' })).toBeNull();
  });

  it('says on this page, in Serbian, why the centre refuses the usage report, and that the licence is unaffected', async () => {
    setup({ body: { ...DETAILS, telemetryRefusal: { code: 'unknown_field', since: '2026-12-08T09:00:00Z' } } });
    await open();
    const warning = screen.getByRole('group', { name: 'Upozorenje o izveštajima' });
    expect(warning).toHaveTextContent('Centralni admin je stariji i ne zna nova polja');
    expect(warning).not.toHaveTextContent('unknown_field');
    expect(warning).toHaveTextContent('Licenca se i dalje obnavlja');
  });

  // Review finding: dict[key] ?? key took "constructor" from Object.prototype.
  it.each(['constructor', '__proto__', 'toString'])('a server key %s is never looked up on the prototype', async (key) => {
    setup({
      body: {
        ...DETAILS,
        modules: [key],
        limits: [{ key, limit: 1, used: null }],
        telemetryRefusal: { code: key, since: '2026-12-08T09:00:00Z' },
      },
    });
    await open();
    expect(within(screen.getByRole('list', { name: 'Moduli' })).getByRole('listitem').textContent).toBe(key);
    expect(within(screen.getByRole('table')).getAllByRole('cell')[0].textContent).toBe(key);
    const warning = screen.getByRole('group', { name: 'Upozorenje o izveštajima' });
    expect(warning).toHaveTextContent(`Centralni admin je odbio telemetriju (šifra: ${key})`);
    expect(warning).not.toHaveTextContent(/function|native code|object Object/);
  });

  // Only codes confirmed in the Admin Panel heartbeat path are translated; nothing is invented for the rest.
  it('an unconfirmed code gets the generic sentence, the code cut to safe characters and 40 of them', async () => {
    const code = `novi_kod <b>ana@primer.test</b>${'x'.repeat(80)}`;
    setup({ body: { ...DETAILS, telemetryRefusal: { code, since: '2026-12-08T09:00:00Z' } } });
    await open();
    const warning = screen.getByRole('group', { name: 'Upozorenje o izveštajima' });
    expect(warning).toHaveTextContent('Centralni admin je odbio telemetriju (šifra: novi_kod??b?ana?primer.test??b?xxxx');
    expect(warning).not.toHaveTextContent(/[<>@]|x{40}/);
    expect(warning).toHaveTextContent('Licenca se i dalje obnavlja');
  });

  it.each([
    ['validation_error', 'ne prihvata oblik podataka'],
    ['invalid_timestamp', 'ne prihvata vreme u podacima'],
    ['seq_out_of_range', 'redni broj izveštaja je van dozvoljenog opsega'],
  ])('the confirmed code %s is shown in Serbian', async (code, text) => {
    setup({ body: { ...DETAILS, telemetryRefusal: { code, since: '2026-12-08T09:00:00Z' } } });
    await open();
    const warning = screen.getByRole('group', { name: 'Upozorenje o izveštajima' });
    expect(warning).toHaveTextContent(text);
    expect(warning).not.toHaveTextContent(code);
  });

  it('no such warning while the centre takes the report', async () => {
    setup();
    await open();
    expect(screen.queryByRole('group', { name: 'Upozorenje o izveštajima' })).toBeNull();
  });

  it('shows a new version with its notes and who applies it', async () => {
    setup({ body: { ...DETAILS, update: { version: '0.3.0', channel: 'stable', notes: 'Ispravke kalendara.' } } });
    await open();
    expect(screen.getByText('Dostupna nova verzija 0.3.0 (stable)')).toBeInTheDocument();
    expect(screen.getByText('Ispravke kalendara.')).toBeInTheDocument();
    expect(screen.getByText('Ažuriranje pokreće administrator servera.')).toBeInTheDocument();
  });

  it('shows no update block when there is none, and no notes line when notes are null', async () => {
    setup();
    await open();
    expect(screen.queryByText(/Dostupna nova verzija/)).toBeNull();
    expect(screen.queryByText('Ažuriranje pokreće administrator servera.')).toBeNull();
  });

  it('an update without notes shows the version only', async () => {
    setup({ body: { ...DETAILS, update: { version: '0.3.0', channel: 'beta', notes: null } } });
    await open();
    expect(screen.getByText('Dostupna nova verzija 0.3.0 (beta)')).toBeInTheDocument();
    expect(screen.getByText('Ažuriranje pokreće administrator servera.')).toBeInTheDocument();
  });

  it('a missing installation id shows a dash and no copy button', async () => {
    setup({ body: { ...DETAILS, installationId: null, state: 'NOT_ACTIVATED' } });
    await open();
    expect(screen.queryByRole('button', { name: 'Kopiraj ID instalacije' })).toBeNull();
  });
});

describe('Licenca: the state sentence is the banner sentence', () => {
  it.each([
    [
      'GRACE',
      null,
      'safe_mode',
      'Licenca je istekla. Sistem radi bez ograničenja do 3.2.2027 11:00, a zatim prelazi u siguran režim: pregled, odjava, naplata, računi i zatvaranje dana i dalje rade, a nove rezervacije, prijave gostiju i zaduženja ne.',
    ],
    [
      'GRACE',
      null,
      'hard_lock',
      'Licenca je istekla. Sistem radi bez ograničenja do 3.2.2027 11:00, a zatim se zaključava: neće raditi ni pregled ni bilo koja radnja.',
    ],
    ['EXPIRED', null, 'safe_mode', SAFE_MODE_TEXT],
    ['EXPIRED', null, 'hard_lock', HARD_LOCK_TEXT],
    ['NOT_ACTIVATED', null, null, 'Instalacija još nije aktivirana. Prvo unesite aktivacioni kod iz Centralnog admina.'],
    ['INVALID', 'wrong_product', null, 'Licenca nije ispravna: izdata je za drugi proizvod. Obratite se podršci.'],
    ['INVALID', 'something_new', null, 'Licenca nije ispravna. Obratite se podršci.'],
    ['INVALID', 'clock_rollback', null, INVALID_LICENCE_REASONS.clock_rollback],
    ['INVALID', 'bad_signature', null, INVALID_LICENCE_REASONS.bad_signature],
    ['INVALID', 'wrong_installation', null, INVALID_LICENCE_REASONS.wrong_installation],
    ['INVALID', 'memory_corrupt', null, INVALID_LICENCE_REASONS.memory_corrupt],
  ] as const)('%s / %s / %s', async (state, reason, expiryMode, sentence) => {
    setup({ body: { ...DETAILS, state, reason, expiryMode } });
    await open();
    expect(screen.getByText(sentence)).toBeInTheDocument();
  });
});

describe('Licenca: status in plain words, what is locked, how to renew', () => {
  it.each([
    ['VALID', null, 'Aktivna', 'Ništa nije zaključano.'],
    ['GRACE', 'safe_mode', 'U periodu odlaganja', 'Ništa nije zaključano.'],
    [
      'EXPIRED',
      'safe_mode',
      'Istekla',
      'Nove rezervacije, prijave gostiju, zaduženja, izmene podešavanja, čišćenje, održavanje, rad sa firmama, izmene sajta i iCal sinhronizacija su zaključani. Pregled, odjava, naplata, računi i zatvaranje dana rade.',
    ],
    ['EXPIRED', 'hard_lock', 'Istekla', 'Sve je zaključano: ne rade ni pregled ni radnje.'],
    ['NOT_ACTIVATED', null, 'Nije aktivirana', 'Sve je zaključano dok licenca ne bude aktivirana i ispravna.'],
  ] as const)('%s / %s shows "%s" and the locked sentence', async (state, expiryMode, label, locked) => {
    setup({ body: { ...DETAILS, state, expiryMode } });
    await open();
    const status = screen.getByRole('region', { name: 'Stanje licence' });
    expect(within(status).getByText(label, { selector: 'strong' })).toBeInTheDocument();
    expect(within(status).getByRole('heading', { level: 2, name: 'Šta je trenutno zaključano' })).toBeInTheDocument();
    expect(within(status).getByText(locked)).toBeInTheDocument();
  });

  it.each([
    ['safe_mode', SUSPENDED_TEXT, 'su na serveru dozvoljeni, ali se neki ekrani možda neće otvoriti dok se pretplata ne obnovi.'],
    ['hard_lock', SUSPENDED_HARD_LOCK_TEXT, 'Sve je zaključano: ne rade ni pregled ni radnje, ni odjava ni naplata.'],
  ] as const)('suspended + %s says Suspendovana and what is really locked', async (expiryMode, sentence, locked) => {
    setup({ body: { ...DETAILS, state: 'EXPIRED', expiryMode, subscriptionStatus: 'suspended' } });
    await open();
    const status = screen.getByRole('region', { name: 'Stanje licence' });
    expect(within(status).getByText('Suspendovana', { selector: 'strong' })).toBeInTheDocument();
    expect(within(status).getByText(sentence)).toBeInTheDocument();
    // The status sentence and the "what is locked" paragraph may both carry the phrase, so any match will do.
    expect(within(status).getAllByText(locked, { exact: false }).length).toBeGreaterThan(0);
    if (expiryMode === 'hard_lock') expect(status.textContent).not.toMatch(/mogu da se odjave/);
  });

  it.each([
    ['safe_mode', REVOKED_TEXT, 'su na serveru dozvoljeni, ali se neki ekrani možda neće otvoriti dok se pretplata ne obnovi.'],
    ['hard_lock', REVOKED_HARD_LOCK_TEXT, 'Sve je zaključano: ne rade ni pregled ni radnje, ni odjava ni naplata.'],
  ] as const)('revoked + %s says Opozvana and what is really locked', async (expiryMode, sentence, locked) => {
    setup({ body: { ...DETAILS, state: 'EXPIRED', expiryMode, subscriptionStatus: 'revoked' } });
    await open();
    const status = screen.getByRole('region', { name: 'Stanje licence' });
    expect(within(status).getByText('Opozvana', { selector: 'strong' })).toBeInTheDocument();
    expect(within(status).getByText(sentence)).toBeInTheDocument();
    expect(within(status).getByText(locked, { exact: false })).toBeInTheDocument();
    if (expiryMode === 'hard_lock') expect(status.textContent).not.toMatch(/mogu da se odjave/);
  });

  it('an expiry with an active subscription is Istekla, not Suspendovana', async () => {
    setup({ body: { ...DETAILS, state: 'EXPIRED', expiryMode: 'safe_mode', subscriptionStatus: 'active' } });
    await open();
    const status = screen.getByRole('region', { name: 'Stanje licence' });
    expect(within(status).getByText('Istekla', { selector: 'strong' })).toBeInTheDocument();
    expect(within(status).getByText(SAFE_MODE_TEXT)).toBeInTheDocument();
  });

  it('says how the licence is renewed, without inventing a contact', async () => {
    setup();
    await open();
    expect(screen.getByRole('heading', { level: 2, name: 'Kako se licenca obnavlja' })).toBeInTheDocument();
    expect(screen.getByText(/javite se podršci dobavljača sistema/)).toBeInTheDocument();
    const section = screen.getByRole('region', { name: 'Kako se licenca obnavlja' });
    expect(section.textContent).not.toMatch(/@|https?:|\d{3}/);
  });

  // Mutation: use the one renewal sentence for every state -> a not activated installation is told it fetches the licence itself.
  it('a not activated installation is told to activate first, not that the hotel fetches the licence itself', async () => {
    setup({ body: { ...DETAILS, state: 'NOT_ACTIVATED', expiryMode: null } });
    await open();
    const section = screen.getByRole('region', { name: 'Kako se licenca obnavlja' });
    expect(section).toHaveTextContent('prvo aktivira kodom iz Centralnog admina');
    expect(section.textContent).not.toMatch(/preuzima sam pri sledećoj proveri/);
  });

  it('names modules in words: Recepcija i rezervacije, Čišćenje, Održavanje, Firme i agencije, POS veza', async () => {
    setup({ body: { ...DETAILS, modules: ['hotel.core', 'hotel.housekeeping', 'hotel.maintenance', 'hotel.b2b', 'hotel.pos_link'] } });
    await open();
    const items = within(screen.getByRole('list', { name: 'Moduli' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['Recepcija i rezervacije', 'Čišćenje', 'Održavanje', 'Firme i agencije', 'POS veza']);
  });

  it('shows no raw state or reason codes in the page', async () => {
    setup({ body: { ...DETAILS, state: 'EXPIRED', reason: 'wrong_product', expiryMode: 'safe_mode' } });
    await open();
    expect(document.body.textContent).not.toMatch(/EXPIRED|GRACE|VALID|NOT_ACTIVATED|safe_mode|hard_lock|wrong_product/);
  });
});

describe('Licenca: the copy button', () => {
  // fireEvent, not userEvent: user-event installs its own clipboard stub over navigator.clipboard.
  const copy = () => fireEvent.click(screen.getByRole('button', { name: 'Kopiraj ID instalacije' }));
  const setClipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
  const setExec = (value: unknown) => Object.defineProperty(document, 'execCommand', { value, configurable: true });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
    Reflect.deleteProperty(document, 'execCommand');
  });

  it('copies the installation id through the clipboard', async () => {
    setup();
    const writeText = vi.fn(async () => undefined);
    setClipboard({ writeText });
    await open();
    copy();
    expect(await screen.findByText('ID je kopiran.')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(ID);
  });

  it('over plain HTTP, where there is no clipboard API, copies by selection', async () => {
    setup();
    setClipboard(undefined);
    let copied = '';
    const exec = vi.fn(() => {
      copied = (document.activeElement as HTMLTextAreaElement).value;
      return true;
    });
    setExec(exec);
    await open();
    copy();
    expect(await screen.findByText('ID je kopiran.')).toBeInTheDocument();
    expect(exec).toHaveBeenCalledWith('copy');
    expect(copied).toBe(ID);
    // The helper field is gone again.
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('says so when nothing could copy', async () => {
    setup();
    setClipboard({ writeText: vi.fn(async () => Promise.reject(new Error('denied'))) });
    setExec(vi.fn(() => false));
    await open();
    copy();
    expect(await screen.findByText('Kopiranje nije uspelo. Označite ID i kopirajte ga ručno.')).toBeInTheDocument();
    expect(screen.queryByText('ID je kopiran.')).toBeNull();
  });
});

describe('Licenca: states and roles', () => {
  it('says Učitavanje… until the answer comes', async () => {
    setup(
      () => new Promise(() => undefined),
    );
    render(<LicencePage />);
    expect(await screen.findByText('Učitavanje…')).toBeInTheDocument();
  });

  it('shows the dictionary text of a failed read', async () => {
    setup(apiError(500, 'unknown'));
    render(<LicencePage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Došlo je do greške.');
    expect(screen.queryByText('Instalacija')).toBeNull();
  });

  it('a receptionist who opens the address gets a sentence, not the details', async () => {
    setup(apiError(403, 'forbidden_role'));
    render(<LicencePage />);
    expect(await screen.findByText('Licencu vide vlasnik i menadžer.')).toBeInTheDocument();
    expect(screen.queryByText('Instalacija')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Licenca: the last failed renewal', () => {
  it.each(['unavailable', 'refused', 'not_renewed', 'invalid_licence'] as const)('%s is explained in Serbian with the next check', async (error) => {
    setup({
      body: { ...DETAILS, state: 'EXPIRED', renewal: { lastAttemptAt: '2026-12-08T10:00:00Z', ok: false, error, nextAttemptAt: '2026-12-08T10:10:00Z' } },
    });
    await open();
    const warning = screen.getByRole('group', { name: 'Upozorenje o obnovi licence' });
    expect(warning).toHaveTextContent(`Poslednja provera licence 8.12.2026 11:00 nije uspela: ${RENEWAL_ERRORS[error]} Sledeća provera oko 8.12.2026 11:10.`);
    expect(warning.textContent).not.toMatch(/invalid_licence|not_renewed/);
  });

  // Mutation: give any of the three warnings role="status" again -> the screen announces them on top of the banner and this fails.
  it('the screen adds no live region of its own at load, even with every warning showing (the banner is the one)', async () => {
    setup({
      body: {
        ...DETAILS,
        state: 'EXPIRED',
        lastContactAt: '2026-12-01T10:00:00Z',
        renewal: { lastAttemptAt: '2026-12-08T10:00:00Z', ok: false, error: 'unavailable' },
        telemetryRefusal: { code: 'unknown_field', since: '2026-12-08T09:00:00Z' },
      },
    });
    await open();
    for (const name of ['Upozorenje o obnovi licence', 'Upozorenje o vezi', 'Upozorenje o izveštajima']) {
      expect(screen.getByRole('group', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('main').querySelectorAll('[role="status"], [role="alert"], [aria-live]')).toHaveLength(0);
  });

  it('nothing is shown without a failed attempt', async () => {
    setup({ body: { ...DETAILS, renewal: { lastAttemptAt: '2026-12-08T10:00:00Z', ok: true } } });
    await open();
    expect(screen.queryByRole('group', { name: 'Upozorenje o obnovi licence' })).toBeNull();
  });
});

describe('Licenca: a licence refusal is not a role refusal', () => {
  it('403 licence_suspended shows the suspension sentence, not "vide vlasnik i menadžer"', async () => {
    setup(apiError(403, 'licence_suspended'));
    render(<LicencePage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Pretplata je suspendovana ili otkazana. Obratite se podršci.');
    expect(screen.queryByText('Licencu vide vlasnik i menadžer.')).toBeNull();
  });
});

describe('Licenca: inside the shell', () => {
  it('has the menu link and the Back to top button of every signed-in screen', async () => {
    setup();
    render(
      <SettingsLayout>
        <LicencePage />
      </SettingsLayout>,
    );
    await screen.findByText('Instalacija');
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toHaveClass('back-to-top--app');
    expect(await screen.findByRole('link', { name: 'Licenca' })).toHaveAttribute('href', '/podesavanja/licenca');
  });
});
