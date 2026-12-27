import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import type { Company } from '@/lib/types';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { CompaniesList } from './companies-list';
import { CompanyForm } from './company-form';

const ID = '99999999-9999-4999-8999-999999999999';

const COMPANY: Company = {
  id: ID,
  name: 'Alfa d.o.o.',
  pib: '101134702',
  registryNo: null,
  address: 'Knez Mihailova 1',
  city: 'Beograd',
  country: 'RS',
  email: null,
  paymentTermsDays: 30,
  sefEnabled: true,
  note: null,
  active: true,
  createdAt: '2026-12-01T10:00:00.000Z',
};

const BASE = {
  'GET /api/licence': { body: { activated: true, modules: ['hotel.b2b'], limits: {}, state: 'VALID' } },
  'GET /api/auth/me': { body: { role: 'owner' } },
};

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('CompanyForm', () => {
  it('shows the PIB refusal of the API with the dictionary text', async () => {
    mockFetch({
      ...BASE,
      'POST /api/companies': apiError(422, 'validation_failed', 'x', { field: 'pib' }),
    });
    const user = userEvent.setup();
    render(<CompanyForm id="nova" />);
    await user.type(screen.getByLabelText('Naziv'), 'Beta d.o.o.');
    await user.type(screen.getByLabelText('PIB'), '123456789');
    await user.click(screen.getByRole('button', { name: 'Dodaj firmu' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Proverite polje „PIB“.');
    expect(navigation.go).not.toHaveBeenCalled();
  });

  it('a duplicate PIB shows the dictionary text', async () => {
    mockFetch({ ...BASE, 'POST /api/companies': apiError(409, 'company_duplicate') });
    const user = userEvent.setup();
    render(<CompanyForm id="nova" />);
    await user.type(screen.getByLabelText('Naziv'), 'Beta d.o.o.');
    await user.type(screen.getByLabelText('PIB'), '101134702');
    await user.click(screen.getByRole('button', { name: 'Dodaj firmu' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Firma sa ovim PIB-om već postoji.');
  });

  it('after a created firm the form stays busy while the page leaves, so a second click cannot create it twice', async () => {
    const calls = mockFetch({ ...BASE, 'POST /api/companies': { body: COMPANY } });
    const user = userEvent.setup();
    render(<CompanyForm id="nova" />);
    await user.type(screen.getByLabelText('Naziv'), 'Gamma GmbH');
    await user.clear(screen.getByLabelText('Država'));
    await user.type(screen.getByLabelText('Država'), 'DE');
    const add = screen.getByRole('button', { name: 'Dodaj firmu' });
    await waitFor(() => expect(add).toBeEnabled());
    await user.click(add);
    await waitFor(() => expect(navigation.go).toHaveBeenCalledWith('/firme'));
    expect(add).toBeDisabled();
    await user.click(add);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('hints that a PIB is 9 digits for a foreign firm too, and checks it before sending', async () => {
    const calls = mockFetch({ ...BASE });
    const user = userEvent.setup();
    render(<CompanyForm id="nova" />);
    expect(screen.getByText(/strana firma ga može izostaviti/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Naziv'), 'Gamma GmbH');
    await user.clear(screen.getByLabelText('Država'));
    await user.type(screen.getByLabelText('Država'), 'DE');
    await user.type(screen.getByLabelText('PIB'), 'DE12345');
    await user.click(screen.getByRole('button', { name: 'Dodaj firmu' }));
    expect(await screen.findByText('PIB mora imati tačno 9 cifara.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('editing sends every field (PUT replaces the company), so the term and the SEF flag are kept', async () => {
    const calls = mockFetch({
      ...BASE,
      [`GET /api/companies/${ID}`]: { body: COMPANY },
      [`PUT /api/companies/${ID}`]: { body: { ...COMPANY, name: 'Alfa plus d.o.o.' } },
    });
    const user = userEvent.setup();
    render(<CompanyForm id={ID} />);
    await screen.findByDisplayValue('Alfa d.o.o.');
    await user.type(screen.getByLabelText('Naziv'), ' plus');
    await user.click(screen.getByRole('button', { name: 'Sačuvaj' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
      name: 'Alfa d.o.o. plus',
      pib: '101134702',
      registryNo: null,
      address: 'Knez Mihailova 1',
      city: 'Beograd',
      country: 'RS',
      email: null,
      paymentTermsDays: 30,
      sefEnabled: true,
      note: null,
    });
  });

  it('an inactive company is marked and cannot be saved', async () => {
    mockFetch({ ...BASE, [`GET /api/companies/${ID}`]: { body: { ...COMPANY, active: false } } });
    render(<CompanyForm id={ID} />);
    expect(await screen.findByText('Neaktivna')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sačuvaj' })).toBeDisabled();
  });

  // A revoked installation is still VALID (mode full), but the guard answers licence_revoked to company.manage. The
  // reason is the licence banner of the app shell (REVOKED_TEXT); the form has no hint of its own, as in safe mode.
  // Mutation: readOnly from the mode alone (useReadOnly without the lock): Sačuvaj, the fields and Deaktiviraj stay enabled.
  it('revoked but still VALID: the fields, Sačuvaj and Deaktiviraj are disabled', async () => {
    mockFetch({
      ...BASE,
      'GET /api/licence': { body: { activated: true, modules: ['hotel.b2b'], limits: {}, state: 'VALID', subscriptionStatus: 'revoked' } },
      [`GET /api/companies/${ID}`]: { body: COMPANY },
    });
    render(<CompanyForm id={ID} />);
    await screen.findByDisplayValue('Alfa d.o.o.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sačuvaj' })).toBeDisabled());
    expect(screen.getByLabelText('Naziv')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deaktiviraj' })).toBeDisabled();
  });
});

describe('CompaniesList', () => {
  it('marks inactive companies instead of hiding them', async () => {
    mockFetch({
      ...BASE,
      'GET /api/companies': { body: [COMPANY, { ...COMPANY, id: 'b', name: 'Stara d.o.o.', active: false }] },
    });
    render(<CompaniesList />);
    expect(await screen.findByRole('link', { name: 'Stara d.o.o.' })).toBeInTheDocument();
    expect(screen.getAllByText('Neaktivna')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Alfa d.o.o.' })).toHaveAttribute('href', `/firme/${ID}`);
  });
});
