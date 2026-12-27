import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch } from '@/test/fetch-mock';
import type { ChangeDatesPreview, Reservation, ReservationStay } from '@/lib/types';
import type { LicenceMode } from '@/lib/use-read-only';
import { StayDatesPanel } from './stay-dates-panel';

const DAY = '2026-11-12';

const STAY: ReservationStay = {
  id: 's1',
  unitTypeId: 't1',
  unitId: 'u1',
  arrival: DAY,
  departure: '2026-11-15',
  adults: 2,
  children: 0,
  ratePlanId: 'p1',
  status: 'expected',
  nights: [],
  totalMinor: 0,
  guests: [],
};

const RESERVATION = { id: 'r1', number: 'R-2026-000001', status: 'confirmed', version: 4 } as Reservation;

/** Departure 15.11. moved to 17.11.: two nights added. */
const EXTEND: ChangeDatesPreview = {
  businessDate: DAY,
  current: { arrival: DAY, departure: '2026-11-15' },
  proposed: { arrival: DAY, departure: '2026-11-17' },
  nightsToAdd: [
    { night: '2026-11-15', priceMinor: 1_000_000 },
    { night: '2026-11-16', priceMinor: 1_250_000 },
  ],
  nightsToRemove: [],
  postedNights: [],
  deltaMinor: 2_250_000,
};

const PREVIEW_URL = '/api/stays/s1/change-dates-preview?arrival=2026-11-12&departure=2026-11-17';

function setup(over: { stay?: Partial<ReservationStay>; reservation?: Partial<Reservation>; licence?: LicenceMode } = {}) {
  const onChanged = vi.fn();
  const ui = (licence: LicenceMode) => (
    <StayDatesPanel
      stay={{ ...STAY, ...over.stay }}
      reservation={{ ...RESERVATION, ...over.reservation }}
      businessDate={DAY}
      licence={licence}
      onChanged={onChanged}
    />
  );
  const view = render(ui(over.licence ?? 'full'));
  return { onChanged, ...view, setLicence: (licence: LicenceMode) => view.rerender(ui(licence)) };
}

const inHouse = { status: 'in_house' as const };

/** Opens the panel, sets the departure and asks for the preview. */
async function preview(user: ReturnType<typeof userEvent.setup>, departure = '2026-11-17') {
  await user.click(screen.getByRole('button', { name: 'Promeni datume' }));
  fireEvent.change(screen.getByLabelText('Odlazak'), { target: { value: departure } });
  await user.click(screen.getByRole('button', { name: 'Pregled' }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('StayDatesPanel: fields', () => {
  it('an expected stay offers both dates, a guest in the house only the departure', async () => {
    const user = userEvent.setup();
    const { unmount } = setup();
    await user.click(screen.getByRole('button', { name: 'Promeni datume' }));
    expect(screen.getByLabelText('Dolazak')).toHaveValue(DAY);
    expect(screen.getByLabelText('Odlazak')).toHaveValue('2026-11-15');
    unmount();

    setup({ stay: inHouse });
    await user.click(screen.getByRole('button', { name: 'Promeni datume' }));
    expect(screen.queryByLabelText('Dolazak')).toBeNull();
    expect(screen.getByLabelText('Odlazak')).toHaveValue('2026-11-15');
  });

  it('a guest in the house asks for the preview with the departure only', async () => {
    const calls = mockFetch({ 'GET /api/stays/s1/change-dates-preview': { body: EXTEND } });
    const user = userEvent.setup();
    setup({ stay: inHouse });
    await preview(user);
    await screen.findByText('Razlika u ceni: 22.500,00 RSD');
    expect(calls).toEqual([{ method: 'GET', url: '/api/stays/s1/change-dates-preview?departure=2026-11-17', body: undefined }]);
  });

  // A guest in the house may leave on the open business day at the earliest; an expected stay on the day after its arrival.
  // Mutation (written, not run): put `min={arrival ? addDays(arrival, 1) : undefined}` back on the departure input; the
  // in-house case then has min 2026-11-11 and the first toHaveAttribute fails.
  it('the departure picker starts at the business day for a guest in the house, at the day after arrival otherwise', async () => {
    const user = userEvent.setup();
    const { unmount } = setup({ stay: { ...inHouse, arrival: '2026-11-10' } });
    await user.click(screen.getByRole('button', { name: 'Promeni datume' }));
    expect(screen.getByLabelText('Odlazak')).toHaveAttribute('min', DAY);
    unmount();

    // Checked in on the business day itself: the day after arrival is later, so it wins.
    const sameDay = setup({ stay: inHouse });
    await user.click(screen.getByRole('button', { name: 'Promeni datume' }));
    expect(screen.getByLabelText('Odlazak')).toHaveAttribute('min', '2026-11-13');
    sameDay.unmount();

    setup({ stay: { arrival: '2026-11-14', departure: '2026-11-16' } });
    await user.click(screen.getByRole('button', { name: 'Promeni datume' }));
    expect(screen.getByLabelText('Odlazak')).toHaveAttribute('min', '2026-11-15');
  });

  it('offers nothing for a stay that is not expected or in the house, or a reservation that is not confirmed', () => {
    const done = setup({ stay: { status: 'checked_out' } });
    expect(screen.queryByRole('button', { name: 'Promeni datume' })).toBeNull();
    done.unmount();
    setup({ reservation: { status: 'requested' } });
    expect(screen.queryByRole('button', { name: 'Promeni datume' })).toBeNull();
  });

  it('Pregled waits for dates that differ from the stay and end after the arrival', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole('button', { name: 'Promeni datume' }));
    expect(screen.getByRole('button', { name: 'Pregled' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Odlazak'), { target: { value: '2026-11-12' } });
    expect(screen.getByRole('button', { name: 'Pregled' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Odlazak'), { target: { value: '2026-11-16' } });
    expect(screen.getByRole('button', { name: 'Pregled' })).toBeEnabled();
  });
});

describe('StayDatesPanel: preview and confirm', () => {
  it('the preview shows the added nights and the difference before anything is sent; Potvrdi sends the version the screen read', async () => {
    const calls = mockFetch({
      'GET /api/stays/s1/change-dates-preview': { body: EXTEND },
      'POST /api/stays/s1/change-dates': { body: { stayId: 's1', arrival: DAY, departure: '2026-11-17', version: 5, deltaMinor: 2_250_000 } },
    });
    const user = userEvent.setup();
    const { onChanged } = setup();
    await preview(user);
    const panel = await screen.findByRole('region', { name: 'Promena datuma' });
    expect(panel).toHaveTextContent('Noći koje se dodaju');
    expect(panel).toHaveTextContent('15.11.2026');
    expect(panel).toHaveTextContent('10.000,00 RSD');
    expect(panel).toHaveTextContent('16.11.2026');
    expect(panel).toHaveTextContent('12.500,00 RSD');
    expect(panel).toHaveTextContent('Razlika u ceni: 22.500,00 RSD');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${PREVIEW_URL}`]);

    await user.click(screen.getByRole('button', { name: 'Potvrdi' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith('Datumi boravka su promenjeni.'));
    expect(calls.filter((c) => c.method === 'POST')).toEqual([
      { method: 'POST', url: '/api/stays/s1/change-dates', body: { arrival: DAY, departure: '2026-11-17', version: 4 } },
    ]);
    expect(screen.queryByRole('region', { name: 'Promena datuma' })).toBeNull();
  });

  it('a shortening lists the removed nights and a negative difference', async () => {
    mockFetch({
      'GET /api/stays/s1/change-dates-preview': {
        body: { ...EXTEND, proposed: { arrival: DAY, departure: '2026-11-14' }, nightsToAdd: [], nightsToRemove: ['2026-11-14'], deltaMinor: -1_000_000 },
      },
    });
    const user = userEvent.setup();
    setup({ stay: inHouse });
    await preview(user, '2026-11-14');
    const panel = await screen.findByRole('region', { name: 'Promena datuma' });
    expect(panel).toHaveTextContent('Noći koje se uklanjaju: 14.11.2026.');
    expect(panel).toHaveTextContent('Razlika u ceni: -10.000,00 RSD');
    expect(panel).not.toHaveTextContent('Noći koje se dodaju');
  });

  it('nights already on the folio are named in the preview and Potvrdi is not offered as enabled', async () => {
    const calls = mockFetch({
      'GET /api/stays/s1/change-dates-preview': {
        body: { ...EXTEND, nightsToAdd: [], nightsToRemove: ['2026-11-13'], postedNights: ['2026-11-13'], deltaMinor: -1_000_000 },
      },
    });
    const user = userEvent.setup();
    setup({ stay: inHouse });
    await preview(user, '2026-11-13');
    const panel = await screen.findByRole('region', { name: 'Promena datuma' });
    expect(panel).toHaveTextContent('Smeštaj za noći 13.11.2026 je već knjižen na folio');
    expect(screen.getByRole('button', { name: 'Potvrdi' })).toBeDisabled();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('nights_already_posted shows the nights from details, sends nothing twice and drops the old preview', async () => {
    const calls = mockFetch({
      'GET /api/stays/s1/change-dates-preview': { body: EXTEND },
      'POST /api/stays/s1/change-dates': apiError(409, 'nights_already_posted', 'x', { nights: ['2026-11-13', '2026-11-14'] }),
    });
    const user = userEvent.setup();
    const { onChanged } = setup();
    await preview(user);
    await user.click(await screen.findByRole('button', { name: 'Potvrdi' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Smeštaj za noći 13.11.2026, 14.11.2026 je već knjižen na folio, pa se one ne mogu ukloniti.',
    );
    expect(onChanged).toHaveBeenCalledWith();
    expect(screen.queryByText('Noći koje se dodaju')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Potvrdi' })).toBeNull();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('version_conflict shows the dictionary message and reads the page again', async () => {
    mockFetch({
      'GET /api/stays/s1/change-dates-preview': { body: EXTEND },
      'POST /api/stays/s1/change-dates': apiError(409, 'version_conflict', 'x', { version: 5 }),
    });
    const user = userEvent.setup();
    const { onChanged } = setup();
    await preview(user);
    await user.click(await screen.findByRole('button', { name: 'Potvrdi' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Rezervaciju je u međuvremenu neko izmenio. Osvežite prikaz i pokušajte ponovo.',
    );
    expect(onChanged).toHaveBeenCalledWith();
  });

  it('a refusal that is not a 409 shows its message, keeps the page and leaves no old nights on screen', async () => {
    mockFetch({
      'GET /api/stays/s1/change-dates-preview': { body: EXTEND },
      'POST /api/stays/s1/change-dates': apiError(422, 'departure_before_business_date', 'x', {
        departure: '2026-11-10',
        businessDate: DAY,
      }),
    });
    const user = userEvent.setup();
    const { onChanged } = setup({ stay: inHouse });
    await preview(user);
    await user.click(await screen.findByRole('button', { name: 'Potvrdi' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Odlazak ne može biti pre otvorenog poslovnog dana (12.11.2026).');
    expect(screen.queryByText('Noći koje se dodaju')).toBeNull();
    expect(screen.queryByText(/Razlika u ceni/)).toBeNull();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('a failed preview does not keep the nights of the one before', async () => {
    let first = true;
    mockFetch({
      'GET /api/stays/s1/change-dates-preview': () => {
        if (first) {
          first = false;
          return { body: EXTEND };
        }
        return apiError(422, 'too_long');
      },
    });
    const user = userEvent.setup();
    setup();
    await preview(user);
    await screen.findByText('Razlika u ceni: 22.500,00 RSD');
    // Changing a date drops the result at once, before anything is asked again.
    fireEvent.change(screen.getByLabelText('Odlazak'), { target: { value: '2027-12-30' } });
    expect(screen.queryByText(/Razlika u ceni/)).toBeNull();
    expect(screen.queryByText('Noći koje se dodaju')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Pregled' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Boravak može trajati najviše 365 noći.');
    expect(screen.queryByText('Noći koje se dodaju')).toBeNull();
  });

  it('changing the arrival of an expected stay drops the old result too', async () => {
    mockFetch({ 'GET /api/stays/s1/change-dates-preview': { body: EXTEND } });
    const user = userEvent.setup();
    setup();
    await preview(user);
    await screen.findByText('Razlika u ceni: 22.500,00 RSD');
    fireEvent.change(screen.getByLabelText('Dolazak'), { target: { value: '2026-11-13' } });
    expect(screen.queryByText(/Razlika u ceni/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Pregled' })).toBeEnabled();
  });

  it('a double click on Potvrdi sends one request', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls = mockFetch({
      'GET /api/stays/s1/change-dates-preview': { body: EXTEND },
      'POST /api/stays/s1/change-dates': async () => {
        await gate;
        return { body: { stayId: 's1', arrival: DAY, departure: '2026-11-17', version: 5, deltaMinor: 2_250_000 } };
      },
    });
    const user = userEvent.setup();
    const { onChanged } = setup();
    await preview(user);
    await user.dblClick(await screen.findByRole('button', { name: 'Potvrdi' }));
    expect(screen.getByRole('button', { name: 'Potvrdi' })).toBeDisabled();
    release();
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });
});

describe('StayDatesPanel: licence', () => {
  it.each(['safe', 'none'] as const)('with licence %s Promeni datume is disabled', (licence) => {
    setup({ licence });
    expect(screen.getByRole('button', { name: 'Promeni datume' })).toBeDisabled();
  });

  it.each(['safe', 'none'] as const)('an open panel locks Pregled, Potvrdi and the dates when the licence becomes %s', async (licence) => {
    mockFetch({ 'GET /api/stays/s1/change-dates-preview': { body: EXTEND } });
    const user = userEvent.setup();
    const { setLicence } = setup();
    await preview(user);
    await screen.findByRole('button', { name: 'Potvrdi' });
    setLicence(licence);
    expect(screen.getByRole('button', { name: 'Potvrdi' })).toBeDisabled();
    expect(screen.getByLabelText('Odlazak')).toBeDisabled();
    expect(screen.getByLabelText('Dolazak')).toBeDisabled();
  });
});

describe('StayDatesPanel: after the page is read again', () => {
  it('posle ponovnog čitanja stranice polja panela se vraćaju na datume boravka', async () => {
    mockFetch({ 'GET /api/stays/s1/change-dates-preview': { body: EXTEND } });
    const user = userEvent.setup();
    const { rerender, onChanged } = setup();
    await preview(user);
    await screen.findByText('Razlika u ceni: 22.500,00 RSD');
    fireEvent.change(screen.getByLabelText('Dolazak'), { target: { value: '2026-11-13' } });
    fireEvent.change(screen.getByLabelText('Odlazak'), { target: { value: '2026-11-18' } });

    rerender(
      <StayDatesPanel
        stay={{ ...STAY, arrival: '2026-11-13', departure: '2026-11-20' }}
        reservation={RESERVATION}
        businessDate={DAY}
        licence="full"
        onChanged={onChanged}
      />,
    );
    expect(screen.getByLabelText('Dolazak')).toHaveValue('2026-11-13');
    expect(screen.getByLabelText('Odlazak')).toHaveValue('2026-11-20');
    expect(screen.queryByText(/Razlika u ceni/)).toBeNull();
  });

  it('the old preview goes too when only the departure of the stay changed', async () => {
    mockFetch({ 'GET /api/stays/s1/change-dates-preview': { body: EXTEND } });
    const user = userEvent.setup();
    const { rerender, onChanged } = setup();
    await preview(user);
    await screen.findByText('Razlika u ceni: 22.500,00 RSD');
    rerender(
      <StayDatesPanel stay={{ ...STAY, departure: '2026-11-17' }} reservation={RESERVATION} businessDate={DAY} licence="full" onChanged={onChanged} />,
    );
    expect(screen.queryByText(/Razlika u ceni/)).toBeNull();
    expect(screen.getByLabelText('Odlazak')).toHaveValue('2026-11-17');
  });
});

describe('StayDatesPanel: focus', () => {
  it('opening moves focus to the heading and Odustani returns it to the button', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole('button', { name: 'Promeni datume' }));
    expect(screen.getByRole('heading', { name: 'Promena datuma' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Odustani' }));
    expect(screen.queryByRole('region', { name: 'Promena datuma' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Promeni datume' })).toHaveFocus();
  });

  it('Odustani forgets the typed dates', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole('button', { name: 'Promeni datume' }));
    fireEvent.change(screen.getByLabelText('Odlazak'), { target: { value: '2026-11-20' } });
    await user.click(screen.getByRole('button', { name: 'Odustani' }));
    await user.click(screen.getByRole('button', { name: 'Promeni datume' }));
    expect(screen.getByLabelText('Odlazak')).toHaveValue('2026-11-15');
  });
});
