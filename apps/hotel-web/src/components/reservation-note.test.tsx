import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { ReservationDetail } from './reservation-detail';

// The note editor and the printed confirmation, on the reservation screen (reservation-note.tsx,
// reservation-confirmation.tsx).

const RES = '66666666-6666-4666-8666-666666666666';
const TYPE = { id: '11111111-1111-4111-8111-111111111111', code: 'DBL', name: { sr: 'Dvokrevetna' }, capacity: 2, beds: null, description: null, active: true };

const STAY = {
  id: 's1',
  unitTypeId: TYPE.id,
  unitId: null,
  arrival: '2026-11-05',
  departure: '2026-11-07',
  adults: 2,
  children: 1,
  ratePlanId: 'p',
  status: 'expected',
  nights: [],
  totalMinor: 2_000_000,
  guests: [],
};

const RESERVATION = {
  id: RES,
  number: 'R-2026-000042',
  status: 'confirmed',
  source: 'front_desk',
  channel: null,
  externalId: null,
  guarantee: null,
  note: 'Kasni dolazak',
  version: 2,
  createdAt: '2026-11-01T09:00:00.000Z',
  propertyName: 'Hotel Jezero',
  holder: { id: 'g', firstName: 'Petar', lastName: 'Petrović', email: 'petar@example.com', phone: '+381 11 123 456', language: 'sr' },
  stays: [STAY],
  totalMinor: 2_000_000,
};

function routes(state: string, extra: Record<string, unknown> = {}, licence: Record<string, unknown> = {}) {
  return {
    'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state, ...licence } },
    [`GET /api/reservations/${RES}`]: { body: RESERVATION },
    'GET /api/unit-types': { body: [TYPE] },
    'GET /api/units': { body: [] },
    'GET /api/business-day': { body: { day: '2026-11-02' } },
    [`GET /api/reservations/${RES}/messages`]: { body: [] },
    ...extra,
  } as Parameters<typeof mockFetch>[0];
}

const reads = (calls: Array<{ method: string; url: string }>) =>
  calls.filter((c) => c.method === 'GET' && c.url === `/api/reservations/${RES}`).length;

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
  window.history.replaceState(null, '', `/rezervacije/${RES}`);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ReservationDetail: Izmeni napomenu', () => {
  // Mutation: send a body without the version (or the untrimmed old note), or skip onChanged after the save (no second
  // read, no notice), and this fails.
  it('edits the note with a counter, saves it with the version the screen read and reads the reservation again', async () => {
    const calls = mockFetch(routes('VALID', { [`POST /api/reservations/${RES}/note`]: { body: { ...RESERVATION, note: 'Kasni dolazak posle 22h', version: 3 } } }));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByText('Kasni dolazak')).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Izmeni napomenu' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Izmeni napomenu' }));
    const box = screen.getByLabelText('Napomena');
    expect(box).toHaveValue('Kasni dolazak');
    expect(box).toHaveAttribute('maxLength', '2000');
    expect(screen.getByText('13 / 2000')).toBeInTheDocument();
    await user.type(box, ' posle 22h');
    expect(screen.getByText('23 / 2000')).toBeInTheDocument();
    const before = reads(calls);
    await user.click(screen.getByRole('button', { name: 'Snimi' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Napomena je sačuvana.');
    expect(calls.find((c) => c.method === 'POST')).toEqual({
      method: 'POST',
      url: `/api/reservations/${RES}/note`,
      body: { note: 'Kasni dolazak posle 22h', version: 2 },
    });
    expect(reads(calls)).toBe(before + 1);
    expect(screen.queryByLabelText('Napomena')).toBeNull();
  });

  // Mutation: let Otkaži save (or keep the editor open) and this fails.
  it('Otkaži closes the editor and sends nothing', async () => {
    const calls = mockFetch(routes('VALID'));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Izmeni napomenu' }));
    await user.clear(screen.getByLabelText('Napomena'));
    await user.click(screen.getByRole('button', { name: 'Otkaži' }));
    expect(screen.queryByLabelText('Napomena')).toBeNull();
    expect(screen.getByText('Kasni dolazak')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  // Mutation: drop setError in save (or clear the draft on failure) and the dictionary message is missing.
  it('a stale version shows the dictionary message and keeps the text typed', async () => {
    mockFetch(routes('VALID', { [`POST /api/reservations/${RES}/note`]: apiError(409, 'version_conflict', 'x', { version: 3 }) }));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Izmeni napomenu' }));
    await user.type(screen.getByLabelText('Napomena'), '!');
    await user.click(screen.getByRole('button', { name: 'Snimi' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Rezervaciju je u međuvremenu neko izmenio. Osvežite prikaz i pokušajte ponovo.');
    expect(screen.getByLabelText('Napomena')).toHaveValue('Kasni dolazak!');
  });

  // reservation.update is class B: refused after expiry (safe mode) and under a suspension or revocation.
  // Mutation: render the button without readOnly (disabled={false}) and these fail.
  it.each([
    ['EXPIRED', {}],
    ['VALID', { subscriptionStatus: 'revoked' }],
  ])('%s %j: Izmeni napomenu is disabled', async (state, licence) => {
    mockFetch(routes(state, {}, licence));
    render(<ReservationDetail id={RES} />);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Izmeni napomenu' })).toBeDisabled());
  });

  // Mutation: drop the EDITABLE check in ReservationNote and the cancelled reservation offers the editor.
  it('a cancelled reservation shows its note but offers neither the editor nor the confirmation', async () => {
    mockFetch(routes('VALID', { [`GET /api/reservations/${RES}`]: { body: { ...RESERVATION, status: 'cancelled', stays: [{ ...STAY, status: 'cancelled' }] } } }));
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByText('Kasni dolazak')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Izmeni napomenu' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Štampaj potvrdu' })).toBeNull();
  });
});

describe('ReservationDetail: Štampaj potvrdu', () => {
  // Mutation: print the holder's e-mail or phone, drop the note, the type or the people, or skip window.print and a
  // line below fails.
  it('opens an A4 confirmation with number, holder, dates, type, people and note, without contact data, and prints it', async () => {
    mockFetch(routes('VALID'));
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Štampaj potvrdu' }));
    const doc = screen.getByRole('article', { name: 'Potvrda rezervacije R-2026-000042' });
    expect(doc).toHaveClass('doc');
    // Mutation: drop the propertyName line from the confirmation and this fails.
    expect(within(doc).getByText('Hotel Jezero')).toBeInTheDocument();
    expect(doc).toHaveTextContent('Petar Petrović');
    const stay = within(doc).getByRole('region', { name: 'Boravak 5.11.2026 – 7.11.2026' });
    expect(stay).toHaveTextContent('Dolazak 5.11.2026');
    expect(stay).toHaveTextContent('Odlazak 7.11.2026 · 2 noći');
    expect(stay).toHaveTextContent('Smeštaj DBL – Dvokrevetna');
    expect(stay).toHaveTextContent('Osobe 2 odr. + 1 dece');
    // The note ("Kasni dolazak" in the fixture) is the desk's internal remark: the guest never sees it on paper.
    // Mutation: print r.note on the confirmation (any block) and these two lines fail.
    expect(doc).not.toHaveTextContent('Kasni dolazak');
    expect(within(doc).queryByRole('region', { name: 'Napomena' })).toBeNull();
    expect(doc).toHaveTextContent('20.000,00 RSD');
    expect(doc).not.toHaveTextContent('petar@example.com');
    expect(doc).not.toHaveTextContent('+381');
    expect(doc).not.toHaveTextContent(/kartic/i);
    await user.click(screen.getByRole('button', { name: 'Štampaj' }));
    expect(print).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: '‹ Nazad' }));
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.getByRole('button', { name: 'Štampaj potvrdu' })).toBeInTheDocument();
  });

  // Mutation: drop the training branch of the confirmation (or read the wrong field) and the mark is missing.
  it('in training mode the confirmation carries the training mark; otherwise it does not', async () => {
    mockFetch(routes('VALID', { 'GET /api/settings/training-mode': { body: { trainingMode: true, trainingAvailable: true } } }));
    const user = userEvent.setup();
    const { unmount } = render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Štampaj potvrdu' }));
    expect(await screen.findByText('TEST REŽIM - OBUKA, NE VAŽI')).toBeInTheDocument();
    unmount();
    mockFetch(routes('VALID', { 'GET /api/settings/training-mode': { body: { trainingMode: false, trainingAvailable: true } } }));
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Štampaj potvrdu' }));
    await screen.findByRole('article');
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText('TEST REŽIM - OBUKA, NE VAŽI')).toBeNull();
  });

  // Only a confirmed reservation gets a confirmation: on request it is not confirmed yet, a no-show reservation has
  // nothing to confirm (it would print "Ukupno 0,00 RSD"), a cancelled one is covered above.
  // Mutation: go back to status !== 'cancelled' in canPrintConfirmation and these fail.
  it.each(['requested', 'no_show'])('a %s reservation does not offer Štampaj potvrdu', async (status) => {
    mockFetch(
      routes('VALID', {
        [`GET /api/reservations/${RES}`]: {
          body: { ...RESERVATION, status, stays: [{ ...STAY, status: status === 'no_show' ? 'no_show' : 'expected' }] },
        },
      }),
    );
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByText('Petar Petrović')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Štampaj potvrdu' })).toBeNull();
  });

  // A confirmed reservation where one stay became a no-show (closing the day): the view still lists that stay with its
  // own totalMinor, and the reservation's totalMinor counts it. The confirmation prints only the stays that are not
  // no-show or cancelled, and its total is the sum of those stays alone: 20.000,00 here, not the 35.000,00 of the view.
  // Mutation: print r.totalMinor, or drop the no_show filter on the stays, and this fails.
  it('a no-show stay of a confirmed reservation is neither printed nor counted in the total', async () => {
    const noShow = { ...STAY, id: 's2', arrival: '2026-11-01', departure: '2026-11-02', status: 'no_show', totalMinor: 1_500_000 };
    mockFetch(
      routes('VALID', {
        [`GET /api/reservations/${RES}`]: { body: { ...RESERVATION, stays: [noShow, STAY], totalMinor: 3_500_000 } },
      }),
    );
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Štampaj potvrdu' }));
    const doc = screen.getByRole('article');
    expect(within(doc).getByRole('region', { name: 'Boravak 5.11.2026 – 7.11.2026' })).toBeInTheDocument();
    expect(within(doc).queryByRole('region', { name: 'Boravak 1.11.2026 – 2.11.2026' })).toBeNull();
    expect(within(doc).getByText('20.000,00 RSD')).toBeInTheDocument();
    expect(doc).not.toHaveTextContent('35.000,00');
  });

  // Under a suspension GET /reservations/:id answers the in-house view only: no note field, names only. The
  // confirmation and the note editor are not offered on it.
  // Mutation: drop "'note' in r" from canPrintConfirmation (or the same check in ReservationNote) and this fails.
  it('the in-house view of a suspended licence offers neither the confirmation nor the editor', async () => {
    const { note: _note, propertyName: _propertyName, ...inHouse } = RESERVATION;
    mockFetch(
      routes(
        'EXPIRED',
        {
          [`GET /api/reservations/${RES}`]: {
            body: { ...inHouse, holder: { id: 'g', firstName: 'Petar', lastName: 'Petrović', language: 'sr' }, stays: [{ ...STAY, status: 'in_house' }] },
          },
          'GET /api/unit-types': apiError(403, 'licence_suspended'),
          'GET /api/units': apiError(403, 'licence_suspended'),
          'GET /api/business-day': apiError(403, 'licence_suspended'),
        },
        { subscriptionStatus: 'suspended' },
      ),
    );
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByRole('button', { name: 'Odjavi gosta' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Štampaj potvrdu' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Izmeni napomenu' })).toBeNull();
  });
});
