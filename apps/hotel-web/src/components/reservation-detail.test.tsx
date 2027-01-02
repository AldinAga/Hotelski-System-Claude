import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { apiError, mockFetch, type Reply } from '@/test/fetch-mock';
import { AppShell } from './app-shell';
import { SUSPENDED_TEXT } from './licence-banner';
import { ReservationDetail } from './reservation-detail';

const RES = '55555555-5555-4555-8555-555555555555';
const TYPE = { id: '11111111-1111-4111-8111-111111111111', code: 'DBL', name: { sr: 'Dvokrevetna' }, capacity: 2, beds: null, description: null, active: true };

const RESERVATION = {
  id: RES,
  number: 'R-2026-000001',
  status: 'confirmed',
  source: 'front_desk',
  channel: null,
  externalId: null,
  guarantee: null,
  note: null,
  version: 2,
  createdAt: '2026-11-01T09:00:00.000Z',
  holder: { id: 'g', firstName: 'Petar', lastName: 'Petrović', email: null, phone: null, language: 'sr' },
  stays: [
    {
      id: 's1',
      unitTypeId: TYPE.id,
      unitId: null,
      // Starts before any calendar range that clipped it: the real dates are here.
      arrival: '2026-10-28',
      departure: '2026-11-03',
      adults: 2,
      children: 0,
      ratePlanId: 'p',
      status: 'expected',
      nights: [],
      totalMinor: 6_000_000,
      guests: [],
    },
  ],
  totalMinor: 6_000_000,
};

function routes(state: string, extra: Record<string, unknown> = {}) {
  return {
    'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state } },
    [`GET /api/reservations/${RES}`]: { body: RESERVATION },
    'GET /api/unit-types': { body: [TYPE] },
    'GET /api/units': { body: [] },
    'GET /api/business-day': { body: { day: '2026-10-28' } },
    [`GET /api/reservations/${RES}/messages`]: { body: [] },
    ...extra,
  } as Parameters<typeof mockFetch>[0];
}

const ETURISTA_LICENCE = { activated: true, modules: ['hotel.core', 'hotel.eturista'], limits: {}, state: 'VALID' };
const ETURISTA_GUEST = { ...RESERVATION.holder, note: null, eturistaStatus: 'pending', isPrimary: true };
const RESERVATION_WITH_GUEST = {
  ...RESERVATION,
  stays: [{ ...RESERVATION.stays[0], guests: [ETURISTA_GUEST] }],
};

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
  window.history.replaceState(null, '', `/rezervacije/${RES}`);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ReservationDetail', () => {
  it('shows the real stay dates and cancels with the current version after confirming', async () => {
    const calls = mockFetch(routes('VALID', { [`POST /api/reservations/${RES}/cancel`]: { body: { id: RES, status: 'cancelled', version: 3 } } }));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByText('28.10.2026 – 3.11.2026')).toBeInTheDocument();
    expect(screen.getByText('Ukupno: 60.000,00 RSD')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Otkaži rezervaciju' }));
    await user.click(screen.getByRole('button', { name: 'Da, otkaži' }));
    await vi.waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')).toEqual({
      method: 'POST',
      url: `/api/reservations/${RES}/cancel`,
      body: { version: 2 },
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Rezervacija je otkazana.');
  });

  // Mutation: render StayGuests without onChanged: the reservation is not read again and the holder line at the top
  // still says Petar Petrović after the correction; this test fails.
  it('a corrected guest is read again, so the holder line follows', async () => {
    const petar = { ...RESERVATION.holder, note: null, isPrimary: true };
    const withGuest = { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], guests: [petar] }] };
    // The server answers with the new name only after the PATCH, however often the page reads before it.
    let saved = false;
    let readsAfter = 0;
    const calls = mockFetch(
      routes('VALID', {
        [`GET /api/reservations/${RES}`]: () => {
          if (!saved) return { body: withGuest };
          readsAfter += 1;
          return { body: { ...withGuest, holder: { ...withGuest.holder, firstName: 'Pera' }, stays: [{ ...withGuest.stays[0], guests: [{ ...petar, firstName: 'Pera' }] }] } };
        },
        'PATCH /api/guests/g': () => {
          saved = true;
          return { body: { ...RESERVATION.holder, note: null, firstName: 'Pera' } };
        },
      }),
    );
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Izmeni podatke: Petar Petrović' }));
    const form = screen.getByRole('form', { name: 'Izmena gosta Petar Petrović' });
    await user.clear(within(form).getByLabelText('Ime'));
    await user.type(within(form).getByLabelText('Ime'), 'Pera');
    await user.click(within(form).getByRole('button', { name: 'Sačuvaj' }));
    await vi.waitFor(() => expect(readsAfter).toBeGreaterThan(0));
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({ method: 'PATCH', url: '/api/guests/g', body: { firstName: 'Pera' } });
    // The holder line and the guest row; without the re-read only the row would say it.
    await vi.waitFor(() => expect(screen.getAllByText('Pera Petrović').length).toBeGreaterThanOrEqual(2));
    expect(screen.queryByText('Petar Petrović')).toBeNull();
  });

  it('updates the same guest in both stays and ignores a reservation read started before the identity save', async () => {
    const withTwoStays = {
      ...RESERVATION_WITH_GUEST,
      stays: [RESERVATION_WITH_GUEST.stays[0], {
        ...RESERVATION.stays[0], id: 's2', arrival: '2026-11-04', departure: '2026-11-05',
        guests: [{ ...ETURISTA_GUEST, isPrimary: false, eturistaStatus: 'failed' }],
      }],
    };
    let releaseOldRead!: () => void;
    const oldRead = new Promise<void>((resolve) => { releaseOldRead = resolve; });
    let reads = 0;
    mockFetch(routes('VALID', {
      'GET /api/licence': { body: ETURISTA_LICENCE },
      [`GET /api/reservations/${RES}`]: async () => {
        reads += 1;
        if (reads === 1) return { body: withTwoStays };
        if (reads === 2) {
          await oldRead;
          return { body: withTwoStays };
        }
        return apiError(503, 'unavailable');
      },
      'PATCH /api/guests/g': ({ body }) => {
        const { phone, documentType, documentNumber } = body as { phone?: string; documentType?: string; documentNumber?: string };
        return { body: {
          ...RESERVATION.holder, phone: phone ?? '123', note: null, documentType,
          documentNumberSet: Boolean(documentNumber), documentNumberLast4: documentNumber?.slice(-4) ?? null,
        } };
      },
    }));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    const first = within(await screen.findByRole('listitem', { name: 'Boravak 28.10.2026 – 3.11.2026' }));
    const second = within(screen.getByRole('listitem', { name: 'Boravak 4.11.2026 – 5.11.2026' }));
    try {
      await user.click(first.getByRole('button', { name: 'Izmeni podatke: Petar Petrović' }));
      const contact = within(first.getByRole('form', { name: 'Izmena gosta Petar Petrović' }));
      await user.type(contact.getByLabelText('Telefon'), '123');
      await user.click(contact.getByRole('button', { name: 'Sačuvaj' }));
      await vi.waitFor(() => expect(reads).toBe(2));

      await user.click(first.getByRole('button', { name: 'Podaci za e-Turistu: Petar Petrović' }));
      const dialog = within(screen.getByRole('dialog'));
      await user.selectOptions(dialog.getByLabelText('Vrsta dokumenta'), 'passport');
      await user.type(dialog.getByLabelText('Broj dokumenta'), 'TEST-00001234');
      await user.click(dialog.getByRole('button', { name: 'Sačuvaj' }));
      expect(await first.findByText('Dokument: Pasoš ••••1234')).toBeInTheDocument();
      expect(second.getByText('Dokument: Pasoš ••••1234')).toBeInTheDocument();
    } finally {
      await act(async () => { releaseOldRead(); });
    }
    expect(first.getByText('Dokument: Pasoš ••••1234')).toBeInTheDocument();
    expect(second.getByText('Dokument: Pasoš ••••1234')).toBeInTheDocument();
    expect(first.getByText('Nosilac')).toBeInTheDocument();
    expect(second.queryByText('Nosilac')).toBeNull();
    expect(second.getByText('e-Turista prijava: neuspelo')).toBeInTheDocument();
  });

  it('applies a delayed change of primary guest without restoring that guest’s previous identity', async () => {
    const secondGuest = { ...ETURISTA_GUEST, isPrimary: false, eturistaStatus: 'failed' };
    const primary = { ...ETURISTA_GUEST, id: 'g2', firstName: 'Ana', lastName: 'Anić' };
    const withTwoStays = {
      ...RESERVATION_WITH_GUEST,
      stays: [RESERVATION_WITH_GUEST.stays[0], {
        ...RESERVATION.stays[0], id: 's2', arrival: '2026-11-04', departure: '2026-11-05',
        guests: [primary, secondGuest],
      }],
    };
    const saved = { ...RESERVATION.holder, note: null, documentType: 'passport', documentNumberSet: true, documentNumberLast4: '1234' };
    let releaseList!: () => void;
    const delayedList = new Promise<void>((resolve) => { releaseList = resolve; });
    let identitySaved = false;
    const calls = mockFetch(routes('VALID', {
      'GET /api/licence': { body: ETURISTA_LICENCE },
      [`GET /api/reservations/${RES}`]: () => {
        if (!identitySaved) return { body: withTwoStays };
        return { body: {
          ...withTwoStays,
          note: 'Napomena posle osvežavanja',
          stays: withTwoStays.stays.map((stay) => ({
            ...stay, guests: stay.guests.map((guest) => guest.id === saved.id ? { ...guest, ...saved } : guest),
          })),
        } };
      },
      'POST /api/stays/s2/guests/g/primary': async () => {
        await delayedList;
        return { body: [{ ...secondGuest, isPrimary: true }, { ...primary, isPrimary: false }] };
      },
      'PATCH /api/guests/g': () => {
        identitySaved = true;
        return { body: saved };
      },
    }));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    const first = within(await screen.findByRole('listitem', { name: 'Boravak 28.10.2026 – 3.11.2026' }));
    const second = within(screen.getByRole('listitem', { name: 'Boravak 4.11.2026 – 5.11.2026' }));
    try {
      const makePrimary = second.getByRole('button', { name: 'Postavi kao nosioca: Petar Petrović' });
      await vi.waitFor(() => expect(makePrimary).toBeEnabled());
      await user.click(makePrimary);
      expect(calls.some((call) => call.url === '/api/stays/s2/guests/g/primary')).toBe(true);

      await user.click(first.getByRole('button', { name: 'Podaci za e-Turistu: Petar Petrović' }));
      const dialog = within(screen.getByRole('dialog'));
      await user.selectOptions(dialog.getByLabelText('Vrsta dokumenta'), 'passport');
      await user.type(dialog.getByLabelText('Broj dokumenta'), 'TEST-00001234');
      await user.click(dialog.getByRole('button', { name: 'Sačuvaj' }));
      await screen.findByText('Napomena posle osvežavanja');
      expect(second.getByText('Dokument: Pasoš ••••1234')).toBeInTheDocument();
    } finally {
      await act(async () => { releaseList(); });
    }
    const sharedGuest = within(second.getByRole('listitem', { name: 'Petar Petrović' }));
    expect(await sharedGuest.findByText('Nosilac')).toBeInTheDocument();
    expect(sharedGuest.getByText('Dokument: Pasoš ••••1234')).toBeInTheDocument();
    expect(sharedGuest.getByText('e-Turista prijava: neuspelo')).toBeInTheDocument();
    expect(first.getByText('Dokument: Pasoš ••••1234')).toBeInTheDocument();
  });

  it('disables guest editing during the licence read and shows the server refusal if editing is attempted after the read fails', async () => {
    let releaseLicence!: () => void;
    const licenceRead = new Promise<void>((resolve) => { releaseLicence = resolve; });
    mockFetch(routes('VALID', {
      'GET /api/licence': async () => {
        await licenceRead;
        return apiError(503, 'unavailable');
      },
      [`GET /api/reservations/${RES}`]: { body: RESERVATION_WITH_GUEST },
      'PATCH /api/guests/g': apiError(403, 'licence_suspended'),
    }));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    const edit = await screen.findByRole('button', { name: 'Izmeni podatke: Petar Petrović' });
    try {
      expect(edit).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Dodaj gosta' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Podaci za e-Turistu: Petar Petrović' })).toBeDisabled();
      expect(screen.getByText('Provera statusa licence je u toku.')).toBeInTheDocument();
    } finally {
      await act(async () => { releaseLicence(); });
    }
    expect(edit).toBeEnabled();
    expect(screen.queryByText('Provera statusa licence je u toku.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Podaci za e-Turistu: Petar Petrović' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText('Adresa'), 'Primer 1');
    await user.click(dialog.getByRole('button', { name: 'Sačuvaj' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Pretplata je suspendovana ili otkazana.');
  });

  // Mutation: drop `stale` from useLicenceAccess (use-read-only.ts): the suspended snapshot stays in force after the
  // failed refresh and the edit button stays disabled.
  it('a failed licence refresh after a locked snapshot lets reception try the save again', async () => {
    // Not a call counter: other components on the page read /licence too. The answer follows this switch.
    let failing = false;
    let failedReads = 0;
    mockFetch(routes('VALID', {
      'GET /api/licence': () => {
        if (!failing) return { body: { ...ETURISTA_LICENCE, state: 'EXPIRED', expiryMode: 'safe_mode', subscriptionStatus: 'suspended' } };
        failedReads += 1;
        return apiError(503, 'unavailable');
      },
      [`GET /api/reservations/${RES}`]: { body: RESERVATION_WITH_GUEST },
    }));
    render(<ReservationDetail id={RES} />);
    const edit = await screen.findByRole('button', { name: 'Izmeni podatke: Petar Petrović' });
    await vi.waitFor(() => expect(edit).toBeDisabled());
    failing = true;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await vi.waitFor(() => expect(failedReads).toBeGreaterThan(0));
    await vi.waitFor(() => expect(edit).toBeEnabled());
  });

  // Mutation: replace the whole guest list with the delayed response (the old `{ ...stay, guests }`): the departure
  // report that the read opened goes back to not_required and its badge disappears.
  it('a delayed primary-guest response does not hide a departure report that a newer read opened', async () => {
    const guest = { ...ETURISTA_GUEST, eturistaStatus: 'sent', eturistaOutStatus: 'not_required' };
    const other = { ...ETURISTA_GUEST, id: 'g2', firstName: 'Ana', lastName: 'Anić', isPrimary: false, eturistaStatus: 'not_required', eturistaOutStatus: 'not_required' };
    const withTwo = { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], guests: [guest, other] }] };
    const saved = { ...RESERVATION.holder, note: null, documentType: 'passport', documentNumberSet: true, documentNumberLast4: '1234' };
    let releaseList!: () => void;
    const delayedList = new Promise<void>((resolve) => { releaseList = resolve; });
    let identitySaved = false;
    mockFetch(routes('VALID', {
      'GET /api/licence': { body: ETURISTA_LICENCE },
      [`GET /api/reservations/${RES}`]: () => {
        if (!identitySaved) return { body: withTwo };
        // After the save the server shows the departure report as opened (a check-out happened meanwhile).
        return { body: { ...withTwo, stays: [{ ...withTwo.stays[0], guests: [{ ...guest, ...saved, eturistaOutStatus: 'pending' }, other] }] } };
      },
      [`POST /api/stays/${RESERVATION.stays[0].id}/guests/g2/primary`]: async () => {
        await delayedList;
        return { body: [{ ...guest, isPrimary: false }, { ...other, isPrimary: true }] };
      },
      'PATCH /api/guests/g': () => {
        identitySaved = true;
        return { body: saved };
      },
    }));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    const stay = within(await screen.findByRole('listitem', { name: 'Boravak 28.10.2026 – 3.11.2026' }));
    try {
      const makePrimary = await stay.findByRole('button', { name: 'Postavi kao nosioca: Ana Anić' });
      await vi.waitFor(() => expect(makePrimary).toBeEnabled());
      await user.click(makePrimary);
      const edit = stay.getByRole('button', { name: 'Podaci za e-Turistu: Petar Petrović' });
      await vi.waitFor(() => expect(edit).toBeEnabled());
      await user.click(edit);
      const dialog = within(screen.getByRole('dialog'));
      await user.selectOptions(dialog.getByLabelText('Vrsta dokumenta'), 'passport');
      await user.type(dialog.getByLabelText('Broj dokumenta'), 'TEST-00001234');
      await user.click(dialog.getByRole('button', { name: 'Sačuvaj' }));
      expect(await stay.findByText('e-Turista odjava: čeka')).toBeInTheDocument();
    } finally {
      await act(async () => { releaseList(); });
    }
    const ana = within(stay.getByRole('listitem', { name: 'Ana Anić' }));
    expect(await ana.findByText('Nosilac')).toBeInTheDocument();
    expect(stay.getByText('e-Turista odjava: čeka')).toBeInTheDocument();
  });

  // Mutation: in load(), use the list response as it is (drop the `newer` merge): the list arrives while the newer read is
  // still running, and the read's departure report status is lost.
  it('a primary-guest response that arrives before a newer read ends still takes the read\'s report statuses', async () => {
    const guest = { ...ETURISTA_GUEST, eturistaStatus: 'sent', eturistaOutStatus: 'not_required' };
    const other = { ...ETURISTA_GUEST, id: 'g2', firstName: 'Ana', lastName: 'Anić', isPrimary: false, eturistaStatus: 'not_required', eturistaOutStatus: 'not_required' };
    const withTwo = { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], guests: [guest, other] }] };
    const saved = { ...RESERVATION.holder, note: null, documentType: 'passport', documentNumberSet: true, documentNumberLast4: '1234' };
    let releaseList!: () => void;
    const delayedList = new Promise<void>((resolve) => { releaseList = resolve; });
    let releaseRead!: () => void;
    const delayedRead = new Promise<void>((resolve) => { releaseRead = resolve; });
    let identitySaved = false;
    let newerReadStarted = false;
    mockFetch(routes('VALID', {
      'GET /api/licence': { body: ETURISTA_LICENCE },
      [`GET /api/reservations/${RES}`]: async () => {
        if (!identitySaved) return { body: withTwo };
        newerReadStarted = true;
        await delayedRead;
        return { body: { ...withTwo, stays: [{ ...withTwo.stays[0], guests: [{ ...guest, ...saved, eturistaOutStatus: 'pending' }, other] }] } };
      },
      [`POST /api/stays/${RESERVATION.stays[0].id}/guests/g2/primary`]: async () => {
        await delayedList;
        return { body: [{ ...guest, isPrimary: false }, { ...other, isPrimary: true }] };
      },
      'PATCH /api/guests/g': () => {
        identitySaved = true;
        return { body: saved };
      },
    }));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    const stay = within(await screen.findByRole('listitem', { name: 'Boravak 28.10.2026 – 3.11.2026' }));
    try {
      const makePrimary = await stay.findByRole('button', { name: 'Postavi kao nosioca: Ana Anić' });
      await vi.waitFor(() => expect(makePrimary).toBeEnabled());
      await user.click(makePrimary);
      const edit = stay.getByRole('button', { name: 'Podaci za e-Turistu: Petar Petrović' });
      await vi.waitFor(() => expect(edit).toBeEnabled());
      await user.click(edit);
      const dialog = within(screen.getByRole('dialog'));
      await user.selectOptions(dialog.getByLabelText('Vrsta dokumenta'), 'passport');
      await user.type(dialog.getByLabelText('Broj dokumenta'), 'TEST-00001234');
      await user.click(dialog.getByRole('button', { name: 'Sačuvaj' }));
      await vi.waitFor(() => expect(newerReadStarted).toBe(true));
      // The list answers now, while the newer read is still running.
      await act(async () => { releaseList(); });
      expect(await within(stay.getByRole('listitem', { name: 'Ana Anić' })).findByText('Nosilac')).toBeInTheDocument();
    } finally {
      await act(async () => { releaseRead(); });
    }
    expect(await stay.findByText('e-Turista odjava: čeka')).toBeInTheDocument();
    expect(within(stay.getByRole('listitem', { name: 'Ana Anić' })).getByText('Nosilac')).toBeInTheDocument();
  });

  it('keeps a successful primary change when a refresh from an identity save returns later', async () => {
    const primary = { ...ETURISTA_GUEST, id: 'g2', firstName: 'Ana', lastName: 'Anić' };
    const sharedGuest = { ...ETURISTA_GUEST, isPrimary: false };
    const withTwoStays = {
      ...RESERVATION_WITH_GUEST,
      stays: [RESERVATION_WITH_GUEST.stays[0], {
        ...RESERVATION.stays[0], id: 's2', arrival: '2026-11-04', departure: '2026-11-05',
        guests: [primary, sharedGuest],
      }],
    };
    const saved = { ...RESERVATION.holder, note: null, documentType: 'passport', documentNumberSet: true, documentNumberLast4: '1234' };
    let releaseRefresh!: () => void;
    const refresh = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    let reads = 0;
    mockFetch(routes('VALID', {
      'GET /api/licence': { body: ETURISTA_LICENCE },
      [`GET /api/reservations/${RES}`]: async () => {
        reads += 1;
        if (reads === 1) return { body: withTwoStays };
        const snapshot = {
          ...withTwoStays,
          note: 'Napomena posle osvežavanja',
          stays: withTwoStays.stays.map((stay) => ({
            ...stay, guests: stay.guests.map((guest) => guest.id === saved.id ? { ...guest, ...saved } : guest),
          })),
        };
        await refresh;
        return { body: snapshot };
      },
      'PATCH /api/guests/g': { body: saved },
      'POST /api/stays/s2/guests/g/primary': { body: [{ ...sharedGuest, ...saved, isPrimary: true }, { ...primary, isPrimary: false }] },
    }));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    const first = within(await screen.findByRole('listitem', { name: 'Boravak 28.10.2026 – 3.11.2026' }));
    const second = within(screen.getByRole('listitem', { name: 'Boravak 4.11.2026 – 5.11.2026' }));
    const petar = () => within(second.getByRole('listitem', { name: 'Petar Petrović' }));
    try {
      const edit = first.getByRole('button', { name: 'Podaci za e-Turistu: Petar Petrović' });
      await vi.waitFor(() => expect(edit).toBeEnabled());
      await user.click(edit);
      const dialog = within(screen.getByRole('dialog'));
      await user.selectOptions(dialog.getByLabelText('Vrsta dokumenta'), 'passport');
      await user.type(dialog.getByLabelText('Broj dokumenta'), 'TEST-00001234');
      await user.click(dialog.getByRole('button', { name: 'Sačuvaj' }));
      await vi.waitFor(() => expect(reads).toBe(2));

      await user.click(second.getByRole('button', { name: 'Postavi kao nosioca: Petar Petrović' }));
      expect(await petar().findByText('Nosilac')).toBeInTheDocument();
    } finally {
      await act(async () => { releaseRefresh(); });
    }
    await screen.findByText('Napomena posle osvežavanja');
    expect(petar().getByText('Nosilac')).toBeInTheDocument();
    expect(petar().getByText('Dokument: Pasoš ••••1234')).toBeInTheDocument();
    expect(within(second.getByRole('listitem', { name: 'Ana Anić' })).queryByText('Nosilac')).toBeNull();
  });

  it.each([
    ['a suspension', { ...ETURISTA_LICENCE, state: 'EXPIRED', expiryMode: 'safe_mode', subscriptionStatus: 'suspended' }, 'Pretplata je suspendovana.'],
    ['an invalid licence with no modules', { ...ETURISTA_LICENCE, state: 'INVALID', modules: [], reason: 'clock_rollback' }, 'Licenca nije ispravna.'],
  ] as const)('locks an open identity dialog when the signed-in shell reads %s', async (_state, nextLicence, reason) => {
    let licenceReply: Reply = { body: ETURISTA_LICENCE };
    const calls = mockFetch(routes('VALID', {
      'GET /api/licence': () => licenceReply,
      'GET /api/auth/me': { body: { role: 'receptionist' } },
      [`GET /api/reservations/${RES}`]: { body: RESERVATION_WITH_GUEST },
    }));
    const user = userEvent.setup();
    render(<AppShell><ReservationDetail id={RES} /></AppShell>);
    const edit = await screen.findByRole('button', { name: 'Podaci za e-Turistu: Petar Petrović' });
    await vi.waitFor(() => expect(edit).toBeEnabled());
    await user.click(edit);
    const dialog = within(screen.getByRole('dialog'));
    const address = dialog.getByLabelText('Adresa');
    await user.type(address, 'Primer 1');
    const save = dialog.getByRole('button', { name: 'Sačuvaj' });

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      licenceReply = apiError(503, 'unavailable');
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(save).toBeEnabled();

      licenceReply = { body: nextLicence };
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      if (nextLicence.state === 'EXPIRED') expect(screen.getByText(SUSPENDED_TEXT, { exact: false })).toBeInTheDocument();
      expect(screen.getByRole('dialog')).toContainElement(address);
      expect(dialog.getByText(reason)).toBeInTheDocument();
      expect(address).toBeDisabled();
      expect(address).toHaveValue('Primer 1');
      expect(save).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Izmeni podatke: Petar Petrović' })).toBeDisabled();
      if (nextLicence.state === 'EXPIRED') expect(edit).toBeDisabled();
      else expect(edit).not.toBeInTheDocument();
      await user.click(save);
      expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
    } finally {
      visibility.mockRestore();
    }
  });

  it('a stale version shows the dictionary message', async () => {
    mockFetch(routes('VALID', { [`POST /api/reservations/${RES}/cancel`]: apiError(409, 'version_conflict', 'x', { version: 3 }) }));
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Otkaži rezervaciju' }));
    await user.click(screen.getByRole('button', { name: 'Da, otkaži' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Rezervaciju je u međuvremenu neko izmenio. Osvežite prikaz i pokušajte ponovo.',
    );
  });

  // Suspended subscription: reservation.view, unit.view and business_day.view are locked (licence_suspended).
  it('a suspended subscription shows its message instead of a blank page or a raw error', async () => {
    mockFetch(
      routes('EXPIRED', {
        [`GET /api/reservations/${RES}`]: apiError(403, 'licence_suspended'),
        'GET /api/unit-types': apiError(403, 'licence_suspended'),
        'GET /api/units': apiError(403, 'licence_suspended'),
        'GET /api/business-day': apiError(403, 'licence_suspended'),
      }),
    );
    render(<ReservationDetail id={RES} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Pretplata je suspendovana ili otkazana. Obratite se podršci.');
    expect(alert).not.toHaveTextContent(/licence_suspended|403/);
    expect(screen.queryByText('Učitavanje…')).toBeNull();
  });

  describe("the guests' e-Turista fields follow hotel.eturista (owner decision W1)", () => {
    const GUEST = { id: 'g7', firstName: 'Ana', lastName: 'Anić', email: null, phone: null, language: 'sr', note: null, isPrimary: true };
    const withGuest = { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], guests: [GUEST] }] };
    const withModules = (modules: string[]) =>
      mockFetch(
        routes('VALID', {
          'GET /api/licence': { body: { activated: true, modules, limits: {}, state: 'VALID' } },
          [`GET /api/reservations/${RES}`]: { body: withGuest },
        }),
      );

    it('with the module each guest has "Podaci za e-Turistu"', async () => {
      withModules(['hotel.core', 'hotel.eturista']);
      render(<ReservationDetail id={RES} />);
      expect(await screen.findByRole('button', { name: 'Podaci za e-Turistu: Ana Anić' })).toBeInTheDocument();
    });

    // Mutation: pass eturista={true} (or drop the eturista check in StayGuests) -> the button shows without the module.
    it('without the module the button is not there', async () => {
      const calls = withModules(['hotel.core']);
      render(<ReservationDetail id={RES} />);
      await screen.findByRole('listitem', { name: 'Ana Anić' });
      // Both licence reads (mode and modules) have answered before the absence is checked.
      await vi.waitFor(() => expect(calls.filter((c) => c.url === '/api/licence').length).toBeGreaterThanOrEqual(2));
      await act(() => new Promise<void>((r) => setTimeout(r, 20)));
      expect(screen.queryByRole('button', { name: /Podaci za e-Turistu/ })).toBeNull();
    });
  });

  it('a one-night stay reads "1 noć", a longer one "6 noći"', async () => {
    const oneNight = { ...RESERVATION.stays[0], id: 's2', arrival: '2026-11-10', departure: '2026-11-11', totalMinor: 1_000_000 };
    mockFetch(
      routes('VALID', { [`GET /api/reservations/${RES}`]: { body: { ...RESERVATION, stays: [RESERVATION.stays[0], oneNight] } } }),
    );
    render(<ReservationDetail id={RES} />);
    const one = await screen.findByRole('listitem', { name: 'Boravak 10.11.2026 – 11.11.2026' });
    expect(one).toHaveTextContent(/^.*1 noć · /);
    expect(one).not.toHaveTextContent('noći');
    expect(screen.getByRole('listitem', { name: 'Boravak 28.10.2026 – 3.11.2026' })).toHaveTextContent('6 noći');
  });

  describe('moving a stay to another unit (final review, Important 2)', () => {
    const OTHER_TYPE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const unit = (id: string, name: string, unitTypeId: string | null, active = true) => ({
      id,
      name,
      unitTypeId,
      address: null,
      municipality: null,
      eturistaObjectId: null,
      active,
      cleanliness: 'clean',
    });
    const U101 = unit('u101', 'Soba 101', TYPE.id);
    const U102 = unit('u102', 'Soba 102', TYPE.id);
    const U103 = unit('u103', 'Soba 103', TYPE.id, false);
    const U201 = unit('u201', 'Apartman 201', OTHER_TYPE);
    const U301 = unit('u301', 'Bez tipa 301', null);
    const UNITS = [U101, U102, U103, U201, U301];
    const assigned = { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], unitId: U101.id }] };

    function moveRoutes(reservation: unknown, extra: Record<string, unknown> = {}, state = 'VALID') {
      return routes(state, {
        [`GET /api/reservations/${RES}`]: { body: reservation },
        'GET /api/units': { body: UNITS },
        ...extra,
      });
    }

    const stayItem = () => screen.findByRole('listitem', { name: 'Boravak 28.10.2026 – 3.11.2026' });

    it('offers only active units of the stay type and moves it with the version the screen read', async () => {
      const calls = mockFetch(
        moveRoutes(assigned, { 'POST /api/stays/s1/assign-unit': { body: { stayId: 's1', unitId: U102.id, version: 3 } } }),
      );
      const user = userEvent.setup();
      render(<ReservationDetail id={RES} />);
      const item = await stayItem();
      const select = within(item).getByRole('combobox', { name: 'Jedinica' });
      const options = within(select)
        .getAllByRole('option')
        .map((o) => o.textContent);
      expect(options).toEqual(['Soba 101', 'Soba 102']);
      expect(select).toHaveValue(U101.id);
      // Nothing to send while the current unit is selected.
      expect(within(item).getByRole('button', { name: 'Premesti' })).toBeDisabled();

      await user.selectOptions(select, U102.id);
      await user.click(within(item).getByRole('button', { name: 'Premesti' }));
      await vi.waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
      expect(calls.find((c) => c.method === 'POST')).toEqual({
        method: 'POST',
        url: '/api/stays/s1/assign-unit',
        body: { unitId: U102.id, version: 2 },
      });
      expect(await screen.findByRole('status')).toHaveTextContent('Boravak je premešten na jedinicu Soba 102.');
      // The page reads the reservation again (new version, new unit).
      expect(calls.filter((c) => c.url === `/api/reservations/${RES}`)).toHaveLength(2);
    });

    it('an unassigned typed stay gets a unit the same way ("Dodeli")', async () => {
      const calls = mockFetch(
        moveRoutes(RESERVATION, { 'POST /api/stays/s1/assign-unit': { body: { stayId: 's1', unitId: U101.id, version: 3 } } }),
      );
      const user = userEvent.setup();
      render(<ReservationDetail id={RES} />);
      const item = await stayItem();
      const select = within(item).getByRole('combobox', { name: 'Jedinica' });
      expect(select).toHaveValue('');
      await user.selectOptions(select, U101.id);
      await user.click(within(item).getByRole('button', { name: 'Dodeli' }));
      await vi.waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ unitId: U101.id, version: 2 });
    });

    it('version_conflict: the dictionary message, and the reservation is read again', async () => {
      const calls = mockFetch(
        moveRoutes(assigned, { 'POST /api/stays/s1/assign-unit': apiError(409, 'version_conflict', 'x', { version: 3 }) }),
      );
      const user = userEvent.setup();
      render(<ReservationDetail id={RES} />);
      const item = await stayItem();
      await user.selectOptions(within(item).getByRole('combobox', { name: 'Jedinica' }), U102.id);
      await user.click(within(item).getByRole('button', { name: 'Premesti' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Rezervaciju je u međuvremenu neko izmenio. Osvežite prikaz i pokušajte ponovo.',
      );
      await vi.waitFor(() => expect(calls.filter((c) => c.url === `/api/reservations/${RES}`)).toHaveLength(2));
      // The error stays visible after the reload.
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    it('a unit taken for those nights shows unit_taken', async () => {
      mockFetch(moveRoutes(assigned, { 'POST /api/stays/s1/assign-unit': apiError(409, 'unit_taken') }));
      const user = userEvent.setup();
      render(<ReservationDetail id={RES} />);
      const item = await stayItem();
      await user.selectOptions(within(item).getByRole('combobox', { name: 'Jedinica' }), U102.id);
      await user.click(within(item).getByRole('button', { name: 'Premesti' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Jedinica je već zauzeta u tom periodu.');
    });

    // Mutation check: sending an in-house move to assign-unit again (the old code) fails the first two tests
    // (wrong URL, the 409 stay_in_house_use_move text instead of the move-unit one); sending an expected stay
    // to move-unit fails the third.
    describe('guest in the house uses move-unit', () => {
      const inHouse = { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], unitId: U101.id, status: 'in_house' }] };

      it('calls move-unit (not assign-unit) with unitId and version, then reads the page again', async () => {
        const calls = mockFetch(
          moveRoutes(inHouse, {
            'POST /api/stays/s1/move-unit': {
              body: { stayId: 's1', fromUnitId: U101.id, toUnitId: U102.id, effectiveDay: '2026-10-28', version: 3, targetCleanliness: 'clean' },
            },
          }),
        );
        const user = userEvent.setup();
        render(<ReservationDetail id={RES} />);
        const item = await stayItem();
        await user.selectOptions(within(item).getByRole('combobox', { name: 'Jedinica' }), U102.id);
        await user.click(within(item).getByRole('button', { name: 'Premesti' }));
        await vi.waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
        const posts = calls.filter((c) => c.method === 'POST');
        expect(posts).toEqual([{ method: 'POST', url: '/api/stays/s1/move-unit', body: { unitId: U102.id, version: 2 } }]);
        expect(await screen.findByRole('status')).toHaveTextContent('Boravak je premešten na jedinicu Soba 102.');
        expect(calls.filter((c) => c.url === `/api/reservations/${RES}`)).toHaveLength(2);
      });

      it('a dirty target unit is allowed, and the notice says it is dirty (a clean one says nothing of the kind)', async () => {
        const answer = (targetCleanliness: string) => ({
          body: { stayId: 's1', fromUnitId: U101.id, toUnitId: U102.id, effectiveDay: '2026-10-28', version: 3, targetCleanliness },
        });
        const user = userEvent.setup();
        mockFetch(moveRoutes(inHouse, { 'POST /api/stays/s1/move-unit': answer('dirty') }));
        const dirty = render(<ReservationDetail id={RES} />);
        let item = await stayItem();
        await user.selectOptions(within(item).getByRole('combobox', { name: 'Jedinica' }), U102.id);
        await user.click(within(item).getByRole('button', { name: 'Premesti' }));
        expect(await screen.findByRole('status')).toHaveTextContent(
          'Boravak je premešten na jedinicu Soba 102. Jedinica je prljava, još nije očišćena.',
        );
        dirty.unmount();

        mockFetch(moveRoutes(inHouse, { 'POST /api/stays/s1/move-unit': answer('clean') }));
        render(<ReservationDetail id={RES} />);
        item = await stayItem();
        await user.selectOptions(within(item).getByRole('combobox', { name: 'Jedinica' }), U102.id);
        await user.click(within(item).getByRole('button', { name: 'Premesti' }));
        const notice = await screen.findByRole('status');
        expect(notice).toHaveTextContent('Boravak je premešten na jedinicu Soba 102.');
        expect(notice).not.toHaveTextContent('prljava');
      });

      it('shows a 409 business error in the alert, in Serbian', async () => {
        mockFetch(moveRoutes(inHouse, { 'POST /api/stays/s1/move-unit': apiError(409, 'unit_taken') }));
        const user = userEvent.setup();
        render(<ReservationDetail id={RES} />);
        const item = await stayItem();
        await user.selectOptions(within(item).getByRole('combobox', { name: 'Jedinica' }), U102.id);
        await user.click(within(item).getByRole('button', { name: 'Premesti' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Jedinica je već zauzeta u tom periodu.');
      });

      it('stay_not_in_house reads as a move refusal, not as a check-out hint', async () => {
        mockFetch(moveRoutes(inHouse, { 'POST /api/stays/s1/move-unit': apiError(409, 'stay_not_in_house', 'x', { status: 'checked_out' }) }));
        const user = userEvent.setup();
        render(<ReservationDetail id={RES} />);
        const item = await stayItem();
        await user.selectOptions(within(item).getByRole('combobox', { name: 'Jedinica' }), U102.id);
        await user.click(within(item).getByRole('button', { name: 'Premesti' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Jedinica se menja samo prijavljenom gostu. Osvežite prikaz.');
      });
    });

    it('an expected stay with a unit still uses assign-unit', async () => {
      const calls = mockFetch(
        moveRoutes(assigned, { 'POST /api/stays/s1/assign-unit': { body: { stayId: 's1', unitId: U102.id, version: 3 } } }),
      );
      const user = userEvent.setup();
      render(<ReservationDetail id={RES} />);
      const item = await stayItem();
      await user.selectOptions(within(item).getByRole('combobox', { name: 'Jedinica' }), U102.id);
      await user.click(within(item).getByRole('button', { name: 'Premesti' }));
      await vi.waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
      expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toEqual(['/api/stays/s1/assign-unit']);
    });

    it('no unit select for a stay without a type, a cancelled stay, or a cancelled reservation', async () => {
      const untyped = { ...RESERVATION.stays[0], id: 's2', unitTypeId: null, unitId: U301.id, arrival: '2026-11-10', departure: '2026-11-11' };
      const cancelledStay = { ...RESERVATION.stays[0], id: 's3', unitId: U101.id, status: 'cancelled', arrival: '2026-11-12', departure: '2026-11-13' };
      mockFetch(moveRoutes({ ...assigned, stays: [assigned.stays[0], untyped, cancelledStay] }));
      render(<ReservationDetail id={RES} />);
      // Control: the typed, live stay has one.
      expect(within(await stayItem()).getByRole('combobox', { name: 'Jedinica' })).toBeInTheDocument();
      expect(
        within(screen.getByRole('listitem', { name: 'Boravak 10.11.2026 – 11.11.2026' })).queryByRole('combobox'),
      ).toBeNull();
      expect(
        within(screen.getByRole('listitem', { name: 'Boravak 12.11.2026 – 13.11.2026' })).queryByRole('combobox'),
      ).toBeNull();
    });

    it('a confirmed live stay offers Promeni datume, a cancelled reservation does not', async () => {
      mockFetch(moveRoutes(assigned));
      const view = render(<ReservationDetail id={RES} />);
      expect(within(await stayItem()).getByRole('button', { name: 'Promeni datume' })).toBeEnabled();
      view.unmount();

      mockFetch(moveRoutes({ ...assigned, status: 'cancelled' }));
      render(<ReservationDetail id={RES} />);
      expect(within(await stayItem()).queryByRole('button', { name: 'Promeni datume' })).toBeNull();
    });

    it('confirming new dates sends the version the page read and reads the page again', async () => {
      const calls = mockFetch(
        moveRoutes(assigned, {
          'GET /api/stays/s1/change-dates-preview': {
            body: {
              businessDate: '2026-10-28',
              current: { arrival: '2026-10-28', departure: '2026-11-03' },
              proposed: { arrival: '2026-10-28', departure: '2026-11-04' },
              nightsToAdd: [{ night: '2026-11-03', priceMinor: 1_000_000 }],
              nightsToRemove: [],
              postedNights: [],
              deltaMinor: 1_000_000,
            },
          },
          'POST /api/stays/s1/change-dates': { body: { stayId: 's1', arrival: '2026-10-28', departure: '2026-11-04', version: 3, deltaMinor: 1_000_000 } },
        }),
      );
      const user = userEvent.setup();
      render(<ReservationDetail id={RES} />);
      const item = await stayItem();
      await user.click(within(item).getByRole('button', { name: 'Promeni datume' }));
      fireEvent.change(within(item).getByLabelText('Odlazak'), { target: { value: '2026-11-04' } });
      await user.click(within(item).getByRole('button', { name: 'Pregled' }));
      await user.click(await within(item).findByRole('button', { name: 'Potvrdi' }));
      expect(await screen.findByRole('status')).toHaveTextContent('Datumi boravka su promenjeni.');
      expect(calls.filter((c) => c.method === 'POST')).toEqual([
        {
          method: 'POST',
          url: '/api/stays/s1/change-dates',
          body: { arrival: '2026-10-28', departure: '2026-11-04', version: 2 },
        },
      ]);
      expect(calls.filter((c) => c.url === `/api/reservations/${RES}`)).toHaveLength(2);
    });

    it('a cancelled reservation offers no move', async () => {
      mockFetch(moveRoutes({ ...assigned, status: 'cancelled' }));
      render(<ReservationDetail id={RES} />);
      const item = await stayItem();
      expect(within(item).queryByRole('combobox')).toBeNull();
    });

    it('in safe mode the select and the button are disabled', async () => {
      mockFetch(moveRoutes(assigned, {}, 'EXPIRED'));
      render(<ReservationDetail id={RES} />);
      const item = await stayItem();
      await vi.waitFor(() => expect(within(item).getByRole('combobox', { name: 'Jedinica' })).toBeDisabled());
      expect(within(item).getByRole('button', { name: 'Premesti' })).toBeDisabled();
    });
  });

  it('in safe mode cancelling is disabled; the reservation is still shown', async () => {
    mockFetch(routes('EXPIRED'));
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByText('28.10.2026 – 3.11.2026')).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Otkaži rezervaciju' })).toBeDisabled());
  });
});

describe('ReservationDetail: check-in, check-out, guests and mail', () => {
  it('offers Prijavi gosta on the arrival day of the open business day and checks in with the read version', async () => {
    const calls = mockFetch(
      routes('VALID', { [`POST /api/stays/s1/check-in`]: { body: { stayId: 's1', status: 'in_house', version: 3 } } }),
    );
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Prijavi gosta' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Gost je prijavljen.');
    expect(calls.find((c) => c.method === 'POST')).toEqual({ method: 'POST', url: '/api/stays/s1/check-in', body: { version: 2 } });
    // The page was read again.
    expect(calls.filter((c) => c.url === `/api/reservations/${RES}`)).toHaveLength(2);
  });

  it('a successful check-in clears the error an earlier action left on the page', async () => {
    mockFetch(
      routes('VALID', {
        [`POST /api/reservations/${RES}/cancel`]: apiError(409, 'version_conflict', 'x', { version: 3 }),
        'POST /api/stays/s1/check-in': { body: { stayId: 's1', status: 'in_house', version: 3 } },
      }),
    );
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Otkaži rezervaciju' }));
    await user.click(screen.getByRole('button', { name: 'Da, otkaži' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Rezervaciju je u međuvremenu neko izmenio');
    await user.click(screen.getByRole('button', { name: 'Prijavi gosta' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Gost je prijavljen.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('when the page cannot be read after a change, the error replaces the success notice', async () => {
    let reads = 0;
    mockFetch(
      routes('VALID', {
        [`GET /api/reservations/${RES}`]: () => (++reads === 1 ? { body: RESERVATION } : apiError(500, 'unknown', 'x')),
        'POST /api/stays/s1/check-in': { body: { stayId: 's1', status: 'in_house', version: 3 } },
      }),
    );
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Prijavi gosta' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a business day that lags behind the calendar: the guest arriving today gets the reason and the link (W2)', async () => {
    // Open day 27.10., the calendar says 28.10.: the arrival of 28.10. waits for the close.
    mockFetch(routes('VALID', { 'GET /api/business-day': { body: { day: '2026-10-27', today: '2026-10-28', lagDays: 1 } } }));
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByText('28.10.2026 – 3.11.2026')).toBeInTheDocument();
    expect(await screen.findByText(/Poslovni dan 27\.10\.2026 nije zatvoren\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Zatvorite dan' })).toHaveAttribute('href', '/poslovni-dan');
    expect(screen.queryByRole('button', { name: 'Prijavi gosta' })).toBeNull();
  });

  it('a reservation still on request has no check-in button and says why (W6)', async () => {
    mockFetch(routes('VALID', { [`GET /api/reservations/${RES}`]: { body: { ...RESERVATION, status: 'requested' } } }));
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByText('Rezervacija nije potvrđena, pa se gost ne može prijaviti.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Prijavi gosta' })).toBeNull();
  });

  it('a receptionist at a check-out with a credit is told who refunds it (W6)', async () => {
    const inHouse = { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], status: 'in_house', unitId: 'u1' }] };
    mockFetch(
      routes('VALID', {
        'GET /api/auth/me': { body: { role: 'receptionist' } },
        [`GET /api/reservations/${RES}`]: { body: inHouse },
        'GET /api/stays/s1/check-out-preview': {
          body: { businessDate: '2026-10-28', keptUntil: '2026-11-03', earlyDeparture: false, nightsToPost: [], nightsToRelease: [], balanceMinor: -500_000 },
        },
      }),
    );
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Odjavi gosta' }));
    expect(await screen.findByText('Povraćaj preplate radi menadžer ili vlasnik.')).toBeInTheDocument();
  });

  it('after a check-in the button is gone and focus goes to the page heading, not to nothing (W7)', async () => {
    let reads = 0;
    mockFetch(
      routes('VALID', {
        [`GET /api/reservations/${RES}`]: () => {
          reads += 1;
          const status = reads === 1 ? 'expected' : 'in_house';
          return { body: { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], status, unitId: 'u1' }] } };
        },
        'POST /api/stays/s1/check-in': { body: { stayId: 's1', status: 'in_house', version: 3 } },
      }),
    );
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    const button = await screen.findByRole('button', { name: 'Prijavi gosta' });
    await user.click(button);
    await screen.findByText('Gost je prijavljen.');
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Prijavi gosta' })).toBeNull());
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('after a check-out focus goes to the page heading as well (W7)', async () => {
    let reads = 0;
    mockFetch(
      routes('VALID', {
        [`GET /api/reservations/${RES}`]: () => {
          reads += 1;
          const status = reads === 1 ? 'in_house' : 'checked_out';
          return { body: { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], status, unitId: 'u1' }] } };
        },
        'GET /api/stays/s1/check-out-preview': {
          body: { businessDate: '2026-10-28', keptUntil: '2026-11-03', earlyDeparture: false, nightsToPost: [], nightsToRelease: [], balanceMinor: 0 },
        },
        'POST /api/stays/s1/check-out': { body: { stayId: 's1', status: 'checked_out', version: 3, departure: '2026-11-03' } },
      }),
    );
    const user = userEvent.setup();
    render(<ReservationDetail id={RES} />);
    await user.click(await screen.findByRole('button', { name: 'Odjavi gosta' }));
    await user.click(await screen.findByRole('button', { name: 'Potvrdi odjavu' }));
    await screen.findByText('Gost je odjavljen.');
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Odjavi gosta' })).toBeNull());
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('without an open business day check-in is not offered', async () => {
    mockFetch(routes('VALID', { 'GET /api/business-day': apiError(500, 'unknown') }));
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByText('28.10.2026 – 3.11.2026')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Prijavi gosta' })).toBeNull();
  });

  it('shows the guests of the stay, the mail history and a focusable heading', async () => {
    const withGuest = {
      ...RESERVATION,
      stays: [
        {
          ...RESERVATION.stays[0],
          guests: [{ id: 'g1', firstName: 'Ana', lastName: 'Anić', email: null, phone: null, language: 'sr', note: null, isPrimary: true }],
        },
      ],
    };
    mockFetch(
      routes('VALID', {
        [`GET /api/reservations/${RES}`]: { body: withGuest },
        [`GET /api/reservations/${RES}/messages`]: {
          body: [{ id: 'm1', template: 'reservation_confirmed', recipient: 'a@example.com', status: 'sent', attempts: 1, lastError: null, nextAttemptAt: null, sentAt: null, history: [] }],
        },
      }),
    );
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByRole('listitem', { name: 'Ana Anić' })).toHaveTextContent('Nosilac');
    expect(await screen.findByText('Poslato')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('tabindex', '-1');
  });
});

describe('ReservationDetail: folio link', () => {
  it('links every stay to its folio, where charges are added and payments taken', async () => {
    mockFetch(routes('VALID'));
    render(<ReservationDetail id={RES} />);
    const stay = await screen.findByRole('listitem', { name: 'Boravak 28.10.2026 – 3.11.2026' });
    expect(within(stay).getByRole('link', { name: 'Folio' })).toHaveAttribute('href', '/folio/s1');
  });
});

describe('ReservationDetail: licence modes on the stay actions', () => {
  const live = (status: string) => ({
    [`GET /api/reservations/${RES}`]: { body: { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], status }] } },
  });

  it('EXPIRED (safe mode): Odjavi gosta works, Dodaj gosta does not', async () => {
    mockFetch(routes('EXPIRED', live('in_house')));
    render(<ReservationDetail id={RES} />);
    // The licence answers after the page: wait for a control that follows it.
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Dodaj gosta' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Odjavi gosta' })).toBeEnabled();
  });

  // Owner decision 2026-12-27: under a suspension the API answers GET /reservations/:id for a guest in the house, while
  // the unit lists and the business day stay locked. The page must still offer the check-out.
  // Mutation: drop the .catch on /unit-types or /units in ReservationDetail.load (the page shows only the error and no
  // Odjavi gosta), or show "Jedinica nije dodeljena" for a stay whose unit name is unknown (the second expect fails).
  it('suspended, guest in the house: the unit lists are locked, Odjavi gosta is still offered and no unit is invented', async () => {
    mockFetch(
      routes('EXPIRED', {
        'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'EXPIRED', subscriptionStatus: 'suspended' } },
        [`GET /api/reservations/${RES}`]: { body: { ...RESERVATION, stays: [{ ...RESERVATION.stays[0], status: 'in_house', unitId: 'u1' }] } },
        'GET /api/unit-types': apiError(403, 'licence_suspended'),
        'GET /api/units': apiError(403, 'licence_suspended'),
        'GET /api/business-day': apiError(403, 'licence_suspended'),
      }),
    );
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByRole('button', { name: 'Odjavi gosta' })).toBeEnabled();
    const stay = screen.getByRole('listitem', { name: 'Boravak 28.10.2026 – 3.11.2026' });
    expect(stay).not.toHaveTextContent('Jedinica nije dodeljena');
  });

  const locked = (state: string, subscriptionStatus: string) => ({
    'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state, subscriptionStatus } },
  });

  // A revoked installation is still VALID (mode full). The guard then refuses every change (licence_revoked) but lets
  // check-out, payment and documents through (SUSPENDED_STILL_ALLOWED in hotel-api safe-mode.ts).
  // Mutation: readOnly from the mode alone (licence !== 'full'): Dodaj gosta stays enabled and the hint is missing.
  // Mutation: StayDatesPanel usable from the mode alone (or lock not passed to it): Promeni datume stays enabled.
  // Mutation: fold the lock into what StayActions gets (or into its check-out): Odjavi gosta is disabled.
  it('revoked but still VALID, guest in the house: changes are off and say why, Odjavi gosta stays on', async () => {
    mockFetch(routes('VALID', { ...live('in_house'), ...locked('VALID', 'revoked') }));
    render(<ReservationDetail id={RES} />);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Dodaj gosta' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Promeni datume' })).toBeDisabled();
    expect(screen.getByText('Instalacija je opozvana: izmene rezervacije nisu moguće.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Odjavi gosta' })).toBeEnabled();
  });

  // Mutation: readOnly from the mode alone: Otkaži rezervaciju (shown only before any check-in) stays enabled.
  it('revoked but still VALID, guest not yet arrived: Otkaži rezervaciju is disabled', async () => {
    mockFetch(routes('VALID', locked('VALID', 'revoked')));
    render(<ReservationDetail id={RES} />);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Otkaži rezervaciju' })).toBeDisabled());
  });

  // A suspension evaluates as EXPIRED (safe mode), so the mode alone already turns the changes off; the check-out must stay.
  // Mutation: make StayActions disable check-out for any lock: Odjavi gosta is disabled.
  it('suspended, guest in the house: changes are off and say why, Odjavi gosta stays on', async () => {
    mockFetch(routes('EXPIRED', { ...live('in_house'), ...locked('EXPIRED', 'suspended') }));
    render(<ReservationDetail id={RES} />);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Dodaj gosta' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Promeni datume' })).toBeDisabled();
    expect(screen.getByText('Pretplata je suspendovana: izmene rezervacije nisu moguće.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Odjavi gosta' })).toBeEnabled();
  });

  it('EXPIRED (safe mode): Prijavi gosta is disabled', async () => {
    mockFetch(routes('EXPIRED'));
    render(<ReservationDetail id={RES} />);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Prijavi gosta' })).toBeDisabled());
  });

  // Owner decision L2 (2026-12-28): under hard_lock the API refuses check-out too (expired_hard_lock), also suspended or
  // revoked. Here the reservation is readable on purpose, so the screen itself must turn check-out off and say why.
  // Mutation: useLicenceAccess reading hard_lock as safe mode (the old modeOf: Odjavi gosta enabled), or hardLock not
  // passed to StayActions (the reason is missing).
  it.each([
    ['active', 'Licenca je istekla i sistem je zaključan: odjava nije moguća.'],
    ['suspended', 'Pretplata je suspendovana i sistem je zaključan: odjava nije moguća.'],
    ['revoked', 'Instalacija je opozvana i sistem je zaključan: odjava nije moguća.'],
  ])('hard_lock (%s), guest in the house: Odjavi gosta is disabled with the reason', async (subscriptionStatus, reason) => {
    mockFetch(
      routes('EXPIRED', {
        ...live('in_house'),
        'GET /api/licence': {
          body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'EXPIRED', expiryMode: 'hard_lock', subscriptionStatus },
        },
      }),
    );
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Odjavi gosta' })).toBeDisabled();
  });

  it.each(['INVALID', 'NOT_ACTIVATED'])('%s: Odjavi gosta is disabled too', async (state) => {
    mockFetch(routes(state, live('in_house')));
    render(<ReservationDetail id={RES} />);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Odjavi gosta' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Dodaj gosta' })).toBeDisabled();
  });

  it('a valid licence leaves Prijavi gosta enabled', async () => {
    mockFetch(routes('VALID'));
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByRole('button', { name: 'Prijavi gosta' })).toBeEnabled();
  });
});
