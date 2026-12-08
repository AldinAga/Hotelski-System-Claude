'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { messageFor } from '@/lib/messages';
import type { PosDevice } from '@/lib/types';
import { useModules } from '@/lib/use-modules';
import { useReadOnly } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { TextField } from './form-fields';
import { Modal } from './modal';

type Dialog =
  | { kind: 'create' }
  | { kind: 'revoke'; device: PosDevice }
  // The only place the credential lives; closing the dialog drops it.
  | { kind: 'credential'; name: string; credential: string };

/** The credential is shown once: the API keeps only a hash of it. */
function CredentialDialog({ name, credential, onClose }: { name: string; credential: string; onClose: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const [pressed, setPressed] = useState(false);

  async function copy() {
    // Pressing copy (even when the clipboard refuses and the field is selected instead) unlocks Escape.
    setPressed(true);
    try {
      await navigator.clipboard.writeText(credential);
      setCopied('yes');
    } catch {
      // No clipboard (plain HTTP on the LAN, or refused): the field is selected so Ctrl+C works.
      document.querySelector<HTMLInputElement>('#pos-credential')?.select();
      setCopied('no');
    }
  }

  return (
    // Until the key is copied only the explicit "Zatvori" closes it: a stray Escape would lose a key shown once.
    <Modal title={`Pristupni ključ za POS uređaj: ${name}`} onClose={onClose} busy={!pressed}>
      <div className="stack">
        <p className="warn">
          Ovaj ključ se prikazuje samo jednom i ne može se ponovo videti. Kopirajte ga i upišite u POS sada; ako ga izgubite,
          opozovite uređaj i napravite novi.
        </p>
        <TextField id="pos-credential" label="Pristupni ključ" value={credential} onChange={() => undefined} readOnly selectOnFocus autoComplete="off" />
        <div className="row">
          <button type="button" onClick={() => void copy()}>
            Kopiraj ključ
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Zatvori
          </button>
        </div>
        {copied === 'yes' && (
          <p role="status" className="notice">
            Ključ je kopiran.
          </p>
        )}
        {copied === 'no' && (
          <p role="status" className="muted">
            Kopiranje nije uspelo. Ključ je izabran; kopirajte ga prečicom Ctrl+C.
          </p>
        )}
      </div>
    </Modal>
  );
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (name: string, credential: string) => Promise<void> }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const made = await api<{ id: string; credential: string }>('/pos/devices', send('POST', { name: name.trim() }));
      await onCreated(name.trim(), made.credential);
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="Novi POS uređaj" onClose={onClose} busy={busy}>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <TextField id="pos-name" label="Naziv" help="Npr. „Restoran, kasa 1“." value={name} onChange={setName} maxLength={100} />
        <div className="row">
          <button type="submit" disabled={busy || !name.trim()}>
            Napravi uređaj
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </form>
    </Modal>
  );
}

function RevokeDialog({ device, onClose, onRevoked }: { device: PosDevice; onClose: () => void; onRevoked: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/pos/devices/${device.id}/revoke`, send('POST'));
      await onRevoked();
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={`Opozovi: ${device.name}`} onClose={onClose} busy={busy}>
      <div className="stack">
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <p>Uređaj odmah gubi pristup hotelu i ne može se ponovo uključiti. Računi koji su već poslati na foliju ostaju.</p>
        <div className="row">
          <button type="button" className="danger" disabled={busy} onClick={() => void confirm()}>
            Opozovi uređaj
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** POS devices (owner and manager, module hotel.pos_link): create, list, revoke. */
export function PosDevices() {
  const role = useRole();
  const modules = useModules();
  const readOnly = useReadOnly();
  const [devices, setDevices] = useState<PosDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const allowed = role !== null && SETTINGS_ROLES.has(role) && modules.has('hotel.pos_link');

  const load = useCallback(async () => {
    try {
      setDevices(await api<PosDevice[]>('/pos/devices'));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  if (role !== null && modules.ready && !allowed) {
    return <p className="muted">POS veza nije uključena u licencu ili je podešavanje samo za vlasnika i menadžera.</p>;
  }
  if (!allowed) return <p className="muted">Učitavanje…</p>;

  return (
    <section aria-labelledby="pos-title">
      <div className="head-row">
        <h2 id="pos-title">POS uređaji</h2>
        <button type="button" disabled={readOnly} onClick={() => setDialog({ kind: 'create' })}>
          Novi POS uređaj
        </button>
      </div>
      <p className="help">Svaki POS uređaj ima svoj pristupni ključ. Preko njega POS traži goste u kući i šalje račune na foliju.</p>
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
      {!devices && !error && <p className="muted">Učitavanje…</p>}
      {devices && devices.length === 0 && <p className="muted">Još nema POS uređaja.</p>}
      {devices && devices.length > 0 && (
        <ul className="cleaner-list">
          {devices.map((d) => (
            <li key={d.id} className="card">
              <div>
                <strong>{d.name}</strong>
                <span className="muted">{d.revokedAt ? ` · opozvan ${formatDate(d.revokedAt)}` : ` · dodat ${formatDate(d.createdAt)}`}</span>
              </div>
              {!d.revokedAt && (
                <div className="row">
                  <button type="button" className="danger" disabled={readOnly} onClick={() => setDialog({ kind: 'revoke', device: d })}>
                    {`Opozovi: ${d.name}`}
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
          onCreated={async (name, credential) => {
            setDialog({ kind: 'credential', name, credential });
            await load();
          }}
        />
      )}
      {dialog?.kind === 'revoke' && (
        <RevokeDialog
          device={dialog.device}
          onClose={() => setDialog(null)}
          onRevoked={async () => {
            setNotice(`${dialog.device.name} je opozvan.`);
            setDialog(null);
            await load();
          }}
        />
      )}
      {dialog?.kind === 'credential' && (
        <CredentialDialog name={dialog.name} credential={dialog.credential} onClose={() => setDialog(null)} />
      )}
    </section>
  );
}
