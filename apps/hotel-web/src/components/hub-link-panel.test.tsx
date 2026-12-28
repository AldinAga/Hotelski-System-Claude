import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { HubLinkPanel } from './hub-link-panel';

const CODE = 'HUB-PAIR-CODE-0001';
const HUB = 'http://192.168.1.199:4210';
const UNPAIRED = { paired: false, connected: false, lastError: null, pending: 0, failed: 0, hubUrl: null, tenantSlug: null };
const CONNECTED = { paired: true, connected: true, lastError: null, pending: 2, failed: 0, hubUrl: HUB, tenantSlug: 'demo-hotel' };

function setup(role: string, status: object, extra: Parameters<typeof mockFetch>[0] = {}): Call[] {
  return mockFetch({
    'GET /api/auth/me': { body: { role } },
    'GET /api/hub/status': { body: status },
    ...extra,
  });
}

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function fillAndPair() {
  await userEvent.type(await screen.findByLabelText('Adresa huba'), HUB);
  await userEvent.type(screen.getByLabelText('Kod za uparivanje'), CODE);
  await userEvent.click(screen.getByRole('button', { name: 'Upari' }));
}

describe('HubLinkPanel', () => {
  it('shows "Povezano" with the hub and the counts', async () => {
    setup('manager', CONNECTED);
    render(<HubLinkPanel />);
    expect(await screen.findByText('Povezano')).toBeInTheDocument();
    expect(screen.getByText(/demo-hotel/)).toBeInTheDocument();
    expect(screen.getByText(/Poruka na čekanju: 2/)).toBeInTheDocument();
    // The manager sees the link but cannot pair.
    expect(screen.queryByRole('button', { name: 'Upari' })).toBeNull();
  });

  it('shows "Nije povezano" with the reason', async () => {
    setup('owner', { ...CONNECTED, connected: false, lastError: 'hub_refused' });
    render(<HubLinkPanel />);
    expect(await screen.findByText('Nije povezano.')).toBeInTheDocument();
    expect(screen.getByText(/Hub je odbio pristupni ključ ove instalacije/)).toBeInTheDocument();
    expect(screen.queryByText('Povezano')).toBeNull();
  });

  // Mutation: delete the hub_not_licensed entry of HUB_LINK_ERRORS -> the generic text appears and this fails.
  it('a hub that answers 403 (licence not active) does not tell the owner to pair again', async () => {
    setup('owner', { ...CONNECTED, connected: false, lastError: 'hub_not_licensed' });
    render(<HubLinkPanel />);
    expect(await screen.findByText(/Licenca nije aktivna na hubu\. Obratite se podršci\./)).toBeInTheDocument();
    expect(screen.queryByText(/Uparite instalaciju ponovo/)).toBeNull();
  });

  it('an installation that was never paired says so', async () => {
    setup('owner', UNPAIRED);
    render(<HubLinkPanel />);
    expect(await screen.findByText(/Nije povezano: instalacija još nije uparena sa hubom/)).toBeInTheDocument();
  });

  it('pairing sends the address and the code, then forgets the code and reads the status again', async () => {
    let paired = false;
    const calls = setup('owner', UNPAIRED, {
      'GET /api/hub/status': () => ({ body: paired ? CONNECTED : UNPAIRED }),
      'POST /api/hub/pair': () => {
        paired = true;
        return { status: 201, body: { tenantSlug: 'demo-hotel' } };
      },
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(<HubLinkPanel />);
    await fillAndPair();
    expect(await screen.findByRole('status')).toHaveTextContent('Instalacija je uparena sa hubom (demo-hotel).');
    expect(await screen.findByText('Povezano')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST')).toEqual([{ method: 'POST', url: '/api/hub/pair', body: { hubUrl: HUB, code: CODE } }]);
    expect(calls.filter((c) => c.url === '/api/hub/status')).toHaveLength(2);

    expect(screen.getByLabelText('Kod za uparivanje')).toHaveValue('');
    expect(screen.queryByDisplayValue(CODE)).toBeNull();
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it('a refused code shows why, and the code is not kept either', async () => {
    setup('owner', UNPAIRED, { 'POST /api/hub/pair': apiError(422, 'hub_pairing_failed') });
    render(<HubLinkPanel />);
    await fillAndPair();
    expect(await screen.findByRole('alert')).toHaveTextContent('Hub je odbio kod za uparivanje.');
    expect(screen.getByLabelText('Kod za uparivanje')).toHaveValue('');
    expect(screen.getByLabelText('Adresa huba')).toHaveValue(HUB);
  });

  // POST /hub/pair is class B. After expiry the status stays readable (hub.view); under a lock the API refuses it too, yet
  // the owner's form is drawn anyway, so the button must be off by itself.
  // Mutation: drop readOnly from the button and submit() -> every case fails; readOnly from the mode alone -> revoked fails.
  it.each([
    ['expired (safe mode)', 'EXPIRED', undefined, 'Licenca je istekla', { body: UNPAIRED }],
    ['suspended', 'EXPIRED', 'suspended', 'Pretplata je suspendovana', apiError(403, 'licence_suspended')],
    ['revoked but still VALID', 'VALID', 'revoked', 'Instalacija je opozvana', apiError(403, 'licence_revoked')],
  ] as const)('%s: the owner cannot pair, and the form says why', async (_name, state, subscriptionStatus, why, status) => {
    const calls = setup('owner', UNPAIRED, {
      'GET /api/licence': { body: { activated: true, modules: ['hotel.website'], limits: {}, state, subscriptionStatus } },
      'GET /api/hub/status': status,
    });
    render(<HubLinkPanel />);
    expect(await screen.findByText(`${why}: uparivanje sa hubom nije moguće.`)).toBeInTheDocument();
    await fillAndPair();
    expect(screen.getByRole('button', { name: 'Upari' })).toBeDisabled();
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('a receptionist gets neither the status nor the form', async () => {
    const calls = setup('receptionist', CONNECTED);
    render(<HubLinkPanel />);
    expect(await screen.findByText(/samo za vlasnika i menadžera/)).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    expect(calls.some((c) => c.url === '/api/hub/status')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Upari' })).toBeNull();
  });
});
