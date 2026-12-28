import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FolioLayout from '@/app/folio/[stayId]/layout';
import { FolioView } from '@/components/folio-view';
import { ReservationDetail } from '@/components/reservation-detail';
import { navigation } from '@/lib/api';
import { SUSPENDED_TEXT } from '@/lib/licence-texts';
import type { Folio, FolioPayment } from '@/lib/types';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import ReservationsLayout from './layout';
import NewReservationPage from './nova/page';
import ReservationsPage from './page';

// A suspended subscription (safe_mode) walked through the reception screens, without a browser. The API side is
// apps/hotel-api/test/suspended-checkout-flow.e2e-spec.ts; this fake answers the way that spec proves the API does:
// 2xx only for /licence, /auth/me, the @InHouseRead reads (front desk board, GET /reservations/:id, GET /stays/:id/folio
// and its documents, all for a guest in the house) and the four SUSPENDED_STILL_ALLOWED actions (check-out preview and
// check-out, folio payment, folio document). Every other route answers 403 licence_suspended, as the guard does.
// After the check-out the page reads the reservation again and gets 403: the notice "Gost je odjavljen." stays and the
// stay is shown as checked out from what the screen knew (issue the receipt before the check-out: afterwards the folio
// is 403 too). Known limit this file pins instead of hiding: the day is closed under a suspension only through the API
// (the day screen's read is locked: poslovni-dan/page.test.tsx), and the check-out preview says the lag was not checked.

const RES = '71111111-1111-4111-8111-111111111111';
const STAYING_RES = '72222222-2222-4222-8222-222222222222';
const STAY = '73333333-3333-4333-8333-333333333333';
const STAYING = '74444444-4444-4444-8444-444444444444';
const TYPE = '75555555-5555-4555-8555-555555555555';
const UNIT = '76666666-6666-4666-8666-666666666666';
const KEY = /^[A-Za-z0-9_-]{8,100}$/;
const LOCKED = 'Pretplata je suspendovana ili otkazana. Obratite se podršci.';
const NO_ARRIVALS = 'Pretplata je suspendovana: dolasci se ne prikazuju, samo gosti u kući.';
const DAY_UNCHECKED = `Ne može se proveriti da li poslovni dan kasni, pa ni da li će neka noć ostati nenaplaćena. ${LOCKED}`;
const NIGHT_MINOR = 1_200_000;

const LICENCE = {
  activated: true,
  modules: ['hotel.core', 'hotel.folio'],
  limits: {},
  state: 'EXPIRED',
  subscriptionStatus: 'suspended',
  expiryMode: 'safe_mode',
};

function boardRow(stayId: string, reservationId: string, number: string, guest: string, departure: string) {
  return {
    stayId,
    reservationId,
    number,
    guest,
    unitId: UNIT,
    unitName: 'Soba 101',
    unitTypeId: TYPE,
    arrival: '2026-11-01',
    departure,
    adults: 2,
    children: 0,
    status: 'in_house',
    reservationStatus: 'confirmed',
    version: 4,
  };
}

/** GET /reservations/:id under a lock, cut by inHouseViewOf: holder and guests carry only these keys, no note. */
const IN_HOUSE_VIEW = {
  id: RES,
  number: 'R-2026-000011',
  status: 'confirmed',
  source: 'front_desk',
  channel: null,
  externalId: null,
  guarantee: null,
  version: 4,
  createdAt: '2026-10-20T09:00:00.000Z',
  holder: { id: 'h1', firstName: 'Petar', lastName: 'Petrović', language: 'sr' },
  stays: [
    {
      id: STAY,
      unitTypeId: TYPE,
      unitId: UNIT,
      arrival: '2026-11-01',
      departure: '2026-11-02',
      adults: 2,
      children: 0,
      ratePlanId: 'p',
      status: 'in_house',
      nights: [],
      totalMinor: NIGHT_MINOR,
      guests: [{ id: 'g1', firstName: 'Petar', lastName: 'Petrović', language: 'sr', isPrimary: true }],
    },
  ],
  totalMinor: NIGHT_MINOR,
};

type Routes = Parameters<typeof mockFetch>[0];

/** The suspended API with the state the steps change: what was paid, which documents exist, whether the guest left. */
function suspendedApi() {
  const state = { paid: 0, payments: [] as FolioPayment[], docs: [] as Array<{ id: string; kind: string; number: string; issuedAt: string }>, out: false };
  const balance = () => NIGHT_MINOR - state.paid;
  const inHouse = <T,>(body: () => T) => () => (state.out ? apiError(403, 'licence_suspended') : { body: body() });
  const folio = (): Folio => ({
    id: 'folio-1',
    stayId: STAY,
    reservationId: RES,
    status: 'open',
    lines: [
      {
        id: 'line-1',
        kind: 'accommodation',
        description: 'Smeštaj 1.11.2026',
        amountMinor: NIGHT_MINOR,
        vatRateBp: 1000,
        businessDate: '2026-11-01',
        night: '2026-11-01',
        sourceType: 'night_audit',
        reversesLineId: null,
        reversedBy: null,
        reason: null,
        createdAt: '2026-11-01T22:00:00.000Z',
      },
    ],
    payments: state.payments,
    chargesMinor: NIGHT_MINOR,
    paymentsMinor: state.paid,
    balanceMinor: balance(),
    unpostedNights: [],
    vatRatesBp: [1000],
    fiscalNotice: null,
  });
  const known: Routes = {
    'GET /api/licence': { body: LICENCE },
    'GET /api/auth/me': { body: { role: 'receptionist' } },
    // Only the guests in the house: arrivals and late arrivals come back empty and arrivalsHidden says why (FrontDeskService.board).
    'GET /api/front-desk/board': {
      body: {
        day: '2026-11-02',
        arrivals: [],
        overdueArrivals: [],
        departures: [boardRow(STAY, RES, 'R-2026-000011', 'Petar Petrović', '2026-11-02')],
        inHouse: [boardRow(STAYING, STAYING_RES, 'R-2026-000012', 'Ana Anić', '2026-11-04')],
        truncated: false,
        arrivalsHidden: 'licence_suspended',
      },
    },
    [`GET /api/reservations/${RES}`]: inHouse(() => IN_HOUSE_VIEW),
    [`GET /api/stays/${STAY}/folio`]: inHouse(folio),
    [`GET /api/stays/${STAY}/folio/documents`]: inHouse(() => state.docs),
    [`GET /api/stays/${STAY}/check-out-preview`]: () => ({
      body: { businessDate: '2026-11-02', keptUntil: '2026-11-02', earlyDeparture: false, nightsToPost: [], nightsToRelease: [], balanceMinor: balance() },
    }),
    [`POST /api/stays/${STAY}/folio/payments`]: (call) => {
      const amountMinor = (call.body as { amountMinor: number }).amountMinor;
      const payment: FolioPayment = {
        id: `pay-${state.payments.length + 1}`,
        method: 'cash',
        amountMinor,
        businessDate: '2026-11-02',
        reference: null,
        reversesPaymentId: null,
        voidedBy: null,
        reason: null,
        createdAt: '2026-11-02T09:00:00.000Z',
      };
      state.paid += amountMinor;
      state.payments = [...state.payments, payment];
      return { status: 201, body: payment };
    },
    [`POST /api/stays/${STAY}/folio/documents`]: () => {
      const doc = { id: 'doc-1', kind: 'receipt', number: 'N-2026-000001', issuedAt: '2026-11-02T09:05:00.000Z' };
      state.docs = [...state.docs, doc];
      return { status: 201, body: { ...doc, content: {} } };
    },
    [`POST /api/stays/${STAY}/check-out`]: () => {
      state.out = true;
      return { body: { stayId: STAY, status: 'checked_out', version: 5, departure: '2026-11-02' } };
    },
  };
  // Everything not listed is what the guard locks: the search, the unit lists, the business day, messages, new bookings.
  const routes = new Proxy(known, {
    get: (target, key) => (typeof key === 'string' && key in target ? target[key] : apiError(403, 'licence_suspended')),
  });
  return { routes, state };
}

/** Lets the licence and the role answers arrive, so a disabled control is not just "not loaded yet". */
async function settled() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

/** Opening a money dialog or the check-out preview reads first: each click waits for the screen to settle. */
function setupUser() {
  const user = userEvent.setup();
  const click = user.click.bind(user);
  const patched: { click: typeof user.click } = user;
  patched.click = async (element) => {
    await click(element);
    await settled();
  };
  return user;
}

const main = () => within(screen.getByRole('main'));
const banner = () => screen.getAllByRole('status').find((n) => n.classList.contains('banner'));
const posts = (calls: Call[]) => calls.filter((c) => c.method === 'POST').map((c) => c.url);
const hrefOf = (link: HTMLElement) => link.getAttribute('href') ?? '';

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a suspended subscription at the reception screens', () => {
  // Mutations (written, not run here), each traced to the expect that fails:
  // - ReservationSearch without its error alert: the search step finds no LOCKED alert;
  // - the "U kući" or "Odlasci" StayList dropped from FrontDeskBoardView: the board headings are not found;
  // - ReservationDetail.load without the .catch on /units or /business-day: the detail shows only LOCKED, no "Odjavi gosta";
  // - StayActions "Odjavi gosta" or "Potvrdi odjavu" disabled with licence !== 'full' (instead of === 'none'): toBeEnabled
  //   fails, and no POST check-out is made;
  // - StayDatesPanel `usable` always true, or StayGuests `off` without readOnly: "Promeni datume" / "Dodaj gosta" are enabled;
  // - FolioActions "Naplati" or "Nefiskalni račun" disabled with licence !== 'full': toBeEnabled fails, no POST payment;
  // - FolioActions "Dodaj zaduženje" disabled with licence === 'none' only: it is enabled under the suspension;
  // - FolioView.read without the .catch on /units: the folio shows only LOCKED and no totals;
  // - the check-out sending another version than the page read: the POST body is not { version: 4 };
  // - ReservationDetail.changed dropping the notice when the re-read after the check-out is 403 (as before this fix):
  //   "Gost je odjavljen." is gone and the LOCKED alert is found; without the local checked_out patch "Odjavi gosta"
  //   is still there and the badge is not "Odjavljen";
  // - FrontDeskBoardView's arrivals without the arrivalsHidden branch: NO_ARRIVALS is not found, "Nema dolazaka za ovaj
  //   dan." is (front-desk-board.test.tsx proves the text follows the board, not GET /licence);
  // - FolioActions' hint with a fixed "Licenca je istekla": the "Pretplata je suspendovana: naplata ..." text is not
  //   found (the expired control is folio-view.test.tsx "in safe mode Naplati and the documents work");
  // - IpsQr without `lock !== null` in disabled: the "IPS QR" button is enabled; without the hint its description fails;
  // - ReservationDetail.load swallowing the /business-day refusal as null again (or StayActions without the dayCheck
  //   paragraph): DAY_UNCHECKED is not in the check-out preview.
  it('finds the guest on the board, opens the reservation, pays on the folio, issues the receipt and checks the guest out', async () => {
    const api = suspendedApi();
    const calls = mockFetch(api.routes);
    const user = setupUser();

    // 1. /rezervacije: only the guests in the house; the empty arrivals list says why; the search is locked and says so.
    const boardPage = render(
      <ReservationsLayout>
        <ReservationsPage />
      </ReservationsLayout>,
    );
    expect(await screen.findByRole('heading', { name: 'Odlasci (1)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'U kući (1)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Dolasci (0)' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(NO_ARRIVALS)).toBeInTheDocument());
    expect(screen.queryByText('Nema dolazaka za ovaj dan.')).toBeNull();
    expect(screen.queryByRole('heading', { name: /Kasni dolasci/ })).toBeNull();
    await waitFor(() => expect(banner()?.textContent).toContain(SUSPENDED_TEXT));
    await user.type(screen.getByLabelText(/Broj, ime gosta/), 'Petrović');
    await user.click(screen.getByRole('button', { name: 'Traži' }));
    expect(await main().findByRole('alert')).toHaveTextContent(LOCKED);
    // The next screen is the one the board row links to.
    const reservationHref = hrefOf(screen.getByRole('link', { name: /R-2026-000011 – Petar Petrović/ }));
    expect(reservationHref).toBe(`/rezervacije/${RES}`);
    boardPage.unmount();

    // 2. The reservation: shown although the unit lists and the business day are locked; changes are disabled,
    //    the check-out is offered. The preview says the balance is not zero and links to the folio.
    const reservationId = reservationHref.split('/').pop() ?? '';
    const detail = render(
      <ReservationsLayout>
        <ReservationDetail id={reservationId} />
      </ReservationsLayout>,
    );
    expect(await screen.findByRole('heading', { name: 'Rezervacija R-2026-000011' })).toBeInTheDocument();
    await settled();
    expect(main().getByRole('button', { name: 'Odjavi gosta' })).toBeEnabled();
    expect(main().getByRole('button', { name: 'Promeni datume' })).toBeDisabled();
    expect(main().getByRole('button', { name: 'Dodaj gosta' })).toBeDisabled();
    // The select, not "Premesti": with the unit list locked the button is disabled under any licence.
    expect(main().getByRole('combobox', { name: 'Jedinica' })).toBeDisabled();
    expect(main().queryByRole('button', { name: 'Otkaži rezervaciju' })).toBeNull();
    expect(main().queryByRole('alert')).toBeNull();
    // IPS QR reads a locked route: disabled, with the reason, and never asked.
    const ips = main().getByRole('button', { name: 'IPS QR' });
    expect(ips).toBeDisabled();
    expect(ips).toHaveAccessibleDescription('Pretplata je suspendovana: IPS QR nije dostupan.');
    await user.click(main().getByRole('button', { name: 'Odjavi gosta' }));
    const unpaid = within(screen.getByRole('region', { name: 'Pregled odjave' }));
    expect(unpaid.getByText('Saldo: 12.000,00 RSD')).toBeInTheDocument();
    // /business-day is refused here (the fallback: since 2026-12-28 the API answers it under a suspension, business_day.status):
    // the lost-nights check could not run, and the preview says so instead of staying silent.
    expect(unpaid.getByText(DAY_UNCHECKED)).toBeInTheDocument();
    expect(unpaid.queryByRole('button', { name: 'Potvrdi odjavu' })).toBeNull();
    const folioHref = hrefOf(unpaid.getByRole('link', { name: 'Folio' }));
    expect(folioHref).toBe(`/folio/${STAY}`);
    detail.unmount();

    // 3. The folio: payment with the balance as the amount, then the receipt (issued before the check-out, because
    //    afterwards the folio and the document are 403 too). Charges stay disabled, with the safe-mode hint.
    const stayId = folioHref.split('/').pop() ?? '';
    const folioPage = render(
      <FolioLayout>
        <FolioView stayId={stayId} />
      </FolioLayout>,
    );
    await screen.findByText('Ukupno');
    await settled();
    expect(main().getByRole('button', { name: 'Dodaj zaduženje' })).toBeDisabled();
    expect(main().getByText('Pretplata je suspendovana: naplata i dokumenti rade, zaduženja i storno ne.')).toBeInTheDocument();
    expect(main().queryByText(/Licenca je istekla/)).toBeNull();
    expect(main().getByRole('button', { name: 'Naplati' })).toBeEnabled();
    await user.click(main().getByRole('button', { name: 'Naplati' }));
    const pay = within(screen.getByRole('dialog', { name: 'Naplata' }));
    expect(pay.getByLabelText('Iznos (RSD)')).toHaveValue('12.000,00');
    await user.click(pay.getByRole('button', { name: 'Naplati' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await main().findByText('Naplata je zabeležena.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ method: 'cash', amountMinor: NIGHT_MINOR, key: expect.stringMatching(KEY) });
    expect(api.state.paid).toBe(NIGHT_MINOR);
    expect(main().getByRole('button', { name: 'Nefiskalni račun' })).toBeEnabled();
    await user.click(main().getByRole('button', { name: 'Nefiskalni račun' }));
    await waitFor(() => expect(navigation.go).toHaveBeenCalledWith('/dokumenti/doc-1'));
    folioPage.unmount();

    // 4. Back on the reservation: the preview is at zero, the check-out goes with the version the page read.
    render(
      <ReservationsLayout>
        <ReservationDetail id={reservationId} />
      </ReservationsLayout>,
    );
    await screen.findByRole('heading', { name: 'Rezervacija R-2026-000011' });
    await settled();
    await user.click(main().getByRole('button', { name: 'Odjavi gosta' }));
    const paid = within(screen.getByRole('region', { name: 'Pregled odjave' }));
    expect(paid.getByText('Saldo: 0,00 RSD')).toBeInTheDocument();
    expect(paid.getByRole('button', { name: 'Potvrdi odjavu' })).toBeEnabled();
    const reservationReads = () => calls.filter((c) => c.method === 'GET' && c.url === `/api/reservations/${RES}`).length;
    const readsBeforeCheckOut = reservationReads();
    await user.click(paid.getByRole('button', { name: 'Potvrdi odjavu' }));
    await waitFor(() => expect(api.state.out).toBe(true));
    expect(calls.filter((c) => c.method === 'POST').at(-1)).toEqual({ method: 'POST', url: `/api/stays/${STAY}/check-out`, body: { version: 4 } });

    // The re-read after the check-out is 403 (the guest is no longer in the house): the notice stays, no suspension
    // alert replaces it, and the stay shows as checked out with no "Odjavi gosta" to press again.
    expect(await main().findByText('Gost je odjavljen.')).toBeInTheDocument();
    await settled();
    // The re-read did happen (once, after the check-out) and was refused.
    expect(reservationReads()).toBe(readsBeforeCheckOut + 1);
    expect(main().getByText('Gost je odjavljen.')).toBeInTheDocument();
    expect(main().queryByRole('alert')).toBeNull();
    expect(main().queryByRole('button', { name: 'Odjavi gosta' })).toBeNull();
    expect(within(main().getByRole('listitem', { name: 'Boravak 1.11.2026 – 2.11.2026' })).getByText('Odjavljen')).toBeInTheDocument();

    // The only writes were the three the suspension allows, in this order.
    expect(posts(calls)).toEqual([`/api/stays/${STAY}/folio/payments`, `/api/stays/${STAY}/folio/documents`, `/api/stays/${STAY}/check-out`]);
  });

  // The cut of contact data and notes is made by the API (inHouseViewOf; the e2e spec checks the keys). Here: the screen
  // shows them when it gets them, and with the reduced view it shows the names and no placeholder for what is missing.
  // Mutation: StayGuests or the holder card printing `${email} · ${phone}` without the guard ("undefined · undefined"
  // appears under the suspension), or the note printed as String(r.note) ("undefined").
  it('the in-house view has no e-mail, phone or note of the holder, and the screen shows none and no placeholder', async () => {
    const full = {
      ...IN_HOUSE_VIEW,
      note: 'Kasni dolazak, napomena recepcije',
      holder: { ...IN_HOUSE_VIEW.holder, email: 'petar@example.com', phone: '+381601234567' },
      stays: [
        {
          ...IN_HOUSE_VIEW.stays[0],
          guests: [{ ...IN_HOUSE_VIEW.stays[0].guests[0], email: 'petar@example.com', phone: '+381601234567', note: null }],
        },
      ],
    };
    // Control: with an active licence the full view is shown.
    mockFetch({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'VALID' } },
      'GET /api/auth/me': { body: { role: 'receptionist' } },
      [`GET /api/reservations/${RES}`]: { body: full },
      'GET /api/unit-types': { body: [] },
      'GET /api/units': { body: [] },
      'GET /api/business-day': { body: { day: '2026-11-02' } },
      [`GET /api/reservations/${RES}/messages`]: { body: [] },
    });
    const open = render(<ReservationDetail id={RES} />);
    expect(await screen.findByText('Kasni dolazak, napomena recepcije')).toBeInTheDocument();
    expect(screen.getAllByText('petar@example.com · +381601234567')).toHaveLength(2);
    open.unmount();

    mockFetch(suspendedApi().routes);
    render(<ReservationDetail id={RES} />);
    expect(await screen.findByRole('listitem', { name: 'Petar Petrović' })).toHaveTextContent('Nosilac');
    await settled();
    const text = screen.getByRole('main').textContent ?? '';
    for (const absent of ['petar@example.com', '+381601234567', 'Kasni dolazak', 'undefined', 'null', ' · +', '@']) {
      expect([absent, text.includes(absent)]).toEqual([absent, false]);
    }
    // The names stay: the holder card and the stay's guest list.
    expect(screen.getAllByText('Petar Petrović', { selector: 'strong' })).toHaveLength(2);
  });

  // An arrival is not on the board; opened by its URL, GET /reservations/:id is 403 (InHouseGate), and the page says why.
  // Mutation: ReservationDetail.load swallowing the reservation's error (no alert, "Učitavanje…" stays).
  it('an arrival opened by its URL shows the suspension message and no check-in or check-out', async () => {
    mockFetch(suspendedApi().routes);
    render(
      <ReservationsLayout>
        <ReservationDetail id="77777777-7777-4777-8777-777777777777" />
      </ReservationsLayout>,
    );
    expect(await main().findByRole('alert')).toHaveTextContent(LOCKED);
    await settled();
    expect(main().queryByText('Učitavanje…')).toBeNull();
    expect(main().queryByRole('button', { name: 'Prijavi gosta' })).toBeNull();
    expect(main().queryByRole('button', { name: 'Odjavi gosta' })).toBeNull();
  });

  // New bookings are locked with a message: the menu entry is plain text, and /rezervacije/nova reads the unit lists,
  // gets 403 and shows the suspension message instead of the form.
  // Mutation: NewReservationLink without its read-only branch (a "Nova rezervacija" link appears), or with a fixed
  // "Licenca je istekla" title (the title assert fails), or the page rendering the form without options (the form is found).
  it('a new reservation is not offered: the menu entry is not a link and the form is replaced by the message', async () => {
    mockFetch(suspendedApi().routes);
    render(
      <ReservationsLayout>
        <NewReservationPage />
      </ReservationsLayout>,
    );
    expect(await main().findByRole('alert')).toHaveTextContent(LOCKED);
    await settled();
    expect(screen.queryByRole('form', { name: 'Nova rezervacija' })).toBeNull();
    const navigationBar = within(screen.getByRole('navigation', { name: 'Glavni meni' }));
    expect(navigationBar.queryByRole('link', { name: 'Nova rezervacija' })).toBeNull();
    const entry = navigationBar.getByText('Nova rezervacija');
    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveAttribute('title', 'Pretplata je suspendovana: nova rezervacija nije moguća.');
  });
});
