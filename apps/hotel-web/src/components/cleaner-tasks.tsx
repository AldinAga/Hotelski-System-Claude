'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, publicApi, send } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { MESSAGES, messageFor } from '@/lib/messages';
import type { CleanerTasks } from '@/lib/types';
import { EntryPortal } from './entry-portal';

type Task = CleanerTasks['tasks'][number];

/** Every failure of the public routes is the same 404, so any 404 reads as a dead link. */
const isGone = (err: unknown) => err instanceof ApiError && err.status === 404;
const messageOf = (err: unknown) => (isGone(err) ? MESSAGES.not_found : messageFor(err));

function TaskCard({
  token,
  task,
  onDone,
  onRefresh,
}: {
  token: string;
  task: Task;
  onDone: (id: string) => void;
  onRefresh: () => Promise<void>;
}) {
  // One key per task: a second tap or a retry after a lost connection is the same request.
  const idem = useIdempotencyKey();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function done() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await publicApi(`/public/cleaning/${encodeURIComponent(token)}/tasks/${task.id}/done`, send('POST', { key: idem.key() }));
      idem.renew();
      onDone(task.id);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
      // 404: the task is no longer hers (done elsewhere, given to someone else) or the link is dead. Read the list again.
      if (isGone(err)) await onRefresh();
    }
  }

  return (
    <li className="cleaning-task">
      <div className="cleaning-unit">{task.unitName}</div>
      <div className="cleaning-meta">{`${task.kind === 'checkout' ? 'Odjava gosta' : 'Ručni zadatak'} · ${formatDay(task.createdOn)}`}</div>
      {task.note && <div className="cleaning-note">{task.note}</div>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button type="button" className="cleaning-done" disabled={busy} onClick={() => void done()}>
        {`Završeno: ${task.unitName}`}
      </button>
    </li>
  );
}

/**
 * The page behind a cleaner's link: her open tasks and one big button per task.
 * No session: the token in the path is the credential (hotel-api
 * public-cleaner.controller.ts), and nothing here ever leads to the sign-in.
 */
export function CleanerTasksPage({ token }: { token: string }) {
  const [data, setData] = useState<CleanerTasks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dead, setDead] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await publicApi<CleanerTasks>(`/public/cleaning/${encodeURIComponent(token)}`));
      setError(null);
      setDead(false);
    } catch (err) {
      setError(messageOf(err));
      if (isGone(err)) {
        setData(null);
        setDead(true);
      }
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  function onDone(id: string) {
    setNotice('Zadatak je označen kao završen.');
    setData((d) => (d ? { ...d, tasks: d.tasks.filter((t) => t.id !== id) } : d));
  }

  return (
    <EntryPortal title="Čišćenje" lead={data ? `Zdravo, ${data.cleaner}. Otvoreni zadaci su ispod.` : undefined}>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {error && !dead && (
        <button type="button" className="cleaning-done" onClick={() => void load()}>
          Pokušaj ponovo
        </button>
      )}
      {!data && !error && <p className="muted">Učitavanje…</p>}
      {notice && !error && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {data && data.tasks.length === 0 && <p className="muted">Nema otvorenih zadataka.</p>}
      {data && data.tasks.length > 0 && (
        <ul className="cleaning-list">
          {data.tasks.map((t) => (
            <TaskCard key={t.id} token={token} task={t} onDone={onDone} onRefresh={load} />
          ))}
        </ul>
      )}
    </EntryPortal>
  );
}
