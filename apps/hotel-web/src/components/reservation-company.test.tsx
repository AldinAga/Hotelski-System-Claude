import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Company, Folio, Reservation } from '@/lib/types';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { CompaniesMenu } from './nav-links';
import { ReservationCompany } from './reservation-company';

const company = (id: string, name: string, active = true): Company => ({
  id,
  name,
  pib: null,
  registryNo: null,
  address: null,
  city: null,
  country: 'DE',
  email: null,
  paymentTermsDays: 15,
  sefEnabled: false,
  note: null,
  active,
  createdAt: '2026-12-01T10:00:00.000Z',
});

const RES = { id: 'r1', status: 'confirmed', version: 4, companyId: 'c-old', stays: [{ id: 's1' }] } as unknown as Reservation;
const LICENCE = { 'GET /api/licence': { body: { activated: true, modules: ['hotel.b2b'], limits: {}, state: 'VALID' } } };
const LIST = {
  'GET /api/companies': { body: [company('c-old', 'Stara', false), company('c-new', 'Nova'), company('c-gone', 'Ugasena', false)] },
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ReservationCompany', () => {
  it('offers active companies and the current one, not other inactive ones', async () => {
    mockFetch({ ...LICENCE, ...LIST });
    render(<ReservationCompany reservation={RES} readOnly={false} onChanged={async () => undefined} />);
    const select = await screen.findByLabelText('Firma');
    await within(select).findByRole('option', { name: 'Nova' });
    expect(within(select).getByRole('option', { name: 'Stara (neaktivna)' })).toBeInTheDocument();
    expect(within(select).queryByRole('option', { name: /Ugasena/ })).toBeNull();
  });

  it('saves the chosen company with the reservation version', async () => {
    const calls = mockFetch({
      ...LICENCE,
      ...LIST,
      'GET /api/stays/s1/folio': { body: { payments: [] } as unknown as Folio },
      'POST /api/reservations/r1/company': { body: {} },
    });
    const user = userEvent.setup();
    const onChanged = vi.fn(async () => undefined);
    render(<ReservationCompany reservation={RES} readOnly={false} onChanged={onChanged} />);
    await screen.findByRole('option', { name: 'Nova' });
    await user.selectOptions(screen.getByLabelText('Firma'), 'c-new');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj firmu' }));
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ companyId: 'c-new', version: 4 });
  });

  it('warns once before removing a company whose folio has "Na račun firme" payments', async () => {
    const calls = mockFetch({
      ...LICENCE,
      ...LIST,
      'GET /api/stays/s1/folio': {
        body: { payments: [{ method: 'company_account', amountMinor: 500_000, voidedBy: null, reversesPaymentId: null }] },
      },
      'POST /api/reservations/r1/company': { body: {} },
    });
    const user = userEvent.setup();
    const onChanged = vi.fn(async () => undefined);
    render(<ReservationCompany reservation={RES} readOnly={false} onChanged={onChanged} />);
    await screen.findByRole('option', { name: 'Nova' });
    await user.selectOptions(screen.getByLabelText('Firma'), '');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj firmu' }));
    expect(await screen.findByRole('status')).toHaveTextContent('plaćanja „Na račun firme“');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Sačuvaj firmu' }));
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ companyId: null, version: 4 });
  });

  it('a failed folio read blocks the change with an error instead of skipping the warning', async () => {
    const calls = mockFetch({
      ...LICENCE,
      ...LIST,
      'GET /api/stays/s1/folio': { status: 500, body: { code: 'unknown', message: 'x', details: null } },
      'POST /api/reservations/r1/company': { body: {} },
    });
    const user = userEvent.setup();
    const onChanged = vi.fn(async () => undefined);
    render(<ReservationCompany reservation={RES} readOnly={false} onChanged={onChanged} />);
    await screen.findByRole('option', { name: 'Nova' });
    await user.selectOptions(screen.getByLabelText('Firma'), '');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj firmu' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('company_account_in_use shows its text and puts the select back on the current firm', async () => {
    mockFetch({
      ...LICENCE,
      ...LIST,
      'GET /api/stays/s1/folio': { body: { payments: [] } as unknown as Folio },
      'POST /api/reservations/r1/company': apiError(409, 'company_account_in_use'),
    });
    const user = userEvent.setup();
    render(<ReservationCompany reservation={RES} readOnly={false} onChanged={async () => undefined} />);
    await screen.findByRole('option', { name: 'Nova' });
    await user.selectOptions(screen.getByLabelText('Firma'), 'c-new');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj firmu' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Firma se ne može menjati dok na rezervaciji postoji plaćanje na račun firme.',
    );
    expect(screen.getByLabelText('Firma')).toHaveValue('c-old');
  });

  it('shows nothing without the b2b module', async () => {
    mockFetch({ 'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'VALID' } } });
    render(<ReservationCompany reservation={RES} readOnly={false} onChanged={async () => undefined} />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByLabelText('Firma')).toBeNull();
  });
});

describe('CompaniesMenu', () => {
  const menu = (modules: string[], role: string) =>
    mockFetch({
      'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
      'GET /api/auth/me': { body: { role } },
    });

  it('is in the menu for an owner when the licence has hotel.b2b', async () => {
    menu(['hotel.b2b'], 'owner');
    render(<CompaniesMenu />);
    expect(await screen.findByRole('link', { name: 'Firme' })).toHaveAttribute('href', '/firme');
  });

  it('is not there for a receptionist or without the module', async () => {
    menu(['hotel.b2b'], 'receptionist');
    const { unmount } = render(<CompaniesMenu />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('link', { name: 'Firme' })).toBeNull();
    unmount();
    menu(['hotel.core'], 'owner');
    render(<CompaniesMenu />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('link', { name: 'Firme' })).toBeNull();
  });
});
