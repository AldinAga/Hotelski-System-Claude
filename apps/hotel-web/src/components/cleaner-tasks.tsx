'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, publicApi, send } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { CLEANER_UNAVAILABLE, LICENCE_REFUSALS } from '@/lib/licence-texts';
import { MESSAGES, messageFor } from '@/lib/messages';
import type { CleanerTasks } from '@/lib/types';
import { EntryPortal } from './entry-portal';

type Task = CleanerTasks['tasks'][number];

/** Every failure of the public routes is the same 404, so any 404 reads as a dead link. */
const isGone = (err: unknown) => err instanceof ApiError && err.status === 404;
const DONE_NOTICE = 'Zadatak je označen kao završen.';
const CHECK_FAILED = 'Nismo uspeli da proverimo zadatak. Proverite vezu i pokušajte ponovo.';
const isLicenceRefusal = (err: unknown) => err instanceof ApiError && err.status === 403 && LICENCE_REFUSALS.has(err.code);
const messageOf = (err: unknown) => (isGone(err) ? MESSAGES.not_found : isLicenceRefusal(err) ? CLEANER_UNAVAILABLE : messageFor(err));

function TaskCard({
  token,
  task,
  onDone,
  onGone,
  onFailed,
}: {
  token: string;
  task: Task;
  onDone: (id: string) => void;
  onGone: (id: string) => Promise<string | null>;
  /** A refused "done": the page drops the success notice of an earlier task, so no "završen" stands next to the refusal. */
  onFailed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function done() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // The public route takes no body and no key: "done" on a finished task is a plain 404, handled below.
      await publicApi(`/public/cleaning/${encodeURIComponent(token)}/tasks/${task.id}/done`, send('POST'));
      onDone(task.id);
    } catch (err) {
      setBusy(false);
      if (isGone(err)) {
        // 404 can be a lost response of an earlier tap (already done), a task given to someone else, or a dead link: read the list again.
        const failed = await onGone(task.id);
        if (failed !== null) onFailed();
        setError(failed);
      } else {
        onFailed();
        setError(messageOf(err));
      }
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
    setNotice(DONE_NOTICE);
    setData((d) => (d ? { ...d, tasks: d.tasks.filter((t) => t.id !== id) } : d));
  }

  /** "Done" answered 404: returns the card's error, or null when the page itself already says what happened. */
  async function onGone(id: string): Promise<string | null> {
    try {
      const fresh = await publicApi<CleanerTasks>(`/public/cleaning/${encodeURIComponent(token)}`);
      setData(fresh);
      setError(null);
      setDead(false);
      if (fresh.tasks.some((t) => t.id === id)) return CHECK_FAILED;
      setNotice(DONE_NOTICE);
      return null;
    } catch (err) {
      if (!isGone(err)) return CHECK_FAILED;
      setData(null);
      setDead(true);
      setError(MESSAGES.not_found);
      return null;
    }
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
            <TaskCard key={t.id} token={token} task={t} onDone={onDone} onGone={onGone} onFailed={() => setNotice(null)} />
          ))}
        </ul>
      )}
    </EntryPortal>
  );
}
