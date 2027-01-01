import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch } from '@/test/fetch-mock';
import type { ReservationStay, StayGuest } from '@/lib/types';
import { StayGuests } from './stay-guests';

const guest = (id: string, firstName: string, lastName: string, isPrimary = false, over: Partial<StayGuest> = {}): StayGuest => ({
  id,
  firstName,
  lastName,
  email: null,
  phone: null,
  language: 'sr',
  note: null,
  isPrimary,
  ...over,
});

const ANA = guest('g1', 'Ana', 'Anić', true, { email: 'ana@example.com' });
const BOJAN = guest('g2', 'Bojan', 'Bošković');
const CEDA = guest('g3', 'Čedomir', 'Čolić');

const STAY: ReservationStay = {
  id: 's1',
  unitTypeId: 't1',
  unitId: 'u1',
  arrival: '2026-11-12',
  departure: '2026-11-15',
  adults: 3,
  children: 0,
  ratePlanId: 'p1',
  status: 'expected',
  nights: [],
  totalMinor: 0,
  guests: [ANA, BOJAN],
};

const stayWith = (over: Partial<ReservationStay>): ReservationStay => ({ ...STAY, ...over });

describe('StayGuests', () => {
  it('lists the guests and marks only the primary one Nosilac', () => {
    render(<StayGuests stay={STAY} readOnly={false} />);
    const ana = screen.getByRole('listitem', { name: 'Ana Anić' });
    const bojan = screen.getByRole('listitem', { name: 'Bojan Bošković' });
    expect(within(ana).getByText('Nosilac')).toBeInTheDocument();
    expect(within(bojan).queryByText('Nosilac')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Gosti (2 od 3)' })).toBeInTheDocument();
    // The primary guest can be neither removed nor "made primary" again; only corrected. Rendered without `eturista`,
    // so the e-Turista button is not there and Izmeni is the only one.
    expect(within(ana).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Izmeni podatke: Ana Anić']);
    expect(within(bojan).getByRole('button', { name: 'Ukloni gosta Bojan Bošković' })).toBeEnabled();
  });

  it('Dodaj gosta is disabled when the stay is full (guests = adults + children)', () => {
    const { unmount } = render(<StayGuests stay={STAY} readOnly={false} />);
    expect(screen.getByRole('button', { name: 'Dodaj gosta' })).toBeEnabled();
    expect(screen.queryByText(/Boravak je pun/)).toBeNull();
    unmount();

    render(<StayGuests stay={stayWith({ adults: 1, children: 1 })} readOnly={false} />);
    expect(screen.getByRole('button', { name: 'Dodaj gosta' })).toBeDisabled();
    expect(screen.getByText('Boravak je pun: nema mesta za još jednog gosta.')).toBeInTheDocument();
  });

  it('in safe mode Dodaj gosta, Ukloni and Postavi kao nosioca are disabled', () => {
    render(<StayGuests stay={STAY} readOnly />);
    expect(screen.getByRole('button', { name: 'Dodaj gosta' })).toBeDisabled();
    const bojan = screen.getByRole('listitem', { name: 'Bojan Bošković' });
    expect(within(bojan).getByRole('button', { name: /Ukloni/ })).toBeDisabled();
    expect(within(bojan).getByRole('button', { name: /Postavi kao nosioca/ })).toBeDisabled();
  });

  it('a stay that is over cannot be changed: the list stays, the controls go', () => {
    render(<StayGuests stay={stayWith({ status: 'checked_out' })} readOnly={false} eturista />);
    expect(screen.getByRole('listitem', { name: 'Bojan Bošković' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ukloni|Postavi kao nosioca|Dodaj/ })).toBeNull();
    // The e-Turista fields stay editable: the check-out report still needs them.
    expect(screen.getByRole('button', { name: 'Podaci za e-Turistu: Bojan Bošković' })).toBeEnabled();
  });

  it('finds a guest already on file and adds that one, leaving out guests already on the stay', async () => {
    const calls = mockFetch({
      'GET /api/guests': { body: [ANA, { ...CEDA, isPrimary: undefined }] },
      'POST /api/stays/s1/guests': { body: [ANA, BOJAN, CEDA] },
    });
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Dodaj gosta' }));
    await user.type(screen.getByLabelText('Pretraga gostiju'), 'Č{enter}');
    const found = await screen.findByRole('list', { name: 'Pronađeni gosti' });
    expect(calls[0]).toEqual({ method: 'GET', url: `/api/guests?q=${encodeURIComponent('Č')}`, body: undefined });
    // Ana is on the stay already: not offered.
    expect(within(found).queryByRole('listitem', { name: 'Ana Anić' })).toBeNull();

    await user.click(within(found).getByRole('button', { name: 'Dodaj gosta Čedomir Čolić' }));
    expect(await screen.findByRole('listitem', { name: 'Čedomir Čolić' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')).toEqual({
      method: 'POST',
      url: '/api/stays/s1/guests',
      body: { guestId: 'g3' },
    });
    // The form closed, the count moved, and the stay is full now.
    expect(screen.queryByRole('region', { name: 'Dodavanje gosta' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Gosti (3 od 3)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dodaj gosta' })).toBeDisabled();
  });

  it('says so when nobody on file matches', async () => {
    mockFetch({ 'GET /api/guests': { body: [] } });
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Dodaj gosta' }));
    await user.type(screen.getByLabelText('Pretraga gostiju'), 'Zzz{enter}');
    expect(await screen.findByText('Nema gostiju koji odgovaraju pretrazi.')).toBeInTheDocument();
  });

  it('adds a new guest with only the fields that were filled in', async () => {
    const calls = mockFetch({ 'POST /api/stays/s1/guests': { body: [ANA, BOJAN, CEDA] } });
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Dodaj gosta' }));
    await user.type(screen.getByLabelText('Ime'), ' Čedomir ');
    await user.type(screen.getByLabelText('Prezime'), 'Čolić');
    await user.type(screen.getByLabelText('E-adresa'), 'ceda@example.com');
    await user.click(screen.getByRole('button', { name: 'Dodaj novog gosta' }));
    expect(await screen.findByRole('listitem', { name: 'Čedomir Čolić' })).toBeInTheDocument();
    expect(calls).toEqual([
      {
        method: 'POST',
        url: '/api/stays/s1/guests',
        body: { guest: { firstName: 'Čedomir', lastName: 'Čolić', email: 'ceda@example.com' } },
      },
    ]);
  });

  it('leaves out an e-mail and a phone that were not filled in', async () => {
    const calls = mockFetch({ 'POST /api/stays/s1/guests': { body: [ANA, BOJAN, CEDA] } });
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Dodaj gosta' }));
    await user.type(screen.getByLabelText('Ime'), 'Čedomir');
    await user.type(screen.getByLabelText('Prezime'), 'Čolić');
    await user.click(screen.getByRole('button', { name: 'Dodaj novog gosta' }));
    await screen.findByRole('listitem', { name: 'Čedomir Čolić' });
    expect(calls[0].body).toEqual({ guest: { firstName: 'Čedomir', lastName: 'Čolić' } });
  });

  it('removes a guest who is not the primary one', async () => {
    const calls = mockFetch({ 'DELETE /api/stays/s1/guests/g2': { body: [ANA] } });
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Ukloni gosta Bojan Bošković' }));
    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Bojan Bošković' })).toBeNull());
    expect(calls).toEqual([{ method: 'DELETE', url: '/api/stays/s1/guests/g2', body: undefined }]);
    expect(screen.getByRole('heading', { name: 'Gosti (1 od 3)' })).toBeInTheDocument();
  });

  it('makes another guest the primary one and shows the new order', async () => {
    const calls = mockFetch({
      'POST /api/stays/s1/guests/g2/primary': { body: [{ ...BOJAN, isPrimary: true }, { ...ANA, isPrimary: false }] },
    });
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Postavi kao nosioca: Bojan Bošković' }));
    await waitFor(() =>
      expect(within(screen.getByRole('listitem', { name: 'Bojan Bošković' })).getByText('Nosilac')).toBeInTheDocument(),
    );
    expect(within(screen.getByRole('listitem', { name: 'Ana Anić' })).queryByText('Nosilac')).toBeNull();
    expect(calls).toEqual([{ method: 'POST', url: '/api/stays/s1/guests/g2/primary', body: undefined }]);
  });

  it('shows the server refusal in words and keeps the list', async () => {
    mockFetch({ 'POST /api/stays/s1/guests': apiError(422, 'too_many_guests', 'x', { limit: 3 }) });
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Dodaj gosta' }));
    await user.type(screen.getByLabelText('Ime'), 'Čedomir');
    await user.type(screen.getByLabelText('Prezime'), 'Čolić');
    await user.click(screen.getByRole('button', { name: 'Dodaj novog gosta' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Na boravku može biti najviše 3 gostiju (odrasli i deca zajedno).',
    );
    expect(screen.getAllByRole('listitem', { name: /Anić|Bošković/ })).toHaveLength(2);
  });

  it('a double click on Ukloni sends one request', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls = mockFetch({
      'DELETE /api/stays/s1/guests/g2': async () => {
        await gate;
        return { body: [ANA] };
      },
    });
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.dblClick(screen.getByRole('button', { name: 'Ukloni gosta Bojan Bošković' }));
    release();
    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Bojan Bošković' })).toBeNull());
    expect(calls).toHaveLength(1);
  });

it('two clicks on Ukloni in the same tick (before the button is disabled) still send one request', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls = mockFetch({
      'DELETE /api/stays/s1/guests/g2': async () => {
        await gate;
        return { body: [ANA] };
      },
    });
    render(<StayGuests stay={STAY} readOnly={false} />);
    const remove = screen.getByRole('button', { name: 'Ukloni gosta Bojan Bošković' });
    act(() => {
      remove.click();
      remove.click();
    });
    release();
    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Bojan Bošković' })).toBeNull());
    expect(calls).toHaveLength(1);
  });

  describe('e-Turista fields (PATCH /guests/:id)', () => {
    // A made-up number: after saving only its last four characters may be on screen.
    const NUMBER = 'TEST-55501234';

    // Mutation: send every field (not only the changed ones), or send documentNumber always -> the body differs.
    it('sends only the changed fields and the document number only when typed, then shows ••••1234 and never the number', async () => {
      const bojan = { ...BOJAN, citizenship: 'RS', address: 'Primer 1, Grad' };
      const saved = { ...bojan, isPrimary: undefined, sex: 'M', citizenship: 'RS', address: null, documentType: 'passport', documentNumberSet: true, documentNumberLast4: '1234' };
      const calls = mockFetch({ 'PATCH /api/guests/g2': { body: saved } });
      const user = userEvent.setup();
      render(<StayGuests stay={stayWith({ guests: [ANA, bojan] })} readOnly={false} eturista />);
      await user.click(screen.getByRole('button', { name: 'Podaci za e-Turistu: Bojan Bošković' }));
      const dialog = screen.getByRole('dialog', { name: 'Podaci za e-Turistu: Bojan Bošković' });
      // Nothing stored yet: nothing to remove.
      expect(within(dialog).queryByRole('button', { name: 'Ukloni broj dokumenta' })).toBeNull();
      await user.selectOptions(within(dialog).getByLabelText('Pol'), 'M');
      await user.selectOptions(within(dialog).getByLabelText('Vrsta dokumenta'), 'passport');
      await user.clear(within(dialog).getByLabelText('Adresa'));
      await user.type(within(dialog).getByLabelText('Broj dokumenta'), NUMBER);
      await user.click(within(dialog).getByRole('button', { name: 'Sačuvaj' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // citizenship was not touched: not sent; the emptied address goes as null, which clears it.
      expect(calls).toEqual([
        { method: 'PATCH', url: '/api/guests/g2', body: { sex: 'M', documentType: 'passport', address: null, documentNumber: NUMBER } },
      ]);
      const item = screen.getByRole('listitem', { name: 'Bojan Bošković' });
      expect(within(item).getByText('Dokument: Pasoš ••••1234')).toBeInTheDocument();
      expect(screen.queryByText(new RegExp(NUMBER))).toBeNull();
      // The holder mark is the list's own, not the guest record's.
      expect(within(screen.getByRole('listitem', { name: 'Ana Anić' })).getByText('Nosilac')).toBeInTheDocument();
    });

    // Mutation: prefill the number input or drop the "only when typed" check -> documentNumber appears in the body.
    it('keeps a stored number: the field starts empty, says what is stored, and saving other fields leaves it out', async () => {
      const bojan = { ...BOJAN, documentType: 'id_card' as const, documentNumberSet: true, documentNumberLast4: '9876' };
      const calls = mockFetch({ 'PATCH /api/guests/g2': { body: { ...bojan, birthDate: '1990-04-01' } } });
      const user = userEvent.setup();
      render(<StayGuests stay={stayWith({ guests: [ANA, bojan] })} readOnly={false} eturista />);
      expect(within(screen.getByRole('listitem', { name: 'Bojan Bošković' })).getByText('Dokument: Lična karta ••••9876')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Podaci za e-Turistu: Bojan Bošković' }));
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByLabelText('Broj dokumenta')).toHaveValue('');
      expect(within(dialog).getByText('Upisan broj ••••9876. Prazno polje zadržava upisan broj.')).toBeInTheDocument();
      fireEvent.change(within(dialog).getByLabelText('Datum rođenja'), { target: { value: '1990-04-01' } });
      await user.click(within(dialog).getByRole('button', { name: 'Sačuvaj' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(calls).toEqual([{ method: 'PATCH', url: '/api/guests/g2', body: { birthDate: '1990-04-01' } }]);
    });

    // Mutation: drop the error paragraph from the dialog (or the citizenship label from FIELD_LABELS) -> no alert, or "citizenship".
    it('shows a refusal inside the dialog by its field name', async () => {
      mockFetch({ 'PATCH /api/guests/g2': apiError(422, 'validation_failed', 'x', { field: 'citizenship' }) });
      const user = userEvent.setup();
      render(<StayGuests stay={STAY} readOnly={false} eturista />);
      await user.click(screen.getByRole('button', { name: 'Podaci za e-Turistu: Bojan Bošković' }));
      const dialog = screen.getByRole('dialog');
      await user.type(within(dialog).getByLabelText('Državljanstvo'), 'rs');
      await user.click(within(dialog).getByRole('button', { name: 'Sačuvaj' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Proverite polje „Državljanstvo“.');
    });

    // Mutation: disable it with busy only -> the button stays enabled in safe mode.
    it('is disabled in safe mode (guest.manage is blocked there)', () => {
      render(<StayGuests stay={STAY} readOnly eturista />);
      expect(screen.getByRole('button', { name: 'Podaci za e-Turistu: Bojan Bošković' })).toBeDisabled();
    });

    it('locks an open identity dialog, including a pending document removal, when readOnly arrives', async () => {
      const stay = stayWith({ guests: [ANA, { ...BOJAN, documentNumberSet: true }] });
      const calls = mockFetch({});
      const user = userEvent.setup();
      const { rerender } = render(<StayGuests stay={stay} readOnly={false} eturista />);
      await user.click(screen.getByRole('button', { name: 'Podaci za e-Turistu: Bojan Bošković' }));
      const dialog = within(screen.getByRole('dialog'));
      await user.type(dialog.getByLabelText('Adresa'), 'Primer 1');
      await user.click(dialog.getByRole('button', { name: 'Ukloni broj dokumenta' }));

      rerender(<StayGuests stay={stay} readOnly readOnlyReason="Pretplata je suspendovana." eturista />);
      expect(dialog.getByRole('status')).toHaveTextContent('Pretplata je suspendovana.');
      expect(dialog.getByLabelText('Adresa')).toBeDisabled();
      expect(dialog.getByRole('button', { name: 'Sačuvaj' })).toBeDisabled();
      expect(dialog.getByRole('button', { name: 'Da, ukloni broj' })).toBeDisabled();
      fireEvent.submit(dialog.getByRole('button', { name: 'Sačuvaj' }).closest('form')!);
      expect(calls).toEqual([]);
      await user.click(dialog.getByRole('button', { name: 'Odustani' }));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // Mutation: drop the eturista check around the button or the document line -> they show without the module.
    it('without hotel.eturista (eturista not set) neither the button nor the document line is shown', () => {
      const bojan = { ...BOJAN, documentType: 'passport' as const, documentNumberSet: true, documentNumberLast4: '1234' };
      render(<StayGuests stay={stayWith({ guests: [ANA, bojan] })} readOnly={false} />);
      expect(screen.getByRole('listitem', { name: 'Bojan Bošković' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Podaci za e-Turistu/ })).toBeNull();
      expect(screen.queryByText(/Dokument:/)).toBeNull();
    });

    // Mutation: drop the eturista check on the badges, or show the check-out badge for not_required -> one assertion fails.
    it('shows the e-Turista status badges only with the module, the check-out one once a report is owed', () => {
      const ana = { ...ANA, eturistaStatus: 'sent' as const, eturistaOutStatus: 'pending' as const };
      const bojan = { ...BOJAN, eturistaStatus: 'failed' as const, eturistaOutStatus: 'not_required' as const };
      const { unmount } = render(<StayGuests stay={stayWith({ guests: [ana, bojan] })} readOnly={false} eturista />);
      const anaItem = screen.getByRole('listitem', { name: 'Ana Anić' });
      expect(within(anaItem).getByText('e-Turista prijava: uneto')).toHaveClass('badge', 'et-sent');
      expect(within(anaItem).getByText('e-Turista odjava: čeka')).toHaveClass('badge', 'et-pending');
      const bojanItem = screen.getByRole('listitem', { name: 'Bojan Bošković' });
      expect(within(bojanItem).getByText('e-Turista prijava: neuspelo')).toBeInTheDocument();
      expect(within(bojanItem).queryByText(/e-Turista odjava/)).toBeNull();
      unmount();

      render(<StayGuests stay={stayWith({ guests: [ana, bojan] })} readOnly={false} />);
      expect(screen.getByRole('listitem', { name: 'Ana Anić' })).toBeInTheDocument();
      expect(screen.queryByText(/e-Turista prijava|e-Turista odjava/)).toBeNull();
    });

    // Mutation: send the removal without the confirmation step, or send '' instead of null -> the calls differ.
    it('Ukloni broj dokumenta asks first, then sends documentNumber null alone and the list drops ••••1234', async () => {
      const bojan = { ...BOJAN, documentType: 'passport' as const, documentNumberSet: true, documentNumberLast4: '1234' };
      const calls = mockFetch({
        'PATCH /api/guests/g2': { body: { ...bojan, isPrimary: undefined, documentNumberSet: false, documentNumberLast4: null } },
      });
      const user = userEvent.setup();
      render(<StayGuests stay={stayWith({ guests: [ANA, bojan] })} readOnly={false} eturista />);
      expect(screen.getByText('Dokument: Pasoš ••••1234')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Podaci za e-Turistu: Bojan Bošković' }));
      const dialog = screen.getByRole('dialog');
      // A change typed in the form is not sent with the removal.
      await user.type(within(dialog).getByLabelText('Adresa'), 'Primer 2');
      await user.click(within(dialog).getByRole('button', { name: 'Ukloni broj dokumenta' }));
      expect(calls).toEqual([]);
      expect(within(dialog).getByText('Upisan broj dokumenta biće obrisan. Ovo se ne može vratiti.')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Da, ukloni broj' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(calls).toEqual([{ method: 'PATCH', url: '/api/guests/g2', body: { documentNumber: null } }]);
      expect(screen.queryByText(/Dokument:/)).toBeNull();
    });

    it('Ne leaves the number as it is and sends nothing', async () => {
      const bojan = { ...BOJAN, documentNumberSet: true, documentNumberLast4: '1234' };
      const calls = mockFetch({});
      const user = userEvent.setup();
      render(<StayGuests stay={stayWith({ guests: [ANA, bojan] })} readOnly={false} eturista />);
      await user.click(screen.getByRole('button', { name: 'Podaci za e-Turistu: Bojan Bošković' }));
      const dialog = screen.getByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: 'Ukloni broj dokumenta' }));
      await user.click(within(dialog).getByRole('button', { name: 'Ne' }));
      expect(within(dialog).getByRole('button', { name: 'Ukloni broj dokumenta' })).toBeInTheDocument();
      expect(calls).toEqual([]);
    });
  });

  // Correcting a guest (PATCH /guests/:id): T-015, the desk had no way to fix a misspelt name or add the e-mail that a
  // confirmation needs.
  // Mutation: send the whole form instead of the changed fields (body has lastName and phone), or keep the old row
  // after the answer (the list still says Ana Anić): this test fails.
  it('corrects a guest, sending only the fields that changed, and shows the saved values', async () => {
    const calls = mockFetch({
      'PATCH /api/guests/g1': { body: { ...ANA, isPrimary: undefined, firstName: 'Anja', email: 'anja@example.com' } },
    });
    const onChanged = vi.fn();
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} onChanged={onChanged} />);
    await user.click(screen.getByRole('button', { name: 'Izmeni podatke: Ana Anić' }));
    const form = screen.getByRole('form', { name: 'Izmena gosta Ana Anić' });
    expect(within(form).getByLabelText('E-adresa')).toHaveValue('ana@example.com');
    await user.clear(within(form).getByLabelText('Ime'));
    await user.type(within(form).getByLabelText('Ime'), 'Anja');
    await user.clear(within(form).getByLabelText('E-adresa'));
    await user.type(within(form).getByLabelText('E-adresa'), 'anja@example.com');
    await user.click(within(form).getByRole('button', { name: 'Sačuvaj' }));

    const anja = await screen.findByRole('listitem', { name: 'Anja Anić' });
    expect(within(anja).getByText('Nosilac')).toBeInTheDocument();
    expect(within(anja).getByText('anja@example.com')).toBeInTheDocument();
    expect(calls).toEqual([{ method: 'PATCH', url: '/api/guests/g1', body: { firstName: 'Anja', email: 'anja@example.com' } }]);
    expect(screen.getByRole('status')).toHaveTextContent('Podaci gosta su sačuvani.');
    expect(screen.queryByRole('form', { name: /Izmena gosta/ })).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  // Mutation: send '' for an emptied field instead of null (the API keeps '' as a value only for some fields and the
  // contract says null clears): the body is { phone: '' } and this test fails.
  it('an emptied phone is sent as null, which clears it', async () => {
    const withPhone = { ...BOJAN, phone: '+381 11 123' };
    const calls = mockFetch({ 'PATCH /api/guests/g2': { body: { ...withPhone, phone: null, isPrimary: undefined } } });
    const user = userEvent.setup();
    render(<StayGuests stay={stayWith({ guests: [ANA, withPhone] })} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Izmeni podatke: Bojan Bošković' }));
    const form = screen.getByRole('form', { name: 'Izmena gosta Bojan Bošković' });
    await user.clear(within(form).getByLabelText('Telefon'));
    await user.click(within(form).getByRole('button', { name: 'Sačuvaj' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ method: 'PATCH', url: '/api/guests/g2', body: { phone: null } });
    await waitFor(() => expect(screen.queryByText('+381 11 123')).toBeNull());
  });

  // A colleague changed the e-mail while this form was open, and the page read the reservation again: the form keeps
  // what it opened with, and saving a new phone must not send the old e-mail back over the new one.
  // Mutation: diff against the current guest again (`was = contactOf(g)`): the form's old e-mail differs from the
  // refreshed one, the body is { email: 'bojan@example.com', phone: … } and this test fails.
  it('a list refreshed while the form is open: only the field typed here is sent', async () => {
    const before = { ...BOJAN, email: 'bojan@example.com' };
    const after = { ...BOJAN, email: 'bojan.novi@example.com' };
    const calls = mockFetch({ 'PATCH /api/guests/g2': { body: { ...after, phone: '+381 11 555', isPrimary: undefined } } });
    const user = userEvent.setup();
    const { rerender } = render(<StayGuests stay={stayWith({ guests: [ANA, before] })} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Izmeni podatke: Bojan Bošković' }));
    rerender(<StayGuests stay={stayWith({ guests: [ANA, after] })} readOnly={false} />);
    const form = screen.getByRole('form', { name: 'Izmena gosta Bojan Bošković' });
    // What the person sees is not replaced by the refresh.
    expect(within(form).getByLabelText('E-adresa')).toHaveValue('bojan@example.com');
    await user.type(within(form).getByLabelText('Telefon'), '+381 11 555');
    await user.click(within(form).getByRole('button', { name: 'Sačuvaj' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ method: 'PATCH', url: '/api/guests/g2', body: { phone: '+381 11 555' } });
  });

  // Mutation: drop the "nothing changed" early return: a PATCH with an empty body goes out and calls is not empty.
  it('saving without a change sends nothing and closes the form', async () => {
    const calls = mockFetch({});
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Izmeni podatke: Bojan Bošković' }));
    await user.click(within(screen.getByRole('form', { name: 'Izmena gosta Bojan Bošković' })).getByRole('button', { name: 'Sačuvaj' }));
    expect(screen.queryByRole('form', { name: /Izmena gosta/ })).toBeNull();
    expect(calls).toEqual([]);
  });

  // Mutation: let a blank name through to the API: the PATCH goes out (calls not empty) and the alert is missing.
  it('a blank name is refused on the screen and nothing is sent', async () => {
    const calls = mockFetch({});
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Izmeni podatke: Bojan Bošković' }));
    const form = screen.getByRole('form', { name: 'Izmena gosta Bojan Bošković' });
    await user.clear(within(form).getByLabelText('Prezime'));
    await user.type(within(form).getByLabelText('Prezime'), '   ');
    fireEvent.submit(form);
    expect(await screen.findByRole('alert')).toHaveTextContent('Unesite ime i prezime gosta.');
    expect(calls).toEqual([]);
  });

  it('a refused correction shows the reason and keeps the form open', async () => {
    mockFetch({ 'PATCH /api/guests/g2': apiError(422, 'validation_failed', 'x', { field: 'email' }) });
    const user = userEvent.setup();
    render(<StayGuests stay={STAY} readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Izmeni podatke: Bojan Bošković' }));
    const form = screen.getByRole('form', { name: 'Izmena gosta Bojan Bošković' });
    await user.type(within(form).getByLabelText('E-adresa'), 'bojan@example.com');
    await user.click(within(form).getByRole('button', { name: 'Sačuvaj' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('E-adresa');
    expect(screen.getByRole('form', { name: 'Izmena gosta Bojan Bošković' })).toBeInTheDocument();
  });

  // Mutation: drop readOnly from the Izmeni button (disabled={busy}): under an expired or locked licence it is enabled,
  // while the API refuses guest.manage there (class B, docs/guides/recepcija-uputstvo.md chapter 10).
  it('without a full licence Izmeni is disabled for every guest', () => {
    render(<StayGuests stay={STAY} readOnly />);
    expect(screen.getByRole('button', { name: 'Izmeni podatke: Ana Anić' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Izmeni podatke: Bojan Bošković' })).toBeDisabled();
  });

  it('takes the guests of a re-read reservation over its own list', () => {
    const { rerender } = render(<StayGuests stay={STAY} readOnly={false} />);
    expect(screen.getByRole('listitem', { name: 'Bojan Bošković' })).toBeInTheDocument();
    rerender(<StayGuests stay={stayWith({ guests: [ANA, CEDA] })} readOnly={false} />);
    expect(screen.queryByRole('listitem', { name: 'Bojan Bošković' })).toBeNull();
    expect(screen.getByRole('listitem', { name: 'Čedomir Čolić' })).toBeInTheDocument();
  });
});
