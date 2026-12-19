import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookingRequestForm } from './booking-request-form';

const KEY = 'pk_demo_hotel_2026_abcdef';
const STAY = { arrival: '2027-07-01', departure: '2027-07-04', adults: 2, children: 0 };
const TYPE = { id: '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02', name: 'Dvokrevetna soba' };

/** A Turnstile that hands out tok-1, tok-2, … : one at render, a new one at each reset. */
function fakeTurnstile() {
  let n = 0;
  let solved: ((t: string) => void) | null = null;
  const ts = {
    render: vi.fn((_el: HTMLElement, opts: Record<string, unknown>) => {
      solved = opts.callback as (t: string) => void;
      return 'w1';
    }),
    reset: vi.fn(() => setTimeout(() => solved?.(`tok-${++n}`), 0)),
    remove: vi.fn(),
    solve: () => act(() => solved?.(`tok-${++n}`)),
  };
  window.turnstile = ts;
  return ts;
}

type Answer = { status: number; body?: unknown } | Promise<{ status: number; body?: unknown }>;

/** fetch that answers each POST in turn and records the bodies. */
function hub(...answers: Answer[]) {
  const bodies: Array<Record<string, unknown>> = [];
  const fn = vi.fn(async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const a = await (answers.shift() ?? { status: 202, body: { requestId: 'r', status: 'received' } });
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return { fn, bodies };
}

function open(turnstileSiteKey: string | null = null, replyHours = 2) {
  return render(
    <BookingRequestForm
      publicKey={KEY}
      lang="sr"
      stay={STAY}
      unitType={TYPE}
      turnstileSiteKey={turnstileSiteKey}
      replyHours={replyHours}
      source="widget"
      onCancel={vi.fn()}
    />,
  );
}

function fill() {
  fireEvent.change(screen.getByLabelText('Ime'), { target: { value: 'Ana' } });
  fireEvent.change(screen.getByLabelText('Prezime'), { target: { value: 'Jovanović' } });
  fireEvent.change(screen.getByLabelText('E-pošta'), { target: { value: 'ana@example.com' } });
}

const send = () => fireEvent.click(screen.getByRole('button', { name: /Pošalji zahtev|Šaljemo/ }));

beforeEach(() => {
  delete window.turnstile;
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete window.turnstile;
});

describe('booking request form', () => {
  it('sends the request in the body (nothing personal in the URL) and confirms with the reply time', async () => {
    const { fn, bodies } = hub();
    open(null, 2);
    fill();
    send();
    expect(await screen.findByRole('status')).toHaveTextContent('Primili smo vaš zahtev. Odgovaramo u roku od 2 sata.');
    expect(fn.mock.calls[0][0]).toBe(`/api/hub/v1/public/${KEY}/requests`);
    expect(bodies[0]).toMatchObject({
      source: 'widget',
      guest: { firstName: 'Ana', lastName: 'Jovanović', email: 'ana@example.com' },
      unitTypeId: TYPE.id,
      ...STAY,
      language: 'sr',
    });
    expect(bodies[0]).not.toHaveProperty('turnstileToken');
  });

  it('forma bez Turnstile tokena ne šalje; with the token it sends it, solved for the booking_request action', async () => {
    const ts = fakeTurnstile();
    const { fn, bodies } = hub();
    open('0x4AAAAAAAsitekey');
    await waitFor(() => expect(ts.render).toHaveBeenCalled());
    expect(ts.render.mock.calls[0][1]).toMatchObject({ sitekey: '0x4AAAAAAAsitekey', action: 'booking_request' });
    fill();
    send();
    expect(await screen.findByRole('alert')).toHaveTextContent('Sačekajte da se završi provera da niste robot');
    expect(fn).not.toHaveBeenCalled();

    ts.solve();
    send();
    await screen.findByRole('status');
    expect(bodies).toHaveLength(1);
    expect(bodies[0].turnstileToken).toBe('tok-1');
  });

  it('dvostruki klik šalje isti key; a retry after a failure sends the same key with a new Turnstile token', async () => {
    const ts = fakeTurnstile();
    let fail!: (a: { status: number; body?: unknown }) => void;
    const { fn, bodies } = hub(new Promise((r) => (fail = r)));
    open('0x4AAAAAAAsitekey');
    await waitFor(() => expect(ts.render).toHaveBeenCalled());
    ts.solve();
    fill();
    send();
    send(); // the second click while the first is on its way
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(1));

    await act(async () => fail({ status: 503, body: { code: 'captcha_unavailable', message: 'x', details: null } }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Provera da niste robot trenutno ne radi');
    expect(ts.reset).toHaveBeenCalledWith('w1');
    // The reset hands out a fresh token; then the guest sends again.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pošalji zahtev' })).toBeEnabled());
    await act(() => new Promise((r) => setTimeout(r, 5)));
    send();
    await screen.findByRole('status');

    expect(bodies).toHaveLength(2);
    expect(bodies[1].key).toBe(bodies[0].key);
    expect(String(bodies[0].key)).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
    expect([bodies[0].turnstileToken, bodies[1].turnstileToken]).toEqual(['tok-1', 'tok-2']);
  });

  it('429 prikazuje poruku i ne briše formu', async () => {
    hub({ status: 429, body: { code: 'rate_limited', message: 'Previše zahteva.', details: null } });
    open();
    fill();
    send();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Previše pokušaja. Pokušajte ponovo za minut.');
    expect(alert).toHaveFocus();
    expect(screen.getByLabelText('Ime')).toHaveValue('Ana');
    expect(screen.getByLabelText('E-pošta')).toHaveValue('ana@example.com');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('403 and 422 are read by their code in Serbian, never as a raw error', async () => {
    hub(
      { status: 403, body: { code: 'module_not_licensed', message: 'x', details: null } },
      { status: 422, body: { code: 'validation_failed', message: 'x', details: { field: 'guest.email' } } },
      { status: 403, body: { code: 'captcha_failed', message: 'x', details: null } },
      { status: 409, body: { code: 'idempotency_key_reused', message: 'x', details: null } },
    );
    open();
    fill();
    send();
    expect(await screen.findByRole('alert')).toHaveTextContent('Online rezervacije trenutno nisu dostupne.');
    send();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Upišite ispravnu adresu e-pošte.'));
    send();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Provera da niste robot nije uspela.'));
    send();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Ovaj zahtev je već poslat sa drugim podacima.'));
  });
});
