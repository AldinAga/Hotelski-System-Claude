import { createHash } from 'node:crypto';
import { ICAL_MAX_EVENTS } from './ical.constants';

export interface IcalEvent {
  /** sha256(UID + '|' + (RECURRENCE-ID ?? '')), heks; bez UID-a sha256('nouid|' + from + '|' + to). */
  key: string;
  /** Prva zauzeta noć, YYYY-MM-DD. */
  from: string;
  /** Prva slobodna noć (isključivo). */
  to: string;
  /** STATUS:CANCELLED. */
  cancelled: boolean;
  /** Ima RRULE koji ne razvijamo: blokira se samo prva pojava, recepcija dobija konflikt rrule_ignored. */
  recurring?: boolean;
}

export type IcalWarning =
  | 'rrule_ignored'
  | 'transparent_blocked'
  | 'missing_uid'
  | 'bad_event_skipped'
  | 'utc_converted';

export type IcalParseResult =
  | { ok: true; events: IcalEvent[]; warnings: IcalWarning[] }
  | { ok: false; error: 'not_icalendar' | 'truncated' | 'too_many_events' };

interface Prop {
  params: Map<string, string>;
  value: string;
}

/** Wall-clock vreme kao UTC milisekunde (samo za računanje datuma), plus njegov datum. */
interface Wall {
  ms: number;
  date: string;
}

const DAY_MS = 86_400_000;

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Spaja presavijene redove (RFC 5545 3.1): red koji počinje razmakom ili tabom nastavlja prethodni. */
function unfold(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)) {
    if ((raw.startsWith(' ') || raw.startsWith('\t')) && out.length > 0) out[out.length - 1] += raw.slice(1);
    else out.push(raw);
  }
  return out;
}

/** `NAME;P=V;P2="a:b":value`: prvi ':' van navodnika deli ime sa parametrima od vrednosti. */
function parseLine(line: string): { name: string; prop: Prop } | null {
  let inQuotes = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuotes = !inQuotes;
    else if (c === ':' && !inQuotes) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts: string[] = [];
  let cur = '';
  inQuotes = false;
  for (const c of head) {
    if (c === '"') inQuotes = !inQuotes;
    if (c === ';' && !inQuotes) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  const params = new Map<string, string>();
  for (const p of parts.slice(1)) {
    const eq = p.indexOf('=');
    if (eq > 0) params.set(p.slice(0, eq).toUpperCase(), p.slice(eq + 1).replace(/^"|"$/g, ''));
  }
  return { name: parts[0].toUpperCase(), prop: { params, value } };
}

/** Wall-clock vreme u zoni (za `Z` vrednosti); nepoznata zona pada na UTC. */
const formatters = new Map<string, Intl.DateTimeFormat | null>();

function zoneFormatter(timezone: string): Intl.DateTimeFormat | null {
  if (formatters.has(timezone)) return formatters.get(timezone)!;
  let fmt: Intl.DateTimeFormat | null;
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    fmt = null;
  }
  formatters.set(timezone, fmt);
  return fmt;
}

function utcToZone(utcMs: number, timezone: string): number {
  const fmt = zoneFormatter(timezone);
  if (!fmt) return utcMs;
  const p: Record<string, number> = {};
  for (const part of fmt.formatToParts(new Date(utcMs))) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** DATE ili DATE-TIME. `null` za nečitljivu vrednost; `converted` kad je `Z` pretvoren u zonu objekta. */
function parseWall(prop: Prop, timezone: string): (Wall & { converted: boolean }) | null {
  const v = prop.value.trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/i.exec(v);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [h, mi, s] = [Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)];
  let ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const probe = new Date(ms);
  // Date.UTC prelije mesec 13 ili dan 32 u sledeći mesec; takav zapis je neispravan.
  if (probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d || h > 23 || mi > 59 || s > 60) return null;
  const converted = m[7] !== undefined && m[7] !== '';
  if (converted) ms = utcToZone(ms, timezone);
  return { ms, date: isoDate(ms), converted };
}

const DURATION_RE = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i;

function durationMs(value: string): number | null {
  const m = DURATION_RE.exec(value.trim());
  if (!m || value.trim().replace(/^[+-]?P/i, '') === '') return null;
  const n = (i: number): number => Number(m[i] ?? 0);
  const ms = n(2) * 7 * DAY_MS + n(3) * DAY_MS + n(4) * 3_600_000 + n(5) * 60_000 + n(6) * 1000;
  return m[1] === '-' ? -ms : ms;
}

export function parseIcal(text: string, opts: { timezone: string }): IcalParseResult {
  const lines = unfold(text);
  let i = 0;
  while (i < lines.length && lines[i].trim() === '') i++;
  if (i >= lines.length || lines[i].trim().toUpperCase() !== 'BEGIN:VCALENDAR') {
    return { ok: false, error: 'not_icalendar' };
  }

  const warnings = new Set<IcalWarning>();
  const events: IcalEvent[] = [];
  let ended = false;
  let eventProps: Map<string, Prop> | null = null;
  let nested = 0; // dubina komponente unutar VEVENT-a (VALARM i sl.)
  let seen = 0;

  for (i += 1; i < lines.length; i++) {
    const parsed = parseLine(lines[i].trim());
    if (!parsed) continue;
    const { name, prop } = parsed;

    if (name === 'BEGIN') {
      const comp = prop.value.trim().toUpperCase();
      if (eventProps) nested++;
      else if (comp === 'VEVENT') eventProps = new Map();
      continue;
    }
    if (name === 'END') {
      const comp = prop.value.trim().toUpperCase();
      if (eventProps && nested > 0) nested--;
      else if (eventProps && comp === 'VEVENT') {
        if (++seen > ICAL_MAX_EVENTS) return { ok: false, error: 'too_many_events' };
        const ev = finishEvent(eventProps, opts.timezone, warnings);
        if (ev) events.push(ev);
        eventProps = null;
      } else if (!eventProps && comp === 'VCALENDAR') {
        ended = true;
        break;
      }
      continue;
    }
    if (eventProps && nested === 0 && !eventProps.has(name)) eventProps.set(name, prop);
  }

  if (!ended || eventProps) return { ok: false, error: 'truncated' };
  return { ok: true, events, warnings: [...warnings] };
}

function finishEvent(props: Map<string, Prop>, timezone: string, warnings: Set<IcalWarning>): IcalEvent | null {
  const start = props.has('DTSTART') ? parseWall(props.get('DTSTART')!, timezone) : null;
  if (!start) {
    warnings.add('bad_event_skipped');
    return null;
  }
  let converted = start.converted;
  const from = start.date;
  let to: string;

  if (props.has('DTEND')) {
    const end = parseWall(props.get('DTEND')!, timezone);
    if (!end) {
      warnings.add('bad_event_skipped');
      return null;
    }
    converted ||= end.converted;
    to = end.date;
  } else if (props.has('DURATION')) {
    const dur = durationMs(props.get('DURATION')!.value);
    if (dur === null) {
      warnings.add('bad_event_skipped');
      return null;
    }
    to = isoDate(start.ms + dur);
  } else {
    to = from;
  }
  if (converted) warnings.add('utc_converted');
  // DTEND jednak ili pre DTSTART (i događaj bez kraja) zauzima jednu noć.
  if (to <= from) to = isoDate(Date.parse(`${from}T00:00:00Z`) + DAY_MS);

  if (props.has('RRULE')) warnings.add('rrule_ignored');
  if (props.get('TRANSP')?.value.trim().toUpperCase() === 'TRANSPARENT') warnings.add('transparent_blocked');

  const uid = props.get('UID')?.value.trim();
  let key: string;
  if (uid) key = sha256(`${uid}|${props.get('RECURRENCE-ID')?.value.trim() ?? ''}`);
  else {
    warnings.add('missing_uid');
    key = sha256(`nouid|${from}|${to}`);
  }
  return {
    key,
    from,
    to,
    cancelled: props.get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED',
    ...(props.has('RRULE') ? { recurring: true } : {}),
  };
}
