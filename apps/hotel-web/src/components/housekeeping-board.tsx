'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { messageFor } from '@/lib/messages';
import { CLEANLINESS_LABELS, type BoardRow, type Cleaner } from '@/lib/types';
import { useReadOnly } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole, type UserRole } from '@/lib/use-role';
import { SelectField, TextField } from './form-fields';
import { Modal } from './modal';

/** Roles the API lets set cleanliness and finish tasks (@Roles on those routes in hotel-api). */
const WORKER_ROLES: ReadonlySet<UserRole> = new Set<UserRole>(['owner', 'manager', 'housekeeping']);

function NewTaskDialog({ units, onClose, onCreated }: { units: BoardRow[]; onClose: () => void; onCreated: () => Promise<void> }) {
  const [unitId, setUnitId] = useState(units[0]?.unitId ?? '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api('/housekeeping/tasks', send('POST', note.trim() ? { unitId, note: note.trim() } : { unitId }));
      await onCreated();
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="Novi zadatak" onClose={onClose} busy={busy}>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <SelectField
          id="task-unit"
          label="Jedinica"
          value={unitId}
          onChange={setUnitId}
          options={units.map((u) => ({ value: u.unitId, label: u.name }))}
        />
        <TextField id="task-note" label="Napomena" value={note} onChange={setNote} maxLength={500} />
        <div className="row">
          <button type="submit" disabled={busy || !unitId}>
            Dodaj zadatak
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The cleaning board: every active unit with its state, the stay in the house
 * and its open task. Everyone signed in sees it; setting a unit clean and
 * finishing a task is for owner, manager and housekeeping; `inspected`, new
 * tasks and giving a task to a cleaner are for owner and manager.
 */
export function HousekeepingBoard() {
  const role = useRole();
  const readOnly = useReadOnly();
  // Until the role is known the controls stay and the API still refuses what it must.
  const canWork = role === null || WORKER_ROLES.has(role);
  const isManager = role !== null && SETTINGS_ROLES.has(role);
  const [rows, setRows] = useState<BoardRow[] | null>(null);
  const [cleaners, setCleaners] = useState<Cleaner[]>([]);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newTask, setNewTask] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    try {
      setRows(await api<BoardRow[]>('/housekeeping/board'));
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!isManager) return;
    api<Cleaner[]>('/cleaners')
      .then((list) => setCleaners(list.filter((c) => c.active)))
      .catch(() => undefined);
  }, [isManager]);

  async function change(action: () => Promise<unknown>, done: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      await load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const setStatus = (row: BoardRow, status: 'clean' | 'inspected') =>
    change(
      () => api(`/units/${row.unitId}/cleanliness`, send('PUT', { status })),
      `${row.name}: ${status === 'clean' ? 'označena kao čista' : 'označena kao pregledana'}.`,
    );

  const off = busy || readOnly;

  return (
    <section aria-labelledby="board-title">
      <div className="head-row">
        <h2 id="board-title">Tabla čišćenja</h2>
        {isManager && rows && rows.length > 0 && (
          <button type="button" ref={addRef} disabled={off} onClick={() => setNewTask(true)}>
            Novi zadatak
          </button>
        )}
      </div>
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
      {!rows && !error && <p className="muted">Učitavanje…</p>}
      {rows && rows.length === 0 && <p className="muted">Nema aktivnih jedinica.</p>}
      {rows && rows.length > 0 && (
        <div className="table-scroll">
          <table className="housekeeping-board">
            <thead>
              <tr>
                <th scope="col">Jedinica</th>
                <th scope="col">Stanje</th>
                <th scope="col">Boravak</th>
                <th scope="col">Zadatak</th>
                <th scope="col">Radnje</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.unitId}>
                  <th scope="row">{row.name}</th>
                  <td>
                    <span className={`badge hk-${row.cleanliness}`}>{CLEANLINESS_LABELS[row.cleanliness]}</span>
                  </td>
                  <td>
                    {row.stay ? (
                      <>
                        {row.stay.guest && <div>{row.stay.guest}</div>}
                        <div className="muted">{row.stay.departsToday ? 'Odlazi danas' : `Odlazak ${formatDay(row.stay.departure)}`}</div>
                      </>
                    ) : (
                      <span className="muted">Prazna</span>
                    )}
                  </td>
                  <td>
                    {row.openTask ? (
                      <>
                        <div>{row.openTask.kind === 'checkout' ? 'Odjava gosta' : 'Ručni zadatak'}</div>
                        {row.openTask.note && <div className="muted">{row.openTask.note}</div>}
                      </>
                    ) : (
                      <span className="muted">Nema</span>
                    )}
                  </td>
                  <td>
                    <div className="row">
                      {canWork && row.cleanliness === 'dirty' && (
                        <button type="button" aria-label={`Označi čistim: ${row.name}`} disabled={off} onClick={() => void setStatus(row, 'clean')}>
                          Označi čistim
                        </button>
                      )}
                      {isManager && row.cleanliness === 'clean' && (
                        <button type="button" className="secondary" aria-label={`Označi pregledanim: ${row.name}`} disabled={off} onClick={() => void setStatus(row, 'inspected')}>
                          Označi pregledanim
                        </button>
                      )}
                      {canWork && row.openTask && (
                        <button
                          type="button"
                          className="secondary"
                          aria-label={`Završi zadatak: ${row.name}`}
                          disabled={off}
                          onClick={() => void change(() => api(`/housekeeping/tasks/${row.openTask?.id}/done`, send('POST')), `${row.name}: zadatak je završen.`)}
                        >
                          Završi zadatak
                        </button>
                      )}
                      {isManager && row.openTask && cleaners.length > 0 && (
                        <>
                          <select
                            aria-label={`Čistač za ${row.name}`}
                            value={picked[row.openTask.id] ?? ''}
                            onChange={(e) => setPicked({ ...picked, [row.openTask?.id ?? '']: e.target.value })}
                          >
                            <option value="">Čistač…</option>
                            {cleaners.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="secondary"
                            aria-label={`Dodeli: ${row.name}`}
                            disabled={off || !picked[row.openTask.id]}
                            onClick={() =>
                              void change(
                                () => api(`/housekeeping/tasks/${row.openTask?.id}/assign`, send('POST', { cleanerId: picked[row.openTask?.id ?? ''] })),
                                `${row.name}: zadatak je dodeljen.`,
                              )
                            }
                          >
                            Dodeli
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {newTask && rows && (
        <NewTaskDialog
          units={rows}
          onClose={() => {
            setNewTask(false);
            addRef.current?.focus();
          }}
          onCreated={async () => {
            setNewTask(false);
            setNotice('Zadatak je dodat.');
            await load();
          }}
        />
      )}
    </section>
  );
}
