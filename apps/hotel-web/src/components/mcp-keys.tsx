'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, api, send } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import {
  EXPIRY_DAYS_DEFAULT,
  EXPIRY_DAYS_MAX,
  LOST_KEY_TEXT,
  MCP_KEY_PREFIX,
  READ_TEXT,
  SCOPE_LABEL,
  STATUS_LABEL,
  WRITE_CLOSED_TEXT,
  WRITE_INTRO,
  WRITE_OPEN,
  mcpKeyStatus,
  parseExpiryDays,
  type CreatedMcpKey,
  type McpKey,
  type McpKeyScope,
} from '@/lib/mcp-keys';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { messageFor } from '@/lib/messages';
import { useLicenceAccess } from '@/lib/use-read-only';
import { useRole } from '@/lib/use-role';
import { TextField } from './form-fields';
import { Modal } from './modal';

export const OWNER_ONLY_TEXT = 'MCP ključeve vidi i pravi samo vlasnik.';
/** Added to the safe-mode refusal of a new key: the list and the revoke stay allowed (mcp_key.view, mcp_key.revoke). */
export const SAFE_MODE_KEYS_NOTE = 'Postojeći ključevi i dalje mogu da se pregledaju i opozovu.';

type Dialog =
  | { kind: 'revoke'; key: McpKey }
  // The only place the full key lives; closing the dialog (or leaving the page) drops it.
  | { kind: 'secret'; name: string; secret: string };

/** The key is shown once: the API keeps only its hash. */
function SecretDialog({ name, secret, onClose }: { name: string; secret: string; onClose: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const [pressed, setPressed] = useState(false);

  async function copy() {
    // Pressing copy (even when the clipboard refuses and the field is selected instead) unlocks Escape.
    setPressed(true);
    try {
      await navigator.clipboard.writeText(secret);
      setCopied('yes');
    } catch {
      // No clipboard (plain HTTP on the LAN, or refused): the field is selected so Ctrl+C works.
      document.querySelector<HTMLInputElement>('#mcp-secret')?.select();
      setCopied('no');
    }
  }

  return (
    // Until the key is copied only the explicit "Zatvori" closes it: a stray Escape would lose a key shown once.
    <Modal title={`Novi MCP ključ: ${name}`} onClose={onClose} busy={!pressed}>
      <div className="stack">
        <p className="warn">Ključ se prikazuje samo sada. Posle zatvaranja ne može ponovo da se vidi; ako ga izgubite, opozovite ga i napravite novi.</p>
        <TextField id="mcp-secret" label="MCP ključ" value={secret} onChange={() => undefined} readOnly selectOnFocus autoComplete="off" />
        <p>Ključ predajte administratoru sistema bezbednim putem (ne e-poštom i ne u četu).</p>
        <div className="row">
          <button type="button" onClick={() => void copy()}>
            Kopiraj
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

function RevokeDialog({ mcpKey, onClose, onRevoked }: { mcpKey: McpKey; onClose: () => void; onRevoked: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/mcp-keys/${encodeURIComponent(mcpKey.id)}`, send('DELETE'));
      await onRevoked();
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={`Opozovi ključ: ${mcpKey.name}`} onClose={onClose} busy={busy}>
      <div className="stack">
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <p>{`Ključ „${mcpKey.name}“ odmah prestaje da radi i MCP server ga više ne može koristiti. Opoziv se ne može poništiti; za nastavak rada napravite novi ključ.`}</p>
        <div className="row">
          <button type="button" className="danger" disabled={busy} onClick={() => void confirm()}>
            Opozovi ključ
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </div>
    </Modal>
  );
}

function CreateForm({
  locked,
  onCreated,
  onFailed,
}: {
  /** Why a new key is refused (mcp_key.manage is class B), or null. */
  locked: string | null;
  onCreated: (name: string, secret: string) => Promise<void>;
  onFailed: () => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<McpKeyScope>('read');
  const [days, setDays] = useState(String(EXPIRY_DAYS_DEFAULT));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || locked) return;
    const trimmed = name.trim();
    const expiresInDays = parseExpiryDays(days);
    if (!trimmed) {
      setError('Upišite naziv ključa.');
      return;
    }
    if (expiresInDays === null) {
      setError(`Rok važenja je ceo broj dana od 1 do ${EXPIRY_DAYS_MAX}.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const made = await api<CreatedMcpKey>('/mcp-keys', send('POST', { name: trimmed, scope, expiresInDays }));
      setName('');
      setScope('read');
      setDays(String(EXPIRY_DAYS_DEFAULT));
      setBusy(false);
      await onCreated(made.name, made.key);
    } catch (err) {
      const text = messageFor(err);
      // No answer (network, timeout: status 0) or a server error: the key may have been made anyway.
      const lost = err instanceof ApiError && (err.status === 0 || err.status >= 500);
      setError(
        lost
          ? `${text} ${LOST_KEY_TEXT}`
          : err instanceof ApiError && err.code === 'safe_mode_blocked'
            ? `${text} ${SAFE_MODE_KEYS_NOTE}`
            : text,
      );
      setBusy(false);
      // The list shows whether a key was made after all, so the owner does not make a second one blind.
      await onFailed();
    }
  }

  return (
    <form className="card stack" noValidate aria-labelledby="mcp-new-title" onSubmit={(e) => void submit(e)}>
      <h2 id="mcp-new-title">Novi ključ</h2>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <TextField id="mcp-name" label="Naziv" help="Npr. „Asistent za cene“." value={name} onChange={setName} maxLength={100} disabled={busy} required />
      <fieldset className="fieldset" disabled={busy}>
        <legend>Opseg</legend>
        <div className="field">
          <label className="radio">
            <input type="radio" name="mcp-scope" value="read" checked={scope === 'read'} onChange={() => setScope('read')} aria-describedby="mcp-scope-read" />
            {SCOPE_LABEL.read}
          </label>
          <p id="mcp-scope-read" className="help">
            {READ_TEXT}
          </p>
        </div>
        <div className="field">
          <label className="radio">
            <input type="radio" name="mcp-scope" value="write" checked={scope === 'write'} onChange={() => setScope('write')} aria-describedby="mcp-scope-write" />
            {SCOPE_LABEL.write}
          </label>
          <div id="mcp-scope-write" className="help">
            <p>{WRITE_INTRO}</p>
            <ul>
              {WRITE_OPEN.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p>{WRITE_CLOSED_TEXT}</p>
          </div>
        </div>
      </fieldset>
      <TextField
        id="mcp-days"
        label="Rok važenja (dana)"
        help={`Od 1 do ${EXPIRY_DAYS_MAX} dana; podrazumevano ${EXPIRY_DAYS_DEFAULT}.`}
        value={days}
        onChange={setDays}
        inputMode="numeric"
        maxLength={3}
        disabled={busy}
      />
      {locked && <p className="muted">{locked}</p>}
      <div className="row">
        <button type="submit" disabled={busy || locked !== null}>
          Napravi ključ
        </button>
      </div>
    </form>
  );
}

/** Automation keys (MCP): the owner only (@Roles('owner') on /mcp-keys). Create, list, revoke. */
export function McpKeys() {
  const role = useRole();
  const owner = role === 'owner';
  const [keys, setKeys] = useState<McpKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // A new key is class B; the list and the revoke stay allowed after expiry (mcp_key.view, mcp_key.revoke), not under a lock.
  const { mode, lock, hardLock } = useLicenceAccess();
  const createLocked =
    mode !== 'full' || lock !== null
      ? `${licenceBlockedBy(mode, lock, hardLock)}: novi ključ ne može da se napravi.${lock === null && mode === 'safe' ? ` ${SAFE_MODE_KEYS_NOTE}` : ''}`
      : null;
  const revokeOff = mode === 'none' || lock !== null;

  const load = useCallback(async () => {
    try {
      setKeys(await api<McpKey[]>('/mcp-keys'));
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.code === 'forbidden_role') setForbidden(true);
      else setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    if (owner) void load();
  }, [owner, load]);

  if (role === null) return <p className="muted">Učitavanje…</p>;
  if (!owner || forbidden) return <p className="muted">{OWNER_ONLY_TEXT}</p>;

  const now = new Date();
  return (
    <>
      <p className="help">
        Ključ daje MCP serveru (ili drugoj skripti) pristup podacima hotela bez prijave u recepciju. Radi kao vlasnik koji ga je
        napravio, važi do izabranog roka i može se opozvati u svakom trenutku.
      </p>
      <CreateForm
        locked={createLocked}
        onCreated={async (name, secret) => {
          setNotice(null);
          setDialog({ kind: 'secret', name, secret });
          await load();
        }}
        onFailed={load}
      />
      <section className="card stack" aria-labelledby="mcp-list-title">
        <h2 id="mcp-list-title">Ključevi</h2>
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
        {!keys && !error && <p className="muted">Učitavanje…</p>}
        {keys && keys.length === 0 && <p className="muted">Još nema ključeva.</p>}
        {keys && keys.length > 0 && (
          <ul className="cleaner-list" aria-label="MCP ključevi">
            {keys.map((k) => {
              const status = mcpKeyStatus(k, now);
              return (
                <li key={k.id} className="card">
                  <div>
                    <strong>{k.name}</strong> <span className="badge">{STATUS_LABEL[status]}</span>
                  </div>
                  <p className="muted">
                    {`Opseg: ${SCOPE_LABEL[k.scope]} · Prefiks: `}
                    <code>{`${MCP_KEY_PREFIX}${k.keyPrefix}…`}</code>
                    {` · Važi do: ${formatDate(k.expiresAt)} · Poslednja upotreba: ${k.lastUsedAt ? formatDateTime(k.lastUsedAt) : 'nije korišćen'}`}
                  </p>
                  {status === 'active' && (
                    <div className="row">
                      <button
                        type="button"
                        className="danger"
                        aria-label={`Opozovi ključ ${k.name}`}
                        disabled={revokeOff}
                        onClick={() => setDialog({ kind: 'revoke', key: k })}
                      >
                        Opozovi
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {dialog?.kind === 'revoke' && (
        <RevokeDialog
          mcpKey={dialog.key}
          onClose={() => setDialog(null)}
          onRevoked={async () => {
            setNotice(`Ključ ${dialog.key.name} je opozvan.`);
            setDialog(null);
            await load();
          }}
        />
      )}
      {dialog?.kind === 'secret' && <SecretDialog name={dialog.name} secret={dialog.secret} onClose={() => setDialog(null)} />}
    </>
  );
}
