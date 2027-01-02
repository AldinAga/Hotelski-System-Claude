'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarGrid, CalendarLegend, type MovedStay } from '@/components/calendar-grid';
import { IcalConflictsBanner } from '@/components/ical-conflicts-banner';
import { api, ApiError, navigation, send } from '@/lib/api';
import { addDays, isDay, today } from '@/lib/format';
import { ICAL_MODULE, ICAL_ROLES } from '@/lib/ical-types';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { messageFor } from '@/lib/messages';
import type { CalendarView, UnassignedStay } from '@/lib/types';
import { useModules } from '@/lib/use-modules';
import { useLicenceAccess } from '@/lib/use-read-only';
import { useRole } from '@/lib/use-role';

const LENGTHS = [14, 31] as const;

export default function CalendarPage() {
  const { mode, lock, hardLock } = useLicenceAccess();
  // A revoked installation locks changes even while the licence is still VALID (licence.guard.ts: licence_revoked).
  const readOnly = mode !== 'full' || lock !== null;
  const role = useRole();
  const modules = useModules();
  // iCal (module hotel.channels): the banner and "Pretvori u rezervaciju". ical.view and ical.convert have the
  // same roles (owner, manager, receptionist); without the module both are gone, the channel blocks stay.
  const ical = role !== null && ICAL_ROLES.has(role) && modules.has(ICAL_MODULE);
  const [reloadKey, setReloadKey] = useState(0);
  const [from, setFrom] = useState(today());
  const [length, setLength] = useState<(typeof LENGTHS)[number]>(14);
  const [view, setView] = useState<CalendarView | null>(null);
  /** Why the calendar could not be read; cleared by the next successful read. */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Why the last change was refused; cleared when the next change starts. */
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loadSeq = useRef(0);
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    const start = isDay(from) ? from : today();
    try {
      const v = await api<CalendarView>(`/calendar?from=${start}&to=${addDays(start, length)}`);
      // Only the latest request paints: an older range must not overwrite a newer one.
      if (seq !== loadSeq.current) return;
      setView(v);
      setLoadError(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      if (seq === loadSeq.current) setLoadError(messageFor(err));
    }
  }, [from, length]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Posts the version the calendar showed, not a fresh one: if someone changed
   * the reservation since (e.g. assigned this stay), the API answers
   * version_conflict instead of silently moving the stay, and the calendar is
   * read again.
   */
  async function change(stayId: string, path: 'assign-unit' | 'move-unit', unitId: string, version: number | null, done: string) {
    // A second drop in the same tick would still see busy=false from the render before.
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api<{ targetCleanliness?: string } | null>(`/stays/${stayId}/${path}`, send('POST', { unitId, version }));
      const name = view?.units.find((u) => u.id === unitId)?.name ?? '';
      const dirty = path === 'move-unit' && result?.targetCleanliness === 'dirty' ? ' Jedinica je prljava, još nije očišćena.' : '';
      setNotice(`${done} ${name}.${dirty}`);
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === 'version_conflict'
          ? 'Rezervacija je promenjena u međuvremenu. Kalendar je osvežen; proverite i pokušajte ponovo.'
          : messageFor(err),
      );
    } finally {
      await load();
      setBusy(false);
      inFlight.current = false;
    }
  }

  const assign = (stay: UnassignedStay, unitId: string) =>
    change(stay.stayId, 'assign-unit', unitId, stay.version, 'Boravak je dodeljen jedinici');

  /** An in-house guest moves (move-unit, from today on); an expected stay is assigned again. Dates never change. */
  const move = (stay: MovedStay, unitId: string) => {
    if (stay.status === 'in_house') {
      const nameOf = (id: string) => view?.units.find((u) => u.id === id)?.name ?? '';
      // A guest in the house is moved for real (housekeeping, folio): ask first. Cancelling sends nothing.
      if (!window.confirm(`Premestiti gosta iz sobe ${nameOf(stay.fromUnitId)} u sobu ${nameOf(unitId)}?`)) return;
    }
    return stay.status === 'in_house'
      ? change(stay.stayId, 'move-unit', unitId, stay.version, 'Gost je premešten u jedinicu')
      : change(stay.stayId, 'assign-unit', unitId, stay.version, 'Boravak je dodeljen jedinici');
  };

  return (
    // data-ical: whether the iCal parts are on, once the role and the licence answers are in (also what tests wait for).
    <main className="wide" data-ical={role === null || !modules.ready ? 'pending' : ical ? 'on' : 'off'}>
      <div className="head-row">
        <h1>Kalendar</h1>
        <button
          type="button"
          disabled={readOnly}
          title={readOnly ? `${licenceBlockedBy(mode, lock, hardLock)}: nova rezervacija nije moguća.` : undefined}
          onClick={() => navigation.go('/rezervacije/nova')}
        >
          Nova rezervacija
        </button>
      </div>
      <div className="row">
        <button type="button" className="secondary" onClick={() => setFrom(addDays(isDay(from) ? from : today(), -7))}>
          ‹ Nedelju ranije
        </button>
        <label>
          Od
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          Prikaz
          <select value={length} onChange={(e) => setLength(Number(e.target.value) === 31 ? 31 : 14)}>
            <option value={14}>14 dana</option>
            <option value={31}>31 dan</option>
          </select>
        </label>
        <button type="button" className="secondary" onClick={() => setFrom(today())}>
          Danas
        </button>
        <button type="button" className="secondary" onClick={() => setFrom(addDays(isDay(from) ? from : today(), 7))}>
          Nedelju kasnije ›
        </button>
      </div>
      {(error ?? loadError) && (
        <div role="alert" className="error stack">
          {error && <span>{error}</span>}
          {loadError && <span>{loadError}</span>}
        </div>
      )}
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      <IcalConflictsBanner enabled={ical} mode={mode} reloadKey={reloadKey} />
      {!view && !loadError && <p className="muted">Učitavanje…</p>}
      {view && (
        <>
          <p className="help">
            Klik na slobodan dan jedinice otvara novu rezervaciju. Nedodeljen boravak prevucite na jedinicu njegovog
            tipa ili izaberite jedinicu ispod kalendara. Traku dodeljenog boravka (očekivan ili u kući) možete prevući na
            drugu jedinicu istog tipa; datumi se ne menjaju. Tastaturom i dodirom boravak se premešta dugmetom „Premesti“
            na stranici rezervacije. Traka sa isprekidanom ivicom traje i van prikazanih dana.
          </p>
          <CalendarLegend />
          <CalendarGrid
            view={view}
            readOnly={readOnly || busy}
            onPickCell={(unitId, day) => navigation.go(`/rezervacije/nova?unitId=${unitId}&arrival=${day}`)}
            onAssign={(stay, unitId) => void assign(stay, unitId)}
            onMove={(stay, unitId) => void move(stay, unitId)}
            canConvert={ical}
            onConverted={(result) => {
              setError(null);
              setNotice(`Rezervacija ${result.number} je napravljena od rezervacije sa kanala.`);
              void load();
            }}
          />
        </>
      )}
    </main>
  );
}
