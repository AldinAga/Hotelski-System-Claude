'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, api, send } from '@/lib/api';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { messageFor } from '@/lib/messages';
import { useLicenceAccess } from '@/lib/use-read-only';
import { SETTINGS_ROLES, type UserRole } from '@/lib/use-role';
import {
  ROLE_LABEL,
  TOTP_ROLES,
  assignableRoles,
  canEdit,
  canResetTotp,
  totpSecretOf,
  type HotelUser,
  type SavedUser,
} from '@/lib/users';
import { SelectField, TextField } from './form-fields';
import { Modal } from './modal';
import { TotpQr } from './totp-qr';

export const MANAGERS_ONLY_TEXT = 'Korisnike vide i menjaju samo vlasnik i menadžer.';

interface Me {
  id: string;
  role: UserRole;
}

type Dialog =
  | { kind: 'role'; user: HotelUser }
  | { kind: 'deactivate'; user: HotelUser }
  | { kind: 'reset'; user: HotelUser }
  // The only place a TOTP URI lives; closing the dialog (or leaving the page) drops it.
  | { kind: 'secret'; name: string; uri: string };

/** A new TOTP secret is shown once: the API never gives it again (a lost one takes another reset). */
export function TotpSecretDialog({ name, uri, onClose }: { name: string; uri: string; onClose: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const secret = totpSecretOf(uri);

  async function copy() {
    try {
      await navigator.clipboard.writeText(uri);
      setCopied('yes');
    } catch {
      // No clipboard (plain HTTP on the LAN, or refused): the field is selected so Ctrl+C works.
      document.querySelector<HTMLInputElement>('#user-totp-uri')?.select();
      setCopied('no');
    }
  }

  return (
    // Only the explicit "Zatvori" closes it: a stray Escape would lose a secret shown once.
    <Modal title={`Aplikacija za autentifikaciju: ${name}`} onClose={onClose} busy>
      <div className="stack">
        <p className="warn">
          Prikazuje se samo jednom. Posle zatvaranja tajna ne može ponovo da se vidi; ako se izgubi, vlasnik je resetuje.
        </p>
        <p>
          Korisnik skenira QR kod aplikacijom za autentifikaciju (npr. Google Authenticator) i pri prvoj prijavi unese kod koji
          aplikacija prikaže. Ranije prijave ovog korisnika su završene.
        </p>
        <TotpQr uri={uri} />
        {secret && (
          <p className="help">
            {'Bez kamere tajnu unesite ručno: '}
            <code className="secret">{secret}</code>
          </p>
        )}
        <TextField id="user-totp-uri" label="Adresa za aplikaciju (otpauth)" value={uri} onChange={() => undefined} readOnly selectOnFocus />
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
            Adresa je kopirana.
          </p>
        )}
        {copied === 'no' && (
          <p role="status" className="muted">
            Kopiranje nije uspelo. Adresa je izabrana; kopirajte je prečicom Ctrl+C.
          </p>
        )}
      </div>
    </Modal>
  );
}

/** One confirmed request; its error stays in the dialog. */
function ConfirmDialog({
  title,
  text,
  confirmLabel,
  danger,
  onClose,
  onConfirm,
  children,
}: {
  title: string;
  text: string;
  confirmLabel: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The ref, not the state: two clicks in one tick both see busy === false before React re-renders.
  const inFlight = useRef(false);

  async function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
      inFlight.current = false;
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
        {children}
        <div className="row">
          <button type="button" className={danger ? 'danger' : undefined} disabled={busy} onClick={() => void confirm()}>
            {confirmLabel}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </div>
    </Modal>
  );
}

function RoleDialog({ me, user, onClose, onSaved }: { me: Me; user: HotelUser; onClose: () => void; onSaved: (saved: SavedUser) => Promise<void> }) {
  const [role, setRole] = useState<UserRole>(user.role);
  return (
    <ConfirmDialog
      title={`Uloga: ${user.name}`}
      text="Promena uloge odmah odjavljuje korisnika. Vlasnik i menadžer se prijavljuju i kodom iz aplikacije za autentifikaciju."
      confirmLabel="Sačuvaj ulogu"
      onClose={onClose}
      onConfirm={async () => {
        if (role === user.role) {
          onClose();
          return;
        }
        await onSaved(await api<SavedUser>(`/users/${encodeURIComponent(user.id)}`, send('PATCH', { role })));
      }}
    >
      <SelectField
        id="user-role-edit"
        label="Uloga"
        value={role}
        onChange={(v) => setRole(v as UserRole)}
        options={assignableRoles(me.role).map((r) => ({ value: r, label: ROLE_LABEL[r] }))}
      />
    </ConfirmDialog>
  );
}

function CreateForm({ me, onCreated, onFailed }: { me: Me; onCreated: (saved: SavedUser) => Promise<void>; onFailed: () => Promise<void> }) {
  const roles = assignableRoles(me.role);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('receptionist');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A second submit (double click, Enter) before the first answers is ignored: one POST, one account.
  const inFlight = useRef(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    if (!name.trim() || !email.trim() || !password) {
      setError('Upišite ime, e-adresu i početnu lozinku.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const saved = await api<SavedUser>('/users', send('POST', { name: name.trim(), email: email.trim(), role, password }));
      setName('');
      setEmail('');
      setRole('receptionist');
      setPassword('');
      setBusy(false);
      await onCreated(saved);
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
      // No answer (network, timeout: status 0) or a server error: the user may have been made anyway.
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) await onFailed();
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <form className="card stack" noValidate aria-labelledby="user-new-title" onSubmit={(e) => void submit(e)}>
      <h2 id="user-new-title">Novi korisnik</h2>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <TextField id="user-name" label="Ime i prezime" value={name} onChange={setName} maxLength={200} disabled={busy} required />
      <TextField id="user-email" label="E-adresa" value={email} onChange={setEmail} inputMode="email" autoComplete="off" disabled={busy} required />
      <SelectField
        id="user-role"
        label="Uloga"
        value={role}
        onChange={(v) => setRole(v as UserRole)}
        options={roles.map((r) => ({ value: r, label: ROLE_LABEL[r] }))}
        disabled={busy}
      />
      <div className="field">
        <label htmlFor="user-password">Početna lozinka</label>
        <input
          id="user-password"
          name="user-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          disabled={busy}
          aria-required
          aria-describedby="user-password-help"
        />
        <p id="user-password-help" className="help">
          Najmanje 10 znakova. Predajte je korisniku lično; vlasnik i menadžer posle dobijaju i QR kod za aplikaciju za autentifikaciju.
        </p>
      </div>
      <div className="row">
        <button type="submit" disabled={busy}>
          Dodaj korisnika
        </button>
      </div>
    </form>
  );
}

/** The property's users (GET /users): owner and manager. A manager never sees or sets the owner role. */
export function Users() {
  const [me, setMe] = useState<Me | null>(null);
  const [meFailed, setMeFailed] = useState(false);
  const [users, setUsers] = useState<HotelUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // "Aktiviraj" has no dialog: the ref drops a second click while the PATCH runs, the state disables the button.
  const activating = useRef(false);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  // Every user change is class B (refused after expiry and under a lock); the list (user.view) stays readable after expiry.
  const licence = useLicenceAccess();
  const readOnly = licence.mode !== 'full' || licence.lock !== null;

  useEffect(() => {
    let live = true;
    api<Me>('/auth/me')
      .then((m) => {
        if (live) setMe({ id: m.id, role: m.role });
      })
      .catch(() => {
        if (live) setMeFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const allowed = me !== null && SETTINGS_ROLES.has(me.role);

  const load = useCallback(async () => {
    try {
      setUsers(await api<HotelUser[]>('/users'));
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.code === 'forbidden_role') setForbidden(true);
      else setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  if (meFailed) return <p className="muted">{MANAGERS_ONLY_TEXT}</p>;
  if (me === null) return <p className="muted">Učitavanje…</p>;
  if (!allowed || forbidden) return <p className="muted">{MANAGERS_ONLY_TEXT}</p>;

  /** After any change: the one-time secret if the API sent one, a notice, and a fresh list. */
  async function saved(result: SavedUser, text: string) {
    setNotice(text);
    setDialog(result.totpUri ? { kind: 'secret', name: result.name, uri: result.totpUri } : null);
    await load();
  }

  async function activate(user: HotelUser) {
    if (activating.current) return;
    activating.current = true;
    setActivatingId(user.id);
    setNotice(null);
    try {
      const result = await api<SavedUser>(`/users/${encodeURIComponent(user.id)}`, send('PATCH', { active: true }));
      await saved(result, `Korisnik ${user.name} je ponovo aktivan.`);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      activating.current = false;
      setActivatingId(null);
    }
  }

  return (
    <>
      <p className="help">
        Svako ko radi u sistemu ima svoj nalog. Deaktiviran nalog ne može da se prijavi; promena uloge i deaktivacija odmah
        završavaju prijave tog korisnika.
      </p>
      {readOnly ? (
        <p className="muted">{`${licenceBlockedBy(licence.mode, licence.lock, licence.hardLock)}: korisnici su samo za pregled.`}</p>
      ) : (
        <CreateForm me={me} onCreated={(s) => saved(s, `Korisnik ${s.name} je dodat.`)} onFailed={load} />
      )}
      <section className="card stack" aria-labelledby="user-list-title">
        <h2 id="user-list-title">Korisnici</h2>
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
        {!users && !error && <p className="muted">Učitavanje…</p>}
        {users && users.length === 0 && <p className="muted">Još nema korisnika.</p>}
        {users && users.length > 0 && (
          <ul className="cleaner-list" aria-label="Korisnici">
            {users.map((u) => {
              const editable = canEdit(me, u);
              return (
                <li key={u.id} className="card">
                  <div>
                    <strong>{u.name}</strong>
                    {u.id === me.id && ' (vi)'} <span className="badge">{ROLE_LABEL[u.role]}</span>
                    {!u.active && <span className="badge">Neaktivan</span>}
                  </div>
                  <p className="muted user-meta">
                    {`${u.email} · Aplikacija za autentifikaciju: ${
                      TOTP_ROLES.has(u.role) ? (u.totpConfigured ? 'podešena' : 'nije podešena') : 'nije potrebna'
                    }`}
                  </p>
                  {!readOnly && (editable || canResetTotp(me, u)) && (
                    <div className="row">
                      {editable && u.active && (
                        <button type="button" className="secondary" aria-label={`Promeni ulogu: ${u.name}`} onClick={() => setDialog({ kind: 'role', user: u })}>
                          Promeni ulogu
                        </button>
                      )}
                      {editable && u.active && (
                        <button type="button" className="danger" aria-label={`Deaktiviraj: ${u.name}`} onClick={() => setDialog({ kind: 'deactivate', user: u })}>
                          Deaktiviraj
                        </button>
                      )}
                      {editable && !u.active && (
                        <button
                          type="button"
                          className="secondary"
                          aria-label={`Aktiviraj: ${u.name}`}
                          disabled={activatingId !== null}
                          onClick={() => void activate(u)}
                        >
                          Aktiviraj
                        </button>
                      )}
                      {canResetTotp(me, u) && u.active && (
                        <button type="button" className="secondary" aria-label={`Resetuj TOTP: ${u.name}`} onClick={() => setDialog({ kind: 'reset', user: u })}>
                          Resetuj TOTP
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {dialog?.kind === 'role' && (
        <RoleDialog
          me={me}
          user={dialog.user}
          onClose={() => setDialog(null)}
          onSaved={(s) => saved(s, `Uloga korisnika ${s.name} je sada ${ROLE_LABEL[s.role]}.`)}
        />
      )}
      {dialog?.kind === 'deactivate' && (
        <ConfirmDialog
          title={`Deaktiviraj: ${dialog.user.name}`}
          text={`${dialog.user.name} više neće moći da se prijavi, a postojeće prijave se odmah završavaju. Nalog možete kasnije ponovo aktivirati.`}
          confirmLabel="Deaktiviraj"
          danger
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const result = await api<SavedUser>(`/users/${encodeURIComponent(dialog.user.id)}`, send('PATCH', { active: false }));
            await saved(result, `Korisnik ${result.name} je deaktiviran.`);
          }}
        />
      )}
      {dialog?.kind === 'reset' && (
        <ConfirmDialog
          title={`Resetuj TOTP: ${dialog.user.name}`}
          text={`Stari kodovi korisnika ${dialog.user.name} prestaju da važe i njegove prijave se završavaju. Dobićete novi QR kod koji se prikazuje samo jednom.`}
          confirmLabel="Resetuj TOTP"
          danger
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const { totpUri } = await api<{ totpUri: string }>(`/users/${encodeURIComponent(dialog.user.id)}/reset-totp`, send('POST', {}));
            await saved({ ...dialog.user, totpUri }, `TOTP korisnika ${dialog.user.name} je resetovan.`);
          }}
        />
      )}
      {dialog?.kind === 'secret' && <TotpSecretDialog name={dialog.name} uri={dialog.uri} onClose={() => setDialog(null)} />}
    </>
  );
}
