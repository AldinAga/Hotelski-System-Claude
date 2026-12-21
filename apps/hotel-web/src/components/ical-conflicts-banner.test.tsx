import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IcalConflict, IcalFeed } from '@/lib/ical-types';
import { apiError, mockFetch, type Call } from '@/test/fetch-mock';
import { IcalConflictsBanner } from './ical-conflicts-banner';

const NOW = new Date('2026-12-20T15:00:00Z');

const STAY_CONFLICT: IcalConflict = {
  id: 'c1',
  feedId: 'f1',
  unitId: 'u2',
  unitName: 'Apartman 2',
  channel: 'airbnb',
  kind: 'stay',
  nightFrom: '2027-01-12',
  nightTo: '2027-01-14',
  stayId: 's1',
  reservationId: 'r1',
  reservationNumber: 'R-2026-000042',
  detectedAt: '2026-12-20T14:00:00Z',
};

const CANCELLED: IcalConflict = {
  ...STAY_CONFLICT,
  id: 'c2',
  kind: 'cancelled_on_channel',
  stayId: null,
  reservationNumber: 'R-2026-000043',
  reservationId: 'r2',
};

function feed(over: Partial<IcalFeed>): IcalFeed {
  return {
    id: 'f1',
    unitId: 'u2',
    unitName: 'Apartman 2',
    direction: 'import',
    channel: 'airbnb',
    enabled: true,
    urlHost: 'www.airbnb.com',
    status: 'ok',
    lastSuccessAt: NOW.toISOString(),
    lastAttemptAt: NOW.toISOString(),
    lastErrorCode: null,
    consecutiveErrors: 0,
    warnings: [],
    activeEvents: 1,
    nextPullAt: null,
    tokenRotatedAt: null,
    ...over,
  };
}

const banner = () => screen.queryByRole('region', { name: 'Upozorenja iCal kalendara' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('IcalConflictsBanner', () => {
  it('baner prikazuje konflikt i zastareli feed', async () => {
    mockFetch({
      'GET /api/ical/conflicts': { body: [STAY_CONFLICT] },
      'GET /api/ical/feeds': {
        body: [
          // Last good pull 7 h ago: stale. A healthy feed and a paused one add nothing.
          feed({ id: 'f1', status: 'stale', lastSuccessAt: new Date(NOW.getTime() - 7 * 3_600_000).toISOString() }),
          feed({ id: 'f2', unitName: 'Apartman 3' }),
          feed({ id: 'f3', unitName: 'Apartman 4', status: 'paused', enabled: false }),
        ],
      },
    });
    render(<IcalConflictsBanner enabled mode="full" reloadKey={0} />);
    await vi.waitFor(() => expect(banner()).not.toBeNull());
    const items = within(banner()!).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toHaveLength(2);
    expect(items[0]).toContain('Moguća dupla rezervacija: Apartman 2, 12.1.2027 – 14.1.2027 (Airbnb).');
    expect(items[0]).toContain('R-2026-000042');
    expect(items[1]).toContain('Airbnb za Apartman 2 nije sinhronizovan 7 h (zastarelo od ');
    // The sync closes a stay conflict itself: no button for it, a link to our reservation instead.
    expect(within(banner()!).queryByRole('button')).toBeNull();
    expect(within(banner()!).getByRole('link', { name: 'Otvori rezervaciju' })).toHaveAttribute('href', '/rezervacije/r1');
  });

  it('a failing feed shows its reason; nothing to say means no banner', async () => {
    mockFetch({
      'GET /api/ical/conflicts': { body: [] },
      'GET /api/ical/feeds': { body: [feed({ status: 'failing', consecutiveErrors: 2, lastErrorCode: 'timeout' })] },
    });
    render(<IcalConflictsBanner enabled mode="full" reloadKey={0} />);
    await vi.waitFor(() => expect(banner()).toHaveTextContent('Airbnb za Apartman 2: povlačenje ne uspeva: kanal nije odgovorio na vreme.'));
  });

  it('bez modula nema banera: nothing is read', () => {
    const calls = mockFetch({
      'GET /api/ical/conflicts': { body: [STAY_CONFLICT] },
      'GET /api/ical/feeds': { body: [] },
    });
    render(<IcalConflictsBanner enabled={false} mode="full" reloadKey={0} />);
    expect(banner()).toBeNull();
    expect(calls).toEqual([]);
  });

  it('„Otkazano na kanalu?" is closed by the front desk; the list is read again', async () => {
    let open = [STAY_CONFLICT, CANCELLED];
    const calls = mockFetch({
      'GET /api/ical/conflicts': () => ({ body: open }),
      'GET /api/ical/feeds': { body: [] },
      'POST /api/ical/conflicts/c2/resolve': (_c: Call) => {
        open = [STAY_CONFLICT];
        return { status: 204 };
      },
    });
    const user = userEvent.setup();
    render(<IcalConflictsBanner enabled mode="full" reloadKey={0} />);
    const close = await screen.findByRole('button', { name: 'Zatvori stavku: Apartman 2, R-2026-000043' });
    expect(banner()).toHaveTextContent('Otkazano na kanalu? Airbnb više nema rezervaciju R-2026-000043');
    await user.click(close);
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /Zatvori stavku/ })).toBeNull());
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toEqual(['/api/ical/conflicts/c2/resolve']);
    expect(banner()).toHaveTextContent('Moguća dupla rezervacija');
  });

  it('rrule_ignored: Serbian text, no button and no link (the sync closes it)', async () => {
    mockFetch({
      'GET /api/ical/conflicts': {
        body: [{ ...STAY_CONFLICT, id: 'c3', kind: 'rrule_ignored', stayId: null, reservationId: null, reservationNumber: null }],
      },
      'GET /api/ical/feeds': { body: [] },
    });
    render(<IcalConflictsBanner enabled mode="full" reloadKey={0} />);
    await vi.waitFor(() => expect(banner()).toHaveTextContent('Događaj se ponavlja po pravilu koje ne podržavamo'));
    expect(banner()).toHaveTextContent('proverite kanal ručno');
    expect(within(banner()!).queryByRole('button')).toBeNull();
    expect(within(banner()!).queryByRole('link')).toBeNull();
  });

  it('a refused close is announced as an alert, the item stays', async () => {
    mockFetch({
      'GET /api/ical/conflicts': { body: [CANCELLED] },
      'GET /api/ical/feeds': { body: [] },
      'POST /api/ical/conflicts/c2/resolve': apiError(404, 'ical_conflict_not_found'),
    });
    const user = userEvent.setup();
    render(<IcalConflictsBanner enabled mode="full" reloadKey={0} />);
    await user.click(await screen.findByRole('button', { name: /Zatvori stavku/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Stavka ne postoji. Osvežite stranicu.');
    expect(screen.getByRole('button', { name: /Zatvori stavku/ })).toBeEnabled();
  });

  it('safe mode: the item is shown, closing it is off', async () => {
    mockFetch({
      'GET /api/ical/conflicts': { body: [CANCELLED] },
      'GET /api/ical/feeds': { body: [] },
    });
    render(<IcalConflictsBanner enabled mode="safe" reloadKey={0} />);
    expect(await screen.findByRole('button', { name: /Zatvori stavku/ })).toBeDisabled();
  });
});
