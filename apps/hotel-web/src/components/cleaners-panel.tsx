'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { messageFor } from '@/lib/messages';
import type { Cleaner } from '@/lib/types';
import { useLicenceAccess } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { TextField } from './form-fields';
import { Modal } from './modal';

/** What create and rotate answer: only the path, never the token on its own. */
interface LinkAnswer {
  id: string;
  path: string;
}

type Dialog =
  | { kind: 'create' }
  | { kind: 'rotate' | 'deactivate'; cleaner: Cleaner }
  | { kind: 'link'; name: string; url: string };

/** The link is shown once: the API keeps only a hash of the token. */
function LinkDialog({ name, url, onClose }: { name: string; url: string; onClose: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied('yes');
    } catch {
      // No clipboard (plain HTTP on the LAN, or refused): the field is selected so Ctrl+C works.
      document.querySelector<HTMLInputElement>('#cleaner-link')?.select();
      setCopied('no');
    }
  }

  return (
    <Modal title={`Link za čistača: ${name}`} onClose={onClose}>
      <div className="stack">
        <p className="warn">Ovaj link se prikazuje samo jednom. Kopirajte ga i pošaljite čistaču sada; kasnije možete samo napraviti novi.</p>
        <TextField id="cleaner-link" label="Link" value={url} onChange={() => undefined} />
        <div className="row">
          <button type="button" onClick={() => void copy()}>
            Kopiraj link
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Zatvori
          </button>
        </div>
        {copied === 'yes' && (
          <p role="status" className="notice">
            Link je kopiran.
          </p>
        )}
        {copied === 'no' && (
          <p role="status" className="muted">
            Kopiranje nije uspelo. Link je izabran; kopirajte ga prečicom Ctrl+C.
          </p>
        )}
      </div>
    </Modal>
  );
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (name: string, path: string) => Promise<void> }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const made = await api<LinkAnswer & { name: string }>('/cleaners', send('POST', { name: name.trim() }));
      await onCreated(made.name, made.path);
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="Novi čistač" onClose={onClose} busy={busy}>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <TextField id="cleaner-name" label="Naziv" help="Ime čistača ili ekipe." value={name} onChange={setName} maxLength={100} />
        <div className="row">
          <button type="submit" disabled={busy || !name.trim()}>
            Napravi link
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ConfirmDialog({
  title,
  text,
  action,
  onClose,
  onConfirm,
}: {
  title: string;
  text: string;
  action: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={title} onClose={onClose} busy={busy}>
      <div className="stack">
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <p>{text}</p>
        <div className="row">
          <button type="button" disabled={busy} onClick={() => void confirm()}>
            {action}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Cleaners and their links (owner and manager). The API answers create and
 * rotate with a path only; the full link is this page's own origin plus that
 * path, shown once.
 */
export function CleanersPanel() {
  const role = useRole();
  const { mode, lock, hardLock } = useLicenceAccess();
  // A new cleaner is class B. Rotating or deactivating a link (cleaner.link.revoke) stays allowed after expiry, so the owner
  // can cut off a link that still reads the tasks; a lock refuses it.
  const readOnly = mode !== 'full' || lock !== null;
  const linkOff = mode === 'none' || lock !== null;
  const [cleaners, setCleaners] = useState<Cleaner[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const allowed = role !== null && SETTINGS_ROLES.has(role);

  const load = useCallback(async () => {
    try {
      setCleaners(await api<Cleaner[]>('/cleaners'));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  if (!allowed) return null;

  const showLink = (name: string, path: string) => setDialog({ kind: 'link', name, url: `${window.location.origin}${path}` });

  return (
    <section aria-labelledby="cleaners-title">
      <div className="head-row">
        <h2 id="cleaners-title">Čistači i njihovi linkovi</h2>
        <button type="button" disabled={readOnly} onClick={() => setDialog({ kind: 'create' })}>
          Novi čistač
        </button>
      </div>
      <p className="help">Čistač otvara svoj link na telefonu, bez prijave, i vidi samo zadatke koji su mu dodeljeni.</p>
      {readOnly && (
        <p className="muted">
          {linkOff
            ? `${licenceBlockedBy(mode, lock, hardLock)}: čistači i njihovi linkovi ne mogu da se menjaju.`
            : `${licenceBlockedBy(mode, lock, hardLock)}: novi čistač ne može da se doda; postojeći link može da se zameni ili ugasi.`}
        </p>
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
      {!cleaners && !error && <p className="muted">Učitavanje…</p>}
      {cleaners && cleaners.length === 0 && <p className="muted">Još nema čistača.</p>}
      {cleaners && cleaners.length > 0 && (
        <ul className="cleaner-list">
          {cleaners.map((c) => (
            <li key={c.id} className="card">
              <div>
                <strong>{c.name}</strong>
                <span className="muted">{c.active ? ` · dodat ${formatDate(c.createdAt)}` : ' · deaktiviran'}</span>
              </div>
              {c.active && (
                <div className="row">
                  <button type="button" className="secondary" disabled={linkOff} onClick={() => setDialog({ kind: 'rotate', cleaner: c })}>
                    {`Novi link: ${c.name}`}
                  </button>
                  <button type="button" className="danger" disabled={linkOff} onClick={() => setDialog({ kind: 'deactivate', cleaner: c })}>
                    {`Deaktiviraj: ${c.name}`}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog?.kind === 'create' && (
        <CreateDialog
          onClose={() => setDialog(null)}
          onCreated={async (name, path) => {
            showLink(name, path);
            await load();
          }}
        />
      )}
      {dialog?.kind === 'rotate' && (
        <ConfirmDialog
          title={`Novi link: ${dialog.cleaner.name}`}
          text="Stari link prestaje da radi odmah. Novi link se prikazuje samo jednom."
          action="Napravi novi link"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const made = await api<LinkAnswer>(`/cleaners/${dialog.cleaner.id}/rotate`, send('POST'));
            showLink(dialog.cleaner.name, made.path);
          }}
        />
      )}
      {dialog?.kind === 'deactivate' && (
        <ConfirmDialog
          title={`Deaktiviraj: ${dialog.cleaner.name}`}
          text="Link ovog čistača prestaje da radi. Zadaci koji su mu dodeljeni ostaju otvoreni."
          action="Deaktiviraj"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api(`/cleaners/${dialog.cleaner.id}/deactivate`, send('POST'));
            setNotice(`${dialog.cleaner.name} je deaktiviran.`);
            setDialog(null);
            await load();
          }}
        />
      )}
      {dialog?.kind === 'link' && <LinkDialog name={dialog.name} url={dialog.url} onClose={() => setDialog(null)} />}
    </section>
  );
}
