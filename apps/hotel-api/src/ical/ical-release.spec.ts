import type { IcalEvent } from './ical-parse';
import { applyPull, type FeedCounters, type PullOutcome, type StoredEvent } from './ical-release';

// Očekivanja su zapisana doslovno iz pravila R3 (2 izostanka, 3 prazna povlačenja, 60 min), ne iz konstanti.
const TODAY = '2027-01-01';
const T0 = Date.parse('2027-01-01T10:00:00Z');
const at = (min: number): Date => new Date(T0 + min * 60_000);

const ev = (key: string, from = '2027-02-05', to = '2027-02-08', cancelled = false): IcalEvent => ({
  key,
  from,
  to,
  cancelled,
});
const stored = (key: string, from = '2027-02-05', to = '2027-02-08'): StoredEvent => ({
  key,
  from,
  to,
  inLastBody: true,
  missingCount: 0,
  firstMissingAt: null,
});
const body = (events: IcalEvent[], clean = true): PullOutcome => ({ kind: 'body', events, clean });
const NONE: PullOutcome = { kind: 'body', events: [], clean: true };
const NM: PullOutcome = { kind: 'not_modified' };
const FAILED: PullOutcome = { kind: 'failed' };

interface State {
  events: StoredEvent[];
  counters: FeedCounters;
}
type Step = State & { released: string[] };
const start = (...keys: string[]): Step => ({
  released: [],
  events: keys.map((k) => stored(k)),
  counters: { emptyStreak: 0, firstEmptyAt: null, lastBodyClean: true },
});
function pull(s: State, o: PullOutcome, min: number): Step {
  const r = applyPull(s.events, s.counters, o, at(min), TODAY);
  return { events: r.next, counters: r.counters, released: r.released };
}
const keys = (s: State): string[] => s.events.map((e) => e.key).sort();

describe('applyPull', () => {
  it('privremeno prazan feed jednom, pa opet pun: ništa oslobođeno, emptyStreak 0', () => {
    const s1 = pull(start('A'), NONE, 0);
    expect(s1.released).toEqual([]);
    expect(s1.counters.emptyStreak).toBe(1);
    expect(s1.events).toHaveLength(1);
    expect(s1.events[0].inLastBody).toBe(false);
    const s2 = pull(s1, body([ev('A')]), 15);
    expect(s2.released).toEqual([]);
    expect(s2.counters).toEqual({ emptyStreak: 0, firstEmptyAt: null, lastBodyClean: true });
    expect(s2.events[0]).toMatchObject({ key: 'A', inLastBody: true, missingCount: 0, firstMissingAt: null });
  });

  it('vremenska granica: tri prazna povlačenja u 30 min ništa, četvrto posle 60 min oslobađa sve', () => {
    let s = start('A', 'B');
    s = pull(s, NONE, 0);
    s = pull(s, NONE, 15);
    s = pull(s, NONE, 30);
    expect(s.counters.emptyStreak).toBe(3);
    expect(s.released).toEqual([]);
    expect(keys(s)).toEqual(['A', 'B']);
    s = pull(s, NONE, 60);
    expect(s.released.sort()).toEqual(['A', 'B']);
    expect(s.events).toEqual([]);
  });

  it('dva prazna povlačenja u 90 min: ništa (premalo povlačenja, iako je vreme prošlo)', () => {
    let s = start('A');
    s = pull(s, NONE, 0);
    s = pull(s, NONE, 90);
    expect(s.released).toEqual([]);
    expect(keys(s)).toEqual(['A']);
  });

  it('događaj nestane iz nepraznog feed-a: prvi put ne, drugi put posle 60 min da', () => {
    let s = start('A', 'B');
    s = pull(s, body([ev('B')]), 0);
    expect(s.released).toEqual([]);
    expect(s.events.find((e) => e.key === 'A')).toMatchObject({
      missingCount: 1,
      firstMissingAt: at(0).toISOString(),
      inLastBody: false,
    });
    s = pull(s, body([ev('B')]), 60);
    expect(s.released).toEqual(['A']);
    expect(keys(s)).toEqual(['B']);
  });

  it('dva ručna osvežavanja u 3 min posle nestanka: ne oslobađa (vreme)', () => {
    let s = start('A', 'B');
    s = pull(s, body([ev('B')]), 0);
    s = pull(s, body([ev('B')]), 3);
    expect(s.events.find((e) => e.key === 'A')?.missingCount).toBe(2);
    expect(s.released).toEqual([]);
    expect(keys(s)).toEqual(['A', 'B']);
  });

  it('304 posle nestanka broji kao čisto povlačenje: posle praga oslobađa bez novog 200', () => {
    let s = start('A', 'B');
    s = pull(s, body([ev('B')]), 0);
    s = pull(s, NM, 30);
    expect(s.released).toEqual([]);
    expect(s.events.find((e) => e.key === 'A')?.missingCount).toBe(2);
    s = pull(s, NM, 61);
    expect(s.released).toEqual(['A']);
    expect(keys(s)).toEqual(['B']);
  });

  it('prazan 200, pa dva 304 u 60+ min: sve oslobođeno', () => {
    let s = start('A', 'B');
    s = pull(s, NONE, 0);
    s = pull(s, NM, 30);
    expect(s.released).toEqual([]);
    s = pull(s, NM, 60);
    expect(s.released.sort()).toEqual(['A', 'B']);
    expect(s.events).toEqual([]);
  });

  it('failed između dva izostanka ne resetuje i ne povećava brojač', () => {
    let s = start('A', 'B');
    s = pull(s, body([ev('B')]), 0);
    const before = s;
    const f = applyPull(before.events, before.counters, FAILED, at(30), TODAY);
    expect(f.next).toEqual(before.events);
    expect(f.counters).toEqual(before.counters);
    expect(f.released).toEqual([]);
    expect(f.next.find((e) => e.key === 'A')).toMatchObject({ missingCount: 1, firstMissingAt: at(0).toISOString() });
    s = pull({ events: f.next, counters: f.counters }, body([ev('B')]), 60);
    expect(s.released).toEqual(['A']);
  });

  it('odluka vlasnika 2: prekid duži od 30 min (čak i 24 h neuspelih povlačenja) zadržava svaki događaj i ne oslobađa ništa', () => {
    const s = pull(start('A', 'B'), body([ev('B')]), 0); // A has one miss
    for (const min of [31, 120, 24 * 60]) {
      const f = applyPull(s.events, s.counters, FAILED, at(min), TODAY);
      expect(f.next).toEqual(s.events);
      expect(f.released).toEqual([]);
    }
  });

  it('failed usred praznih povlačenja ne povećava emptyStreak', () => {
    let s = start('A');
    s = pull(s, NONE, 0);
    const f = applyPull(s.events, s.counters, FAILED, at(30), TODAY);
    expect(f.counters).toEqual({ emptyStreak: 1, firstEmptyAt: at(0).toISOString(), lastBodyClean: true });
  });

  it('clean false: novi događaj dodat, nestali ne broji i ne oslobađa', () => {
    let s = start('A', 'B');
    s = pull(s, body([ev('B'), ev('C', '2027-03-01', '2027-03-03')], false), 0);
    s = pull(s, body([ev('B'), ev('C', '2027-03-01', '2027-03-03')], false), 120);
    expect(s.released).toEqual([]);
    expect(keys(s)).toEqual(['A', 'B', 'C']);
    expect(s.events.find((e) => e.key === 'A')).toMatchObject({ missingCount: 0, firstMissingAt: null });
    expect(s.events.find((e) => e.key === 'C')).toMatchObject({ from: '2027-03-01', to: '2027-03-03', inLastBody: true });
  });

  it('clean false sa praznim telom: ne broji prazno povlačenje', () => {
    const s = pull(start('A'), body([], false), 0);
    expect(s.counters).toEqual({ emptyStreak: 0, firstEmptyAt: null, lastBodyClean: false });
    expect(s.released).toEqual([]);
    expect(keys(s)).toEqual(['A']);
  });

  it('clean false bez izostanaka ne resetuje i ne menja brojač praznih (samo pamti nečistoću)', () => {
    let s = start('A');
    s = pull(s, NONE, 0);
    s = pull(s, NONE, 10);
    expect(s.counters.emptyStreak).toBe(2);
    s = pull(s, body([ev('A')], false), 20);
    expect(s.counters).toEqual({ emptyStreak: 2, firstEmptyAt: at(0).toISOString(), lastBodyClean: false });
    expect(s.released).toEqual([]);
  });

  it('200 clean:false izostavlja A, pa dva 304 u razmaku 60 min: A se ne oslobađa (304 nasleđuje nečistoću)', () => {
    let s = start('A', 'B');
    s = pull(s, body([ev('B')], false), 0);
    expect(s.counters.lastBodyClean).toBe(false);
    s = pull(s, NM, 60);
    s = pull(s, NM, 120);
    expect(s.released).toEqual([]);
    expect(keys(s)).toEqual(['A', 'B']);
    expect(s.counters.lastBodyClean).toBe(false);
    expect(s.events.find((e) => e.key === 'A')).toMatchObject({ missingCount: 0, firstMissingAt: null });
  });

  it('čist 200 posle nečistog vraća lastBodyClean na true, pa 304 opet broji', () => {
    let s = start('A', 'B');
    s = pull(s, body([ev('B')], false), 0);
    s = pull(s, body([ev('B')]), 10);
    expect(s.counters.lastBodyClean).toBe(true);
    s = pull(s, NM, 70);
    expect(s.released).toEqual(['A']);
  });

  it('CANCELLED u telu sa clean:false oslobađa odmah (odluka)', () => {
    const s = pull(start('A', 'B'), body([ev('A', '2027-02-05', '2027-02-08', true), ev('B')], false), 0);
    expect(s.released).toEqual(['A']);
    expect(keys(s)).toEqual(['B']);
  });

  it('izostanak A pa 59 min: nema oslobađanja', () => {
    let s = start('A', 'B');
    s = pull(s, body([ev('B')]), 0);
    s = pull(s, body([ev('B')]), 59);
    expect(s.released).toEqual([]);
    expect(keys(s)).toEqual(['A', 'B']);
    s = pull(s, body([ev('B')]), 60);
    expect(s.released).toEqual(['A']);
  });

  it('tri prazna povlačenja do 59 min: nema oslobađanja', () => {
    let s = start('A');
    s = pull(s, NONE, 0);
    s = pull(s, NONE, 30);
    s = pull(s, NONE, 59);
    expect(s.counters.emptyStreak).toBe(3);
    expect(s.released).toEqual([]);
    expect(keys(s)).toEqual(['A']);
  });

  it('tri prazna: drugo na 60 min ne oslobađa, treće tačno na 60 min oslobađa', () => {
    let s = start('A');
    s = pull(s, NONE, 0);
    s = pull(s, NONE, 60);
    expect(s.counters.emptyStreak).toBe(2);
    expect(s.released).toEqual([]);
    s = pull(s, NONE, 60);
    expect(s.released).toEqual(['A']);
    expect(s.events).toEqual([]);
  });

  it('događaj sa to = TODAY+1 ostaje i nije released', () => {
    const prev = [stored('X', '2026-12-30', '2027-01-02'), stored('B')];
    const r = applyPull(prev, { emptyStreak: 0, firstEmptyAt: null, lastBodyClean: true }, body([ev('B')]), at(0), TODAY);
    expect(r.released).toEqual([]);
    expect(r.next.map((e) => e.key).sort()).toEqual(['B', 'X']);
  });

  it('CANCELLED: oslobođen odmah, ne ostaje u next', () => {
    let s = start('A', 'B');
    s = pull(s, body([ev('A', '2027-02-05', '2027-02-08', true), ev('B')]), 0);
    expect(s.released).toEqual(['A']);
    expect(keys(s)).toEqual(['B']);
  });

  it('CANCELLED za nepoznat ključ: ništa se ne dodaje ni oslobađa', () => {
    const s = pull(start('B'), body([ev('X', '2027-02-05', '2027-02-08', true), ev('B')]), 0);
    expect(s.released).toEqual([]);
    expect(keys(s)).toEqual(['B']);
  });

  it('prošao događaj: nije u released, ispada iz next', () => {
    const prev = [stored('OLD', '2026-12-20', '2027-01-01'), stored('B')];
    const r = applyPull(prev, { emptyStreak: 0, firstEmptyAt: null, lastBodyClean: true }, body([ev('B')]), at(0), TODAY);
    expect(r.released).toEqual([]);
    expect(r.next.map((e) => e.key)).toEqual(['B']);
  });

  it('prošao događaj kad je feed prazan: ne računa se kao budući, nema praznog brojača', () => {
    const prev = [stored('OLD', '2026-12-20', '2027-01-01')];
    const r = applyPull(prev, { emptyStreak: 0, firstEmptyAt: null, lastBodyClean: true }, NONE, at(0), TODAY);
    expect(r.released).toEqual([]);
    expect(r.next).toEqual([]);
    expect(r.counters).toEqual({ emptyStreak: 0, firstEmptyAt: null, lastBodyClean: true });
  });

  it('promena datuma istog ključa: nove noći odmah', () => {
    const s = pull(start('A'), body([ev('A', '2027-02-06', '2027-02-10')]), 0);
    expect(s.released).toEqual([]);
    expect(s.events).toEqual([
      { key: 'A', from: '2027-02-06', to: '2027-02-10', inLastBody: true, missingCount: 0, firstMissingAt: null },
    ]);
  });

  it('UID se promeni, iste noći: novi dodat, stari oslobođen tek po pravilu, noći pokrivene sve vreme', () => {
    let s = start('OLD');
    s = pull(s, body([ev('NEW')]), 0);
    expect(s.released).toEqual([]);
    expect(keys(s)).toEqual(['NEW', 'OLD']);
    s = pull(s, body([ev('NEW')]), 60);
    expect(s.released).toEqual(['OLD']);
    expect(s.events).toEqual([
      { key: 'NEW', from: '2027-02-05', to: '2027-02-08', inLastBody: true, missingCount: 0, firstMissingAt: null },
    ]);
  });

  it('povratak događaja posle izostanka briše izostanak', () => {
    let s = start('A', 'B');
    s = pull(s, body([ev('B')]), 0);
    s = pull(s, body([ev('A'), ev('B')]), 20);
    expect(s.events.find((e) => e.key === 'A')).toMatchObject({ missingCount: 0, firstMissingAt: null, inLastBody: true });
    s = pull(s, body([ev('B')]), 200);
    expect(s.released).toEqual([]);
  });
});
