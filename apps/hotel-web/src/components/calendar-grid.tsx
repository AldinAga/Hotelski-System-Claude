'use client';

import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { api, send } from '@/lib/api';
import { addDays, formatDay, nightsBetween } from '@/lib/format';
import { CHANNEL_BLOCK_LABEL, CONFLICT_MARK, CONVERT, CONVERT_HELP, channelNames, icalErrorMessage } from '@/lib/ical-messages';
import type { IcalBlockEvent } from '@/lib/ical-types';
import { BLOCK_REASONS, STAY_STATUS_LABELS, type CalendarBar, type CalendarView, type RatePlan, type UnassignedStay } from '@/lib/types';
import { Modal } from './modal';

export interface CalendarGridProps {
  view: CalendarView;
  /** Safe mode: the grid is shown, but no cell, drag or assign changes anything. */
  readOnly: boolean;
  /** A click on a free day of a unit: start a new reservation there. */
  onPickCell: (unitId: string, day: string) => void;
  /** An unassigned stay put on a unit of its type (by drag or by the select). */
  onAssign: (stay: UnassignedStay, unitId: string) => void;
  /**
   * An assigned stay dragged onto another unit of its type: in_house goes to move-unit, expected to assign-unit.
   * The version is the one the calendar showed.
   */
  onMove: (stay: MovedStay, unitId: string) => void;
  /**
   * iCal (phase 4i): the role and the licence allow "Pretvori u rezervaciju" (ical.convert, module
   * hotel.channels). Without it a channel block is only shown.
   */
  canConvert?: boolean;
  /** A channel block became our reservation. */
  onConverted?: (result: ConvertResult) => void;
}

/** An assigned stay bar that was dragged. */
export interface MovedStay {
  stayId: string;
  status: 'expected' | 'in_house';
  version: number;
  /** The unit the dragged bar stands on. */
  fromUnitId: string;
}

/** What a drag carries: an unassigned stay, or an assigned one with the unit it is on. */
interface DragPayload {
  stayId: string;
  unitTypeId: string;
  /** The unit the bar is on; null for an unassigned stay. */
  fromUnitId: string | null;
  unassigned: UnassignedStay | null;
  moved: MovedStay | null;
}

/** Answer of POST /ical/events/:feedId/:key/convert. */
export interface ConvertResult {
  reservationId: string;
  number: string;
}

const WEEKDAYS = ['ned', 'pon', 'uto', 'sre', 'čet', 'pet', 'sub'];
/** The phone narrows the sticky label and widens the day cells to a touch target through these (globals.css, .cal). */
const LABEL_COLUMN = 'minmax(96px, var(--cal-label-max, 140px))';
const DAY_COLUMN = 'minmax(var(--cal-day-min, 36px), 1fr)';

interface Span {
  /** Grid column of the first night (column 1 holds the row label). */
  column: number;
  nights: number;
  /** The stay or block began before the first shown day. */
  before: boolean;
  /** It goes on after the last shown day. */
  after: boolean;
}

/**
 * Where [from, to) falls in the shown days, clipped to them. GET /calendar
 * sends the real dates, so a bar that began earlier (or ends later) is drawn
 * from the first (to the last) column with a "continues" edge.
 */
export function spanOf(days: string[], from: string, to: string): Span | null {
  if (days.length === 0) return null;
  const first = days[0];
  const end = addDays(days[days.length - 1], 1);
  const start = from < first ? first : from;
  const stop = to > end ? end : to;
  const nights = nightsBetween(start, stop);
  if (nights <= 0) return null;
  return { column: nightsBetween(first, start) + 2, nights, before: from < first, after: to > end };
}

function place(span: Span, row = 1): CSSProperties {
  return { gridColumn: `${span.column} / span ${span.nights}`, gridRow: row };
}

function edges(span: Span): string {
  return `${span.before ? ' cont-before' : ''}${span.after ? ' cont-after' : ''}`;
}

const reasonLabel = (r: string) => BLOCK_REASONS.find((x) => x.value === r)?.label ?? r;

/**
 * "Expected" and "in house" bars differ in colour, so each also gets a shape (an arrow in, a house) and its words:
 * in the bar's name for a screen reader, in the shape's tooltip for the eye (WCAG 1.4.1).
 */
const STATUS_MARKS: Record<string, { label: string; path: string } | undefined> = {
  expected: { label: STAY_STATUS_LABELS.expected, path: 'M0 4h5.5V1L10 5 5.5 9V6H0z' },
  in_house: { label: STAY_STATUS_LABELS.in_house, path: 'M5 .5 0 5h1.5v4.5h7V5H10z' },
};

function StatusMark({ status }: { status: string | undefined }) {
  const mark = status ? STATUS_MARKS[status] : undefined;
  if (!mark) return null;
  return (
    <svg className="stay-mark" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
      <title>{mark.label}</title>
      <path d={mark.path} fill="currentColor" />
    </svg>
  );
}

/**
 * What the bars on the calendar mean (T-015). Each swatch is the real bar class, so it follows the theme; the words
 * beside it carry the meaning, so nothing depends on colour (WCAG 1.4.1). The swatch is hidden from a screen reader.
 */
export function CalendarLegend() {
  const items: Array<{ key: string; swatch: ReactNode; text: string }> = [
    { key: 'expected', swatch: <span className="bar stay status-expected"><StatusMark status="expected" /></span>, text: `${STAY_STATUS_LABELS.expected}: strelica ulazi` },
    { key: 'in_house', swatch: <span className="bar stay status-in_house"><StatusMark status="in_house" /></span>, text: `${STAY_STATUS_LABELS.in_house}: kuća` },
    { key: 'moved-out', swatch: <span className="bar stay status-in_house moved-out"><StatusMark status="in_house" /></span>, text: 'Noći koje je gost već proveo na jedinici iz koje je premešten: bleda traka sa isprekidanom ivicom' },
    { key: 'unassigned', swatch: <span className="bar stay unassigned" />, text: 'Nedodeljeno: boravak bez jedinice, prevlači se na jedinicu' },
    { key: 'conflict', swatch: <span className="bar stay status-expected ical-conflict"><span className="ical-flag">!</span></span>, text: `${CONFLICT_MARK}: crveni prsten i znak !` },
    { key: 'channel', swatch: <span className="bar block channel" />, text: CHANNEL_BLOCK_LABEL },
    { key: 'block', swatch: <span className="bar block" />, text: `Blokada: ${BLOCK_REASONS.map((r) => r.label).join(', ')}` },
    { key: 'cont', swatch: <span className="bar stay status-expected cont-before cont-after" />, text: 'Isprekidana ivica sa strane: boravak traje i van prikazanih dana' },
  ];
  return (
    <details className="cal-legend" open>
      <summary>Legenda kalendara</summary>
      <ul>
        {items.map((i) => (
          <li key={i.key}>
            <span className="legend-swatch" aria-hidden="true">
              {i.swatch}
            </span>
            <span>{i.text}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function dayHeader(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()}.${d.getUTCMonth() + 1}.`;
}

export function CalendarGrid({ view, readOnly, onPickCell, onAssign, onMove, canConvert = false, onConverted }: CalendarGridProps) {
  const { days } = view;
  const dragging = useRef<DragPayload | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [converting, setConverting] = useState<{ unitName: string; events: IcalBlockEvent[] } | null>(null);
  const columns: CSSProperties = { gridTemplateColumns: `${LABEL_COLUMN} repeat(${days.length}, ${DAY_COLUMN})` };

  const accepts = (unitTypeId: string | null, unitId: string) =>
    !readOnly &&
    dragging.current !== null &&
    unitTypeId !== null &&
    dragging.current.unitTypeId === unitTypeId &&
    dragging.current.fromUnitId !== unitId;

  function stayBar(
    key: string,
    bar: { reservationId: string | null; number: string | null; guest: string | null; arrival: string; departure: string },
    span: Span,
    row: number,
    extra: { status?: string; drag?: DragPayload; conflict?: boolean; movedOut?: boolean },
  ) {
    const className = `bar stay${extra.status ? ` status-${extra.status}` : ' unassigned'}${extra.conflict ? ' ical-conflict' : ''}${extra.movedOut ? ' moved-out' : ''}${edges(span)}`;
    // Not by colour alone: a visible mark, and the words in the name.
    const flag = extra.conflict ? (
      <span className="ical-flag" aria-hidden="true">
        !
      </span>
    ) : null;
    const statusLabel = extra.status ? STATUS_MARKS[extra.status]?.label : undefined;
    const status = statusLabel ? ` · ${statusLabel}` : '';
    const mark = <StatusMark status={extra.status} />;
    // Housekeeping gets no guest data (reservationId null): the bar only shows
    // that the unit is taken, and is no link (the reservation would be a 403).
    if (bar.reservationId === null) {
      return (
        <div
          key={key}
          className={className}
          style={place(span, row)}
          title="Zauzeto"
          aria-label={`Zauzeto${status}${extra.conflict ? ` · ${CONFLICT_MARK}` : ''}`}
        >
          {flag}
          {mark}
          <span className="bar-text">Zauzeto</span>
          {/* A div's aria-label is not read everywhere (no role), so the status is in its text too. */}
          {status && <span className="sr-only">{status}</span>}
        </div>
      );
    }
    const drag = extra.drag;
    const continues = span.before || span.after ? 'Boravak traje i van prikazanih dana; tačni datumi su u rezervaciji.' : undefined;
    return (
      <a
        key={key}
        href={`/rezervacije/${bar.reservationId}`}
        className={className}
        style={place(span, row)}
        aria-label={`${bar.number} · ${bar.guest}${status}${extra.conflict ? ` · ${CONFLICT_MARK}` : ''}`}
        title={extra.conflict ? [CONFLICT_MARK, continues].filter(Boolean).join(' ') : continues}
        draggable={drag !== undefined && !readOnly && !extra.movedOut}
        onDragStart={(e: DragEvent) => {
          if (!drag || readOnly || extra.movedOut) return;
          dragging.current = drag;
          // Firefox starts a drag only with data set.
          e.dataTransfer?.setData('text/plain', drag.stayId);
        }}
        onDragEnd={() => {
          dragging.current = null;
          setDropOn(null);
        }}
      >
        {flag}
        {mark}
        <span className="bar-text">
          {bar.guest} · {bar.number}
        </span>
      </a>
    );
  }

  /** A block taken on a channel (iCal): the channel's name, its own colour, and the way to convert it. */
  function channelBar(b: Extract<CalendarBar, { kind: 'block' }>, span: Span, unitName: string) {
    const names = channelNames(b.channels ?? []);
    const text = names || CHANNEL_BLOCK_LABEL;
    const className = `bar block channel${edges(span)}`;
    const title = names ? `${CHANNEL_BLOCK_LABEL}: ${names}` : CHANNEL_BLOCK_LABEL;
    const events = b.events ?? [];
    if (canConvert && events.length > 0) {
      return (
        <button
          key={b.blockId}
          type="button"
          className={className}
          style={place(span)}
          title={`${title}. ${CONVERT}`}
          aria-haspopup="dialog"
          disabled={readOnly}
          onClick={() => setConverting({ unitName, events })}
        >
          <span className="bar-text">{text}</span>
          <span className="sr-only">{` · ${CHANNEL_BLOCK_LABEL} · ${CONVERT}`}</span>
        </button>
      );
    }
    return (
      <div key={b.blockId} className={className} style={place(span)} title={title}>
        <span className="bar-text">{text}</span>
        {names && <span className="sr-only">{` · ${CHANNEL_BLOCK_LABEL}`}</span>}
      </div>
    );
  }

  return (
    <div className="cal-scroll">
      <div className="cal" role="table" aria-label="Kalendar zauzetosti">
        <div className="cal-row cal-head" role="row" style={columns}>
          <div className="cal-label" role="columnheader">
            Jedinica
          </div>
          {days.map((d) => (
            <div key={d} className="cal-day" role="columnheader" aria-label={formatDay(d)}>
              {dayHeader(d)}
            </div>
          ))}
        </div>

        {view.units.map((u) => {
          const covered = new Set<string>();
          const bars = u.bars.flatMap((b: CalendarBar) => {
            // A moved stay is drawn per segment: the nights on this unit only, not the whole stay.
            const span =
              b.kind === 'stay'
                ? spanOf(days, b.segment?.from ?? b.arrival, b.segment?.to ?? b.departure)
                : spanOf(days, b.from, b.to);
            if (!span) return [];
            for (let i = 0; i < span.nights; i++) covered.add(days[span.column - 2 + i]);
            if (b.kind === 'stay') {
              // One key per segment: A -> B -> A puts the same stay on the same unit twice.
              const key = b.segment ? `${b.stayId}:${b.segment.from}` : b.stayId;
              // Draggable only with a version (not housekeeping), a type, and a status the API can move; movedOut is
              // refused in stayBar, so a unit the guest has left never starts a drag.
              const movable =
                typeof b.version === 'number' &&
                typeof b.unitTypeId === 'string' &&
                (b.status === 'expected' || b.status === 'in_house');
              const drag: DragPayload | undefined = movable
                ? {
                    stayId: b.stayId,
                    unitTypeId: b.unitTypeId as string,
                    fromUnitId: u.id,
                    unassigned: null,
                    moved: { stayId: b.stayId, status: b.status as 'expected' | 'in_house', version: b.version as number, fromUnitId: u.id },
                  }
                : undefined;
              return [stayBar(key, b, span, 1, { status: b.status, drag, conflict: b.icalConflict === true, movedOut: b.movedOut === true })];
            }
            if (b.reason === 'channel') return [channelBar(b, span, u.name)];
            return [
              <div
                key={b.blockId}
                className={`bar block${edges(span)}`}
                style={place(span)}
                title={`Blokada: ${reasonLabel(b.reason)}`}
              >
                <span className="bar-text">{reasonLabel(b.reason)}</span>
              </div>,
            ];
          });
          return (
            <div
              key={u.id}
              className={`cal-row${dropOn === u.id ? ' drop' : ''}`}
              role="row"
              aria-label={u.name}
              style={columns}
              onDragOver={(e) => {
                if (!accepts(u.unitTypeId, u.id)) return;
                e.preventDefault();
                setDropOn(u.id);
              }}
              onDragLeave={() => setDropOn((cur) => (cur === u.id ? null : cur))}
              onDrop={(e) => {
                const payload = dragging.current;
                const ok = accepts(u.unitTypeId, u.id);
                dragging.current = null;
                setDropOn(null);
                if (!ok || !payload) return;
                e.preventDefault();
                if (payload.unassigned) onAssign(payload.unassigned, u.id);
                else if (payload.moved) onMove(payload.moved, u.id);
              }}
            >
              <div className="cal-label" role="rowheader" style={{ gridRow: 1, gridColumn: 1 }}>
                {u.name}
                {u.cleanliness === 'dirty' && <span className="muted"> · prljava</span>}
              </div>
              {days.map((d, i) =>
                covered.has(d) ? null : (
                  <button
                    key={d}
                    type="button"
                    className="cal-cell"
                    style={{ gridRow: 1, gridColumn: i + 2 }}
                    aria-label={`${u.name}, ${formatDay(d)}`}
                    disabled={readOnly}
                    onClick={() => onPickCell(u.id, d)}
                  />
                ),
              )}
              {bars}
            </div>
          );
        })}

        {view.unassigned.length > 0 && (
          <div className="cal-row unassigned-row" role="row" aria-label="Nedodeljeno" style={columns}>
            <div
              className="cal-label"
              role="rowheader"
              style={{ gridColumn: 1, gridRow: `1 / span ${view.unassigned.length}` }}
            >
              Nedodeljeno
            </div>
            {view.unassigned.map((s, i) => {
              const span = spanOf(days, s.arrival, s.departure);
              return span ? stayBar(s.stayId, s, span, i + 1, {
                    // reservationId null (housekeeping) never reaches the draggable branch of stayBar.
                    drag: { stayId: s.stayId, unitTypeId: s.unitTypeId, fromUnitId: null, unassigned: s, moved: null },
                  }) : null;
            })}
          </div>
        )}

        {view.availability.map((a) => (
          <div
            key={`${a.scope.kind}:${a.scope.id}`}
            className="cal-row free-row"
            role="row"
            aria-label={`Slobodno: ${a.label}`}
            style={columns}
          >
            <div className="cal-label" role="rowheader">
              Slobodno: {a.label}
            </div>
            {a.free.map((n, i) => (
              <div key={days[i]} role="cell" className={`cal-free${n <= 0 ? ' full' : ''}`}>
                {n}
              </div>
            ))}
          </div>
        ))}
      </div>

      {view.unassigned.length > 0 && (
        <UnassignedList view={view} readOnly={readOnly} onAssign={onAssign} />
      )}
      {converting && (
        <ConvertDialog
          unitName={converting.unitName}
          events={converting.events}
          onClose={() => setConverting(null)}
          onDone={(result) => {
            setConverting(null);
            onConverted?.(result);
          }}
        />
      )}
    </div>
  );
}

const eventLabel = (e: IcalBlockEvent) => `${channelNames([e.channel])}: ${formatDay(e.from)} – ${formatDay(e.to)}`;

/**
 * "Pretvori u rezervaciju" (POST /ical/events/:feedId/:key/convert). iCal brings only the nights, so the front
 * desk types the guest; the unit and the dates are the event's and the API ignores any in the body, so the
 * form shows them as text and has no date field.
 */
function ConvertDialog(props: {
  unitName: string;
  events: IcalBlockEvent[];
  onClose: () => void;
  onDone: (result: ConvertResult) => void;
}) {
  const { events } = props;
  const [eventIndex, setEventIndex] = useState(0);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [adults, setAdults] = useState('2');
  const [children, setChildren] = useState('0');
  const [note, setNote] = useState('');
  const [plans, setPlans] = useState<RatePlan[] | null>(null);
  const [planId, setPlanId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<RatePlan[]>('/rate-plans')
      .then((all) => {
        if (!live) return;
        const active = all.filter((p) => p.active);
        setPlans(active);
        if (active.length > 0) setPlanId((cur) => cur || active[0].id);
      })
      .catch((err: unknown) => {
        if (live) setError(icalErrorMessage(err));
      });
    return () => {
      live = false;
    };
  }, []);

  const event = events[eventIndex] ?? events[0];

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const holder: Record<string, string> = { firstName: firstName.trim(), lastName: lastName.trim() };
    if (email.trim()) holder.email = email.trim();
    if (phone.trim()) holder.phone = phone.trim();
    try {
      const result = await api<ConvertResult>(
        `/ical/events/${event.feedId}/${event.key}/convert`,
        send('POST', {
          holder,
          adults: Number(adults),
          children: Number(children),
          ratePlanId: planId,
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      );
      props.onDone(result);
    } catch (err) {
      setError(icalErrorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={`${CONVERT}: ${props.unitName}`} onClose={props.onClose} busy={busy}>
      <form className="stack" aria-label={CONVERT} onSubmit={(e) => void submit(e)}>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <p className="help">{CONVERT_HELP}</p>
        {events.length > 1 ? (
          <label>
            Rezervacija sa kanala
            <select value={eventIndex} onChange={(e) => setEventIndex(Number(e.target.value))}>
              {events.map((ev, i) => (
                <option key={`${ev.feedId}:${ev.key}`} value={i}>
                  {eventLabel(ev)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p>
            <strong>{eventLabel(event)}</strong>
          </p>
        )}
        <div className="row">
          <label>
            Ime
            <input value={firstName} onChange={(e) => setFirstName(e.target.value)} maxLength={100} required />
          </label>
          <label>
            Prezime
            <input value={lastName} onChange={(e) => setLastName(e.target.value)} maxLength={100} required />
          </label>
        </div>
        <div className="row">
          <label>
            E-adresa (opciono)
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} />
          </label>
          <label>
            Telefon (opciono)
            <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={50} />
          </label>
        </div>
        <div className="row">
          <label>
            Odrasli
            <input type="number" min={1} max={50} step={1} value={adults} onChange={(e) => setAdults(e.target.value)} required />
          </label>
          <label>
            Deca
            <input type="number" min={0} max={50} step={1} value={children} onChange={(e) => setChildren(e.target.value)} required />
          </label>
          <label>
            Cenovnik
            <select value={planId} onChange={(e) => setPlanId(e.target.value)} required>
              {plans !== null && plans.length === 0 && <option value="">Nema aktivnog cenovnika</option>}
              {(plans ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {`${p.code} – ${p.name.sr}`}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Napomena (opciono)
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={2} />
        </label>
        <div className="row">
          <button type="submit" disabled={busy || plans === null || planId === ''}>
            {CONVERT}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={props.onClose}>
            Odustani
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The way to assign without dragging (touch screens, keyboard). */
function UnassignedList({ view, readOnly, onAssign }: Pick<CalendarGridProps, 'view' | 'readOnly' | 'onAssign'>) {
  return (
    <section aria-label="Nedodeljeni boravci">
      <h2>Nedodeljeni boravci</h2>
      <ul className="list">
        {view.unassigned.map((s) => (
          <UnassignedItem key={s.stayId} stay={s} view={view} readOnly={readOnly} onAssign={onAssign} />
        ))}
      </ul>
    </section>
  );
}

function UnassignedItem(props: {
  stay: UnassignedStay;
  view: CalendarView;
  readOnly: boolean;
  onAssign: CalendarGridProps['onAssign'];
}) {
  const { stay, view } = props;
  const [unitId, setUnitId] = useState('');
  const units = view.units.filter((u) => u.unitTypeId === stay.unitTypeId);
  const typeLabel = view.availability.find((a) => a.scope.kind === 'unit_type' && a.scope.id === stay.unitTypeId)?.label;
  // Without guest data (housekeeping) there is no version to send, and that
  // role cannot assign anyway: the stay is listed, without controls.
  const anonymous = stay.reservationId === null || stay.version === null;
  const label = anonymous ? 'Zauzeto' : `${stay.number} · ${stay.guest}`;
  return (
    <li aria-label={label}>
      <div className="head">
        <strong>{label}</strong>
        {typeLabel && <span className="badge">{typeLabel}</span>}
      </div>
      <div className="muted">
        {formatDay(stay.arrival)} – {formatDay(stay.departure)}
      </div>
      {!anonymous && (
        <div className="row">
          <label>
            Jedinica
            <select value={unitId} onChange={(e) => setUnitId(e.target.value)} disabled={props.readOnly}>
              <option value="">Izaberite jedinicu</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={props.readOnly || unitId === ''}
            onClick={() => props.onAssign(stay, unitId)}
          >
            Dodeli
          </button>
        </div>
      )}
    </li>
  );
}
