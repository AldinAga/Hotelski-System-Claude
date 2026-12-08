'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, send } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { messageFor } from '@/lib/messages';
import { ISSUE_STATUSES, SEVERITIES, type Issue, type IssueStatus, type Unit } from '@/lib/types';
import { useReadOnly } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { NewIssueDialog } from './new-issue-dialog';

const SEVERITY_LABEL = Object.fromEntries(SEVERITIES.map((s) => [s.value, s.label]));

/**
 * Maintenance: issues grouped by status. Everyone with maint.view sees the
 * list; reporting an issue is for all four roles, changing its status for
 * owner and manager only (@Roles on the routes in hotel-api).
 */
export function MaintenanceBoard() {
  const role = useRole();
  const readOnly = useReadOnly();
  // Until the role is known the controls stay and the API still refuses what it must.
  const canChange = role === null || SETTINGS_ROLES.has(role);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [units, setUnits] = useState<Array<Pick<Unit, 'id' | 'name'>>>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    try {
      setIssues(await api<Issue[]>('/maintenance/issues'));
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
    api<Unit[]>('/units')
      .then((list) => setUnits(list.filter((u) => u.active)))
      .catch(() => undefined);
  }, [load]);

  async function setStatus(issue: Issue, status: IssueStatus, done: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/maintenance/issues/${issue.id}/status`, send('POST', { status }));
      setNotice(`${issue.unitName}: ${done}`);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      // Also after a refusal: the issue may have changed under us.
      await load();
      setBusy(false);
    }
  }

  const off = busy || readOnly;

  return (
    <section aria-labelledby="maintenance-title">
      <div className="head-row">
        <h2 id="maintenance-title">Kvarovi</h2>
        <button type="button" ref={addRef} disabled={off || units.length === 0} onClick={() => setDialog(true)}>
          Prijavi kvar
        </button>
      </div>
      {units.length === 0 && <p className="muted">Kvar se ne može prijaviti dok nema aktivne jedinice ili se spisak jedinica ne učita.</p>}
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
      {!issues && !error && <p className="muted">Učitavanje…</p>}
      {issues && issues.length === 0 && <p className="muted">Nema prijavljenih kvarova.</p>}
      {issues &&
        ISSUE_STATUSES.map(({ value, label }) => {
          const group = issues.filter((i) => i.status === value);
          if (group.length === 0) return null;
          return (
            <section key={value} aria-label={label} className="issue-group">
              <h3>
                {label} ({group.length})
              </h3>
              <div className="table-scroll">
                <table className="maintenance-board">
                  <thead>
                    <tr>
                      <th scope="col">Jedinica</th>
                      <th scope="col">Kvar</th>
                      <th scope="col">Ozbiljnost</th>
                      <th scope="col">Van funkcije</th>
                      {canChange && <th scope="col">Radnje</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {group.map((issue) => (
                      <tr key={issue.id}>
                        <th scope="row">{issue.unitName}</th>
                        <td>
                          <div>{issue.title}</div>
                          {issue.description && <div className="muted">{issue.description}</div>}
                        </td>
                        <td>
                          <span className={`badge sev-${issue.severity}`}>{SEVERITY_LABEL[issue.severity]}</span>
                        </td>
                        <td>{issue.block ? `slobodna od ${formatDay(issue.block.to)}` : <span className="muted">Ne</span>}</td>
                        {canChange && (
                          <td>
                            <div className="row">
                              {issue.status === 'open' && (
                                <button type="button" className="secondary" aria-label={`Počni rad: ${issue.title}`} disabled={off} onClick={() => void setStatus(issue, 'in_progress', 'rad je počeo.')}>
                                  Počni rad
                                </button>
                              )}
                              {issue.status === 'in_progress' && (
                                <button type="button" className="secondary" aria-label={`Vrati na otvoren: ${issue.title}`} disabled={off} onClick={() => void setStatus(issue, 'open', 'kvar je vraćen na otvorene.')}>
                                  Vrati na otvoren
                                </button>
                              )}
                              {issue.status !== 'resolved' && (
                                <button type="button" aria-label={`Reši: ${issue.title}`} disabled={off} onClick={() => void setStatus(issue, 'resolved', 'kvar je rešen.')}>
                                  Reši
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      {dialog && (
        <NewIssueDialog
          units={units}
          onClose={() => {
            setDialog(false);
            addRef.current?.focus();
          }}
          onCreated={async () => {
            setDialog(false);
            setNotice('Kvar je prijavljen.');
            await load();
          }}
        />
      )}
    </section>
  );
}
