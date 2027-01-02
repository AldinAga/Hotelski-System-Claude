import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EturistaRow, ExportBundle } from '@/lib/eturista-types';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { EturistaQueue } from './eturista-queue';

const STAY = '11111111-1111-4111-8111-111111111111';
const ANA_ID = `${STAY}.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
const BOJAN_ID = `${STAY}.bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`;
const CEDA_ID = '22222222-2222-4222-8222-222222222222.cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const row = (over: Partial<EturistaRow>): EturistaRow => ({
  stayGuestId: ANA_ID,
  stayId: STAY,
  reservationNumber: 'R-2026-000001',
  guestName: 'Ana Anić',
  unitName: 'Soba 101',
  eturistaObjectId: 'OBJ-7',
  kind: 'check_in',
  status: 'pending',
  arrival: '2026-11-02',
  departure: '2026-11-05',
  missingFields: [],
  reference: null,
  note: null,
  ...over,
});

const ANA = row({ missingFields: ['birthDate', 'documentNumber'] });
const BOJAN = row({ stayGuestId: BOJAN_ID, guestName: 'Bojan Bošković', status: 'sent', reference: 'REF-1' });
const CEDA = row({ stayGuestId: CEDA_ID, stayId: '22222222-2222-4222-8222-222222222222', guestName: 'Čedomir Čolić', unitName: 'Apartman 2', eturistaObjectId: null, status: 'failed' });

// A made-up document number: it may appear only in the printout, never in the list.
const DOC = 'TEST-000123';

const BUNDLE: ExportBundle = {
  day: '2026-11-02',
  kind: 'check_in',
  objects: [
    {
      eturistaObjectId: 'OBJ-7',
      rows: [
        {
          ...ANA,
          fields: { sex: 'F', birthDate: '1990-04-01', citizenship: 'RS', documentType: 'passport', documentNumber: DOC, address: 'Primer 1, Grad' },
        },
      ],
    },
  ],
};

type Route = Parameters<typeof mockFetch>[0][string];

function setup(opts: { state?: string; inRows?: EturistaRow[]; outRows?: EturistaRow[]; extra?: Record<string, Route> } = {}): Call[] {
  const { state = 'VALID', inRows = [ANA, BOJAN, CEDA], outRows = [] } = opts;
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules: ['hotel.core', 'hotel.eturista'], limits: {}, state } },
    'GET /api/eturista/queue': (call) => ({ body: call.url.includes('kind=check_out') ? outRows : inRows }),
    ...opts.extra,
  });
}

const posts = (calls: Call[]) => calls.filter((c) => c.method === 'POST');

beforeEach(() => {
  vi.spyOn(window, 'print').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('EturistaQueue', () => {
  // Mutation: render one table for every row (no groupByObject) or label missingFields with the API names -> fails.
  it('groups the rows by object, the null group last, and names the missing fields in Serbian without values', async () => {
    const calls = setup();
    render(<EturistaQueue />);
    const obj = await screen.findByRole('region', { name: 'Objekat OBJ-7' });
    const none = screen.getByRole('region', { name: 'Jedinice bez šifre objekta' });
    expect(within(obj).getByRole('heading', { name: 'Objekat OBJ-7 (2)' })).toBeInTheDocument();
    expect(within(obj).getByText('Ana Anić')).toBeInTheDocument();
    expect(within(obj).getByText('Bojan Bošković')).toBeInTheDocument();
    expect(within(none).getByText('Čedomir Čolić')).toBeInTheDocument();
    expect(obj.compareDocumentPosition(none) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const ana = within(obj).getByText('Ana Anić').closest('tr') as HTMLElement;
    expect(within(ana).getByText('Datum rođenja, Broj dokumenta')).toBeInTheDocument();
    expect(within(ana).getByText('e-Turista: čeka')).toBeInTheDocument();
    // The first read leaves the day to the API (its default is the open business day).
    expect(calls.find((c) => c.url.startsWith('/api/eturista/queue'))?.url).toBe('/api/eturista/queue?kind=check_in');
    // The list never asked for the export, which is audited.
    expect(calls.some((c) => c.url.startsWith('/api/eturista/export'))).toBe(false);
  });

  // Mutation: show the buttons for a sent row -> the sent row has "Označi kao uneto" and this fails.
  it('a sent row is final: no buttons; a failed row is retried by marking it again, without a second "Neuspelo"', async () => {
    setup();
    render(<EturistaQueue />);
    const bojan = (await screen.findByText('Bojan Bošković')).closest('tr') as HTMLElement;
    expect(within(bojan).queryByRole('button')).toBeNull();
    expect(within(bojan).getByText('Referenca: REF-1')).toBeInTheDocument();
    const ceda = screen.getByText('Čedomir Čolić').closest('tr') as HTMLElement;
    expect(within(ceda).getByRole('button', { name: 'Označi kao uneto: Čedomir Čolić' })).toBeEnabled();
    expect(within(ceda).queryByRole('button', { name: /^Neuspelo/ })).toBeNull();
    expect(within(ceda).getByRole('button', { name: 'Nije obavezno: Čedomir Čolić' })).toBeEnabled();
  });

  // Mutation: send to check-out for every kind, or drop the reference from the body -> the recorded call differs.
  it('Označi kao uneto sends POST /eturista/check-in/:id with sent and the reference, and reads the list again', async () => {
    const calls = setup({ extra: { [`POST /api/eturista/check-in/${ANA_ID}`]: { body: { ...ANA, status: 'sent' } } } });
    const user = userEvent.setup();
    render(<EturistaQueue />);
    await user.click(await screen.findByRole('button', { name: 'Označi kao uneto: Ana Anić' }));
    const dialog = screen.getByRole('dialog', { name: 'Označi kao uneto: Ana Anić' });
    await user.type(within(dialog).getByLabelText('Referenca sa portala (nije obavezno)'), 'PORTAL-42');
    await user.click(within(dialog).getByRole('button', { name: 'Potvrdi' }));
    expect(await screen.findByText('Ana Anić: označeno kao uneto na e-Turistu.')).toBeInTheDocument();
    expect(posts(calls)).toEqual([{ method: 'POST', url: `/api/eturista/check-in/${ANA_ID}`, body: { status: 'sent', reference: 'PORTAL-42' } }]);
    expect(calls.filter((c) => c.url.startsWith('/api/eturista/queue'))).toHaveLength(2);
  });

  // Mutation: always post to check-in -> the check-out row goes to the wrong route.
  it('on the check-out list the mark goes to /eturista/check-out/:id', async () => {
    const out = row({ kind: 'check_out', status: 'pending' });
    const calls = setup({ outRows: [out], extra: { [`POST /api/eturista/check-out/${ANA_ID}`]: { body: { ...out, status: 'sent' } } } });
    const user = userEvent.setup();
    render(<EturistaQueue />);
    await screen.findByText('Bojan Bošković');
    await user.selectOptions(screen.getByLabelText('Vrsta'), 'check_out');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/eturista/queue?kind=check_out')).toBe(true));
    await user.click(await screen.findByRole('button', { name: 'Označi kao uneto: Ana Anić' }));
    await user.click(screen.getByRole('button', { name: 'Potvrdi' }));
    await screen.findByText('Ana Anić: označeno kao uneto na e-Turistu.');
    expect(posts(calls)).toEqual([{ method: 'POST', url: `/api/eturista/check-out/${ANA_ID}`, body: { status: 'sent' } }]);
  });

  // Mutation: leave day out of the query -> the read for 1.11.2026 is never made.
  it('a chosen day is sent with the read', async () => {
    const calls = setup();
    render(<EturistaQueue />);
    await screen.findByText('Bojan Bošković');
    fireEvent.change(screen.getByLabelText('Dan'), { target: { value: '2026-11-01' } });
    await waitFor(() => expect(calls.some((c) => c.url === '/api/eturista/queue?kind=check_in&day=2026-11-01')).toBe(true));
  });

  // Mutation: drop the empty-reason check -> a POST without a note is sent.
  it('Nije obavezno asks for the reason before sending, then sends it as the note', async () => {
    const calls = setup({ extra: { [`POST /api/eturista/check-in/${ANA_ID}`]: { body: { ...ANA, status: 'not_required' } } } });
    const user = userEvent.setup();
    render(<EturistaQueue />);
    await user.click(await screen.findByRole('button', { name: 'Nije obavezno: Ana Anić' }));
    const dialog = screen.getByRole('dialog', { name: 'Nije obavezno: Ana Anić' });
    await user.click(within(dialog).getByRole('button', { name: 'Potvrdi' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Unesite razlog.');
    expect(posts(calls)).toEqual([]);
    await user.type(within(dialog).getByLabelText('Razlog'), 'Obveznik je vlasnik jedinice');
    await user.click(within(dialog).getByRole('button', { name: 'Potvrdi' }));
    await screen.findByText('Ana Anić: označeno da prijava nije obavezna.');
    expect(posts(calls)).toEqual([
      { method: 'POST', url: `/api/eturista/check-in/${ANA_ID}`, body: { status: 'not_required', note: 'Obveznik je vlasnik jedinice' } },
    ]);
  });

  // Mutation: send the reason as reference (or not at all) for failed -> the body differs.
  it('Neuspelo asks for the reason too and sends failed with the note', async () => {
    const calls = setup({ extra: { [`POST /api/eturista/check-in/${ANA_ID}`]: { body: { ...ANA, status: 'failed' } } } });
    const user = userEvent.setup();
    render(<EturistaQueue />);
    await user.click(await screen.findByRole('button', { name: 'Neuspelo: Ana Anić' }));
    await user.type(screen.getByLabelText('Razlog'), 'Portal ne radi');
    await user.click(screen.getByRole('button', { name: 'Potvrdi' }));
    await screen.findByText(/Ana Anić: označeno kao neuspelo/);
    expect(posts(calls)[0].body).toEqual({ status: 'failed', note: 'Portal ne radi' });
  });

  // Mutation: show err.message instead of messageFor(err) -> the server text appears instead of the dictionary.
  it.each([
    ['eturista_status_final', 'Ova prijava je već uneta na e-Turistu i više se ne menja.'],
    ['eturista_not_reported', 'Odjava se beleži tek kad je prijava gosta uneta na e-Turistu (ili nije obavezna).'],
  ])('409 %s shows the dictionary message and reads the list again', async (code, text) => {
    const calls = setup({ extra: { [`POST /api/eturista/check-in/${ANA_ID}`]: apiError(409, code, 'server text') } });
    const user = userEvent.setup();
    render(<EturistaQueue />);
    await user.click(await screen.findByRole('button', { name: 'Označi kao uneto: Ana Anić' }));
    await user.click(screen.getByRole('button', { name: 'Potvrdi' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText('server text')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith('/api/eturista/queue'))).toHaveLength(2));
  });

  // Mutation: block both kinds in safe mode (or neither) -> one of the two halves fails.
  it('safe mode: check-in marks are disabled with the reason, check-out marks stay active', async () => {
    const out = row({ kind: 'check_out' });
    setup({ state: 'EXPIRED', outRows: [out] });
    const user = userEvent.setup();
    render(<EturistaQueue />);
    expect(await screen.findByText('Licenca je istekla: prijava gosta se ne može označiti.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Označi kao uneto: Ana Anić' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Nije obavezno: Ana Anić' })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Vrsta'), 'check_out');
    const mark = await screen.findByRole('button', { name: 'Označi kao uneto: Ana Anić' });
    await waitFor(() => expect(mark).toBeEnabled());
    expect(screen.queryByText(/prijava gosta se ne može označiti/)).toBeNull();
  });

  // Mutation: block only check-in at 'none' -> the check-out button stays enabled.
  it('an invalid licence disables the check-out marks too', async () => {
    const calls = setup({ state: 'INVALID', outRows: [row({ kind: 'check_out' })] });
    const user = userEvent.setup();
    render(<EturistaQueue />);
    await screen.findByText('Licenca nije ispravna: prijava gosta se ne može označiti.');
    await user.selectOptions(screen.getByLabelText('Vrsta'), 'check_out');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/eturista/queue?kind=check_out')).toBe(true));
    expect(await screen.findByText('Licenca nije ispravna: odjava gosta se ne može označiti.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Označi kao uneto: Ana Anić' })).toBeDisabled();
  });

  // eturista.check_out is in SUSPENDED_STILL_ALLOWED (owner decision Q3), eturista.check_in is not.
  // Mutation: drop "lock !== null" from the check-in block -> the check-in mark stays enabled; block check-out under a
  // lock too -> the check-out mark is disabled and the second half fails.
  it('a suspended subscription disables the check-in marks with its own reason and keeps the check-out marks active', async () => {
    const out = row({ kind: 'check_out' });
    const calls = mockFetch({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core', 'hotel.eturista'], limits: {}, state: 'EXPIRED', subscriptionStatus: 'suspended' } },
      'GET /api/eturista/queue': (call) => ({ body: call.url.includes('kind=check_out') ? [out] : [ANA] }),
    });
    const user = userEvent.setup();
    render(<EturistaQueue />);
    // Under a lock the screen opens on the check-outs: the check-in list is empty there.
    const mark = await screen.findByRole('button', { name: 'Označi kao uneto: Ana Anić' });
    expect(calls.some((c) => c.url === '/api/eturista/queue?kind=check_out')).toBe(true);
    await waitFor(() => expect(mark).toBeEnabled());
    expect(screen.queryByText(/gosta se ne može označiti/)).toBeNull();
    await user.selectOptions(screen.getByLabelText('Vrsta'), 'check_in');
    expect(await screen.findByText('Pretplata je suspendovana: prijava gosta se ne može označiti.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Označi kao uneto: Ana Anić' })).toBeDisabled();
  });

  it.each(['open', 'loading'] as const)('replaces unrestricted departures on suspension with the print preview %s', async (preview) => {
    const today = row({ kind: 'check_out', reference: 'ODJAVA-1', note: 'Stara napomena' });
    const older = { ...BOJAN, kind: 'check_out' as const, status: 'failed' as const };
    const redacted = { ...today, reference: null, note: null };
    let suspended = false;
    let releaseQueue!: () => void;
    const restrictedQueue = new Promise<void>((resolve) => { releaseQueue = resolve; });
    let releaseExport!: () => void;
    const exportResponse = new Promise<void>((resolve) => { releaseExport = resolve; });
    const calls = setup({
      extra: {
        'GET /api/licence': () => ({ body: {
          activated: true, modules: ['hotel.core', 'hotel.eturista'], limits: {},
          state: suspended ? 'EXPIRED' : 'VALID', expiryMode: 'safe_mode',
          subscriptionStatus: suspended ? 'suspended' : 'active',
        } }),
        'GET /api/eturista/queue': async ({ url }) => {
          if (!url.includes('kind=check_out')) return { body: [] };
          if (!suspended) return { body: [today, older] };
          await restrictedQueue;
          return { body: [redacted] };
        },
        'GET /api/eturista/export': async () => {
          if (preview === 'loading') await exportResponse;
          return { body: { ...BUNDLE, kind: 'check_out' } };
        },
      },
    });
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const user = userEvent.setup();
    render(<EturistaQueue />);
    try {
      await user.selectOptions(screen.getByLabelText('Vrsta'), 'check_out');
      expect(await screen.findByText('Bojan Bošković')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Štampaj listu' }));
      expect(calls.some((call) => call.url === '/api/eturista/export?kind=check_out')).toBe(true);
      if (preview === 'open') expect(await screen.findByText(DOC)).toBeInTheDocument();

      suspended = true;
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(screen.queryByText('Bojan Bošković')).toBeNull();
      expect(screen.queryByText('Napomena: Stara napomena')).toBeNull();
      expect(screen.queryByText('Referenca: ODJAVA-1')).toBeNull();
      expect(screen.queryByText(DOC)).toBeNull();
      expect(screen.getByLabelText('Vrsta')).toHaveValue('check_out');
      await act(async () => { releaseQueue(); });
      expect(await screen.findByRole('button', { name: 'Označi kao uneto: Ana Anić' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Štampaj listu' })).toBeDisabled();
    } finally {
      await act(async () => {
        releaseQueue();
        releaseExport();
      });
      visibility.mockRestore();
    }
    expect(screen.queryByText(DOC)).toBeNull();
    expect(window.print).toHaveBeenCalledTimes(preview === 'open' ? 1 : 0);
  });

  // Mutation: show err.message on a failed read -> the server text appears instead of the dictionary.
  it('a refused read under a suspension shows the dictionary text, not the raw error', async () => {
    mockFetch({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core', 'hotel.eturista'], limits: {}, state: 'EXPIRED', subscriptionStatus: 'suspended' } },
      'GET /api/eturista/queue': apiError(403, 'licence_suspended', 'server text'),
    });
    render(<EturistaQueue />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Pretplata je suspendovana ili otkazana. Obratite se podršci.');
    expect(screen.queryByText('server text')).toBeNull();
    expect(screen.queryByText('Učitavanje…')).toBeNull();
  });

  // Mutation: render the printout from the queue rows (no export call) -> the document number never appears.
  it('Štampaj listu reads the export on click, shows the document number only there and opens printing', async () => {
    const calls = setup({ extra: { 'GET /api/eturista/export': { body: BUNDLE } } });
    const user = userEvent.setup();
    render(<EturistaQueue />);
    await screen.findByText('Bojan Bošković');
    expect(screen.queryByText(DOC)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Štampaj listu' }));
    const printout = await screen.findByRole('region', { name: 'e-Turista: prijave za 2.11.2026' });
    expect(within(printout).getByText(DOC)).toBeInTheDocument();
    expect(within(printout).getByText('Pasoš')).toBeInTheDocument();
    expect(within(printout).getByText('ženski')).toBeInTheDocument();
    expect(calls.filter((c) => c.url.startsWith('/api/eturista/export')).map((c) => c.url)).toEqual(['/api/eturista/export?kind=check_in']);
    expect(window.print).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Zatvori pregled za štampu' }));
    expect(screen.queryByText(DOC)).toBeNull();
  });

  // Mutation: call window.print before the export answered (or swallow the error) -> print is called or no message shows.
  it('a server without its key answers the export with 503: the message, no printout', async () => {
    setup({ extra: { 'GET /api/eturista/export': apiError(503, 'licensing_not_configured') } });
    const user = userEvent.setup();
    render(<EturistaQueue />);
    await screen.findByText('Bojan Bošković');
    await user.click(screen.getByRole('button', { name: 'Štampaj listu' }));
    expect(await screen.findByText('Licenciranje na serveru nije podešeno. Obratite se podršci.')).toBeInTheDocument();
    expect(window.print).not.toHaveBeenCalled();
  });

  // Mutation: drop the empty-list text or the rows.length check on Štampaj listu -> one of the two assertions fails.
  it('an empty list says so and offers no printout', async () => {
    setup({ inRows: [] });
    render(<EturistaQueue />);
    expect(await screen.findByText('Nema gostiju na listi (prijave).')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Štampaj listu' })).toBeDisabled();
  });
});
