import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import type { Folio } from '@/lib/types';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { FolioView } from './folio-view';

const STAY = '66666666-6666-4666-8666-666666666666';
const RES = '55555555-5555-4555-8555-555555555555';
const COMPANY = '99999999-9999-4999-8999-999999999999';
const KEY = /^[A-Za-z0-9_-]{8,100}$/;

const FOLIO: Folio = {
  id: 'folio-1',
  stayId: STAY,
  reservationId: RES,
  status: 'open',
  lines: [],
  payments: [],
  chargesMinor: 1_000_000,
  paymentsMinor: 0,
  balanceMinor: 1_000_000,
  unpostedNights: [],
  vatRatesBp: [],
  fiscalNotice: null,
};

function routes(opts: { companyId: string | null; modules?: string[] }) {
  return {
    'GET /api/licence': { body: { activated: true, modules: opts.modules ?? ['hotel.folio', 'hotel.b2b'], limits: {}, state: 'VALID' } },
    'GET /api/auth/me': { body: { role: 'receptionist' } },
    [`GET /api/stays/${STAY}/folio`]: { body: FOLIO },
    [`GET /api/stays/${STAY}/folio/documents`]: { body: [] },
    [`GET /api/reservations/${RES}`]: {
      body: {
        id: RES,
        number: 'R-1',
        status: 'confirmed',
        version: 1,
        companyId: opts.companyId,
        holder: { id: 'h', firstName: 'Marija', lastName: 'Marković', email: null, phone: null, language: 'sr' },
        stays: [{ id: STAY, unitId: null, arrival: '2026-11-02', departure: '2026-11-05', status: 'in_house', guests: [] }],
      },
    },
    'GET /api/units': { body: [] },
  } as Parameters<typeof mockFetch>[0];
}

async function settled() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

async function openPayDialog() {
  const user = userEvent.setup();
  render(<FolioView stayId={STAY} />);
  await screen.findByText('Ukupno');
  await settled();
  await user.click(screen.getByRole('button', { name: 'Naplati' }));
  await settled();
  return user;
}

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('FolioView with a company', () => {
  it('"Na račun firme" is hidden when the reservation has no company, and so is the invoice button', async () => {
    mockFetch(routes({ companyId: null }));
    await openPayDialog();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('option', { name: 'Gotovina' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('option', { name: 'Na račun firme' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Izdaj fakturu' })).toBeNull();
  });

  it('"Na račun firme" is offered with a company, and is sent as company_account', async () => {
    const calls = mockFetch({
      ...routes({ companyId: COMPANY }),
      [`POST /api/stays/${STAY}/folio/payments`]: { status: 201, body: { id: 'p' } },
    });
    const user = await openPayDialog();
    await user.selectOptions(within(screen.getByRole('dialog')).getByLabelText('Način plaćanja'), 'company_account');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Naplati' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ method: 'company_account', amountMinor: 1_000_000 });
  });

  it('the invoice button issues a company invoice with a key and opens it as a document', async () => {
    const calls = mockFetch({
      ...routes({ companyId: COMPANY }),
      [`POST /api/stays/${STAY}/folio/company-invoice`]: { status: 201, body: { id: 'doc-9', kind: 'company_invoice', number: 'F-2026-000001' } },
    });
    const user = userEvent.setup();
    render(<FolioView stayId={STAY} />);
    await user.click(await screen.findByRole('button', { name: 'Izdaj fakturu' }));
    await waitFor(() => expect(navigation.go).toHaveBeenCalledWith('/dokumenti/doc-9'));
    const post = calls.find((c) => c.method === 'POST');
    expect((post?.body as { key: string }).key).toMatch(KEY);
  });

  it('a refused invoice shows the dictionary message and the button works again', async () => {
    mockFetch({
      ...routes({ companyId: COMPANY }),
      [`POST /api/stays/${STAY}/folio/company-invoice`]: apiError(409, 'document_empty'),
    });
    const user = userEvent.setup();
    render(<FolioView stayId={STAY} />);
    await user.click(await screen.findByRole('button', { name: 'Izdaj fakturu' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Folio nema nijednu stavku ni plaćanje');
    expect(screen.getByRole('button', { name: 'Izdaj fakturu' })).toBeEnabled();
  });

  it('without the b2b module there is no invoice button even with a company', async () => {
    mockFetch(routes({ companyId: COMPANY, modules: ['hotel.folio'] }));
    render(<FolioView stayId={STAY} />);
    await screen.findByText('Ukupno');
    await settled();
    expect(screen.queryByRole('button', { name: 'Izdaj fakturu' })).toBeNull();
  });
});
