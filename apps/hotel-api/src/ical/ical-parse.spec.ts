import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseIcal } from './ical-parse';
import { ICAL_MAX_EVENTS } from './ical.constants';

const DIR = join(__dirname, '..', '..', 'test', 'fixtures', 'ical');
const fixture = (name: string): string => readFileSync(join(DIR, name), 'utf8');
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const OPTS = { timezone: 'Europe/Belgrade' };

function ok(text: string) {
  const r = parseIcal(text, OPTS);
  if (!r.ok) throw new Error(`očekivan ok, dobijeno ${r.error}`);
  return r;
}

const wrap = (body: string): string => `BEGIN:VCALENDAR\nVERSION:2.0\n${body}END:VCALENDAR\n`;
const vevent = (n: number): string =>
  `BEGIN:VEVENT\nUID:gen-${n}\nDTSTART;VALUE=DATE:20270105\nDTEND;VALUE=DATE:20270106\nEND:VEVENT\n`;

describe('parseIcal', () => {
  it('sve-dnevni 2027-02-05 -> 2027-02-08: noći [05, 08)', () => {
    const r = ok(fixture('airbnb-allday.ics'));
    expect(r.events[0]).toEqual({
      // sha256('air-1@synthetic.invalid|') izračunat izvan koda
      key: 'defa35485255255c05cfeabbc42159ba34d8330f347e69bfb74b3fdbc73f555b',
      from: '2027-02-05',
      to: '2027-02-08',
      cancelled: false,
    });
    const b = ok(fixture('booking-allday.ics'));
    expect(b.events.map((e) => [e.from, e.to])).toEqual([
      ['2027-01-05', '2027-01-08'],
      ['2027-01-15', '2027-01-16'],
    ]);
    expect(b.warnings).toEqual([]);
  });

  it('Airbnb, Booking i Vrbo fiksture daju ocekivane brojeve dogadjaja', () => {
    expect(ok(fixture('airbnb-allday.ics')).events).toHaveLength(2);
    expect(ok(fixture('booking-allday.ics')).events).toHaveLength(2);
    const v = ok(fixture('vrbo-allday.ics'));
    expect(v.events.map((e) => [e.from, e.to])).toEqual([['2027-03-10', '2027-03-14']]);
  });

  it('DATE-TIME 2027-01-05T23:30:00Z u Europe/Belgrade: from 2027-01-06, upozorenje utc_converted', () => {
    const r = ok(fixture('datetime-utc.ics'));
    expect(r.events.map((e) => [e.from, e.to])).toEqual([['2027-01-06', '2027-01-08']]);
    expect(r.warnings).toEqual(['utc_converted']);
  });

  it('TZID zidni sat: datum iz zapisa, bez konverzije (VTIMEZONE se preskace)', () => {
    const r = ok(fixture('tzid-belgrade.ics'));
    expect(r.events.map((e) => [e.from, e.to])).toEqual([['2027-01-10', '2027-01-12']]);
    expect(r.warnings).toEqual([]);
  });

  it('nepoznat TZID: isto, bez izuzetka', () => {
    const r = ok(fixture('tzid-unknown.ics'));
    expect(r.events.map((e) => [e.from, e.to])).toEqual([['2027-01-20', '2027-01-22']]);
    expect(r.warnings).toEqual([]);
  });

  it('plutajuce vreme bez zone: datum zidnog sata', () => {
    const r = ok(wrap('BEGIN:VEVENT\nUID:f\nDTSTART:20270301T220000\nDTEND:20270303T080000\nEND:VEVENT\n'));
    expect(r.events.map((e) => [e.from, e.to])).toEqual([['2027-03-01', '2027-03-03']]);
  });

  it('presavijen UID daje isti kljuc kao nepresavijen', () => {
    const folded = ok(fixture('folded.ics')).events[0];
    const flat = ok(
      wrap(
        'BEGIN:VEVENT\nUID:folded-uid-0123456789abcdef@synthetic.invalid\nDTSTART;VALUE=DATE:20270201\nDTEND;VALUE=DATE:20270203\nEND:VEVENT\n',
      ),
    ).events[0];
    expect(folded.key).toBe(flat.key);
    expect(folded.key).toBe(sha('folded-uid-0123456789abcdef@synthetic.invalid|'));
    expect([folded.from, folded.to]).toEqual(['2027-02-01', '2027-02-03']);
  });

  it('CRLF, BOM i prazni redovi na pocetku daju isti rezultat kao LF', () => {
    const lf = fixture('booking-allday.ics');
    const crlf = '\uFEFF\r\n\r\n' + lf.replace(/\n/g, '\r\n');
    expect(parseIcal(crlf, OPTS)).toEqual(parseIcal(lf, OPTS));
  });

  it('imena svojstava bez obzira na velika slova', () => {
    const r = ok(wrap('BEGIN:vevent\nuid:x\ndtstart;value=date:20270105\ndtend;value=date:20270107\nend:vevent\n'));
    expect(r.events.map((e) => [e.from, e.to])).toEqual([['2027-01-05', '2027-01-07']]);
  });

  it('bez DTEND i DURATION: jedna noc', () => {
    expect(ok(fixture('no-dtend.ics')).events.map((e) => [e.from, e.to])).toEqual([['2027-07-10', '2027-07-11']]);
  });

  it('DURATION P3D: tri noci', () => {
    expect(ok(fixture('duration.ics')).events.map((e) => [e.from, e.to])).toEqual([['2027-01-05', '2027-01-08']]);
  });

  it('DTEND jednak DTSTART: jedna noc', () => {
    expect(ok(fixture('dtend-equals-dtstart.ics')).events.map((e) => [e.from, e.to])).toEqual([
      ['2027-07-20', '2027-07-21'],
    ]);
  });

  it('RRULE: samo prva pojava, upozorenje rrule_ignored', () => {
    const r = ok(fixture('rrule.ics'));
    expect(r.events.map((e) => [e.from, e.to])).toEqual([['2027-05-03', '2027-05-05']]);
    expect(r.warnings).toEqual(['rrule_ignored']);
    expect(r.events.map((e) => e.recurring)).toEqual([true]);
  });

  it('bez RRULE-a događaj nema oznaku recurring', () => {
    expect(ok(fixture('dtend-equals-dtstart.ics')).events.map((e) => e.recurring)).toEqual([undefined]);
  });

  it('RECURRENCE-ID: poseban kljuc', () => {
    const r = ok(fixture('recurrence-id.ics'));
    expect(r.events.map((e) => e.key)).toEqual([
      'e00e3f799c9ff44a13e9fa56eb8161db7c79bcf1ec2e89a6eed60e32ea102499',
      '6fcc49c665d4a5c92b9259c5e55fcec68f90eb593a4021c3dbfe8df2eb825759',
    ]);
    expect(r.events.map((e) => [e.from, e.to])).toEqual([
      ['2027-06-01', '2027-06-03'],
      ['2027-06-09', '2027-06-11'],
    ]);
  });

  it('bez UID-a: kljuc iz datuma, upozorenje missing_uid', () => {
    const r = ok(fixture('no-uid.ics'));
    expect(r.events).toEqual([
      {
        key: '8c95db6744648181cfe1a8858eaaf5e47696da8d31a2f01b24a3b4a6da106c5c',
        from: '2027-07-01',
        to: '2027-07-04',
        cancelled: false,
      },
    ]);
    expect(r.warnings).toEqual(['missing_uid']);
  });

  it('CANCELLED: cancelled true', () => {
    const r = ok(fixture('cancelled.ics'));
    expect(r.events.map((e) => [e.from, e.to, e.cancelled])).toEqual([['2027-04-05', '2027-04-07', true]]);
  });

  it('TRANSPARENT: blokira, upozorenje transparent_blocked', () => {
    const r = ok(fixture('transparent.ics'));
    expect(r.events.map((e) => [e.from, e.to, e.cancelled])).toEqual([['2027-04-10', '2027-04-12', false]]);
    expect(r.warnings).toEqual(['transparent_blocked']);
  });

  it('dogadjaj bez DTSTART ili sa nečitljivim datumom se preskace, ostali ostaju', () => {
    const r = ok(
      wrap(
        'BEGIN:VEVENT\nUID:a\nSUMMARY:x\nEND:VEVENT\n' +
          'BEGIN:VEVENT\nUID:b\nDTSTART;VALUE=DATE:20271340\nEND:VEVENT\n' +
          'BEGIN:VEVENT\nUID:c\nDTSTART;VALUE=DATE:20270105\nDTEND;VALUE=DATE:2027-01-07\nEND:VEVENT\n' +
          'BEGIN:VEVENT\nUID:d\nDTSTART;VALUE=DATE:20270105\nDTEND;VALUE=DATE:20270107\nEND:VEVENT\n',
      ),
    );
    expect(r.events.map((e) => [e.from, e.to])).toEqual([['2027-01-05', '2027-01-07']]);
    expect(r.warnings).toEqual(['bad_event_skipped']);
  });

  it('VALARM unutar VEVENT-a ne kvari događaj', () => {
    const r = ok(
      wrap(
        'BEGIN:VEVENT\nUID:a\nDTSTART;VALUE=DATE:20270105\nDTEND;VALUE=DATE:20270107\n' +
          'BEGIN:VALARM\nTRIGGER:-PT15M\nACTION:DISPLAY\nEND:VALARM\nEND:VEVENT\n',
      ),
    );
    expect(r.events.map((e) => [e.from, e.to])).toEqual([['2027-01-05', '2027-01-07']]);
  });

  it('HTML: not_icalendar', () => {
    expect(parseIcal(fixture('html-login.html'), OPTS)).toEqual({ ok: false, error: 'not_icalendar' });
    expect(parseIcal('', OPTS)).toEqual({ ok: false, error: 'not_icalendar' });
  });

  it('bez END:VCALENDAR: truncated; nezatvoren VEVENT: truncated', () => {
    expect(parseIcal(fixture('truncated.ics'), OPTS)).toEqual({ ok: false, error: 'truncated' });
    expect(
      parseIcal('BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nDTSTART;VALUE=DATE:20270105\nEND:VCALENDAR\n', OPTS),
    ).toEqual({ ok: false, error: 'truncated' });
  });

  it('prazan kalendar: ok, events []; neprazna fiksture daje >= 1 dogadjaj', () => {
    expect(parseIcal(fixture('empty.ics'), OPTS)).toEqual({ ok: true, events: [], warnings: [] });
    expect(ok(fixture('booking-allday.ics')).events.length).toBeGreaterThanOrEqual(1);
  });

  it(`${ICAL_MAX_EVENTS} događaja prolazi, ${ICAL_MAX_EVENTS + 1}: too_many_events`, () => {
    const gen = (n: number): string => wrap(Array.from({ length: n }, (_, i) => vevent(i)).join(''));
    expect(ok(gen(ICAL_MAX_EVENTS)).events).toHaveLength(ICAL_MAX_EVENTS);
    expect(parseIcal(gen(ICAL_MAX_EVENTS + 1), OPTS)).toEqual({ ok: false, error: 'too_many_events' });
    expect(ICAL_MAX_EVENTS + 1).toBe(5001);
  });

  it('rezultat nikad ne sadrži SUMMARY ni DESCRIPTION', () => {
    let checked = 0;
    for (const name of readdirSync(DIR).filter((f) => f.endsWith('.ics'))) {
      const text = fixture(name);
      const json = JSON.stringify(parseIcal(text, OPTS));
      const unfolded = text.replace(/\r?\n[ \t]/g, '');
      for (const m of unfolded.matchAll(/^(?:SUMMARY|DESCRIPTION)[^:\n]*:(.+)$/gm)) {
        expect(json).not.toContain(m[1].trim());
        checked++;
      }
    }
    // zaštita od praznog ciklusa: fiksture zaista nose ova polja
    expect(checked).toBeGreaterThanOrEqual(5);
    expect(json_of_secret()).toBe(true);
  });
});

/** Tajni tekstovi iz fikstura moraju postojati u izvoru, inače gornji test ništa ne dokazuje. */
function json_of_secret(): boolean {
  const src = fixture('vrbo-allday.ics') + fixture('booking-allday.ics') + fixture('airbnb-allday.ics');
  const out = JSON.stringify([
    parseIcal(fixture('vrbo-allday.ics'), OPTS),
    parseIcal(fixture('booking-allday.ics'), OPTS),
    parseIcal(fixture('airbnb-allday.ics'), OPTS),
  ]);
  return (
    src.includes('TAJNO-IME-GOSTA') && src.includes('TAJNI-OPIS-AIRBNB') && !out.includes('TAJNO') && !out.includes('TAJNI')
  );
}
