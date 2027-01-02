'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import {
  DOCUMENT_TYPE_LABEL,
  ETURISTA_MODULE,
  KIND_LABEL,
  SEX_LABEL,
  STATUS_LABEL,
  groupByObject,
  objectLabel,
  type EturistaKind,
  type EturistaRow,
  type EturistaStatus,
  type ExportBundle,
} from '@/lib/eturista-types';
import { formatDay } from '@/lib/format';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { FIELD_LABELS, messageFor } from '@/lib/messages';
import { useLicenceAccess, type LicenceAccess } from '@/lib/use-read-only';
import { Modal } from './modal';

type Mark = Exclude<EturistaStatus, 'pending'>;

const MARK_TITLE: Record<Mark, string> = { sent: 'Označi kao uneto', failed: 'Neuspelo', not_required: 'Nije obavezno' };
const MARK_DONE: Record<Mark, string> = {
  sent: 'označeno kao uneto na e-Turistu.',
  failed: 'označeno kao neuspelo. Pokušajte ponovo kad portal proradi.',
  not_required: 'označeno da prijava nije obavezna.',
};

const dash = (v: string | null) => v ?? '—';

/**
 * The e-Turista list for manual entry on the portal (owner decision E1): one day, check-ins or check-outs, grouped
 * by the portal's object id. The list names the missing fields, never their values; the document number appears only
 * in the printout, read from GET /eturista/export on click and kept in memory until the preview is closed.
 * Marking: sent is final, failed is marked again to retry (E6), not_required needs a reason. In safe mode the list
 * and the check-out marks work, the check-in marks do not (SAFE_MODE_ALLOWED in hotel-api).
 */
export function EturistaQueue() {
  const access = useLicenceAccess();
  // '' is the open business day: the API's default, so the browser's date never decides it.
  const [day, setDay] = useState('');
  // Until the user picks one: under a licence lock the check-in list is empty, so it opens on the check-outs.
  const [picked, setKind] = useState<EturistaKind | null>(null);
  const kind: EturistaKind = picked ?? (access.lock !== null ? 'check_out' : 'check_in');

  const hasModule = access.modules?.includes(ETURISTA_MODULE) ?? true;
  // A permission change discards the previous rows, dialogs and printout, including responses still in flight.
  return (
    <QueueResults
      key={`${access.mode}:${access.lock}:${hasModule}`}
      access={access}
      hasModule={hasModule}
      day={day}
      setDay={setDay}
      kind={kind}
      setKind={setKind}
    />
  );
}

function QueueResults({ access, hasModule, day, setDay, kind, setKind }: {
  access: LicenceAccess;
  hasModule: boolean;
  day: string;
  setDay: (day: string) => void;
  kind: EturistaKind;
  setKind: (kind: EturistaKind) => void;
}) {
  const { mode, lock, hardLock, pending } = access;
  const [rows, setRows] = useState<EturistaRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<{ row: EturistaRow; status: Mark } | null>(null);
  const [text, setText] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [printout, setPrintout] = useState<ExportBundle | null>(null);
  const inFlight = useRef(false);
  const readSeq = useRef(0);

  const query = `?kind=${kind}${day ? `&day=${day}` : ''}`;

  const load = useCallback(async () => {
    // Only the latest read lands: a slow answer for the previous day must not replace the current one.
    const seq = ++readSeq.current;
    try {
      const list = await api<EturistaRow[]>(`/eturista/queue${query}`);
      if (seq === readSeq.current) setRows(list);
    } catch (err) {
      if (seq === readSeq.current) {
        setRows(null);
        setError(messageFor(err));
      }
    }
  }, [query]);

  useEffect(() => {
    if (pending) return;
    setError(null);
    setNotice(null);
    setPrintout(null);
    // The old day's rows must not stay under the new choice, where their buttons would mark the wrong list.
    setRows(null);
    void load();
  }, [load, pending]);

  useEffect(() => {
    if (printout) window.print();
  }, [printout]);

  async function once(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function openDialog(row: EturistaRow, status: Mark) {
    setText('');
    setDialogError(null);
    setDialog({ row, status });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (off || !dialog) return;
    const { row, status } = dialog;
    const value = text.trim();
    if (status !== 'sent' && !value) {
      setDialogError('Unesite razlog.');
      return;
    }
    const body = status === 'sent' ? { status, ...(value ? { reference: value } : {}) } : { status, note: value };
    const path = `/eturista/${row.kind === 'check_in' ? 'check-in' : 'check-out'}/${encodeURIComponent(row.stayGuestId)}`;
    return once(async () => {
      try {
        await api<EturistaRow>(path, send('POST', body));
        setNotice(`${row.guestName}: ${MARK_DONE[status]}`);
      } finally {
        // Also after a refusal (409): the row may have changed under us.
        setDialog(null);
        await load();
      }
    });
  }

  function print() {
    return once(async () => {
      setPrintout(await api<ExportBundle>(`/eturista/export${query}`));
    });
  }

  // A suspension or revocation permits marking departures from the restricted queue, but closes export.
  const blocked = mode === 'none' || (kind === 'check_in' && (mode === 'safe' || lock !== null));
  const off = busy || blocked || !hasModule;
  const printOff = busy || mode === 'none' || lock !== null || !hasModule || !rows?.length;
  const groups = rows ? groupByObject(rows) : [];

  return (
    <>
      <div className={printout ? 'no-print stack' : 'stack'}>
        <form className="row eturista-filters" onSubmit={(e) => e.preventDefault()} aria-label="Izbor liste">
          <label>
            Dan
            <input type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-describedby="eturista-day-hint" />
          </label>
          <label>
            Vrsta
            <select value={kind} onChange={(e) => setKind(e.target.value as EturistaKind)}>
              <option value="check_in">{KIND_LABEL.check_in}</option>
              <option value="check_out">{KIND_LABEL.check_out}</option>
            </select>
          </label>
          <button type="button" className="secondary" disabled={printOff} onClick={() => void print()}>
            Štampaj listu
          </button>
        </form>
        <p id="eturista-day-hint" className="muted">
          Prazno polje za dan prikazuje otvoreni poslovni dan. Lista ima i starije prijave koje još čekaju ili nisu uspele.
        </p>
        {blocked && rows && rows.length > 0 && (
          <p role="status" className="warn">{`${licenceBlockedBy(mode, lock, hardLock)}: ${kind === 'check_in' ? 'prijava' : 'odjava'} gosta se ne može označiti.`}</p>
        )}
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
        {rows && rows.length === 0 && <p className="muted">{`Nema gostiju na listi (${KIND_LABEL[kind].toLowerCase()}).`}</p>}
        {groups.map((group) => (
          <section key={group.eturistaObjectId ?? ''} aria-label={objectLabel(group.eturistaObjectId)} className="issue-group">
            <h2>{`${objectLabel(group.eturistaObjectId)} (${group.rows.length})`}</h2>
            <div className="table-scroll">
              <table className="maintenance-board">
                <thead>
                  <tr>
                    <th scope="col">Gost</th>
                    <th scope="col">Jedinica</th>
                    <th scope="col">Status</th>
                    <th scope="col">Nedostaje</th>
                    <th scope="col">Radnje</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((row) => (
                    <tr key={row.stayGuestId}>
                      <th scope="row">
                        <div>{row.guestName}</div>
                        <div className="muted">{`${row.reservationNumber}, ${formatDay(row.arrival)} – ${formatDay(row.departure)}`}</div>
                      </th>
                      <td>{row.unitName ?? <span className="muted">Nije dodeljena</span>}</td>
                      <td>
                        <span className={`badge et-${row.status}`}>{`e-Turista: ${STATUS_LABEL[row.status]}`}</span>
                        {row.reference && <div className="muted">{`Referenca: ${row.reference}`}</div>}
                        {row.note && <div className="muted">{`Napomena: ${row.note}`}</div>}
                      </td>
                      <td>
                        {row.missingFields.length === 0 ? (
                          <span className="muted">Sve popunjeno</span>
                        ) : (
                          row.missingFields.map((f) => FIELD_LABELS[f] ?? f).join(', ')
                        )}
                      </td>
                      <td>
                        {row.status === 'sent' ? (
                          <span className="muted">Uneto, ne menja se</span>
                        ) : (
                          <div className="row">
                            <button type="button" aria-label={`Označi kao uneto: ${row.guestName}`} disabled={off} onClick={() => openDialog(row, 'sent')}>
                              Označi kao uneto
                            </button>
                            {row.status !== 'failed' && (
                              <button type="button" className="secondary" aria-label={`Neuspelo: ${row.guestName}`} disabled={off} onClick={() => openDialog(row, 'failed')}>
                                Neuspelo
                              </button>
                            )}
                            {row.status !== 'not_required' && (
                              <button type="button" className="secondary" aria-label={`Nije obavezno: ${row.guestName}`} disabled={off} onClick={() => openDialog(row, 'not_required')}>
                                Nije obavezno
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))}
      </div>

      {dialog && (
        <Modal title={`${MARK_TITLE[dialog.status]}: ${dialog.row.guestName}`} onClose={() => setDialog(null)} busy={busy}>
          <form className="stack" onSubmit={(e) => void submit(e)}>
            {dialog.status === 'sent' ? (
              <label>
                Referenca sa portala (nije obavezno)
                <input value={text} maxLength={100} autoComplete="off" onChange={(e) => setText(e.target.value)} />
              </label>
            ) : (
              <label>
                Razlog
                <textarea value={text} maxLength={500} aria-required="true" onChange={(e) => setText(e.target.value)} />
              </label>
            )}
            {dialogError && (
              <p role="alert" className="error">
                {dialogError}
              </p>
            )}
            <div className="row">
              <button type="submit" disabled={off}>
                Potvrdi
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => setDialog(null)}>
                Odustani
              </button>
            </div>
          </form>
        </Modal>
      )}

      {printout && (
        <section className="eturista-print" aria-labelledby="eturista-print-title">
          <div className="row no-print">
            <button type="button" className="secondary" onClick={() => setPrintout(null)}>
              Zatvori pregled za štampu
            </button>
          </div>
          <h2 id="eturista-print-title">{`e-Turista: ${KIND_LABEL[printout.kind].toLowerCase()} za ${formatDay(printout.day)}`}</h2>
          {printout.objects.map((group) => (
            <section key={group.eturistaObjectId ?? ''} aria-label={`Štampa: ${objectLabel(group.eturistaObjectId)}`}>
              <h3>{objectLabel(group.eturistaObjectId)}</h3>
              <div className="table-scroll">
                <table className="maintenance-board">
                  <thead>
                    <tr>
                      <th scope="col">Gost</th>
                      <th scope="col">Jedinica</th>
                      <th scope="col">Boravak</th>
                      <th scope="col">Pol</th>
                      <th scope="col">Datum rođenja</th>
                      <th scope="col">Državljanstvo</th>
                      <th scope="col">Dokument</th>
                      <th scope="col">Adresa</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.rows.map((row) => (
                      <tr key={row.stayGuestId}>
                        <th scope="row">{row.guestName}</th>
                        <td>{dash(row.unitName)}</td>
                        <td>{`${row.reservationNumber}, ${formatDay(row.arrival)} – ${formatDay(row.departure)}`}</td>
                        <td>{row.fields.sex ? (SEX_LABEL[row.fields.sex] ?? row.fields.sex) : '—'}</td>
                        <td>{row.fields.birthDate ? formatDay(row.fields.birthDate) : '—'}</td>
                        <td>{dash(row.fields.citizenship)}</td>
                        <td>
                          {row.fields.documentType ? (DOCUMENT_TYPE_LABEL[row.fields.documentType] ?? row.fields.documentType) : '—'}
                          {row.fields.documentNumber && <div>{row.fields.documentNumber}</div>}
                        </td>
                        <td>{dash(row.fields.address)}</td>
                        <td>{STATUS_LABEL[row.status]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </section>
      )}
    </>
  );
}
