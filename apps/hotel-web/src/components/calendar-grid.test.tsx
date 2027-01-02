import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch } from '@/test/fetch-mock';
import type { CalendarBar, CalendarView } from '@/lib/types';
import { CalendarGrid, CalendarLegend } from './calendar-grid';

const DBL = '11111111-1111-4111-8111-111111111111';
const SGL = '99999999-9999-4999-8999-999999999999';
const U101 = '22222222-2222-4222-8222-222222222222';
const U102 = '33333333-3333-4333-8333-333333333333';
const U201 = '44444444-4444-4444-8444-444444444444';

const DAYS = Array.from({ length: 14 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);

function view(over: Partial<CalendarView> = {}): CalendarView {
  return {
    days: DAYS,
    availability: [
      { scope: { kind: 'unit_type', id: DBL }, label: 'Dvokrevetna', free: DAYS.map((_, i) => (i === 2 ? 0 : 1)) },
    ],
    units: [
      {
        id: U101,
        name: 'Soba 101',
        unitTypeId: DBL,
        cleanliness: 'clean',
        bars: [
          {
            kind: 'stay',
            stayId: 's1',
            reservationId: 'r1',
            number: 'R-2026-000001',
            guest: 'Petar Petrović',
            arrival: '2026-11-03',
            departure: '2026-11-06',
            status: 'expected',
          },
          { kind: 'block', blockId: 'b1', from: '2026-11-10', to: '2026-11-12', reason: 'maintenance' },
        ],
      },
      { id: U102, name: 'Soba 102', unitTypeId: DBL, cleanliness: 'dirty', bars: [] },
      { id: U201, name: 'Soba 201', unitTypeId: SGL, cleanliness: 'clean', bars: [] },
    ],
    unassigned: [
      {
        stayId: 's9',
        reservationId: 'r9',
        number: 'R-2026-000009',
        guest: 'Ana Anić',
        unitTypeId: DBL,
        arrival: '2026-11-07',
        departure: '2026-11-09',
        version: 4,
      },
    ],
    ...over,
  };
}

function setup(over: Partial<CalendarView> = {}, readOnly = false) {
  const onPickCell = vi.fn();
  const onAssign = vi.fn();
  const onMove = vi.fn();
  render(<CalendarGrid view={view(over)} readOnly={readOnly} onPickCell={onPickCell} onAssign={onAssign} onMove={onMove} />);
  return { onPickCell, onAssign, onMove };
}

describe('CalendarGrid', () => {
  it('traka boravka zauzima tačno broj noći', () => {
    setup();
    // Column 1 holds the unit name; 3 Nov is the third day, so column 4; 3 nights.
    const bar = screen.getByRole('link', { name: /R-2026-000001/ });
    expect(bar.style.gridColumn).toBe('4 / span 3');
    expect(bar).toHaveAttribute('href', '/rezervacije/r1');
    expect(bar).toHaveTextContent('Petar Petrović');
    // A block is drawn the same way: 10 and 11 Nov.
    expect(screen.getByTitle(/Blokada/).style.gridColumn).toBe('11 / span 2');
  });

  it('boravak koji počinje pre opsega počinje od prve kolone', () => {
    setup({
      units: [
        {
          id: U101,
          name: 'Soba 101',
          unitTypeId: DBL,
          cleanliness: 'clean',
          bars: [
            {
              kind: 'stay',
              stayId: 's1',
              reservationId: 'r1',
              number: 'R-2026-000001',
              guest: 'Petar Petrović',
              arrival: '2026-10-28',
              departure: '2026-11-03',
              status: 'in_house',
            },
            {
              kind: 'stay',
              stayId: 's2',
              reservationId: 'r2',
              number: 'R-2026-000002',
              guest: 'Jovan Jović',
              arrival: '2026-11-13',
              departure: '2026-11-20',
              status: 'expected',
            },
          ],
        },
      ],
    });
    const early = screen.getByRole('link', { name: /R-2026-000001/ });
    expect(early.style.gridColumn).toBe('2 / span 2');
    expect(early).toHaveClass('cont-before');
    expect(early).not.toHaveClass('cont-after');
    // Leaving after the range: clipped to the last column, marked as going on.
    const late = screen.getByRole('link', { name: /R-2026-000002/ });
    expect(late.style.gridColumn).toBe('14 / span 2');
    expect(late).toHaveClass('cont-after');
  });

  it('a stay arriving on the first shown day has no "continues" edge', () => {
    setup({
      units: [
        {
          id: U101,
          name: 'Soba 101',
          unitTypeId: DBL,
          cleanliness: 'clean',
          bars: [
            {
              kind: 'stay',
              stayId: 's1',
              reservationId: 'r1',
              number: 'R-2026-000001',
              guest: 'Petar Petrović',
              arrival: '2026-11-01',
              departure: '2026-11-03',
              status: 'in_house',
            },
          ],
        },
      ],
    });
    const bar = screen.getByRole('link', { name: /R-2026-000001/ });
    expect(bar.style.gridColumn).toBe('2 / span 2');
    expect(bar).not.toHaveClass('cont-before');
    expect(bar).not.toHaveClass('cont-after');
    expect(bar).not.toHaveAttribute('title');
  });

  it('the unassigned list shows the real dates, also of a stay reaching beyond the range', () => {
    setup({
      unassigned: [
        {
          stayId: 's9',
          reservationId: 'r9',
          number: 'R-2026-000009',
          guest: 'Ana Anić',
          unitTypeId: DBL,
          arrival: '2026-10-30',
          departure: '2026-11-20',
          version: 4,
        },
      ],
    });
    const item = screen.getByRole('listitem', { name: /R-2026-000009/ });
    expect(item).toHaveTextContent('30.10.2026 – 20.11.2026');
    // The bar is still clipped to the shown days, with both edges marked.
    const bar = screen.getByRole('link', { name: /R-2026-000009/ });
    expect(bar.style.gridColumn).toBe('2 / span 14');
    expect(bar).toHaveClass('cont-before');
    expect(bar).toHaveClass('cont-after');
  });

  it('a click on an empty day of a unit asks for a new reservation on that unit and day', async () => {
    const { onPickCell } = setup();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Soba 102, 4.11.2026' }));
    expect(onPickCell).toHaveBeenCalledWith(U102, '2026-11-04');
  });

  it('shows the free count per type and day', () => {
    setup();
    const row = screen.getByRole('row', { name: 'Slobodno: Dvokrevetna' });
    const cells = within(row).getAllByRole('cell');
    expect(cells.map((c) => c.textContent)).toEqual(DAYS.map((_, i) => (i === 2 ? '0' : '1')));
  });

  it('dragging an unassigned stay onto a unit of its type assigns it; another type does not accept it', () => {
    const { onAssign } = setup();
    const bar = screen.getByRole('link', { name: /R-2026-000009/ });
    expect(bar).toHaveAttribute('draggable', 'true');

    fireEvent.dragStart(bar);
    fireEvent.dragOver(screen.getByRole('row', { name: 'Soba 201' }));
    fireEvent.drop(screen.getByRole('row', { name: 'Soba 201' }));
    expect(onAssign).not.toHaveBeenCalled();

    fireEvent.dragStart(bar);
    fireEvent.dragOver(screen.getByRole('row', { name: 'Soba 102' }));
    fireEvent.drop(screen.getByRole('row', { name: 'Soba 102' }));
    expect(onAssign).toHaveBeenCalledWith(expect.objectContaining({ stayId: 's9', reservationId: 'r9', version: 4 }), U102);
  });

  it('without dragging: a select on the unassigned stay offers only units of its type', async () => {
    const { onAssign } = setup();
    const user = userEvent.setup();
    const item = screen.getByRole('listitem', { name: /R-2026-000009/ });
    const select = within(item).getByLabelText('Jedinica');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Izaberite jedinicu',
      'Soba 101',
      'Soba 102',
    ]);
    await user.selectOptions(select, U102);
    await user.click(within(item).getByRole('button', { name: 'Dodeli' }));
    expect(onAssign).toHaveBeenCalledWith(expect.objectContaining({ stayId: 's9', reservationId: 'r9', version: 4 }), U102);
  });

  it('housekeeping (no guest data from the API): bars show "Zauzeto", are not links, and nothing can be assigned', () => {
    const { onAssign } = setup({
      units: [
        {
          id: U101,
          name: 'Soba 101',
          unitTypeId: DBL,
          cleanliness: 'clean',
          bars: [
            { kind: 'stay', stayId: 's1', reservationId: null, number: null, guest: null, arrival: '2026-11-03', departure: '2026-11-06', status: 'expected' },
          ],
        },
        { id: U102, name: 'Soba 102', unitTypeId: DBL, cleanliness: 'dirty', bars: [] },
      ],
      unassigned: [
        { stayId: 's9', reservationId: null, number: null, guest: null, unitTypeId: DBL, arrival: '2026-11-07', departure: '2026-11-09', version: null },
      ],
    });
    // No link anywhere: a click would only lead to a 403.
    expect(screen.queryAllByRole('link')).toEqual([]);
    const bars = screen.getAllByTitle('Zauzeto');
    expect(bars).toHaveLength(2);
    expect(bars[0].style.gridColumn).toBe('4 / span 3');
    for (const bar of bars) expect(bar).not.toHaveAttribute('draggable', 'true');
    fireEvent.dragStart(bars[1]);
    fireEvent.dragOver(screen.getByRole('row', { name: 'Soba 102' }));
    fireEvent.drop(screen.getByRole('row', { name: 'Soba 102' }));
    expect(onAssign).not.toHaveBeenCalled();
    // The unassigned list has no assign controls for such a stay.
    expect(screen.queryByRole('button', { name: 'Dodeli' })).toBeNull();
  });

  it('expected and in-house bars differ by more than colour: a shape and the words, for the eye and a screen reader', () => {
    // WCAG 1.4.1. Mutation: drop {mark} from the link in stayBar -> no .stay-mark; drop ${status} from its aria-label
    // -> the names lose the status; give both statuses the same path in STATUS_MARKS -> the shapes are equal.
    const bar = (stayId: string, number: string, status: string, reservationId: string | null = `r-${stayId}`): CalendarBar => ({
      kind: 'stay',
      stayId,
      reservationId,
      number: reservationId ? number : null,
      guest: reservationId ? 'Petar Petrović' : null,
      arrival: '2026-11-03',
      departure: '2026-11-06',
      status,
    });
    setup({
      units: [
        { id: U101, name: 'Soba 101', unitTypeId: DBL, cleanliness: 'clean', bars: [bar('s1', 'R-2026-000001', 'expected')] },
        { id: U102, name: 'Soba 102', unitTypeId: DBL, cleanliness: 'clean', bars: [bar('s2', 'R-2026-000002', 'in_house')] },
        { id: U201, name: 'Soba 201', unitTypeId: SGL, cleanliness: 'clean', bars: [bar('s3', '', 'in_house', null)] },
      ],
    });
    const expected = screen.getByRole('link', { name: /R-2026-000001/ });
    const inHouse = screen.getByRole('link', { name: /R-2026-000002/ });
    expect(expected).toHaveAccessibleName('R-2026-000001 · Petar Petrović · Očekuje se');
    expect(inHouse).toHaveAccessibleName('R-2026-000002 · Petar Petrović · U objektu');

    const shape = (el: HTMLElement) => {
      const marks = el.querySelectorAll('svg.stay-mark');
      expect(marks).toHaveLength(1);
      expect(marks[0]).toHaveAttribute('aria-hidden', 'true');
      return { title: marks[0].querySelector('title')?.textContent, path: marks[0].querySelector('path')?.getAttribute('d') };
    };
    const a = shape(expected);
    const b = shape(inHouse);
    expect(a.title).toBe('Očekuje se');
    expect(b.title).toBe('U objektu');
    expect(a.path).toBeTruthy();
    expect(a.path).not.toBe(b.path);
    // The name still comes first in the visible text, so a narrow bar keeps it (the mark is a fixed 10 px).
    expect(within(expected).getByText('Petar Petrović · R-2026-000001')).toHaveClass('bar-text');

    // Housekeeping (no link): the same shape, and the status in the name and in the text.
    const taken = within(screen.getByRole('row', { name: 'Soba 201' })).getByTitle('Zauzeto');
    expect(taken).toHaveAttribute('aria-label', 'Zauzeto · U objektu');
    expect(taken).toHaveTextContent('Zauzeto · U objektu');
    expect(shape(taken)).toEqual(b);

    // An unassigned stay has no status of its own and gets no mark (its row and border say "Nedodeljeno").
    expect(screen.getByRole('link', { name: /R-2026-000009/ }).querySelector('.stay-mark')).toBeNull();
  });

  describe('moved stay (segments)', () => {
    const stay = (over: Partial<Extract<CalendarBar, { kind: 'stay' }>>): CalendarBar => ({
      kind: 'stay',
      stayId: 's7',
      reservationId: 'r7',
      number: 'R-2026-000007',
      guest: 'Jovan Jović',
      arrival: '2026-11-03',
      departure: '2026-11-09',
      status: 'in_house',
      unitTypeId: DBL,
      version: 2,
      ...over,
    });
    const rows = (a: CalendarBar[], b: CalendarBar[]): Partial<CalendarView> => ({
      units: [
        { id: U101, name: 'Soba 101', unitTypeId: DBL, cleanliness: 'clean', bars: a },
        { id: U102, name: 'Soba 102', unitTypeId: DBL, cleanliness: 'clean', bars: b },
      ],
      unassigned: [],
    });

    it('draws one bar per room with that room\'s nights, and neither covers the whole stay', () => {
      // Mutation: draw by arrival/departure and ignore segment -> both bars span 6 nights and this fails.
      setup(
        rows(
          [stay({ segment: { from: '2026-11-03', to: '2026-11-06' }, movedOut: true })],
          [stay({ segment: { from: '2026-11-06', to: '2026-11-09' } })],
        ),
      );
      const old = within(screen.getByRole('row', { name: 'Soba 101' })).getByRole('link');
      const current = within(screen.getByRole('row', { name: 'Soba 102' })).getByRole('link');
      expect(old.style.gridColumn).toBe('4 / span 3');
      expect(current.style.gridColumn).toBe('7 / span 3');
      // Both keep the link to the reservation, and the free days of each room stay clickable.
      expect(old).toHaveAttribute('href', '/rezervacije/r7');
      expect(current).toHaveAttribute('href', '/rezervacije/r7');
      expect(within(screen.getByRole('row', { name: 'Soba 101' })).getAllByRole('button')).toHaveLength(DAYS.length - 3);
      expect(within(screen.getByRole('row', { name: 'Soba 102' })).getAllByRole('button')).toHaveLength(DAYS.length - 3);
      expect(old).toHaveClass('moved-out');
      expect(current).not.toHaveClass('moved-out');
    });

    it('A -> B -> A: three bars and no duplicate-key warning', () => {
      // Mutation: key the bar by stayId only -> React logs "two children with the same key" on room A and the spy fails.
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        setup(
          rows(
            [
              stay({ segment: { from: '2026-11-03', to: '2026-11-05' }, movedOut: true }),
              stay({ segment: { from: '2026-11-07', to: '2026-11-09' } }),
            ],
            [stay({ segment: { from: '2026-11-05', to: '2026-11-07' }, movedOut: true })],
          ),
        );
        expect(screen.getAllByRole('link')).toHaveLength(3);
        const a = within(screen.getByRole('row', { name: 'Soba 101' })).getAllByRole('link');
        expect(a.map((l) => l.style.gridColumn)).toEqual(['4 / span 2', '8 / span 2']);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    it('a bar of a room the guest has left is not draggable', () => {
      // Mutation: drop the !movedOut check from draggable in stayBar -> the bar gets draggable="true" and this fails.
      setup(rows([stay({ segment: { from: '2026-11-03', to: '2026-11-06' }, movedOut: true })], []));
      expect(screen.getByRole('link', { name: /R-2026-000007/ })).not.toHaveAttribute('draggable', 'true');
    });

    it('a dragged movedOut bar is not moved even if the drag starts anyway', () => {
      // Mutation: build the payload without the movedOut guard in dragstart -> onMove is called.
      const { onMove } = setup(rows([stay({ segment: { from: '2026-11-03', to: '2026-11-06' }, movedOut: true })], []));
      fireEvent.dragStart(screen.getByRole('link', { name: /R-2026-000007/ }));
      fireEvent.drop(screen.getByRole('row', { name: 'Soba 102' }));
      expect(onMove).not.toHaveBeenCalled();
    });
  });

  describe('dragging assigned stays', () => {
    const stay = (over: Partial<Extract<CalendarBar, { kind: 'stay' }>> = {}): CalendarBar => ({
      kind: 'stay',
      stayId: 's7',
      reservationId: 'r7',
      number: 'R-2026-000007',
      guest: 'Jovan Jović',
      arrival: '2026-11-03',
      departure: '2026-11-06',
      status: 'in_house',
      unitTypeId: DBL,
      version: 2,
      ...over,
    });
    const UNTYPED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const withBar = (bar: CalendarBar): Partial<CalendarView> => ({
      units: [
        { id: U101, name: 'Soba 101', unitTypeId: DBL, cleanliness: 'clean', bars: [bar] },
        { id: U102, name: 'Soba 102', unitTypeId: DBL, cleanliness: 'clean', bars: [] },
        { id: U201, name: 'Soba 201', unitTypeId: SGL, cleanliness: 'clean', bars: [] },
        { id: UNTYPED, name: 'Soba 301', unitTypeId: null, cleanliness: 'clean', bars: [] },
      ],
      unassigned: [],
    });
    const drag = (to: string) => {
      fireEvent.dragStart(screen.getByRole('link', { name: /R-2026-000007/ }));
      fireEvent.dragOver(screen.getByRole('row', { name: to }));
      fireEvent.drop(screen.getByRole('row', { name: to }));
    };

    it('an in-house bar dropped on a unit of the same type calls onMove with the bar version', () => {
      const { onMove, onAssign } = setup(withBar(stay()));
      expect(screen.getByRole('link', { name: /R-2026-000007/ })).toHaveAttribute('draggable', 'true');
      drag('Soba 102');
      expect(onMove).toHaveBeenCalledTimes(1);
      expect(onMove).toHaveBeenCalledWith({ stayId: 's7', status: 'in_house', version: 2, fromUnitId: U101 }, U102);
      expect(onAssign).not.toHaveBeenCalled();
    });

    it('an expected bar is reported with its status (the page then assigns)', () => {
      const { onMove } = setup(withBar(stay({ status: 'expected', version: 5 })));
      drag('Soba 102');
      expect(onMove).toHaveBeenCalledWith({ stayId: 's7', status: 'expected', version: 5, fromUnitId: U101 }, U102);
    });

    it('does not accept a unit of another type, a unit without a type, or the unit it is on', () => {
      const { onMove } = setup(withBar(stay()));
      drag('Soba 201');
      drag('Soba 301');
      drag('Soba 101');
      expect(onMove).not.toHaveBeenCalled();
    });

    it.each([
      ['checked_out', { status: 'checked_out' }],
      ['no version (housekeeping)', { version: null }],
      ['no unit type', { unitTypeId: null }],
    ])('not draggable and no drop: %s', (_name, over) => {
      const { onMove } = setup(withBar(stay(over as Partial<Extract<CalendarBar, { kind: 'stay' }>>)));
      const bar = screen.getByRole('link', { name: /R-2026-000007/ });
      expect(bar).not.toHaveAttribute('draggable', 'true');
      drag('Soba 102');
      expect(onMove).not.toHaveBeenCalled();
    });

    it('readOnly: not draggable and no drop', () => {
      const { onMove } = setup(withBar(stay()), true);
      expect(screen.getByRole('link', { name: /R-2026-000007/ })).not.toHaveAttribute('draggable', 'true');
      drag('Soba 102');
      expect(onMove).not.toHaveBeenCalled();
    });
  });

  describe('iCal (phase 4i)', () => {
    const FEED = '88888888-8888-4888-8888-888888888888';
    const KEY = 'a'.repeat(64);
    const channelBlock: CalendarBar = {
      kind: 'block',
      blockId: 'b2',
      from: '2026-11-07',
      to: '2026-11-09',
      reason: 'channel',
      channels: ['airbnb'],
      events: [{ feedId: FEED, key: KEY, channel: 'airbnb', from: '2026-11-07', to: '2026-11-09' }],
    };
    const withBars = (bars: CalendarBar[]): Partial<CalendarView> => ({
      units: [{ id: U101, name: 'Soba 101', unitTypeId: DBL, cleanliness: 'clean', bars }],
      unassigned: [],
    });
    function renderIcal(opts: { canConvert: boolean; readOnly?: boolean; bars?: CalendarBar[] }) {
      const onConverted = vi.fn();
      render(
        <CalendarGrid
          view={view(withBars(opts.bars ?? [channelBlock]))}
          readOnly={opts.readOnly ?? false}
          onPickCell={vi.fn()}
          onAssign={vi.fn()}
          onMove={vi.fn()}
          canConvert={opts.canConvert}
          onConverted={onConverted}
        />,
      );
      return { onConverted };
    }

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it('traka bloka sa kanala prikazuje „Airbnb" i dugme za pretvaranje samo uz ical.convert', () => {
      renderIcal({ canConvert: false });
      const shown = screen.getByTitle('Zauzeto na kanalu (iCal): Airbnb');
      expect(shown).toHaveTextContent('Airbnb');
      expect(shown).toHaveClass('channel');
      expect(shown.style.gridColumn).toBe('8 / span 2');
      expect(screen.queryByRole('button', { name: /Pretvori u rezervaciju/ })).toBeNull();

      cleanup();
      renderIcal({ canConvert: true });
      const button = screen.getByRole('button', { name: /Pretvori u rezervaciju/ });
      expect(button).toHaveAccessibleName('Airbnb · Zauzeto na kanalu (iCal) · Pretvori u rezervaciju');
      expect(button).toHaveClass('channel');
      expect(button.style.gridColumn).toBe('8 / span 2');
      expect(button).toBeEnabled();
    });

    it('a manual block stays a plain block; a channel block without events has no button', () => {
      renderIcal({
        canConvert: true,
        bars: [
          { kind: 'block', blockId: 'b1', from: '2026-11-10', to: '2026-11-12', reason: 'maintenance' },
          { ...channelBlock, events: [] },
        ],
      });
      expect(screen.getByTitle('Blokada: Održavanje')).toBeInTheDocument();
      expect(screen.getByTitle('Zauzeto na kanalu (iCal): Airbnb')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Pretvori u rezervaciju/ })).toBeNull();
    });

    it('safe mode: the button is there but disabled', () => {
      renderIcal({ canConvert: true, readOnly: true });
      expect(screen.getByRole('button', { name: /Pretvori u rezervaciju/ })).toBeDisabled();
    });

    it('forma ne nudi izmenu datuma; šalje samo gosta, osobe i cenovnik na ključ događaja', async () => {
      const calls = mockFetch({
        'GET /api/rate-plans': {
          body: [
            { id: 'p0', code: 'OLD', name: { sr: 'Stari' }, active: false },
            { id: 'p1', code: 'BAR', name: { sr: 'Osnovni' }, active: true },
          ],
        },
        [`POST /api/ical/events/${FEED}/${KEY}/convert`]: { status: 201, body: { reservationId: 'r7', number: 'R-2026-000007' } },
      });
      const { onConverted } = renderIcal({ canConvert: true });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /Pretvori u rezervaciju/ }));
      const dialog = screen.getByRole('dialog', { name: 'Pretvori u rezervaciju: Soba 101' });

      // The nights are the event's: text, no date field.
      expect(dialog).toHaveTextContent('Airbnb: 7.11.2026 – 9.11.2026');
      expect(dialog.querySelectorAll('input[type="date"]')).toHaveLength(0);
      expect(within(dialog).queryByLabelText(/Dolazak|Odlazak/)).toBeNull();

      await user.type(within(dialog).getByLabelText('Ime'), 'Ana');
      await user.type(within(dialog).getByLabelText('Prezime'), 'Anić');
      const plan = within(dialog).getByLabelText('Cenovnik');
      await vi.waitFor(() => expect(within(plan).getAllByRole('option').map((o) => o.textContent)).toEqual(['BAR – Osnovni']));
      await user.click(within(dialog).getByRole('button', { name: 'Pretvori u rezervaciju' }));

      await vi.waitFor(() => expect(onConverted).toHaveBeenCalledWith({ reservationId: 'r7', number: 'R-2026-000007' }));
      await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(calls.filter((c) => c.method === 'POST')).toEqual([
        {
          method: 'POST',
          url: `/api/ical/events/${FEED}/${KEY}/convert`,
          body: { holder: { firstName: 'Ana', lastName: 'Anić' }, adults: 2, children: 0, ratePlanId: 'p1' },
        },
      ]);
    });

    it.each([
      ['ical_event_ended', 'Rezervacija sa kanala je završena i ne može se pretvoriti u našu rezervaciju.'],
      ['unit_blocked', 'Jedinica je blokirana u tom periodu.'],
      ['unit_taken', 'Jedinica je već zauzeta u tom periodu.'],
    ])('a refused conversion (409 %s) shows the message and keeps the form', async (code, text) => {
      mockFetch({
        'GET /api/rate-plans': { body: [{ id: 'p1', code: 'BAR', name: { sr: 'Osnovni' }, active: true }] },
        [`POST /api/ical/events/${FEED}/${KEY}/convert`]: apiError(409, code),
      });
      const { onConverted } = renderIcal({ canConvert: true });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /Pretvori u rezervaciju/ }));
      const dialog = screen.getByRole('dialog');
      await user.type(within(dialog).getByLabelText('Ime'), 'Ana');
      await user.type(within(dialog).getByLabelText('Prezime'), 'Anić');
      await vi.waitFor(() => expect(within(dialog).getByRole('button', { name: 'Pretvori u rezervaciju' })).toBeEnabled());
      await user.click(within(dialog).getByRole('button', { name: 'Pretvori u rezervaciju' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(text);
      expect(within(dialog).getByLabelText('Ime')).toHaveValue('Ana');
      expect(onConverted).not.toHaveBeenCalled();
    });

    it('a stay with an open iCal conflict is marked in words and with a mark; another stay is not', () => {
      renderIcal({
        canConvert: false,
        bars: [
          { kind: 'stay', stayId: 's1', reservationId: 'r1', number: 'R-2026-000001', guest: 'Petar Petrović', arrival: '2026-11-03', departure: '2026-11-06', status: 'expected', icalConflict: true },
          { kind: 'stay', stayId: 's2', reservationId: 'r2', number: 'R-2026-000002', guest: 'Jovan Jović', arrival: '2026-11-10', departure: '2026-11-12', status: 'expected' },
        ],
      });
      const marked = screen.getByRole('link', { name: /R-2026-000001/ });
      expect(marked).toHaveAccessibleName('R-2026-000001 · Petar Petrović · Očekuje se · Moguća dupla rezervacija (iCal)');
      expect(marked).toHaveClass('ical-conflict');
      expect(marked.querySelector('.ical-flag')).not.toBeNull();
      const plain = screen.getByRole('link', { name: /R-2026-000002/ });
      expect(plain).toHaveAccessibleName('R-2026-000002 · Jovan Jović · Očekuje se');
      expect(plain).not.toHaveClass('ical-conflict');
    });
  });

  it('read only (safe mode): no drag, no assign, no new reservation from a cell; bars still shown', () => {
    const { onAssign } = setup({}, true);
    expect(screen.getByRole('link', { name: /R-2026-000001/ })).toBeInTheDocument();
    const bar = screen.getByRole('link', { name: /R-2026-000009/ });
    expect(bar).toHaveAttribute('draggable', 'false');
    fireEvent.dragStart(bar);
    fireEvent.drop(screen.getByRole('row', { name: 'Soba 102' }));
    expect(onAssign).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Soba 102, 4.11.2026' })).toBeDisabled();
    const item = screen.getByRole('listitem', { name: /R-2026-000009/ });
    expect(within(item).getByRole('button', { name: 'Dodeli' })).toBeDisabled();
  });
});

describe('CalendarLegend', () => {
  // Mutation: drop an entry (or its words) from the items list, or render the swatch without aria-hidden.
  it('names every kind of bar in words, with the same names as the calendar, and hides the swatches from a screen reader', () => {
    const { container } = render(<CalendarLegend />);
    const legend = within(screen.getByText('Legenda kalendara').closest('details') as HTMLElement);
    for (const text of [
      /^Očekuje se/,
      /^U objektu/,
      /premešten/,
      /^Nedodeljeno/,
      /^Moguća dupla rezervacija \(iCal\)/,
      /^Zauzeto na kanalu \(iCal\)/,
      /^Blokada: Održavanje, Korišćenje vlasnika, Drugo/,
      /traje i van prikazanih dana/,
    ]) {
      expect(legend.getByText(text)).toBeInTheDocument();
    }
    const swatches = container.querySelectorAll('.legend-swatch');
    expect(swatches).toHaveLength(8);
    for (const swatch of swatches) expect(swatch).toHaveAttribute('aria-hidden', 'true');
  });
});
