'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, send } from '@/lib/api';
import { formatDate, formatDay, formatRsd, nightsBetween, nightsLabel } from '@/lib/format';
import { LICENCE_REFUSALS, licenceBlockedBy } from '@/lib/licence-texts';
import { messageFor } from '@/lib/messages';
import {
  RESERVATION_STATUS_LABELS,
  STAY_STATUS_LABELS,
  typeLabel,
  type MoveUnitResult,
  type Reservation,
  type StayGuest,
  type Unit,
  type UnitType,
} from '@/lib/types';
import { ETURISTA_MODULE } from '@/lib/eturista-types';
import { useLicenceAccess } from '@/lib/use-read-only';
import { useRole } from '@/lib/use-role';
import { CardLinkButton } from './card-link-button';
import { IpsQr } from './ips-qr';
import { OnlineCheckinPanel } from './online-checkin-panel';
import { ReservationCompany } from './reservation-company';
import { canPrintConfirmation, ReservationConfirmation } from './reservation-confirmation';
import { ReservationMessages } from './reservation-messages';
import { ReservationNote } from './reservation-note';
import { StayActions } from './stay-actions';
import { StayDatesPanel } from './stay-dates-panel';
import { StayGuests, type GuestUpdate } from './stay-guests';

const CANCELLABLE = new Set(['requested', 'confirmed']);
/**
 * A stay of a typed booking can be put on (or moved to) another active unit
 * of its type while it is live. A stay on an untyped unit is booked on that
 * unit itself and cannot move. Every role that can open this page (owner,
 * manager, receptionist) may assign: the API refuses housekeeping both.
 */
const MOVABLE_STAY = new Set(['expected', 'in_house']);
const MOVABLE_RESERVATION = new Set(['requested', 'confirmed']);

/** One reservation with the real stay dates (the calendar shows them clipped to its range). */
export function ReservationDetail({ id }: { id: string }) {
  const { mode: licence, lock, hardLock, pending: licencePending, modules } = useLicenceAccess();
  const role = useRole();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Counts the page reads that follow a check-in or check-out: after each, focus is put back if it was lost.
  const [refocus, setRefocus] = useState(0);
  // A revoked installation can still be VALID (mode full); the guard refuses every change here all the same. StayActions
  // gets the mode and the lock as they are: check-out stays allowed under a lock.
  const readOnly = licence !== 'full' || lock !== null;
  const [r, setR] = useState<Reservation | null>(null);
  const pendingRead = useRef<{ id: string; seq: number; guestLists: Map<string, StayGuest[]>; listSeq: Map<string, number> } | null>(null);
  const pendingGuestLists = useRef(new Set<Map<string, GuestUpdate>>());
  /** Order of the requests that rewrite guest data: a response older than the newest one already applied is dropped. */
  const requestSeq = useRef(0);
  const appliedSeq = useRef(0);
  const [businessDate, setBusinessDate] = useState<string | null>(null);
  // The calendar date and the lag of the business day behind it: a late day holds back check-in and costs a night at check-out.
  const [lateness, setLateness] = useState<{ today: string | null; lagDays: number }>({ today: null, lagDays: 0 });
  // Why the lag could not be read (the licence locks /business-day): the check-out preview says the check was not made.
  const [dayCheck, setDayCheck] = useState<string | null>(null);
  const [names, setNames] = useState<{ types: Map<string, UnitType>; units: Map<string, Unit> }>({
    types: new Map(),
    units: new Map(),
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [printing, setPrinting] = useState(false);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    const read = { id, seq, guestLists: new Map<string, StayGuest[]>(), listSeq: new Map<string, number>() };
    pendingRead.current = read;
    const result = await Promise.all([
      api<Reservation>(`/reservations/${id}`),
      // Names only: a suspended or revoked licence locks these lists but not a guest in the house, who must still check out.
      api<UnitType[]>('/unit-types').catch(() => [] as UnitType[]),
      api<Unit[]>('/units').catch(() => [] as Unit[]),
      // Without the open day check-in is simply not offered; the page still works.
      api<{ day: string; today?: string; lagDays?: number }>('/business-day').catch((err: unknown) => (isLicenceRefusal(err) ? err : null)),
    ]).catch((err: unknown) => {
      if (pendingRead.current !== read) return null;
      pendingRead.current = null;
      throw err;
    });
    if (!result || pendingRead.current !== read) return;
    pendingRead.current = null;
    // Guest lists that came back while this read ran are merged in below; a list that started earlier and comes back
    // after this read was applied is dropped in updateGuestList.
    appliedSeq.current = Math.max(appliedSeq.current, seq);
    const [res, types, units, view] = result;
    setR({
      ...res,
      stays: res.stays.map((stay) => {
        const listed = read.guestLists.get(stay.id);
        if (!listed) return stay;
        // This read started after the list request: its report statuses are newer than the ones in the list response.
        const newer = (read.listSeq.get(stay.id) ?? read.seq) < read.seq;
        const guests = newer
          ? listed.map((guest) => {
              const fresh = stay.guests.find((g) => g.id === guest.id);
              return fresh ? { ...guest, eturistaStatus: fresh.eturistaStatus, eturistaOutStatus: fresh.eturistaOutStatus } : guest;
            })
          : listed;
        return { ...stay, guests };
      }),
    });
    setDayCheck(view instanceof ApiError ? messageFor(view) : null);
    const day = view instanceof ApiError ? null : view;
    setBusinessDate(day?.day ?? null);
    setLateness({ today: day?.today ?? null, lagDays: day?.lagDays ?? 0 });
    setNames({ types: new Map(types.map((t) => [t.id, t])), units: new Map(units.map((u) => [u.id, u])) });
  }, [id]);

  useEffect(() => {
    load().catch((err: unknown) => setError(messageFor(err)));
    return () => { pendingRead.current = null; };
  }, [load]);

  async function updateGuestList(stayId: string, request: () => Promise<StayGuest[]>) {
    // A list response can contain older guest details alongside a successful change to its stay membership.
    const savedDuringRequest = new Map<string, GuestUpdate>();
    pendingGuestLists.current.add(savedDuringRequest);
    const seq = ++requestSeq.current;
    try {
      const guests = (await request()).map((guest) => ({ ...guest, ...savedDuringRequest.get(guest.id) }));
      // A read that started after this request has been applied already: its report statuses (a departure report opened
      // by a check-out, say) are newer than the ones in this response, which only brings the membership and the holder.
      const stale = seq < appliedSeq.current;
      appliedSeq.current = Math.max(appliedSeq.current, seq);
      // A reservation read already in flight may still have the previous membership or primary guest.
      const read = pendingRead.current;
      if (read?.id === id) {
        read.guestLists.set(stayId, guests);
        read.listSeq.set(stayId, seq);
      }
      setR((prev) => prev?.id === id ? {
        ...prev,
        stays: prev.stays.map((stay) => {
          if (stay.id !== stayId) return stay;
          if (!stale) return { ...stay, guests };
          return {
            ...stay,
            guests: guests.map((guest) => {
              const current = stay.guests.find((g) => g.id === guest.id);
              return current ? { ...guest, eturistaStatus: current.eturistaStatus, eturistaOutStatus: current.eturistaOutStatus } : guest;
            }),
          };
        }),
      } : prev);
    } finally {
      pendingGuestLists.current.delete(savedDuringRequest);
    }
  }

  function guestSaved(saved: GuestUpdate) {
    for (const pending of pendingGuestLists.current) {
      pending.set(saved.id, { ...pending.get(saved.id), ...saved });
    }
    setR((prev) => prev && {
      ...prev,
      stays: prev.stays.map((stay) => {
        if (!stay.guests.some((guest) => guest.id === saved.id)) return stay;
        return {
          ...stay,
          guests: stay.guests.map((guest) => guest.id === saved.id ? { ...guest, ...saved } : guest),
        };
      }),
    });
    // A reservation response started before the save can still contain the old identity.
    void load().catch(() => undefined);
  }

  async function cancel() {
    if (!r) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/reservations/${r.id}/cancel`, send('POST', { version: r.version }));
      setNotice('Rezervacija je otkazana.');
      setConfirming(false);
      await load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  /**
   * A guest in the house moves through POST /stays/:id/move-unit (assign-unit refuses it with 409
   * stay_in_house_use_move); every other stay uses assign-unit. Both take the version this screen
   * read, and the page is read again either way.
   */
  async function moveStay(stayId: string, unitId: string, assigned: boolean, inHouse: boolean) {
    if (!r) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api<Partial<MoveUnitResult> | undefined>(
        `/stays/${stayId}/${inHouse ? 'move-unit' : 'assign-unit'}`,
        send('POST', { unitId, version: r.version }),
      );
      const name = names.units.get(unitId)?.name ?? '';
      // The move is allowed into a dirty unit; the desk is told so it can ask for cleaning.
      const dirty = inHouse && result?.targetCleanliness === 'dirty' ? ' Jedinica je prljava, još nije očišćena.' : '';
      setNotice(assigned ? `Boravak je premešten na jedinicu ${name}.${dirty}` : `Boravku je dodeljena jedinica ${name}.`);
    } catch (err) {
      // version_conflict, unit_taken, unit_blocked, …: the dictionary message,
      // then the current state (new version, where the stay really is).
      // The dictionary's stay_not_in_house is worded for check-out, so a refused move gets its own text.
      setError(
        inHouse && err instanceof ApiError && err.code === 'stay_not_in_house'
          ? 'Jedinica se menja samo prijavljenom gostu. Osvežite prikaz.'
          : messageFor(err),
      );
    } finally {
      await load().catch(() => undefined);
      setBusy(false);
    }
  }

  /**
   * After check-in, check-out or a refusal that means this page is out of date: show the text, read it again.
   * Under a suspension the reservation of a guest who just left is no longer readable (403): the check-out went
   * through, so its notice stays and the stay is shown as checked out from what this screen already knows.
   */
  async function changed(text?: string, checkedOutStayId?: string) {
    setError(null);
    setNotice(text ?? null);
    await load().catch((err: unknown) => {
      if (checkedOutStayId && isLicenceRefusal(err)) {
        setR((prev) => prev && { ...prev, stays: prev.stays.map((s) => (s.id === checkedOutStayId ? { ...s, status: 'checked_out' as const } : s)) });
        return;
      }
      setNotice(null);
      setError(messageFor(err));
    });
    setRefocus((n) => n + 1);
  }

  useEffect(() => {
    if (refocus === 0) return;
    // The button that was pressed is gone after a check-in or check-out: focus goes to the heading, not to the page.
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) headingRef.current?.focus();
  }, [refocus]);

  const canCancel =
    r !== null && CANCELLABLE.has(r.status) && !r.stays.some((s) => s.status === 'in_house' || s.status === 'checked_out');

  if (printing && r && canPrintConfirmation(r)) {
    return <ReservationConfirmation reservation={r} types={names.types} onClose={() => setPrinting(false)} />;
  }

  return (
    <main>
      <p>
        <a href="/kalendar">‹ Kalendar</a>
      </p>
      <h1 tabIndex={-1} ref={headingRef}>{r ? `Rezervacija ${r.number}` : 'Rezervacija'}</h1>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {!r && !error && <p className="muted">Učitavanje…</p>}
      {r && (
        <>
          <div className="card stack">
            <div className="head">
              <strong>{`${r.holder.firstName} ${r.holder.lastName}`}</strong>
              <span className="badge">{RESERVATION_STATUS_LABELS[r.status] ?? r.status}</span>
            </div>
            {(r.holder.email || r.holder.phone) && (
              <div className="muted">{[r.holder.email, r.holder.phone].filter(Boolean).join(' · ')}</div>
            )}
            <ReservationNote reservation={r} readOnly={readOnly} onChanged={changed} />
            <div className="muted">{`Napravljena ${formatDate(r.createdAt)}`}</div>
            {canPrintConfirmation(r) && (
              <div className="row">
                <button type="button" className="secondary" onClick={() => setPrinting(true)}>
                  Štampaj potvrdu
                </button>
              </div>
            )}
          </div>
          {readOnly && <p className="muted">{`${licenceBlockedBy(licence, lock, hardLock)}: izmene rezervacije nisu moguće.`}</p>}
          {licencePending && <p className="muted">Provera statusa licence je u toku.</p>}

          <ReservationCompany reservation={r} readOnly={readOnly} onChanged={changed} />

          <h2>Boravci</h2>
          <ul className="list">
            {r.stays.map((s) => {
              const unit = s.unitId ? names.units.get(s.unitId) : undefined;
              const type = s.unitTypeId ? names.types.get(s.unitTypeId) : undefined;
              return (
                <li key={s.id} aria-label={`Boravak ${formatDay(s.arrival)} – ${formatDay(s.departure)}`}>
                  <div className="head">
                    <strong>{`${formatDay(s.arrival)} – ${formatDay(s.departure)}`}</strong>
                    <span className="badge">{STAY_STATUS_LABELS[s.status] ?? s.status}</span>
                  </div>
                  <div className="muted">
                    {[
                      nightsLabel(nightsBetween(s.arrival, s.departure)),
                      type ? typeLabel(type) : null,
                      // An unknown name (list not readable) is not "no unit".
                      unit ? unit.name : s.unitId ? null : 'Jedinica nije dodeljena',
                      `${s.adults} odr.${s.children ? ` + ${s.children} dece` : ''}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                  <div>{`Iznos: ${formatRsd(s.totalMinor)}`}</div>
                  <div>
                    <a href={`/folio/${s.id}`}>Folio</a>
                  </div>
                  {s.unitTypeId !== null && MOVABLE_STAY.has(s.status) && MOVABLE_RESERVATION.has(r.status) && (
                    <StayUnitPicker
                      key={`${s.id}:${s.unitId ?? ''}`}
                      currentUnitId={s.unitId}
                      units={[...names.units.values()].filter(
                        (u) => u.unitTypeId === s.unitTypeId && (u.active || u.id === s.unitId),
                      )}
                      disabled={busy || readOnly}
                      onMove={(unitId) => void moveStay(s.id, unitId, s.unitId !== null, s.status === 'in_house')}
                    />
                  )}
                  <StayDatesPanel stay={s} reservation={r} businessDate={businessDate} licence={licence} lock={lock} onChanged={changed} />
                  <StayActions
                    stay={s}
                    reservation={r}
                    businessDate={businessDate}
                    today={lateness.today}
                    lagDays={lateness.lagDays}
                    role={role}
                    licence={licence}
                    lock={lock}
                    hardLock={hardLock}
                    dayCheck={dayCheck}
                    onChanged={changed}
                  />
                  <StayGuests
                    stay={s}
                    readOnly={readOnly || licencePending}
                    readOnlyReason={readOnly ? `${licenceBlockedBy(licence, lock, hardLock)}.` : undefined}
                    // The reservation's report statuses also attest to the module if the licence read is unavailable.
                    eturista={modules?.includes(ETURISTA_MODULE) ?? s.guests.some((guest) => guest.eturistaStatus !== undefined)}
                    onGuestListRequest={(request) => updateGuestList(s.id, request)}
                    onGuestSaved={guestSaved}
                  />
                </li>
              );
            })}
          </ul>
          <p>
            <strong>{`Ukupno: ${formatRsd(r.totalMinor)}`}</strong>
          </p>

          {/* Phase 3 shells; Tasks 13-15 fill them and never touch this file (preflight N27). */}
          <IpsQr reservationId={r.id} reservation={r} />
          <CardLinkButton reservationId={r.id} reservation={r} />
          <OnlineCheckinPanel reservationId={r.id} reservation={r} />

          <ReservationMessages reservationId={r.id} readOnly={readOnly} />

          {canCancel && (
            <div className="card stack">
              {!confirming ? (
                <div className="row">
                  <button type="button" className="danger" disabled={busy || readOnly} onClick={() => setConfirming(true)}>
                    Otkaži rezervaciju
                  </button>
                </div>
              ) : (
                <>
                  <span>Otkazivanje oslobađa sve noći ove rezervacije. Nastaviti?</span>
                  <div className="row">
                    <button type="button" className="danger" disabled={busy || readOnly} onClick={() => void cancel()}>
                      Da, otkaži
                    </button>
                    <button type="button" className="secondary" onClick={() => setConfirming(false)}>
                      Ne
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
    </main>
  );
}

function isLicenceRefusal(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 403 && LICENCE_REFUSALS.has(err.code);
}

/** The unit select of one stay: "Dodeli" when it has none yet, "Premesti" when it has one. Wraps at 375 px. */
function StayUnitPicker(props: {
  currentUnitId: string | null;
  units: Unit[];
  disabled: boolean;
  onMove: (unitId: string) => void;
}) {
  const [unitId, setUnitId] = useState(props.currentUnitId ?? '');
  const assigned = props.currentUnitId !== null;
  return (
    <div className="row">
      <label>
        Jedinica
        <select value={unitId} onChange={(e) => setUnitId(e.target.value)} disabled={props.disabled}>
          {!assigned && <option value="">Izaberite jedinicu</option>}
          {props.units.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={props.disabled || unitId === '' || unitId === props.currentUnitId}
        onClick={() => props.onMove(unitId)}
      >
        {assigned ? 'Premesti' : 'Dodeli'}
      </button>
    </div>
  );
}
