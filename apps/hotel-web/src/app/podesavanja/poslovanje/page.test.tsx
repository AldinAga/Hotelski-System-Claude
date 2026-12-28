import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import type { BusinessSettings } from '@/lib/business';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import BusinessSettingsPage from './page';

/** The tourist tax defaults of the API (0040). */
const NO_TAX = { touristTaxMode: 'none', touristTaxAmountMinor: null, touristTaxOnReceipt: 'line' } as const;
/** An invented amount, not any municipality's rate: 150,50 RSD. */
const FAKE_TAX = 15_050;
const SETTINGS: BusinessSettings = { autoCloseTime: '03:00', noShowCharge: 'first_night', accommodationVatBp: 1000, vatRatesBp: [2000, 1000], ...NO_TAX };

type Route = Parameters<typeof mockFetch>[0][string];

function setup(extra: Record<string, Route> = {}, over: { state?: string; role?: string; settings?: BusinessSettings | Route } = {}) {
  const settings = over.settings ?? SETTINGS;
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules: ['hotel.core', 'hotel.folio'], limits: {}, state: over.state ?? 'VALID' } },
    'GET /api/auth/me': { body: { role: over.role ?? 'owner' } },
    'GET /api/settings/business': typeof settings === 'function' || 'status' in settings || 'body' in settings ? (settings as Route) : { body: settings },
    ...extra,
  });
}

const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT');
const field = (name: string) => screen.getByLabelText(name);

async function open() {
  render(<BusinessSettingsPage />);
  await screen.findByRole('form', { name: 'Podešavanja poslovanja' });
}

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Poslovanje: showing the settings', () => {
  it('fills the form from the stored settings, rates as percentages', async () => {
    setup();
    await open();
    expect(field('Vreme automatskog zatvaranja')).toHaveValue('03:00');
    expect(field('Kad gost ne dođe')).toHaveValue('first_night');
    expect(field('PDV stopa smeštaja (%)')).toHaveValue('10');
    const rates = screen.getByRole('list', { name: 'Dozvoljene stope za zaduženja (%)' });
    expect(within(rates).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['20 %×', '10 %×']);
  });

  it('empty settings: manual close, no charge, no rates', async () => {
    setup({}, { settings: { autoCloseTime: null, noShowCharge: 'none', accommodationVatBp: null, vatRatesBp: [], ...NO_TAX } });
    await open();
    expect(field('Vreme automatskog zatvaranja')).toHaveValue('');
    expect(field('Kad gost ne dođe')).toHaveValue('none');
    expect(field('PDV stopa smeštaja (%)')).toHaveValue('');
    expect(screen.getByText('Nijedna stopa nije dodata.')).toBeInTheDocument();
  });

  it('a receptionist gets a sentence instead of the form', async () => {
    setup({}, { role: 'receptionist' });
    render(<BusinessSettingsPage />);
    expect(await screen.findByText('Podešavanja poslovanja menjaju vlasnik i menadžer.')).toBeInTheDocument();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('in safe mode the form is there but every control is off', async () => {
    setup({}, { state: 'EXPIRED' });
    await open();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Sačuvaj' })).toBeDisabled());
    expect(field('Vreme automatskog zatvaranja')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Dodaj stopu' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Ukloni stopu 20 %' })).toBeDisabled();
    expect(screen.getByText('Licenca je istekla: podešavanja su samo za pregled.')).toBeInTheDocument();
  });

  // A revoked installation is still VALID (mode full), but the guard answers licence_revoked to settings.manage.
  // Mutation: locked from the mode alone (licence.mode !== 'full'): Sačuvaj stays enabled and the submit sends a PUT.
  it('revoked but still VALID: every control is off, the page says why and a submit sends nothing', async () => {
    const calls = setup({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core', 'hotel.folio'], limits: {}, state: 'VALID', subscriptionStatus: 'revoked' } },
    });
    await open();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Sačuvaj' })).toBeDisabled());
    expect(field('Vreme automatskog zatvaranja')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Dodaj stopu' })).toBeDisabled();
    expect(screen.getByText('Instalacija je opozvana: podešavanja su samo za pregled.')).toBeInTheDocument();
    fireEvent.submit(screen.getByRole('form', { name: 'Podešavanja poslovanja' }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(puts(calls)).toHaveLength(0);
  });

  it('in safe mode a submit that gets past the disabled controls still sends nothing', async () => {
    const calls = setup({}, { state: 'EXPIRED' });
    await open();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Sačuvaj' })).toBeDisabled());
    fireEvent.submit(screen.getByRole('form', { name: 'Podešavanja poslovanja' }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(puts(calls)).toHaveLength(0);
  });

  it('shows a failed read', async () => {
    setup({}, { settings: apiError(500, 'unknown') });
    render(<BusinessSettingsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Došlo je do greške. Pokušajte ponovo.');
  });
});

describe('Poslovanje: saving', () => {
  it('sends the percentages as basis points and everything else as chosen', async () => {
    const calls = setup({ 'PUT /api/settings/business': { body: { autoCloseTime: '23:59', noShowCharge: 'none', accommodationVatBp: 1050, vatRatesBp: [2000, 1000, 2025], ...NO_TAX } } });
    const user = userEvent.setup();
    await open();

    await user.clear(field('Vreme automatskog zatvaranja'));
    await user.type(field('Vreme automatskog zatvaranja'), '23:59');
    await user.selectOptions(field('Kad gost ne dođe'), 'none');
    await user.clear(field('PDV stopa smeštaja (%)'));
    await user.type(field('PDV stopa smeštaja (%)'), '10,5');
    await user.type(field('Nova stopa (%)'), '20.25');
    await user.click(screen.getByRole('button', { name: 'Dodaj stopu' }));
    expect(field('Nova stopa (%)')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));

    expect(await screen.findByText('Podešavanja su sačuvana.')).toBeInTheDocument();
    expect(puts(calls)).toEqual([
      {
        method: 'PUT',
        url: '/api/settings/business',
        body: { autoCloseTime: '23:59', noShowCharge: 'none', accommodationVatBp: 1050, vatRatesBp: [2000, 1000, 2025], ...NO_TAX },
      },
    ]);
    // The form shows what the server answered.
    expect(field('PDV stopa smeštaja (%)')).toHaveValue('10,5');
  });

  it('an empty time is sent as null (manual close), an empty VAT as null', async () => {
    const calls = setup({ 'PUT /api/settings/business': { body: { autoCloseTime: null, noShowCharge: 'first_night', accommodationVatBp: null, vatRatesBp: [2000, 1000], ...NO_TAX } } });
    const user = userEvent.setup();
    await open();
    await user.clear(field('Vreme automatskog zatvaranja'));
    await user.clear(field('PDV stopa smeštaja (%)'));
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    await screen.findByText('Podešavanja su sačuvana.');
    expect(puts(calls)[0].body).toEqual({ autoCloseTime: null, noShowCharge: 'first_night', accommodationVatBp: null, vatRatesBp: [2000, 1000], ...NO_TAX });
  });

  it('vreme 24:00 se ne šalje', async () => {
    const calls = setup();
    const user = userEvent.setup();
    await open();
    await user.clear(field('Vreme automatskog zatvaranja'));
    await user.type(field('Vreme automatskog zatvaranja'), '24:00');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));

    const input = field('Vreme automatskog zatvaranja');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveFocus();
    const message = 'Upišite vreme od 00:00 do 23:59, na primer 03:00. Za ručno zatvaranje ostavite polje prazno.';
    expect(screen.getByText(message)).toHaveAttribute('id', 'autoCloseTime-error');
    expect(input.getAttribute('aria-describedby')).toContain('autoCloseTime-error');
    expect(puts(calls)).toHaveLength(0);
  });

  it.each(['3:00', '12:60', 'abc', '03:0'])('the time %s is refused without sending', async (time) => {
    const calls = setup();
    const user = userEvent.setup();
    await open();
    await user.clear(field('Vreme automatskog zatvaranja'));
    await user.type(field('Vreme automatskog zatvaranja'), time);
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(field('Vreme automatskog zatvaranja')).toHaveAttribute('aria-invalid', 'true');
    expect(puts(calls)).toHaveLength(0);
  });

  it.each(['abc', '101', '10,555', '-5'])('the VAT rate %s is refused without sending', async (rate) => {
    const calls = setup();
    const user = userEvent.setup();
    await open();
    await user.clear(field('PDV stopa smeštaja (%)'));
    await user.type(field('PDV stopa smeštaja (%)'), rate);
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(field('PDV stopa smeštaja (%)')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Upišite stopu od 0 do 100 %, na primer 10 ili 10,5.')).toBeInTheDocument();
    expect(puts(calls)).toHaveLength(0);
  });

  it('Enter in "Nova stopa" adds the rate and does not save the form (W6)', async () => {
    const calls = setup();
    const user = userEvent.setup();
    await open();
    await user.type(field('Nova stopa (%)'), '5{Enter}');
    const rates = screen.getByRole('list', { name: 'Dozvoljene stope za zaduženja (%)' });
    expect(within(rates).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['20 %×', '10 %×', '5 %×']);
    expect(field('Nova stopa (%)')).toHaveValue('');
    expect(puts(calls)).toHaveLength(0);
    expect(screen.queryByText('Podešavanja su sačuvana.')).toBeNull();
  });

  it('Enter in "Nova stopa" with something that is not a rate says so and still saves nothing (W6)', async () => {
    const calls = setup();
    const user = userEvent.setup();
    await open();
    await user.type(field('Nova stopa (%)'), 'abc{Enter}');
    expect(screen.getByText('Upišite stopu od 0 do 100 %, na primer 20 ili 10,5.')).toBeInTheDocument();
    expect(puts(calls)).toHaveLength(0);
  });

  it('Enter in another field still saves the form (W6)', async () => {
    const calls = setup({ 'PUT /api/settings/business': { body: SETTINGS } });
    const user = userEvent.setup();
    await open();
    await user.type(field('PDV stopa smeštaja (%)'), '{Enter}');
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
  });

  it('the help for the automatic close time says it is the next calendar day, and suggests the early morning (W6)', async () => {
    setup();
    await open();
    const help = document.getElementById('autoCloseTime-help');
    expect(help).toHaveTextContent(
      'Vreme je sledećeg kalendarskog dana posle poslovnog dana: dan 12.11. se zatvara 13.11. u to vreme. Upišite rano jutro, na primer 03:00. Prazno polje znači da dan zatvarate ručno.',
    );
  });

  it('a rate typed but not added is not lost silently', async () => {
    const calls = setup();
    const user = userEvent.setup();
    await open();
    await user.type(field('Nova stopa (%)'), '5');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(screen.getByText('Dodajte stopu dugmetom „Dodaj stopu“ ili obrišite polje.')).toBeInTheDocument();
    expect(field('Nova stopa (%)')).toHaveFocus();
    expect(puts(calls)).toHaveLength(0);
  });

  it('the first field with an error takes the focus', async () => {
    setup();
    const user = userEvent.setup();
    await open();
    await user.clear(field('PDV stopa smeštaja (%)'));
    await user.type(field('PDV stopa smeštaja (%)'), 'x');
    await user.type(field('Nova stopa (%)'), '5');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(field('PDV stopa smeštaja (%)')).toHaveFocus();
  });

  it('shows the API refusing a field and marks that field', async () => {
    setup({ 'PUT /api/settings/business': apiError(422, 'validation_failed', 'x', { field: 'autoCloseTime' }) });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Proverite polje „Vreme automatskog zatvaranja“.');
    expect(field('Vreme automatskog zatvaranja')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows another refusal at the top and keeps the typed values', async () => {
    setup({ 'PUT /api/settings/business': apiError(403, 'safe_mode_blocked') });
    const user = userEvent.setup();
    await open();
    await user.clear(field('PDV stopa smeštaja (%)'));
    await user.type(field('PDV stopa smeštaja (%)'), '8');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Licenca je istekla.');
    expect(field('PDV stopa smeštaja (%)')).toHaveValue('8');
  });

  it('a double click saves once, and the button is off while it runs', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls = setup({
      'PUT /api/settings/business': async () => {
        await gate;
        return { body: SETTINGS };
      },
    });
    const user = userEvent.setup();
    await open();
    await user.dblClick(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(screen.getByRole('button', { name: 'Sačuvaj' })).toBeDisabled();
    release();
    await screen.findByText('Podešavanja su sačuvana.');
    expect(puts(calls)).toHaveLength(1);
  });

  it('two clicks in the same tick (before the button is disabled) still save once', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls = setup({
      'PUT /api/settings/business': async () => {
        await gate;
        return { body: SETTINGS };
      },
    });
    await open();
    const save = screen.getByRole('button', { name: 'Sačuvaj' });
    act(() => {
      save.click();
      save.click();
    });
    release();
    await screen.findByText('Podešavanja su sačuvana.');
    expect(puts(calls)).toHaveLength(1);
  });
});

describe('Poslovanje: the list of rates', () => {
  it('removes a rate with its own button', async () => {
    const calls = setup({ 'PUT /api/settings/business': { body: { ...SETTINGS, vatRatesBp: [1000] } } });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('button', { name: 'Ukloni stopu 20 %' }));
    expect(screen.queryByRole('button', { name: 'Ukloni stopu 20 %' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    await screen.findByText('Podešavanja su sačuvana.');
    expect((puts(calls)[0].body as BusinessSettings).vatRatesBp).toEqual([1000]);
  });

  it.each([
    ['abc', 'Upišite stopu od 0 do 100 %, na primer 20 ili 10,5.'],
    ['101', 'Upišite stopu od 0 do 100 %, na primer 20 ili 10,5.'],
    ['20', 'Ta stopa je već na spisku.'],
    ['20,00', 'Ta stopa je već na spisku.'],
  ])('the rate %s is not added: %s', async (text, message) => {
    setup();
    const user = userEvent.setup();
    await open();
    await user.type(field('Nova stopa (%)'), text);
    await user.click(screen.getByRole('button', { name: 'Dodaj stopu' }));
    expect(screen.getByText(message)).toHaveAttribute('id', 'newRate-error');
    expect(field('Nova stopa (%)')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByRole('button', { name: /^Ukloni stopu/ })).toHaveLength(2);
  });

  it('at most five rates', async () => {
    setup({}, { settings: { ...SETTINGS, vatRatesBp: [100, 200, 300, 400, 500] } });
    const user = userEvent.setup();
    await open();
    await user.type(field('Nova stopa (%)'), '6');
    await user.click(screen.getByRole('button', { name: 'Dodaj stopu' }));
    expect(screen.getByText('Na spisku može biti najviše 5 stopa.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Ukloni stopu/ })).toHaveLength(5);
  });

  it('typing again clears the error of the rate field', async () => {
    setup();
    const user = userEvent.setup();
    await open();
    await user.type(field('Nova stopa (%)'), 'x');
    await user.click(screen.getByRole('button', { name: 'Dodaj stopu' }));
    expect(field('Nova stopa (%)')).toHaveAttribute('aria-invalid', 'true');
    await user.type(field('Nova stopa (%)'), '1');
    await waitFor(() => expect(field('Nova stopa (%)')).not.toHaveAttribute('aria-invalid'));
  });
});

describe('Poslovanje: training mode (owner only)', () => {
  const OFF = { trainingMode: false, trainingAvailable: true, complianceMode: null, canChooseNonFiscal: false };

  it('the owner switches it on with its own PUT, sending only enabled', async () => {
    const calls = setup({
      'GET /api/settings/training-mode': { body: OFF },
      'PUT /api/settings/training-mode': { body: { ...OFF, trainingMode: true } },
    });
    const user = userEvent.setup();
    await open();
    // Mutation: drop the TrainingModeToggle line from the page -> the button never shows and this fails.
    await user.click(await screen.findByRole('button', { name: 'Uključi test režim' }));
    expect(await screen.findByRole('button', { name: 'Isključi test režim' })).toBeInTheDocument();
    expect(puts(calls)).toEqual([{ method: 'PUT', url: '/api/settings/training-mode', body: { enabled: true } }]);
  });

  it('a manager gets a sentence instead of the switch, and the page never asks for it', async () => {
    const calls = setup({ 'GET /api/settings/training-mode': { body: OFF } }, { role: 'manager' });
    await open();
    expect(await screen.findByText('Test režim (obuka) uključuje i isključuje samo vlasnik.')).toBeInTheDocument();
    // Mutation: render the toggle for every role that can change settings -> the manager sees it and this fails.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('button', { name: 'Uključi test režim' })).toBeNull();
    expect(calls.filter((c) => c.url === '/api/settings/training-mode')).toEqual([]);
  });

  it('after a real fiscal document the switch cannot turn it on', async () => {
    setup({ 'GET /api/settings/training-mode': { body: { ...OFF, trainingAvailable: false } } });
    await open();
    // Mutation: drop the trainingAvailable condition from disabled -> the button is enabled and this fails.
    expect(await screen.findByRole('button', { name: 'Uključi test režim' })).toBeDisabled();
  });
});

// Owner decision E4 (2026-12-27): mode, amount and how the receipt shows the tax, changeable at any time.
describe('Poslovanje: tourist tax', () => {
  const TAXED: BusinessSettings = { ...SETTINGS, touristTaxMode: 'per_guest_night', touristTaxAmountMinor: FAKE_TAX, touristTaxOnReceipt: 'excluded' };

  it('says plainly that adults pay the tax and the reception writes it by hand', async () => {
    // Mutation: drop the paragraph under the "Boravišna taksa" legend.
    setup();
    await open();
    expect(
      screen.getByText('Taksu plaćaju odrasli gosti. Recepcija je ručno upisuje na račun gosta kao zaduženje „Boravišna taksa“; program je ne knjiži sam.'),
    ).toBeInTheDocument();
  });

  it('shows the stored tax settings, the amount in dinars', async () => {
    // Mutation: drop the three setTax* calls in show() and the fields keep their empty defaults.
    setup({}, { settings: TAXED });
    await open();
    expect(field('Način obračuna')).toHaveValue('per_guest_night');
    expect(field('Iznos (RSD)')).toHaveValue('150,50');
    expect(field('Prikaz na računu')).toHaveValue('excluded');
  });

  it('sends the chosen mode, the amount in minor units and the display', async () => {
    // Mutation: leave any of the three keys out of the PUT body and toEqual fails.
    const calls = setup({ 'PUT /api/settings/business': { body: TAXED } });
    const user = userEvent.setup();
    await open();
    await user.selectOptions(field('Način obračuna'), 'flat_per_stay');
    await user.type(field('Iznos (RSD)'), '1.200,5');
    await user.selectOptions(field('Prikaz na računu'), 'excluded');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    await screen.findByText('Podešavanja su sačuvana.');
    expect(puts(calls)[0].body).toEqual({
      autoCloseTime: '03:00', noShowCharge: 'first_night', accommodationVatBp: 1000, vatRatesBp: [2000, 1000],
      touristTaxMode: 'flat_per_stay', touristTaxAmountMinor: 120_050, touristTaxOnReceipt: 'excluded',
    });
  });

  it('a mode without an amount is refused without sending', async () => {
    // Mutation: drop the "mode needs an amount" branch in save() and the PUT goes out.
    const calls = setup();
    const user = userEvent.setup();
    await open();
    await user.selectOptions(field('Način obračuna'), 'per_guest_night');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(field('Iznos (RSD)')).toHaveAttribute('aria-invalid', 'true');
    expect(field('Iznos (RSD)')).toHaveFocus();
    expect(screen.getByText('Upišite iznos boravišne takse ili izaberite „Bez takse“.')).toBeInTheDocument();
    expect(puts(calls)).toHaveLength(0);
  });

  it.each(['abc', '0', '-5', '1.000.000,01'])('the amount %s is refused without sending', async (text) => {
    // Mutation: drop the range or the parse check of the amount and the PUT goes out.
    const calls = setup();
    const user = userEvent.setup();
    await open();
    await user.type(field('Iznos (RSD)'), text);
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(screen.getByText('Upišite iznos u dinarima, na primer 150 ili 150,50.')).toBeInTheDocument();
    expect(puts(calls)).toHaveLength(0);
  });

  it('switching the tax off with the amount cleared sends null', async () => {
    // Mutation: send the typed text, or 0, instead of null for an empty amount in save() and toMatchObject fails.
    const calls = setup({ 'PUT /api/settings/business': { body: SETTINGS } }, { settings: TAXED });
    const user = userEvent.setup();
    await open();
    await user.selectOptions(field('Način obračuna'), 'none');
    await user.clear(field('Iznos (RSD)'));
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    await screen.findByText('Podešavanja su sačuvana.');
    expect(puts(calls)[0].body).toMatchObject({ touristTaxMode: 'none', touristTaxAmountMinor: null });
  });

  it('marks the amount when the API refuses it', async () => {
    // Mutation: drop touristTaxAmountMinor from the fields save() marks after a refusal.
    setup({ 'PUT /api/settings/business': apiError(422, 'validation_failed', 'x', { field: 'touristTaxAmountMinor' }) });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Proverite polje „Iznos“.');
    expect(field('Iznos (RSD)')).toHaveAttribute('aria-invalid', 'true');
  });
});
